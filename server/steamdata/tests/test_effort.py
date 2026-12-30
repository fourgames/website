import sqlite3

import pytest

from steamdata import effort, niches

GO = lambda: ({}, 100.0, None, None)


@pytest.fixture
def setup(tmp_path):
    steam = str(tmp_path / "steam.db")
    db = sqlite3.connect(steam)
    db.execute("CREATE TABLE apps (appid, name, type, coming_soon, reviews)")
    db.executemany("INSERT INTO apps VALUES (?,?,'game',0,?)", [(1, "A", 500), (2, "B", 90), (3, "C", None)])
    db.commit()
    s = niches.Niches(str(tmp_path / "n.db"), now=lambda: 1_800_000_000)
    s.db.executemany("INSERT INTO niches (id, name, added, source) VALUES (?,?,0,'split')", [(10, "smith sim"), (11, "mmo"), (12, "empty")])
    s.db.executemany("INSERT INTO game_niche VALUES (?,'h',?,NULL,NULL,NULL,'m',1)", [(1, 10), (2, 10), (3, 11)])
    s.db.commit()
    return s, steam


def test_rates_each_niche_once_without_its_money(setup):
    s, steam = setup
    asked = []

    def ask(what, params):
        prompt = params["messages"][0]["content"]
        asked.append(prompt)
        rows = [{"n": int(line.split(".")[0]), "months": 40 if "mmo" in line else 3, "code": 2, "art": 2, "content": 2, "online": "mmo" in line, "hard": "the  forge"}
                for line in prompt.splitlines()]
        return {"niches": rows + [{"n": 99, "months": 1, "code": 1, "art": 1, "content": 1, "online": False, "hard": ""}]}
    s.ask = ask
    assert effort.run(s, steam, guard=GO)["rated"] == 2
    assert "smith sim (such as A; B)" in asked[0] and "500" not in asked[0] and "empty" not in asked[0]
    assert effort.run(s, steam, guard=GO) == {"rated": 0, "failed": 0, "left": 0, "usd": 0.0}
    assert effort.check(s, steam, 5, guard=GO) == {"checked": 2, "typicalTimesOff": 1.0, "sameOrder": 1.0}


def test_out_of_range_answers_are_dropped_and_the_guard_stops_it(setup, tmp_path):
    s, steam = setup
    s.ask = lambda what, params: {"niches": [{"n": 1, "months": 400, "code": 2, "art": 2, "content": 2, "online": False, "hard": "x"},
                                             {"n": 2, "months": 4, "code": 9, "art": 2, "content": 2, "online": False, "hard": "x"}]}
    assert effort.run(s, steam, guard=lambda: ({"paused": True}, 100.0, None, None))["rated"] == 0
    assert effort.run(s, steam, guard=GO)["left"] == 2
    s.write("INSERT INTO effort VALUES (10, 1, 'm', 3, 2, 1, 4, 0, 'the forge')")
    assert effort.for_market(str(tmp_path / "n.db")) == {"10": [3, 2, 1, 4, 0, "the forge"]}
    assert effort.for_market(str(tmp_path / "none.db")) == {}
