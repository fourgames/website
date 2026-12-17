"""Ranking by what predicts coverage that sells: typical views, activity, genre fit with its evidence;
and the outreach parts that use it (their_game, UTM link, local hours, new vs repeat coverage)."""

import json
import sqlite3
from datetime import datetime
from zoneinfo import ZoneInfo

import pytest

from creators import coverage, export, outreach, reveal, score, skips
from creators.db import Store
from creators.games import Game, rank, read
from creators.send import Sender, Settings
from creators.zones import zone_for

from .test_creators import NOW, steam_db  # noqa: F401 - the fixture

DAY = 86400


def add_tags(path, names):
    db = sqlite3.connect(path)
    db.executemany("INSERT INTO tags (tagid, name) VALUES (?, ?)", names)
    db.commit()
    db.close()


def test_score_basics():
    assert score.views_factor(100) == 0.05 and score.views_factor(50_000) == 1.0
    assert 0.6 <= score.views_factor(3e6) < 1
    # One upload lately (a lone Short) isn't a habit.
    assert score.activity(NOW - 2 * DAY, 1, None, NOW) == "quiet"
    assert score.activity(NOW - 2 * DAY, 8, None, NOW) == "active"
    assert score.activity(NOW - 2 * DAY, None, None, NOW) == "active"  # cadence not read yet
    assert score.activity(None, None, NOW - 100 * DAY, NOW) == "inactive"
    assert score.activity(None, None, None, NOW) == "unknown"
    # Meta tags don't count, the first tags weigh most.
    meta = {9}
    assert score.similarity([1, 2, 3], [1, 2, 3], meta) == 1.0
    assert score.similarity([9, 5], [9, 6], meta) == 0.0
    assert score.similarity([1, 7, 8], [1, 2, 3], meta) > score.similarity([3, 7, 8], [1, 2, 3], meta)
    # A game they covered is judged on its own tags, so breadth can't dilute a real match.
    w = score.tag_weights([1, 2], set())
    assert score.game_match([1, 2], w) == 1.0 and score.game_match([7, 8], w) == 0.0
    tags = {1: [1, 2], 2: [7, 8], 3: [7, 8]}
    # Covering games nothing like ours never costs them: one match alongside two misses scores
    # exactly as well as that match alone (same breadth, one small game, in both).
    sizes = {1: 100, 2: 10 ** 6, 3: 10 ** 6}
    assert score.genre_fit([1], tags, w, sizes) == score.genre_fit([1, 2, 3], tags, w, sizes)
    # Covering more small games lifts it, and covering none keeps BREADTH_FLOOR of it.
    wide = {a: [1, 2] for a in range(1, 10)}
    tiny = {a: 100 for a in range(1, 10)}
    assert score.genre_fit(range(1, 10), wide, w, tiny) > score.genre_fit([1], tags, w, {1: 10 ** 6})
    assert score.genre_fit([1], tags, w, {1: 10 ** 6}) == pytest.approx(score.BREADTH_FLOOR)
    assert score.performance(None, 1000) == 1 and score.performance(100_000, 1000) == 1.5 and score.performance(10, 1000) == 0.5


def test_genre_profile_weights_games_by_how_they_did():
    tags = {1: [10, 11], 2: [20, 21]}
    good, n = score.genre_profile([(1, 3, 20_000), (2, 3, 500)], tags, set(), mv=2000)
    assert n == 2 and good[0][0] == 10  # game 1's videos did 10x their typical views
    plain, _ = score.genre_profile([(1, 3, None), (2, 3, None)], tags, set(), mv=2000)
    assert dict(plain)[10] == dict(plain)[20]  # not known: even


def channel(store, cid, subs, videos, last_upload=None, u90=None, emails="[]"):
    """videos: [(appid, views, days ago, seconds)]."""
    store.db.execute("INSERT INTO youtube_channels (channel_id, handle, subscribers, emails, first_seen, last_upload, uploads_90d) "
                     "VALUES (?, ?, ?, ?, 0, ?, ?)", (cid, "@" + cid.lower(), subs, emails, last_upload, u90))
    for i, (appid, views, ago, dur) in enumerate(videos):
        store.db.execute("INSERT INTO youtube_videos (video_id, appid, channel_id, published, views, duration, found_at) "
                         "VALUES (?, ?, ?, ?, ?, ?, 0)", (f"{cid}{i}", appid, cid, NOW - ago * DAY, views, dur))


