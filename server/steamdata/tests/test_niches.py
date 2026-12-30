"""niches.py with a fake Claude: no request leaves the machine."""

import json
import sqlite3

import pytest

from steamdata import niches


def reply(obj, usage=None):
    return {"stop_reason": "end_turn", "model": niches.SORT_MODEL, "usage": usage or {"input_tokens": 1000, "output_tokens": 100},
            "content": [{"type": "text", "text": json.dumps(obj)}]}


class FakeClaude:
    def __init__(self, answers):
        self.answers, self.calls = list(answers), []

    def call(self, method, path, body=None, raw=False):
        self.calls.append((method, path, body))
        return self.answers.pop(0)


def store_with_list(tmp_path, claude):
    s = niches.Niches(str(tmp_path / "n.db"), claude, now=lambda: 1_800_000_000)
    s.db.execute("INSERT INTO families (id, name, tag, about, added) VALUES (1, 'cleaning sim', 'Cleaning', 'clean things', 0)")
    s.db.executemany("INSERT INTO niches (id, family, name, tag, about, added, source) VALUES (?, 1, ?, 'Cleaning', '', 0, 'split')",
                     [(10, "power-washing sim"), (11, "crime-scene cleanup")])
    s.db.commit()
    return s


def game(appid, long="Wash it all."):
    return {"appid": appid, "name": f"G{appid}", "short": "Clean.", "long": long, "tags": ["Cleaning"], "reviews": 5,
            "soon": False, "hash": niches.game_hash(f"G{appid}", "Clean.", long or "")}


def test_classify_saves_niches_and_proposals(tmp_path):
    claude = FakeClaude([reply({"games": [{"i": 0, "niche": "Power-washing sim", "niche2": "› crime-scene cleanup", "family": "cleaning sim"},
                                          {"i": 1, "niche": "Car Detailing Sim", "niche2": "", "family": "Cleaning Sim"},
                                          {"i": 2, "niche": "", "niche2": "", "family": ""}]})])
    s = store_with_list(tmp_path, claude)
    games = [game(1), game(2), game(3), game(4, long=None)]
    todo = s.todo(games)
    assert [g["appid"] for g in todo] == [1, 2, 3]  # no long text yet: waits
    assert s.classify_sync(todo)["saved"] == 2
    rows = s.db.execute("SELECT appid, niche, niche2, proposed, family FROM game_niche ORDER BY appid").fetchall()
    assert rows == [(1, 10, 11, None, None), (2, None, None, "car detailing sim", 1)]
    params = claude.calls[0][2]
    assert params["model"] == "claude-haiku-5-5" and params["thinking"] == {"type": "disabled"}
    assert params["system"][0]["cache_control"]["type"] == "ephemeral" and "cleaning sim\n  › power-washing sim" in params["system"][0]["text"]
    assert "About: Wash it all." in params["messages"][0]["content"]
    # Sorted games aren't sorted again until their text changes; the unusable answer (3) is.
    assert [g["appid"] for g in s.todo(games)] == [3]
    edited = game(1, long="New text.")
    assert s.todo([edited]) == []                    # an edited store text waits
    s.now = lambda: 1_800_000_000 + 100 * 86400
    assert s.todo([edited]) == [] and s.todo([{**edited, "soon": True}])   # 90 days while coming soon
    s.now = lambda: 1_800_000_000 + 366 * 86400
    assert s.todo([edited]) == [edited] and s.todo([game(1)]) == []        # a year once released, and only if edited
    s.now = lambda: 1_800_000_000
    assert s.status()["usd_total"] == round((1000 * 0.10 + 100 * 0.50) / 1e6, 4)


