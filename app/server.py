"""Hologram Lyrics Studio - local app server.

Run from the project folder:
    python app/server.py --port 50731

The browser UI talks to this server. The server:
  * fetches time-synced lyrics from LRCLIB (free, no key),
  * suggests songs for the search box (Deezer catalog, iTunes fallback),
  * reads what the Spotify desktop app is playing on this PC (Windows media
    sessions, via pcmedia.py - no login needed).

The lyrics are drawn in the browser on a simulated 240x240 screen, in white
Indie Flower handwriting on pure black. Playback can follow the Spotify app on
this PC, or the user's Spotify account on any device (the browser calls the
Spotify Web API directly).
"""

import argparse
import re
import threading
import time

import requests
from flask import Flask, jsonify, request, send_from_directory

from pathlib import Path

import pcmedia

ROOT = Path(__file__).resolve().parent
app = Flask(__name__, static_folder=str(ROOT / "static"), static_url_path="/static")
app.config["SEND_FILE_MAX_AGE_DEFAULT"] = 0

UA = {"User-Agent": "HologramLyricsStudio/0.1 (local hobby project)"}
LRCLIB = "https://lrclib.net/api"

TS_RE = re.compile(r"\[(\d{1,2}):(\d{1,2})(?:[.:](\d{1,3}))?\]")
TITLE_BRACKETS_RE = re.compile(r"\s*[\(\[].*?[\)\]]")
# ' - 2008 Remastered', ' - Live', ' - From "Film"' ... but not ' - Siyavar Ram Ji'
VERSION_TAIL_RE = re.compile(
    r"\s+[-\u2013\u2014]\s+(?:(?:19|20)\d{2}\s+)?"
    r"(?:remaster(?:ed)?|live|radio|extended|single|album|original|bonus|deluxe|explicit|clean|"
    r"acoustic|instrumental|karaoke|demo|mono|stereo|edition|version|mix|from\b.*|soundtrack\b.*|"
    r"motion picture\b.*).*$",
    re.I,
)
TITLE_FEAT_RE = re.compile(r"\s+(?:feat\.?|ft\.?|featuring)\s+.*$", re.I)
ARTIST_SPLIT_RE = re.compile(r"\s*(?:,|&|/|;|\bfeat\.?\b|\bft\.?\b|\bwith\b)\s*", re.I)
WORD_RE = re.compile(r"\w+", re.UNICODE)

_CACHE = {}
_CACHE_LOCK = threading.Lock()
_CACHE_TTL = 600  # seconds


def _cache_get(key):
    now = time.time()
    with _CACHE_LOCK:
        hit = _CACHE.get(key)
        if hit and now - hit[0] < _CACHE_TTL:
            return hit[1]
        if hit:
            _CACHE.pop(key, None)
    return None


def _cache_put(key, value):
    with _CACHE_LOCK:
        if len(_CACHE) > 200:
            _CACHE.clear()
        _CACHE[key] = (time.time(), value)


def parse_lrc(synced):
    """Convert an LRC string to a sorted list of {t, text}, one entry per timestamp."""
    out = []
    for raw in synced.splitlines():
        stamps = TS_RE.findall(raw)
        if not stamps:
            continue
        text = TS_RE.sub("", raw).strip()
        if not text:
            continue
        for mm, ss, frac in stamps:
            sec = int(mm) * 60 + int(ss)
            if frac:
                sec += float("0." + frac)
            out.append({"t": round(sec, 3), "text": text})
    out.sort(key=lambda x: x["t"])
    # drop exact duplicates (same time and text)
    dedup = []
    for ln in out:
        if dedup and dedup[-1]["t"] == ln["t"] and dedup[-1]["text"] == ln["text"]:
            continue
        dedup.append(ln)
    return dedup


def clean_title(name):
    """'My Way - 2008 Remastered' -> 'My Way'. Real title words after ' - ' stay."""
    s = str(name or "").strip()
    t = TITLE_BRACKETS_RE.sub("", s)
    t = VERSION_TAIL_RE.sub("", t)
    t = TITLE_FEAT_RE.sub("", t)
    t = re.sub(r"\s+", " ", t).strip(" -")
    return t or s


def title_words(text):
    return {w for w in WORD_RE.findall(str(text or "").casefold()) if w}


