# PartBridge Part 2 – toteutussuunnitelma ja työnjako

Dec 15, 2026 · @pintamestari

## Tavoite ja arviointi

Prototyyppi toteuttaa Part 1:n arkkitehtuurin Docker Composella: neljä alueellista PostgreSQL-klusteria (primary + replica), erillinen catalog-tietokanta ja Node.js/Express-sovellus. Sovellus reitittää kyselyt alueisiin ja koordinoi alueiden väliset tilaukset 2PC:llä. Arvosanassa painottuu backend, joten replikointi, fragmentointi ja transaktiot tehdään oikeasti toimiviksi. Frontend saa olla yksinkertaisempi kuin mockupit.

| Ohjeen vaatimus | Miten täytetään | Vastuu |
| --- | --- | --- |
| Seuraa Part 1 -suunnitelmaa | Sama arkkitehtuuri, taulut ja aluejako (Part 1 luvut 6–9 ja 12–13) | Joona |
| Erilliset tietokannat | 9 PostgreSQL-konttia: catalog + 4 × (primary, replica) | Joona |
| Taulut ja hyvä määrä mock-dataa | n. 3 000 osaa, 13 000 yhteensopivuusriviä, 45 000 listausta, 5 500 ostajaa ja 5 000 tilausta | Joona (generaattori), data ja testaus (sisältö) |
| Datan osittaminen | Ostajat ja tilaukset ostajan alueella, listaukset ja varasto myyjän alueella, buyer\_private vertikaalisesti erillään | Joona |
| Datan replikointi | Streaming replication alueen sisällä (synkroninen), logical replication catalogista alueisiin | Joona |
| Vähintään 2 skenaariota, lukeminen ja muokkaus | Tavoite 4–5: rekkarihaku, CSV-tuonti, kassa kahden alueen yli, region overview ja kirjautuminen | Joona, testaus tarkistaa |
| Koodin kommentointi | JSDoc jokaiselle funktiolle (input ja output) sekä README | Joona (JSDoc), dokumentaatio (README) |
| Video max 10 min | Rakenne luvussa Videon rakenne | Video, kaikki puhuvat |

## Prototyypin arkkitehtuuri

Koko järjestelmä käynnistyy yhdellä `docker compose up --build` -komennolla: 9 PostgreSQL 16 -konttia, sovellus, rekisterihaun mock ja kerran ajettava setup-kontti.

*[Kaavio: Sovellus reitittää kyselyt neljään alueeseen, catalog replikoituu kaikkiin (prototyypin Docker Compose -arkkitehtuuri · 12 konttia)]*

Jokaisessa alueessa on oma primary ja synkroninen replika. Katkoviivat ovat catalogin logical replicationia, ja setup-kontti valmistelee kaikki tietokannat ennen sovelluksen käynnistymistä.

**Miksi Docker.** Docker ei ole kurssin vaatimus, mutta arkkitehtuuri tarvitsee 9 erillistä PostgreSQL-palvelinta, koska streaming replication kopioi koko palvelimen eikä yksittäistä tietokantaa. Ilman Dockeria jokaisen ryhmäläisen ja opettajan pitäisi käynnistää 9 PostgreSQL-instanssia eri porteissa käsin (initdb ja pg\_ctl). Dockerilla sama tapahtuu yhdellä komennolla, koneelle tarvitaan vain Docker Desktop, ja Part 1:n luvussa 8.2 on jo luvattu Docker Compose -ympäristö.

## Tietokannat: taulut, ID-malli ja fragmentointi

Jokaisessa alueessa on sama skeema mutta eri rivit. Parts catalog on ainoa data, joka on kaikissa alueissa sellaisenaan. ERD:n taulut pysyvät, ja niiden lisäksi tarvitaan muutama taulu kirjautumista, varauksia, 2PC:tä ja alueiden välistä tiedonjakoa varten.

| Taulu | Sijainti | Fragmentointi | Huomio |
| --- | --- | --- | --- |
| vehicle\_model, part, compatibility | catalog-db (master) ja kopio jokaisessa alueessa | ei jaeta, replikoidaan | Part 1:n Spare parts and compatibility |
| fx\_rate, catalog\_version | sama kuin yllä | ei jaeta, replikoidaan | uusi: valuuttakurssit ja catalogin versio |
| buyer | ostajan alue | horisontaalinen, kotialue | vain ei-henkilötiedot (tyyppi, maa) |
| buyer\_private | ostajan alue | vertikaalinen buyer-taulusta | nimi, sähköposti, puhelin, osoite; tiukempi pääsy |
| app\_user | käyttäjän kotialue | horisontaalinen | uusi: tunnus, salasanatiiviste, rooli |
| seller, warehouse, listing, stock, review | myyjän alue | horisontaalinen, myyjän maa | listingiin lisäksi sku, status, updated\_at |
| reservation | myyjän alue | horisontaalinen | uusi: 10 min varaus (Part 1 luku 13) |
| cart\_item | ostajan alue | horisontaalinen | uusi; tuotannossa Redis |
| customer\_order, order\_line, payment, delivery | ostajan alue | horisontaalinen | order on SQL:n varattu sana, siksi customer\_order |
| seller\_order, seller\_order\_line, payout | myyjän alue | horisontaalinen | uusi: palautteen korjaus |
| audit\_log, twopc\_log | jokainen alue | paikallinen | audit on append-only; twopc\_log on koordinaattorin päätösloki |

