"""The creator collector against a fake YouTube and a small steam.db: no request leaves the machine."""

import json
import sqlite3
import urllib.parse
from datetime import datetime, timezone

import pytest

from steamdata.db import Store as SteamStore
from steamdata.net import Http

from creators import contacts, prune
from creators.collector import Collector, quota_day
from creators.config import Config, ConfigError, read_own_appids
from creators.db import Store
from creators.games import normalize, read, search_name, searchable
from creators.youtube import YouTube, duration, mentions

# 2026-11-06 12:00 UTC = 04:00 Pacific
NOW = datetime(2026, 11, 6, 12, tzinfo=timezone.utc).timestamp()


def test_emails_plain_and_obfuscated():
    text = ("Business: Hello@Creator.TV\nalt: bob [at] gmail [dot] com, carl(at)mail.se, "
            "dana at proton dot me. icon@2x.png noreply@youtube.com")
    assert contacts.emails(text) == ["hello@creator.tv", "bob@gmail.com", "carl@mail.se", "dana@proton.me"]
    assert contacts.emails("meet me at noon dot") == []
    assert contacts.emails(None) == []


def test_emails_inside_json_escapes():
    """Pages carry addresses inside JSON, where the quote beside one is written \\u0022. The escape is
    not part of the address, and an address with it still stuck on the front would bounce."""
    assert contacts.emails(r'"email":\u0022senolarras@gmail.com\u0022') == ["senolarras@gmail.com"]
    assert contacts.emails(r"text\u003epr@anycolor.co.jp\u003c/a") == ["pr@anycolor.co.jp"]
    # \x30 is "0": decoding keeps the digit, where stripping the token would have dropped it.
    assert contacts.emails(r"mail \x30nstillgaming@gmail.com") == ["0nstillgaming@gmail.com"]
    # An escape token we could not decode is not an address at all, whether something follows it
    # or the whole local part is the token (\\u002f is a slash, so that one was a piece of a URL).
    assert contacts.emails("u0022broken@gmail.com") == []
    assert contacts.emails("u002f@mob.entertainment") == []
    assert contacts.emails("xavier@studio.com") == ["xavier@studio.com"]


def test_links():
    text = "https://twitch.tv/SomeStreamer https://x.com/intent/foo https://twitter.com/real_one tiktok.com/@tok"
    assert contacts.links(text) == {"twitch": "SomeStreamer", "x": "real_one", "tiktok": "tok"}


def test_names():
    assert normalize("Café™: Rush!") == "cafe rush"
    assert not searchable("Dig") and not searchable("2048") and searchable("Pomo Valley")


def test_mentions_whole_words():
    video = {"snippet": {"title": "Playing POMO VALLEY for the first time!", "categoryId": "24"}}
    assert mentions("Pomo Valley", video)
    assert not mentions("Pomo Val", video)
    desc = {"snippet": {"title": "cozy games", "description": "featuring Pomo Valley", "categoryId": "20"}}
    assert mentions("Pomo Valley", desc)
    assert not mentions("Pomo Valley", {"snippet": {**desc["snippet"], "categoryId": "22"}})
    # A shortened name may mean something else: "Deadstop" is a weightlifting term too.
    gym = {"snippet": {"title": "Deadstop deadlift demo", "categoryId": "17"}}
    assert mentions("Deadstop", gym) and not mentions("Deadstop", gym, gaming_only=True)
    assert mentions("Deadstop", {"snippet": {"title": "Deadstop first look", "categoryId": "20"}}, gaming_only=True)


def test_duration():
    assert duration("PT1H2M3S") == 3723 and duration("PT45S") == 45 and duration("P1D") == 86400
    assert duration("") is None


def test_quota_day_is_pacific():
    day, part = quota_day(NOW)
    assert day == "2026-11-06" and abs(part - 4 / 24) < 1e-6


def test_config(tmp_path):
    games = tmp_path / "games.js"
    games.write_text("export const GAMES = [{ appId: 111, x: 1 }, { appId: 222 }, { appId: 111 }];")
    assert read_own_appids(str(games)) == (111, 222)
    c = Config.from_env({"OWN_APPIDS": "5, 6", "DAILY_UNITS": "3000"})
    assert c.own_appids == (5, 6) and c.daily_units == 3000
    with pytest.raises(ConfigError):
        Config.from_env({"DAILY_UNITS": "lots"})