def test_hunt_ranks_by_expected_value_not_subscribers(tmp_path, steam_db):  # noqa: F811
    store = Store(str(tmp_path / "c.db"))
    recent = int(NOW - 3 * DAY)
    # Big channel, few views per video, games like ours.
    channel(store, "UCbig", 900_000, [(2, 300, 20, 900), (2, 250, 30, 900), (2, 280, 40, 900)], recent, 10)
    # Mid channel, many views per video, the same games.
    channel(store, "UCgood", 40_000, [(2, 30_000, 20, 900), (2, 25_000, 30, 900), (2, 28_000, 40, 900)], recent, 10)
    # Many views, but only games unlike ours.
    channel(store, "UCother", 40_000, [(3, 30_000, 20, 900), (3, 25_000, 30, 900)], recent, 10)
    # One of ours, small: still first.
    channel(store, "UCours", 800, [(1, 90, 20, 900)], recent, 10)
    store.db.commit()
    # Our creator first; then many views and like our games; a big channel with few views that fits
    # still beats many views on games unlike ours (no fit, no sale).
    assert reveal.to_check(store, {1}, NOW, 10, steam_db) == ["UCours", "UCgood", "UCbig", "UCother"]
    # Without the Steam tags, genre fit is even and reach decides.
    assert reveal.to_check(store, {1}, NOW, 10)[-1] == "UCbig"


def test_reveal_puts_big_indie_channels_before_one_video_ones(tmp_path, steam_db):  # noqa: F811
    store = Store(str(tmp_path / "c.db"))
    recent = int(NOW - 3 * DAY)
    # 10k commentary channel: one video of a game like ours.
    channel(store, "UCone", 10_000, [(2, 24_000, 20, 900)], recent, 10)
    # Huge indie channel: several games, none like ours (genre fit 0).
    channel(store, "UCkubz", 6_750_000, [(3, 700_000, 20, 3000), (4, 650_000, 30, 3000), (5, 450_000, 40, 3000)], recent, 10)
    # Mid gaming channel: several games like ours.
    channel(store, "UCmid", 150_000, [(2, 40_000, 20, 900), (2, 30_000, 30, 900), (6, 30_000, 40, 900)], recent, 10)
    store.db.commit()
    order = reveal.to_check(store, {1}, NOW, 10, steam_db)
    assert order[-1] == "UCone" and order.index("UCkubz") < order.index("UCone")
    d = score.channel_details(store.db, ["UCkubz"], {1}, NOW, steam_db)["UCkubz"]
    assert reveal.priority(d) > 0 and len(d["games"]) == 3 and not d["feed"]


def test_trailer_channels_are_flagged_not_ranked(tmp_path, steam_db):  # noqa: F811
    """An official or trailer channel covers plenty of games like ours but posts no playthroughs."""
    store = Store(str(tmp_path / "c.db"))
    recent = int(NOW - 3 * DAY)
    # A publisher's channel: 10 trailers of games like ours, every one under LONG_VIDEO.
    channel(store, "UCfeed", 2_000_000, [(2, 500_000, 20 + i, 90) for i in range(10)], recent, 10)
    # A creator who plays them, same games, same reach, full-length videos.
    channel(store, "UCplays", 2_000_000, [(2, 500_000, 20 + i, 900) for i in range(10)], recent, 10)
    # Too few videos to judge: three Shorts is not evidence of a trailer feed.
    channel(store, "UCthin", 2_000_000, [(2, 500_000, 20 + i, 90) for i in range(3)], recent, 10)
    store.db.commit()
    d = score.channel_details(store.db, ["UCfeed", "UCplays", "UCthin"], {1}, NOW, steam_db)
    assert d["UCfeed"]["feed"] and not d["UCplays"]["feed"] and not d["UCthin"]["feed"]
    # The feed still fits our games on genre, so only the flag keeps it out of the orders.
    assert d["UCfeed"]["fit"] > 0
    assert reveal.priority(d["UCfeed"]) == 0 and reveal.priority(d["UCplays"]) > 0
    values = score.channel_values(store.db, ["UCfeed", "UCplays"], {1}, NOW, steam_db)
    assert values["UCfeed"] == 0 and values["UCplays"] > 0
    assert "UCfeed" not in reveal.to_check(store, {1}, NOW, 10, steam_db)[:1]


