"""The hidden emails behind YouTube's "View email address" button, for the Chrome skill (yt-email-unlock).

Many channels keep their business email behind a button on the About panel that needs a signed-in
viewer and a captcha. The skill runs in the user's own Chrome: it checks which channels have the
button (a plain page fetch, no captcha), then opens the best ones for the user to tick the captcha
and saves what's revealed. This module is its side on the server (from the server/ folder):

  python -m creators.reveal check [N] [--game APPID]
                                           channel ids to check for the button, best first (one per line)
  python -m creators.reveal reveal [N] [--game APPID]
                                           channels with the button and no email yet, best first (JSON lines)
        --game aims the order at one of our games; without it, TARGET_APPID, or our newest (the
        highest app id) when that is unset. --game 0 turns the aiming off for one run.
  python -m creators.reveal games          our games, newest first: how many channels are waiting with
                                           a hidden email for each and the first few that game's queue
                                           would open (JSON lines); the skill asks which one before
                                           spending a captcha
  python -m creators.reveal limit [TIME]   YouTube showed "today's access limit" (now, or at unix TIME);
                                           the dashboard counts down LIMIT_HOURS from the latest one
  python -m creators.reveal save           reads JSON lines on stdin and saves them:
        {"channel_id": "UC...", "button": true|false}       the button is there or not
        {"channel_id": "UC...", "email": "a@b.com"}          revealed
        {"channel_id": "UC...", "email": null}               the button was there but showed nothing
        {"channel_id": "UC...", "links": ["throne.com/x"]}   the About panel's links (with or without the above)

Best first, for the game aimed at: the dashboard's preset chips in their order (Tight, Recommended,
Generous, Wide, then the rest; worked out by the dashboard's own code in recommended.mjs, see
rank()), and inside each, channels with a video of one of our games first, then the dashboard's Fit
or, outside the presets, priority() (see priority()): size (subscribers and typical views, the
bigger the better) x proof it's a gaming channel (how many different games we've seen them cover;
one video is weak proof) x how indie those games are x how active they are x how well they fit the
game we are aiming at. Only channels without an email in their description.

The aiming matters more than anything else here, because a reveal costs one of about five captchas
a day. Unaimed, fit was only a small lift and size decided the order, so the queue led with the
biggest gaming channels whatever they cover. Aimed, fit can sink a channel, and the look of the
games they pick up (2D or 3D, read from that game's own tags) comes with it.
The dashboard's Email hunt keeps its own expected-value order (score.channel_values).
"""

from __future__ import annotations

import json
import math
import os
import re
import sqlite3
import subprocess
import sys
import time
from functools import lru_cache

from .config import Config, ConfigError
from .db import Store
from .games import own_appids
from .score import ACTIVE_FACTOR, channel_details

# The button is checked again after this long (creators add and remove it).
RECHECK_DAYS = 180
# How long YouTube's reveal limit seems to last: on 2026-11-08 it still held 23 hours after it hit
# (past midnight Pacific), so it looks like a rolling day, not a calendar one.
LIMIT_HOURS = 24
# The dashboard's preset chips, tightest first (PRESET_LINES in src/lib/feedback/creators.js).
PRESETS = ("tight", "recommended", "generous", "wide")
TIERS_SCRIPT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "recommended.mjs")
EMAIL = re.compile(r"^[a-z0-9._%+'-]+@[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,}$")


# The channels both queues pick from: no email in their description and none revealed yet.
CANDIDATES = """
        FROM youtube_channels c
        WHERE c.gone = 0 AND (c.emails IS NULL OR c.emails = '[]') AND c.revealed_email IS NULL"""


def ruled_out(store: Store, appid: int) -> set[str]:
    """The creators ruled out for this game (creator_skips). A missing table is simply none."""
    try:
        return {r[0] for r in store.db.execute("SELECT creator_id FROM creator_skips WHERE appid = ?", (appid,))}
    except sqlite3.Error:
        return set()


@lru_cache(maxsize=4)
def dashboard(appids: tuple[int, ...]) -> dict:
    """recommended.mjs on the latest export, once per run: {"<appid>": {channel_id: [tier, score]},
    "doubtful": [channel_id]}. No export or no node: {} and a warning."""
    if not appids:
        return {}
    from .export import DEFAULT_DIR  # export imports this module
    path = os.path.join(os.environ.get("EXPORT_DIR", "").strip() or DEFAULT_DIR, "creators.json.gz")
    if not os.path.exists(path):
        print(f"creators: no export at {path}, so the queue ignores the dashboard's presets", file=sys.stderr)
        return {}
    try:
        return json.loads(subprocess.run(["node", TIERS_SCRIPT, path, *map(str, appids)], capture_output=True,
                                         text=True, timeout=300, check=True).stdout)
    except (OSError, subprocess.SubprocessError, ValueError) as error:
        print(f"creators: the dashboard's presets couldn't be read ({error}), so the queue ignores them",
              file=sys.stderr)
        return {}


