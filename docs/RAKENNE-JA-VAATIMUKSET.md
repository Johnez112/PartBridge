# PartBridge – ohjelman rakenne ja kurssin vaatimukset

Tämä dokumentti selittää, miten prototyyppi on rakennettu ja **miten se täyttää Part 2:n vaatimukset**.
Jokaisen osion lopussa on **🎤 Sano videolla** -kohta: lyhyt lause, joka kannattaa sanoa ääneen, jotta
opettaja voi rastittaa vaatimuksen suoraan videolta. Arvosanassa painottuu backend, joten backend-asiat
on kerrottu tarkimmin.

Videon kulku on kuvattu tiedostossa [OHJE-VIDEO.md](OHJE-VIDEO.md); tämä dokumentti kertoo, *mitä*
kussakin kohdassa kannattaa korostaa.

## Vaatimukset yhdellä silmäyksellä

| Kurssin vaatimus | Miten täytetään | Missä näkyy videolla |
| --- | --- | --- |
| Seuraa Part 1 -suunnitelmaa | Sama arkkitehtuuri, aluejako, ERD:n taulut, replikointi, 2PC ja lukitus (Part 1 luvut 6–9, 12–13) | koko video |
| Erilliset tietokannat | 9 erillistä PostgreSQL 16 -palvelinta Dockerissa | kohta 2 |
| Taulut / kokoelmat | 5 catalog-taulua + 21 aluetaulua (+ catalogin kopiot joka alueessa), PK:t, FK:t alueen sisällä, CHECK-rajoitteet | kohta 2 |
| Hyvä määrä mock-dataa | ~45 000 listausta, 5 500 ostajaa, 5 000 tilausta, 3 300 osaa, 11 300 yhteensopivuutta | kohdat 2 ja 7 |
| Datan osittaminen | Horisontaalinen (ostajan / myyjän alue) + vertikaalinen (`buyer_private`) | kohdat 2, 4, 7 |
| Datan replikointi | Streaming replication alueen sisällä (synkroninen) + logical replication catalogista | kohdat 2 ja 7 |
| Vähintään 2 skenaariota, luku ja muokkaus | 6 skenaariota, kaikki Part 1:n kuvista 1–5 + lähetys | kohdat 3–7 |
| Frontend | Mockupien näköinen web-sovellus, Database activity -paneeli | kohdat 3–7 |
| Ei plagiointia, viittaukset | Oma koodi; kirjastot ja algoritmit README:ssä | kohta 8 (maininta) |
| Koodin dokumentointi (input & output) | Jokaisessa 238 funktiossa JSDoc: kuvaus, `@param`, `@returns`; tarkistusskripti | kohta 8 (maininta) |
| Video max 10 min | [OHJE-VIDEO.md](OHJE-VIDEO.md) | – |

---

## 1. Arkkitehtuuri ja erilliset tietokannat

Koko järjestelmä käynnistyy komennolla `docker compose up --build` (tiedosto `docker-compose.yml`):

| Kontti | Rooli |
| --- | --- |
| `catalog-db` | Varaosaluettelon master: automallit, osat, yhteensopivuudet, valuuttakurssit |
| `fi-primary`, `fi-replica` | Suomen alue (Suomi, Viro) |
| `se-primary`, `se-replica` | Ruotsin alue (Ruotsi, Tanska) |
| `no-primary`, `no-replica` | Norjan alue (Norja, Islanti) |
| `pl-primary`, `pl-replica` | Puolan alue (Puola, Liettua, Latvia) |
| `vehicle-registry` | Ulkoisen rekisterinumerorajapinnan mock (Part 1 luku 10.1) |
| `setup` | Kertaluonteinen: kytkee synkronisen replikoinnin, luo catalogin tilaukset, syöttää mock-datan |
| `app` | Node.js/Express: alueellinen reititin, 2PC-koordinaattori, health monitor, käyttöliittymä |

Jokainen tietokanta on **oma PostgreSQL-palvelimensa omassa kontissaan ja omalla levyllään**, ei vain
eri skeema samassa palvelimessa. Tämä on välttämätöntä, koska streaming replication kopioi kokonaisen
palvelimen.

Sovelluksen kaikki tietokantayhteydet kulkevat yhden moduulin kautta: `app/src/db/router.js`. Se päättää
jokaiselle kyselylle, mihin alueeseen ja mihin palvelimeen (primary vai replika) se menee.