**ID-malli.** Kaikki avaimet ovat bigint-lukuja, joihin alue on koodattu: id = alueen numero × 10^9 + juokseva numero (FI = 1, SE = 2, NO = 3, PL = 4). Esimerkiksi 4000012345 on Puolan alueen rivi. Router päättelee pelkästä ID:stä oikean tietokannan, ja order\_line voi viitata toisen alueen listing\_id:hen ilman keskitettyä hakua. Tämä toteuttaa Part 1 luvun 12 ajatuksen ID:stä, jossa on maa mukana.

Toteutus: jokaisessa alueessa on yksi sekvenssi pb\_id\_seq, joka alkaa arvosta alue × 10^9 + 1, ja kaikki taulut käyttävät sitä oletusarvona. Seed-skripti asettaa sekvenssin lopuksi setval-kutsulla suurimpaan käytettyyn arvoon.

**Viite-eheys.** Alueiden välillä ei voi olla foreign keytä, joten sovellus tarkistaa ne. Catalogin kopioihin ei laiteta FK:ita, koska logical replication omistaa ne. part.oe\_number tallennetaan normalisoituna (isot kirjaimet, ei välilyöntejä tai viivoja) ja näyttömuoto erikseen, jotta CSV-tuonnin OE-numerot täsmäävät.

## Replikointi

Käytetään samat kaksi mekanismia kuin Part 1:ssä: streaming replication primarysta replikaan jokaisen alueen sisällä ja logical replication catalog-db:stä neljään alueeseen.

**Streaming replication (alueen sisällä)**

1. Primaryn init-skripti luo replicator-roolin (REPLICATION) ja fyysisen slotin `pg_create_physical_replication_slot('fi_replica')`. Lisäksi pg\_hba.conf:iin lisätään rivi `host replication replicator all scram-sha-256`.
2. Replikan entrypoint ajaa ensimmäisellä käynnistyksellä `pg_basebackup -h fi-primary -U replicator -S fi_replica -X stream -R` ja asettaa primary\_conninfo:on `application_name=fi_replica`.
3. Setup-kontti asettaa synkronisen tilan vasta, kun replika on streaming-tilassa: `ALTER SYSTEM SET synchronous_standby_names = 'FIRST 1 (fi_replica)'` ja sen perään `pg_reload_conf()`.
4. Synkronisuus valitaan transaktiokohtaisesti `SET LOCAL synchronous_commit` -asetuksella. Tilauksille käytetään `on`, jolloin vahvistettu tilaus ei katoa (R4). Listaus- ja varastomuutoksille käytetään `remote_apply`, jolloin muutos näkyy replikassa heti (R2). Myyjän profiilille riittää `local`, mikä vastaa Part 1:n taulukon asynkronista Sellers-riviä.

**Logical replication (catalog alueisiin)**

- catalog-db käynnistetään asetuksella wal\_level=logical, ja siihen luodaan `CREATE PUBLICATION catalog_pub FOR TABLE vehicle_model, part, compatibility, fx_rate, catalog_version`. Rooli catalog\_repl saa vain SELECT-oikeuden näihin tauluihin (Part 1 luku 5.3).
- Jokaisen alueen primaryyn luodaan `CREATE SUBSCRIPTION catalog_sub_fi CONNECTION 'host=catalog-db …' PUBLICATION catalog_pub`. Replika saa catalogin kopion streamingin kautta, joten haku lukee yhteensopivuudet oman alueen replikasta.

**Sudenkuopat**

