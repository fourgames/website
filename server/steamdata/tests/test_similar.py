"""Similar games: close to a niche by theme, not by format, and never the niche's own games."""

import sqlite3

from steamdata import similar

LISTED = {"1": ["blacksmith crafting sim", 9, "Forge and smelt weapons at an anvil."], "2": ["cat cafe sim", 9, "Serve coffee to cats."]}


def docs(skip=None):
    out = [(i, f"Smith {i}", "blacksmith crafting sim", "Work the forge as a blacksmith.", "Smelt ore, use the anvil.", [1]) for i in range(1, 5)]
    out += [(i, f"Cafe {i}", "cat cafe sim", "Serve coffee to cats.", "A cafe with cats.", [2]) for i in range(5, 9)]
    out += [(50, "ForgeTax", "first-person forging roguelite", "Smelt and forge blades at the anvil to pay the tribute.", "", []),
            (51, "Truck Sim", "truck driving sim", "A crafting sim about trucks.", "Drive far.", []),
            (52, "Tower", "tower defense", "Defend the tower.", "One level has a forge and an anvil.", []),
            (53, "Unknown Forge", "forge and smelt game", "Forge at the anvil.", "", [])]
    out += [(i, f"Filler {i}", f"thing{i % 7}kind", f"About subject{i % 5}x.", "", []) for i in range(100, 140)]
    return [(*d, d[0] != skip) for d in out]


def similar_to(earn, skip=None):
    return similar.rank(similar.pools(docs(skip), LISTED), earn)


def test_theme_beats_format_and_only_known_games_count():
    earn = {a: 50.0 for a in range(1, 200)} | {50: 98.0}
    del earn[53]
    near = similar_to(earn)
    assert near["1"] == [50]          # not its own games, not another "crafting sim", not a passing mention, not an unjudged one
    assert 50 not in near.get("2", [])


def test_known_games_come_first():
    earn = {a: 50.0 for a in range(1, 200)} | {50: 98.0, 53: 20.0}
    assert similar_to(earn)["1"] == [50, 53]


def test_a_format_in_the_niche_name_counts_more(monkeypatch):
    monkeypatch.setattr(similar, "FLOOR", 0)      # the order, not who gets in
    listed = {"1": ["idle dungeon crawler", 9, "Heroes descend a dungeon."]}
    games = [(i, f"Hall {i}", "idle dungeon crawler", "An idle dungeon.", "", [1], True) for i in range(1, 5)]
    games += [(50, "Loot", "idle dungeon looter", "Idle loot.", "", [], True), (51, "Delve", "dungeon epic", "Heroes descend in a dungeon.", "", [], True)]
    games += [(i, f"Filler {i}", f"thing{i % 7}kind", "", "", [], True) for i in range(100, 160)]
    assert similar.rank(similar.pools(games, listed), {50: 88.0, 51: 99.0})["1"] == [50, 51]   # on a quarter, the better known one would lead


def test_big_free_or_coming_games_are_not_suggested():
    earn = {a: 50.0 for a in range(1, 200)}
    assert similar_to(earn, skip=50)["1"] == [53]


def test_stem():
    assert {similar.stem(w) for w in ("forge", "forged", "forging", "forges")} == {"forg"}
    assert similar.stem("blacksmithing") == similar.stem("blacksmiths") == "blacksmith"


def test_reads_both_databases(tmp_path):
    steam, niches = str(tmp_path / "steam.db"), str(tmp_path / "niches.db")
    with sqlite3.connect(steam) as db:
        db.executescript("""CREATE TABLE apps (appid INTEGER, name TEXT, short_description TEXT, reviews INTEGER, coming_soon INTEGER,
                is_free INTEGER, price INTEGER, price_original INTEGER, tags TEXT);
            CREATE TABLE app_text (appid INTEGER, about TEXT);
            INSERT INTO apps VALUES (1, 'A', 'short', 10, 0, 0, 1999, 3999, '[1]'), (2, 'B', NULL, 9, 0, 0, 999, NULL, '[]'),
                (3, 'C', NULL, 99, 0, 0, 3999, NULL, '[492]');
            INSERT INTO app_text VALUES (1, '<b>bold</b> text');""")
    with sqlite3.connect(niches) as db:
        db.executescript("""CREATE TABLE game_niche (appid INTEGER, niche INTEGER, niche2 INTEGER, proposed TEXT);
            INSERT INTO game_niche VALUES (1, 1, 2, NULL), (2, 1, NULL, NULL), (3, NULL, NULL, 'odd one');""")
    got = {d[0]: d for d in similar.read_docs(steam, niches, LISTED)}
    assert sorted(got) == [1, 3]      # 2 has too few reviews
    assert got[1][2] == "blacksmith crafting sim cat cafe sim" and "<b>" not in got[1][4] and got[1][5] == [1, 2]
    assert got[3][2] == "odd one" and got[3][5] == []
    assert not got[1][6] and got[3][6]      # on sale below $25 isn't small; Indie is
