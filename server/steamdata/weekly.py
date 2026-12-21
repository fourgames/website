"""The weekly niche post: a short Discord message each Monday that sums up the dashboard's Market
section 7 ("Experimental: niches"), so a trend shows without opening the dashboard.

Four kinds of line, each linking into section 7 (fourgames.se/fb-dash/#app=market&m=niches...):
  - More releases: niches with more games out in the last 4 weeks than their usual 4 weeks (the year before).
  - More hits: niches with more hits (earn index 90+) among games out 2 to 6 weeks than usual (a game's
    earn index means something from 2 weeks out, like section 7's MIN_AGE).
  - New breakout hits: section 7's "after a hit" rule (market-niche-views.js FOLLOW): a paid indie game
    (Indie tag or at most $24.99) with earn 95+, 5,000+ reviews and 90+ days out. "New": not in last
    week's list (weekly-state.json beside niches.db).
  - New niches: niches Claude made this week from proposed names (niches.py fold).

Written from the numbers with a template: no Claude call, nothing to pay. Reads the Market's
games.json.gz (built nightly by market.py) and niches.db read-only (each game's niche straight from it,
so it's current even before the nightly build). Posts to the alerts webhook like the niche job
(DISCORD_WEBHOOK_URL in feedback.env, or NICHES_DISCORD_WEBHOOK).

  python -m steamdata.weekly --dry-run   # print the message, post nothing, keep no state
  python -m steamdata.weekly             # post it (steamdata-weekly.timer, Mondays 08:00)

Standard library only, like the rest of steamdata.
"""

from __future__ import annotations

import argparse
import gzip
import json
import os
import sqlite3
import sys
import time
import urllib.parse
from typing import Any

from . import niches as niche_store

DASHBOARD = "https://fourgames.se/fb-dash/"
HIT = 90                  # earn index 90+: a hit (market-niches.js HIT)
MIN_AGE = 14              # days out before the earn index says anything
WINDOW = 28               # "the last weeks": 4 weeks
USUAL = 364               # compared with the year before the window
FOLLOW = {"min_reviews": 5000, "min_earn": 95, "min_age": 90, "max_price": 2499}  # market-niche-views.js FOLLOW
INDIE = 492
GENERIC = {492, 4182, 19, 597, 21}  # Indie, Singleplayer, Action, Casual, Adventure (market-niche-views.js)
RULES = {"releases": {"min": 4, "lift": 1.5}, "hits": {"min": 2, "lift": 2.0}}
MOST = {"releases": 3, "hits": 3, "breakouts": 2}
STATE_FILE = "weekly-state.json"


def link(view: str, group: str = "all") -> str:
    """A link that opens Market section 7 in one view (table, time, after...) and group (all,
    family:<id>, tag:<id>); dashboard.js / market-merged.js read it from the address."""
    return DASHBOARD + "#" + urllib.parse.urlencode({"app": "market", "m": "niches", "v": view, "g": group}, safe=":")


def md(name: str, url: str) -> str:
    """A Discord link with its preview turned off (<url>); brackets in the name would break it."""
    clean = name.replace("[", "(").replace("]", ")").replace("*", "").replace("_", " ")
    return f"[{clean}](<{url}>)"


def load_games(path: str) -> tuple[list[dict], int]:
    with gzip.open(path, "rt") as f:
        d = json.load(f)
    c = {n: i for i, n in enumerate(d["columns"])}
    free = (d.get("flags") or {}).get("free", 32)
    games = [{"appid": r[c["appid"]], "name": r[c["name"]], "day": r[c["day"]], "price": r[c["price"]],
              "reviews": r[c["reviews"]] or 0, "tags": r[c["tags"]] or [], "free": bool((r[c["flags"]] or 0) & free),
              "earn": r[c["earn"]]} for r in d["rows"]]
    return games, len(d["rows"])