- Jos synchronous\_standby\_names asetetaan ennen kuin replika on yhteydessä, jokainen commit jää odottamaan, myös init-skriptien DDL. Siksi asetus tehdään vasta setup-vaiheessa.
- max\_prepared\_transactions (esim. 64) on asetettava sekä primaryyn että replikaan. Replika ei käynnisty, jos arvo on pienempi kuin primaryssa, ja 2PC ei toimi oletusarvolla 0.
- pg\_basebackup kopioi myös postgresql.auto.conf:n. Replikan configiin lisätään `synchronous_standby_names = ''`, muuten promotoitu replika jää odottamaan omaa standbyä.
- Healthcheck tehdään muodossa `pg_isready -h 127.0.0.1`. Init-vaiheen väliaikainen palvelin vastaa unix-socketiin, joten ilman -h-valitsinta riippuvat kontit käynnistyvät liian aikaisin.
- Logical replication vaatii pääavaimen jokaiseen julkaistuun tauluun, eikä CREATE SUBSCRIPTION -lausetta voi ajaa transaktiolohkossa.
- Repoon tarvitaan `.gitattributes`, jossa on rivi `*.sh text eol=lf`. Muuten Windowsilla kloonatut skriptit hajoavat CRLF-rivinvaihtoihin.
- `docker compose down -v` nollaa kaiken. Vanha replikan volume ei toimi uuden primaryn kanssa.

## Sovelluskerros: reititys ja käyttäjäskenaariot

Node.js/Express toimii sekä alueellisena routerina että 2PC-koordinaattorina (Part 1 luku 6.1). Kaikki tietokantakutsut kulkevat yhden router-moduulin kautta, jotta reitityslogiikka on yhdessä paikassa.

**Router**

- Jokaiselle 9 solmulle tehdään connection pool kahdella DB-roolilla (pb\_app ja pb\_admin).
- `readTx(region)` lukee replikasta ja siirtyy primaryyn, jos replika ei vastaa. `writeTx(region)` kirjoittaa aina primaryyn tai promotoituun replikaan.
- Read-your-writes: käyttäjän lukemat ohjataan primaryyn 5 sekunnin ajan kirjoituksen jälkeen. synchronous\_commit=on takaa, että muutos on tallessa replikassa, mutta ei sitä, että se näkyy siellä heti.
- Jokainen transaktio alkaa kutsulla `set_config('app.role', …, true)` ja vastaavilla, jotta RLS tietää, kuka kysyy.
- Jokaiseen API-vastaukseen liitetään trace (alue, solmu, operaatio ja kesto millisekunteina). Frontendin Database activity -paneeli näyttää sen samaan tapaan kuin mockupien violetit laatikot, joten backend näkyy videolla suoraan.
- Health monitor tarkistaa 3 sekunnin välein solmujen tilan ja pg\_stat\_replication-näkymän. Jos replika on ollut alhaalla yli 10 sekuntia, primary vaihdetaan asynkroniseksi (`synchronous_standby_names = ''`). Synkroninen tila palautetaan, kun replika on taas streaming-tilassa (Part 1 luku 12.1).

| Skenaario (Part 1 kuva) | Mitä tietokannoissa tapahtuu | Prioriteetti |
| --- | --- | --- |
| 1. Kirjautuminen ja maan valinta (kuva 1) | Maa määrää kotialueen. Käyttäjä haetaan vain sen alueen tietokannasta SECURITY DEFINER -funktiolla. JWT sisältää roolin ja kotialueen. | pakollinen |
| 2. Rekisterinumerohaku (kuva 2) | Registry-mock palauttaa mallin. Yhteensopivat osat luetaan oman alueen catalog-kopiosta, listaukset rinnakkain neljän alueen replikoista (Promise.allSettled, 2 s timeout). Hinnat muunnetaan ostajan valuuttaan. | pakollinen (lukeminen) |
| 3. CSV-tuonti (kuva 3) | Rivit validoidaan: OE-numero catalogia vasten, määrä, hinta ja varasto. Julkaisu tehdään yhdessä transaktiossa myyjän alueen primaryyn (upsert sku:n mukaan, remote\_apply). | pakollinen (muokkaus) |
| 4. Kassa kahden alueen yli (kuva 4) | Varaus, SELECT … FOR UPDATE ja 2PC ostajan ja myyjien alueisiin | pakollinen, backendin ydin |
| 5. Region overview (kuva 5) | Admin avaa yhteyden valittuun alueeseen. Näkyvissä pg\_stat\_replication ja lag, datamäärät replikasta, catalogin versio ja viimeisimmät tilaukset ilman henkilötietoja. Aluevaihto kirjataan audit-lokiin. | suositeltu |
| 6. Myyjän tilaukset ja Mark shipped | 2PC päivittää seller\_orderin myyjän alueessa ja deliveryn ostajan alueessa | lisä, näyttää tiedonjaon |

Rekisterihaku tehdään erillisenä vehicle-registry-konttina, joka esittää ulkoista API:a. Jos se on alhaalla, ostaja valitsee merkin ja mallin käsin oman alueen catalog-kopiosta (Part 1 luvut 10.1 ja 10.5).

## Rinnakkaisuus, 2PC ja lukitus

