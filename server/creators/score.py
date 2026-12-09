"""How much a creator is worth emailing, worked out the same way as the dashboard's Creators page
(src/lib/feedback/creators.js: viewsFactor, activity, fit). The server uses it where it ranks
channels itself: the Email hunt and the link follower (reveal.py, sites.py), the export (genre
profiles) and the search order (games.py, tag similarity).

Expected value of a channel = reach x activity x genre fit:
  - reach: typical views per video (the median of their game videos of 3+ minutes, a week old or
    more), not subscribers; subscribers stand in, at most 0.6, until that's known.
  - activity: from the newest upload and how many uploads in 90 days (one lone Short isn't a habit).
  - genre fit: how much their genres overlap one of our games' tags (its first tags count most),
    shrunk when few games stand behind it (n games: x n/(n+2)).
"""

from __future__ import annotations

import math
import re
import sqlite3
import statistics
from collections import Counter
from typing import Iterable

DAY = 86400
# Tags that say how a game is sold or felt about, not what it is: left out of genre profiles and
# tag similarity.
META_TAGS = {"Indie", "Singleplayer", "Casual", "Free to Play", "Early Access", "Great Soundtrack", "Addictive",
             "Replay Value", "Classic", "Masterpiece", "Beautiful", "Funny", "Family Friendly", "Atmospheric",
             "Colorful", "Cute", "2D", "3D", "Stylized", "Pixel Graphics", "Cartoony", "Multiplayer",
             "Controller", "Steam Achievements", "Full controller support", "Short", "Difficult", "Relaxing",
             "Moddable", "Fantasy", "Realistic", "First-Person", "Third Person", "Third-Person", "Story Rich",
             "Mature", "Violent", "Gore", "Nudity", "Sexual Content", "Retro", "Old School", "Minimalist",
             "Hand-drawn", "Cartoon", "Comedy", "Memes", "Psychological"}
TOP_TAGS = 10
PROFILE_TAGS = 8
# Typical views count only videos this long (Shorts' views count people scrolling past) and this old.
LONG_VIDEO = 180
SETTLED_DAYS = 7
# ...and only this many of the newest of them. The median used to run over every settled long video
# we had stored, which answers "what does a video of theirs ever get" rather than "what does one get
# now". Measured over the 2,030 channels with enough of them, that is usually harmless - the videos
# behind a median are 85 days old at the midpoint, 161 at the 95th, because the collector has only
# been running since 2026 - but a sixth of channels are falling: 341 of 2,025 have their newer half
# of videos doing under half what their older half did, and for those the all-time median overstates
# reach twofold. "activity" does not catch them, because they are still uploading; they are simply
# watched less. A count rather than a date cutoff, so a channel that posts twice a year still gets a
# median instead of nothing, and 12 so it stays steady against one video going wide.
MV_VIDEOS = 12
# Uploads in 90 days below this: "quiet" even with a recent upload.
ACTIVE_UPLOADS_90D = 3
ACTIVE_FACTOR = {"active": 1.0, "quiet": 0.6, "inactive": 0.15, "unknown": 0.5}
# A game this small (reviews) is the kind of game ours is: covering a lot of them is the signal we
# want. SMALL_GAME in export.py.
SMALL_GAME = 5000
# Covering this many small games counts as full indie breadth; a channel with none keeps BREADTH_FLOOR.
# 16, not 8: at 8 the term saturated so early it stopped telling the two apart. Camodo Gaming covers
# exactly 8 and so scored full breadth, level with Idle cub on 31, and came 3rd for Deadstop while
# mostly playing big games. Weighting by the share of their games that are small doesn't fix it, since
# that barely separates them either (Camodo 50%, Wanderbots 53%); the count does, 8 against 24.
BREADTH_GAMES = 16
BREADTH_FLOOR = 0.3
# The scale that puts a close neighbour of ours near 1, and how close a game has to be to count as one.
MATCH_SCALE = 3.0
MATCH_HIT = 0.25
# Their best match counts in full; the next two only confirm it.
MATCH_WEIGHTS = (1.0, 0.3, 0.15)
# What a game looks like, from its own tags: flat (2D and the like) or solid (3D and the like). The
# genres never carry this. Deadstop is 2.5D side-scrolling, and the channels that ranked highest for
# it on genre alone - GameEdged, SullivanCooper, Kanzalone, Camodo Gaming - cover no flat games at
# all, while every channel the owner recognised as a fit covers them about half the time
# (Wanderbots 64%, Idle cub 75%, Angory Tom 67%, Splattercatgaming 53%). Top-Down and Isometric are
# in neither list on purpose: plenty of them are 3D, so they would say the wrong thing rather than
# nothing. Mirrored in src/lib/feedback/creators.js.
LOOK_TAGS = {
    "flat": ("2D", "2.5D", "Side Scroller", "Pixel Graphics", "2D Platformer", "Hand-drawn"),
    "solid": ("3D", "First-Person", "Third Person", "3D Platformer"),
}
# Covering this share of games that look like ours counts in full; below it the fit fades to
# LOOK_FLOOR, never to zero, because a creator can always try something new.
LOOK_SHARE = 0.5
LOOK_FLOOR = 0.25
# Official and trailer channels (publishers, platform holders, award shows, trailer reposters) cover a
# great many small games, so the ranking rates them highly, but there is nobody there to pitch to.
# They post trailers and announcements rather than playthroughs, so almost none of their videos about
# a game run past LONG_VIDEO, where real creators are at 93-100%: the cut sits in empty space between.
# FEED_VIDEOS is the evidence needed before judging, so a creator who happens to have had a few Shorts
# collected isn't mistaken for one.
FEED_LONG_SHARE = 0.3
FEED_VIDEOS = 8


