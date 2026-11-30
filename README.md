# Clips

Private Web-App für 7 Freunde: dreimal am Tag ein 5-Sekunden-Clip, abends ein Tagesfilm, am Jahresende ein Jahresfilm.

## Entscheidungen

- **Zeitfenster (jeden Tag gleich):** 13–16, 16–19, 19–22 Uhr
- **Erinnerung:** alle gleichzeitig, zufällige Zeit im Fenster (BeReal-Prinzip)
- **Nachreichen:** bis Fensterende erlaubt
- **Schnitt:** nach 22 Uhr, sobald der Mac wach ist – geschnitten wird, was da ist
- **Kosten:** 0 € – Web-App statt App Store

## Aufbau

| Teil | Technik |
|---|---|
| App | PWA (HTML/JS ohne Build-Schritt) in `web/`, gehostet auf GitHub Pages |
| Login, Datenbank, Speicher, Erinnerungen | Supabase (kostenloser Plan) |
| Schnitt + Archiv | Skript auf dem Mac mit ffmpeg, gestartet per launchd |

Online bleiben nur Einzelclips des aktuellen Tages und die letzten 30 Tagesfilme. Das vollständige Archiv liegt auf dem Mac.

## Lokal starten

```bash
cd web && python3 -m http.server 5173
```

Dann http://localhost:5173 öffnen. Kamera geht lokal nur über `localhost`; auf dem Handy erst über HTTPS (GitHub Pages).

## Fahrplan

1. [x] Aufnehmen + Vorschau
2. [x] Supabase: Gruppe, Login per Einladungscode, Hochladen (getestet: 0,77 MB MP4 aus Safari)
3. [ ] Mac-Skript: Clips holen, Tagesfilm schneiden, zurück hochladen
4. [ ] Push-Erinnerungen
5. [ ] Test mit 2–3 Freunden, dann alle 7
6. [ ] Jahresfilm
