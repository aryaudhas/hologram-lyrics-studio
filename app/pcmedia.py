"""Now-playing reader for the Spotify desktop app on this Windows PC.

Reads the Windows System Media Transport Controls (SMTC) sessions with the
`winrt` package. No login and no API key. It only sees Spotify playing on this
computer; for the phone or the web player use the Spotify account source.
"""

import asyncio
import datetime
import threading
import time

try:
    from winrt.windows.media.control import GlobalSystemMediaTransportControlsSessionManager as _Manager
    _IMPORT_ERROR = ""
except Exception as _e:  # not Windows, or the winrt package is missing
    _Manager = None
    _IMPORT_ERROR = str(_e) or type(_e).__name__

STATUS_PLAYING = 4
STATUS_PAUSED = 5

_LOCK = threading.Lock()
_LAST = {"at": 0.0, "data": None}


def _seconds(td):
    try:
        v = float(td.total_seconds())
        return v if v == v else 0.0  # NaN -> 0
    except Exception:
        return 0.0


async def _read_async():
    mgr = await _Manager.request_async()
    best = None
    for s in list(mgr.get_sessions()):
        try:
            app = str(s.source_app_user_model_id or "")
            if "spotify" not in app.lower():
                continue
            status = int(s.get_playback_info().playback_status)
            rank = 2 if status == STATUS_PLAYING else (1 if status in (1, 2, STATUS_PAUSED) else 0)
            if best is None or rank > best[0]:
                best = (rank, s, app, status)
        except Exception:
            continue
    if best is None:
        return {"available": True, "found": False}

    _, session, app, status = best
    props = await session.try_get_media_properties_async()
    title = str(getattr(props, "title", "") or "").strip()
    artist = str(getattr(props, "artist", "") or "").strip()
    if not title:
        return {"available": True, "found": False, "app": app}

    tl = session.get_timeline_properties()
    start = _seconds(tl.start_time)
    end = _seconds(tl.end_time) - start
    pos = _seconds(tl.position) - start
    playing = status == STATUS_PLAYING
    if playing and tl.last_updated_time is not None:
        try:
            age = (datetime.datetime.now(datetime.timezone.utc) - tl.last_updated_time).total_seconds()
            if 0.0 < age < 10.0:  # seconds since the app last reported the position
                pos += age
        except Exception:
            pass
    if end > 0:
        pos = min(max(0.0, pos), end)
    else:
        pos = max(0.0, pos)
    return {
        "available": True,
        "found": True,
        "app": app,
        "playing": playing,
        "title": title,
        "artist": artist,
        "position": round(pos, 3),
        "duration": round(max(0.0, end), 3),
    }


def now_playing():
    """Return the Spotify track shown by the desktop app (blocking, never raises)."""
    if _Manager is None:
        return {"available": False, "found": False, "error": _IMPORT_ERROR or "The winrt package is not installed."}
    with _LOCK:
        now = time.monotonic()
        if _LAST["data"] is not None and now - _LAST["at"] < 0.2:
            return _LAST["data"]
        try:
            data = asyncio.run(asyncio.wait_for(_read_async(), timeout=2.5))
        except Exception as e:
            data = {"available": True, "found": False, "error": str(e) or type(e).__name__}
        _LAST["at"] = time.monotonic()
        _LAST["data"] = data
        return data