Uniikin osan kaksoismyynti estetään kahdella kerroksella: 10 minuutin varauksella koriin lisättäessä sekä rivilukolla ja 2PC:llä kassalla (Part 1 luku 13, R3 ja R8).

**Varaus koriin lisättäessä**

1. `POST /api/cart` lukitsee myyjän alueen primaryssa varastorivin: `SELECT … FROM stock WHERE listing_id = $1 FOR UPDATE`.
2. Saatavuus lasketaan näin: quantity miinus muiden ostajien voimassa olevat varaukset. Jos osa on vapaana, lisätään reservation-rivi, jonka expires\_at on now() + 10 min.
3. cart\_item kirjoitetaan ostajan alueeseen erikseen. Jos se epäonnistuu, varaus vanhenee itsestään, joten tähän ei tarvita 2PC:tä.

**Kassa 2PC:llä**

1. Koordinaattori kirjoittaa twopc\_log-rivin tilassa pending ostajan alueeseen.
2. Osallistuja-alueet käydään läpi aina aakkosjärjestyksessä (FI, NO, PL, SE). Jokaisessa alueessa: BEGIN, `SET LOCAL lock_timeout = '5s'`, varastorivien lukitus listing\_id-järjestyksessä FOR UPDATE, saatavuuden tarkistus, varaston vähennys, varauksen poisto ja seller\_order- ja payout-rivien lisäys.
3. Ostajan alueessa lisätään samaan haaraan customer\_order, order\_line, payment ja delivery sekä tyhjennetään kori.
4. Jokainen haara päättyy `PREPARE TRANSACTION 'pb:FI:<txid>:PL'`. Tunniste kertoo koordinaattorialueen, transaktion ja osallistuja-alueen.
5. Kun kaikki haarat ovat PREPARED, twopc\_log-riville kirjoitetaan decision = commit. Tämä on commit-piste. Sen jälkeen jokaiseen alueeseen ajetaan COMMIT PREPARED.
6. Jos mikä tahansa vaihe epäonnistuu, kirjoitetaan decision = abort, valmiisiin haaroihin ajetaan ROLLBACK PREPARED ja mock-maksu perutaan.

**Palautuminen koordinaattorin kaatuessa.** Sovellus lukee käynnistyessään ja 30 sekunnin välein pg\_prepared\_xacts-näkymän kaikista alueista. Jos koordinaattorin lokissa on commit, ajetaan COMMIT PREPARED. Jos lokissa on abort tai ei päätöstä, ajetaan ROLLBACK PREPARED (presumed abort). Tämä toteuttaa Part 1 luvun 13 päätöslokin. Admin-näkymään tulee lista in-doubt-transaktioista ja Run recovery -nappi.

**Deadlockit.** PostgreSQL tunnistaa paikalliset deadlockit itse. Hajautetut deadlockit estetään resurssijärjestyksellä, koska alueet ja rivit lukitaan aina samassa järjestyksessä. lock\_timeout toimii timeout-pohjaisena varmistuksena (luento L05).

**Toteutushuomiot.** PREPARE TRANSACTION ei hyväksy parametreja, joten gid muodostetaan palvelimella eikä koskaan käyttäjän syötteestä. Prepared-transaktio irtoaa yhteydestä, joten COMMIT PREPARED voidaan ajaa mistä tahansa saman roolin yhteydestä.

**Kilpailudemo.** Skripti ostaa saman uniikin vaihdelaatikon kahdella ostajalla samaan aikaan: tamperelainen korjaamo ja tukholmalainen yksityisostaja, kuten Part 1 luvussa 13. Toinen onnistuu, toinen saa ilmoituksen "already sold", ja trace näyttää, että se odotti lukkoa.

## Palautteen korjaus: maksut ja tiedonjako alueiden välillä

Opettaja kysyi, miten maksut ja tieto liikkuvat alueiden välillä, kun osia tilataan toisesta alueesta. Prototyypissä vastaus on, että kassan 2PC kirjoittaa jokaiselle myyjälle oman tilauskopion ja tilitysrivin myyjän alueeseen. Tämä kannattaa näyttää videolla erikseen.

