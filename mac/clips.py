#!/usr/bin/env python3
"""
Clips – Schnitt-Skript für den Mac (nur Python-Bordmittel + ffmpeg).

Befehle:
  python3 mac/clips.py run                 Tagesfilme schneiden, archivieren, online aufräumen, Jahresfilm
  python3 mac/clips.py seed                Start-Accounts aus start-accounts.local.txt anlegen
  python3 mac/clips.py year 2026           Jahresfilm manuell bauen
  python3 mac/clips.py demo --people 7     Probefilm aus Testclips (ohne Supabase)
  python3 mac/clips.py install-autostart   Automatischen Start per launchd einrichten
  python3 mac/clips.py uninstall-autostart

Konfiguration in mac/.env (siehe .env.example). Der Secret-Key darf NIE ins Repo.
"""
import argparse
import datetime as dt
import fcntl
import json
import os
import re
import secrets
import shutil
import subprocess
import sys
import tempfile
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path
from zoneinfo import ZoneInfo

HERE = Path(__file__).resolve().parent
TZ = ZoneInfo("Europe/Berlin")

# Muss zu berlin_slot() in supabase/002_accounts_raeume.sql und WINDOWS in web/config.js passen
SLOTS = {1: ("Mittags", 12, 15), 2: ("Nachmittags", 16, 19), 3: ("Abends", 20, 23)}
PROCESS_AFTER = dt.time(23, 5)      # ab dann ist der Tag abgeschlossen

W, H, FPS = 1080, 1920, 30          # 9:16-Hochformat
CLIP_S = 5.0
INTRO_S = 2.0
KEEP_FILMS = 3                      # so viele Tagesfilme bleiben pro Raum online
YEAR_MAX_MIN = 6                    # Höchstlänge Jahresfilm
GRID = (24, 250, 1032, 1630)        # x, y, Breite, Höhe des Video-Rasters
GAP = 16
RADIUS = 34

YELLOW = "#FFD60A"
GRAY = "#8E8E93"
COLORS = ["#FFD60A", "#FF453A", "#30D158", "#0A84FF", "#BF5AF2", "#FF9F0A", "#64D2FF", "#FF375F", "#5E5CE6"]
RENDERER_SRC = HERE / "textrender.swift"      # zeichnet Texte mit SF Pro (CoreText)
RENDERER = HERE / ".build" / "textrender"

MONTHS = ["Januar", "Februar", "März", "April", "Mai", "Juni", "Juli",
          "August", "September", "Oktober", "November", "Dezember"]
WEEKDAYS = ["Montag", "Dienstag", "Mittwoch", "Donnerstag", "Freitag", "Samstag", "Sonntag"]

ENC_V = ["-c:v", "libx264", "-preset", "veryfast", "-crf", "22", "-pix_fmt", "yuv420p", "-r", str(FPS)]
ENC_A = ["-c:a", "aac", "-b:a", "128k", "-ar", "48000", "-ac", "2"]


def log(msg):
    print(f"[{dt.datetime.now(TZ):%Y-%m-%d %H:%M:%S}] {msg}", flush=True)


# ---------------------------------------------------------------------------
# Konfiguration
# ---------------------------------------------------------------------------
def load_env():
    env = {}
    p = HERE / ".env"
    if p.exists():
        for line in p.read_text().splitlines():
            line = line.strip()
            if not line or line.startswith("#") or "=" not in line:
                continue
            k, v = line.split("=", 1)
            env[k.strip()] = v.strip().strip('"').strip("'")
    for k, v in os.environ.items():
        if k.startswith(("SUPABASE_", "CLIPS_")):
            v = v.strip().strip('"').strip("'").strip()
            if v.startswith(k + "="):          # versehentlich mitkopiertes "NAME=" entfernen
                v = v[len(k) + 1:].strip().strip('"').strip("'")
            env[k] = v
    return env


def archive_root(env):
    return Path(os.path.expanduser(env.get("CLIPS_ARCHIVE", "~/Movies/Clips-Archiv")))


