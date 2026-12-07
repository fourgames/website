"""One run of the collector: spends the YouTube units due by now on game searches and channel details.

Started every hour by creators.timer. The day's units are spread evenly over YouTube's quota day
(midnight to midnight Pacific), so each run spends about 1/24th, and a run missed is made up later.
"""

from __future__ import annotations

import logging
import math
import statistics
import time
from datetime import datetime
from typing import Callable
from zoneinfo import ZoneInfo

from steamdata.net import Http, HttpError

from . import coverage
from . import games as games_mod
from .config import USER_AGENT, Config
from .db import Store
from .youtube import GAMING, LIST_COST, SEARCH_COST, QuotaExceeded, YouTube, channel_row, mentions, video_row

log = logging.getLogger("creators")
PACIFIC = ZoneInfo("America/Los_Angeles")
DAY = 86400


def quota_day(now: float) -> tuple[str, float]:
    """YouTube's quota day (its Pacific date) and how far into it we are, 0 to 1."""
    local = datetime.fromtimestamp(now, PACIFIC)
    midnight = local.replace(hour=0, minute=0, second=0, microsecond=0)
    return local.strftime("%Y-%m-%d"), min(1.0, (local - midnight).total_seconds() / DAY)


# How often each channel's newest uploads are read again.
UPLOAD_CHECK_DAYS = 14
# A video's views are read once more when it's this old (most are found in their first days).
VIEWS_AFTER_DAYS = 7
# Trailer channels on the press list: their typical views read again this often (about 3 units each).
TRAILER_DAYS = 30
LONG_VIDEO = 180


