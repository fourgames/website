"""Creators the owner has ruled out for a game: "he won't play it".

Why this exists rather than another scoring rule. Camodo Gaming came 3rd for Deadstop and the owner's
read was that he would never cover it: he plays 3D realistic co-op automobile sims, where Deadstop is
a solo 2.5D side-scrolling incremental. The tags don't say that anywhere. They say the opposite, and
every way of asking them was tried: his best game (Nightmare Drive: Zombies, Driving, Survival) scores
a perfect 1.0 one-sided and 0.70 on the two-sided similarity used for look-alikes, higher than
Splattercatgaming's best (0.475) or Idle cub's (0.527); the share of a game's own tags that ours
lacks is identical for him and Splattercatgaming (0.57). Any cut that moved him moved the channels the
owner actually wants, because on the numbers they are the same channel.

So this is the owner's judgement, kept rather than re-argued. Per game, not global: Camodo is wrong
for Deadstop and might be right for a 3D vehicle game later. Reversible, and no reason is required,
because the whole point is that the reason isn't in the data.

Never emailing an address again is a different thing and stays where it is (outreach_suppress, by
address, permanent, for opt-outs and bounces).
"""

from __future__ import annotations

import time
from typing import Any

from .db import Store

SCHEMA = """
CREATE TABLE IF NOT EXISTS creator_skips (
    appid      INTEGER NOT NULL,        -- the game they're not a fit for
    creator_id TEXT NOT NULL,           -- youtube_channels.channel_id, or "tw:<id>" for a streamer
    note       TEXT NOT NULL DEFAULT '',
    at         INTEGER NOT NULL,
    PRIMARY KEY (appid, creator_id)
);
"""
NOTE_MAX = 300


class SkipsError(ValueError):
    """A request the list can't take; the message says why."""


def prepare(store: Store) -> Store:
    store.db.executescript(SCHEMA)
    return store


def state(store: Store) -> dict[str, Any]:
    """{skips: {appid: {creator_id: {note, at}}}}, as the export and the dashboard carry it."""
    out: dict[str, dict[str, Any]] = {}
    for appid, cid, note, at in store.db.execute(
            "SELECT appid, creator_id, note, at FROM creator_skips ORDER BY at"):
        out.setdefault(str(appid), {})[cid] = {"note": note, "at": at}
    return {"skips": out}


def update(store: Store, body: dict[str, Any], now: float | None = None) -> dict[str, Any]:
    """{appid, creator, skip: bool, note?}: rule a creator out for that game, or put them back."""
    now = int(now if now is not None else time.time())
    appid, cid, skip = body.get("appid"), body.get("creator"), body.get("skip")
    if type(appid) is not int or appid <= 0:
        raise SkipsError("appid must be a game's Steam appid")
    if not isinstance(cid, str) or not 1 <= len(cid) <= 64:
        raise SkipsError("creator must be a channel id")
    if not isinstance(skip, bool):
        raise SkipsError("skip must be true or false")
    note = body.get("note") or ""
    if not isinstance(note, str) or len(note) > NOTE_MAX:
        raise SkipsError(f"note must be text, at most {NOTE_MAX} characters")
    with store.db:
        if skip:
            store.db.execute(
                """INSERT INTO creator_skips (appid, creator_id, note, at) VALUES (?, ?, ?, ?)
                   ON CONFLICT (appid, creator_id) DO UPDATE SET note = excluded.note, at = excluded.at""",
                (appid, cid, note.strip(), now))
        else:
            store.db.execute("DELETE FROM creator_skips WHERE appid = ? AND creator_id = ?", (appid, cid))
    return state(store)