- Ostaja maksaa koko tilauksen kerran omassa valuutassaan. payment-rivi on ostajan alueessa ja sisältää vain maksupalvelun viitteen, ei korttitietoja (PCI DSS, Part 1 luku 11.3).
- Jokaiselle myyjälle syntyy samassa 2PC-transaktiossa seller\_order ja seller\_order\_line myyjän alueeseen. Myyjä näkee omat tilauksensa omasta alueestaan ilman pääsyä ostajan alueeseen.
- seller\_orderiin kopioidaan vain toimitukseen tarvittavat tiedot (nimi, postinumero, kaupunki, maa) ja pseudonyymi ostajaviite. Tämä on GDPR:n tietojen minimointia (luku 11.1).
- payout-rivi tallennetaan myyjän alueeseen myyjän valuutassa: brutto, PartBridgen provisio (esim. 8 %), netto ja tilaushetken valuuttakurssi. Tilitys myyjälle tehdään myyjän alueessa omana prosessinaan.
- Valuuttakurssit ovat catalog-db:n fx\_rate-taulussa, joka replikoituu kaikkiin alueisiin. Jokainen alue muuntaa hinnat samoilla kursseilla ilman keskitettyä kutsua.
- Toimituksen tila kulkee toiseen suuntaan. Kun myyjä merkitsee lähetyksen lähetetyksi, 2PC päivittää seller\_orderin myyjän alueessa ja deliveryn ostajan alueessa.
- Norjaan ja Islantiin menevät lähetykset EU-maista merkitään tullattaviksi (luku 11.2).

## Pääsynhallinta

Part 1 luvun 5 tasot toteutetaan tietokannassa itsessään, jotta sovelluksen bugi ei voi paljastaa toisen käyttäjän dataa.

| DB-rooli | Käyttö | Oikeudet |
| --- | --- | --- |
| postgres | vain setup ja seed | superuser |
| pb\_app | sovellus: ostajat, myyjät, asiakaspalvelu | SELECT, INSERT ja UPDATE kauppatauluihin, RLS päällä, ei lukuoikeutta password\_hash-sarakkeeseen |
| pb\_admin | admin-näkymä | pg\_monitor, SELECT vain ei-henkilötietoihin (ei buyer\_private, seller\_orderista sarakeoikeudet ilman ship\_to-sarakkeita), pg\_promote, ALTER SYSTEM ON PARAMETER synchronous\_standby\_names |
| replicator | streaming replication | REPLICATION |
| catalog\_repl | logical replication | REPLICATION ja SELECT catalog-tauluihin |

**Row-level security**

- Sovellus asettaa jokaisen transaktion alussa kontekstimuuttujat app.role, app.user\_id, app.buyer\_id ja app.seller\_id. Policyt lukevat ne apufunktioilla, kuten app\_role().
- listing: myyjä muokkaa vain omiaan (Part 1:n seller\_own\_listings-policy), ostajat näkevät vain aktiiviset listaukset.
- customer\_order: näkyy omalle ostajalle ja asiakaspalvelulle. order\_line, payment ja delivery perivät säännön EXISTS-alikyselyllä customer\_order-tauluun.
- seller\_order ja payout: näkyvät vain omalle myyjälle ja asiakaspalvelulle.
- buyer\_private: näkyy vain ostajalle itselleen ja asiakaspalvelulle, ja jokainen asiakaspalvelun luku kirjataan audit-lokiin.
- Kirjautuminen tehdään SECURITY DEFINER -funktiolla auth\_lookup(email), joten pb\_app ei voi lukea muiden salasanatiivisteitä.

**Audit log.** Taulu on append-only: trigger estää UPDATE-, DELETE- ja TRUNCATE-operaatiot. Lokiin kirjataan adminin aluevaihdot, asiakaspalvelun henkilötietoluvut ja replikan promootiot.

**Vain tuotannossa** (mainitaan READMEssa): TLS, OAuth 2.0 ja OIDC, MFA sekä levyjen salaus. Prototyypissä kirjautuminen tehdään sähköpostilla, salasanalla ja JWT:llä.

## Mock-data

Data generoidaan Node-skriptillä kiinteällä siemenellä (seeded PRNG), joten jokainen asennus saa saman datan. Setup-kontti syöttää sen tietokantoihin ensimmäisellä käynnistyksellä.

| Data | Määrä | Sijainti |
| --- | --- | --- |
| Ajoneuvomallit (Golf VII, Octavia III, Corolla, XC60 …) | n. 70 | catalog |
| Osat (OE-osat ja aftermarket: ATE, TRW, Bosch …) | n. 3 000 | catalog |
| Yhteensopivuudet | n. 13 000 | catalog |
| Myyjät (Puolan alueella eniten purkamoja) | n. 185 | myyjän alue |
| Varastot | n. 280 | myyjän alue |
| Listaukset ja varastorivit | n. 45 000 | myyjän alue |
| Ostajat (yksityiset ja korjaamot) | n. 5 500 | ostajan alue |
| Tilaukset 90 päivältä, 30 % alueiden välisiä | n. 5 000, lisäksi seller\_orderit ja payoutit | ostajan ja myyjän alueet |
| Arvostelut | n. 6 000 | myyjän alue |
| Rekisterinumerot | n. 250 per maa | registry-mock |

**Showcase-data mockupeista**, jotta demo näyttää samalta kuin Part 1:n kuvat:

- ABC-123 (FI) on Volkswagen Golf VII 1.6 TDI vuodelta 2015, moottorikoodi CXXB.
- Brake caliper, front left (OE 5Q0615123) on listattu myyjiltä Baltic Auto Parts (Poznań, käytetty), Purkaamo Lahti, Nordic Brakes AB (Malmö), Varaosa Center (Tampere) ja Tallinn Parts OÜ.
- Gearbox DSG 7-speed (OE 0AM300057) on Baltic Auto Partsilla varastossa tasan 1 kpl kilpailudemoa varten.
- Gearbox oil G 052 182 ja Clutch fork seal set ovat Varaosa Centerillä.

**Demotunnukset** (sama salasana kaikilla, esim. demo1234):

| Tunnus | Rooli | Alue |
| --- | --- | --- |
| workshop@tampere-auto.fi | korjaamo (Workshop Tampere Oy) | FI |
| mikko@example.fi | yksityisostaja | FI |
| anna@example.se | yksityisostaja (Tukholma) | SE |
| sales@balticautoparts.pl | myyjä, purkamo Poznańissa | PL |
| myynti@varaosacenter.fi | myyjä | FI |
| cs.fi@partbridge.eu | asiakaspalvelu | FI |
| admin@partbridge.eu | ylläpitäjä | FI |

**Vinkit**

- Laske bcrypt-tiiviste kerran ja käytä sitä kaikille generoiduille käyttäjille. Muuten seed kestää minuutteja.
- Syötä data monirivisillä INSERT-lauseilla. Yhdessä lauseessa saa olla enintään 65 535 parametria.
- Aja lopuksi setval(pb\_id\_seq), jotta sovelluksen uudet rivit eivät törmää seed-datan ID:ihin.

## Frontend

Express palvelee staattisen yhden sivun sovelluksen (HTML ja vanilla JS -moduulit ilman build-vaihetta), ja ulkoasu otetaan mockupeista: teal #0f5b61, beige tausta ja valkoiset kortit. Reactia tai Astroa voi käyttää, jos joku osaa sen paremmin, mutta build-vaihe lisää Docker-työtä.

| Näkymä | Rooli | API | Mockup |
| --- | --- | --- | --- |
| Login ja maan valinta, demotunnusnapit | kaikki | POST /api/auth/login | kuva 1 |
| Search parts | ostaja, korjaamo | GET /api/vehicles/lookup, GET /api/search | kuva 2 |
| Cart ja checkout: varausajastin, toimitukset myyjittäin, ALV, maksutapa | ostaja, korjaamo | /api/cart, POST /api/checkout | kuva 4 |
| Orders: tilaukset ja toimitusten tila | ostaja | GET /api/orders | – |
| Products ja Import (lataus, tarkistus, julkaisu) | myyjä | /api/seller/listings, /api/seller/import/\* | kuva 3 |
| Seller orders, payoutit ja Mark shipped | myyjä | /api/seller/orders | – |
| Region overview, catalog master ja in-doubt-transaktiot | admin | /api/admin/\* | kuva 5 |
| Audit log | admin | GET /api/admin/audit | – |
| Database activity -paneeli | kaikki | trace jokaisesta vastauksesta | violetit laatikot |

CSV-tiedosto luetaan selaimessa FileReaderilla ja lähetetään JSON-tekstinä, joten tiedostojen latauskirjastoa (multer) ei tarvita. Import-näkymään tulee myös Download sample CSV -linkki. Se generoi tiedoston catalogin oikeista OE-numeroista ja lisää muutaman virheellisen rivin, jotta validointi näkyy demossa.

## Työnjako

Joona kirjoittaa koko ohjelmakoodin. Miro, Samuel ja Tommi vastaavat dokumentaatiosta, mock-datan sisällöstä, testauksesta ja videosta. Part 2:ssa palautetaan vain linkki koodiin ja video, joten dokumentaatio tarkoittaa READMEa ja koodin dokumentaatiota, ei erillistä raporttia.

| Rooli | Tekijä | Tehtävät | Valmis, kun |
| --- | --- | --- | --- |
| Ohjelmakoodi | Joona | Kaikki koodi: Docker Compose ja init-skriptit, skeemat ja RLS, router, haku, kori, 2PC ja recovery, mock-datan generaattori, frontend ja JSDoc-kommentit | Testilista menee läpi |
| Dokumentaatio | sovitaan | README: käynnistysohje, demotunnukset, arkkitehtuuri ja Part 1 -lukujen vastaavuus, tuotannon lisäosat ja rajoitukset, kirjastojen lähdeviitteet, AI-ilmoitus ja Contributions-osio. Lisäksi JSDoc-kattavuuden tarkistus. | Joku projektia tuntematon saa järjestelmän käyntiin READMEn avulla |
| Data ja testaus | sovitaan | Mock-datan sisältö JSON-tiedostoina: automallit ja moottorikoodit, osakategoriat ja hintatasot, myyjien nimet, kaupungit sekä etu- ja sukunimet maittain. Sample-CSV:t tahallisine virheineen. Testilistan ajo omalla koneella jokaisessa portissa, bugit GitHub issueina ja puhdas asennus Windowsilla ja Macilla. | Testilista on ajettu puhtaalla asennuksella |
| Video | sovitaan | Käsikirjoitus ja demopolku (tunnukset, rekisterinumerot, komennot), nauhoitus ja leikkaus. Puheosuudet jaetaan kaikille. | Enintään 10 min video valmis |

