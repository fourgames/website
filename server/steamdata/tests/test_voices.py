import json
import sqlite3

import pytest

from steamdata import niches, voices
from steamdata.net import Throttled


class FakeHttp:
    def __init__(self, replies):
        self.replies, self.asked = replies, []

    def get_json(self, url, params):
        self.asked.append(params["appid"])
        r = self.replies[params["appid"]]
        if isinstance(r, Exception):
            raise r
        return {"response": {"reviews": r}}


def rev(text, up=True, votes=0):
    return {"review": text + " " + "and so on " * 6, "voted_up": up, "votes_up": votes, "author": {"steamid": "765"}}


@pytest.fixture
def setup(tmp_path):
    steam = str(tmp_path / "steam.db")
    db = sqlite3.connect(steam)
    db.execute("CREATE TABLE apps (appid, name, type, coming_soon, reviews, release_ts)")
    db.executemany("INSERT INTO apps VALUES (?,?,'game',0,?,1799000000)", [(1, "A", 500), (2, "B", 90), (3, "C", 5), (4, "D", 400)])
    db.commit()
    s = niches.Niches(str(tmp_path / "n.db"), now=lambda: 1_800_000_000)
    s.db.executemany("INSERT INTO niches (id, name, added, source) VALUES (?,?,0,'split')", [(10, "smith sim"), (11, "lonely")])
    s.db.executemany("INSERT INTO game_niche VALUES (?,'h',?,NULL,NULL,NULL,'m',1)", [(1, 10), (2, 10), (3, 10), (4, 11)])
    s.db.commit()
    return s, steam


def test_reads_a_niche_once_and_counts_games(setup, tmp_path):
    s, steam = setup
    http = FakeHttp({1: [rev("The hammering feels great"), rev("ok", votes=9)], 2: [rev("I love the hammering"), rev("Too grindy", up=False)]})
    asked = []

    def ask(what, params):
        asked.append(params["messages"][0]["content"])
        return {"loves": [{"point": "Hammering feels great", "reviews": [0, 1, 2, 99], "quote": "the hammering FEELS great"},
                          {"point": "one game's thing", "reviews": [0], "quote": ""}],
                "complaints": [], "wishes": [{"point": "More metals", "reviews": [0, 2], "quote": "made up by claude"}]}
    s.ask = ask
    go = lambda: voices.run(s, steam, http=http, sleep=lambda _: None, guard=lambda: ({}, 20.0, None, None))
    assert go()["read"] == 1 and http.asked == [1, 2]          # 3 has too few reviews, 11 only one game
    assert "765" not in asked[0] and "- Too grindy" in asked[0]
    got = voices.for_market(str(tmp_path / "n.db"))
    assert got["10"][0] == 2 and got["10"][2] == [["Hammering feels great", 2, "the hammering FEELS great"]]
    assert got["10"][4] == [["More metals", 2, ""]]            # a quote that isn't in the reviews is dropped
    assert go()["read"] == 0 and len(asked) == 1               # fresh for 90 days
    s.write("UPDATE game_niche SET at = 1800000001 WHERE appid = 1")
    s.now = lambda: 1_800_000_100
    assert go()["read"] == 1 and go()["read"] == 0             # its games were sorted again: read once more


def test_pause_and_a_slow_steam_stop_it(setup):
    s, steam = setup
    s.ask = lambda *a: pytest.fail("asked Claude")
    http = FakeHttp({1: Throttled(429, "steam"), 2: []})
    assert voices.run(s, steam, http=http, sleep=lambda _: None, guard=lambda: ({"paused": True}, 20.0, None, None))["read"] == 0
    assert http.asked == []
    assert voices.run(s, steam, http=http, sleep=lambda _: None, guard=lambda: ({}, 20.0, None, None))["read"] == 0
    assert http.asked == [1]


def test_creators_covering_most_games_come_first(tmp_path):
    path = str(tmp_path / "c.db")
    db = sqlite3.connect(path)
    db.execute("CREATE TABLE youtube_videos (video_id, appid, channel_id, views)")
    db.execute("CREATE TABLE youtube_channels (channel_id, title, subscribers, gone)")
    db.executemany("INSERT INTO youtube_videos VALUES (?,?,?,?)",
                   [("b", 1, "big", 9000), ("f0", 1, "fan", None), ("f1", 1, "fan", 10), ("f2", 2, "fan", 20), ("l", 1, "left", 5), ("f7", 7, "fan", 1)])
    db.executemany("INSERT INTO youtube_channels VALUES (?,?,?,?)", [("big", "Big", 100, 0), ("fan", "Fan", 5, None), ("left", "Left", 5, 1)])
    db.commit()
    assert voices.creators_for_market(path, {1: [10], 2: [10]}) == {"10": [["fan", "Fan", 5, 2, 30, "f2"], ["big", "Big", 100, 1, 9000, "b"]]}
    assert voices.creators_for_market("", {}) == {} and voices.for_market("/nope") == {}