def test_creator_skips_are_per_game_and_reversible(tmp_path):
    """The owner's "he won't play it", which the tags can't tell us: kept, not re-argued."""
    store = skips.prepare(Store(str(tmp_path / "c.db")))
    assert skips.state(store) == {"skips": {}}
    out = skips.update(store, {"appid": 5629700, "creator": "UCcamodo", "skip": True,
                               "note": "3D co-op sims only"}, now=100)
    assert out["skips"]["5629700"]["UCcamodo"] == {"note": "3D co-op sims only", "at": 100}
    # Per game: ruling him out for one game says nothing about another.
    skips.update(store, {"appid": 3958210, "creator": "UCother", "skip": True}, now=100)
    assert set(skips.state(store)["skips"]) == {"5629700", "3958210"}
    # Marking twice replaces the note instead of failing.
    skips.update(store, {"appid": 5629700, "creator": "UCcamodo", "skip": True, "note": "changed"}, now=200)
    assert skips.state(store)["skips"]["5629700"]["UCcamodo"] == {"note": "changed", "at": 200}
    # Reversible.
    assert "5629700" not in skips.update(
        store, {"appid": 5629700, "creator": "UCcamodo", "skip": False})["skips"]
    for bad in ({"appid": 0, "creator": "x", "skip": True}, {"appid": 1, "creator": "x", "skip": "yes"},
                {"appid": 1, "creator": "", "skip": True}, {"appid": 1, "creator": "x", "skip": True,
                                                            "note": "n" * 301}):
        with pytest.raises(skips.SkipsError):
            skips.update(store, bad)
    store.close()


def test_press_outlets_are_not_creators(tmp_path, steam_db):  # noqa: F811
    """Games press posts long videos of small games, so only the press list tells it apart."""
    store = Store(str(tmp_path / "c.db"))
    recent = int(NOW - 3 * DAY)
    videos = [(2, 400_000, 20 + i, 900) for i in range(10)]
    channel(store, "UCbolt", 1_350_000, videos, recent, 10)
    channel(store, "UCreal", 1_350_000, videos, recent, 10)
    store.db.execute("UPDATE youtube_channels SET title = 'GamingBolt' WHERE channel_id = 'UCbolt'")
    store.db.execute("UPDATE youtube_channels SET title = 'Splattercatgaming' WHERE channel_id = 'UCreal'")
    store.db.execute("INSERT INTO press (key, name, url, kind, added_at, updated_at) "
                     "VALUES ('gamingbolt.com', '  gamingBolt ', 'https://gamingbolt.com', 'press', 0, 0)")
    store.db.commit()
    # An event organiser counts too: its channel is no more a creator than an outlet's.
    store.db.execute("INSERT INTO press (key, name, url, kind, added_at, updated_at) "
                     "VALUES ('gamesdonequick.com', 'Games Done Quick', 'https://gamesdonequick.com', "
                     "'event', 0, 0)")
    assert score.press_names(store.db) == {"gamingbolt", "games done quick"}  # case and spacing
    d = score.channel_details(store.db, ["UCbolt", "UCreal"], {1}, NOW, steam_db)
    # Identical numbers: the outlet is only known from the list, never from how it behaves.
    assert d["UCbolt"]["feed"] and not d["UCreal"]["feed"]
    assert d["UCbolt"]["fit"] == d["UCreal"]["fit"] > 0
    assert reveal.priority(d["UCbolt"]) == 0 and reveal.priority(d["UCreal"]) > 0

def test_games_lookalikes_and_meta_tags(steam_db):  # noqa: F811
    add_tags(steam_db, [(1, "Indie"), (2, "Fishing"), (3, "Cozy"), (7, "FPS")])
    db = sqlite3.connect(steam_db)
    db.execute("INSERT INTO apps (appid, name, type, first_seen, reviews, tags, coming_soon, developers, publishers, price) "
               "VALUES (9, 'Huge Fishing Sim', 'game', 0, 400000, ?, 0, '[]', '[]', 999)", (json.dumps([2, 3, 1]),))
    db.commit()
    db.close()
    ids = [g.appid for g in read(steam_db, (1,), 30)]
    assert 9 in ids and 6 not in ids  # a big look-alike is searched; the unrelated giant shooter isn't
    assert 9 not in [g.appid for g in read(steam_db, (1,), 30, lookalike_max_reviews=100_000)]
    # Sharing only a meta tag (Indie) lifts nothing.
    games = [Game(1, "Ours", [1, 2], 10, own=True), Game(2, "Only indie", [1, 5], 100, gain=50),
             Game(3, "Fishing", [2, 5], 100, gain=50)]
    rank(games, meta={1})
    assert [g.appid for g in games] == [1, 3, 2] and games[2].similar == 0


