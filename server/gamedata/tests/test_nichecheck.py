"""Market section 7's own games and idea checker (nichecheck.py): a fake Claude, a tiny niche list."""

from __future__ import annotations

import json
import sqlite3

import pytest

from gamedata import nichecheck
from steamdata import niches

from .harness import STEAMID, run

ADMIN = {"GAMEDATA_ADMIN_STEAMIDS": STEAMID}
BASE = "/gamedata/v1/admin/niches"


class FakeClaude:
    def __init__(self, answers):
        self.answers, self.calls = list(answers), []

    def call(self, method, path, body=None, raw=False):
        self.calls.append(body)
        return {"stop_reason": "end_turn", "model": niches.SORT_MODEL, "usage": {"input_tokens": 3000, "output_tokens": 40},
                "content": [{"type": "text", "text": json.dumps(self.answers.pop(0))}]}


@pytest.fixture
def files(tmp_path, monkeypatch):
    n = niches.Niches(str(tmp_path / "n.db"))
    n.db.execute("INSERT INTO families VALUES (1, 'cleaning sim', 'Cleaning', '', 0)")
    n.db.execute("INSERT INTO niches VALUES (10, 1, 'power-washing sim', 'Cleaning', 'wash things', 0, 'split')")
    n.db.commit()
    n.close()
    s = sqlite3.connect(tmp_path / "steam.db")
    s.executescript("CREATE TABLE tags (tagid INTEGER, name TEXT); CREATE TABLE apps (appid INTEGER, name TEXT, short_description TEXT, "
                    "tags TEXT, reviews INTEGER, coming_soon INTEGER, details_due INTEGER, type TEXT, release_ts INTEGER, demos TEXT);"
                    "INSERT INTO apps VALUES (2807130, 'Reforge Front', 'Defend the furnace.', '[]', 300, 0, 9, 'game', 0, NULL);")
    s.commit()
    s.close()
    data = tmp_path / "data"
    data.mkdir()
    monkeypatch.setenv("NICHES_DB", str(tmp_path / "n.db"))
    monkeypatch.setenv("STEAM_DB", str(tmp_path / "steam.db"))
    monkeypatch.setenv("FEEDBACK_DATA_DIR", str(data))
    monkeypatch.setenv("ANTHROPIC_API_KEY", "sk-ant-test")
    return data


def test_idea_and_my_games(tmp_path, files):
    async def steps(w):
        cookie = await w.sign_in(back="/fb-dash")
        fake = FakeClaude([{"games": [{"i": 0, "niche": "power-washing sim", "niche2": "", "family": "cleaning sim"}]},
                           {"games": [{"i": 0, "niche": "power-washing sim", "niche2": "", "family": "cleaning sim"}]}])
        w.app[nichecheck.NICHECHECK].claude = fake
        r = await w.client.post(f"{BASE}/idea", headers=w.page(cookie), json={"text": "Wash a whole city with a pressure hose."})
        assert r.status == 200, await r.text()
        out = await r.json()
        assert out["niche"]["name"] == "power-washing sim" and out["usd"] > 0
        r = await w.client.post(f"{BASE}/mine", headers=w.page(cookie), json={"appids": [2807130, 1]})
        out = await r.json()
        assert r.status == 200 and out["sortedNow"] == 1 and out["missing"] == [1]
        assert out["games"]["2807130"]["niche"]["id"] == 10
        r = await w.client.post(f"{BASE}/mine", headers=w.page(cookie), json={"appids": [2807130]})
        assert (await r.json())["sortedNow"] == 0 and len(fake.calls) == 2, "sorted once, then read"
        (files / "niches.json").write_text(json.dumps({"paused": True}))
        r = await w.client.post(f"{BASE}/idea", headers=w.page(cookie), json={"text": "Another idea about washing."})
        assert r.status == 409 and (await r.json())["error"] == "niches_paused" and len(fake.calls) == 2
        for body in ({"text": "short"}, {"text": "x" * 2000}, {"text": "fine idea here", "more": 1}):
            assert (await w.client.post(f"{BASE}/idea", headers=w.page(cookie), json=body)).status == 400
        assert (await w.client.post(f"{BASE}/mine", headers=w.page(cookie), json={"appids": []})).status == 400
        assert (await w.client.post(f"{BASE}/idea", headers=w.page(), json={"text": "no sign-in here"})).status == 401
    run(tmp_path, steps, **ADMIN)
