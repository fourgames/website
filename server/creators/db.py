"""The creators database: one SQLite file with the YouTube channels found and the videos that found them."""

from __future__ import annotations

import json
import sqlite3
from typing import Iterable

SCHEMA = """
-- One row per YouTube channel that has made a video of a game on Steam.
CREATE TABLE IF NOT EXISTS youtube_channels (
    channel_id      TEXT PRIMARY KEY,
    title           TEXT,
    handle          TEXT,               -- e.g. @somecreator
    description     TEXT,
    country         TEXT,               -- the channel's own setting, often empty
    language        TEXT,               -- the channel's default language, often empty
    subscribers     INTEGER,            -- NULL when hidden
    videos          INTEGER,
    views           INTEGER,
    created         INTEGER,            -- unix time
    emails          TEXT,               -- JSON list found in the description
    links           TEXT,               -- JSON {"twitch": "...", "x": "...", ...} from the description
    -- The email behind YouTube's "View email address" button, saved by hand (the Chrome skill).
    revealed_email  TEXT,
    revealed_at     INTEGER,            -- when it was looked at (also when nothing was there)
    email_button    INTEGER,            -- the About panel has a "View email address" button: 1 yes, 0 no, NULL not checked
    button_checked_at INTEGER,          -- when that was checked
    last_upload     INTEGER,            -- the channel's newest upload of any kind (unix time); NULL: none or not read
    upload_checked_at INTEGER,          -- when last_upload was read
    uploads_90d     INTEGER,            -- uploads in the 90 days before that read (of the newest 50; 50 = 50+)
    first_seen      INTEGER NOT NULL,
    refreshed_at    INTEGER,            -- when the numbers above were last read; NULL: not yet
    gone            INTEGER NOT NULL DEFAULT 0   -- the API no longer finds it
);

-- Every video that names a game we searched for. One video can name several games.
CREATE TABLE IF NOT EXISTS youtube_videos (
    video_id    TEXT NOT NULL,
    appid       INTEGER NOT NULL,
    channel_id  TEXT NOT NULL,
    title       TEXT,
    published   INTEGER,
    views       INTEGER,
    likes       INTEGER,
    comments    INTEGER,
    duration    INTEGER,                -- seconds
    language    TEXT,                   -- the video's audio or default language, when set
    category    TEXT,                   -- YouTube's category id ("20" is Gaming); NULL: not read yet
    found_at    INTEGER NOT NULL,
    views_read_at INTEGER,              -- when views/likes/comments were last read again (a week after publishing)
    PRIMARY KEY (video_id, appid)
);
CREATE INDEX IF NOT EXISTS youtube_videos_channel ON youtube_videos (channel_id);
CREATE INDEX IF NOT EXISTS youtube_videos_app ON youtube_videos (appid);

-- Which games were searched, and when each is due again.
CREATE TABLE IF NOT EXISTS searches (
    appid       INTEGER PRIMARY KEY,
    name        TEXT,
    searched_at INTEGER,
    due_at      INTEGER NOT NULL,
    results     INTEGER NOT NULL DEFAULT 0,  -- videos YouTube returned, all searches together
    kept        INTEGER NOT NULL DEFAULT 0   -- of those, the ones that really name the game
);

-- YouTube API units spent per quota day (Pacific date).
CREATE TABLE IF NOT EXISTS quota (
    day        TEXT PRIMARY KEY,
    units      INTEGER NOT NULL DEFAULT 0,
    exhausted  INTEGER NOT NULL DEFAULT 0       -- YouTube said the quota is used up
);

-- When YouTube said "You've reached today's access limit" for hidden emails (the yt-email-unlock skill).
CREATE TABLE IF NOT EXISTS reveal_limits (
    hit_at      INTEGER PRIMARY KEY
);

-- Web pages a channel links to (its description and its About panel's links), followed for emails.
CREATE TABLE IF NOT EXISTS channel_links (
    channel_id  TEXT NOT NULL,
    url         TEXT NOT NULL,
    source      TEXT NOT NULL,          -- 'description', 'about', or 'video' (an email under one of its videos)
    PRIMARY KEY (channel_id, url)
);
CREATE INDEX IF NOT EXISTS channel_links_url ON channel_links (url);

-- Each followed page: when, how it went, and the emails on it (and on its contact page).
CREATE TABLE IF NOT EXISTS sites (
    url         TEXT PRIMARY KEY,
    fetched_at  INTEGER NOT NULL,
    status      TEXT NOT NULL,          -- 'ok', 'skipped' (not a page that could have an email), or the error
    emails      TEXT                    -- JSON list
);

-- Emails found by following a channel's links.
CREATE VIEW IF NOT EXISTS site_emails AS
    SELECT DISTINCT l.channel_id, e.value AS email, l.url
    FROM channel_links l JOIN sites s ON s.url = l.url, json_each(s.emails) e
    WHERE s.emails IS NOT NULL AND s.emails != '[]';

-- The press list (press.py): games press, aggregators and trailer channels, worldwide.
CREATE TABLE IF NOT EXISTS press (
    key         TEXT PRIMARY KEY,       -- host + path, no www or trailing slash
    name        TEXT NOT NULL,
    url         TEXT NOT NULL,
    kind        TEXT NOT NULL,          -- press, aggregator, trailer-channel
    country     TEXT,                   -- ISO alpha-2, or INT
    language    TEXT,
    email       TEXT,
    contact_url TEXT,                   -- a form or contact page, when there's no email (or as well)
    focus       TEXT,                   -- indie, pc, general, cozy, console, mobile...
    reach       TEXT,                   -- big, mid, small
    notes       TEXT,
    source      TEXT,                   -- the page the contact was found on
    ai          TEXT,                   -- their rule on generative AI, for the events that have one:
                                        -- banned, player-facing, disclose, none (asked, they have none),
                                        -- NULL: not looked up. See press.py AI.
    added_at    INTEGER NOT NULL,
    updated_at  INTEGER NOT NULL
);

-- YouTube trailer channels on the press list (press.kind = 'trailer-channel'): their numbers, read
-- every 30 days by the collector. mv: the median views of their newest long videos (3+ minutes) a week old.
CREATE TABLE IF NOT EXISTS press_youtube (
    key         TEXT PRIMARY KEY,       -- press.key
    channel_id  TEXT,                   -- NULL: the link isn't a channel YouTube can look up
    subscribers INTEGER,
    mv          INTEGER,
    mvn         INTEGER,
    checked_at  INTEGER NOT NULL
);

-- Per channel and game: how many videos, the latest, their views.
CREATE VIEW IF NOT EXISTS channel_games AS
    SELECT channel_id, appid, COUNT(*) AS videos, MAX(published) AS last_video, SUM(views) AS views
    FROM youtube_videos GROUP BY channel_id, appid;
"""


