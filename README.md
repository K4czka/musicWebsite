# Strona muzyczna jednego wykonawcy

Prywatny serwis do słuchania muzyki jednego artysty. Admin wgrywa muzykę, a słuchać mogą tylko osoby, które zaprosi: bez zalogowania strona pokazuje wyłącznie ekran logowania.

## Uruchomienie (lokalnie)

Wymagany Node.js 22.13 lub nowszy (używa wbudowanego SQLite).

```powershell
npm install
npm start
```

Strona: http://localhost:3000 · Panel admina: http://localhost:3000/admin

Do pracy nad kodem użyj `npm run dev`: serwer sam się restartuje po zmianach w `server/`.

### Konto administratora

W obecnej bazie testowej admin ma login **`admin`** i hasło **`admin`**. To wygodne lokalnie, ale przed wystawieniem strony w internet koniecznie zmień hasło (*Panel admina → Ustawienia → Zmień hasło*, min. 6 znaków).

Na nowej, pustej bazie serwer sam tworzy konto `admin` z losowym hasłem i zapisuje je w pliku `data/admin-credentials.txt`.

Zapomniane hasło albo dodatkowy admin:

```powershell
npm run create-admin -- <login> <nowe-hasło>
```

### Dane demo

`npm run demo` dodaje na pustej bazie przykładowe wydania: 3 albumy, 4 EP (w tym szkic), 8 singli (w tym zaplanowana premiera). Mają wygenerowaną muzykę (syntezator), okładki w kilku wzorach, naklejki winyla, teksty i historię odtworzeń.

`npm run demo -- --wiecej` dogrywa dodatkowe wydania do istniejącej bazy i pomija te, które już są.

**Start od zera:** zatrzymaj serwer i usuń folder `data/` (baza + wgrane pliki).

## Strona prywatna

- **Bez zalogowania nic nie widać.** Strona pokazuje tylko ekran logowania, a API, muzyka i okładki odpowiadają kodem 401. Niezalogowany poznaje jedynie nazwę artysty.
- **Nie ma otwartej rejestracji.** Konto powstaje na dwa sposoby:
  - **zaproszenie:** Panel admina → Użytkownicy → *Zaproś znajomego* tworzy jednorazowy link ważny 7 dni (`/zaproszenie/…`); znajomy sam wybiera login i hasło (min. 8 znaków);
  - **ręcznie:** *Załóż konto ręcznie*, wpisujesz login i hasło startowe.
- **Zarządzanie ludźmi** (Panel admina → Użytkownicy): lista kont z ostatnią wizytą i odsłuchami, **blokowanie** (od razu wylogowuje ze wszystkich urządzeń), **usuwanie**, **link do zmiany hasła** (jednorazowy, 24 h, `/reset-hasla/…`) albo ręczne ustawienie hasła, lista zaproszeń z anulowaniem oraz **historia logowań** (udane, złe hasła, próby z zablokowanego konta; urządzenie i adres IP).
- Bot Discord wchodzi na stronę kluczem `BOT_API_KEY`, a nie kontem.

## Funkcje

**Wygląd:** neutralna czerń i szarości (jak w Spotify/SoundCloud) z motywem winyla. Po zalogowaniu strona otwiera się od razu na dyskografii, a wyszukiwarka jest zawsze widoczna w górnym pasku. Akcent jest biały, a serduszka polubionych utworów czerwone.