def test_fold_makes_a_niche_when_enough_games_share_it(tmp_path):
    claude = FakeClaude([reply({"map": [{"proposed": "car detailing sim", "niche": "Car detailing sim", "new": True, "family": "cleaning sim", "about": "wash cars"},
                                        {"proposed": "blood mopping", "niche": "crime-scene cleanup", "new": False, "family": "", "about": ""}]})])
    s = store_with_list(tmp_path, claude)
    s.db.executemany("INSERT INTO game_niche VALUES (?, 'h', NULL, NULL, ?, 1, 'm', 0)",
                     [(a, "car detailing sim") for a in range(1, 6)] + [(9, "blood mopping")])
    s.db.commit()
    out = s.fold(min_games=4)
    assert out == {"proposed": 2, "games_mapped": 6, "new_niches": 1}
    new_id, fam = s.db.execute("SELECT id, family FROM niches WHERE name = 'car detailing sim'").fetchone()
    assert fam == 1
    assert s.db.execute("SELECT niche FROM game_niche WHERE appid = 9").fetchone()[0] == 11
    assert s.db.execute("SELECT COUNT(*) FROM game_niche WHERE niche = ?", (new_id,)).fetchone()[0] == 5


def test_batch_cost_is_half_and_market_reads_it(tmp_path):
    assert niches.cost("claude-haiku-5-5", {"input_tokens": 100_000, "output_tokens": 0}, batch=True) == 0.005
    claude = FakeClaude([{"id": "b1"}])
    s = store_with_list(tmp_path, claude)
    assert s.classify_batch([game(1), game(2)]) == {"batch": "b1", "requests": 1, "games": 2}
    assert s.todo([game(1)]) == []  # in an open batch
    s.db.execute("INSERT INTO game_niche VALUES (7, 'h', 10, NULL, NULL, NULL, 'm', 0)")
    s.db.execute("INSERT INTO game_niche VALUES (8, 'h', NULL, NULL, 'submarine salvage', 1, 'm', 0)")
    s.db.commit()
    s.close()
    per, listed = niches.load_for_market(str(tmp_path / "n.db"))
    assert per == {7: [10]} and listed["niches"]["10"][:2] == ["power-washing sim", 1] and listed["families"]["1"][0] == "cleaning sim"
    assert listed["alone"] == {8: ["submarine salvage", 1]}


def test_estimate_counts_missing_long_text():
    games = [game(1, long="x" * 1000), game(2, long=None)]
    out = niches.estimate(games, "list", long_chars=1000)
    assert out["games"] == 2 and out["with_long_text"] == 1 and out["usd_if_cached"] <= out["usd_if_not_cached"]


def test_auto_waits_for_texts_then_sends_within_the_cap(tmp_path):
    notes = []
    claude = FakeClaude([{"id": "b1"}])
    s = store_with_list(tmp_path, claude)
    games = [game(a) for a in range(1, 150)] + [dict(game(500, long=None), queued=True) for _ in range(10)]
    # Over 1% of the games still queue for their long text: nothing is sent.
    assert s.auto(games, {}, 20, notes.append)["state"] == "waiting"
    games = games[:150]
    out = s.auto(games, {}, 20, notes.append)
    assert out["state"] == "running" and out["sent"][0]["requests"] == 8 and claude.calls[0][1] == "/messages/batches"
    assert notes == []  # the steps aren't told on Discord