def press_names(db: sqlite3.Connection) -> set[str]:
    """The press list's names, for matching channel titles against it.

    Games press with a YouTube channel (GamingBolt, Alpha Beta Gamer, Polygon, Nintendo Life) posts
    long videos of small indie games, so nothing in the numbers tells it apart from a creator and the
    ranking puts it high. They are outlets, already on the list with a newsroom address, so a pitch to
    them is a press pitch. Matching by name costs nothing to keep up, and every match on the list
    today is a real outlet.

    Events and showcases (Games Done Quick, Day of the Devs) are the gap: they look exactly like a
    creator and their coverage doesn't cluster in time enough to tell either, so there is nothing to
    derive. Put one on the press list and this picks it up.
    """
    try:
        rows = db.execute("SELECT name FROM press")
    except sqlite3.Error:
        return set()
    return {" ".join((r[0] or "").lower().split()) for r in rows if r[0]}


def press_channels(db: sqlite3.Connection) -> set[str]:
    """The YouTube channel ids the press list points at, resolved through each entry's url.

    press_names matches a channel's title against the press list, which fails the moment the two are
    spelt differently - and they usually are. "GameSpot (YouTube)" never matched the channel titled
    "GameSpot", so GameSpot sat at #134 of the creator list for Deadstop, and "Dengeki Online
    (YouTube)" cannot match a channel titled 電撃オンライン in any spelling at all. Both were being
    pitched as creators when they are outlets with a newsroom address, already on the press list.

    An entry's url carries the handle or the channel id, so resolve that and the name is free to read
    however reads best. press_names stays as well: it still catches an outlet whose channel we have
    not collected, or one on the list by name with no YouTube url.
    """
    try:
        rows = db.execute("SELECT url FROM press WHERE url LIKE '%youtube.com%'").fetchall()
    except sqlite3.Error:
        return set()
    handles, ids = set(), set()
    for (url,) in rows:
        if m := re.search(r"youtube\.com/@([^/?&#]+)", url or ""):
            handles.add(m.group(1).lower())
        elif m := re.search(r"youtube\.com/channel/([^/?&#]+)", url or ""):
            ids.add(m.group(1))
    if handles:
        marks = ",".join("?" * len(handles))
        try:
            ids |= {r[0] for r in db.execute(
                f"SELECT channel_id FROM youtube_channels WHERE lower(replace(handle, '@', '')) IN ({marks})",
                sorted(handles))}
        except sqlite3.Error:
            pass
    return ids