def title_matches(want, got):
    """True when most words of the wanted title appear in the found title."""
    w = title_words(want)
    if not w:
        return False
    g = title_words(got)
    return bool(g) and len(w & g) / len(w) >= 0.6


def clean_artist(name):
    """'Artist A, Artist B' -> 'Artist A'."""
    s = str(name or "").strip()
    first = ARTIST_SPLIT_RE.split(s)[0].strip()
    return first or s


def lyric_queries(track, artist):
    """Queries to try, best first: raw, cleaned, then title-only fallbacks."""
    raw_t, raw_a = str(track or "").strip(), str(artist or "").strip()
    c_t, c_a = clean_title(raw_t), clean_artist(raw_a)
    out = []
    for t, a in ((raw_t, raw_a), (c_t, c_a), (c_t, raw_a), (c_t, ""), (raw_t, "")):
        key = (t.lower(), a.lower())
        if t and key not in out:
            out.append(key)
    return out


def lrclib_lyrics(track, artist):
    track = str(track or "").strip()
    artist = str(artist or "").strip()
    cache_key = "lyr|" + track.lower() + "|" + artist.lower()
    cached = _cache_get(cache_key)
    if cached:
        return cached, None

    want_title = clean_title(track).lower()
    want_artist = clean_artist(artist).lower()
    had_any = False

    for q_title, q_artist in lyric_queries(track, artist):
        params = {"track_name": q_title}
        if q_artist:
            params["artist_name"] = q_artist
        r = requests.get(f"{LRCLIB}/search", params=params, headers=UA, timeout=25)
        r.raise_for_status()
        results = r.json()
        if not isinstance(results, list):
            continue
        cands = [x for x in results if isinstance(x, dict)]
        if cands:
            had_any = True

        def score(rec):
            s = 0
            if rec.get("syncedLyrics"):
                s += 10
            rt = str(rec.get("trackName", "")).strip().lower()
            if rt and (rt == q_title or rt == want_title or rt == track.lower()):
                s += 3
            ra = str(rec.get("artistName", "")).strip().lower()
            if want_artist and (ra == want_artist or want_artist in ra or ra.split(",")[0].strip() == want_artist):
                s += 3
            if rec.get("instrumental"):
                s -= 4
            return s

        cands.sort(key=score, reverse=True)
        pick = next(
            (c for c in cands if c.get("syncedLyrics") and title_matches(want_title, c.get("trackName") or q_title)),
            None,
        )
        if not pick:
            continue
        lines = parse_lrc(pick["syncedLyrics"])
        if not lines:
            continue
        data = {
            "track": pick.get("trackName") or track,
            "artist": pick.get("artistName") or artist,
            "album": pick.get("albumName") or "",
            "duration": float(pick.get("duration") or 0),
            "lines": lines,
            "source": "LRCLIB",
        }
        _cache_put(cache_key, data)
        return data, None

    if had_any:
        return None, "Found the song on LRCLIB, but it has no time-synced lyrics."
    return None, "No lyrics found on LRCLIB. Try again with a simpler title."


@app.get("/")
def index():
    return send_from_directory(app.static_folder, "index.html")


@app.get("/api/health")
def health():
    return jsonify(ok=True, app="Hologram Lyrics Studio")


@app.get("/api/nowplaying")
def api_nowplaying():
    """Song shown by the Spotify desktop app on this PC (Windows media sessions)."""
    return jsonify(pcmedia.now_playing())


DEEZER_SEARCH = "https://api.deezer.com/search"
ITUNES_SEARCH = "https://itunes.apple.com/search"
LOW_PRIORITY_RE = re.compile(
    r"\b(remix|live|karaoke|cover|tribute|instrumental|acoustic|version|parody|sped up|slowed|reverb|8d)\b",
    re.I,
)
COVER_ARTIST_RE = re.compile(
    r"\b(kidz bop|lullapop|rockabye baby|piano tribute|tribute players|music box|lullaby|karaoke|8-bit|8 bit)\b",
    re.I,
)


