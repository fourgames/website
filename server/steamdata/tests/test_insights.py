from types import SimpleNamespace as NS

from steamdata import insights


def game(appid=1, price=499, languages=1, top=False, **kw):
    g = NS(appid=appid, price=price, languages=languages, is_free=False, **kw)
    return g, top


def test_release_number():
    mk = lambda appid, day, dev: NS(appid=appid, release_day=day, developers=[dev], coming_soon=False, price=499, lang_names=["English"])
    games = [mk(1, 10, "a"), mk(2, 20, "a"), mk(3, 30, "a"), mk(4, 15, "b")]
    out = insights.release_number([], games)
    assert out["developers"] == 2
    sizes = {s["key"]: s["devs"] for s in out["sizes"]}
    assert sizes["1 game"] == 1 and sizes["3 games"] == 1
    kept = {k["k"]: k for k in out["kept"]}
    assert kept[1]["devs"] == 0   # every first game is within a year of the newest here
    assert [b[2] for b in insights.NTH_BANDS][:3] == ["1", "2", "3"]


def test_bands():
    assert [insights.price_band(c) for c in (0, 399, 400, 799, 800, 1499, 1500)] == [0, 0, 1, 1, 2, 2, 3]
    assert [insights.lang_band(n) for n in (1, 2, 4, 5, 9, 10)] == [0, 1, 1, 2, 2, 3]
    assert insights.lead_band(10) == "Under 2 weeks" and insights.lead_band(20) == "2–4 weeks" and insights.lead_band(100) == "3–6 months"
    assert insights.lead_band(800) == "2–3 years" and insights.lead_band(2000) == "3 years or more"
    assert insights.lead_band(-3) is None
    assert insights.demo_band(False, None) == "No demo" and insights.demo_band(True, 200) == "6–12 months before" and insights.demo_band(True, 10) == "Under 1 month before"
    assert insights.demo_band(None, 10) is None


def test_compare_matches_within_alike_games():
    # Cheap games rarely top, dear ones often; "with" games are mostly dear. Raw shares differ a lot,
    # but within each price group "with" and "without" do the same, so the matched gap is zero.
    rows = []
    for i in range(100):
        rows.append(game(price=199, top=i < 10, kind="without"))
        rows.append(game(price=1999, top=i < 50, kind="with"))
    for i in range(20):
        rows.append(game(price=199, top=i < 2, kind="with"))
        rows.append(game(price=1999, top=i < 10, kind="without"))
    out = insights.compare(rows, lambda g: g.kind, insights._alike, ["without", "with"], "without")
    without, with_ = out
    assert with_["share"] > without["share"] + 0.2
    assert abs(with_["gap"]) < 1e-9 and with_["times"] == 1.0


def test_id_clock_moves_forward_with_ids():
    games = [NS(appid=a, release_day=d) for a, d in
             [(i, 100 + i // 1000) for i in range(0, 5000, 50)] + [(i, 50) for i in range(5000, 10000, 50)]
             + [(i, 300) for i in range(10000, 15000, 50)]]
    created = insights.id_clock(games)
    # the middle bin's early dates are older than the first bin's: the clock doesn't go back
    assert created(10) == 100 and created(6000) == 100 and created(12000) == 300
    assert created(99999) == 300


def test_refreshes_and_sale_weeks():
    rows = [(d, 30000 if d % 7 == 0 else 3000) for d in range(1, 29)]
    refresh = insights.full_refreshes(rows)
    assert refresh == [7, 14, 21, 28]
    assert insights.sale_window([(d, 50 if 15 <= d <= 20 else 10, 100) for d in range(1, 29)]) == (15, 20)
    assert insights.sale_weeks((15, 20), refresh) == (7, 14, 21)
    assert insights.sale_weeks((15, 30), refresh) is None