# A game with at most this many Steam reviews counts as indie (a big studio's game has far more).
INDIE_REVIEWS = 20_000


def tag_weights(tags: Iterable[int], meta: set[int]) -> dict[int, float]:
    """A game's tags as weights: its first (non-meta) tags count most (1, 0.875, ... at least 0.2)."""
    return {t: max(0.2, 1 - i / 8) for i, t in enumerate(t for t in tags if t not in meta)}


def similarity(tags: Iterable[int], target: Iterable[int], meta: set[int]) -> float:
    """How alike a game is to the target game, 0 to 1: their shared non-meta tags, each weighted by
    its place in both lists, over what a copy of the target would score."""
    a, b = tag_weights(tags, meta), tag_weights(target, meta)
    full = sum(w * w for w in b.values())
    return min(1.0, sum(w * b[t] for t, w in a.items() if t in b) / full) if full else 0.0


def views_factor(v: float) -> float:
    """Typical views per video -> 0.05 (200 or fewer) rising evenly per tenfold to 1 at 5,000, 1 up to
    300k, then down to 0.6 at 3M+ (too big to answer a small studio). Same as creators.js."""
    lv, lo, hi = math.log10(max(v, 1)), math.log10(200), math.log10(5000)
    if lv <= lo:
        return 0.05
    if lv < hi:
        return 0.05 + 0.95 * (lv - lo) / (hi - lo)
    if lv <= math.log10(3e5):
        return 1.0
    return max(0.6, 1 - 0.4 * (lv - math.log10(3e5)))


def size_factor(s: int | None) -> float:
    if s is None:
        return 0.5
    return 0.4 if s < 500 else 0.65 if s < 1000 else 1.0 if s <= 300_000 else 0.75 if s <= 1_000_000 else 0.5


def reach(mv: int | None, subscribers: int | None) -> float:
    return views_factor(mv) if mv is not None else 0.6 * size_factor(subscribers)


def activity(last_upload: int | None, uploads_90d: int | None, last_video: int | None, now: float) -> str:
    """active (an upload in 30 days and at least 3 in 90), quiet (30-90 days, or too few uploads),
    inactive (90+ days), unknown. Until the uploads are read, their newest video of a searched game."""
    t = last_upload or last_video
    if not t:
        return "unknown"
    days = (now - t) / DAY
    if days > 90:
        return "inactive"
    if days > 30 or (uploads_90d is not None and uploads_90d < ACTIVE_UPLOADS_90D):
        return "quiet"
    return "active"


def performance(game_mv: float | None, mv: float | None) -> float:
    """How a game's videos did against the channel's typical views, damped: 0.5 to 1.5 (1: not known)."""
    if not mv or game_mv is None:
        return 1.0
    return min(1.5, max(0.5, math.sqrt(game_mv / mv)))


def genre_profile(games: Iterable[tuple[int, int, float | None]], tags: dict[int, list[int]], meta: set[int],
                  mv: float | None = None) -> tuple[list[list], int]:
    """The Genres column on the Creators page. For display only: genre_fit says why it can't rank.

    games: [(appid, videos, typical views of those videos or None)]. Returns ([[tag, weight]], n):
    the Steam tags of the games they covered, each game weighted by its videos (at most 3) and by how
    its videos did against their typical views, and n, the games behind it."""
    profile: Counter = Counter()
    n = 0
    for appid, videos, game_mv in games:
        game_tags = tags.get(appid) or []
        if not any(t not in meta for t in game_tags):
            continue
        n += 1
        weight = min(videos, 3) * performance(game_mv, mv)
        for i, tag in enumerate(game_tags[:TOP_TAGS]):
            if tag not in meta:
                profile[tag] += weight * (1 - i / (TOP_TAGS + 2))
    total = sum(profile.values()) or 1
    return [[t, round(w / total, 3)] for t, w in profile.most_common(PROFILE_TAGS)], n