class Collector:
    def __init__(self, config: Config, store: Store, youtube: YouTube | None = None,
                 clock: Callable[[], float] = time.time):
        self.config = config
        self.store = store
        self.youtube = youtube or YouTube(Http(USER_AGENT), config.youtube_api_key)
        self.clock = clock
        self.summary = {"searches": 0, "videos": 0, "new_videos": 0, "channels": 0, "uploads": 0, "reread": 0, "trailers": 0, "emailed": 0,
                        "made_video": 0, "units": 0}

    def allowed(self, spend_all: bool) -> tuple[str, int]:
        day, part = quota_day(self.clock())
        if spend_all:
            return day, self.config.daily_units
        # Up to the end of the coming hour, so hourly runs spend it all by midnight.
        return day, min(self.config.daily_units, math.ceil(self.config.daily_units * (part + 1 / 24)))

    def run(self, spend_all: bool = False, max_searches: int | None = None,
            only: set[int] | None = None) -> dict:
        """only: search just these games now (due or not), e.g. the look-alikes of a game to promote."""
        self.only = only
        day, allowed = self.allowed(spend_all)
        spent, exhausted = self.store.units_spent(day)
        if exhausted or spent >= allowed:
            log.info("nothing to spend now (%d of %d units used today)", spent, allowed)
            return self.summary
        self.day, self.spent, self.limit = day, spent, allowed
        try:
            self._check_emailed()
            self._searches(max_searches)
            self._refresh_channels(stale=True)
            self._reread_views()
            self._trailer_channels()
            self._check_uploads()
        except QuotaExceeded as error:
            log.warning("YouTube refused (%s): stopping until the quota day ends", error)
            self.store.spend(self.day, 0, exhausted=True)
        except HttpError as error:
            # Network trouble or a 5xx: the next hourly run carries on.
            log.warning("YouTube error, stopping this run: %s", error)
        log.info("ran: %(searches)d searches, %(videos)d videos kept (%(new_videos)d new), "
                 "%(channels)d channels read, %(reread)d videos' views read again, %(trailers)d trailer channels read, %(uploads)d newest uploads read, %(emailed)d emailed channels "
                 "looked at (%(made_video)d new videos of the game), %(units)d units", self.summary)
        return self.summary

    def _pay(self, units: int) -> None:
        self.spent += units
        self.summary["units"] += units
        self.store.spend(self.day, units)

    def _can(self, units: int) -> bool:
        return self.spent + units <= self.limit

    def _searches(self, max_searches: int | None) -> None:
        now = int(self.clock())
        done = self.store.searches()
        for game in games_mod.read(self.config.steam_db, self.config.own_appids, self.config.min_reviews,
                                   self.config.max_reviews, self.config.own_studio, self.config.max_price,
                                   self.config.lookalike_max_reviews):
            if max_searches is not None and self.summary["searches"] >= max_searches:
                return
            prior = done.get(game.appid)
            if getattr(self, "only", None) is not None:
                if game.appid not in self.only:
                    continue
            elif prior and prior["due_at"] > now or not games_mod.searchable(games_mod.search_name(game.name)):
                continue
            # A search, up to one videos call, and the new channels' details.
            if not self._can(SEARCH_COST + 2 * LIST_COST):
                return
            self._search(game, prior, now)
            self._refresh_channels(stale=False)

    def _search(self, game: games_mod.Game, prior, now: int) -> None:
        # A day of overlap: YouTube's search lists some videos hours after they're published.
        since = prior["searched_at"] - DAY if prior and prior["searched_at"] else now - self.config.lookback_days * DAY
        # A long Steam name with a subtitle is in no video title (games_mod.search_name). A name that's
        # also a thing people say ("RAGE", "Front Line") counts only in YouTube's Gaming category.
        name = games_mod.search_name(game.name)
        gaming = games_mod.weak_name(name)
        ids = self.youtube.search(name, since, gaming_only=gaming)
        self._pay(SEARCH_COST)
        videos = self.youtube.videos(ids) if ids else []
        self._pay(LIST_COST * math.ceil(len(ids) / 50))
        rows = [video_row(game.appid, v) for v in videos
                if mentions(name, v, gaming_only=gaming) and (v.get("snippet") or {}).get("channelId")]
        # A video outside YouTube's Gaming category counts only from a channel we already know makes
        # Gaming videos: a game called Cucumber or Front Line matches a salad recipe and the news too,
        # while a fifth of the real coverage of our games does sit outside Gaming (creators.prune).
        known = self.store.gaming_channels(r["channel_id"] for r in rows if r["category"] != GAMING)
        rows = [r for r in rows if r["category"] == GAMING or r["channel_id"] in known]
        new = self.store.save_videos(rows, now)
        every = games_mod.OWN_EVERY_DAYS if game.own else self.config.research_days
        self.store.searched(game.appid, game.name, now, now + every * DAY, len(ids), len(rows))
        self.summary["searches"] += 1
        self.summary["videos"] += len(rows)
        self.summary["new_videos"] += new
        log.debug("%s (%d): %d results, %d kept, %d new", game.name, game.appid, len(ids), len(rows), new)

    def _check_emailed(self) -> None:
        """Channels we emailed lately: any new upload about the game? (coverage.py). First in a run, since
        this is how outreach is judged; 1 unit a channel, 2 when it uploaded since the email."""
        now = int(self.clock())
        refused = 0
        for watch in coverage.due(self.store, now):
            if not self._can(2 * LIST_COST):
                return
            try:
                ids = self.youtube.uploads_since(watch["channel_id"], watch["since"])
                refused = 0
            except HttpError as error:
                if error.status != 403:
                    raise
                refused += 1
                if refused >= 3:
                    raise QuotaExceeded(str(error)) from None
                ids = []
            self._pay(LIST_COST)
            if ids:
                videos = self.youtube.videos(ids)
                self._pay(LIST_COST * math.ceil(len(ids) / 50))
                rows = [video_row(watch["appid"], v) for v in videos
                        if coverage.is_about(v, watch["appid"], watch["names"])]
                self.summary["made_video"] += self.store.save_videos(rows, now)
            coverage.checked(self.store, watch["channel_id"], watch["appid"], now)
            self.summary["emailed"] += 1

    def _reread_views(self) -> None:
        """Views of videos that are a week old now but were read younger, 50 per unit. The Creators page
        ranks channels by their typical views, which a video's first hours would understate."""
        now = int(self.clock())
        while self._can(LIST_COST):
            ids = self.store.videos_to_reread(now, VIEWS_AFTER_DAYS, 50)
            if not ids:
                return
            rows = [video_row(0, v) for v in self.youtube.videos(ids)]
            self._pay(LIST_COST)
            self.store.save_views(rows, ids, now)
            self.summary["reread"] += len(ids)

    def _trailer_channels(self) -> None:
        """The press list's YouTube trailer channels: subscribers and typical views (the median views of
        their newest 50 uploads that are 3+ minutes and a week old), every TRAILER_DAYS, about 3 units each."""
        now = int(self.clock())
        due = self.store.db.execute(
            """SELECT p.key, p.url FROM press p LEFT JOIN press_youtube y ON y.key = p.key
               WHERE p.kind = 'trailer-channel' AND (y.checked_at IS NULL OR y.checked_at < ?)
               ORDER BY y.checked_at IS NOT NULL, y.checked_at""", (now - TRAILER_DAYS * DAY,)).fetchall()
        for key, url in due:
            if not self._can(3 * LIST_COST):
                return
            channel = self.youtube.channel_by_url(url)
            self._pay(LIST_COST)
            subs = mv = mvn = None
            if channel:
                subs = channel_row(channel)["subscribers"]
                try:
                    ids = self.youtube.uploads_since(channel["id"], 0)
                except HttpError as error:
                    if error.status != 403:
                        raise
                    ids = []
                self._pay(LIST_COST)
                if ids:
                    videos = [video_row(0, v) for v in self.youtube.videos(ids)]
                    self._pay(LIST_COST)
                    views = [v["views"] for v in videos if v["views"] is not None and (v["duration"] or 0) >= LONG_VIDEO
                             and (v["published"] or now) <= now - VIEWS_AFTER_DAYS * DAY]
                    if views:
                        mv, mvn = int(statistics.median(views)), len(views)
            with self.store.db:
                self.store.db.execute(
                    """INSERT INTO press_youtube (key, channel_id, subscribers, mv, mvn, checked_at) VALUES (?, ?, ?, ?, ?, ?)
                       ON CONFLICT(key) DO UPDATE SET channel_id = excluded.channel_id, subscribers = excluded.subscribers,
                           mv = excluded.mv, mvn = excluded.mvn, checked_at = excluded.checked_at""",
                    (key, channel["id"] if channel else None, subs, mv, mvn, now))
            self.summary["trailers"] += 1

    def _check_uploads(self) -> None:
        """Each channel's newest 50 uploads of any kind (is it still active, and how often does it upload?),
        every UPLOAD_CHECK_DAYS, 1 unit each: the newest upload and how many in 90 days. A 403 can be a
        private uploads playlist or the quota: three in a row count as the quota."""
        now = int(self.clock())
        refused = 0
        while self._can(LIST_COST):
            ids = self.store.channels_to_check_uploads(now, UPLOAD_CHECK_DAYS, 50)
            if not ids:
                return
            for channel_id in ids:
                if not self._can(LIST_COST):
                    return
                try:
                    last, recent = self.youtube.recent_uploads(channel_id, now)
                    refused = 0
                except HttpError as error:
                    if error.status != 403:
                        raise
                    refused += 1
                    if refused >= 3:
                        raise QuotaExceeded(str(error)) from None
                    last = recent = None
                self._pay(LIST_COST)
                self.store.save_upload(channel_id, last, now, recent)
                self.summary["uploads"] += 1

    def _refresh_channels(self, stale: bool) -> None:
        """New channels (stale=False), or also those not read for CHANNEL_REFRESH_DAYS, 50 per unit."""
        now = int(self.clock())
        # Without stale, a refresh age no channel has: only those never read.
        days = self.config.channel_refresh_days if stale else 100_000
        while self._can(LIST_COST):
            ids = self.store.channels_to_refresh(now, days, 50)
            if not ids:
                return
            rows = [channel_row(c) for c in self.youtube.channels(ids)]
            self._pay(LIST_COST)
            self.store.save_channels(rows, ids, now)
            self.summary["channels"] += len(rows)
