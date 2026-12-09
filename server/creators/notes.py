"""What a creator says about being pitched, kept against their channel.

Half of a vetted list says something about how it wants to be approached, and none of it is in the
numbers: channels that only take paid promotion, that want a key at a different address than the one
in their About panel, that route everything through an agency, that are a VOD side channel while the
main one is elsewhere, or that will not cover a game made with generative AI. One of them blacklists
developers who hide that. Reading it after the email has gone is too late, so it belongs on the row
and in the email preview, next to the address it changes.

Not creator_skips: that answers "pitch them at all, for this game", per game, and these notes are
about the channel and hold for every game. Not quality.py either, which grades whether an address is
really theirs. This is the sentence a person would want to read before writing, kept verbatim where
it can be, so there is nothing to re-derive and no scoring rule to argue with.

Global, one per channel, and overwritten on import: the newest read of a description wins, because a
channel can change its mind and the description is the source.
"""

from __future__ import annotations

import json
import sys
import time
from typing import Any

from .db import Store

SCHEMA = """
CREATE TABLE IF NOT EXISTS creator_notes (
    creator_id TEXT PRIMARY KEY,        -- youtube_channels.channel_id, or "tw:<id>" for a streamer
    note       TEXT NOT NULL,           -- what they say about being pitched, in their terms
    at         INTEGER NOT NULL
);
"""
NOTE_MAX = 400


class NotesError(ValueError):
    """A request the list can't take; the message says why."""


def prepare(store: Store) -> Store:
    store.db.executescript(SCHEMA)
    return store


def state(store: Store) -> dict[str, Any]:
    """{notes: {creator_id: {note, at}}}, as the export and the dashboard carry it."""
    return {"notes": {cid: {"note": note, "at": at} for cid, note, at
                      in store.db.execute("SELECT creator_id, note, at FROM creator_notes ORDER BY at")}}


def put(store: Store, creator: str, note: str, now: float | None = None) -> None:
    """Set or clear one channel's note. An empty note deletes the row."""
    now = int(now if now is not None else time.time())
    if not isinstance(creator, str) or not 1 <= len(creator) <= 64:
        raise NotesError("creator must be a channel id")
    if not isinstance(note, str) or len(note) > NOTE_MAX:
        raise NotesError(f"note must be text, at most {NOTE_MAX} characters")
    text = note.strip()
    with store.db:
        if text:
            store.db.execute(
                """INSERT INTO creator_notes (creator_id, note, at) VALUES (?, ?, ?)
                   ON CONFLICT (creator_id) DO UPDATE SET note = excluded.note, at = excluded.at""",
                (creator, text, now))
        else:
            store.db.execute("DELETE FROM creator_notes WHERE creator_id = ?", (creator,))


def import_list(store: Store, items: list, now: float | None = None) -> dict[str, int]:
    """[{creator, note}] -> counts. A missing or over-long note is skipped, not an error: an import
    of a few hundred should not fail on one bad row."""
    counts = {"set": 0, "cleared": 0, "skipped": 0}
    for item in items if isinstance(items, list) else []:
        if not isinstance(item, dict):
            counts["skipped"] += 1
            continue
        try:
            note = str(item.get("note") or "")
            put(store, str(item.get("creator") or ""), note, now)
        except NotesError:
            counts["skipped"] += 1
            continue
        counts["set" if note.strip() else "cleared"] += 1
    return counts


def main(argv: list[str]) -> int:
    """creators.notes import < notes.json   (a JSON array of {creator, note})
    creators.notes stats"""
    from .config import Config, ConfigError
    if not argv or argv[0] not in ("import", "stats"):
        print(main.__doc__, file=sys.stderr)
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
            print(", ".join(f"{k}: {v}" for k, v in import_list(store, items, time.time()).items()))
        else:
            n = store.db.execute("SELECT COUNT(*) FROM creator_notes").fetchone()[0]
            print(f"channels with a note: {n}")
    finally:
        store.close()
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
