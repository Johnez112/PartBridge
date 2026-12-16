# PartBridge – videon käsikirjoitus ja kuvausohje

Palautukseen kuuluu **enintään 10 minuutin video**, joka näyttää, miten prototyyppi toimii. Arvosanassa
painottuu backend, joten noin puolet ajasta käytetään transaktioihin, replikointiin ja vikatilanteisiin.
Jokaisessa kohdassa näytetään ensin käyttäjän näkymä ja sitten sama asia tietokantojen näkökulmasta
sivun alalaidan violetista **Database activity** -paneelista.

Mitä kussakin kohdassa kannattaa sanoa vaatimuksista: [RAKENNE-JA-VAATIMUKSET.md](RAKENNE-JA-VAATIMUKSET.md).

Ennen kuvaamista järjestelmän pitää olla käynnissä kuvaajan koneella ([OHJE-RYHMALLE.md](OHJE-RYHMALLE.md)).

## Rakenne ja aikataulu

| # | Aika | Sisältö | Puhuja |
| --- | --- | --- | --- |
| 1 | 0:00–0:45 | Mikä PartBridge on, arkkitehtuuri | sovitaan |
| 2 | 0:45–1:45 | Käynnistys: 12 konttia, 9 tietokantaa, replikointi | sovitaan |
| 3 | 1:45–3:15 | Kirjautuminen ja rekisterinumerohaku neljästä alueesta | sovitaan |
| 4 | 3:15–5:00 | Kori ja kassa kahden alueen yli (2PC), myyjän tilaus ja tilitys | sovitaan |
| 5 | 5:00–6:15 | CSV-tuonti ja hinnanmuutos | sovitaan |
| 6 | 6:15–7:30 | Kilpailutilanne ja koordinaattorin kaatuminen (recovery) | sovitaan |
| 7 | 7:30–9:00 | Admin-näkymä ja vikatilanteet (replika, alue, primary) | sovitaan |
| 8 | 9:00–10:00 | Tuotannon lisäosat ja yhteenveto | sovitaan |

Kaikki ryhmäläiset puhuvat: jakakaa kohdat esimerkiksi kaksi kullekin.

## Valmistelu

- Nollaa data ennen jokaista kuvaussessiota:
  ```bash
  docker compose down -v
  docker compose up --build
  ```
  Odota rivi `[setup] done`.
- Selain: zoom noin 90 %, ikkuna koko näytön levyinen. Database activity -paneeli näkyy alalaidassa
  (otsikkoriviä klikkaamalla sen saa auki ja kiinni).
- Pidä valmiina terminaali repon kansiossa. Isonna terminaalin fontti, jotta teksti näkyy videolla.
- Kuvausohjelma: esim. OBS Studio, Windowsin Clipchamp tai macOS:n näytön tallennus (Cmd+Shift+5).
- Harjoitelkaa vikademot etukäteen. Niissä odotetaan 10–20 s; leikatkaa odotukset pois.

## Kuvausjärjestys (tärkeä)

Osa kohdista kuluttaa demodataa: uniikki vaihdelaatikko voidaan myydä vain kerran, ja primaryn failoverin
jälkeen data pitää nollata. Kuvatkaa siksi **erillisinä ottoina** tässä järjestyksessä ja yhdistäkää
editoinnissa oikeaan järjestykseen:

1. Nollaus → **kohta 6a** (kilpailudemo, myy vaihdelaatikon).
2. Nollaus → **kohdat 2, 3, 4, 5, 6b** (pääpolku, myy vaihdelaatikon uudelleen).
3. **Kohta 7** samalla datalla (primaryn failover viimeisenä).
4. **Kohdat 1 ja 8** voi kuvata missä vaiheessa tahansa (diat tai arkkitehtuurikuva).

## Käsikirjoitus

### 1. Johdanto (0:00–0:45)

Näytä `docs/part1/architecture.png`.

Kerrottavaa:
- PartBridge on autonvaraosien markkinapaikka yhdeksään maahan. Myyjät (purkamot ja kaupat) ja ostajat
  (yksityiset ja korjaamot) ovat neljällä alueella: Suomi, Ruotsi, Norja ja Puola.
- Prototyyppi toteuttaa Part 1:n arkkitehtuurin: neljä alueellista PostgreSQL-klusteria (primary + replika),
  erillinen catalog-tietokanta ja Node.js-sovellus, joka reitittää kyselyt alueisiin ja koordinoi alueiden
  väliset tilaukset two-phase commitilla.

### 2. Käynnistys ja replikointi (0:45–1:45)

Terminaalissa:

```bash
docker compose ps
```

Kerro: 9 tietokantaa (catalog + 4 × primary/replika), rekisteri-mock, setup-kontti ja sovellus.

```bash
docker compose logs setup
```

Lokin lopussa näkyy jokaiselle alueelle `fi_replica=streaming/sync` ja replikan rivimäärät.