**Rajapinnat roolien välillä**

- Joona määrittää vaiheessa 0 mock-datan JSON-muodot, jotta datan sisältöä voidaan tehdä samaan aikaan koodin kanssa.
- Testaaja saa jokaisesta portista version (Git-tagi) ja raportoi tulokset ennen seuraavaa vaihetta.
- Dokumentoija ja videon tekijä käyttävät testilistaa ja demotunnuksia pohjana, joten ne pidetään READMEssa ajan tasalla.

**Riskit**

- Joona on ainoa, joka tuntee koodin. Jos hän sairastuu tai aikataulu venyy, muut eivät voi jatkaa. Lievennys: koodi GitHubiin päivittäin, ja testaaja ajaa järjestelmää omalla koneellaan alusta asti.
- Työmäärä jakautuu epätasaisesti, koska koodi on selvästi suurin osa. Sopikaa jako yhdessä ja kirjatkaa se READMEn Contributions-osioon, jos kurssi arvioi yksilöiden osuuksia.
- Videon tekijöiden täytyy saada järjestelmä käyntiin omalla koneellaan (Docker Desktop), tai nauhoitus tehdään Joonan koneella yhdessä.

**Rajapinnat (API)**

| Reitti | Kuvaus |
| --- | --- |
| POST /api/auth/login, /api/auth/register | kirjautuminen ja rekisteröinti kotialueeseen |
| GET /api/vehicles/lookup?country&plate | registry ja mallin tunnistus |
| GET /api/vehicles/makes, /api/vehicles/models | manuaalinen mallivalinta |
| GET /api/search?modelId&q&condition&maxDays&countries&sort | hajautettu haku |
| GET, POST, PATCH, DELETE /api/cart | kori ja varaukset |
| POST /api/checkout | 2PC-tilaus |
| GET /api/orders, /api/orders/:id | ostajan tilaukset |
| GET, PATCH /api/seller/listings | omat listaukset |
| POST /api/seller/import/validate ja /publish, GET /api/seller/import/sample.csv | CSV-tuonti |
| GET /api/seller/orders, POST /api/seller/orders/:id/ship | myyjän tilaukset ja lähetys 2PC:llä |
| GET /api/admin/regions, /api/admin/regions/:code | region overview |
| POST /api/admin/regions/:code/promote | failover |
| POST /api/admin/catalog/publish | catalog-päivitys alueisiin |
| GET /api/admin/twopc, POST /api/admin/twopc/recover | in-doubt-transaktiot |
| GET /api/admin/audit | audit log |

## Vaiheistus ja riippuvuudet

Työ etenee viidessä vaiheessa, ja seuraavaan vaiheeseen siirrytään vasta, kun portin ehto täyttyy. Koodi on kriittisellä polulla. Muut roolit eivät odota sitä: datan JSON-tiedostot, README-runko ja käsikirjoitus aloitetaan heti vaiheessa 0 sovittujen muotojen pohjalta.

*[Kaavio: Joona koodaa, muut roolit etenevät rinnalla samoissa porteissa (vaiheistus · 5 vaihetta, 4 porttia, rooleittain)]*

Palautuspäivä ei ole tiedossa, joten vaiheille ei ole merkitty päivämääriä. Lisätkää ne, kun deadline on selvä.

## Testaus ja vikademot

Jokainen Part 1:n vaatimus R1–R8 testataan yhdellä toistettavalla kokeella, ja samat kokeet toimivat videon demoina. Testilista ajetaan läpi puhtaalla asennuksella (`docker compose down -v` ja `docker compose up --build`).