🎤 **Sano videolla:** *"Prototyypissä on yhdeksän erillistä PostgreSQL-tietokantapalvelinta: catalog-master
ja neljä aluetta, joissa jokaisessa primary ja replika. Ne ajetaan Dockerilla samalla koneella, mutta ne
ovat täysin erillisiä tietokantoja, kuten tehtävä vaatii."*

## 2. Tietomalli ja taulut

Skeemat: `db/sql/catalog-tables.sql`, `db/sql/region-schema.sql`, oikeudet `db/sql/region-security.sql`.

Part 1:n ERD:n kaikki entiteetit ovat mukana: Buyer, Seller, Warehouse, Listing, Stock, Part,
Vehicle_model, Compatibility, Order (`customer_order`, koska ORDER on SQL:n varattu sana), Order_line,
Payment, Delivery ja Review. Lisäksi toteutus tarvitsi:

| Lisätaulu | Miksi |
| --- | --- |
| `buyer_private` | Henkilötiedot erillään (vertikaalinen fragmentointi, Part 1 luku 5.5) |
| `app_user` | Kirjautuminen: sähköposti, bcrypt-tiiviste, rooli |
| `reservation` | 10 minuutin varaus koriin lisättäessä (Part 1 luku 13) |
| `cart_item` | Ostoskori |
| `seller_order`, `seller_order_line`, `payout` | Myyjän kopio tilauksesta ja tilitys (opettajan palaute) |
| `fx_rate`, `catalog_version` | Valuuttakurssit ja catalogin versio, replikoidaan kaikkiin alueisiin |
| `twopc_log` | 2PC-koordinaattorin päätösloki |
| `audit_log` | Muuttumaton audit-loki (Part 1 luku 5.6) |
| `erp_api_key` | Myyjän varastojärjestelmän API-avain (Part 1 luku 5.1) |

**ID-malli:** jokaisen rivin tunnisteeseen on koodattu alue: `id = alueen numero × 10⁹ + juokseva numero`
(FI = 1, SE = 2, NO = 3, PL = 4). Esimerkiksi `4000000263` on Puolan alueen rivi. Router päättelee
pelkästä ID:stä oikean tietokannan, joten suomalaisen tilauksen rivi voi viitata puolalaiseen
listaukseen ilman keskitettyä hakua (Part 1 luku 12: "id tag with their corresponding country").

🎤 **Sano videolla:** *"Taulut seuraavat Part 1:n tietomallia. Jokaisen rivin ID:hen on koodattu alue,
joten sovellus tietää ID:stä suoraan, missä tietokannassa rivi on."*

## 3. Mock-data

Generaattori `app/src/seed/` tuottaa joka asennuksella täsmälleen saman datan (siemennetty
satunnaislukugeneraattori). Sisältö luetaan tiedostoista `seed-data/*.json`.

| Data | Määrä | Sijainti |
| --- | --- | --- |
| Automallit (moottoreittain) | 77 | catalog → kaikki alueet |
| Osat / yhteensopivuudet | ~3 300 / ~11 300 | catalog → kaikki alueet |
| Myyjät / varastot | 185 / ~270 | myyjän alue (Puolassa eniten purkamoja) |
| Listaukset + varastorivit | ~45 000 | myyjän alue |
| Ostajat (yksityiset ja korjaamot) + käyttäjät | ~5 500 / ~5 700 | ostajan alue |
| Tilaukset 90 päivältä, ~30 % alueiden välisiä | 5 000 + ~6 000 myyjätilausta ja tilitystä | ostajan ja myyjän alueet |
| Arvostelut | 6 000 | myyjän alue |
| Rekisterinumerot | 250 / maa | rekisteri-mock |

Mukana on mockupien showcase-data: `ABC-123` = VW Golf VII 1.6 TDI, Baltic Auto Partsin ainoa
DSG-vaihdelaatikko jne.

🎤 **Sano videolla:** *"Mock-dataa on kymmeniätuhansia rivejä: noin 45 000 listausta, 5 500 ostajaa ja
5 000 tilausta, jotka on jaettu alueisiin samalla tavalla kuin tuotannossa."* (Näytä admin-näkymän
*Data in this region* -kortti.)