def test_export_language_profile_engagement(tmp_path, steam_db):  # noqa: F811
    add_tags(steam_db, [(1, "Indie"), (2, "Fishing"), (3, "Cozy"), (4, "Ice")])
    store = Store(str(tmp_path / "c.db"))
    channel(store, "UCx", 100_000, [(2, 20_000, 20, 900), (2, 30_000, 30, 900), (3, 10_000, 40, 900), (5, 9000, 50, 900)],
            int(NOW - DAY), 12)
    store.db.execute("UPDATE youtube_channels SET language = 'en', refreshed_at = 1 WHERE channel_id = 'UCx'")
    store.db.execute("UPDATE youtube_videos SET language = 'de', likes = 10, comments = 2")
    store.db.commit()
    c = {c["id"]: c for c in export.build(store, steam_db, {1}, NOW)["creators"]}["UCx"]
    assert c["l"] == "de"  # most of their videos, not the channel's default setting
    assert c["u90"] == 12 and c["pn"] == 2 and c["mv"] == 15_000  # game 5 has only a meta tag: no genre evidence
    assert [x for x in c["g"] if x[0] == 2][0][4] == 25_000  # each game's typical views
    assert c["fa"] < export.FLAG_RATE  # 12 likes + comments on 10k+ views: flagged
    assert c["sm"] == 15_000 and c["smn"] == 4  # all four games have under 5,000 reviews


def test_their_game_utm_and_zone(tmp_path, steam_db):  # noqa: F811
    store = outreach.open_store(str(tmp_path / "c.db"))
    # Covered game 3 (a shooter) most, game 2 (like ours) once.
    channel(store, "UCa", 5000, [(3, 100, 20, 900), (3, 100, 30, 900), (2, 100, 40, 900)], emails='["a@a.com"]')
    store.db.execute("UPDATE youtube_channels SET title = 'A', country = 'JP' WHERE channel_id = 'UCa'")
    store.db.commit()
    spec = {"appid": 1, "game": "Our Ice Game", "audience": "creators", "from_name": "Danny", "from_email": "d@fourgames.se",
            "subject": "{game}", "body": "Hi {name}, you played {their_game}. {steam}\nDanny", "recipients": ["UCa"]}
    made = outreach.create_campaign(store, spec, {2: "Frozen Lake Fishing", 3: "Space Shooter Deluxe"}, {1}, NOW, steam_db)
    # Already previewed: the owner's copy goes out before the first creator email (send.py's gate).
    store.db.execute("UPDATE outreach_campaigns SET preview_at = 1 WHERE id = ?", (made["id"],))
    store.db.commit()
    m = outreach.messages(store, made["id"])[0]
    assert "you played Frozen Lake Fishing" in m["body"]  # most like the campaign's game, not most videos
    assert f"https://store.steampowered.com/app/1/?utm_source=creators&utm_campaign=outreach-{made['id']}" in m["body"]
    assert m["zone"] == "Asia/Tokyo"
    assert zone_for(None, "de") == "Europe/Berlin" and zone_for("us", "de") == "America/Chicago" and zone_for(None, "en") is None
    # 10:00 in Stockholm is 18:00 in Tokyo: not sent now, but at 9:00 Tokyo the next morning.
    outreach.set_status(store, made["id"], "approved", NOW)
    sent = []

    class SMTP:
        def send_message(self, mail):
            sent.append(mail)

        def quit(self):
            pass

    stockholm_10 = datetime(2026, 11, 10, 10, tzinfo=ZoneInfo("Europe/Stockholm")).timestamp()
    tokyo_9 = datetime(2026, 11, 11, 9, 30, tzinfo=ZoneInfo("Asia/Tokyo")).timestamp()
    for at, want in ((stockholm_10, 0), (tokyo_9, 1)):
        s = Sender(Settings(user="u", password="p", pause=(0, 0)), store, smtp_factory=SMTP, clock=lambda at=at: at,
                   sleep=lambda x: None)
        assert s.send_due()["sent"] == want


