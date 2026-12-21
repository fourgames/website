from steamdata import weekly

TODAY = 20000


def game(appid, age, niche=None, earn=50, reviews=100, tags=(492,), free=False, price=999):
    return {"appid": appid, "name": f"Game {appid}", "day": TODAY - age, "price": price, "reviews": reviews,
            "tags": list(tags), "free": free, "earn": earn}


def test_rising_releases_and_hits():
    games, per = [], {}
    for i in range(6):                      # niche 1: 6 out in 4 weeks, ~1 usual
        games.append(game(i, 5)); per[i] = [1]
    for i in range(13):                     # 13 in the year before: 1 per 4 weeks
        games.append(game(100 + i, 40 + i * 25)); per[100 + i] = [1]
    for i in range(3):                      # niche 2: 3 hits out 2-6 weeks, none before
        games.append(game(200 + i, 20, earn=95)); per[200 + i] = [2]
    games.append(game(300, 3)); per[300] = [3]   # a single release: not a trend
    rel, hits = weekly.trends(games, per, TODAY)
    assert [r["niche"] for r in rel] == [1]
    assert rel[0]["now"] == 6 and round(rel[0]["usual"], 2) == 1.0
    assert [r["niche"] for r in hits] == [2] and hits[0]["now"] == 3


def test_breakouts_follow_the_dashboard_rule():
    games = [game(1, 120, earn=97, reviews=9000),
             game(2, 120, earn=97, reviews=9000, tags=(19,), price=5999),  # not indie, too dear
             game(3, 60, earn=99, reviews=20000),                          # too new
             game(4, 120, earn=97, reviews=9000, free=True)]
    assert [g["appid"] for g in weekly.breakouts(games, TODAY)] == [1]


def test_message_lines_and_links():
    games = [game(i, 5) for i in range(6)] + [game(10, 120, earn=98, reviews=8000, tags=(492, 1702))]
    per = {i: [7] for i in range(6)}
    listed = {"7": ["power-washing sim", 3, "", 0], "8": ["junk clean-out", 3, "", 0]}
    text, seen = weekly.message(games, 7, per, listed, {"3": ["cleaning sim", "Cleaning"]}, [(8, "junk clean-out", 3, 5)],
                                set(), TODAY, TODAY * 86400)
    lines = text.splitlines()
    assert lines[0].startswith("**Market niches, week of")
    assert "[power-washing sim](<https://fourgames.se/fb-dash/#app=market&m=niches&v=time&g=family:3>) 6 out in 4 weeks (usually none)" in text
    assert "Breakout: [Game 10]" in text and "g=tag:1702" in text
    assert "New niches from Claude: [junk clean-out]" in text and "(5)" in text
    assert seen == {10} and len(lines) <= 10
    # Seen last week: not new again.
    text2, _ = weekly.message(games, 7, per, listed, {}, [], {10}, TODAY, TODAY * 86400)
    assert "Breakout" not in text2