def test_auto_stops_when_paused_capped_or_out_of_credit(tmp_path):
    notes = []
    claude = FakeClaude([{}])
    s = store_with_list(tmp_path, claude)
    games = [game(a) for a in range(1, 150)]
    s.write("INSERT INTO batches VALUES ('b1', 0, '{}', 'sent', NULL)")
    # Paused on the dashboard: the open batch is cancelled once, nothing new is sent.
    claude.answers.append({"processing_status": "canceling"})
    out = s.auto(games, {"paused": True}, 20, notes.append)
    assert out["state"] == "stopping" and claude.calls[0][1] == "/messages/batches/b1/cancel"
    s.write("UPDATE batches SET status = 'done'")
    out = s.auto(games, {"paused": True}, 20, notes.append)
    assert out["state"] == "paused" and len(claude.calls) == 2 and notes == []  # the owner paused it themselves
    # The cap.
    s.write("INSERT INTO spend VALUES (0, 'x', 'claude-haiku-5-5', 0, 0, 0, 0, 0, 20.0)")
    assert s.auto(games, {}, 20, notes.append)["state"] == "capped"
    s.auto(games, {}, 20, notes.append)
    assert len(notes) == 1 and "$20.00 limit" in notes[0] and "m=niches" in notes[0]  # told once, with a link
    # The credit guard: the dashboard's billing says paused, or too little free credit is left.
    assert s.auto(games, {}, 50, notes.append, billing={"paused": "free credit used up"})["state"] == "credit"
    billing = {"at": 10, "free": {"left": 0.5, "until": 2_000_000_000}, "own": {"left": 4}}
    assert s.auto(games, {}, 50, notes.append, billing=billing, credit={"onlyFree": True})["state"] == "credit"
    # With own credit allowed there's room again ($4.50 - $1 margin): it sends what fits.
    claude.answers.append({"id": "b2"})
    out = s.auto(games, {}, 50, notes.append, billing=billing, credit={"onlyFree": False})
    assert out["state"] == "running" and len(notes) == 1  # the credit guard is told by feedback/billing.py


def test_auto_sends_only_what_fits_under_the_cap(tmp_path):
    claude = FakeClaude([{"id": "b1"}])
    s = store_with_list(tmp_path, claude)
    games = [game(a, long="x" * 2000) for a in range(1, 2001)]
    per_game = niches.estimate(games, s.list_text())["usd_if_not_cached"] / 2000
    out = s.auto(games, {}, 100 * per_game + 0.0001, lambda t: None)
    assert 95 <= out["sent"][0]["games"] <= 105  # what fits, priced per game as if nothing were cached


def test_auto_collects_and_folds(tmp_path):
    notes = []
    result = json.dumps({"custom_id": "c0", "result": {"type": "succeeded", "message": reply(
        {"games": [{"i": 0, "niche": "power-washing sim", "niche2": "", "family": ""}]})}})
    claude = FakeClaude([{"processing_status": "ended", "results_url": "https://x/results"}, result.encode(),
                         reply({"map": []})])
    s = store_with_list(tmp_path, claude)
    s.write("INSERT INTO batches VALUES ('b1', 0, ?, 'sent', NULL)", (json.dumps({"c0": [[1, "h"]]}),))
    s.write("INSERT INTO game_niche VALUES (9, 'h', NULL, NULL, 'odd one', NULL, 'm', 0)")
    out = s.auto([game(1)], {}, 20, notes.append)
    assert out["collected"][0]["saved"] == 1 and "fold" in out
    assert notes == []


def test_status_file(tmp_path):
    import gzip
    s = store_with_list(tmp_path, FakeClaude([]))
    niches.write_status(str(tmp_path / "m"), s, {"state": "paused", "reason": "r"}, {"paused": True}, 20, 5.5)
    body = json.load(gzip.open(tmp_path / "m" / "niches-status.json.gz", "rt"))
    assert body["state"] == "paused" and body["paused"] and body["cap"] == 20 and body["creditRoom"] == 5.5


# --- The owner's games and the idea checker (gamedata/nichecheck.py) ---------------------------

def test_sort_own_sorts_only_new_games_and_obeys_the_stop(tmp_path):
    claude = FakeClaude([reply({"games": [{"i": 0, "niche": "crime-scene cleanup", "niche2": "", "family": "cleaning sim"}]})])
    s = store_with_list(tmp_path, claude)
    s.db.execute("INSERT INTO game_niche VALUES (1, ?, 10, NULL, NULL, NULL, 'm', 0)", (game(1)["hash"],))
    s.db.commit()
    stopped = s.sort_own([game(1), game(2)], ("paused", "Paused on the dashboard."))
    assert stopped["sortedNow"] == 0 and stopped["stopped"] == "Paused on the dashboard." and not claude.calls
    assert stopped["games"]["1"]["niche"]["name"] == "power-washing sim" and "niche" not in stopped["games"]["2"]
    out = s.sort_own([game(1), game(2)], None)
    assert out["sortedNow"] == 1 and len(claude.calls) == 1, "only the unsorted game is sent"
    assert "G2" in claude.calls[0][2]["messages"][0]["content"] and "G1" not in claude.calls[0][2]["messages"][0]["content"]
    assert out["games"]["2"]["niche"] == {"id": 11, "name": "crime-scene cleanup", "about": "", "family": 1, "familyName": "cleaning sim"}
    assert "hash" not in out["games"]["2"] and out["usd"] > 0


