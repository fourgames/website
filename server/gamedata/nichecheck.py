"""Market section 7's "My games in their niches" and "Idea checker": Claude's niches, one game at a time.

The niche job (server/steamdata/niches.py) sorts every recent Steam game into a niche in batches. The
dashboard also wants two things now, so these run its same code straight away (one Haiku request each,
the niche list cached, about $0.001-0.003):

  POST /v1/admin/niches/mine  {appids: [ids]}   -> {games: {appid: {name, niche, niche2, proposed, ...}}, sortedNow, usd, stopped}
       Each of the owner's games with the niche Claude put it in; games not sorted yet (or whose store
       text changed) are sorted now, with the same prompt and saved in niches.db like the batches' ones.
  POST /v1/admin/niches/idea  {text}            -> {niche, niche2, proposed, proposedFamily, model, usd}
       Where a game idea (a sentence or two) would sit. Only the spend is kept.

Both spend from the niche job's pot: its spend table (so they count toward the spend cap and, through
feedback/run.py niche_spend, the shared Claude credit), and both refuse while niche sorting is paused in
Market section 7, at the cap, or when the credit guard has stopped Claude (Niches.stop_reason).

Needs the steamdata package beside gamedata (the server's checkout has both) and read access to
steam.db (STEAM_DB, default /srv/fourgames/steamdata/steam.db) and niches.db (NICHES_DB). Behind
admin.require_admin. The key is ANTHROPIC_API_KEY, as for the ideas.
"""

from __future__ import annotations

import asyncio
import logging
import os
from typing import Any

from aiohttp import web

from . import web as W
from .limits import Refused, read_json

log = logging.getLogger("gamedata.nichecheck")

KB = 1024
BODY_CAPS = (8 * KB, 8 * KB)
MAX_APPS = 20                       # one classify request (niches.PER_REQUEST)
NICHECHECK = web.AppKey("nichecheck", object)


class Setup:
    """Where the files are and the Claude client (a test swaps in a fake). One Claude call at a time."""

    def __init__(self):
        self.claude = None
        self._lock: asyncio.Lock | None = None

    @property
    def lock(self) -> asyncio.Lock:
        if self._lock is None:
            self._lock = asyncio.Lock()
        return self._lock


def _paths() -> tuple[str, str]:
    from steamdata import niches
    from steamdata.config import DEFAULT_DB_PATH
    return (os.environ.get("STEAM_DB", "").strip() or DEFAULT_DB_PATH,
            os.environ.get("NICHES_DB", "").strip() or niches.DEFAULT_NICHES_DB)


def _store(setup: Setup):
    from steamdata import niches
    steam_db, path = _paths()
    if not os.path.exists(path):
        raise Refused(503, "niches_not_built", "the niche list isn't on the server yet (steamdata/niches.py)")
    if setup.claude is None:
        key = os.environ.get("ANTHROPIC_API_KEY", "").strip()
        if not key:
            raise Refused(503, "claude_not_configured", "the server has no ANTHROPIC_API_KEY in its environment")
        setup.claude = niches.Claude(key)
    store = niches.Niches(path, setup.claude)
    if not store.niche_list():
        store.close()
        raise Refused(503, "niches_not_built", "the niche list is empty (steamdata/niches.py discover and split)")
    return store, steam_db


def _claude_refused(error: Exception) -> Refused:
    text = str(error)
    if "answered 429" in text or "answered 529" in text:
        return Refused(429, "claude_busy", "Claude is busy; try again in a minute", {"Retry-After": "60"})
    if "answered 401" in text:
        return Refused(503, "claude_key_refused", "Anthropic refused the server's ANTHROPIC_API_KEY")
    log.warning("niche check: %s", text[:300])
    return Refused(502, "claude_error", "Claude had a problem; try again")


def _mine(setup: Setup, appids: list[int]) -> dict[str, Any]:
    from steamdata import niches
    store, steam_db = _store(setup)
    try:
        games = niches.read_games_by_id(steam_db, appids)
        guard = niches.guard_inputs()
        store.use_model(guard[0])
        stop = store.stop_reason(*guard)
        try:
            out = store.sort_own(games, stop)
        except niches.ClaudeError as error:
            raise _claude_refused(error) from None
        out["missing"] = [a for a in appids if str(a) not in out["games"]]
        return out
    finally:
        store.close()


def _idea(setup: Setup, text: str) -> dict[str, Any]:
    from steamdata import niches
    store, _ = _store(setup)
    try:
        guard = niches.guard_inputs()
        store.use_model(guard[0])
        stop = store.stop_reason(*guard)
        if stop:
            raise Refused(409, f"niches_{stop[0]}", stop[1])
        if store.ideas_today() >= niches.IDEAS_PER_DAY:
            raise Refused(429, "too_many_ideas", f"{niches.IDEAS_PER_DAY} ideas checked in the last 24 hours; try again tomorrow")
        try:
            return store.idea(text, None)
        except niches.ClaudeError as error:
            raise _claude_refused(error) from None
    finally:
        store.close()


async def mine(request: web.Request) -> web.Response:
    from .admin import require_admin
    require_admin(request)
    body = await read_json(request, *BODY_CAPS, require_json_type=True)
    appids = body.get("appids") if isinstance(body, dict) else None
    if not isinstance(appids, list) or not 0 < len(appids) <= MAX_APPS or not all(type(a) is int and 0 < a < 2**31 for a in appids):
        raise Refused(400, "bad_request", f"send {{appids: [Steam app ids]}}, at most {MAX_APPS}")
    setup: Setup = request.app[NICHECHECK]
    async with setup.lock:
        out = await asyncio.to_thread(_mine, setup, list(dict.fromkeys(appids)))
    if out["sortedNow"]:
        log.info("sorted %d of the owner's games into niches for $%.4f", out["sortedNow"], out["usd"])
    return W.ok(out)


async def idea(request: web.Request) -> web.Response:
    from steamdata import niches
    from .admin import require_admin
    require_admin(request)
    body = await read_json(request, *BODY_CAPS, require_json_type=True)
    text = body.get("text") if isinstance(body, dict) and set(body) <= {"text"} else None
    if not isinstance(text, str) or len(text.strip()) < 10 or len(text) > niches.MAX_IDEA:
        raise Refused(400, "bad_request", f"send {{text}}: the idea in a sentence or two (10 to {niches.MAX_IDEA} characters)")
    setup: Setup = request.app[NICHECHECK]
    async with setup.lock:
        out = await asyncio.to_thread(_idea, setup, text.strip())
    log.info("idea placed in %s for $%.4f", (out["niche"] or {}).get("name") or f"new: {out['proposed']}", out["usd"])
    return W.ok(out)


def add_routes(app: web.Application, v1: str) -> None:
    if NICHECHECK not in app:
        app[NICHECHECK] = Setup()
    app.router.add_route("POST", f"{v1}/niches/mine", mine)
    app.router.add_route("POST", f"{v1}/niches/idea", idea)