```bash
docker compose exec fi-primary psql -U postgres -d partbridge -c "SELECT application_name, state, sync_state FROM pg_stat_replication"
```

Kerrottavaa:
- Alueen sisällä streaming replication, synkroninen: vahvistettu tilaus ei katoa, vaikka primary kaatuisi (R4).
- Parts catalog replikoituu catalog-db:stä kaikkiin alueisiin logical replicationilla, joten haut tehdään
  oman alueen paikallisesta kopiosta.
- Data on jaettu horisontaalisesti: ostajat ja tilaukset ostajan alueessa, myyjät, listaukset ja varasto
  myyjän alueessa. Henkilötiedot (`buyer_private`) on erotettu vertikaalisesti tiukemmin suojattuun tauluun.
- Mock-dataa: noin 45 000 listausta, 5 500 ostajaa ja 5 000 tilausta.

### 3. Kirjautuminen ja rekisterinumerohaku (1:45–3:15)

1. Avaa <http://localhost:3000>. Näytä maavalinta ja teksti, jonka mukaan tunnus luetaan vain kyseisen
   alueen tietokannasta.
2. Valitse Country **Sweden**, kirjoita `workshop@tampere-auto.fi` / `demo1234` → virhe *No account … in the
   Sweden region*. Kerro: käyttäjä haetaan vain kotialueen kannasta (kuva 1).
3. Klikkaa demotunnus **Workshop Tampere Oy**. Paneelissa: `auth_lookup(email)` luettiin `fi-replica`sta.
4. Search parts: kirjoita `ABC-123`, Enter → *Volkswagen Golf VII 1.6 TDI, engine code CXXB*.
   Paneelissa: `vehicle-registry` (ulkoinen API) ja `fi-replica` (mallin tunnistus catalogin kopiosta).
5. Kirjoita Part-kenttään `Brake caliper, front left`, Enter. Näytä:
   - tulokset neljästä maasta, hinnat euroina (Baltic Auto Parts Poznań ~48 €),
   - vasemmalla suodattimet ja *Regions answered*,
   - paneelissa compatible parts `fi-replica`sta ja listaukset **neljästä replikasta rinnakkain** (R1).

### 4. Kori ja kassa kahden alueen yli (3:15–5:00)

Tämä on backendin ydin ja vastaus Part 1:n palautteeseen maksuista ja tiedonjaosta.

1. Kirjoita Part-kenttään `0AM300057`, Enter. Etsi **Baltic Auto Parts – Gearbox DSG 7-speed, 74 000 km,
   790 €** → *Add*. Paneelissa: `reserve: SELECT stock FOR UPDATE + INSERT reservation` **pl-primary**ssa.
   Kerro: uniikki osa varataan 10 minuutiksi myyjän alueessa.
2. Hae `G052182` → lisää Varaosa Centerin *Gearbox oil*. Hae `0AM141777` → lisää *Clutch fork seal set*.
3. Avaa **Cart**. Näytä: kaksi lähetystä (PL ja FI), varausajastin, toimituskulut, ALV 25,5 %, maksutavat,
   yhteensä noin 900 €.
4. Valitse *Invoice (B2B)* → **Place order**. Avaa paneeli ja käy läpi:
   - `twopc_log: INSERT decision = 'pending'` (koordinaattorin päätösloki ostajan alueessa),
   - haarat **aina samassa järjestyksessä** (FI, PL): `SELECT stock FOR UPDATE`, varaston vähennys,
     `INSERT seller_order + lines + payout`,
   - `PREPARE TRANSACTION 'pb:FI:…:FI'` ja `'…:PL'`,
   - `decision = 'commit' (commit point)`,
   - `COMMIT PREPARED` molemmissa alueissa (R8: kaikki tai ei mitään).
5. Kerro maksu ja tiedonjako (palautteen vastaus):
   - ostaja maksaa kerran omassa valuutassaan; `payment` ostajan alueessa sisältää vain maksupalvelun viitteen,
   - jokainen myyjä saa samassa transaktiossa oman `seller_order`in omaan alueeseensa,
   - tilitys (`payout`) myyjän valuutassa: brutto, 8 % provisio, netto ja tilaushetken kurssi,
   - kurssit tulevat replikoidusta `fx_rate`-taulusta, joten kaikki alueet laskevat samoilla kursseilla.
6. Kirjaudu ulos (nimi oikeassa yläkulmassa) → **Baltic Auto Parts** → **Orders**. Näytä: ostaja näkyy
   pseudonyyminä (`B-FI-…`), vain toimitusosoite, summat złoteina, provisio ja netto (GDPR-minimointi).
7. *Mark shipped* → ilmoitus kertoo two-phase commitista: lähetys päivittää myyjän alueen `seller_order`in
   ja ostajan alueen `delivery`n yhtä aikaa.

### 5. CSV-tuonti ja hinnanmuutos (5:00–6:15)