# ---------------------------------------------------------------------------
# Supabase (REST + Storage) mit Service-Key
# ---------------------------------------------------------------------------
class Supabase:
    def __init__(self, url, key):
        self.url = url.rstrip("/")
        self.key = key

    def _req(self, method, path, body=None, headers=None, data=None, raw=False):
        h = {"apikey": self.key, "Authorization": f"Bearer {self.key}"}
        if headers:
            h.update(headers)
        if body is not None:
            data = json.dumps(body).encode()
            h.setdefault("Content-Type", "application/json")
        req = urllib.request.Request(self.url + path, data=data, method=method, headers=h)
        try:
            with urllib.request.urlopen(req, timeout=300) as r:
                content = r.read()
        except urllib.error.HTTPError as e:
            err = RuntimeError(f"{method} {path} → {e.code}: {e.read().decode(errors='replace')[:400]}")
            err.status = e.code
            raise err
        if raw:
            return content
        return json.loads(content) if content else None

    def select(self, table, query):
        return self._req("GET", f"/rest/v1/{table}?{query}")

    def rpc(self, fn, args):
        return self._req("POST", f"/rest/v1/rpc/{fn}", args)

    def patch(self, table, query, body):
        return self._req("PATCH", f"/rest/v1/{table}?{query}", body, {"Prefer": "return=minimal"})

    def upsert(self, table, body, on_conflict):
        return self._req("POST", f"/rest/v1/{table}?on_conflict={on_conflict}", body,
                         {"Prefer": "resolution=merge-duplicates,return=minimal"})

    def delete(self, table, query):
        return self._req("DELETE", f"/rest/v1/{table}?{query}", headers={"Prefer": "return=minimal"})

    def download(self, bucket, path, dest: Path):
        dest.write_bytes(self._req("GET", f"/storage/v1/object/{bucket}/{urllib.parse.quote(path)}", raw=True))

    def upload(self, bucket, path, file: Path, ctype="video/mp4"):
        self._req("POST", f"/storage/v1/object/{bucket}/{urllib.parse.quote(path)}",
                  data=file.read_bytes(), headers={"Content-Type": ctype, "x-upsert": "true"})

    def remove(self, bucket, paths):
        if paths:
            self._req("DELETE", f"/storage/v1/object/{bucket}", {"prefixes": list(paths)})


def connect(env):
    url, key = env.get("SUPABASE_URL"), env.get("SUPABASE_SECRET_KEY")
    if not url or not key:
        sys.exit("Fehlt: SUPABASE_URL und SUPABASE_SECRET_KEY in mac/.env (Vorlage: mac/.env.example)")
    return Supabase(url, key)


# ---------------------------------------------------------------------------
# ffmpeg-Helfer
# ---------------------------------------------------------------------------
def need_ffmpeg():
    if not shutil.which("ffmpeg") or not shutil.which("ffprobe"):
        sys.exit("ffmpeg fehlt. Installieren mit:  brew install ffmpeg")
    renderer()


def renderer() -> Path:
    """Swift-Text-Renderer bei Bedarf (neu) kompilieren."""
    if not RENDERER.exists() or RENDERER.stat().st_mtime < RENDERER_SRC.stat().st_mtime:
        if not shutil.which("swiftc"):
            sys.exit("swiftc fehlt. Installieren mit:  xcode-select --install")
        RENDERER.parent.mkdir(exist_ok=True)
        r = subprocess.run(["swiftc", "-O", str(RENDERER_SRC), "-o", str(RENDERER)], capture_output=True, text=True)
        if r.returncode:
            sys.exit("Text-Renderer ließ sich nicht kompilieren:\n" + r.stderr[-1500:])
    return RENDERER


def render_png(job: dict) -> tuple:
    r = subprocess.run([str(renderer())], input=json.dumps(job), capture_output=True, text=True)
    if r.returncode:
        raise RuntimeError("textrender: " + r.stderr[-800:])
    d = json.loads(r.stdout)
    return d["w"], d["h"]


def ff(args):
    r = subprocess.run(["ffmpeg", "-hide_banner", "-loglevel", "error", "-y", *args],
                       capture_output=True, text=True)
    if r.returncode:
        raise RuntimeError("ffmpeg: " + r.stderr[-1500:])


def has_audio(path: Path) -> bool:
    r = subprocess.run(["ffprobe", "-v", "error", "-select_streams", "a", "-show_entries", "stream=index",
                        "-of", "csv=p=0", str(path)], capture_output=True, text=True)
    return bool(r.stdout.strip())


def mean_volume_db(path: Path) -> float:
    """Durchschnittslautstärke der ersten 5 s in dB (−91 = Stille)."""
    if not has_audio(path):
        return -91.0
    r = subprocess.run(["ffmpeg", "-hide_banner", "-nostats", "-t", str(CLIP_S), "-i", str(path),
                        "-vn", "-af", "volumedetect", "-f", "null", "-"], capture_output=True, text=True)
    m = re.search(r"mean_volume:\s*(-?[\d.]+) dB", r.stderr)
    return float(m.group(1)) if m else -91.0


def make_mask(workdir: Path, w, h) -> Path:
    """Graustufen-Maske mit abgerundeten Ecken für eine Rasterzelle."""
    p = workdir / f"mask_{w}x{h}.png"
    if not p.exists():
        r = RADIUS
        expr = (f"if(lte(pow(max(max({r}-X\\,X-({w}-1-{r}))\\,0)\\,2)"
                f"+pow(max(max({r}-Y\\,Y-({h}-1-{r}))\\,0)\\,2)\\,{r*r})\\,255\\,0)")
        ff(["-f", "lavfi", "-i", f"color=c=white:s={w}x{h}", "-vf", f"format=gray,geq=lum='{expr}'",
            "-frames:v", "1", str(p)])
    return p