| Testi | Miten | Odotettu tulos | Vaatimus |
| --- | --- | --- | --- |
| Replikointi | `SELECT application_name, sync_state FROM pg_stat_replication` primaryssa | fi\_replica, sync | R4 |
| Catalog-kopio | Admin: Publish catalog update | Uusi versio näkyy kaikissa neljässä alueessa sekunneissa | R1 |
| Listausmuutos | Myyjä muuttaa hintaa, ostaja hakee heti | Uusi hinta näkyy replikasta heti (remote\_apply) | R2 |
| Kaksoismyynti | Kilpailudemoskripti | Yksi osto onnistuu, toinen saa ilmoituksen already sold | R3 |
| Replika kaatuu | `docker compose stop fi-replica` | Lukemat siirtyvät primarylle, n. 10 s jälkeen async-tila, kirjoitukset jatkuvat | R4 |
| Primary kaatuu | `docker compose stop fi-primary`, sitten Promote replica | Haku toimii koko ajan, kirjoitukset jatkuvat promootion jälkeen | R4 |
| Alue kaatuu | `docker compose stop no-primary no-replica` | Haku palauttaa 3/4 alueen tulokset ja varoituksen, muut alueet toimivat normaalisti | R5 |
| Catalog kaatuu | `docker compose stop catalog-db` | Haku toimii paikallisista kopioista | R1, R5 |
| Koordinaattori kaatuu | Kassa vikaparametrilla (vain demotilassa), joka jättää haarat PREPARED-tilaan | Admin näyttää in-doubt-transaktion ja lukitun varaston, recovery ratkaisee ne | R8 |
| Henkilötiedot | Admin avaa alueen | Ostajien nimiä ei näy, aluevaihto näkyy audit-lokissa | R6 |
| RLS | Myyjä yrittää muokata toisen myyjän listing\_id:tä | 0 riviä, API palauttaa 404 | Part 1 luku 5.2 |

Vikaparametri (esim. otsake X-Fault) sallitaan vain, kun ympäristömuuttuja ALLOW\_FAULT\_INJECTION=true. Se mainitaan READMEssa, jotta opettaja voi toistaa demon.

## Videon rakenne (max 10 min)

Video näyttää ensin skenaariot käyttäjän silmin ja sitten saman asian tietokantojen näkökulmasta Database activity -paneelista. Backend painottuu arvioinnissa, joten noin puolet ajasta kuluu transaktioihin ja vikatilanteisiin.

1. 0:00–0:45: mikä PartBridge on ja mitä prototyyppi kattaa; arkkitehtuurikuva.
2. 0:45–1:45: `docker compose up`, 9 tietokantaa, setup-kontin loki ja pg\_stat\_replication.
3. 1:45–3:15: ostaja kirjautuu Suomesta, hakee ABC-123 ja saa tulokset neljästä alueesta; Database activity -paneeli.
4. 3:15–5:00: korjaamo lisää koriin Puolan vaihdelaatikon (10 min varaus) ja suomalaisia osia, kassa 2PC:llä. Näytetään PREPARE ja COMMIT tracessa sekä seller\_order ja payout Puolan alueessa (palautteen korjaus).
5. 5:00–6:15: myyjä tuo CSV:n, validointi näyttää virheet, julkaisu; hinnanmuutos näkyy ostajalle heti.
6. 6:15–7:30: kilpailudemo ja 2PC-recovery.
7. 7:30–9:00: admin näkee region overview'n; replika alas → async-tila, primary alas → promote, Norjan alue alas → haku 3/4 alueesta.
8. 9:00–10:00: tuotannon lisäosat (Patroni, Redis, Kafka, OpenSearch, TLS, OAuth) ja yhteenveto.

Vikademoissa odotetaan helposti 10–20 sekuntia, joten harjoitelkaa ne etukäteen ja leikatkaa odotukset pois.

## Palautus ja muistilista

Palautukseen tarvitaan linkki koodiin ja enintään 10 minuutin video. Alla olevat kohdat kannattaa käydä läpi ennen palautusta.

- [ ] GitHub-repo, joka on julkinen tai jaettu opettajalle; linkki palautukseen.
- [ ] README: käynnistys (`docker compose up --build`, http://localhost:3000), demotunnukset, Part 1 -lukujen vastaavuus tiedostoihin, tuotannon lisäosat ja vikademojen komennot.
- [ ] JSDoc jokaiseen funktioon: lyhyt kuvaus, @param ja @returns, koska ohje vaatii syötteen ja tuloksen kuvauksen.
- [ ] Viitteet käytettyihin kirjastoihin READMEen: express, pg, bcryptjs, jsonwebtoken, csv-parse sekä postgres:16- ja node:22-imaget.
- [ ] Puhdas asennus toisella koneella ennen palautusta (`docker compose down -v` ja `docker compose up --build`).
- [ ] Video enintään 10 min, linkki palautukseen.
- [ ] AI-käytön ilmoitus samaan tapaan kuin Part 1:ssä, jos AI-työkaluja käytetään koodissa tai suunnittelussa.

Avoimet kysymykset: palautuspäivä, kuka tallentaa videon ja kuka ottaa dokumentaation, datan ja testauksen sekä videon roolit.