## 4. Datan osittaminen (fragmentointi)

| Data | Missä | Fragmentointi |
| --- | --- | --- |
| Varaosaluettelo (`part`, `vehicle_model`, `compatibility`, `fx_rate`) | catalog-db + kopio joka alueessa | ei jaeta, replikoidaan |
| `buyer`, `app_user`, `cart_item` | ostajan kotialue | horisontaalinen |
| `buyer_private` (nimi, sähköposti, puhelin, osoite) | ostajan kotialue | **vertikaalinen** `buyer`-taulusta |
| `seller`, `warehouse`, `listing`, `stock`, `review`, `reservation` | myyjän alue | horisontaalinen |
| `customer_order`, `order_line`, `payment`, `delivery` | ostajan alue | horisontaalinen |
| `seller_order`, `seller_order_line`, `payout` | myyjän alue | horisontaalinen |

Käytännössä: kun valitset kirjautumisessa maan, se määrää kotialueen (Viro → Suomen alue), ja käyttäjä
haetaan **vain** sen alueen tietokannasta. Väärällä maalla kirjautuminen epäonnistuu.

🎤 **Sano videolla:** *"Data on jaettu horisontaalisesti: ostajat ja tilaukset ovat ostajan kotialueella,
myyjät, listaukset ja varastosaldot myyjän alueella. Henkilötiedot on lisäksi jaettu vertikaalisesti omaan
tauluunsa, johon admin-roolilla ei ole pääsyä. Näin henkilötiedot pysyvät kotialueella (vaatimus R6)."*

## 5. Datan replikointi

**Streaming replication alueen sisällä** (`db/primary/init.sh`, `db/replica/entrypoint.sh`, `app/src/setup/index.js`):

- Jokainen replika kloonataan primarystä (`pg_basebackup`) ja pysyy ajan tasalla WAL-virran avulla.
- Replikointi on **synkroninen** (`synchronous_standby_names = 'FIRST 1 (fi_replica)'`): vahvistettu tilaus
  on tallessa kahdella palvelimella (R4).
- Synkronisuus valitaan transaktiokohtaisesti: tilaukset `on`, listaus- ja varastomuutokset
  `remote_apply` (muutos näkyy replikasta heti, R2), myyjäprofiili `local` (Part 1:n taulukossa async).
- **Lukemat menevät replikoille, kirjoitukset primarylle.** Käyttäjän omat lukemat ohjataan 5 s ajan
  kirjoituksen jälkeen primarylle (read-your-writes).

**Logical replication catalogista alueisiin:**

- catalog-db julkaisee taulut (`CREATE PUBLICATION catalog_pub`), ja jokaisen alueen primary tilaa ne
  (`CREATE SUBSCRIPTION`). Replika saa catalogin vielä streamingin kautta.
- Haku lukee yhteensopivuudet oman alueen paikallisesta kopiosta, eikä se tarvitse keskitettyä tietokantaa.
  Catalogin voi kaataa, ja haku toimii silti.

🎤 **Sano videolla:** *"Käytämme kahta replikointia kuten Part 1:ssä: alueen sisällä synkronista streaming
replicationia primarystä replikaan, ja varaosaluettelolle logical replicationia catalog-tietokannasta
kaikkiin neljään alueeseen. Kun julkaisen catalogiin uuden version, se näkyy kaikissa alueissa
millisekunneissa."*

## 6. Transaktiot: two-phase commit (backendin ydin)

Koodi: `app/src/services/twopc.js` (koordinaattori), `app/src/services/checkout.js` (kassa).

Kun suomalainen korjaamo ostaa puolalaisen vaihdelaatikon ja suomalaisia osia:

1. Koordinaattori kirjoittaa ostajan alueeseen `twopc_log`-rivin tilassa *pending*.
2. Osallistujat käydään läpi **aina samassa järjestyksessä** (FI, NO, PL, SE). Jokaisessa alueessa:
   varastorivit lukitaan (`SELECT … FOR UPDATE`), saatavuus tarkistetaan uudelleen, saldo vähennetään ja
   varaus poistetaan. Myyjän alueeseen syntyy `seller_order` ja `payout`, ostajan alueeseen
   `customer_order`, `order_line`, `payment` ja `delivery`.