@pytest.fixture
def steam_db(tmp_path):
    path = str(tmp_path / "steam.db")
    SteamStore(path).close()
    db = sqlite3.connect(path)
    apps = [  # appid, name, reviews, tags
        (1, "Our Ice Game", 40, [1, 2, 3]),
        (2, "Frozen Lake Fishing", 500, [1, 2, 3, 4]),
        (3, "Space Shooter Deluxe", 900, [7, 8, 9]),
        (4, "Dig", 5000, [1, 2]),          # too short a name to search
        (5, "Quiet Little Game", 5, [1]),  # too few reviews
        (6, "Giant Shooter", 900_000, [7]),  # too many: channels too big for us
        (7, "Our Other Game", 2, [1, 2]),  # ours by studio name, despite few reviews
        (8, "New AAA Shooter", 4000, [7]),  # $70: skipped
    ]
    for appid, name, reviews, tags in apps:
        studio = json.dumps(["Four Games"] if appid == 7 else ["Someone"])
        db.execute("INSERT INTO apps (appid, name, type, first_seen, reviews, tags, coming_soon, developers, publishers, price) "
                   "VALUES (?, ?, 'game', 0, ?, ?, 0, ?, ?, ?)",
                   (appid, name, reviews, json.dumps(tags), studio, studio, 6999 if appid == 8 else 999))
        db.execute("INSERT INTO app_daily (day, appid, reviews) VALUES (100, ?, ?)", (appid, reviews // 2))
        db.execute("INSERT INTO app_daily (day, appid, reviews) VALUES (128, ?, ?)", (appid, reviews))
    db.commit()
    db.close()
    return path


def test_game_order(steam_db):
    games = read(steam_db, (1,), 30)
    assert [g.appid for g in games] == [1, 7, 4, 2, 3]  # ours, then activity lifted by shared tags
    assert games[3].gain == 250


def test_our_unreleased_game_counts(steam_db):
    """A "Coming soon" page of ours is searched, and its tags lift games like it; someone else's isn't."""
    db = sqlite3.connect(steam_db)
    for appid, name, tags, studio, soon, reviews in [
            (9, "Our Zombie Driver: A Very Long Subtitle About Buying A Bigger Car", [10, 11], "Four Games", 1, 0),
            (10, "Zombie Road Rage", [10, 11, 7], "Someone", 0, 300),
            (11, "Someone Else's Coming Soon", [10, 11], "Someone", 1, 0)]:
        db.execute("INSERT INTO apps (appid, name, type, first_seen, reviews, tags, coming_soon, developers, publishers, price) "
                   "VALUES (?, ?, 'game', 0, ?, ?, ?, ?, ?, 999)",
                   (appid, name, reviews, json.dumps(tags), soon, json.dumps([studio]), json.dumps([studio])))
    db.commit()
    db.close()
    games = {g.appid: g for g in read(steam_db, (1,), 30)}
    assert 9 in games and games[9].own and 11 not in games
    assert games[10].similar > 0.5  # the unreleased game's tags make its look-alikes look-alikes
    assert search_name(games[9].name) == "Our Zombie Driver"
    assert search_name("Dead Rising 2: Off the Record") == "Dead Rising 2: Off the Record"


class FakeYouTube:
    """Answers search, videos and channels like the Data API, from a few made-up videos."""

    def __init__(self):
        self.calls = []
        self.videos = {
            "v1": ("UCa", "Our Ice Game is wild", "20"),
            "v2": ("UCb", "frozen lake fishing gameplay", "20"),
            "v3": ("UCb", "unrelated vlog", "22"),
            "v4": ("UCc", "Frozen Lake Fishing #2", "20"),
            "v5": ("UCd", "氷に穴を掘る #1", "20"),
            "v6": ("UCd", "my cat", "22"),
        }
        self.quota_left = 10 ** 6
        self.uploads = {}  # channel id -> [(video id, published)], newest first
        self.published = "2026-11-01T10:00:00Z"

    def __call__(self, url, headers, timeout):
        parts = urllib.parse.urlsplit(url)
        q = dict(urllib.parse.parse_qsl(parts.query))
        kind = parts.path.rsplit("/", 1)[-1]
        self.calls.append((kind, q))
        cost = 100 if kind == "search" else 1
        if self.quota_left < cost:
            return 403, {}, b'{"error": {"errors": [{"reason": "quotaExceeded"}]}}'
        self.quota_left -= cost
        if kind == "search":
            name = q["q"].strip('"').lower()
            hits = [vid for vid, (_, title, _) in self.videos.items() if name.split()[0] in title.lower()]
            hits += ["v3"] if "frozen" in name else []
            body = {"items": [{"id": {"videoId": v}} for v in hits]}
        elif kind == "videos":
            body = {"items": [{"id": v, "snippet": {"channelId": c, "channelTitle": c, "title": t, "categoryId": cat,
                                                    "publishedAt": self.published},
                               "statistics": {"viewCount": "1234"}, "contentDetails": {"duration": "PT10M"}}
                              for v in q["id"].split(",") for c, t, cat in [self.videos[v]]]}
        elif kind == "playlistItems":
            if q["playlistId"] == "UUb":
                return 404, {}, b"{}"
            uploads = self.uploads.get("UC" + q["playlistId"][2:])
            body = {"items": [{"contentDetails": {"videoId": v, "videoPublishedAt": at}} for v, at in uploads]
                    if uploads else [{"contentDetails": {"videoPublishedAt": "2026-11-03T08:00:00Z"}}]}
        elif "forHandle" in q or "forUsername" in q:
            body = {"items": [{"id": "UCt", "snippet": {"title": "Trailers"}, "statistics": {"subscriberCount": "900000"}}]
                    if q.get("forHandle") == "@trailers" else []}
        else:
            body = {"items": [{"id": c, "snippet": {"title": f"Channel {c}", "customUrl": f"@{c.lower()}",
                                                    "description": f"business: {c.lower()}@mail.com twitch.tv/{c}x",
                                                    "publishedAt": "2015-01-01T00:00:00Z"},
                               "statistics": {"subscriberCount": "5000", "videoCount": "300", "viewCount": "1"}}
                              for c in q["id"].split(",") if c != "UCc"]}  # UCc is gone
        return 200, {}, json.dumps(body).encode()


def make(tmp_path, steam_db, fake, **cfg):
    config = Config(db_path=str(tmp_path / "creators.db"), steam_db=steam_db, youtube_api_key="k",
                    own_appids=(1,), **cfg)
    store = Store(config.db_path)
    return Collector(config, store, YouTube(Http("t", transport=fake), "k"), clock=lambda: NOW), store


def test_run_collects_channels_and_emails(tmp_path, steam_db):
    fake = FakeYouTube()
    collector, store = make(tmp_path, steam_db, fake)
    summary = collector.run(spend_all=True)
    assert summary["searches"] == 4  # 1, 7, 2 and 3; "Dig", the 5-review and the giant game are skipped
    kept = {(r[0], r[1]) for r in store.db.execute("SELECT video_id, appid FROM youtube_videos")}
    assert kept == {("v1", 1), ("v2", 2), ("v4", 2)}  # v3 doesn't name the game
    b = store.db.execute("SELECT * FROM youtube_channels WHERE channel_id = 'UCb'").fetchone()
    assert json.loads(b["emails"]) == ["ucb@mail.com"] and json.loads(b["links"]) == {"twitch": "UCbx"}
    assert b["subscribers"] == 5000 and b["handle"] == "@ucb"
    assert store.db.execute("SELECT gone FROM youtube_channels WHERE channel_id = 'UCc'").fetchone()[0] == 1
    uploads = dict(store.db.execute("SELECT channel_id, last_upload FROM youtube_channels WHERE upload_checked_at = ?",
                                    (int(NOW),)).fetchall())
    assert uploads == {"UCa": datetime(2026, 11, 3, 8, tzinfo=timezone.utc).timestamp(), "UCb": None}
    # The newest 50 uploads in the same 1-unit call: how many in 90 days, too.
    assert store.db.execute("SELECT uploads_90d FROM youtube_channels WHERE channel_id = 'UCa'").fetchone()[0] == 1
    assert all(q["maxResults"] == "50" for kind, q in fake.calls if kind == "playlistItems")
    search = [q for kind, q in fake.calls if kind == "search"][0]
    assert search["q"] == '"Our Ice Game"' and search["publishedAfter"] == "2026-05-10T12:00:00Z"
    # Everything is due later now: a second run searches nothing.
    again, _ = make(tmp_path, steam_db, fake)
    assert again.run(spend_all=True)["searches"] == 0
    due = dict(store.db.execute("SELECT appid, due_at - searched_at FROM searches").fetchall())
    assert due == {1: 7 * 86400, 7: 7 * 86400, 2: 30 * 86400, 3: 30 * 86400}


def test_units_are_spread_over_the_day(tmp_path, steam_db):
    fake = FakeYouTube()
    # 4 a.m. Pacific: 5/24 of 2,400 = 500 units, enough for four searches but the steam.db has three.
    collector, store = make(tmp_path, steam_db, fake, daily_units=2400)
    assert collector.allowed(False) == ("2026-11-06", 500)
    collector, store = make(tmp_path, steam_db, fake, daily_units=1000)  # 209 units: two searches
    assert collector.run()["searches"] == 2
    assert store.units_spent("2026-11-06")[0] <= 209


def test_quota_exceeded_stops_for_the_day(tmp_path, steam_db):
    fake = FakeYouTube()
    fake.quota_left = 150
    collector, store = make(tmp_path, steam_db, fake)
    assert collector.run(spend_all=True)["searches"] == 1
    assert store.units_spent("2026-11-06")[1] is True
    later, _ = make(tmp_path, steam_db, fake)
    calls = len(fake.calls)
    later.run(spend_all=True)
    assert len(fake.calls) == calls


def test_reveal_queue_and_save(tmp_path):
    from creators import reveal
    store = Store(str(tmp_path / "c.db"))
    t = int(NOW)
    rows = [  # id, subscribers, public emails, last video days ago, appid
        ("UCbig", 2_000_000, "[]", 1, 10), ("UCmid", 50_000, "[]", 40, 10), ("UCactive", 20_000, "[]", 2, 10),
        ("UCours", 500, "[]", 90, 99), ("UCpublic", 30_000, '["a@b.com"]', 1, 10)]
    for cid, subs, emails, ago, appid in rows:
        store.db.execute("INSERT INTO youtube_channels (channel_id, handle, subscribers, emails, first_seen) VALUES (?,?,?,?,?)",
                         (cid, "@" + cid.lower(), subs, emails, t))
        store.db.execute("INSERT INTO youtube_videos (video_id, appid, channel_id, published, found_at) VALUES (?,?,?,?,?)",
                         ("v" + cid, appid, cid, t - ago * 86400, t))
    store.db.commit()
    assert reveal.to_check(store, {99}, NOW, 10) == ["UCours", "UCbig", "UCactive", "UCmid"]  # size counts
    lines = ['{"channel_id": "UCours", "button": true}', '{"channel_id": "UCactive", "button": true}',
             '{"channel_id": "UCmid", "button": false}', 'junk', '{"channel_id": "UCnope", "button": true}']
    assert reveal.save(store, lines, NOW) == {"button": 2, "no button": 1, "revealed": 0, "nothing shown": 0, "links": 0, "skipped": 2}
    assert reveal.to_check(store, {99}, NOW, 10) == ["UCbig"]
    queue = reveal.to_reveal(store, {99}, NOW, 10)
    assert [r["channel_id"] for r in queue] == ["UCours", "UCactive"] and queue[0]["own"]
    assert queue[0]["url"] == "https://www.youtube.com/@ucours/about"
    counts = reveal.save(store, ['{"channel_id": "UCours", "email": " Biz@Ours.COM "}',
                                 '{"channel_id": "UCactive", "email": "not an email"}'], NOW)
    assert counts["revealed"] == 1 and counts["skipped"] == 1
    assert store.db.execute("SELECT revealed_email FROM youtube_channels WHERE channel_id='UCours'").fetchone()[0] == "biz@ours.com"
    assert [r["channel_id"] for r in reveal.to_reveal(store, {99}, NOW, 10)] == ["UCactive"]
    reveal.save(store, ['{"channel_id": "UCactive", "email": null}'], NOW)
    assert reveal.to_reveal(store, {99}, NOW, 10) == []


def test_reveal_limit(tmp_path):
    from creators import reveal
    store = Store(str(tmp_path / "c.db"))
    assert reveal.limit_status(store) is None
    reveal.limit_hit(store, NOW - 86400)
    reveal.limit_hit(store, NOW)
    assert reveal.limit_status(store) == {"hit": int(NOW), "ready": int(NOW) + reveal.LIMIT_HOURS * 3600}


def test_urls_and_followable():
    from creators.sites import followable
    text = "Biz: https://mysite.com/contact. Links: linktr.ee/somebody, (https://twitch.tv/x) www.beacons.ai/me!"
    assert contacts.urls(text) == ["https://mysite.com/contact", "https://twitch.tv/x",
                                   "https://linktr.ee/somebody", "https://www.beacons.ai/me"]
    assert followable("https://linktr.ee/somebody") and followable("https://sarahsunstone.store")
    for url in ("https://twitch.tv/x", "https://www.youtube.com/@a", "https://amazon.de/dp/1", "https://smile.amazon.com",
                "https://discord.gg/abc", "https://bit.ly/m/x", "https://www.ign.com", "https://www.digipen.edu", "ftp://a.com", "https://localhost/"):
        assert not followable(url), url


def test_page_emails():
    from creators.sites import page_emails
    page = ('<a href="mailto:Biz%40Creator.com?subject=hi">mail</a> privacy@linktr.ee me@linktr.ee '
            'your@email.com 123@sentry.wixpress.com other [at] gmail [dot] com')
    assert page_emails(page, "linktr.ee") == ["biz@creator.com", "other@gmail.com"]
    assert page_emails("a@test.rutube.ru b@uni.edu", "x.com") == []


def test_follower(tmp_path):
    from creators import reveal
    from creators.sites import Follower
    store = Store(str(tmp_path / "c.db"))
    t = int(NOW)
    for cid, desc in (("UCa", "Find me: linktr.ee/aaa and https://twitch.tv/aaa"), ("UCb", "My site https://bbb.com"),
                      ("UCc", "mail: c@c.com https://ccc.com")):
        store.db.execute("INSERT INTO youtube_channels (channel_id, description, emails, first_seen, email_button) "
                         "VALUES (?, ?, ?, ?, 1)", (cid, desc, '["c@c.com"]' if cid == "UCc" else "[]", t))
    store.db.commit()
    assert reveal.save(store, ['{"channel_id": "UCb", "links": ["bbb.com", "throne.com/b"]}'], NOW)["links"] == 2
    pages = {"https://linktr.ee/aaa": '<a href="mailto:aaa@gmail.com">x</a>',
             "https://bbb.com": '<a href="/contact-us">Contact</a><a href="https://other.com/contact">x</a>',
             "https://bbb.com/contact-us": "Business: hello@bbb.com"}
    asked = []

    def transport(url, headers, timeout):
        asked.append(url)
        return (200, {"content-type": "text/html; charset=utf-8"}, pages[url].encode(), url) if url in pages \
            else (404, {}, b"", url)

    counts = Follower(store, transport, pause=0).run(set(), 50, NOW)
    assert counts["with email"] == 2 and counts["skipped"] >= 2  # twitch and throne
    assert "https://ccc.com" not in asked and "https://other.com/contact" not in asked  # UCc has an email; other site
    found = dict(store.db.execute("SELECT channel_id, email FROM site_emails").fetchall())
    assert found == {"UCa": "aaa@gmail.com", "UCb": "hello@bbb.com"}
    assert reveal.to_reveal(store, set(), NOW, 10) == []  # no captcha needed for them
    assert Follower(store, transport, pause=0).run(set(), 50, NOW)["followed"] == 0  # nothing due again


def test_typed_and_video_emails(tmp_path):
    from creators import reveal
    from creators.sites import Follower, typed_email
    from creators.youtube import video_row
    assert typed_email("https://Wes.Amp2017@gmail.com") == "wes.amp2017@gmail.com"
    assert typed_email("mailto:hi@me.com/") == "hi@me.com"
    assert typed_email("https://user@site.com/page") is None and typed_email("https://bbb.com") is None
    store = Store(str(tmp_path / "c.db"))
    for cid in ("UCa", "UCb", "UCc"):
        store.db.execute("INSERT INTO youtube_channels (channel_id, emails, first_seen, email_button) "
                         "VALUES (?, '[]', ?, 1)", (cid, int(NOW)))
    store.db.commit()
    # An About link where the creator typed the email: found without fetching anything.
    reveal.save(store, ['{"channel_id": "UCa", "links": ["hello@aaa.com"]}'], NOW)

    def transport(url, headers, timeout):
        raise AssertionError(url)

    assert Follower(store, transport, pause=0).run(set(), 50, NOW)["with email"] == 1
    # "Business inquiries" under a video; a description listing many sponsors doesn't count.
    video = {"id": "vb", "snippet": {"channelId": "UCb", "description": "Business inquiries: b@bbb.com"}}
    many = {"id": "vc", "snippet": {"channelId": "UCc", "description": "a@x.com b@y.com c@z.com d@w.com"}}
    store.save_videos([video_row(1, video), video_row(1, many)], int(NOW))
    found = dict(store.db.execute("SELECT channel_id, email FROM site_emails").fetchall())
    assert found == {"UCa": "hello@aaa.com", "UCb": "b@bbb.com"}
    assert [r["channel_id"] for r in reveal.to_reveal(store, set(), NOW, 10)] == ["UCc"]


def test_export(tmp_path, steam_db, monkeypatch):
    import gzip as gz
    from creators import export
    db = sqlite3.connect(steam_db)
    db.executemany("INSERT INTO tags (tagid, name) VALUES (?, ?)", [(1, "Indie"), (2, "Fishing"), (3, "Cozy"), (4, "Ice")])
    db.commit()
    db.close()
    collector, store = make(tmp_path, steam_db, FakeYouTube())
    collector.run(spend_all=True)
    store.db.execute("INSERT INTO channel_links VALUES ('UCa', 'https://a.com', 'about')")
    store.db.execute("INSERT INTO sites VALUES ('https://a.com', 1, 'ok', '[\"a@a.com\", \"uca@mail.com\"]')")
    store.db.commit()
    monkeypatch.setenv("EXPORT_DIR", str(tmp_path / "out"))
    path = export.write(collector.config, store, NOW)
    data = json.loads(gz.open(path, "rt").read())
    assert "streamers" not in data
    tw = json.loads(gz.open(tmp_path / "out" / export.STREAMERS_NAME, "rt").read())
    assert tw["generated"] == data["generated"] and isinstance(tw["streamers"], list)
    by = {c["id"]: c for c in data["creators"]}
    assert set(by) == {"UCa", "UCb"} and data["searched"] == 4
    q = data["quota"]
    assert q["limit"] == collector.config.daily_units and q["spent"] > 0 and q["reset"] > NOW
    assert q["reset"] - NOW <= 25 * 3600 and q["exhausted"] == (q["spent"] >= q["limit"])
    assert [e[:2] for e in by["UCa"]["e"]] == [["uca@mail.com", "description"], ["a@a.com", "links"]]
    assert by["UCa"]["own"] and not by["UCb"]["own"] and by["UCb"]["g"][0][0] == 2
    assert by["UCa"]["cat"] == "few-games" and by["UCa"]["lu"] is not None and by["UCa"]["v30"] == 1
    tags = [t for t, _ in by["UCb"]["p"]]
    assert 1 not in tags and tags[0] == 2  # Indie left out; Fishing weighs most
    assert data["tags"]["2"] == "Fishing" and data["games"]["1"]["own"]
    assert data["press"] == [] and "ra" not in by["UCa"]
    store.db.execute("UPDATE youtube_channels SET revealed_email = 'b@b.com', revealed_at = ? WHERE channel_id = 'UCb'", (int(NOW),))
    store.db.commit()
    by = {c["id"]: c for c in export.build(store, collector.config.steam_db, set(), NOW)["creators"]}
    assert by["UCb"]["ra"] == int(NOW) and ["b@b.com", "revealed", "platinum"] in by["UCb"]["e"]
    assert export.category([(1, 5)], {}) == "one-game"
    assert export.category([(1, 1), (2, 1), (3, 1), (4, 1)], {1: 10, 2: 10, 3: 90000, 4: 20}) == "indie-variety"


def test_press_import(tmp_path):
    from creators import press
    store = Store(str(tmp_path / "c.db"))
    items = [
        {"name": "Big Site", "url": "https://www.bigsite.com/", "kind": "press", "country": "us", "language": "EN",
         "email": "Tips@BigSite.com", "contact_url": None, "reach": "big", "source": "https://bigsite.com/contact"},
        {"name": "Form Only", "url": "https://formonly.jp", "kind": "trailer-channel", "email": None,
         "contact_url": "https://formonly.jp/contact"},
        {"name": "Nothing", "url": "https://nothing.de", "email": "not-an-email"},
        {"name": "No URL", "email": "a@b.com"},
        "junk",
    ]
    assert press.import_list(store, items, NOW) == {"added": 2, "updated": 0, "skipped": 3}
    again = press.import_list(store, [{**items[0], "url": "https://bigsite.com", "notes": "reviews too"}], NOW + 5)
    assert again == {"added": 0, "updated": 1, "skipped": 0}
    rows = {r["name"]: r for r in press.rows(store)}
    assert rows["Big Site"]["email"] == "tips@bigsite.com" and rows["Big Site"]["country"] == "US"
    assert rows["Big Site"]["notes"] == "reviews too" and rows["Big Site"]["added_at"] == int(NOW)
    assert rows["Form Only"]["kind"] == "trailer-channel" and rows["Form Only"]["email"] is None


def test_search_only_some_games(tmp_path, steam_db):
    collector, store = make(tmp_path, steam_db, FakeYouTube())
    collector.run(spend_all=True)
    again = make(tmp_path, steam_db, FakeYouTube())[0]
    assert again.run(spend_all=True)["searches"] == 0  # nothing due
    forced = make(tmp_path, steam_db, FakeYouTube())[0]
    assert forced.run(spend_all=True, only={2})["searches"] == 1  # searched again on request


def test_emailed_creators_videos_are_found(tmp_path, steam_db):
    from creators import coverage, outreach
    fake = FakeYouTube()
    fake.uploads = {"UCd": [("v6", "2026-11-04T08:00:00Z"), ("v5", "2026-11-03T08:00:00Z"),
                            ("v1", "2026-10-01T08:00:00Z")]}  # v1: before the email
    collector, store = make(tmp_path, steam_db, fake)
    outreach.migrate(store)
    store.db.execute("INSERT INTO youtube_channels (channel_id, title, emails, first_seen) VALUES ('UCd', 'D', '[\"d@x.se\"]', 0)")
    store.db.execute("""INSERT INTO outreach_campaigns (id, appid, game, audience, from_name, from_email, subject, body,
                        daily_limit, status, created_at, preview_at) VALUES (1, 1, 'Our Ice Game', 'creators', 'D', 'd@f.se', 's', 'b', 5, 'approved', 0, 1)""")
    sent = int(NOW) - 5 * 86400
    for mid, ch, status, at in ((1, "UCd", "sent", sent), (2, "UCa", "queued", None), (3, "UCb", "sent", int(NOW) - 90 * 86400)):
        store.db.execute("""INSERT INTO outreach_messages (id, campaign_id, target_kind, target_id, email, subject, body,
                            status, queued_at, sent_at, game_name) VALUES (?, 1, 'youtube', ?, ?, 's', 'b', ?, 0, ?, ?)""",
                         (mid, ch, f"{ch}@x.se", status, at, "氷に穴を掘る" if ch == "UCd" else None))
    store.db.commit()
    # Only UCd: UCa wasn't emailed yet, and UCb's email is older than the watch.
    assert [w["channel_id"] for w in coverage.due(store, NOW)] == ["UCd"]
    summary = collector.run(spend_all=True)
    assert summary["emailed"] == 1 and summary["made_video"] == 1
    playlist = [q for kind, q in fake.calls if kind == "playlistItems"]
    assert playlist[0]["playlistId"] == "UUd"  # the emailed channel first, before the newest-uploads reads
    # The fake publishes every video on 2026-11-01, so move v5 after the email like the playlist said.
    store.db.execute("UPDATE youtube_videos SET published = ? WHERE video_id = 'v5'", (sent + 86400,))
    found = coverage.videos_by_message(store, 1)
    assert list(found) == [1] and [v["id"] for v in found[1]] == ["v5"]
    assert coverage.totals(store, 1) == {"creators": 1, "new": 1, "repeat": 0, "videos": 1, "views": 1234}
    # A video of the game from before the email makes them a repeat, not new coverage.
    store.db.execute("INSERT INTO youtube_videos (video_id, appid, channel_id, published, views, found_at) "
                     "VALUES ('old', 1, 'UCd', ?, 10, 0)", (sent - 86400,))
    assert coverage.totals(store, 1)["repeat"] == 1 and coverage.videos_by_message(store, 1)[1][0]["repeat"]
    store.db.execute("DELETE FROM youtube_videos WHERE video_id = 'old'")
    assert outreach.summary(store, 1)["videos"]["creators"] == 1
    assert [m["videos"] for m in outreach.messages(store, 1) if m["id"] == 1][0][0]["title"] == "氷に穴を掘る #1"
    assert coverage.due(store, NOW) == []  # checked; again in 3 days
    assert len(coverage.due(store, NOW + 3 * 86400 + 1)) == 1


def test_is_about_names_or_steam_link():
    from creators.coverage import is_about
    v = lambda title, desc="", cat="20": {"snippet": {"title": title, "description": desc, "categoryId": cat}}  # noqa: E731
    assert is_about(v("Digging A Hole In Ice With A Chainsaw!"), 3958210, ["Digging A Hole In Ice With A Chainsaw"])
    assert is_about(v("チェーンソーで氷に穴 part 1"), 3958210, ["Digging", "チェーンソーで氷に穴"])
    assert is_about(v("new game", "https://store.steampowered.com/app/3958210/Digging/", "22"), 3958210, ["X"])
    assert not is_about(v("new game", "https://store.steampowered.com/app/39582100/", "22"), 3958210, ["X"])
    assert not is_about(v("ice fishing"), 3958210, ["Digging A Hole In Ice With A Chainsaw"])


def test_views_read_again_after_a_week_and_typical_views(tmp_path, steam_db):
    from creators import export
    collector, store = make(tmp_path, steam_db, FakeYouTube())
    collector.run(spend_all=True)
    week = 7 * 86400
    # Found in their first hours: read again once they're a week old, not before.
    store.db.execute("UPDATE youtube_videos SET published = ?, found_at = ?, views = 5", (NOW - week - 10, NOW - week))
    store.db.commit()
    assert store.videos_to_reread(int(NOW) - 20, 7, 50) == []
    ids = store.videos_to_reread(int(NOW), 7, 50)
    assert set(ids) == {r[0] for r in store.db.execute("SELECT video_id FROM youtube_videos")}
    collector.summary["reread"] = 0
    collector._reread_views()
    assert collector.summary["reread"] == len(ids) and store.videos_to_reread(int(NOW), 7, 50) == []
    assert {r[0] for r in store.db.execute("SELECT views FROM youtube_videos")} == {1234}
    # Typical views: the median of long videos a week old; Shorts and fresh videos left out.
    store.db.execute("UPDATE youtube_videos SET views = 100 WHERE channel_id = 'UCa'")
    for vid, views, dur, age in [("s1", 900000, 40, week * 2), ("n1", 900000, 600, 3600), ("l2", 300, 600, week * 2),
                                 ("l3", 200, 600, week * 2)]:
        store.db.execute("INSERT INTO youtube_videos (video_id, appid, channel_id, published, views, duration, found_at) "
                         "VALUES (?, 1, 'UCa', ?, ?, ?, ?)", (vid, NOW - age, views, dur, NOW))
    store.db.commit()
    by = {c["id"]: c for c in export.build(store, collector.config.steam_db, set(), NOW)["creators"]}
    assert (by["UCa"]["mv"], by["UCa"]["mvn"]) == (200, 3)


def test_trailer_channels_and_twitch_typical_viewers(tmp_path, steam_db):
    from creators import export, press
    fake = FakeYouTube()
    collector, store = make(tmp_path, steam_db, fake)
    press.import_list(store, [
        {"name": "Trailers", "url": "https://www.youtube.com/@trailers", "kind": "trailer-channel", "email": "t@t.com"},
        {"name": "Old", "url": "https://www.youtube.com/c/oldname", "kind": "trailer-channel", "email": "o@o.com"},
        {"name": "Site", "url": "https://site.com", "kind": "press", "email": "s@s.com"}], NOW)
    fake.published = "2026-10-01T10:00:00Z"
    fake.uploads["UCt"] = [("v1", "2026-10-01T10:00:00Z"), ("v2", "2026-10-01T10:00:00Z")]
    collector.run(spend_all=True)
    assert collector.summary["trailers"] == 2  # the /c/ link can't be looked up, but counts as read
    data = export.build(store, collector.config.steam_db, set(), NOW)
    by = {p["name"]: p for p in data["press"]}
    assert (by["Trailers"]["s"], by["Trailers"]["mv"], by["Trailers"]["mvn"]) == (900000, 1234, 2)
    assert "mv" not in by["Old"] and "mv" not in by["Site"]
    collector.summary["trailers"] = 0
    collector._trailer_channels()
    assert collector.summary["trailers"] == 0  # not due again for 30 days
    assert export.typical([30, 10, 500], [9999]) == {"mv": 30, "mvn": 3, "mvk": "live"}
    assert export.typical(None, [100, 300]) == {"mv": 200, "mvn": 2, "mvk": "vod"}
    assert export.typical([], None) == {}


def test_email_quality(tmp_path):
    from creators import quality
    from creators.youtube import video_row
    g = lambda **ev: quality.grade({"videos": [], **ev}, NOW)
    old, recent = NOW - 2 * quality.YEAR, NOW - 30 * 86400
    assert g(revealed=True, description=True) == "diamond"
    assert g(revealed=True) == g(description=True) == "platinum"
    assert g(typed=True) == g(site=recent) == g(videos=[old, old]) == "gold"
    assert g(videos=[recent]) == g(site=old) == "silver"
    assert g(videos=[old]) == "bronze"
    assert quality.grade({"description": True}, NOW, replied=True) == "diamond"
    assert quality.grade({"revealed": True}, NOW, bounced=True) == "bounced"
    store = Store(str(tmp_path / "c.db"))
    store.db.execute("INSERT INTO youtube_channels (channel_id, emails, revealed_email, first_seen) "
                     "VALUES ('UCa', '[\"Desc@a.com\"]', 'biz@a.com', ?)", (int(NOW),))
    store.db.commit()
    vid = lambda i, when: video_row(1, {"id": i, "snippet": {"channelId": "UCa", "publishedAt": when,
                                                            "description": "Business: biz@a.com, editor: ed@b.com"}})
    store.save_videos([vid("v1", "2026-11-01T00:00:00Z"), vid("v2", "2020-01-01T00:00:00Z")], int(NOW))
    graded = quality.channel_emails(store.db, NOW)["UCa"]
    assert graded == [["biz@a.com", "revealed", "diamond"], ["desc@a.com", "description", "platinum"],
                      ["ed@b.com", "video", "gold"]]


def test_prune_drops_the_channels_that_are_not_creators(tmp_path, steam_db):
    """A news desk matched a game called RAGE: no Gaming video, so the channel isn't a creator."""
    fake = FakeYouTube()
    fake.videos = {"g1": ("UCgamer", "RAGE first look", "20"), "g2": ("UCgamer", "a vlog about RAGE", "22"),
                   "n1": ("UCnews", "Senator: 2 years of RAGE", "25"), "n2": ("UCnews", "RAGE in the streets", "25")}
    collector, store = make(tmp_path, steam_db, fake)
    store.searched(50, "RAGE", int(NOW), int(NOW) + 86400, 4, 4)
    store.save_videos([{"video_id": v, "appid": 50, "channel_id": c, "channel_title": c, "title": t,
                        "published": int(NOW), "views": 100, "likes": 1, "comments": 1, "duration": 600,
                        "language": "en"} for v, (c, t, _) in fake.videos.items()], int(NOW))
    store.save_channels([{"channel_id": c, "title": c, "handle": "@" + c, "description": "", "country": "US",
                          "language": "en", "subscribers": 10, "videos": 1, "views": 1, "created": 0,
                          "emails": [], "links": {}} for c in ("UCgamer", "UCnews")], ["UCgamer", "UCnews"], int(NOW))
    store.db.execute("UPDATE youtube_videos SET category = NULL")  # saved before the category was read
    store.db.commit()
    youtube = YouTube(Http("t", transport=fake), "k")
    dry = prune.run(store, youtube, 10_000, apply=False, now=NOW)
    assert dry["read"] == 4 and dry["channels"] == 1 and dry["videos"] == 2  # the news desk and both its videos
    assert store.db.execute("SELECT COUNT(*) FROM youtube_videos").fetchone()[0] == 4  # a dry run drops nothing
    done = prune.run(store, youtube, 10_000, apply=True, now=NOW)
    assert done["read"] == 0 and done["channels"] == 1  # the categories were already read
    assert {r[0] for r in store.db.execute("SELECT video_id FROM youtube_videos")} == {"g1", "g2"}
    assert not store.db.execute("SELECT 1 FROM youtube_channels WHERE channel_id = 'UCnews'").fetchone()
    # The vlog of the game stays: a channel with Gaming videos is a creator, whatever one video is filed as.
    assert store.db.execute("SELECT category FROM youtube_videos WHERE video_id = 'g2'").fetchone()[0] == "22"


def test_a_non_gaming_video_needs_a_known_gaming_channel(tmp_path, steam_db):
    """The collector saves a video outside Gaming only from a channel that has Gaming videos."""
    fake = FakeYouTube()
    fake.videos = {"v1": ("UCnews", "Frozen Lake Fishing bill passes", "25"),
                   "v2": ("UCfan", "Frozen Lake Fishing part 1", "22"),
                   "v3": ("UCfan", "unrelated vlog", "22")}  # the fake adds v3 to any "frozen" search
    collector, store = make(tmp_path, steam_db, fake)
    store.save_videos([{"video_id": "old", "appid": 3, "channel_id": "UCfan", "channel_title": "UCfan",
                        "title": "something", "published": int(NOW), "views": 1, "likes": 1, "comments": 1,
                        "duration": 600, "language": "en", "category": "20"}], int(NOW))
    store.db.commit()
    collector.run(max_searches=4)
    kept = {r[0] for r in store.db.execute("SELECT channel_id FROM youtube_videos WHERE appid = 2")}
    assert kept == {"UCfan"}  # the news desk is new to us and this video isn't Gaming: skipped


def test_dead_ends(tmp_path):
    from creators import dead_ends
    store = dead_ends.prepare(Store(str(tmp_path / "c.db")))
    counts = dead_ends.import_list(store, [
        {"creator": "UC1", "why": "Nothing in the About page, 800 videos or a web search"},
        {"creator": "UC2", "why": "Asks not to be emailed", "asked": True},
        {"creator": "UC4", "why": "Only a form", "url": "javascript:alert(1)"},
        {"creator": "UC3"}, {"why": "no id"}, "x"], NOW)
    assert counts == {"set": 2, "cleared": 0, "skipped": 4}
    dead_ends.import_list(store, [{"creator": "UC5", "why": "Only a form", "url": "https://a.com/contact"}], NOW)
    assert dead_ends.state(store, NOW)["dead_ends"]["UC5"]["url"] == "https://a.com/contact"
    dead_ends.import_list(store, [{"creator": "UC5", "clear": True}], NOW)
    ends = dead_ends.state(store, NOW + 60)["dead_ends"]
    assert set(ends) == {"UC1", "UC2"} and ends["UC2"]["asked"] == 1 and "asked" not in ends["UC1"]
    # after half a year it's worth another look, but a no stays a no
    assert set(dead_ends.state(store, NOW + 181 * 86400)["dead_ends"]) == {"UC2"}
    assert dead_ends.import_list(store, [{"creator": "UC2", "clear": True}], NOW)["cleared"] == 1
    assert set(dead_ends.state(store, NOW + 60)["dead_ends"]) == {"UC1"}
    store.close()


def test_held_back_address_still_gets_a_reveal(tmp_path, monkeypatch):
    from creators import reveal
    store = Store(str(tmp_path / "c.db"))
    for cid in ("UCgood", "UCdoubt"):  # both have the button, and an address found through a link
        store.db.execute("INSERT INTO youtube_channels (channel_id, handle, subscribers, emails, email_button, first_seen) "
                         "VALUES (?,?,?,?,1,?)", (cid, "@" + cid, 1000, "[]", int(NOW)))
        store.save_video_emails(cid, "v" + cid, [f"{cid}@site.com"], int(NOW))
    monkeypatch.setattr(reveal, "dashboard", lambda appids: {"1": {"UCdoubt": [1, 0.5]}, "doubtful": ["UCdoubt"]})
    assert set(reveal.waiting(store, [1])) == {"UCdoubt"}
    assert reveal.preset_tiers([1]) == {1: {"UCdoubt": (1, 0.5)}}
    monkeypatch.setattr(reveal, "dashboard", lambda appids: {})   # no export: as before
    assert reveal.waiting(store, [1]) == {}
    store.close()
