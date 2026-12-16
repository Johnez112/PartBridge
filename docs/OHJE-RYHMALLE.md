# PartBridge – ohje ryhmäläisille

Videon käsikirjoitus ja kuvausohje: [OHJE-VIDEO.md](OHJE-VIDEO.md). Rakenne ja kurssin vaatimukset (mitä videolla kannattaa sanoa): [RAKENNE-JA-VAATIMUKSET.md](RAKENNE-JA-VAATIMUKSET.md).

Tällä ohjeella saat koko PartBridge-prototyypin pyörimään omalla koneellasi: 9 tietokantaa, sovelluksen
ja käyttöliittymän. Mitään muuta kuin Dockeria ja Gitiä ei tarvitse asentaa. Aikaa kuluu ensimmäisellä
kerralla noin 15–30 minuuttia, josta suurin osa on latausta.

## 1. Asenna Docker Desktop (kerran)

**Windows**

1. Avaa PowerShell **järjestelmänvalvojana** ja aja:
   ```powershell
   wsl --install
   ```
   Käynnistä kone uudelleen, jos se pyytää. (Jos WSL on jo asennettu, komento kertoo sen.)
2. Asenna Docker Desktop:
   ```powershell
   winget install -e --id Docker.DockerDesktop
   ```
   tai lataa asennusohjelma osoitteesta <https://www.docker.com/products/docker-desktop/>.
3. Käynnistä **Docker Desktop** Käynnistä-valikosta, hyväksy ehdot (kirjautumisen voi ohittaa) ja odota,
   kunnes vasemmassa alakulmassa lukee *Engine running*.
4. Avaa **uusi** PowerShell-ikkuna ja tarkista:
   ```powershell
   docker compose version
   ```

**Mac**

1. Lataa Docker Desktop osoitteesta <https://www.docker.com/products/docker-desktop/>
   (valitse *Apple Silicon* tai *Intel* koneesi mukaan) ja asenna se.
2. Käynnistä Docker Desktop ja odota *Engine running*.
3. Tarkista terminaalissa: `docker compose version`

**Muistia:** Docker Desktopille kannattaa antaa vähintään 4 Gt muistia
(Docker Desktop → Settings → Resources). Järjestelmä käyttää noin 2–3 Gt.

## 2. Hae koodi (kerran)

Jos Git puuttuu: Windows `winget install -e --id Git.Git`, Mac `xcode-select --install`.

```bash
git clone https://github.com/Johnez112/PartBridge.git
cd PartBridge
```

(Vaihtoehto: GitHub Desktop → *Clone repository* → `Johnez112/PartBridge`.)

## 3. Käynnistä

Aja repon kansiossa:

```bash
docker compose up --build
```

Ensimmäinen käynnistys kestää muutaman minuutin. Odota, kunnes lokissa näkyy rivi

```
setup-1  | [setup] done
```

ja sen jälkeen `PartBridge listening on http://localhost:3000`. Avaa selaimessa
**<http://localhost:3000>**.

Pysäytys: `Ctrl+C` tai toisessa ikkunassa `docker compose stop`.
Seuraavalla kerralla `docker compose up` käynnistää saman datan nopeasti uudelleen.

Jos haluat ajaa taustalla: `docker compose up --build -d` ja lokit `docker compose logs -f app`.

## 4. Kirjaudu demotunnuksilla

Kirjautumissivun alalaidassa on napit, joista pääsee suoraan sisään. Kaikkien salasana on `demo1234`.

| Tunnus | Rooli | Maa |
| --- | --- | --- |
| workshop@tampere-auto.fi | korjaamo (Workshop Tampere Oy) | Finland |
| mikko@example.fi | yksityisostaja | Finland |
| anna@example.se | yksityisostaja (Tukholma) | Sweden |
| sales@balticautoparts.pl | myyjä, purkamo Poznańissa | Poland |
| myynti@varaosacenter.fi | myyjä | Finland |
| cs.fi@partbridge.eu | asiakaspalvelu | Finland |
| admin@partbridge.eu | ylläpitäjä | Finland |

Maa pitää valita oikein: tunnus haetaan vain valitun maan alueen tietokannasta
(esim. Annalla Sweden). Väärällä maalla kirjautuminen epäonnistuu tarkoituksella.

Sivun alalaidan violetti **Database activity** -paneeli näyttää jokaisen toiminnon kohdalla, mitä
alueita, tietokantapalvelimia (primary / replica) ja operaatioita se käytti. Tätä kannattaa näyttää videolla.

## 5. Mitä testata (demopolku)

Tee nämä järjestyksessä puhtaalla datalla. Merkitse, mikä toimi ja mikä ei.

1. **Haku rekisterinumerolla** – kirjaudu korjaamona, kirjoita `ABC-123` ja paina Enter.
   Odotus: *Volkswagen Golf VII 1.6 TDI*. Kirjoita Part-kenttään `Brake caliper, front left` →
   tuloksia neljästä alueesta, hinnat euroina.
2. **Kori ja kassa kahden alueen yli** – hae `0AM300057`, lisää koriin Baltic Auto Partsin
   *Gearbox DSG 7-speed* (74 000 km, 790 €). Hae `G052182` ja lisää Varaosa Centerin öljy.
   Avaa Cart → varausajastin 10 min → *Place order*. Odotus: tilaus onnistuu, paneelissa
   `PREPARE TRANSACTION` ja `COMMIT PREPARED` sekä FI- että PL-alueessa.
