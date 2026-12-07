"""Throws out the videos an everyday game name picked up: python -m creators.prune [--apply]

A game called "RAGE", "EMERGENCY", "DEPLOYMENT" or "Front Line" used to match any video whose title
said those words, in any category, so a quarter of the channels on the list were news desks, music
labels and dance studios. Fox News came third in the dashboard's best creators for Deadstop. The
collector now searches YouTube's Gaming category only for such a name (games.weak_name,
youtube.mentions), but the videos already saved were kept under the old rule.

This reads the saved videos of every weak-named game again (1 unit per 50, no searches) and drops the
ones YouTube doesn't file under Gaming, then the channels left with no video at all. A video YouTube
no longer knows is dropped too: it was deleted or made private, and nothing else tells us.

Without --apply it only says what it would do. The quota is shared with the collector, so it stops
when today's units run out and carries on the next time it's run.
"""

from __future__ import annotations

import argparse
import logging
import sys
import time

from steamdata.net import Http, HttpError

from .collector import quota_day
from .config import Config, ConfigError, USER_AGENT
from .db import Store
from .games import search_name, weak_name
from .youtube import GAMING, LIST_COST, QuotaExceeded, YouTube

log = logging.getLogger("creators.prune")
BATCH = 50


def weak_appids(store: Store) -> list[int]:
    """The games the collector would now search in the Gaming category only: the same two steps it
    takes, so a long name is cut to what was actually searched first (Deadstop)."""
    return sorted(appid for appid, r in store.searches().items() if weak_name(search_name(r["name"])))


def run(store: Store, youtube: YouTube, daily_units: int, apply: bool = False,
        now: float | None = None) -> dict:
    now = now or time.time()
    day, _ = quota_day(now)
    spent, exhausted = store.units_spent(day)
    appids = weak_appids(store)
    marks = ",".join("?" * len(appids))
    ids = [r[0] for r in store.db.execute(
        f"SELECT DISTINCT video_id FROM youtube_videos WHERE appid IN ({marks})", appids)] if appids else []
    summary = {"games": len(appids), "videos": len(ids), "checked": 0, "dropped": 0, "channels": 0, "units": 0}
    log.info("%d games with an everyday name, %d of their videos to look at", len(appids), len(ids))
    for start in range(0, len(ids), BATCH):
        if exhausted or spent + LIST_COST > daily_units:
            log.warning("today's units are gone: %d of %d videos looked at, run it again tomorrow",
                        summary["checked"], len(ids))
            break
        chunk = ids[start:start + BATCH]
        try:
            videos = youtube.videos(chunk)
        except QuotaExceeded as error:
            log.warning("YouTube refused (%s): stopping", error)
            store.spend(day, 0, exhausted=True)
            break
        except HttpError as error:
            log.warning("YouTube error, stopping: %s", error)
            break
        spent += LIST_COST
        summary["units"] += LIST_COST
        summary["checked"] += len(chunk)
        store.spend(day, LIST_COST)  # a dry run costs the same units, so the collector knows about them
        gaming = {v["id"] for v in videos if ((v.get("snippet") or {}).get("categoryId")) == GAMING}
        drop = [v for v in chunk if v not in gaming]
        summary["dropped"] += len(drop)
        if drop and apply:
            store.db.execute(f"DELETE FROM youtube_videos WHERE video_id IN ({','.join('?' * len(drop))}) "
                             f"AND appid IN ({marks})", (*drop, *appids))
            store.db.commit()
    if apply:
        gone = store.db.execute("""DELETE FROM youtube_channels WHERE channel_id NOT IN
                                   (SELECT DISTINCT channel_id FROM youtube_videos)""").rowcount
        store.db.execute("""DELETE FROM channel_links WHERE channel_id NOT IN
                            (SELECT channel_id FROM youtube_channels)""")
        store.db.commit()
        summary["channels"] = gone
    else:
        summary["channels"] = store.db.execute(
            """SELECT COUNT(*) FROM youtube_channels WHERE channel_id NOT IN
               (SELECT DISTINCT channel_id FROM youtube_videos)""").fetchone()[0]
    return summary


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="python -m creators.prune", description=__doc__.splitlines()[0])
    parser.add_argument("--apply", action="store_true", help="really delete (without it, only says what it would)")
    args = parser.parse_args(argv)
    try:
        config = Config.from_env()
    except ConfigError as error:
        print(f"creators.prune: {error}", file=sys.stderr)
        return 2
    if not config.youtube_api_key:
        print("creators.prune: set YOUTUBE_API_KEY in /etc/fourgames/creators.env", file=sys.stderr)
        return 2
    logging.basicConfig(level=config.log_level, format="%(levelname)s %(name)s: %(message)s")
    store = Store(config.db_path)
    try:
        s = run(store, YouTube(Http(USER_AGENT), config.youtube_api_key), config.daily_units, args.apply)
    finally:
        store.close()
    print(f"{'Dropped' if args.apply else 'Would drop'} {s['dropped']} of {s['checked']} videos looked at "
          f"({s['videos']} saved for {s['games']} everyday-named games) and {s['channels']} channels "
          f"left with nothing; {s['units']} units.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