def confidence(n: int) -> float:
    """How sure a measure with n games behind it is: 1 -> 0.33, 2 -> 0.5, 4 -> 0.67, 10 -> 0.83."""
    return n / (n + 2) if n > 0 else 0.0


def look_of(game_tags: Iterable[int], look: dict[str, set[int]] | None) -> str | None:
    """A game's look from its tags in order, or None when none of them take a side.

    Steam orders a game's tags by how many players chose them, and the look tags sit wherever the
    players put them: How Many Dudes? is tagged 2D at 19, Cat Mail Co. 3D at 17. So this reads the
    whole list, not the first ten the rest of the scoring uses, and when both sides appear the
    earlier one wins, which is the one more players agreed on: Project P.I.T.T. is First-Person at
    5 and Pixel Graphics at 11, and it is a 3D game with pixel textures. Over the 204,609 games we
    hold, reading the whole list in this order takes the share we can place from 61% to 81%."""
    if not look:
        return None
    for t in game_tags or ():
        if t in look["flat"]:
            return "flat"
        if t in look["solid"]:
            return "solid"
    return None


def look_factor(appids: Iterable[int], want: str | None, tags: dict[int, list[int]],
                look: dict[str, set[int]] | None, looks: dict[int, str] | None = None) -> float:
    """How much of a channel's coverage looks like the game, 0 to 1. Only their games whose tags
    take a side count, and the verdict is shrunk by how many those are, so a channel we know from
    three games is nudged, not judged.

    `looks` is each game's look read from its full tag list (load_steam builds it); `tags` holds
    only the first ten, so without it this can only see the look tags that made that cut."""
    if not want:
        return 1.0
    n = hit = 0
    for a in appids:
        side = looks.get(a) if looks is not None else look_of(tags.get(a) or [], look)
        if side is None:
            continue
        n += 1
        hit += side == want
    if not n:
        return 1.0
    raw = LOOK_FLOOR + (1 - LOOK_FLOOR) * min(1.0, hit / n / LOOK_SHARE)
    return 1 - confidence(n) * (1 - raw)


def game_match(game_tags: list[int], weights: dict[int, float]) -> float:
    """How close one game they covered is to ours, 0 to 1. Judged on its own and divided by its own
    tag weight, never by the whole channel's, so covering fifty games cannot dilute a real match."""
    hit = total = 0.0
    for i, tag in enumerate(game_tags[:TOP_TAGS]):
        w = 1 - i / (TOP_TAGS + 2)
        total += w
        hit += w * weights.get(tag, 0)  # tag_weights already left the meta tags out
    return min(1.0, hit / total * MATCH_SCALE) if total else 0.0


