import gzip
import json
from types import SimpleNamespace as G

from steamdata import experiments as X, niches


def test_compare_keeps_only_clear_differences():
    hits, others = {1, 2, 3, 4}, {5, 6, 7, 8}
    rows = {"co-op": {1, 2, 3, 5}, "same": {1, 2, 5, 6}, "one": {1}, "story": {5, 6, 7}}
    assert X.compare(rows, hits, others) == [["co-op", 3, 1, [1, 2, 3]], ["story", 0, 3, [5, 6, 7]]]
    assert X.result(rows, {1, 2}, others) == [2, 4, []]     # too few hits to compare


def test_run_never_tells_claude_which_are_hits(tmp_path):
    cols = ["appid", "reviews", "earn", "niche"]
    rows = [[a, 100 - a, 95 if a <= 3 else 40, [10]] for a in range(1, 7)] + [[9, 5, 99, [10]]]
    market = str(tmp_path / "games.json.gz")
    with gzip.open(market, "wt") as f:
        json.dump({"columns": cols, "rows": rows}, f)
    assert X.read_market(market) == {10: ([1, 2, 3], [4, 5, 6])}    # 9 has too few reviews
    s = niches.Niches(str(tmp_path / "n.db"))
    s.write("INSERT INTO niches (id, name, added, source) VALUES (10,'smith sim',0,'split')")
    http = G(get_json=lambda url, params: {"response": {"store_items": [
        {"appid": a, "screenshots": {"all_ages_screenshots": [{"filename": f"steam/apps/{a}/ss.jpg?t=1"}]}} for a in range(1, 7)]}})
    asked = {}

    def ask(what, params):
        content = asked[what] = params["messages"][0]["content"]
        if what == "pitch":
            return {"promises": []}
        order = [int(c["source"]["url"].split("/")[-2]) for c in content if c["type"] == "image"]
        return {"games": [{"i": i, "style": "pixel art" if a <= 3 else "anime", "mood": "neither"} for i, a in enumerate(order)]}
    s.ask = ask
    texts = niches.read_games_by_id
    niches.read_games_by_id = lambda db, ids: [{"appid": a, "short": f"text {a}", "long": None} for a in ids]
    try:
        go = lambda: X.run(s, "", market, 5, http=http, guard=lambda: ({}, 20.0, None, None))
        assert go()["read"] == 2 and go()["read"] == 0
    finally:
        niches.read_games_by_id = texts
    assert "hit" not in json.dumps(asked) and asked["look"][1]["source"]["url"].endswith("ss.600x338.jpg")
    got = X.for_market(str(tmp_path / "n.db"))
    shot = lambda *ids: [[a, f"steam/apps/{a}/ss.600x338.jpg"] for a in ids]
    assert got == {"look": {"10": [3, 3, [["pixel art", 3, 0, shot(1, 2, 3)], ["anime", 0, 3, shot(4, 5, 6)]]]}, "pitch": {}}


def test_after_launch_counts_the_first_90_days():
    game = lambda a, earn, day=0: G(appid=a, earn=earn, release_day=day, coming_soon=False, reviews=50)
    games = [game(1, 95), game(2, 95), game(3, 95), game(4, 10), game(5, 10), game(6, 10), game(7, 99, day=950)]
    updates = {a: [1, 1, 5, 200] if a <= 3 else [] for a in range(1, 8)}
    assert X.after_launch(games, updates, {a: [10] for a in range(1, 8)}, 1000) == {"10": [3, 3, 2, 0]}
