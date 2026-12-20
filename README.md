# Clips

Private 5-Sekunden-Vlog-Web-App für Freundesgruppen: drei Clips am Tag, nachts ein geheimer Tagesfilm mit allen Clips nacheinander, einmal im Jahr der Rückblick. Kosten: 0 €.

## Entscheidungen

- **Zeitfenster:** Standard Mittags 12–15, Nachmittags 16–19, Abends 20–23 Uhr. Der Admin kann sie pro Raum ändern (immer 3 Fenster, je mind. 30 Min, spätestens bis 23 Uhr). Änderungen gelten ab dem nächsten Tag. Das aktive Fenster wird automatisch zugewiesen.
- **Strenge 1-Clip-Sperre** pro Person, Raum und Fenster, ohne Überschreiben. Abgesichert in der Datenbank (`unique`) und im Speicher (nur Insert-Regel).
- **Kamera:** außerhalb der Fenster und nach dem Upload gesperrt, mit Live-Countdown. Aufnahme stoppt fest nach 5,0 s (MediaRecorder ohne Timeslice). Fallback: Video aus Datei oder Systemkamera.
- **Accounts:** keine Registrierung. Nur der Admin legt Accounts an (Name, Profilfarbe, Räume). Jeder bekommt einen persönlichen Code `XX-0000`, gespeichert als bcrypt-Hash. Nach 10 Fehlversuchen wird gesperrt; „Neuer Code“ macht alten Code und alle Sitzungen ungültig.
- **Technik der Anmeldung:** Jedes Gerät hat eine unsichtbare anonyme Supabase-Sitzung. Rechte gibt es erst, wenn sie per Name + Code mit einem Account verknüpft ist (Tabelle `sessions`). „Allow anonymous sign-ins“ muss deshalb **an** bleiben.
- **Räume** sind komplett getrennt: Mitglieder sehen nur ihre Räume, Fenster und Filme.
- **Filme-Tab als Feed:** Der neueste Tagesfilm startet beim Antippen sofort mit Ton, nach oben wischen zeigt ältere Filme.
- **Schnitt auf GitHub:** Jeden Abend um 23:10 Uhr stößt Supabase (pg_cron, SQL 007) den GitHub-Lauf an, weil GitHubs eigener Zeitplan oft Stunden zu spät startet. Dann schneidet ein Mac-Server von GitHub Actions die Tagesfilme (kostenlos für öffentliche Repos). Der eigene Mac muss dafür nicht wach sein. Er holt später nur das Archiv ab und schneidet selbst nur als Ersatz, falls GitHub 3 Stunden nach Tagesschluss noch nicht geschnitten hat. GitHub-Logs sind öffentlich, deshalb gibt das Skript dort keine Namen aus.
- **Speicher (1-GB-Gratislimit):** Rohclips werden online gelöscht, sobald der Mac sie archiviert hat. Pro Raum bleiben die letzten 3 Tagesfilme online (ältere erst, wenn sie im Mac-Archiv sind), das vollständige Archiv liegt auf dem Mac (`~/Movies/Clips-Archiv`).
- **Voting:** Ab 4 Clips am Tag verteilt jeder bis zu 3 Votes (nicht an sich selbst), solange der Film online ist.
- **Jahresfilm:** auf Abruf (`clips.py year`), nur lokal auf dem Mac, ohne Längengrenze. Ein Clip pro Tag: die meisten Votes gewinnen, bei 1–3 Clips, Gleichstand oder ohne Votes entscheidet der Zufall. Jeder bekommt mindestens 20 Plätze pro vollem Jahr (anteilig), getauscht wird an den knappsten Tagen.
- **Push-Erinnerungen:** Fenster beginnt (alle), Halbzeit (freiwillig) und 15 Minuten vor Schluss (nur ohne Clip). Supabase prüft jede Minute (SQL 009) und weckt die Edge Function `supabase/functions/push`. iPhone: ab iOS 16.4, App muss auf dem Home-Bildschirm liegen.
- **Datenschutz im Repo:** keine echten Namen, Codes oder Schlüssel im öffentlichen Code. Private Dateien enden auf `.local.*` oder heißen `.env` und sind von Git ausgeschlossen.

## Aufbau

| Teil | Technik | Ort |
|---|---|---|
| Web-App (PWA) | HTML/CSS/JS ohne Build-Schritt, eigene Feder-Physik (`spring.js`), ziehbare Sheets (`sheet.js`), geführte Tour (`tour.js`) | `web/` → GitHub Pages |
| Datenbank, Login, Speicher | Supabase Free Tier | `supabase/` |
| Schnitt | dasselbe Skript auf GitHub Actions (`macos-latest`) | `.github/workflows/schnitt.yml` |
| Archiv, Jahresfilm, Ersatz-Schnitt | Python (nur Bordmittel) + ffmpeg + Swift-Text-Renderer (SF Pro) | `mac/` |

## Einrichtung

1. **Datenbank:** `supabase/002_accounts_raeume.sql` bis `supabase/009_push.sql` der Reihe nach je einmal im Supabase SQL Editor ausführen. (`schema.sql` ist die alte Version 1 und wird ersetzt.)
2. **Schlüssel:** `cp mac/.env.example mac/.env` und den Secret Key (`sb_secret_…`) eintragen.
3. **Start-Accounts:** Namen in `mac/start-accounts.local.txt` eintragen, dann
   ```bash
   python3 mac/clips.py seed
   ```
   Die Codes stehen danach nur in `mac/zugangscodes.local.txt`.
4. **ffmpeg:** `brew install ffmpeg` (Swift ist über die Xcode Command Line Tools schon da).
5. **GitHub-Schnitt:** Secret `SUPABASE_SECRET_KEY` im Repo hinterlegen (Settings → Secrets and variables → Actions).
6. **Pünktlicher Start:** Fine-grained GitHub-Token (nur dieses Repo, „Actions: Read and write“) im Supabase Vault als `github_dispatch_token` speichern. Läuft nach max. 1 Jahr ab.
7. **Autostart (Archiv):** `python3 mac/clips.py install-autostart`. Läuft alle 30 Minuten, um 23:10 Uhr und nach dem Aufwachen. Log: `~/Library/Logs/clips-schnitt.log`

## Befehle

```bash
python3 mac/clips.py run                 # Mac: Ersatz-Schnitt, Archiv, aufräumen
python3 mac/clips.py cut                 # nur schneiden (so läuft es auf GitHub)
python3 mac/clips.py demo --people 7     # Probefilm aus Testclips, ohne Supabase
python3 mac/clips.py year                # Jahresfilm (--from/--to JJJJ-MM-TT, --room NAME)
cd web && python3 -m http.server 5173    # App lokal starten
```

## Fahrplan

1. [x] Aufnehmen + Vorschau
2. [x] Supabase v1: Gruppe, Einladungscode, Upload
3. [x] Online über GitHub Pages
4. [x] v2: Accounts, Räume, Admin-Panel, geführte Tour, Apple-Design
5. [x] Mac-Skript: Tagesfilm-Schnitt (mit Demo getestet: 1, 2, 3, 7 und 9 Personen)
6. [ ] SQL v2 ausführen, Start-Accounts anlegen, Ende-zu-Ende-Test
7. [ ] Autostart einrichten, Test mit der Stammcrew
8. [x] Push-Erinnerungen
9. [x] Jahresfilm mit echtem Archiv testen