3. Jokainen haara päättyy `PREPARE TRANSACTION 'pb:FI:<txid>:PL'`.
4. Kun kaikki ovat valmiita, lokiin kirjoitetaan *commit* (commit-piste), ja jokaisessa alueessa ajetaan
   `COMMIT PREPARED`.
5. Jos jokin epäonnistuu, lokiin kirjoitetaan *abort* ja valmiit haarat perutaan `ROLLBACK PREPARED`illa.
   Mock-maksu mitätöidään.

**Koordinaattorin kaatuminen (Part 1 luku 13):** sovellus lukee käynnistyessään ja 30 s välein kaikkien
alueiden `pg_prepared_xacts`-näkymän. Jos päätös on *commit*, tehdään `COMMIT PREPARED`; jos *abort* tai
päätöstä ei ole, tehdään `ROLLBACK PREPARED` (presumed abort). Admin näkee keskeneräiset transaktiot ja
niiden lukitsemat varastorivit, ja voi ajaa recoveryn napista.

**Sama 2PC myös toiseen suuntaan:** kun myyjä merkitsee lähetyksen lähetetyksi, päivitetään yhtä aikaa
myyjän alueen `seller_order` ja ostajan alueen `delivery`.

🎤 **Sano videolla:** *"Alueiden välinen tilaus tehdään two-phase commitilla, ja tilaus joko onnistuu
kaikissa alueissa tai ei missään (R8). Paneelista näkyy PREPARE molemmissa alueissa, sitten
commit-päätös lokiin ja COMMIT PREPARED. Jos koordinaattori kaatuu kesken, päätöslokin avulla recovery
saattaa transaktion loppuun tai perii sen."*

## 7. Maksut ja tiedonjako alueiden välillä (opettajan palaute Part 1:stä)

Part 1:stä tuli palautetta, että maksujen ja tiedonjaon toiminta alueiden välillä jäi epäselväksi.
Prototyyppi vastaa siihen näin:

- Ostaja maksaa koko tilauksen **kerran omassa valuutassaan**. `payment` on ostajan alueessa ja sisältää
  vain maksupalvelun viitteen, ei korttitietoja (PCI DSS, Part 1 luku 11.3).
- Samassa 2PC:ssä jokainen myyjä saa oman `seller_order`in **omaan alueeseensa**, joten myyjä näkee
  tilauksensa koskematta ostajan alueeseen.
- `seller_order` sisältää vain toimitukseen tarvittavat tiedot ja **pseudonyymin ostajaviitteen**
  (`B-FI-…`): GDPR:n tietojen minimointi.
- `payout` myyjän valuutassa: brutto, PartBridgen 8 % provisio, netto ja tilaushetken valuuttakurssi.
- Valuuttakurssit ovat catalogissa ja replikoituvat kaikkiin alueisiin: kaikki laskevat samoilla kursseilla.
- Lähetykset EU-maista Norjaan ja Islantiin merkitään tullattaviksi (Part 1 luku 11.2).

🎤 **Sano videolla:** *"Tämä vastaa Part 1:n palautteeseen: ostaja maksaa kerran omassa valuutassaan, ja
samassa transaktiossa jokainen myyjä saa oman tilauskopionsa ja tilityksensä omaan alueeseensa omassa
valuutassaan. Myyjä näkee ostajasta vain pseudonyymin ja toimitusosoitteen."*

## 8. Rinnakkaisuus ja lukitus

- **Varaus koriin lisättäessä:** varastorivi lukitaan myyjän alueessa `FOR UPDATE`, ja ostajalle tehdään
  10 minuutin varaus. Toinen ostaja saa ilmoituksen "reserved by another buyer".
- **Kassalla** saatavuus tarkistetaan uudelleen lukon alla, joten uniikkia osaa ei voi myydä kahdesti (R3).
- **Deadlockit:** paikalliset PostgreSQL tunnistaa itse; hajautetut estetään lukitsemalla alueet ja rivit
  aina samassa järjestyksessä. `lock_timeout = 5 s` on varmistus.
- **Kilpailudemo:** `docker compose exec app node scripts/race-demo.js`: tamperelainen korjaamo ja
  tukholmalainen ostaja ostavat saman vaihdelaatikon samalla hetkellä (Part 1 luvun 13 esimerkki).