def load_niches(path: str, since: float) -> tuple[dict[int, list[int]], dict[str, list], dict[str, list], list[tuple]]:
    """({appid: [niche ids]}, niches {id: [name, family, about, added]}, families {id: [name, tag]},
    [(id, name, family, games)] made by fold since `since`)."""
    got = niche_store.load_for_market(path)
    if not got:
        return {}, {}, {}, []
    per, listed = got
    fresh: list[tuple] = []
    db = sqlite3.connect(f"file:{path}?mode=ro", uri=True)
    try:
        fresh = db.execute("SELECT n.id, n.name, n.family, (SELECT COUNT(*) FROM game_niche g WHERE g.niche = n.id OR g.niche2 = n.id) "
                           "FROM niches n WHERE n.source = 'fold' AND n.added >= ? ORDER BY 4 DESC", (int(since),)).fetchall()
    finally:
        db.close()
    return per, listed["niches"], listed["families"], fresh


def trends(games: list[dict], per: dict[int, list[int]], today: int) -> tuple[list[dict], list[dict]]:
    """Niches with more releases (out 0-27 days) and more hits (out 14-41 days) than their usual 4 weeks
    over the year before. Counted among sorted games, so a half-sorted set compares like with like."""
    rel: dict[int, list[float]] = {}
    hit: dict[int, list[float]] = {}
    for g in games:
        ids = per.get(g["appid"])
        if not ids:
            continue
        age = today - g["day"]
        for n in ids:
            if age < WINDOW:
                rel.setdefault(n, [0, 0])[0] += 1
            elif age < WINDOW + USUAL:
                rel.setdefault(n, [0, 0])[1] += 1
            if g["free"] or g["earn"] is None or g["earn"] < HIT or age < MIN_AGE:
                continue
            if age < MIN_AGE + WINDOW:
                hit.setdefault(n, [0, 0])[0] += 1
            elif age < MIN_AGE + WINDOW + USUAL:
                hit.setdefault(n, [0, 0])[1] += 1

    def rising(counts: dict[int, list[float]], rule: dict) -> list[dict]:
        out = []
        for n, (now, before) in counts.items():
            usual = before * WINDOW / USUAL
            if now >= rule["min"] and now >= rule["lift"] * usual + 1:
                out.append({"niche": n, "now": int(now), "usual": usual})
        return sorted(out, key=lambda r: (-(r["now"] - r["usual"]), -r["now"]))
    return rising(rel, RULES["releases"]), rising(hit, RULES["hits"])


def breakouts(games: list[dict], today: int) -> list[dict]:
    o = FOLLOW
    out = [g for g in games if not g["free"] and g["earn"] is not None and g["earn"] >= o["min_earn"]
           and g["reviews"] >= o["min_reviews"] and today - g["day"] >= o["min_age"]
           and (INDIE in g["tags"] or (g["price"] is not None and g["price"] <= o["max_price"]))]
    return sorted(out, key=lambda g: -g["reviews"])


def usual_words(x: float) -> str:
    return "none" if x < 0.25 else f"~{x:.1f}" if x < 3 else f"~{round(x)}"


