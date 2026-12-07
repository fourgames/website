"""Throws the channels that aren't creators off the list: python -m creators.prune [--apply]

A Steam game called "RAGE", "EMERGENCY", "Front Line" or "Cucumber" matches any video whose title
says that word, so the list grew news desks, music labels, a dance studio and gyms: Fox News came
third in the dashboard's best creators for Deadstop, on a video about the front line in Ukraine.
Dropping every video YouTube doesn't file under Gaming is no answer either: a fifth of the real
coverage of games on our list sits under People & Blogs or Entertainment.

What tells them apart is the channel, not the video: a creator has Gaming videos, Fox News has none.
So this reads the category of every saved video that hasn't got one yet (1 unit per 50, no searches)
and then drops the channels with no Gaming video at all, and their videos. A video YouTube no longer
knows was deleted or made private; it counts as not Gaming.

Without --apply it only says what it would do. The quota is shared with the collector, so it stops
when today's units run out and carries on the next time it's run: the categories read so far are
saved, and a channel is only judged once every one of its videos has been read.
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
from .youtube import GAMING, LIST_COST, QuotaExceeded, YouTube

log = logging.getLogger("creators.prune")
BATCH = 50
# YouTube no longer knows the video (deleted or private): not Gaming, and never will be.
GONE = "-"


def read_categories(store: Store, youtube: YouTube, daily_units: int, now: float) -> dict:
    """Fills in the category of the videos that haven't got one yet. Returns what it did."""
    day, _ = quota_day(now)
    spent, exhausted = store.units_spent(day)
    ids = [r[0] for r in store.db.execute(
        "SELECT DISTINCT video_id FROM youtube_videos WHERE category IS NULL ORDER BY found_at")]
    out = {"to_read": len(ids), "read": 0, "gone": 0, "units": 0}
    for start in range(0, len(ids), BATCH):
        if exhausted or spent + LIST_COST > daily_units:
            log.warning("today's units are gone: %d of %d videos read, run it again tomorrow", out["read"], len(ids))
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
        out["units"] += LIST_COST
        store.spend(day, LIST_COST)
        found = {v["id"]: ((v.get("snippet") or {}).get("categoryId") or GONE) for v in videos}
        with store.db:
            for vid in chunk:
                store.db.execute("UPDATE youtube_videos SET category = ? WHERE video_id = ?",
                                 (found.get(vid, GONE), vid))
        out["read"] += len(chunk)
        out["gone"] += sum(1 for vid in chunk if vid not in found)
        if out["read"] % 5000 < BATCH:
            log.info("%d of %d videos read", out["read"], len(ids))
    return out


def not_creators(store: Store) -> list[str]:
    """Channels with no Gaming video, once every video of theirs has been read: not creators at all."""
    return [r[0] for r in store.db.execute(
        """SELECT channel_id FROM youtube_videos GROUP BY channel_id
           HAVING SUM(category IS NULL) = 0 AND SUM(category = ?) = 0""", (GAMING,))]


def run(store: Store, youtube: YouTube, daily_units: int, apply: bool = False,
        now: float | None = None) -> dict:
    summary = dict(read_categories(store, youtube, daily_units, now or time.time()))
    channels = not_creators(store)
    marks = ",".join("?" * len(channels))
    summary["channels"] = len(channels)
    summary["videos"] = store.db.execute(
        f"SELECT COUNT(*) FROM youtube_videos WHERE channel_id IN ({marks})", channels).fetchone()[0] if channels else 0
    summary["left"] = store.db.execute("SELECT COUNT(*) FROM youtube_channels").fetchone()[0] - len(channels)
    if apply and channels:
        with store.db:
            store.db.execute(f"DELETE FROM youtube_videos WHERE channel_id IN ({marks})", channels)
            store.db.execute(f"DELETE FROM youtube_channels WHERE channel_id IN ({marks})", channels)
            store.db.execute(f"DELETE FROM channel_links WHERE channel_id IN ({marks})", channels)
    return summary


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="python -m creators.prune", description=__doc__.splitlines()[0])
    parser.add_argument("--apply", action="store_true", help="really drop them (without it, only says what it would)")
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
    more = "" if s["read"] >= s["to_read"] else f" {s['to_read'] - s['read']} videos still to read, so run it again."
    print(f"Read the category of {s['read']} of {s['to_read']} videos ({s['gone']} that YouTube no longer knows), "
          f"{s['units']} units. {'Dropped' if args.apply else 'Would drop'} {s['channels']} channels with no Gaming "
          f"video and their {s['videos']} videos, leaving {s['left']} channels.{more}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
