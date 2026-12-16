"""Steam keys in outreach emails: the {key} placeholder, filled from the key bot's pool (server/keybot).

The key is taken when the email is actually sent (send.py), not when the draft is made, so skipped,
opted-out or never-sent messages use none. It is recorded in the key bot's database as given to the
channel or outlet ("yt:<channel id>", "tw:<Twitch user id>", "press:<key>"), reason 'creator' or
'press'. When that creator later uses /request on Discord for the same game and verifies the same
channel, the bot hands them that key again instead of a new one (keybot/bot.py creator_verified).
A channel that already got a key for the game by email gets the same key in a later email.

Which keys an email may carry follows the key bot's own rules for its reason (keybot/db.py
KIND_ORDER): a release state override key first, because a creator or outlet needs to play the game
to cover it, then an ordinary release key. Never a dev (Developer Autogrant) key.

If the email can't be sent (refused, or it bounces), the key goes back to the pool, unless someone
has claimed it on Discord since.

The key bot's database is a separate SQLite file (KEYBOT_DB, default /srv/fourgames/keybot/keys.db);
both services run as the same user. Key values are never logged.
"""

from __future__ import annotations

import os

DEFAULT_KEYBOT_DB = "/srv/fourgames/keybot/keys.db"
PLACEHOLDER = "{key}"


class NoKeys(Exception):
    """No key bot game for this Steam app, or it has no keys left."""


def keybot_path() -> str:
    return os.environ.get("KEYBOT_DB", "").strip() or DEFAULT_KEYBOT_DB


def open_keys(path: str | None = None):
    from keybot.db import Store
    return Store(path or keybot_path())


def holder(target_kind: str, target_id: str) -> str:
    """Who an emailed key is recorded as given to in the key bot."""
    if target_kind == "press":
        return f"press:{target_id}"
    if target_kind == "twitch" or target_id.startswith("tw:"):
        return target_id if target_id.startswith("tw:") else f"tw:{target_id}"
    return f"yt:{target_id}"


def uses_key(text: str) -> bool:
    return PLACEHOLDER in (text or "")


def game_for(keys, appid: int | None):
    """The key bot's game with this Steam app id, or None."""
    if not appid:
        return None
    return keys.db.execute("SELECT * FROM games WHERE steam_app_id = ? ORDER BY id LIMIT 1", (appid,)).fetchone()


# The key bot's reasons an emailed key is given for; send.py picks press for an outlet.
REASONS = ("creator", "press")


def reason_for(target_kind: str) -> str:
    """The key bot reason an email to this kind of target is recorded under."""
    return "press" if target_kind == "press" else "creator"


def _check(reason: str) -> None:
    if reason not in REASONS:
        raise ValueError(f"emailed keys are for creators or press, not {reason!r}")


def available(keys, appid: int | None, reason: str = "creator") -> int | None:
    """Keys an email for this reason may carry (no dev keys), or None when the key bot has no game
    with this app id."""
    _check(reason)
    game = game_for(keys, appid)
    return None if game is None else keys.available_count(game["id"], reason)


def already_has(keys, appid: int | None, who: str) -> bool:
    game = game_for(keys, appid)
    return bool(game) and keys.db.execute(
        "SELECT 1 FROM keys WHERE game_id = ? AND given_to = ? LIMIT 1", (game["id"], who)).fetchone() is not None


def take(keys, appid: int | None, who: str, reason: str) -> tuple[int, str, bool]:
    """(key id, value, new) for this channel or outlet: the key it already got for the game by email,
    else a new one marked as given to it: of the kinds the key bot gives this reason, best first
    (KIND_ORDER: an override key before a release key, never a dev key). Raises NoKeys."""
    from keybot.db import KIND_ORDER, now_iso
    _check(reason)
    kinds = KIND_ORDER[reason]
    marks = ",".join("?" * len(kinds))
    rank = " ".join(f"WHEN ? THEN {i}" for i, _ in enumerate(kinds))
    game = game_for(keys, appid)
    if game is None:
        raise NoKeys("the key bot has no game with this Steam app id")
    with keys.transaction() as db:
        row = db.execute("SELECT id, value FROM keys WHERE game_id = ? AND given_to = ? ORDER BY id LIMIT 1",
                         (game["id"], who)).fetchone()
        if row:
            return row["id"], row["value"], False
        row = db.execute(f"""SELECT id, value FROM keys WHERE game_id = ? AND status = 'available'
                               AND kind IN ({marks}) ORDER BY CASE kind {rank} END, id LIMIT 1""",
                         (game["id"], *kinds, *kinds)).fetchone()
        if row is None:
            raise NoKeys(f"no keys left for {game['name']} in the key bot that an email may carry "
                         "(override or release; dev keys never go out)")
        db.execute("""UPDATE keys SET status = 'given', given_to = ?, given_at = ?, reason = ?, request_id = NULL
                      WHERE id = ? AND status = 'available'""", (who, now_iso(), reason, row["id"]))
    return row["id"], row["value"], True


def give_back(keys, key_id: int, who: str) -> bool:
    """Puts an emailed key back in the pool, if it's still the channel's (not claimed on Discord since)."""
    with keys.transaction() as db:
        n = db.execute("""UPDATE keys SET status = 'available', given_to = NULL, given_at = NULL, reason = NULL,
                                          request_id = NULL WHERE id = ? AND given_to = ?""", (key_id, who)).rowcount
    return bool(n)