def message(games: list[dict], total: int, per: dict, listed: dict, families: dict, fresh: list[tuple],
            known: set[int] | None, today: int, now: float) -> tuple[str, set[int]]:
    """The post, and the breakout hits seen now (for next week's state)."""
    def niche_link(n: int) -> str:
        name, fam = (listed.get(str(n)) or [f"niche {n}", None])[:2]
        return md(name, link("time", f"family:{fam}" if fam is not None else "all"))

    rel, hits = trends(games, per, today)
    hits_now = breakouts(games, today)
    seen = {g["appid"] for g in hits_now}
    # First week (no state yet): only the ones that just passed 90 days out count as new.
    new = [g for g in hits_now if (g["appid"] not in known if known is not None else today - g["day"] < FOLLOW["min_age"] + 7)]
    sorted_n = sum(1 for g in games if per.get(g["appid"]))
    date = time.strftime("%-d %b", time.gmtime(now))
    head = f"**Market niches, week of {date}** · {md('section 7', link('table'))}"
    if total and sorted_n / total < 0.5:
        share = "under 1%" if sorted_n / total < 0.01 else f"{sorted_n / total:.0%}"
        head += f" · only {share} of games sorted so far, so thin"
    lines = [head]
    for r in rel[:MOST["releases"]]:
        lines.append(f"↑ Releases: {niche_link(r['niche'])} {r['now']} out in 4 weeks (usually {usual_words(r['usual'])})")
    for r in hits[:MOST["hits"]]:
        lines.append(f"★ Hits: {niche_link(r['niche'])} {r['now']} hits among games out 2–6 weeks (usually {usual_words(r['usual'])})")
    for g in new[:MOST["breakouts"]]:
        tag = next((t for t in g["tags"] if t not in GENERIC), None)
        months = (today - g["day"]) // 30
        where = md("after a hit", link("after", f"tag:{tag}" if tag is not None else "all"))
        lines.append(f"⚡ Breakout: [{g['name']}](<https://store.steampowered.com/app/{g['appid']}/>) earn {g['earn']}, "
                     f"{g['reviews']:,} reviews, {months} months out · {where}")
    if len(new) > MOST["breakouts"]:
        lines.append(f"   and {len(new) - MOST['breakouts']} more breakout hits · {md('after a hit', link('after'))}")
    if fresh:
        shown = ", ".join(f"{md(name, link('table', f'family:{fam}' if fam is not None else 'all'))} ({n})" for _, name, fam, n in fresh[:3])
        more = f" and {len(fresh) - 3} more" if len(fresh) > 3 else ""
        lines.append(f"✚ New niches from Claude: {shown}{more}")
    if len(lines) == 1:
        lines.append("Nothing stood out this week.")
    return "\n".join(lines), seen


def post(webhook: str, text: str) -> None:
    import urllib.request
    body = json.dumps({"username": "Market niches", "content": text[:1990], "flags": 4,  # 4: no link previews
                       "allowed_mentions": {"parse": []}}).encode()
    req = urllib.request.Request(webhook, data=body, method="POST",
                                 headers={"Content-Type": "application/json", "User-Agent": "FourGamesSteamData/1.0"})
    with urllib.request.urlopen(req, timeout=20) as r:
        r.read()


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="python -m steamdata.weekly", description="The weekly niche post for Discord.")
    parser.add_argument("--dry-run", action="store_true", help="print the message; post nothing, keep no state")
    args = parser.parse_args(argv)
    now = time.time()
    today = int(now // 86400)
    market = os.environ.get("MARKET_DIR", "").strip() or niche_store.DEFAULT_MARKET_DIR
    path = os.environ.get("NICHES_DB", "").strip() or niche_store.DEFAULT_NICHES_DB
    state_path = os.path.join(os.path.dirname(path), STATE_FILE)
    games, total = load_games(os.path.join(market, "games.json.gz"))
    per, listed, families, fresh = load_niches(path, now - 7 * 86400)
    state = niche_store.read_json(state_path)
    known = set(state["breakouts"]) if isinstance(state, dict) and isinstance(state.get("breakouts"), list) else None
    text, seen = message(games, total, per, listed, families, fresh, known, today, now)
    print(text)
    if args.dry_run:
        return 0
    hook = os.environ.get("NICHES_DISCORD_WEBHOOK", "").strip() or os.environ.get("DISCORD_WEBHOOK_URL", "").strip()
    if not hook:
        print("no webhook (DISCORD_WEBHOOK_URL): not posted", file=sys.stderr)
        return 1
    post(hook, text)
    tmp = state_path + ".tmp"
    with open(tmp, "w") as f:
        json.dump({"at": int(now), "breakouts": sorted(seen)}, f)
    os.replace(tmp, state_path)
    return 0


if __name__ == "__main__":
    sys.exit(main())