🎤 **Sano videolla:** *"Kun kaksi ostajaa yrittää ostaa saman uniikin vaihdelaatikon yhtä aikaa, rivilukko
päästää vain toisen läpi, ja toinen saa ilmoituksen, että osa on jo myyty."*

## 9. Vikasietoisuus (Part 1 luku 12.1)

Koodi: `app/src/services/health.js`, `app/src/db/router.js`, `app/src/services/admin.js`.

| Tilanne | Mitä tapahtuu | Vaatimus |
| --- | --- | --- |
| Replika kaatuu | Lukemat siirtyvät heti primarylle; ~10 s päästä primary vaihdetaan asynkroniseksi, jotta kirjoitukset eivät jää odottamaan; synkroninen tila palautuu, kun replika palaa | R4 |
| Primary kaatuu | Haku toimii replikasta; admin promotoi replikan uudeksi primaryksi (`pg_promote`). Promootio estetään, jos primary vielä vastaa (split brain) | R4 |
| Koko alue kaatuu | Haku palauttaa muiden kolmen alueen tulokset ja varoituksen; muut alueet toimivat normaalisti | R5 |
| Catalog kaatuu | Haku toimii alueiden paikallisista kopioista | R1, R5 |
| Rekisteri-API kaatuu | Ostaja valitsee merkin ja mallin käsin (Part 1 luku 10.5) | – |
| Koordinaattori kaatuu kesken 2PC:n | Recovery päätöslokin perusteella | R8 |

Tuotannossa failover olisi automaattinen (Patroni + etcd); prototyypissä se on manuaalinen admin-toiminto,
kuten Part 1:n luvun 8.2 taulukossa suunniteltiin.

🎤 **Sano videolla:** *"Jos replika kaatuu, health monitor huomaa sen ja vaihtaa primaryn asynkroniseksi, joten
palvelu jatkuu. Jos koko Norjan alue kaatuu, muut alueet toimivat ja haku kertoo, että tulokset ovat
kolmesta alueesta neljästä."*

## 10. Pääsynhallinta ja tietoturva (Part 1 luku 5)

- **Tietokantaroolit:** `pb_app` (sovellus), `pb_admin` (vain ei-henkilötiedot, valvontaoikeudet),
  `replicator` ja `catalog_repl` (vain replikointi), `postgres` vain asennukseen.
- **Row-level security** (`db/sql/region-security.sql`): sääntö on tietokannassa itsessään. Myyjä näkee ja
  muuttaa vain omia listauksiaan (Part 1:n `seller_own_listings`-policy), ostaja vain omia tilauksiaan, ja
  asiakaspalvelu vain oman alueensa tilauksia. Jos myyjä yrittää muokata toisen myyjän listausta, muutos
  koskee 0 riviin ja API palauttaa 404.
- **Salasanat** bcrypt-tiivisteinä; sovellus ei voi lukea tiivisteitä suoraan, vaan kirjautuminen tehdään
  `SECURITY DEFINER` -funktiolla. Kirjautumisen jälkeen JWT, jossa rooli ja kotialue.
- **Admin ei näe henkilötietoja:** ei oikeutta `buyer_private`-tauluun eikä toimitusosoitesarakkeisiin.
- **Audit-loki** on append-only (trigger estää muutokset). Sinne kirjautuvat adminin aluevaihdot,
  asiakaspalvelun henkilötietoluvut, replikan promootiot ja catalogin julkaisut.
- **ERP-rajapinta:** myyjän varastojärjestelmän API-avain voi päivittää vain oman myyjän saldoja ja hintoja.
- Tuotannossa lisäksi TLS, OAuth 2.0 / OpenID Connect, MFA ja levysalaus (README).

🎤 **Sano videolla:** *"Käyttöoikeudet on toteutettu tietokannassa itsessään row-level securityllä, joten
edes sovelluksen bugi ei voi näyttää toisen myyjän dataa. Admin ei näe asiakkaiden nimiä, ja jokainen
aluevaihto kirjautuu muuttumattomaan audit-lokiin."*

## 11. Frontend ja käyttäjäskenaariot

Käyttöliittymä (`app/public/`) on toteutettu Part 1:n mockupien mukaan: teal-väri, beige tausta ja
valkoiset kortit. Se on yhden sivun web-sovellus ilman build-vaihetta.