def _search_deezer(q):
    r = requests.get(DEEZER_SEARCH, params={"q": q, "limit": 20}, headers=UA, timeout=15)
    r.raise_for_status()
    data = r.json()
    if not isinstance(data, dict) or data.get("error"):
        raise ValueError("Deezer search error")
    out = []
    for it in data.get("data") or []:
        if not isinstance(it, dict):
            continue
        name = str(it.get("title") or "").strip()
        artist = str((it.get("artist") or {}).get("name") or "").strip()
        album = it.get("album") or {}
        if not name or not artist:
            continue
        try:
            dur = int(it.get("duration") or 0)
        except (TypeError, ValueError):
            dur = 0
        out.append({
            "track": name,
            "artist": artist,
            "album": str(album.get("title") or "").strip(),
            "duration": dur,
            "artwork": str(album.get("cover_medium") or album.get("cover_small") or ""),
            "year": "",
            "rank": int(it.get("rank") or 0),
        })
    return out


def _search_itunes(q):
    r = requests.get(
        ITUNES_SEARCH,
        params={"term": q, "media": "music", "entity": "song", "limit": 15, "country": "US"},
        headers=UA,
        timeout=15,
    )
    r.raise_for_status()
    data = r.json()
    raw = data.get("results") if isinstance(data, dict) else []
    out = []
    for it in raw or []:
        if not isinstance(it, dict):
            continue
        name = str(it.get("trackName") or "").strip()
        artist = str(it.get("artistName") or "").strip()
        if not name or not artist:
            continue
        try:
            dur = int(round(float(it.get("trackTimeMillis") or 0) / 1000.0))
        except (TypeError, ValueError):
            dur = 0
        release = str(it.get("releaseDate") or "")
        out.append({
            "track": name,
            "artist": artist,
            "album": str(it.get("collectionName") or "").strip(),
            "duration": dur,
            "artwork": str(it.get("artworkUrl100") or ""),
            "year": release[:4] if release[:4].isdigit() else "",
            "rank": 0,
        })
    return out


@app.get("/api/search")
def api_search():
    """Song suggestions for the search box (Deezer catalog, iTunes fallback; no key)."""
    q = (request.args.get("q") or "").strip()
    if len(q) < 2:
        return jsonify(results=[], query=q)
    cache_key = "srch|" + q.lower()
    cached = _cache_get(cache_key)
    if cached is not None:
        return jsonify(results=cached, query=q, cached=True)

    items, err = [], None
    try:
        items = _search_deezer(q)
    except (requests.RequestException, ValueError) as e:
        err = e
    if not items:
        try:
            items = _search_itunes(q)
        except (requests.RequestException, ValueError) as e:
            err = err or e
    if not items and err is not None:
        return jsonify(error=f"Song search failed: {err}"), 502

    seen, uniq = set(), []
    for it in items:
        key = (it["track"].lower(), it["artist"].lower())
        if key in seen:
            continue
        seen.add(key)
        uniq.append(it)

    words = [w for w in re.split(r"[^0-9a-z]+", q.lower()) if w]
    ql = q.lower()
    q_has_edit = bool(LOW_PRIORITY_RE.search(ql))

    def rank(pair):
        idx, item = pair
        hay = (item["track"] + " " + item["artist"]).lower()
        hits = sum(1 for w in words if w in hay)
        s = hits * 10
        if not q_has_edit and LOW_PRIORITY_RE.search(item["track"]):
            s -= 12
        if COVER_ARTIST_RE.search(item["artist"]):
            s -= 12
        if item["track"].lower().startswith(ql):
            s += 4
        return (-s, idx)

    ranked = [it for _, it in sorted(enumerate(uniq), key=rank)]
    out = []
    for it in ranked[:10]:
        it = dict(it)
        it.pop("rank", None)
        out.append(it)
    _cache_put(cache_key, out)
    return jsonify(results=out, query=q)


@app.get("/api/lyrics")
def api_lyrics():
    track = (request.args.get("track") or "").strip()
    artist = (request.args.get("artist") or "").strip()
    if not track:
        return jsonify(error="Enter a song title."), 400
    try:
        data, err = lrclib_lyrics(track, artist)
    except requests.RequestException as e:
        return jsonify(error=f"Could not reach LRCLIB: {e}"), 502
    if err:
        return jsonify(error=err), 404
    return jsonify(data)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--port", type=int, default=50731)
    ap.add_argument("--host", default="127.0.0.1")
    args = ap.parse_args()
    print(f"Hologram Lyrics Studio on http://{args.host}:{args.port}", flush=True)
    app.run(host=args.host, port=args.port, debug=False, threaded=True, use_reloader=False)


if __name__ == "__main__":
    main()