**Dla słuchaczy**
- Dyskografia: najnowsze wydanie wyróżnione we własnym panelu, którego ramka i poświata mają kolor z okładki (wysunięty winyl, dokładna data, opis, pierwsze utwory), pod nim karty wcześniejszych wydań (4 w rzędzie na szerokim ekranie, 2 na telefonie). Najechanie obraca okładkę na „tył płyty”: data, opis i przyciski; przy singlu dodatkowo dokładny czas i liczba odtworzeń. Na telefonie kartę obraca dotknięcie. Filtry: Wszystko / Albumy i EP / Single
- Wyszukiwarka w okienku pod polem: utwory, wydania i dopasowania w tekstach piosenek (z podświetleniem). Przy pustym polu pokazuje ostatnie wyszukiwania i popularne utwory. Kliknięcie utworu otwiera jego wydanie i go włącza; Enter gra zaznaczony wynik, ↑↓ zmienia zaznaczenie
- Strona wydania z płytą wysuniętą z okładki, która kręci się, gdy gra ten album
- Na środku każdej płyty jest naklejka (PNG od admina); bez niej używana jest domyślna naklejka, a jeśli i jej nie ma — okładka
- Odtwarzacz to pływająca kapsuła na dole. Po najechaniu rośnie i pokazuje 2 linijki tekstu (przybliżone według postępu utworu), przewijanie i głośność. Po kliknięciu otwiera się pełny ekran z gramofonem (ramię opada na płytę przy odtwarzaniu), tekstem piosenki i kolejką
- Kolejka („Odtwórz jako następny”, „Dodaj do kolejki”), losowo, powtarzanie (wszystko / jeden), głośność, przewijanie
- Muzyka gra bez przerw przy przechodzeniu między stronami; po odświeżeniu strony wraca ostatni utwór i pozycja
- Wyszukiwanie ignoruje polskie znaki („zolw” znajdzie „żółw”)
- Konto (tylko z zaproszenia): ulubione utwory i własne playlisty (menu konta → Biblioteka)
- Skróty: `spacja` – play/pauza, `Shift + ←/→` – poprzedni/następny, `/` – szukaj, `Esc` – zwiń odtwarzacz
- Przyciski multimedialne na klawiaturze i w systemie (Media Session)
- Wersja na telefon

**Dla admina** (`/admin`)
- Statystyki: kafelki z liniami trendu, wykres dzienny (30 dni), top utwory z 30 dni i od początku (5 pozycji, „Pokaż 10”), mapa „Kiedy słuchają” (dzień tygodnia × godzina), udział albumów / EP / singli w odtworzeniach, wydania wg odtworzeń, zaplanowane premiery
- Panel **Premiera** dla każdego wydania z ostatnich 14 dni: odtworzenia od premiery dzień po dniu (z 14 dni), średnio dziennie, udział we wszystkich odtworzeniach, polubienia, zalogowani słuchacze i podział na utwory; ramka w kolorze okładki
- Wydania: tworzenie, edycja, usuwanie, okładki i **naklejka na winylu** (PNG; najlepiej kwadratowy, np. 800×800 px — wszystko poza kołem jest przycinane)
- Widoczność: **szkic** (widzi tylko admin) / **opublikowane** / **zaplanowana premiera** (pojawi się automatycznie o wybranej godzinie)
- Przy zaplanowanej premierze opcja **„Zapowiedz premierę na stronie głównej”**: zapowiedź zajmuje miejsce panelu „Najnowsze wydanie” (płyta jeszcze schowana w okładce): tytuł, typ, data z godziną i odliczanie (dni : godz. : min : sek.), a wszystkie wydania trafiają do siatki. Przy filtrze, do którego zapowiedź nie pasuje (np. „Albumy i EP” przy singlu), wraca zwykłe „Najnowsze wydanie”. Utwory są niedostępne do chwili premiery; po odliczeniu zapowiedź sama zmienia się w zwykłe wydanie. Bez zaznaczenia premiera jest niespodzianką. W panelu: znaczek „Zapowiedziane” / „Niespodzianka” przy zaplanowanych premierach.
- Wgrywanie wielu plików naraz (przeciągnij i upuść) z paskiem postępu: MP3, WAV, FLAC, M4A, OGG, OPUS, AAC
- Edycja tytułów, tekstów piosenek, kolejności utworów
- Singiel: wgrany utwór automatycznie dostaje tytuł singla, a zmiana tytułu singla zmienia też tytuł utworu
- Ustawienia: nazwa artysty, domyślna naklejka winyla, kolor akcentu, zmiana hasła

Odtworzenie liczy się po 30 s słuchania (albo po 80% krótszego utworu). Ponowne odtworzenia z tego samego adresu IP w ciągu 30 s nie są liczone.

## Bot Discord

Bot gra muzykę z tej strony na kanale głosowym Discorda. Bierze utwory z API strony (tylko opublikowane), przekodowuje je FFmpegiem (instaluje się razem z `npm install`, pakiet `ffmpeg-static`) i zgłasza odsłuchy do statystyk jako „Discord”.

### Pierwsze uruchomienie

1. Wejdź na https://discord.com/developers/applications → **New Application** → wpisz nazwę (to będzie nazwa bota).
2. Zakładka **Bot** → **Reset Token** → skopiuj token i wklej go w pliku **`.env`** po `DISCORD_TOKEN=`. Token to hasło bota: nie pokazuj go nikomu, a jeśli wycieknie, zrób Reset Token.
3. (opcjonalnie, ale polecam) Żeby komendy pojawiły się od razu, a nie po ~1 h: w Discordzie włącz *Ustawienia → Zaawansowane → Tryb dewelopera*, kliknij prawym na swój serwer → **Kopiuj ID serwera** i wklej w `.env` po `DISCORD_GUILD_ID=`.
4. Uruchom stronę (`npm start`), a w drugim terminalu:

```powershell
npm run bot:sprawdz
```

```powershell
npm run bot
```

5. Bot wypisze w konsoli **link zapraszający**. Otwórz go, wybierz serwer i zatwierdź (bot dostanie uprawnienia: widzenie kanałów, pisanie, połączenie z kanałem głosowym i mówienie).
6. Wejdź na kanał głosowy i wpisz `/graj`.

**Bot jest prywatny.** Działa tylko na serwerach Discord wpisanych w `.env` (`DISCORD_GUILD_ID` oraz opcjonalnie kolejne w `DISCORD_ALLOWED_GUILDS`, po przecinku). Z każdego innego serwera sam wychodzi. Dopóki lista jest pusta, nigdzie nie wykona komend i wypisze w konsoli ID serwerów, na których jest. Dodatkowo w Developer Portal wyłącz **Public Bot**, żeby tylko Ty mógł go zapraszać.

Bot działa, dopóki działa ten komputer i obie aplikacje (strona i bot). Plik `.env` (token i klucz `BOT_API_KEY`) jest w `.gitignore`.

### Komendy

| Komenda | Co robi |
|---|---|
| `/graj utwor` | Dodaje utwór do kolejki; podpowiada tytuły podczas pisania (także po słowach z tekstu, bez polskich znaków) |
| `/album wydanie` | Dodaje całe wydanie (album, EP, singiel) do kolejki |
| `/radio` | Włącza/wyłącza radio: gdy kolejka jest pusta, gra losowe utwory z dyskografii (każdy raz, zanim coś się powtórzy) |
| `/pomin` | Pomija aktualny utwór |
| `/pauza` | Wstrzymuje lub wznawia |
| `/stop` | Zatrzymuje, czyści kolejkę i wychodzi z kanału |
| `/kolejka` | Pokazuje, co gra i co będzie dalej |
| `/jakiutwor` | Aktualny utwór z paskiem postępu |
| `/glosnosc procent` | Głośność bota 0–100% |

Sterować (graj, pomiń, stop…) może tylko ktoś z tego samego kanału głosowego co bot; `/kolejka` i `/jakiutwor` działają wszędzie. Gdy na kanale nie ma nikogo albo kolejka się skończy, bot się wstrzymuje i po 2 minutach wychodzi (czas zmienisz w `.env`: `BOT_IDLE_SECONDS`).

## Struktura

```
server/
  index.js          serwer Express, pliki statyczne, obsługa błędów
  db.js             baza SQLite (schemat), ścieżki do danych
  auth.js           hasła (scrypt), sesje w ciasteczku, uprawnienia
  queries.js        wspólne zapytania (widoczność wydań itp.)
  routes/
    public.js       artysta, albumy, utwory, strumień audio, wyszukiwarka
    auth.js         rejestracja, logowanie, zmiana hasła
    library.js      ulubione i playlisty słuchacza
    admin.js        panel admina: wydania, utwory, wgrywanie, statystyki, ustawienia
public/
  index.html
  css/style.css
  js/               aplikacja bez kroku budowania (moduły ES)
    player.js       logika odtwarzacza i kolejki
    views/          poszczególne strony
bot/                bot Discord (npm run bot)
  index.js          start, rejestracja komend, tryb --sprawdz
  commands.js       komendy i podpowiedzi
  music.js          kolejka, radio, połączenie głosowe, liczenie odsłuchów
  site.js           klient API strony
scripts/            create-admin, dane demo
data/               baza i wgrane pliki (tworzone automatycznie, nie wrzucać do gita)
```

## Przed wystawieniem w internet

Ta wersja jest przygotowana do testów lokalnych. Serwer nasłuchuje tylko na `127.0.0.1`. Na produkcję:

- uruchom za reverse proxy z HTTPS (np. Caddy albo nginx) i ustaw `NODE_ENV=production` (ciasteczka sesji będą wtedy `Secure`)
- `HOST=0.0.0.0` i `PORT=...` ustawiają adres nasłuchu
- rób kopie zapasowe folderu `data/`
- duże pliki audio lepiej trzymać na zewnętrznym magazynie lub za CDN; obecnie są serwowane z dysku
