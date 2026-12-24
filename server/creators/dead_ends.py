"""Creators there is no way to write to: everything was checked, or they asked not to be emailed.

The dashboard's "no way in yet" said two things at once: "nobody has looked properly" and "there is
nothing to find". On 2026-12-24 the Deadstop list had 66 of them, and 23 had never even had their
About page checked: 15 of those had a hidden email, and four more addresses stood under older videos.
A channel is marked here once its email button, its links, its video descriptions and a web search
gave nothing, so what is left under "yet" is always work that can still be done.

A mark lasts RECHECK_DAYS, because a channel can add an address later; one that asked not to be
emailed (asked = 1) stays. A mark never hides an address: a creator with one is not a dead end.

One with a url has another door than email: their own or their agency's contact form, or the place
they say to message them. The page counts those apart, as "by form or message".

  python -m creators.dead_ends import < list.json   a JSON array of {creator, why, url?, asked?, clear?}
  python -m creators.dead_ends stats
"""

from __future__ import annotations

import json
import sys
import time
from typing import Any

from .db import Store

SCHEMA = """
CREATE TABLE IF NOT EXISTS creator_dead_ends (
    creator_id TEXT PRIMARY KEY,           -- youtube_channels.channel_id, or "tw:<id>" for a streamer
    why        TEXT NOT NULL,              -- what was checked, or what they said
    asked      INTEGER NOT NULL DEFAULT 0, -- 1: they asked not to be emailed
    url        TEXT NOT NULL DEFAULT '',   -- the form or profile to write through instead, if any
    at         INTEGER NOT NULL
);
"""
WHY_MAX = 300
RECHECK_DAYS = 180


def prepare(store: Store) -> Store:
    store.db.executescript(SCHEMA)
    return store


def state(store: Store, now: float | None = None) -> dict[str, Any]:
    """{dead_ends: {creator_id: {why, at, asked?, url?}}}, as the export and the dashboard carry it."""
    since = (now if now is not None else time.time()) - RECHECK_DAYS * 86400
    return {"dead_ends": {cid: {"why": why, "at": at, **({"asked": 1} if asked else {}), **({"url": url} if url else {})}
                          for cid, why, asked, url, at in store.db.execute(
        "SELECT creator_id, why, asked, url, at FROM creator_dead_ends WHERE asked = 1 OR at > ? ORDER BY at", (since,))}}


def import_list(store: Store, items: Any, now: float | None = None) -> dict[str, int]:
    """[{creator, why, url?, asked?, clear?}] -> counts. A bad row is skipped, not an error."""
    now = int(now if now is not None else time.time())
    counts = {"set": 0, "cleared": 0, "skipped": 0}
    with store.db:
        for item in items if isinstance(items, list) else []:
            cid = item.get("creator") if isinstance(item, dict) else None
            if not isinstance(cid, str) or not 1 <= len(cid) <= 64:
                counts["skipped"] += 1
                continue
            if item.get("clear"):
                store.db.execute("DELETE FROM creator_dead_ends WHERE creator_id = ?", (cid,))
                counts["cleared"] += 1
                continue
            why = str(item.get("why") or "").strip()
            url = str(item.get("url") or "").strip()
            if not why or len(why) > WHY_MAX or (url and not url.startswith("https://")):
                counts["skipped"] += 1
                continue
            store.db.execute(
                """INSERT INTO creator_dead_ends (creator_id, why, asked, url, at) VALUES (?, ?, ?, ?, ?)
                   ON CONFLICT (creator_id) DO UPDATE SET why = excluded.why, asked = excluded.asked,
                       url = excluded.url, at = excluded.at""",
                (cid, why, int(bool(item.get("asked"))), url, now))
            counts["set"] += 1
    return counts


def main(argv: list[str]) -> int:
    from .config import Config, ConfigError
    if not argv or argv[0] not in ("import", "stats"):
        print(__doc__, file=sys.stderr)
        return 2
    try:
        config = Config.from_env()
    except ConfigError as error:
        print(f"creators: {error}", file=sys.stderr)
        return 2
    store = prepare(Store(config.db_path))
    try:
        if argv[0] == "import":
            try:
                items = json.load(sys.stdin)
            except ValueError as error:
                print(f"creators: not a JSON array: {error}", file=sys.stderr)
                return 2
            print(", ".join(f"{k}: {v}" for k, v in import_list(store, items).items()))
        else:
            total, asked = store.db.execute(
                "SELECT COUNT(*), COALESCE(SUM(asked), 0) FROM creator_dead_ends").fetchone()
            print(f"no way in: {total} ({asked} asked not to be emailed)")
    finally:
        store.close()
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