def waiting(store: Store, appids) -> dict[str, dict]:
    """The channels with a hidden email still worth a reveal: {channel_id: row}. One whose links gave
    an address needs none, unless the dashboard holds that address back as probably not theirs: ten
    of the 11 "held back" for Deadstop on 2026-12-24 had an unspent button and never came up."""
    rows = {r["channel_id"]: r for r in store.db.execute(
        f"""SELECT c.channel_id, c.handle, c.title, c.subscribers {CANDIDATES}
                AND c.email_button = 1 AND c.revealed_at IS NULL""")}
    linked = {r[0] for r in store.db.execute("SELECT channel_id FROM site_emails")}
    linked -= set(dashboard(tuple(a for a in appids if a)).get("doubtful", []))
    return {c: r for c, r in rows.items() if c not in linked}


def preset_tiers(appids) -> dict[int, dict[str, tuple[int, float]]]:
    """Per game, the dashboard preset each creator first makes: {appid: {channel_id: (tier, score)}},
    tier 0 Tight, 1 Recommended, 2 Generous, 3 Wide, score the dashboard's Fit. Worked out by the
    dashboard's own code (recommended.mjs on the latest export), so the queue and the list the owner
    looks at can never disagree about who is in Recommended. No export or no node: {} and a warning,
    and the queue falls back to priority() alone."""
    return {int(a): {c: (int(t), float(sc)) for c, (t, sc) in v.items()}
            for a, v in dashboard(tuple(a for a in appids if a)).items() if a != "doubtful"}


def rank(store: Store, ids: list[str], own: set[int], now: float, steam_db: str | None = None,
         target: int | None = None, tiers: dict[str, tuple[int, float]] | None = None) -> list[str]:
    """Best first. With a target game: the dashboard's preset chips in their order (Tight, then
    Recommended, Generous, Wide, then everyone else), and inside each a video of one of our games
    first, then the dashboard's Fit (in a preset) or priority() (size x gaming x indie x fit x
    activity, outside them). Without one: a video of ours, then priority().

    The presets lead because they are the owner's own cut of the list: the dashboard's "to unlock"
    counts the Recommended ones, and on 2026-12-17 a run of 6 reveals moved it by only 3, because
    priority() never sees the look line the presets draw (how much of what a channel covers looks
    like the game), and it put AndyFy (714k subscribers, 44% look) and Pisty (371k, 50%) ahead of
    channels in Tight. tiers: {channel_id: (tier, score)} for the target (preset_tiers() when None).

    target: the game the list is being built for. The few reveals a day are worth spending on the
    creators who would cover THAT game, not on whoever is biggest. Without it the queue offered
    SQUEEZIE GAMING (5.1M subscribers, nothing like Deadstop in what he covers) ahead of the
    creators actually on the Deadstop list, and only 9 of its next 60 were on that list at all.
    Narrowing the fit to one game also narrows the look to that game's (score.py reads the look from
    each of our games' own tags), which is the signal that separated the good fits from the bad.

    With a target, the creators ruled out for that game (skips.py) are dropped: a reveal costs a
    captcha the owner solves by hand, about five a day, and spending one on a channel already judged
    wrong for the game is the most expensive kind of waste on this list. Four of the next thirty were
    exactly that - a horror-only channel with 2.06M subscribers among them - because this queue never
    read the skip list.
    """
    ids = list(dict.fromkeys(ids))
    if target:
        ids = [c for c in ids if c not in ruled_out(store, target)]
    if not ids:
        return []
    if not target:
        tiers = {}
    elif tiers is None:
        tiers = preset_tiers([target]).get(target, {})
    ours: set[str] = set()
    if own:  # a video of any of our games, whichever game this list is for
        ours = {r[0] for r in store.db.execute(
            f"SELECT DISTINCT channel_id FROM youtube_videos WHERE appid IN ({','.join('?' * len(own))})", [*own])}
    details = channel_details(store.db, ids, {target} if target else own, now, steam_db)
    values = {c: priority(d, bool(target)) for c, d in details.items()}

    def key(c):
        tier, score = tiers.get(c, (len(PRESETS), values.get(c, 0.0)))
        return (tier, c not in ours, -score)
    return sorted(ids, key=key)


def _scale(v: float | None, lo: float, hi: float) -> float | None:
    """log10(v) from lo to hi -> 0 to 1 (None when v isn't known)."""
    if not v:
        return None
    return min(1.0, max(0.0, (math.log10(v) - lo) / (hi - lo)))