def test_idea_uses_the_classify_prompt_and_counts_the_spend(tmp_path):
    claude = FakeClaude([reply({"games": [{"i": 0, "niche": "Power-washing sim", "niche2": "power-washing sim", "family": "cleaning sim"}]}),
                         reply({"games": [{"i": 0, "niche": "Graffiti removal", "niche2": "", "family": "Cleaning Sim"}]})])
    s = store_with_list(tmp_path, claude)
    out = s.idea("You wash graffiti off a city at night.", None)
    body = claude.calls[0][2]
    assert body["system"][0]["text"].startswith(niches.CLASSIFY_INTRO) and "› power-washing sim" in body["system"][0]["text"]
    assert "wash graffiti" in body["messages"][0]["content"]
    assert out["niche"]["name"] == "power-washing sim" and out["niche2"] is None and out["proposed"] is None
    assert s.spent() == out["usd"] > 0 and s.ideas_today() == 1
    out = s.idea("Graffiti removal with a pressure hose.", None)
    assert out["niche"] is None and out["proposed"] == "graffiti removal" and out["proposedFamily"] == "cleaning sim"
    assert not s.db.execute("SELECT COUNT(*) FROM game_niche").fetchone()[0], "an idea isn't kept as a game"
    try:
        s.idea("anything at all", ("capped", "Stopped at the cap."))
        assert False
    except niches.ClaudeError as error:
        assert "cap" in str(error)


def test_read_games_by_id(tmp_path):
    db = sqlite3.connect(tmp_path / "steam.db")
    db.executescript("CREATE TABLE tags (tagid INTEGER, name TEXT); CREATE TABLE apps (appid INTEGER, name TEXT, short_description TEXT, "
                     "tags TEXT, reviews INTEGER, coming_soon INTEGER, details_due INTEGER, type TEXT, release_ts INTEGER, demos TEXT);"
                     "INSERT INTO tags VALUES (1, 'Cleaning'); INSERT INTO apps VALUES (5, 'Old Game', 'Wash.', '[1]', 3, 0, 9, 'game', 0, NULL);")
    db.commit()
    got = niches.read_games_by_id(str(tmp_path / "steam.db"), [5, 6])
    assert [(g["appid"], g["tags"], g["queued"]) for g in got] == [(5, ["Cleaning"], False)]


def test_guard_inputs(tmp_path):
    (tmp_path / "niches.json").write_text(json.dumps({"paused": True, "capUsd": 3}))
    (tmp_path / "index.json").write_text(json.dumps({"claudeBilling": {"free": None}}))
    control, cap, billing, credit = niches.guard_inputs(str(tmp_path))
    assert control["paused"] and cap == 3.0 and billing == {"free": None} and credit is None


def test_long_haiku_prompts_cost_five_times_and_old_rows_are_repriced_once(tmp_path):
    short, long = {"input_tokens": 100_000, "output_tokens": 0}, {"input_tokens": 60_000, "cache_read_input_tokens": 60_000}
    assert niches.cost("claude-haiku-5-5", short, False) == pytest.approx(0.01)
    assert niches.cost("claude-haiku-5-5", long, False) == pytest.approx(5 * (0.006 + 0.0006))
    assert niches.cost("claude-sonnet-5-6", {"input_tokens": 1_000_000}, True) == pytest.approx(1.0)
    s = niches.Niches(str(tmp_path / "n.db"))
    s.write("INSERT INTO spend VALUES (1,'fold','claude-haiku-5-5',0,1000000,0,0,0,0.1)")
    s.write("INSERT INTO spend VALUES (1,'classify','claude-haiku-5-5',1,50000,0,0,0,0.0025)")
    assert s.reprice() == pytest.approx(0.4) and s.spent() == pytest.approx(0.5025)
    assert s.reprice() == 0 and s.spent() == pytest.approx(0.5025)