def genre_fit(games: Iterable[int], tags: dict[int, list[int]], weights: dict[int, float],
              reviews: dict[int, int], look: dict[str, set[int]] | None = None,
              want: str | None = None, looks: dict[int, str] | None = None) -> float:
    """How well the games a channel covers fit ours, 0 to 1.

    It asks "would they cover our game?", not "is our genre what their channel is about?". Those come
    apart badly for the creators worth the most: someone who plays a wide spread of new indie games is
    the best target we have, but a channel-wide genre profile normalised over everything they touch
    gives them a thin slice of every tag, and the profile is cut to its PROFILE_TAGS strongest on the
    way out, so our tags usually fall outside it and they score zero. Wanderbots (45 games) and Idle
    cub (31) both scored exactly 0 for Deadstop that way, while a channel with two driving games sat
    in the top twenty. So relevance is the best few games they actually covered, each judged on its
    own, and breadth of small-game coverage lifts it rather than diluting it.
    """
    appids = list(games)
    sims = sorted((game_match(tags.get(a) or [], weights) for a in appids), reverse=True)
    # Their best match, plus fading credit for the next two confirming it. Not a mean of the top
    # three: a mean divides one real match by three and so dilutes breadth all over again, which is
    # the whole fault being fixed here. Everything else they cover can only add.
    match = min(1.0, sum(s * f for s, f in zip(sims, MATCH_WEIGHTS)))
    small = sum(1 for a in appids if reviews.get(a, 10 ** 9) < SMALL_GAME)
    breadth = BREADTH_FLOOR + (1 - BREADTH_FLOOR) * min(1.0, small / BREADTH_GAMES)
    return match ** 0.8 * breadth * look_factor(appids, want, tags, look, looks)


def typical(views: list[int]) -> int | None:
    return int(statistics.median(views)) if views else None


def load_steam(steam_db: str | None, appids: Iterable[int]) -> tuple[dict[int, list[int]], set[int], dict[int, int], dict[str, set[int]], dict[int, str]]:
    """({appid: first 10 tags}, meta tag ids, {appid: reviews}, look tag ids by side, {appid: look})
    from the Steam data collector's database, read only. Empty when it can't be read: callers then
    rank without genres, and an empty look makes look_factor hold its tongue.

    The looks come from each game's whole tag list, the rest from its first ten: see look_of."""
    tags: dict[int, list[int]] = {}
    reviews: dict[int, int] = {}
    meta: set[int] = set()
    look: dict[str, set[int]] = {k: set() for k in LOOK_TAGS}
    looks: dict[int, str] = {}
    if not steam_db:
        return tags, meta, reviews, look, looks
    from .games import _json, connect
    try:
        db = connect(steam_db)
    except sqlite3.Error:
        return tags, meta, reviews, look, looks
    try:
        for t, name in db.execute("SELECT tagid, name FROM tags"):
            if name in META_TAGS:
                meta.add(t)
            for side, names in LOOK_TAGS.items():
                if name in names:
                    look[side].add(t)
        ids = sorted(set(appids))
        for start in range(0, len(ids), 500):
            chunk = ids[start:start + 500]
            for r in db.execute(f"SELECT appid, tags, reviews FROM apps WHERE appid IN ({','.join('?' * len(chunk))})", chunk):
                full = [int(t) for t in _json(r["tags"]) if str(t).isdigit()]
                tags[r["appid"]] = full[:TOP_TAGS]
                reviews[r["appid"]] = r["reviews"] or 0
                if (side := look_of(full, look)) is not None:
                    looks[r["appid"]] = side
    except sqlite3.Error:
        pass
    finally:
        db.close()
    return tags, meta, reviews, look, looks


def channel_values(db: sqlite3.Connection, ids: Iterable[str], own: set[int], now: float,
                   steam_db: str | None = None) -> dict[str, float]:
    """Expected value per YouTube channel: reach x activity x its best genre fit to any of our games
    (1 for everyone when our games' tags can't be read). Own-game creators aren't lifted here; the
    callers put them first."""
    return {cid: 0.0 if d["feed"] else reach(d["mv"], d["subscribers"]) * ACTIVE_FACTOR[d["activity"]] * d["fit"]
            for cid, d in channel_details(db, ids, own, now, steam_db).items()}