def priority(d: dict, targeted: bool = False) -> float:
    """How much a channel's hidden email is worth one of the few reveals a day.
      size:   subscribers (1k -> 0, 10M -> 1) and typical views (300 -> 0, 1M -> 1), averaged; never
              capped, so 1M+ channels come before 10k ones.
      gaming: games we've seen them cover: 1 -> 0.3 (one video can be a reaction or a news piece),
              2 -> 0.55, 3 -> 0.8, 4+ -> 1.
      indie:  0.6 + 0.4 x the share of those games that are indie (0.8 when not known).
      fit:    without a target game, 0.7 + genre fit to any of our games, at most 1: a lift, never a
              0, because "fits none of our games" is weak evidence when our games differ. Aimed at
              one game it is 0.15 + 0.85 x the fit to that game, so a channel that would not cover
              it drops behind a smaller one that would - which is the whole point of aiming.
      activity as in score.py.
    An official or trailer channel (score.FEED_LONG_SHARE) scores 0: there is nobody to pitch to, so
    its hidden address is never worth the quota."""
    parts = [x for x in (_scale(d["subscribers"], 3, 7), _scale(d["mv"], math.log10(300), 6)) if x is not None]
    size = 0.05 + 0.95 * (sum(parts) / len(parts) if parts else 0.3)
    n = len(d["games"])
    gaming = min(1.0, 0.3 + 0.25 * (n - 1)) if n else 0.2
    indie = 0.8 if d["indie"] is None else 0.6 + 0.4 * d["indie"]
    fit = (0.15 + 0.85 * min(1.0, d["fit"])) if targeted else min(1.0, 0.7 + d["fit"])
    if d["feed"]:
        return 0.0  # an official or trailer channel: its business address is no use to us
    return size * gaming * indie * fit * ACTIVE_FACTOR[d["activity"]]


def to_check(store: Store, own: set[int], now: float, limit: int, steam_db: str | None = None,
             target: int | None = None) -> list[str]:
    ids = [r[0] for r in store.db.execute(
        f"SELECT c.channel_id {CANDIDATES} AND (c.email_button IS NULL OR c.button_checked_at < ?)",
        (now - RECHECK_DAYS * 86400,))]
    return rank(store, ids, own, now, steam_db, target)[:limit]


def to_reveal(store: Store, own: set[int], now: float, limit: int, steam_db: str | None = None,
              target: int | None = None) -> list[dict]:
    rows = waiting(store, [target])
    order = rank(store, list(rows), own, now, steam_db, target)[:limit]
    ours = set()
    if own and order:
        ours = {r[0] for r in store.db.execute(
            f"SELECT DISTINCT channel_id FROM youtube_videos WHERE appid IN ({','.join('?' * len(own))})", [*own])}
    return [{**dict(rows[c]), "own": c in ours,
             "url": f"https://www.youtube.com/{rows[c]['handle'] or 'channel/' + c}/about"} for c in order]


def game_choices(store: Store, own: set[int], now: float, steam_db: str | None = None) -> list[dict]:
    """Our games, newest first, so the skill can ask which one a run is for before spending a captcha.

    Per game: queue (channels waiting with a hidden email, minus the ones ruled out for it),
    ruled_out, and top (the first few the queue would open, by title). The queue size hardly moves
    between games - almost every channel is a candidate for all of them - so it is the aiming that
    the answer has to show, and that is what top shows: the same pool, ordered for that game. Also
    how many of the queue are in each dashboard preset (tight, recommended, generous, wide: each
    counts the ones it adds to the tighter ones), which the queue opens in that order; tight plus
    recommended is about the dashboard's "to unlock" with Recommended picked.
    """
    rows = waiting(store, sorted(own, reverse=True))
    names = {}
    if steam_db:
        try:
            db = sqlite3.connect(f"file:{steam_db}?mode=ro", uri=True)
            try:
                names = {a: n for a, n in db.execute(
                    f"SELECT appid, name FROM apps WHERE appid IN ({','.join('?' * len(own))})", [*own])}
            finally:
                db.close()
        except sqlite3.Error:
            names = {}
    out = []
    every = preset_tiers(sorted(own, reverse=True))
    for appid in sorted(own, reverse=True):
        tiers = every.get(appid, {})
        order = rank(store, list(rows), own, now, steam_db, appid, tiers)
        counts = [sum(1 for c in order if c in tiers and tiers[c][0] == i) for i in range(len(PRESETS))]
        out.append({"appid": appid, "name": names.get(appid, str(appid)), "queue": len(order),
                    **dict(zip(PRESETS, counts)), "ruled_out": len(ruled_out(store, appid)),
                    "top": [rows[c]["title"] for c in order[:3] if rows[c]["title"]]})
    return out


def limit_hit(store: Store, at: float) -> None:
    with store.db:
        store.db.execute("INSERT OR IGNORE INTO reveal_limits (hit_at) VALUES (?)", (int(at),))