| # | Skenaario (Part 1) | Lukee | Muokkaa |
| --- | --- | --- | --- |
| 1 | Kirjautuminen maan valinnalla (kuva 1) | käyttäjä kotialueen kannasta | uuden tilin rekisteröinti kotialueeseen |
| 2 | Haku rekisterinumerolla (kuva 2) | rekisteri, catalog-kopio, 4 alueen replikat | – |
| 3 | CSV-tuonti (kuva 3) | catalog-kopio validointiin | listaukset ja saldot myyjän alueeseen |
| 4 | Kori ja kassa kahden alueen yli (kuva 4) | kori, listaukset | varaukset, tilaus 2PC:llä useaan alueeseen |
| 5 | Region overview (kuva 5) | replikoinnin tila, määrät replikasta, tilaukset | audit-loki, catalogin julkaisu, failover |
| 6 | Myyjän tilaukset ja lähetys | myyjän tilaukset ja tilitykset | lähetys 2PC:llä kahteen alueeseen |

Tehtävä vaatii kaksi skenaariota, jotka lukevat ja muokkaavat dataa. Toteutettuja on kuusi.

**Database activity -paneeli** jokaisen sivun alalaidassa näyttää jokaisesta toiminnosta, mikä alue,
palvelin (primary / replika / promotoitu) ja operaatio sitä palveli, ja kuinka kauan se kesti. Se vastaa
Part 1:n mockupien violetteja selityslaatikoita ja tekee backendin näkyväksi videolla.

🎤 **Sano videolla:** *"Toteutimme kaikki viisi Part 1:n käyttöliittymäkuvaa ja lisäksi myyjän tilausten
käsittelyn. Jokainen lukee ja muokkaa tietokantaa, ja alareunan paneelista näkyy, mitä tietokantoja kukin
toiminto käytti."*

## 12. Koodin dokumentointi ja lähteet

- **Jokaisessa funktiossa** on JSDoc-kommentti: lyhyt kuvaus, `@param` jokaiselle syötteelle ja `@returns`
  tulokselle, kuten tehtävä pyytää ("short descriptions of input & output"). Tarkistus:
  `node app/scripts/check-jsdoc.js` → *238 functions documented*.
- Jokaisen tiedoston alussa on kuvaus sen tehtävästä ja viittaus Part 1:n vastaavaan lukuun.
- **Lähteet:** käytetyt kirjastot (express, pg, bcryptjs, jsonwebtoken, csv-parse), Docker-imaget ja
  muualta otetut algoritmit (Mulberry32, Fisher–Yates) on listattu README:n kohdassa *Third-party software*.

🎤 **Sano videolla:** *"Koodi on dokumentoitu: jokaisella funktiolla on kuvaus sekä syötteiden ja
paluuarvon dokumentaatio, ja käytetyt kirjastot ja algoritmit on viitattu README:ssä."*

## Tiedostokartta

| Polku | Sisältö |
| --- | --- |
| `docker-compose.yml` | Kaikki kontit |
| `db/sql/catalog-tables.sql`, `catalog-master.sql` | Catalog-taulut, julkaisu, replikointirooli |
| `db/sql/region-schema.sql` | Aluetaulut ja ID-malli |
| `db/sql/region-security.sql` | Roolit, oikeudet, row-level security, audit-loki |
| `db/primary/init.sh`, `db/replica/entrypoint.sh` | Replikoinnin pystytys |
| `app/src/db/router.js` | Alueellinen reititin, 2PC-haarat, trace |
| `app/src/services/twopc.js` | 2PC-koordinaattori ja recovery |
| `app/src/services/checkout.js` | Kassa, maksu, myyjätilaukset, tilitykset |
| `app/src/services/cart.js` | Ostoskori ja varaukset |
| `app/src/services/search.js` | Hajautettu haku |
| `app/src/services/seller.js` | Listaukset, CSV-tuonti, lähetys |
| `app/src/services/admin.js` | Region overview, catalogin julkaisu, failover |
| `app/src/services/health.js` | Health monitor |
| `app/src/routes/` | REST-rajapinta |
| `app/src/seed/`, `seed-data/` | Mock-datan generaattori ja sisältö |
| `app/public/` | Käyttöliittymä |
| `app/scripts/race-demo.js`, `check-jsdoc.js` | Kilpailudemo, dokumentaation tarkistus |