def channel_details(db: sqlite3.Connection, ids: Iterable[str], own: set[int], now: float,
                    steam_db: str | None = None) -> dict[str, dict]:
    """Per YouTube channel the parts the orders are built from: mv (typical views or None),
    subscribers, activity, fit (best genre fit to any of our games; 1 when tags can't be read),
    games (the appids we've seen them cover), indie (the share of those with at most INDIE_REVIEWS
    Steam reviews; None when not known) and feed (not a creator to pitch: an official or trailer
    channel by FEED_LONG_SHARE, or games press by press_names)."""
    ids = list(dict.fromkeys(ids))
    if not ids:
        return {}
    wanted = set(ids)
    settled = now - SETTLED_DAYS * DAY
    games: dict[str, dict[int, list]] = {}
    long_all: dict[str, list[int]] = {}
    for cid, appid, views, dur, published in db.execute(
            "SELECT channel_id, appid, views, duration, published FROM youtube_videos"):
        if cid not in wanted:
            continue
        g = games.setdefault(cid, {}).setdefault(appid, [0, [], 0])  # videos, long settled views, newest
        g[0] += 1
        g[2] = max(g[2], published or 0)
        if views is not None and (dur or 0) >= LONG_VIDEO and (published or now) <= settled:
            g[1].append(views)
    newest: dict[str, list[tuple[int, int]]] = {}
    for cid, views, published in db.execute(
            """SELECT channel_id, MAX(views), published FROM youtube_videos WHERE views IS NOT NULL
               AND duration >= ? AND published <= ? GROUP BY video_id""", (LONG_VIDEO, settled)):
        if cid in wanted:
            newest.setdefault(cid, []).append((published or 0, views))
    for cid, rows in newest.items():  # the newest MV_VIDEOS of them, see the constant
        rows.sort(key=lambda r: r[0], reverse=True)
        long_all[cid] = [v for _, v in rows[:MV_VIDEOS]]
    # How many long videos there are in all, which is a different question to which ones the median
    # is taken over: the feed test below is a share of a channel's videos that are long, so it has to
    # count them all. Taking it from the capped list instead would put every channel with more than
    # MV_VIDEOS long videos under the threshold and quietly mark the whole list as feeds.
    long_count = {cid: len(rows) for cid, rows in newest.items()}
    appids = {a for g in games.values() for a in g} | set(own)
    tags, meta, reviews, look, looks = load_steam(steam_db, appids)
    # Each of our games brings its own tag weights and its own look; a channel is judged on the
    # one of ours it fits best, as before.
    own_weights = [(w, looks.get(a)) for a in own if (w := tag_weights(tags.get(a, []), meta))]
    columns = {r[1] for r in db.execute("PRAGMA table_info(youtube_channels)")}
    u90 = "uploads_90d" if "uploads_90d" in columns else "NULL"
    outlets = press_names(db)
    press_ids = press_channels(db)
    titled = "title" if "title" in columns else "NULL"
    out: dict[str, dict] = {}
    for start in range(0, len(ids), 500):
        chunk = ids[start:start + 500]
        for r in db.execute(f"""SELECT channel_id, subscribers, last_upload, {u90} AS u90,
                                       {titled} AS title FROM youtube_channels
                                WHERE channel_id IN ({','.join('?' * len(chunk))})""", chunk):
            cid = r["channel_id"]
            g = games.get(cid, {})
            mv = typical(long_all.get(cid, []))
            act = activity(r["last_upload"], r["u90"], max((x[2] for x in g.values()), default=0) or None, now)
            fit = 1.0
            if own_weights:
                fit = max(genre_fit(g, tags, w, reviews, look, want, looks) for w, want in own_weights)
            known = [a for a in g if a in reviews]
            indie = sum(reviews[a] <= INDIE_REVIEWS for a in known) / len(known) if known else None
            videos = sum(x[0] for x in g.values())
            feed = (videos >= FEED_VIDEOS and long_count.get(cid, 0) / videos < FEED_LONG_SHARE) \
                or cid in press_ids or " ".join((r["title"] or "").lower().split()) in outlets
            out[cid] = {"mv": mv, "subscribers": r["subscribers"], "activity": act, "fit": fit,
                        "games": list(g), "indie": indie, "feed": feed}
    return out