def test_twitch_coverage_counts(tmp_path):
    store = outreach.open_store(str(tmp_path / "c.db"))
    from creators.twitch import ensure
    ensure(store.db)
    sent = int(NOW) - 5 * DAY
    store.db.execute("""INSERT INTO outreach_campaigns (id, appid, game, audience, from_name, from_email, subject, body,
                        daily_limit, status, created_at, preview_at) VALUES (1, 1, 'G', 'streamers', 'D', 'd@f.se', 's', 'b', 5, 'approved', 0, 1)""")
    for mid, uid in ((1, "u1"), (2, "u2")):
        store.db.execute("""INSERT INTO outreach_messages (id, campaign_id, target_kind, target_id, email, subject, body,
                            status, queued_at, sent_at) VALUES (?, 1, 'twitch', ?, ?, 's', 'b', 'sent', 0, ?)""",
                         (mid, f"tw:{uid}", f"{uid}@x.se", sent))
        store.db.execute("INSERT INTO twitch_channels (user_id, login, name, first_seen) VALUES (?, ?, ?, 0)", (uid, uid, uid))
    rows = [("123", "u1", sent + DAY, 300), ("live:9", "u2", sent + DAY, 40), ("100", "u2", sent - 30 * DAY, 50)]
    for sid, uid, started, views in rows:
        store.db.execute("INSERT INTO twitch_streams (stream_id, appid, user_id, started, views, found_at) VALUES (?, 1, ?, ?, ?, 0)",
                         (sid, uid, started, views))
    store.db.commit()
    found = coverage.videos_by_message(store, 1)
    assert found[1][0]["url"] == "https://www.twitch.tv/videos/123" and not found[1][0]["repeat"]
    assert found[2][0]["url"] == "https://www.twitch.tv/u2" and found[2][0]["repeat"]  # streamed it before the email
    assert coverage.totals(store, 1) == {"creators": 2, "new": 1, "repeat": 1, "videos": 2, "views": 340}


def test_a_channel_that_only_covers_3d_games_is_held_back_from_a_2d_one():
    """The owner's read, and the data agrees: for Deadstop (2.5D, side-scrolling) every channel he
    recognised covers flat games about half the time, and every one he ruled out - GameEdged,
    SullivanCooper, Kanzalone, Camodo Gaming - covers none. The genres never said so."""
    look = {"flat": {100, 101}, "solid": {200, 201}}
    assert score.look_of([5, 100], look) == "flat"
    assert score.look_of([5, 200], look) == "solid"
    # Tags that say neither say nothing: no opinion beats a wrong one.
    assert score.look_of([5, 6], look) is None
    # When both sides appear the earlier one wins: Steam orders tags by how many players chose them,
    # so Project P.I.T.T. (First-Person at 5, Pixel Graphics at 11) is a 3D game with pixel textures.
    assert score.look_of([200, 100], look) == "solid" and score.look_of([100, 200], look) == "flat"
    # The look tag can sit far down the list - How Many Dudes? is tagged 2D at 19 - so the whole
    # list is read, not the ten tags the rest of the scoring uses.
    assert score.look_of([*range(1, 20), 100], look) == "flat"
    tags = {a: [1, 2, 100] for a in range(1, 11)} | {a: [1, 2, 200] for a in range(11, 21)}
    flat_only, solid_only = range(1, 11), range(11, 21)
    assert score.look_factor(flat_only, "flat", tags, look) == pytest.approx(1.0)
    assert score.look_factor(solid_only, "flat", tags, look) < 0.4
    # Half and half still counts in full: a creator who covers both is no worse a bet.
    assert score.look_factor(range(1, 21), "flat", tags, look) == pytest.approx(1.0)
    # Known from few games, it nudges rather than judges.
    assert score.look_factor([11], "flat", tags, look) > score.look_factor(solid_only, "flat", tags, look)
    # No side to any of their games, or no game of ours to compare with: it holds its tongue.
    assert score.look_factor([1, 2], None, tags, look) == 1.0
    assert score.look_factor([1, 2], "flat", {1: [1], 2: [2]}, look) == 1.0
    # And it reaches the fit: same genres, same breadth, only the look differs.
    w = score.tag_weights([1, 2], set())
    sizes = {a: 100 for a in range(1, 21)}
    assert score.genre_fit(solid_only, tags, w, sizes, look, "flat") \
        < score.genre_fit(flat_only, tags, w, sizes, look, "flat")