def limit_status(store: Store) -> dict | None:
    """The latest limit hit and when revealing should work again: {hit, ready}."""
    hit = store.db.execute("SELECT MAX(hit_at) FROM reveal_limits").fetchone()[0]
    return {"hit": hit, "ready": hit + LIMIT_HOURS * 3600} if hit else None


def save(store: Store, lines, now: float) -> dict[str, int]:
    counts = {"button": 0, "no button": 0, "revealed": 0, "nothing shown": 0, "links": 0, "skipped": 0}
    with store.db:
        for line in lines:
            line = line.strip()
            if not line:
                continue
            try:
                item = json.loads(line)
                channel = str(item["channel_id"])
            except (ValueError, KeyError, TypeError):
                counts["skipped"] += 1
                continue
            if not store.db.execute("SELECT 1 FROM youtube_channels WHERE channel_id = ?", (channel,)).fetchone():
                counts["skipped"] += 1
                continue
            known = False
            if "email" in item:
                email = (item["email"] or "").strip().lower() or None
                if email and not EMAIL.match(email):
                    counts["skipped"] += 1
                    continue
                store.db.execute(
                    """UPDATE youtube_channels SET revealed_email = ?, revealed_at = ?, email_button = 1,
                           button_checked_at = COALESCE(button_checked_at, ?) WHERE channel_id = ?""",
                    (email, int(now), int(now), channel))
                counts["revealed" if email else "nothing shown"] += 1
                known = True
            elif "button" in item:
                store.db.execute(
                    "UPDATE youtube_channels SET email_button = ?, button_checked_at = ? WHERE channel_id = ?",
                    (int(bool(item["button"])), int(now), channel))
                counts["button" if item["button"] else "no button"] += 1
                known = True
            for url in item.get("links") or []:
                url = str(url).strip()
                if not url:
                    continue
                if not url.lower().startswith(("http://", "https://")):
                    url = "https://" + url
                counts["links"] += store.db.execute(
                    "INSERT OR IGNORE INTO channel_links (channel_id, url, source) VALUES (?, ?, 'about')",
                    (channel, url)).rowcount
                known = True
            if not known:
                counts["skipped"] += 1
    return counts


def main(argv: list[str] | None = None) -> int:
    argv = sys.argv[1:] if argv is None else argv
    if not argv or argv[0] not in ("check", "reveal", "save", "limit", "games"):
        print(__doc__, file=sys.stderr)
        return 2
    try:
        config = Config.from_env()
    except ConfigError as error:
        print(f"creators: {error}", file=sys.stderr)
        return 2
    game: int | None = None
    if "--game" in argv:
        i = argv.index("--game")
        try:
            game = int(argv[i + 1])
        except (IndexError, ValueError):
            print("creators: --game needs an app id (0 to turn the aiming off)", file=sys.stderr)
            return 2
        argv = argv[:i] + argv[i + 2:]
    limit = int(argv[1]) if len(argv) > 1 and argv[0] != "limit" else (200 if argv[0] == "check" else 20)
    store = Store(config.db_path)
    now = time.time()
    try:
        if argv[0] == "limit":
            limit_hit(store, float(argv[1]) if len(argv) > 1 else now)
            from .export import write
            write(config, store, now)  # so the dashboard's countdown shows now, not after the next hourly run
            status = limit_status(store)
            print("limit saved; try again from " + time.strftime("%Y-%m-%d %H:%M", time.localtime(status["ready"])))
            return 0
        if argv[0] == "save":
            counts = save(store, sys.stdin, now)
            print(", ".join(f"{k}: {v}" for k, v in counts.items() if v) or "nothing to save")
            return 0
        own = own_appids(config.steam_db, config.own_appids, config.own_studio)
        # TARGET_APPID says which game the lists are for. Unset, our newest: Steam hands out app ids
        # in order, so the highest of ours is the one being readied, and that is the list anyone is
        # building when they spend a captcha. --game overrides both for one run.
        default = config.target_appid or (max(own) if own else None)
        target = default if game is None else (game or None)
        if argv[0] == "games":
            for row in game_choices(store, own, now, config.steam_db):
                print(json.dumps({**row, "default": row["appid"] == default}, ensure_ascii=False))
        elif argv[0] == "check":
            print("\n".join(to_check(store, own, now, limit, config.steam_db, target)))
        else:
            status = limit_status(store)
            if status and status["ready"] > now:
                print("YouTube's limit is on until " + time.strftime("%Y-%m-%d %H:%M", time.localtime(status["ready"])),
                      file=sys.stderr)
            for row in to_reveal(store, own, now, limit, config.steam_db, target):
                print(json.dumps(row, ensure_ascii=False))
    finally:
        store.close()
    return 0


if __name__ == "__main__":
    sys.exit(main())