1. Baltic Auto Partsina **Import** → *Use sample file*. Näytä vaiheet (Upload → Check data → Publish),
   validointi: ready / warnings / errors ja punaiset rivit (*OE number missing*, *Invalid quantity*,
   *OE number not in catalogue* …). Kerro: OE-numerot tarkistetaan oman alueen catalog-kopiosta.
2. **Publish** → paneelissa yksi transaktio `pl-primary`ssa, `synchronous_commit=remote_apply` (kuva 3).
3. Kirjaudu **Varaosa Center** → **Products** → *Edit* jonkin tuotteen hinta → tallenna.
4. Kirjaudu ostajana (esim. Mikko) ja hae sama tuote → uusi hinta näkyy heti (R2).
   Kerro: `remote_apply` takaa, että replika näyttää muutoksen ennen kuin vastaus palaa.

### 6. Kilpailutilanne ja koordinaattorin kaatuminen (6:15–7:30)

**6a. Kilpailudemo** (oma otto heti nollauksen jälkeen):

```bash
docker compose exec app node scripts/race-demo.js
```

Kerro (Part 1 luku 13): tamperelainen korjaamo ja tukholmalainen yksityisostaja yrittävät ostaa saman
uniikin vaihdelaatikon samalla hetkellä. Molemmat lukitsevat saman varastorivin `FOR UPDATE`; toinen saa
varauksen ja tilaa 2PC:llä, toinen saa *already sold* (R3).

**6b. Koordinaattori kaatuu** (pääpolun lopussa):

1. Kirjaudu Mikkona, lisää koriin osa Puolasta ja osa Suomesta (esim. `Brake caliper` -haun tuloksista).
2. Cartissa avaa *Demo: simulate a failure* → *Coordinator crashes after PREPARE* → Place order.
   Paneelissa: molemmat `PREPARE TRANSACTION` ja `SIMULATED CRASH`.
3. Kirjaudu **admin** → **Regions** → alas kohtaan *In-doubt transactions*: valmistellut transaktiot,
   koordinaattorin päätös *pending* ja niiden **lukitsemat varastorivit**.
4. *Run recovery* → `ROLLBACK PREPARED` (ei päätöstä = presumed abort). Kerro: sovellus tekee saman
   automaattisesti käynnistyessään ja 30 s välein päätöslokin perusteella.

### 7. Admin ja vikatilanteet (7:30–9:00)

1. Admin → **Regions**: vaihda aluetta FI → PL. Näytä primary- ja replica-kortit (synchronous, lag),
   datamäärät replikasta, catalog-kopion versio ja *Latest orders* ilman henkilötietoja (`Shop #FI-…`).
2. *Publish catalogue update* → ilmoitus: uusi versio saapui kaikkiin neljään alueeseen millisekunneissa.
3. **Audit log** -sivu: aluevaihdot ja asiakaspalvelun henkilötietoluvut kirjautuvat (R6).
4. **Replika alas** (terminaali):
   ```bash
   docker compose stop fi-replica
   ```
   Tee haku → paneelissa *fi-replica down, read from fi-primary*. Noin 10 s päästä Admin → **Health monitor**:
   *switched to asynchronous replication* → kirjoitukset jatkuvat. Palauta: `docker compose start fi-replica`.
5. **Alue alas**:
   ```bash
   docker compose stop no-primary no-replica
   ```
   Tee haku → keltainen varoitus *Results from 3/4 regions* (R5). Palauta: `docker compose start no-primary no-replica`.
6. **Primary alas ja failover** (viimeisenä):
   - Admin → valitse FI → *Promote replica…* → virhe: primary vastaa vielä, promootio estetään (split brain).
   - `docker compose stop fi-primary`, tee haku (toimii replikasta), sitten *Promote replica…* → kirjoitukset
     jatkuvat `fi-replica`ssa (paneelissa rooli *promoted*).
   - Tämän jälkeen data pitää nollata ennen seuraavaa ottoa.

### 8. Tuotannon lisäosat ja yhteenveto (9:00–10:00)

Kerrottavaa:
- Tuotannossa: automaattinen failover Patronilla ja etcd:llä, Redis välimuistiksi ja ostoskoreille,
  Kafka ERP-varastopäivityksille, OpenSearch hakuun, kuvat objektivarastoon, TLS kaikkialla,
  OAuth 2.0 / OpenID Connect ja MFA.
- Yhteenveto: toteutettu Part 1:n vaatimukset R1–R8: paikallinen haku, muutokset näkyvät heti, ei
  kaksoismyyntiä, kestää palvelimen ja alueen kaatumisen, henkilötiedot kotialueella, alueiden väliset
  tilaukset atomisesti.
- Lopuksi repon linkki: <https://github.com/Johnez112/PartBridge>.

## Lopuksi

- Tarkista kesto (max 10 min) ja että teksti on luettavaa.
- Lataa video esim. YouTubeen (*Unlisted*) tai OneDriveen ja tarkista, että linkki aukeaa kirjautumatta.
- Palautukseen: repon linkki ja videon linkki.