def test_press_channels_matches_by_url_not_name(tmp_path):
    """A press entry excludes its YouTube channel however the two are spelt.

    The names differ in practice and matching on them failed silently: "GameSpot (YouTube)" on the
    press list against a channel titled "GameSpot", and a romanised "Dengeki Online (YouTube)"
    against one titled in Japanese. Both were ranked as creators to pitch.
    """
    db = sqlite3.connect(":memory:")
    db.executescript("""
        CREATE TABLE press (name TEXT, url TEXT);
        CREATE TABLE youtube_channels (channel_id TEXT, title TEXT, handle TEXT);
        INSERT INTO press VALUES ('GameSpot (YouTube)', 'https://www.youtube.com/@gamespot');
        INSERT INTO press VALUES ('Dengeki Online (YouTube)', 'https://www.youtube.com/channel/UCdengeki');
        INSERT INTO press VALUES ('Some Site', 'https://example.com/news');
        INSERT INTO youtube_channels VALUES ('UCgamespot', 'GameSpot', '@GameSpot');
        INSERT INTO youtube_channels VALUES ('UCdengeki', '電撃オンライン', '@dengeki');
        INSERT INTO youtube_channels VALUES ('UCother', 'Some Creator', '@other');
    """)
    ids = score.press_channels(db)
    assert ids == {"UCgamespot", "UCdengeki"}, ids
    # the name match alone would have caught neither
    names = score.press_names(db)
    assert "gamespot" not in names and "電撃オンライン" not in names


def test_reveal_queue_skips_the_creators_ruled_out_for_the_game(tmp_path):
    """A reveal costs a captcha solved by hand, about five a day, so the queue must not offer a
    channel already judged wrong for the game it is being built for. Four of the next thirty were
    exactly that - a horror-only channel with 2.06M subscribers among them - until this.
    """
    from creators import reveal, skips
    store = skips.prepare(Store(str(tmp_path / "c.db")))
    for cid in ("UCkeep", "UCruled"):  # Store already holds the real schema; first_seen is NOT NULL
        store.db.execute(
            "INSERT INTO youtube_channels (channel_id, title, subscribers, first_seen) VALUES (?, ?, ?, 0)",
            (cid, cid, 500_000))
    store.db.commit()
    appid = 5629700
    skips.update(store, {"appid": appid, "creator": "UCruled", "skip": True, "note": "wrong for this game"})

    assert reveal.ruled_out(store, appid) == {"UCruled"}
    ranked = reveal.rank(store, ["UCkeep", "UCruled"], {appid}, 0.0, None, appid)
    assert "UCruled" not in ranked and "UCkeep" in ranked
    # without a target game there is no per-game verdict to apply, so nothing is dropped
    assert set(reveal.rank(store, ["UCkeep", "UCruled"], {appid}, 0.0, None, None)) == {"UCkeep", "UCruled"}
    store.close()


def test_reveal_queue_follows_the_dashboard_presets(tmp_path):
    """The queue opens the dashboard's preset chips in their order - Tight, Recommended, Generous,
    Wide, then the rest - whatever their size. On 2026-12-17 half of a 6-reveal run went to big
    channels outside Recommended (44% and 50% look) while channels in Tight waited.
    """
    from creators import reveal
    store = Store(str(tmp_path / "c.db"))
    for cid, subs in (("UChuge", 5_000_000), ("UCwide", 50_000), ("UCtight", 10_000), ("UCtight2", 20_000), ("UCrec", 30_000)):
        store.db.execute(
            "INSERT INTO youtube_channels (channel_id, title, subscribers, first_seen) VALUES (?, ?, ?, 0)",
            (cid, cid, subs))
    store.db.commit()
    appid = 5629700
    tiers = {"UCtight": (0, 0.2), "UCtight2": (0, 0.5), "UCrec": (1, 0.9), "UCwide": (3, 0.9)}
    ids = ["UChuge", "UCwide", "UCrec", "UCtight", "UCtight2"]
    assert reveal.rank(store, ids, {appid}, 0.0, None, appid, tiers) == ["UCtight2", "UCtight", "UCrec", "UCwide", "UChuge"]
    # unaimed, there is no game's list to follow
    assert reveal.rank(store, ids, {appid}, 0.0, None, None, tiers)[0] == "UChuge"
    store.close()