def make_pill(workdir: Path, name: str, color: str, small: bool, max_w: int) -> tuple:
    """Abgerundete Namens-Pill mit Farbpunkt → (PNG, Breite, Höhe)."""
    p = workdir / f"pill_{secrets.token_hex(4)}.png"
    w, h = render_png({"type": "pill", "out": str(p), "name": name, "color": color,
                       "fontSize": 26 if small else 32, "maxWidth": max_w})
    return p, w, h


def grid_cells(n):
    x0, y0, aw, ah = GRID
    if n <= 1:
        cols, rows = 1, 1
    elif n == 2:
        cols, rows = 2, 1
    elif n <= 4:
        cols, rows = 2, 2
    elif n <= 6:
        cols, rows = 2, 3
    else:
        cols, rows = 3, 3
    rows = min(rows, -(-n // cols))
    cw = (aw - (cols - 1) * GAP) // cols
    ch = (ah - (rows - 1) * GAP) // rows
    ch = min(ch, int(cw / 0.5625)) if n > 1 else ch   # nicht höher als 9:16
    cw -= cw % 2
    ch -= ch % 2
    total_h = rows * ch + (rows - 1) * GAP
    ys = y0 + (ah - total_h) // 2
    cells, i = [], 0
    for r in range(rows):
        k = min(cols, n - i)
        row_w = k * cw + (k - 1) * GAP
        xs = x0 + (aw - row_w) // 2
        for c in range(k):
            cells.append((xs + c * (cw + GAP), ys + r * (ch + GAP), cw, ch))
            i += 1
    return cells


# ---------------------------------------------------------------------------
# Rendern
# ---------------------------------------------------------------------------
def render_chapter(clips, title, subtitle, out: Path, workdir: Path):
    """
    Ein Kapitel = alle Clips eines Fensters gleichzeitig im Split-Screen (1–9 Personen).
    clips: [{path, name, color, db}]
    """
    clips = clips[:9]
    n = len(clips)
    cells = grid_cells(n)
    small = n > 4
    args, fc = [], []
    idx = 0

    def add_input(*a):
        nonlocal idx
        args.extend(a)
        idx += 1
        return idx - 1

    vin, ain, masks, pills = [], [], [], []
    for c in clips:
        vin.append(add_input("-i", str(c["path"])))
    for c in clips:
        ain.append(vin[clips.index(c)] if has_audio(c["path"]) else
                   add_input("-f", "lavfi", "-t", str(CLIP_S), "-i", "anullsrc=r=48000:cl=stereo"))
    for (x, y, w, h) in cells:
        masks.append(add_input("-loop", "1", "-framerate", str(FPS), "-t", str(CLIP_S),
                               "-i", str(make_mask(workdir, w, h))))
    pill_dims = []
    for c, (x, y, w, h) in zip(clips, cells):
        p, pw, ph = make_pill(workdir, c["name"], c["color"], small, w - 28)
        pills.append(add_input("-loop", "1", "-framerate", str(FPS), "-t", str(CLIP_S), "-i", str(p)))
        pill_dims.append((pw, ph))

    hdr_png = workdir / f"header_{secrets.token_hex(4)}.png"
    render_png({"type": "header", "out": str(hdr_png), "title": title, "subtitle": subtitle, "width": W, "height": 240})
    hdr = add_input("-loop", "1", "-framerate", str(FPS), "-t", str(CLIP_S), "-i", str(hdr_png))
    fc.append(f"color=c=black:s={W}x{H}:r={FPS}:d={CLIP_S}[bgc]")
    fc.append(f"[bgc][{hdr}:v]overlay=0:0:eof_action=pass[bg0]")

    last = "bg0"
    for i, (c, (x, y, w, h)) in enumerate(zip(clips, cells)):
        fc.append(f"[{vin[i]}:v]setpts=PTS-STARTPTS,fps={FPS},"
                  f"scale={w}:{h}:force_original_aspect_ratio=increase,crop={w}:{h},setsar=1,"
                  f"trim=duration={CLIP_S},tpad=stop_mode=clone:stop_duration={CLIP_S},"
                  f"trim=duration={CLIP_S},setpts=PTS-STARTPTS,format=yuva420p[v{i}]")
        fc.append(f"[{masks[i]}:v]format=gray[m{i}]")
        fc.append(f"[v{i}][m{i}]alphamerge[r{i}]")
        fc.append(f"[{last}][r{i}]overlay={x}:{y}:eof_action=pass[o{i}]")
        pw, ph = pill_dims[i]
        fc.append(f"[o{i}][{pills[i]}:v]overlay={x + 14}:{y + h - ph - 14}:eof_action=pass[p{i}]")
        last = f"p{i}"
    fc.append(f"[{last}]trim=duration={CLIP_S},setpts=PTS-STARTPTS[vout]")

    # Audio-Mix: lautester Sprecher im Fokus, Rest sanft darunter, Limiter gegen Übersteuern
    loudest = max(range(n), key=lambda i: clips[i]["db"])
    for i in range(n):
        vol = 1.0 if (i == loudest or n == 1) else 0.32
        fc.append(f"[{ain[i]}:a]aresample=48000,aformat=channel_layouts=stereo,"
                  f"atrim=0:{CLIP_S},apad=whole_dur={CLIP_S},asetpts=PTS-STARTPTS,volume={vol}[a{i}]")
    fc.append("".join(f"[a{i}]" for i in range(n)) +
              f"amix=inputs={n}:normalize=0:duration=longest,alimiter=limit=0.9,atrim=0:{CLIP_S}[aout]")

    ff([*args, "-filter_complex", ";".join(fc), "-map", "[vout]", "-map", "[aout]",
        *ENC_V, *ENC_A, "-t", str(CLIP_S), "-movflags", "+faststart", str(out)])


def render_intro(title, line2, line3, out: Path, workdir: Path, dur=INTRO_S):
    card = workdir / f"intro_{secrets.token_hex(4)}.png"
    render_png({"type": "intro", "out": str(card), "title": title, "line2": line2, "line3": line3,
                "width": W, "height": H})
    vf = (f"color=c=black:s={W}x{H}:r={FPS}:d={dur}[bg];"
          f"[1:v]format=rgba,fade=t=in:st=0:d=0.35:alpha=1,fade=t=out:st={dur - 0.35}:d=0.35:alpha=1[t];"
          f"[bg][t]overlay=0:0:eof_action=pass,trim=duration={dur},setpts=PTS-STARTPTS[v]")
    ff(["-f", "lavfi", "-t", str(dur), "-i", "anullsrc=r=48000:cl=stereo",
        "-loop", "1", "-framerate", str(FPS), "-t", str(dur), "-i", str(card),
        "-filter_complex", vf, "-map", "[v]", "-map", "0:a", *ENC_V, *ENC_A,
        "-t", str(dur), "-movflags", "+faststart", str(out)])


def concat(parts, out: Path, workdir: Path):
    lst = workdir / f"concat_{secrets.token_hex(3)}.txt"
    lst.write_text("".join(f"file '{p}'\n" for p in parts))
    ff(["-f", "concat", "-safe", "0", "-i", str(lst), "-c", "copy", "-movflags", "+faststart", str(out)])


def german_date(d: dt.date, weekday=True):
    s = f"{d.day}. {MONTHS[d.month - 1]} {d.year}"
    return f"{WEEKDAYS[d.weekday()]}, {s}" if weekday else s


def hm(mins):
    h, m = divmod(int(mins), 60)
    return f"{h}" if m == 0 else f"{h}:{m:02d}"


def windows_for(sb, room_id, day):
    """Vom Admin eingestellte Fenster (6 Werte in Minuten) oder None = Standard."""
    try:
        rows = sb.select("room_schedules", f"room_id=eq.{room_id}&valid_from=lte.{day}"
                                           f"&select=mins&order=valid_from.desc&limit=1")
        if rows and len(rows[0]["mins"]) == 6:
            return rows[0]["mins"]
    except Exception:
        pass
    return None


def build_day_film(room_name, day, members_count, clips_by_slot, out: Path, workdir: Path, windows=None):
    """clips_by_slot: {slot: [{path,name,color,db}]} → (Dauer, Kapitel-Metadaten)"""
    parts, chapters = [], []
    slots = [s for s in (1, 2, 3) if clips_by_slot.get(s)]
    people = len({c["name"] for s in slots for c in clips_by_slot[s]})
    intro = workdir / "intro.mp4"
    render_intro(room_name, german_date(day),
                 f"{len(slots)} Kapitel · {people} {'Person' if people == 1 else 'Leute'}", intro, workdir)
    parts.append(intro)
    for s in slots:
        label, a, b = SLOTS[s]
        if windows:
            a, b = hm(windows[2 * s - 2]), hm(windows[2 * s - 1])
        cs = sorted(clips_by_slot[s], key=lambda c: c["name"].lower())
        part = workdir / f"kapitel_{s}.mp4"
        render_chapter(cs, label, f"{a}–{b} Uhr · {len(cs)} von {members_count} dabei", part, workdir)
        parts.append(part)
        chapters.append({"slot": s, "participants": len(cs),
                         "energy_db": max(c["db"] for c in cs),
                         "clips": [{"file": str(c["path"]), "id": c.get("id"), "name": c["name"], "color": c["color"], "db": c["db"]}
                                   for c in cs]})
    concat(parts, out, workdir)
    return INTRO_S + CLIP_S * len(slots), chapters


# ---------------------------------------------------------------------------
# Tagesverarbeitung
# ---------------------------------------------------------------------------
def safe_name(s):
    return re.sub(r"[^\w\-]+", "_", s, flags=re.UNICODE).strip("_") or "x"


def berlin_now():
    return dt.datetime.now(TZ)


def day_is_closed(day: dt.date, now=None):
    now = now or berlin_now()
    return day < now.date() or (day == now.date() and now.time() >= PROCESS_AFTER)


CI = os.environ.get("GITHUB_ACTIONS") == "true"   # läuft auf GitHub → Logs sind öffentlich
CUT_FALLBACK_H = 3      # so lange nach Tagesschluss wartet der Mac auf GitHub, bevor er selbst schneidet


def label(room):
    """Raumname im Log – auf GitHub nur eine neutrale Kennung (öffentliche Logs)."""
    return f"Raum {room['id'][:4]}" if CI else room["name"]


def safe_error(e):
    """Fehlerbeschreibung ohne Inhalte: Typ, HTTP-Status, Codezeilen (für öffentliche Logs)."""
    import traceback
    where = " ← ".join(f"{Path(f.filename).name}:{f.lineno} {f.name}"
                       for f in reversed(traceback.extract_tb(e.__traceback__)[-4:]))
    status = f" HTTP {e.status}" if getattr(e, "status", None) else ""
    if getattr(e, "status", None) in (401, 403):
        k = load_env().get("SUPABASE_SECRET_KEY", "")
        status += f" (Schlüssel: {len(k)} Zeichen, beginnt mit sb_secret_: {'ja' if k.startswith('sb_secret_') else 'nein'})"
    return f"{type(e).__name__}{status} @ {where}"


def fail(what, e):
    log(f"FEHLER {what}: {safe_error(e)}" if CI else f"FEHLER {what}: {e}")


def hours_since_close(day: dt.date, now=None):
    now = now or berlin_now()
    return (now - dt.datetime.combine(day, PROCESS_AFTER, TZ)).total_seconds() / 3600


def clip_base(r):
    return f"fenster{r['slot']}_{safe_name(r['account']['name'])}"


def find_local(day_dir: Path, base: str):
    return next(iter(sorted(day_dir.glob(base + ".*"))), None)


def day_dir_for(root: Path, room_name: str, day: dt.date) -> Path:
    return root / safe_name(room_name) / str(day.year) / day.strftime("%m-%d")


# ---------- Schneiden (GitHub jeden Abend, Mac nur als Ersatz) ----------
def cuttable_days(sb, wait_h=0.0):
    rows = sb.select("clips", "cut_at=is.null&select=room_id,day")
    pairs = sorted({(r["room_id"], r["day"]) for r in rows}, key=lambda x: x[1])
    now = berlin_now()
    return [(rid, d) for rid, d in pairs if hours_since_close(dt.date.fromisoformat(d), now) >= wait_h]


def cut_pending(sb, root=None, wait_h=0.0):
    todo = cuttable_days(sb, wait_h)
    if not todo:
        log("Nichts zu schneiden.")
    for room_id, day_s in todo:
        try:
            cut_day(sb, room_id, dt.date.fromisoformat(day_s), root)
        except Exception as e:  # ein kaputter Tag soll die anderen nicht blockieren
            fail(f"Schnitt {day_s}", e)


def cut_day(sb, room_id, day: dt.date, root=None):
    room = sb.select("rooms", f"id=eq.{room_id}&select=id,name")[0]
    members_count = len(sb.select("room_members", f"room_id=eq.{room_id}&select=account_id"))
    rows = sb.select("clips", f"room_id=eq.{room_id}&day=eq.{day}"
                              f"&select=id,slot,storage_path,cut_at,archived_at,account:accounts(name,color)")
    with tempfile.TemporaryDirectory(prefix="clips_cut_") as tmp:
        tmp = Path(tmp)
        by_slot, used, skipped = {}, [], 0
        for r in rows:
            if r["archived_at"]:      # Rohclip liegt nur noch im Mac-Archiv
                local = find_local(day_dir_for(root, room["name"], day), clip_base(r)) if root else None
                if not local:
                    skipped += 1
                    continue
            else:
                local = tmp / f"{r['id']}{Path(r['storage_path']).suffix or '.mp4'}"
                sb.download("clips", r["storage_path"], local)
                local = compress_if_large(local)
            db = mean_volume_db(local)
            by_slot.setdefault(r["slot"], []).append({"path": local, "name": r["account"]["name"],
                                                      "color": r["account"]["color"], "db": db, "id": r["id"]})
            used.append((r, db))
        if not by_slot:
            return
        out = tmp / "tagesfilm.mp4"
        duration, chapters = build_day_film(room["name"], day, members_count, by_slot, out, tmp,
                                            windows_for(sb, room_id, day))
        film_path = f"{room_id}/{day}.mp4"
        sb.upload("films", film_path, out)

    meta = {"members_count": members_count,
            "chapters": [{**ch, "clips": [{k: v for k, v in c.items() if k != "file"} for c in ch["clips"]]}
                         for ch in chapters]}
    sb.upsert("daily_films", {"room_id": room_id, "day": str(day), "storage_path": film_path,
                              "duration_s": duration, "meta": meta, "archived_at": None,
                              "participants": len({c["name"] for cs in by_slot.values() for c in cs})},
              "room_id,day")
    now_iso = dt.datetime.now(dt.timezone.utc).isoformat()
    for r, db in used:
        if not r["cut_at"]:
            sb.patch("clips", f"id=eq.{r['id']}", {"cut_at": now_iso, "audio_rms": db})
    note = f", {skipped} fehlten" if skipped else ""
    log(f"{label(room)} {day}: Tagesfilm hochgeladen ({duration:.0f} s, {len(used)} Clips{note})")


# ---------- Archivieren (nur Mac, wann immer er wach ist) ----------
def archive_pending(sb, root: Path):
    films = sb.select("daily_films", "archived_at=is.null&select=room_id,day,storage_path,meta,room:rooms(name)")
    for f in sorted(films, key=lambda f: f["day"]):
        try:
            archive_day(sb, root, f)
        except Exception as e:
            fail(f"Archiv {f['day']}", e)


def archive_day(sb, root: Path, f):
    room = {"id": f["room_id"], "name": f["room"]["name"]}
    day = dt.date.fromisoformat(f["day"])
    day_dir = day_dir_for(root, room["name"], day)
    day_dir.mkdir(parents=True, exist_ok=True)
    rows = sb.select("clips", f"room_id=eq.{room['id']}&day=eq.{day}&cut_at=not.is.null"
                              f"&select=id,slot,storage_path,archived_at,account:accounts(name,color)")
    files, fresh = {}, []
    for r in rows:
        local = find_local(day_dir, clip_base(r))
        if not local and not r["archived_at"]:
            local = day_dir / (clip_base(r) + (Path(r["storage_path"]).suffix or ".mp4"))
            sb.download("clips", r["storage_path"], local)
            local = compress_if_large(local)
        if local:
            files[r["id"]] = str(local)
        if not r["archived_at"]:
            fresh.append(r)
    sb.download("films", f["storage_path"], day_dir / "tagesfilm.mp4")

    meta = f.get("meta") or {}
    chapters = [{**ch, "clips": [{**c, "file": files.get(c.get("id"), "")} for c in ch["clips"]]}
                for ch in meta.get("chapters", [])]
    (day_dir / "meta.json").write_text(json.dumps({
        "room_id": room["id"], "room": room["name"], "day": str(day),
        "members_count": meta.get("members_count", 0), "chapters": chapters,
    }, ensure_ascii=False, indent=2))

    now_iso = dt.datetime.now(dt.timezone.utc).isoformat()
    for r in fresh:
        sb.patch("clips", f"id=eq.{r['id']}", {"archived_at": now_iso})
    sb.remove("clips", [r["storage_path"] for r in fresh])
    sb.patch("daily_films", f"room_id=eq.{room['id']}&day=eq.{day}", {"archived_at": now_iso})
    log(f"{label(room)} {day}: archiviert, {len(fresh)} Rohclips online gelöscht")


def compress_if_large(path: Path) -> Path:
    """Große Fallback-Videos (Systemkamera, 4K) fürs Archiv auf 720p verkleinern."""
    if path.stat().st_size <= 3 * 1024 * 1024:
        return path
    out = path.with_suffix(".mp4") if path.suffix != ".mp4" else path.with_name(path.stem + "_c.mp4")
    ff(["-i", str(path), "-t", str(CLIP_S), "-vf", "scale=720:-2", "-c:v", "libx264", "-preset", "veryfast",
        "-crf", "26", *ENC_A, "-movflags", "+faststart", str(out)])
    path.unlink()
    if out.name.endswith("_c.mp4"):
        out = out.rename(path.with_suffix(".mp4"))
    return out


def cleanup_old_films(sb):
    """Pro Raum bleiben nur die neuesten KEEP_FILMS Tagesfilme online.
    Ältere werden nur gelöscht, wenn der Mac sie schon archiviert hat."""
    removed = 0
    for room in sb.select("rooms", "select=id"):
        old = sb.select("daily_films", f"room_id=eq.{room['id']}&select=day,storage_path,archived_at"
                                       f"&order=day.desc&offset={KEEP_FILMS}")
        old = [f for f in old if f["archived_at"]]
        if not old:
            continue
        sb.remove("films", [f["storage_path"] for f in old])
        days = ",".join(f["day"] for f in old)
        sb.delete("daily_films", f"room_id=eq.{room['id']}&day=in.({days})")
        removed += len(old)
    if removed:
        log(f"{removed} ältere Tagesfilme online gelöscht (lokal archiviert).")


# ---------------------------------------------------------------------------
# Jahresfilm
# ---------------------------------------------------------------------------
def build_year(sb, root: Path, room, year: int):
    metas = []
    for p in sorted((root / safe_name(room["name"]) / str(year)).glob("*/meta.json")):
        try:
            metas.append(json.loads(p.read_text()))
        except Exception:
            pass
    if not metas:
        log(f"{room['name']} {year}: keine Tage im Archiv.")
        return

    # Pro Tag das beste Fenster: Gruppenbeteiligung (70 %) + Audio-Energie (30 %)
    best = []
    for m in metas:
        def score(ch):
            part = ch["participants"] / max(m["members_count"], 1)
            energy = min(max((ch["energy_db"] + 60) / 60, 0), 1)
            return 0.7 * part + 0.3 * energy
        ch = max(m["chapters"], key=score)
        if all(Path(c["file"]).exists() for c in ch["clips"]):
            best.append((score(ch), dt.date.fromisoformat(m["day"]), ch))

    max_segments = int((YEAR_MAX_MIN * 60 - INTRO_S) // CLIP_S)
    chosen = sorted(sorted(best, key=lambda x: -x[0])[:max_segments], key=lambda x: x[1])
    log(f"{room['name']} {year}: {len(chosen)} von {len(best)} Tagen im Jahresfilm")

    out_dir = root / safe_name(room["name"]) / str(year)
    out = out_dir / f"jahresfilm_{year}.mp4"
    with tempfile.TemporaryDirectory(prefix="clips_year_") as tmp:
        tmp = Path(tmp)
        intro = tmp / "intro.mp4"
        render_intro(f"Jahresrückblick {year}", room["name"], f"{len(chosen)} Tage", intro, tmp, dur=2.5)
        parts = [intro]
        for i, (_, day, ch) in enumerate(chosen):
            part = tmp / f"tag_{i:03d}.mp4"
            clips = [{"path": Path(c["file"]), "name": c["name"], "color": c["color"], "db": c["db"]}
                     for c in ch["clips"]]
            label = SLOTS[ch["slot"]][0]
            render_chapter(clips, f"{day.day}. {MONTHS[day.month - 1]}", f"{label} · {len(clips)} dabei", part, tmp)
            parts.append(part)
        concat(parts, out, tmp)

    path = f"{room['id']}/jahr-{year}.mp4"
    sb.upload("films", path, out)
    sb.upsert("year_films", {"room_id": room["id"], "year": year, "storage_path": path,
                             "duration_s": 2.5 + CLIP_S * len(chosen)}, "room_id,year")
    log(f"  ✔ Jahresfilm {year} hochgeladen")


def maybe_build_years(sb, env):
    now = berlin_now()
    years = []
    if now.month == 12 and now.day == 31 and now.time() >= PROCESS_AFTER:
        years.append(now.year)
    if now.month == 1:          # Nachholen, falls der Mac an Silvester aus war
        years.append(now.year - 1)
    for year in years:
        done = {f["room_id"] for f in sb.select("year_films", f"year=eq.{year}&select=room_id")}
        for room in sb.select("rooms", "select=id,name"):
            if room["id"] not in done:
                build_year(sb, archive_root(env), room, year)


# ---------------------------------------------------------------------------
# Start-Accounts
# ---------------------------------------------------------------------------
def gen_code():
    letters = "ABCDEFGHJKLMNPQRSTUVWXYZ"
    return "".join(secrets.choice(letters) for _ in range(2)) + "-" + "".join(secrets.choice("0123456789") for _ in range(4))


def cmd_seed(sb, args):
    src = HERE / "start-accounts.local.txt"
    if not src.exists():
        sys.exit(f"Fehlt: {src}")
    room, people = None, []
    for line in src.read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if not line or line.startswith("#"):
            m = re.match(r"#\s*Raum:\s*(.+)", line)
            if m:
                room = m.group(1).strip()
            continue
        admin = line.lower().endswith("(admin)")
        people.append((re.sub(r"\s*\(admin\)\s*$", "", line, flags=re.I), admin))
    if not room or not people:
        sys.exit("start-accounts.local.txt braucht eine Zeile '# Raum: …' und mindestens einen Namen.")
    if sb.select("accounts", "select=id&limit=1") and not args.force:
        sys.exit("Es gibt schon Accounts. Weitere bitte im Admin-Panel der App anlegen (oder --force).")

    out = HERE / "zugangscodes.local.txt"
    lines = [f"Clips – Zugangscodes ({dt.date.today()}) · Raum: {room}", "NICHT teilen außer mit der jeweiligen Person.", ""]
    for i, (name, admin) in enumerate(people):
        code = gen_code()
        sb.rpc("seed_account", {"p_name": name, "p_color": COLORS[i % len(COLORS)], "p_code": code,
                                "p_is_admin": admin, "p_room": room})
        lines.append(f"{name:<12} {code}{'   (Admin)' if admin else ''}")
    out.write_text("\n".join(lines) + "\n", encoding="utf-8")
    os.chmod(out, 0o600)
    log(f"✔ {len(people)} Accounts im Raum „{room}“ angelegt. Codes stehen nur hier: {out}")


# ---------------------------------------------------------------------------
# Demo (ohne Supabase) – zum Testen des Schnitts
# ---------------------------------------------------------------------------
def cmd_demo(args):
    need_ffmpeg()
    out_dir = Path(args.out).expanduser()
    out_dir.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix="clips_demo_") as tmp:
        tmp = Path(tmp)
        by_slot = {}
        counts = {1: args.people, 2: max(1, args.people - 2), 3: min(9, args.people)}
        for s, n in counts.items():
            for i in range(n):
                f = tmp / f"s{s}_p{i}.mp4"
                hue = (i * 47 + s * 13) % 360
                ff(["-f", "lavfi", "-i", f"testsrc2=s=720x1280:r=30:d={CLIP_S}",
                    "-f", "lavfi", "-i", f"sine=f={220 + i * 60}:d={CLIP_S}",
                    "-vf", f"hue=h={hue}", "-af", f"volume={0.2 + 0.1 * i}",
                    "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", str(f)])
                by_slot.setdefault(s, []).append({"path": f, "name": f"Person {i + 1}",
                                                  "color": COLORS[i % len(COLORS)], "db": mean_volume_db(f)})
        out = out_dir / f"demo_{args.people}.mp4"
        dur, _ = build_day_film("Demo-Raum", berlin_now().date(), args.people, by_slot, out, tmp)
    log(f"✔ Demo-Film: {out} ({dur:.0f} s)")


# ---------------------------------------------------------------------------
# Autostart (launchd)
# ---------------------------------------------------------------------------
PLIST = Path.home() / "Library/LaunchAgents/de.clips.schnitt.plist"
LOG = Path.home() / "Library/Logs/clips-schnitt.log"


def cmd_install_autostart():
    PLIST.parent.mkdir(parents=True, exist_ok=True)
    PLIST.write_text(f"""<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>de.clips.schnitt</string>
  <key>ProgramArguments</key><array>
    <string>/usr/bin/python3</string><string>{Path(__file__).resolve()}</string><string>run</string>
  </array>
  <key>EnvironmentVariables</key><dict>
    <key>PATH</key><string>/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin</string>
  </dict>
  <key>RunAtLoad</key><true/>
  <key>StartInterval</key><integer>1800</integer>
  <key>StartCalendarInterval</key><dict><key>Hour</key><integer>23</integer><key>Minute</key><integer>10</integer></dict>
  <key>StandardOutPath</key><string>{LOG}</string>
  <key>StandardErrorPath</key><string>{LOG}</string>
</dict></plist>
""")
    uid = os.getuid()
    subprocess.run(["launchctl", "bootout", f"gui/{uid}", str(PLIST)], capture_output=True)
    subprocess.run(["launchctl", "bootstrap", f"gui/{uid}", str(PLIST)], check=True)
    log(f"✔ Autostart eingerichtet: alle 30 Min + 23:10 Uhr + nach dem Aufwachen. Log: {LOG}")


def cmd_uninstall_autostart():
    subprocess.run(["launchctl", "bootout", f"gui/{os.getuid()}", str(PLIST)], capture_output=True)
    PLIST.unlink(missing_ok=True)
    log("Autostart entfernt.")


# ---------------------------------------------------------------------------
def main():
    ap = argparse.ArgumentParser(description="Clips – Schnitt-Skript")
    sub = ap.add_subparsers(dest="cmd", required=True)
    sub.add_parser("run")
    c = sub.add_parser("cut")
    c.add_argument("--check", action="store_true", help="nur Anzahl schneidbarer Tage ausgeben")
    s = sub.add_parser("seed")
    s.add_argument("--force", action="store_true")
    y = sub.add_parser("year")
    y.add_argument("year", type=int)
    d = sub.add_parser("demo")
    d.add_argument("--people", type=int, default=7)
    d.add_argument("--out", default="~/Movies/Clips-Demo")
    sub.add_parser("install-autostart")
    sub.add_parser("uninstall-autostart")
    args = ap.parse_args()

    if args.cmd == "demo":
        return cmd_demo(args)
    if args.cmd == "install-autostart":
        return cmd_install_autostart()
    if args.cmd == "uninstall-autostart":
        return cmd_uninstall_autostart()

    env = load_env()
    sb = connect(env)
    if args.cmd == "seed":
        return cmd_seed(sb, args)
    if args.cmd == "cut" and args.check:
        return print(len(cuttable_days(sb)))

    need_ffmpeg()
    lock = open(HERE / ".lock", "w")
    try:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except BlockingIOError:
        log("Läuft schon – Abbruch.")
        return
    if args.cmd == "year":
        for room in sb.select("rooms", "select=id,name"):
            build_year(sb, archive_root(env), room, args.year)
        return
    if args.cmd == "cut":                 # GitHub: nur schneiden + aufräumen
        cut_pending(sb)
        cleanup_old_films(sb)
        return
    root = archive_root(env)              # Mac: Ersatz-Schnitt, Archiv, Jahresfilm
    cut_pending(sb, root, wait_h=CUT_FALLBACK_H)
    archive_pending(sb, root)
    maybe_build_years(sb, env)
    cleanup_old_films(sb)


if __name__ == "__main__":
    try:
        main()
    except Exception as e:      # auf GitHub keine Details (öffentliche Logs)
        if not CI:
            raise
        print(f"[{dt.datetime.now(TZ):%Y-%m-%d %H:%M:%S}] FEHLER: {safe_error(e)}", file=sys.stderr, flush=True)
        sys.exit(1)