class Store:
    def __init__(self, path: str):
        self.db = sqlite3.connect(path, timeout=30)
        self.db.row_factory = sqlite3.Row
        self.db.execute("PRAGMA journal_mode=WAL")
        self.db.execute("PRAGMA foreign_keys=ON")
        self.db.executescript(SCHEMA)
        columns = {r[1] for r in self.db.execute("PRAGMA table_info(youtube_channels)")}
        for name in ("email_button", "button_checked_at", "last_upload", "upload_checked_at", "uploads_90d"):  # added after the first databases were made
            if name not in columns:
                self.db.execute(f"ALTER TABLE youtube_channels ADD COLUMN {name} INTEGER")
        video_columns = {r[1] for r in self.db.execute("PRAGMA table_info(youtube_videos)")}
        if "views_read_at" not in video_columns:
            self.db.execute("ALTER TABLE youtube_videos ADD COLUMN views_read_at INTEGER")
        if "category" not in video_columns:  # filled in for older rows by creators.prune
            self.db.execute("ALTER TABLE youtube_videos ADD COLUMN category TEXT")
        press_columns = {r[1] for r in self.db.execute("PRAGMA table_info(press)")}
        if "ai" not in press_columns:  # added when the February 2027 showcases turned out to differ on it
            self.db.execute("ALTER TABLE press ADD COLUMN ai TEXT")

    def close(self) -> None:
        self.db.close()

    # Quota
    def units_spent(self, day: str) -> tuple[int, bool]:
        row = self.db.execute("SELECT units, exhausted FROM quota WHERE day = ?", (day,)).fetchone()
        return (row["units"], bool(row["exhausted"])) if row else (0, False)

    def spend(self, day: str, units: int, exhausted: bool = False) -> None:
        with self.db:
            self.db.execute(
                """INSERT INTO quota (day, units, exhausted) VALUES (?, ?, ?)
                   ON CONFLICT(day) DO UPDATE SET units = units + excluded.units,
                                                  exhausted = MAX(exhausted, excluded.exhausted)""",
                (day, units, int(exhausted)))

    # Searches
    def searches(self) -> dict[int, sqlite3.Row]:
        return {r["appid"]: r for r in self.db.execute("SELECT * FROM searches")}

    def searched(self, appid: int, name: str, now: int, due_at: int, results: int, kept: int) -> None:
        with self.db:
            self.db.execute(
                """INSERT INTO searches (appid, name, searched_at, due_at, results, kept)
                   VALUES (?, ?, ?, ?, ?, ?)
                   ON CONFLICT(appid) DO UPDATE SET name = excluded.name, searched_at = excluded.searched_at,
                       due_at = excluded.due_at, results = results + excluded.results, kept = kept + excluded.kept""",
                (appid, name, now, due_at, results, kept))

    # Videos and channels
    def save_videos(self, rows: Iterable[dict], now: int) -> int:
        """Adds or updates videos; new channels get a stub row to be filled in. Returns new videos."""
        rows = list(rows)
        new = 0
        with self.db:
            for r in rows:
                self.db.execute("INSERT OR IGNORE INTO youtube_channels (channel_id, title, first_seen) VALUES (?, ?, ?)",
                                (r["channel_id"], r.get("channel_title"), now))
                new += self.db.execute("SELECT 1 FROM youtube_videos WHERE video_id = ? AND appid = ?",
                                       (r["video_id"], r["appid"])).fetchone() is None
                self.db.execute(
                    """INSERT INTO youtube_videos (video_id, appid, channel_id, title, published, views, likes,
                                                   comments, duration, language, category, found_at)
                       VALUES (:video_id, :appid, :channel_id, :title, :published, :views, :likes, :comments,
                               :duration, :language, :category, :now)
                       ON CONFLICT(video_id, appid) DO UPDATE SET views = excluded.views, likes = excluded.likes,
                           comments = excluded.comments, title = excluded.title,
                           category = COALESCE(excluded.category, youtube_videos.category)""",
                    {**{k: r.get(k) for k in ("video_id", "appid", "channel_id", "title", "published", "views",
                                              "likes", "comments", "duration", "language", "category")}, "now": now})
                self.save_video_emails(r["channel_id"], r["video_id"], r.get("emails") or [], now)
        return new

    def gaming_channels(self, ids: Iterable[str]) -> set[str]:
        """Of these channels, the ones with a Gaming video already: a creator, not a news desk."""
        ids = list(dict.fromkeys(ids))
        if not ids:
            return set()
        return {r[0] for r in self.db.execute(
            f"""SELECT DISTINCT channel_id FROM youtube_videos
                WHERE category = '20' AND channel_id IN ({",".join("?" * len(ids))})""", ids)}

    def save_video_emails(self, channel_id: str, video_id: str, emails: list[str], now: int) -> None:
        """Emails in a video's description count as found through the channel's links (site_emails),
        under the video's address with source 'video', which the link follower leaves alone."""
        if not emails or len(emails) > 3:  # a list of sponsors or guests, not the creator's own
            return
        url = f"https://www.youtube.com/watch?v={video_id}"
        self.db.execute("INSERT OR IGNORE INTO channel_links (channel_id, url, source) VALUES (?, ?, 'video')",
                        (channel_id, url))
        self.db.execute(
            """INSERT INTO sites (url, fetched_at, status, emails) VALUES (?, ?, 'ok', ?)
               ON CONFLICT(url) DO UPDATE SET fetched_at = excluded.fetched_at, emails = excluded.emails""",
            (url, now, json.dumps(emails)))

    def channels_to_refresh(self, now: int, refresh_days: int, limit: int) -> list[str]:
        """Channels never read first, then the stalest."""
        return [r[0] for r in self.db.execute(
            """SELECT channel_id FROM youtube_channels
               WHERE gone = 0 AND (refreshed_at IS NULL OR refreshed_at < ?)
               ORDER BY refreshed_at IS NOT NULL, refreshed_at LIMIT ?""",
            (now - refresh_days * 86400, limit))]

    def save_channels(self, rows: Iterable[dict], asked: Iterable[str], now: int) -> None:
        rows = list(rows)
        found = {r["channel_id"] for r in rows}
        with self.db:
            for r in rows:
                self.db.execute(
                    """UPDATE youtube_channels SET title = :title, handle = :handle, description = :description,
                           country = :country, language = :language, subscribers = :subscribers, videos = :videos,
                           views = :views, created = :created, emails = :emails, links = :links,
                           refreshed_at = :now, gone = 0
                       WHERE channel_id = :channel_id""",
                    {**r, "emails": json.dumps(r["emails"]), "links": json.dumps(r["links"]), "now": now})
            for channel_id in set(asked) - found:
                self.db.execute("UPDATE youtube_channels SET gone = 1, refreshed_at = ? WHERE channel_id = ?",
                                (now, channel_id))

    def channels_to_check_uploads(self, now: int, days: int, limit: int) -> list[str]:
        """Channels whose newest upload wasn't read in `days`, never-read first."""
        return [r[0] for r in self.db.execute(
            """SELECT channel_id FROM youtube_channels
               WHERE gone = 0 AND refreshed_at IS NOT NULL AND (upload_checked_at IS NULL OR upload_checked_at < ?)
               ORDER BY upload_checked_at IS NOT NULL, upload_checked_at LIMIT ?""",
            (now - days * 86400, limit))]

    def save_upload(self, channel_id: str, last_upload: int | None, now: int, uploads_90d: int | None = None) -> None:
        with self.db:
            self.db.execute("UPDATE youtube_channels SET last_upload = COALESCE(?, last_upload), "
                            "uploads_90d = COALESCE(?, uploads_90d), upload_checked_at = ? WHERE channel_id = ?",
                            (last_upload, uploads_90d, now, channel_id))

    def videos_to_reread(self, now: int, after_days: int, limit: int) -> list[str]:
        """Videos last read before they were `after_days` old and that are that old now: read their views
        once more, so a video found in its first hours isn't judged by them. Oldest first."""
        return [r[0] for r in self.db.execute(
            """SELECT video_id FROM youtube_videos
               WHERE published <= ? AND COALESCE(views_read_at, found_at) < published + ?
               GROUP BY video_id ORDER BY MIN(published) LIMIT ?""",
            (now - after_days * 86400, after_days * 86400, limit))]

    def save_views(self, rows: Iterable[dict], asked: Iterable[str], now: int) -> None:
        """New numbers for videos (every game row of each); videos YouTube no longer lists keep theirs."""
        with self.db:
            for r in rows:
                self.db.execute("UPDATE youtube_videos SET views = COALESCE(:views, views), likes = COALESCE(:likes, likes), "
                                "comments = COALESCE(:comments, comments) WHERE video_id = :video_id",
                                {k: r.get(k) for k in ("video_id", "views", "likes", "comments")})
            self.db.executemany("UPDATE youtube_videos SET views_read_at = ? WHERE video_id = ?",
                                [(now, v) for v in asked])