3. **Kilpailutilanne** – kirjaudu Annana ja yritä lisätä sama vaihdelaatikko → *already sold*.
   Automaattinen versio: `docker compose exec app node scripts/race-demo.js` (vaatii puhtaan datan).
4. **CSV-tuonti** – kirjaudu Baltic Auto Partsina → Import → *Use sample file* → näkyy virheelliset
   rivit punaisella → *Publish*. Products-sivulla uudet tuotteet.
5. **Hinnanmuutos näkyy heti** – Varaosa Centerinä Products → *Edit* hinta. Kirjaudu ostajana ja hae
   sama tuote → uusi hinta.
6. **Myyjän tilaukset** – Baltic Auto Partsina Orders → kohdassa 2 tehty tilaus → *Mark shipped*.
   Ostajan Orders-sivulla toimitus on *Shipped*.
7. **Asiakaspalvelu** – cs.fi: Orders → avaa tilaus → asiakkaan yhteystiedot näkyvät ja luku
   kirjataan audit-lokiin.
8. **Admin** – admin: Regions → vaihda aluetta (FI/SE/NO/PL), katso replikoinnin tila, Publish catalogue
   update; Audit log -sivulla näkyvät aluevaihdot.

### Vikatestit (README:n testilista)

Aja komennot toisessa terminaalissa järjestelmän ollessa käynnissä:

| Testi | Komento | Mitä pitäisi tapahtua |
| --- | --- | --- |
| Replika alas | `docker compose stop fi-replica` | Haku toimii; ~10 s päästä Admin → Health monitor: async-tila. Palautus: `docker compose start fi-replica` |
| Alue alas | `docker compose stop no-primary no-replica` | Haku näyttää tulokset 3/4 alueelta ja varoituksen. Palautus: `docker compose start no-primary no-replica` |
| Catalog alas | `docker compose stop catalog-db` | Haku toimii edelleen |
| Rekisteri alas | `docker compose stop vehicle-registry` | Rekisterihaku pyytää valitsemaan merkin ja mallin käsin |
| Primary alas | `docker compose stop fi-primary`, sitten Admin → *Promote replica…* | Kirjoitukset jatkuvat replikassa. **Tämän jälkeen nollaa data (kohta 6).** |
| Koordinaattori kaatuu | Cart → *Demo: simulate a failure* → *Coordinator crashes after PREPARE* → Place order | Admin → In-doubt transactions näyttää transaktion; *Run recovery* tai noin minuutin päästä automaattisesti |

## 6. Datan nollaus

Testit (ostot, failover) muuttavat dataa. Puhdas alku, sama data kuin ensimmäisellä kerralla:

```bash
docker compose down -v
docker compose up --build
```

Tee tämä aina ennen videon kuvaamista ja failover-testin jälkeen.

## 7. Päivitykset

Kun koodia on päivitetty GitHubiin:

```bash
git pull
docker compose up --build
```

Jos tietokantojen rakenne (`db/`-kansio) tai `seed-data/` muuttui, nollaa data (kohta 6).

## 8. Mock-datan sisältö (data ja testaus -rooli)

Kaikki mock-datan sisältö on kansiossa `seed-data/`. Jokaisen tiedoston alussa oleva `_format`-kenttä
kertoo rakenteen. Koodiin ei tarvitse koskea.

| Tiedosto | Sisältö |
| --- | --- |
| `vehicles.json` | automallit ja moottorikoodit |
| `part-categories.json` | osakategoriat, hintatasot, merkit |
| `countries.json` | kaupungit, kadut, etu- ja sukunimet, kuriirit maittain |
| `sellers.json` | myyjien nimien osat maittain |
| `reviews.json` | arvostelutekstit |
| `showcase.json` | mockupien kiinteä data ja demotunnukset (älä muuta ilman sopimista) |

Muutosten jälkeen: `docker compose down -v` ja `docker compose up --build`. Tarkista, että
setup-lokissa lukee `[setup] done`. Jos JSON on rikki, setup kertoo virheen.

## 9. Ongelmia?

| Ongelma | Ratkaisu |
| --- | --- |
| `docker` komentoa ei löydy | Docker Desktop ei ole käynnissä, tai avaa uusi terminaali asennuksen jälkeen |
| `port is already allocated` | Jokin muu ohjelma käyttää porttia 3000, 4100 tai 5440–5448. Sulje se (esim. oma PostgreSQL) |
| `setup` päättyy virheeseen tai sovellus ei käynnisty | `docker compose logs setup` → kopioi virhe; yleensä auttaa `docker compose down -v` ja uusi käynnistys |
| `dependency failed to start: ... is unhealthy` | `docker compose logs fi-primary` (tai mainittu palvelu); sitten `docker compose down -v` ja uudestaan |
| Sivu näyttää vanhalta päivityksen jälkeen | Selaimessa Ctrl+F5 (Mac: Cmd+Shift+R) |
| Kone hidastuu | Pysäytä järjestelmä: `docker compose stop` |

Löydetyt bugit: GitHub → *Issues* → *New issue*. Kerro mitä teit, mitä odotit ja mitä tapahtui, ja liitä
kuvakaappaus sekä Database activity -paneelin rivit tai `docker compose logs app` -tuloste.