def test_the_dashboard_picks_the_sorting_model(tmp_path):
    s = niches.Niches(str(tmp_path / "n.db"))
    g = {"appid": 1, "name": "A", "tags": [], "short": "x", "long": None, "hash": "h"}
    assert s.classify_params([g])["thinking"] == {"type": "disabled"}
    assert s.use_model({"model": "something-else"}) == niches.SORT_MODEL
    assert s.use_model({"model": "claude-sonnet-5-6"}) == "claude-sonnet-5-6"
    params = s.classify_params([g])
    assert params["model"] == "claude-sonnet-5-6" and "thinking" not in params and params["output_config"]["effort"] == "low"
    # A batch sent before the pick is priced by the model that answered.
    assert s.answered_by({"model": "claude-haiku-5-5"}) == "claude-haiku-5-5"
    assert all(m in niches.PRICES for m in niches.SORT_MODELS)


def test_fold_takes_the_most_shared_names_first(tmp_path, monkeypatch):
    monkeypatch.setattr(niches, "FOLD_NAMES", 1)
    s = niches.Niches(str(tmp_path / "n.db"))
    for i, name in enumerate(["shared", "shared", "alone"]):
        s.write("INSERT INTO game_niche VALUES (?,'h',NULL,NULL,?,NULL,'m',1)", (i, name))
    asked = []
    s.ask = lambda what, params: asked.append(params["messages"][0]["content"]) or {"map": []}
    assert s.fold()["proposed"] == 1
    assert "shared (2" in asked[0] and "alone" not in asked[0]


def test_mix_sends_released_games_to_the_better_model_once(tmp_path):
    claude = FakeClaude([{"id": "b1"}, {"id": "b2"}])
    s = store_with_list(tmp_path, claude)
    known, small, soon, new = {**game(1), "reviews": 50}, game(2), {**game(3), "soon": True}, {**game(4), "soon": True}
    s.db.executemany("INSERT INTO game_niche VALUES (?,?,10,NULL,NULL,NULL,'claude-haiku-5-5',1)", [(g["appid"], g["hash"]) for g in (known, soon)])
    s.db.commit()
    games = [small, known, soon, new]
    assert [g["appid"] for g in s.todo(games)] == [2, 4]                # Haiku alone: only the unsorted ones
    out = s.auto(games, {"model": "mix"}, 20.0, lambda text: None)
    sent = [(c[2]["requests"][0]["params"]["model"], len(c[2]["requests"])) for c in claude.calls]
    assert out["state"] == "running" and sent == [("claude-haiku-5-5", 1), ("claude-sonnet-5-6", 1)]
    assert list(json.loads(s.db.execute("SELECT games FROM batches WHERE id = 'b2'").fetchone()[0]).values())[0][0][0] == 1   # most reviews first
    s.write("UPDATE batches SET status = 'done'")
    s.write("INSERT OR REPLACE INTO game_niche VALUES (1,?,11,NULL,NULL,NULL,'claude-sonnet-5-6',2)", (known["hash"],))
    assert [g["appid"] for g in s.todo(games)] == [2, 4]                # 1 is done for good


def test_mix_without_room_still_sorts_the_cheap_ones(tmp_path):
    claude = FakeClaude([{"id": "b1"}])
    s = store_with_list(tmp_path, claude)
    games = [{**game(a), "reviews": 50, "soon": a <= 40, "long": "Wash it all. " * 100} for a in range(1, 2041)]
    cheap = niches.estimate(games[:40], s.list_text())["usd_if_not_cached"]
    s.auto(games, {"model": "mix"}, cheap + 0.02, lambda text: None)
    assert [c[2]["requests"][0]["params"]["model"] for c in claude.calls] == ["claude-haiku-5-5"]
