"""Before and after launch: five questions a small studio asks, answered from the market data.

1. leadTime   How long before launch was the game set up on Steam? (app id as a clock)
2. demos      A demo or not, and how long before launch?
3. saleLift   How much does a Steam sale lift reviews, by discount? (daily history)
4. languages  Which extra languages go with doing better, against games like it without them?
5. deck       Steam Deck status, and what changes when a game gets its rating (daily history).

Most compare paid games of the last three full years that are at least a year old: a "top earner" is in
the top 20% of its release year by estimated revenue (as market.launch_weeks). Bigger games do more of
everything, so each comparison is made within groups of games alike in full price and number of
languages ("matched"), and the gap shown is the average of the gaps inside those groups. What is left
can still be quality no number here sees: these are hints, said as hints.
"""

from __future__ import annotations

import datetime
import sqlite3
import time
from collections import defaultdict
from typing import Any, Callable, Iterable

DAY = 86400
EPOCH_ORDINAL = 719163
YEARS = 3
MIN_AGE = 365
TOP = 0.2
PRICE_BANDS = (400, 800, 1500)          # cents: under $4, $4-7.99, $8-14.99, $15 and up
LANG_BANDS = (1, 4, 9)                  # languages: 1, 2-4, 5-9, 10+
MIN_N = 40                              # fewest games for a share to be shown


def _band(value: float | None, edges: Iterable[float]) -> int | None:
    if value is None:
        return None
    for i, edge in enumerate(edges):
        if value < edge or (edges is LANG_BANDS and value <= edge):
            return i
    return len(tuple(edges))


def price_band(cents: int | None) -> int | None:
    return _band(cents, PRICE_BANDS)


def lang_band(n: int | None) -> int | None:
    return _band(n, LANG_BANDS)


def counted(games: list, today: int) -> list[tuple[Any, bool]]:
    """(game, top earner?) for paid games of the last YEARS full years, at least MIN_AGE days old."""
    this_year = time.gmtime(today * DAY).tm_year
    years = set(range(this_year - YEARS, this_year))
    by_year: dict[int, list] = defaultdict(list)
    for g in games:
        if g.is_free or g.release_day is None or g.rev is None or g.release_day > today - MIN_AGE:
            continue
        y = time.gmtime(g.release_day * DAY).tm_year
        if y in years:
            by_year[y].append(g)
    out = []
    for gs in by_year.values():
        revs = sorted((g.rev for g in gs), reverse=True)
        cut = revs[max(0, int(len(revs) * TOP) - 1)] if revs else 0
        out += [(g, g.rev >= cut and g.rev > 0) for g in gs]
    return out


def same_developer(items: Iterable[tuple[Any, Any, float]]) -> dict[Any, dict[str, Any]]:
    """The same-developer check: (developer, group, revenue) per game. Among developers with games in
    two or more groups, each game's log revenue against its developer's own average, per group: x is
    what a group's games made as a multiple of that developer's usual (1.0 = no difference), pm the
    95% margin (+-, as a share). Takes out WHO picks a group, which the raw gaps can't."""
    import math
    by: dict[Any, list[tuple[Any, float]]] = defaultdict(list)
    for dev, k, rev in items:
        if dev and k is not None and rev is not None:
            by[dev].append((k, math.log1p(rev)))
    diffs: dict[Any, list[float]] = defaultdict(list)
    for v in by.values():
        if len({k for k, _ in v}) < 2:
            continue
        m = sum(r for _, r in v) / len(v)
        for k, r in v:
            diffs[k].append(r - m)
    out = {}
    for k, a in diffs.items():
        if len(a) < MIN_N:
            continue
        d = sum(a) / len(a)
        se = (sum((x - d) ** 2 for x in a) / (len(a) - 1) / len(a)) ** 0.5
        out[k] = {"x": round(math.exp(d), 2), "pm": round(math.exp(2 * se) - 1, 2), "n": len(a)}
    return out


def compare(rows: list[tuple[Any, bool]], group: Callable[[Any], Any], stratum: Callable[[Any], Any],
            groups: list, base: Any) -> list[dict[str, Any]]:
    """Per group: games, the share of top earners, and the matched gap against `base` (the average, over
    strata holding both, of the group's share minus the base's, weighted by the group's games there)."""
    cells: dict[Any, dict[Any, list[int]]] = defaultdict(lambda: defaultdict(lambda: [0, 0]))
    totals: dict[Any, list[int]] = defaultdict(lambda: [0, 0])
    revs: dict[Any, list[float]] = defaultdict(list)
    for g, top in rows:
        k = group(g)
        if k is None:
            continue
        s = stratum(g)
        totals[k][0] += 1
        totals[k][1] += top
        if getattr(g, "rev", None) is not None:
            revs[k].append(g.rev)
        if s is not None:
            cells[k][s][0] += 1
            cells[k][s][1] += top
    same = same_developer(((g.developers[0] if getattr(g, "developers", None) else None), group(g), getattr(g, "rev", None))
                          for g, _ in rows)
    out = []
    for k in groups:
        n, t = totals[k]
        gap = times = None
        if k != base and n:
            num = den = bnum = 0.0
            for s, (n1, t1) in cells[k].items():
                n0, t0 = cells[base].get(s, (0, 0))
                if n0 >= 5 and n1:
                    num += n1 * (t1 / n1 - t0 / n0)
                    bnum += n1 * t0 / n0
                    den += n1
            if den >= MIN_N:
                gap = round(num / den, 3)
                # how many times as likely as alike base games: (their share + the gap) / their share
                times = round((bnum + num) / bnum, 2) if bnum > 0 else None
        r = sorted(revs[k])
        sd = same.get(k)
        out.append({"key": k, "n": n, "share": round(t / n, 3) if n >= MIN_N else None, "gap": gap, "times": times,
                    "median": round(r[len(r) // 2]) if len(r) >= MIN_N else None,
                    "same": sd["x"] if sd else None, "samePm": sd["pm"] if sd else None})
    return out


def _alike(g) -> tuple | None:
    p, l = price_band(g.price), lang_band(g.languages)
    return None if p is None or l is None else (p, l)


# --- 1. Lead time: the app id as a clock ----------------------------------------------------------

ID_BIN = 5000


def id_clock(games: list) -> Callable[[int], int | None]:
    """App ids count up as apps are created. For each bin of ids, the earliest release among them (the
    2nd percentile, so a stray wrong date doesn't count) is about when apps there were created, and it
    only moves forward with the ids. Returns appid -> day number it was about created (None: unknown)."""
    by_bin: dict[int, list[int]] = defaultdict(list)
    for g in games:
        if g.release_day is not None:
            by_bin[g.appid // ID_BIN].append(g.release_day)
    clock: dict[int, int] = {}
    floor = None
    for b in sorted(by_bin):
        days = sorted(by_bin[b])
        if len(days) < 20:
            continue
        early = days[len(days) // 50]
        floor = early if floor is None else max(floor, early)
        clock[b] = floor
    keys = sorted(clock)

    def created(appid: int) -> int | None:
        b = appid // ID_BIN
        if b in clock:
            return clock[b]
        lower = [k for k in keys if k < b]
        return clock[lower[-1]] if lower else None
    return created


LEAD_BANDS = ((0, 14, "Under 2 weeks"), (14, 30, "2–4 weeks"), (30, 90, "1–3 months"), (90, 180, "3–6 months"), (180, 365, "6–12 months"),
              (365, 545, "12–18 months"), (545, 730, "18–24 months"), (730, 1095, "2–3 years"),
              (1095, None, "3 years or more"))
LEAD_BASE = "1–3 months"   # the base the others are held against: the usual short project


def lead_band(days: int | None) -> str | None:
    if days is None or days < 0:
        return None
    return next(lab for lo, hi, lab in LEAD_BANDS if days >= lo and (hi is None or days < hi))


def lead_time(rows: list[tuple[Any, bool]], created: Callable[[int], int | None]) -> dict[str, Any]:
    labels = [lab for _, _, lab in LEAD_BANDS]
    group = lambda g: lead_band(None if created(g.appid) is None else g.release_day - created(g.appid))
    return {"base": LEAD_BASE, "bands": compare(rows, group, _alike, labels, LEAD_BASE)}


# --- 1b. Which game of the developer's ------------------------------------------------------------------

# Each game number on its own up to the 12th, then wider steps where games get few.
NTH_BANDS = tuple((k, k, str(k)) for k in range(1, 13)) + ((13, 19, "13–19"), (20, 49, "20–49"), (50, None, "50+"))
DEV_SIZES = ((1, 1, "1 game"),) + tuple((k, k, f"{k} games") for k in range(2, 13)) + (
    (13, 19, "13–19 games"), (20, 49, "20–49 games"), (50, None, "50 or more"))


def _in(v: int, lo: int, hi: int | None) -> bool:
    return v >= lo and (hi is None or v <= hi)


def release_number(rows: list[tuple[Any, bool]], games: list) -> dict[str, Any]:
    """Which of its developer's released games each game was (by release day, first listed developer,
    free and paid), against alike first games; and how many games developers have released."""
    by_dev: dict[str, list[tuple[int, int]]] = defaultdict(list)
    earned: dict[str, float] = defaultdict(float)     # estimated revenue of all a developer's games
    for g in games:
        if g.release_day is not None and g.developers and not g.coming_soon:
            by_dev[g.developers[0]].append((g.release_day, g.appid))
            earned[g.developers[0]] += getattr(g, "rev", None) or 0
    nth: dict[int, int] = {}
    for v in by_dev.values():
        v.sort()
        for i, (_, appid) in enumerate(v):
            nth[appid] = i + 1
    labels = [lab for _, _, lab in NTH_BANDS]
    group = lambda g: next((lab for lo, hi, lab in NTH_BANDS if _in(nth.get(g.appid, 0), lo, hi)), None)
    devs = len(by_dev)
    sizes = [{"key": lab, "devs": sum(1 for v in by_dev.values() if _in(len(v), lo, hi))} for lo, hi, lab in DEV_SIZES]
    for s, (lo, hi, _) in zip(sizes, DEV_SIZES):
        s["share"] = round(s["devs"] / devs, 3) if devs else None
        tot = sorted(earned[d] for d, v in by_dev.items() if _in(len(v), lo, hi))
        s["medianEarned"] = round(tot[len(tot) // 2]) if tot else None
        s["meanEarned"] = round(sum(tot) / len(tot)) if tot else None
        # The biggest earners in the group, so a mean pulled up by a few giants shows who they are.
        s["top"] = [d for d, _ in sorted(((d, earned[d]) for d, v in by_dev.items() if _in(len(v), lo, hi)), key=lambda x: -x[1])[:3]]
    # Who kept going: of the developers who released a k-th game, the share who released a (k+1)-th.
    # Developers whose k-th game came out under a year ago are left out: they may still be on the next one.
    cut = max((d for v in by_dev.values() for d, _ in v), default=0) - 365
    kept = []
    for k in range(1, 13):
        reached = [v for v in by_dev.values() if len(v) >= k and v[k - 1][0] <= cut]
        nxt = sum(1 for v in reached if len(v) > k)
        kept.append({"k": k, "devs": len(reached), "next": round(nxt / len(reached), 3) if reached else None})
    out_kept = kept
    return {"bands": compare(rows, group, _alike, labels, labels[0]), "developers": devs, "sizes": sizes, "kept": out_kept}


# --- 2. Demos ----------------------------------------------------------------------------------------

DEMO_BANDS = ((None, None, "No demo"), (0, 30, "Under 1 month before"), (30, 60, "1–2 months before"),
              (60, 90, "2–3 months before"), (90, 180, "3–6 months before"), (180, 365, "6–12 months before"),
              (365, None, "12 months or more"))


def demo_band(has: bool | None, lead: int | None) -> str | None:
    if has is None:
        return None
    if not has:
        return "No demo"
    if lead is None or lead < 0:
        return None
    return next(lab for lo, hi, lab in DEMO_BANDS[1:] if lead >= lo and (hi is None or lead < hi))


def demo_ids(db: sqlite3.Connection) -> dict[int, int]:
    """Game appid -> its first demo's appid (the demo's id dates when it was set up)."""
    import json
    out = {}
    for appid, text in db.execute("SELECT appid, demos FROM apps WHERE type = 'game' AND demos IS NOT NULL"):
        try:
            ids = [i for i in json.loads(text) if isinstance(i, int)]
        except (ValueError, TypeError):
            continue
        if ids:
            out[appid] = min(ids)
    return out


def demos(rows: list[tuple[Any, bool]], first_demo: dict[int, int], created: Callable[[int], int | None]) -> dict[str, Any]:
    labels = [lab for _, _, lab in DEMO_BANDS]

    def group(g):
        if g.demos is None:
            return None
        d = first_demo.get(g.appid)
        c = created(d) if d else None
        return demo_band(bool(g.demos), None if c is None else g.release_day - c)
    any_demo = compare(rows, lambda g: None if g.demos is None else ("Demo" if g.demos else "No demo"), _alike,
                       ["No demo", "Demo"], "No demo")
    return {"any": any_demo, "bands": compare(rows, group, _alike, labels, labels[0])}


# Most games' review counts are fetched about once a week, on a full refresh day; in between only some
# change. So a rate is only fair between two full refresh days: those are the days far more games
# changed than usual (3x the median day).
def refresh_days(db: sqlite3.Connection) -> list[int]:
    rows = db.execute(
        "SELECT a.day, SUM(a.reviews != b.reviews) FROM app_daily a JOIN app_daily b ON b.appid = a.appid AND b.day = a.day - 1"
        " WHERE a.reviews IS NOT NULL AND b.reviews IS NOT NULL GROUP BY a.day ORDER BY a.day").fetchall()
    return full_refreshes(rows)


def full_refreshes(rows: list[tuple[int, int]]) -> list[int]:
    if not rows:
        return []
    counts = sorted(c for _, c in rows)
    usual = counts[len(counts) // 2]
    return [day for day, c in rows if c >= 3 * usual]


# --- 3. Sale lift --------------------------------------------------------------------------------------

SALE_BANDS = ((0, 0, "Not on sale"), (1, 24, "Under 25% off"), (25, 49, "25–49% off"), (50, 74, "50–74% off"),
              (75, 100, "75% off or more"))
SALE_BEFORE = 14
SALE_MIN_AGE = 60


def sale_window(per_day: list[tuple[int, int, int]]) -> tuple[int, int] | None:
    """The latest run of days with clearly more games discounted than usual (1.4x the median day)."""
    if len(per_day) < SALE_BEFORE + 3:
        return None
    shares = sorted(d / n for _, d, n in per_day if n)
    usual = shares[len(shares) // 2]
    hot = [day for day, d, n in per_day if n and d / n >= usual * 1.4]
    if not hot:
        return None
    end = hot[-1]
    start = end
    while start - 1 in hot:
        start -= 1
    return (start, end) if end - start >= 2 else None


def sale_weeks(window: tuple[int, int], refresh: list[int]) -> tuple[int, int, int] | None:
    """(before, start, end) refresh days: the stretch from the refresh at or just before the sale began to
    the first one after it ended, and the same length before that, all bounded by full refreshes."""
    s0, s1 = window
    at = [d for d in refresh if d <= s0 + 1]
    after = [d for d in refresh if d >= s1]
    if not at or not after:
        return None
    start, end = at[-1], after[0]
    prior = [d for d in refresh if d <= start - (end - start)]
    if not prior or end - start < 5:
        return None
    return prior[-1], start, end


def sale_lift(db: sqlite3.Connection, games: list, refresh: list[int] | None = None) -> dict[str, Any] | None:
    per_day = db.execute("SELECT day, SUM(discount > 0), COUNT(*) FROM app_daily GROUP BY day ORDER BY day").fetchall()
    window = sale_window(per_day)
    if not window:
        return None
    weeks = sale_weeks(window, refresh if refresh is not None else refresh_days(db))
    if not weeks:
        return None
    before, start, end = weeks
    paid = {g.appid: g for g in games if not g.is_free and g.release_day is not None and g.release_day <= start - SALE_MIN_AGE}
    s0, s1 = window
    rows = db.execute("SELECT appid, day, reviews, discount FROM app_daily WHERE day IN (?, ?, ?) OR (day BETWEEN ? AND ?)",
                      (before, start, end, s0, s1)).fetchall()
    rev: dict[int, dict[int, int]] = defaultdict(dict)
    disc: dict[int, int] = defaultdict(int)
    for appid, day, reviews, d in rows:
        if appid not in paid:
            continue
        if reviews is not None and day in (before, start, end):
            rev[appid][day] = reviews
        if s0 <= day <= s1 and d:
            disc[appid] = max(disc[appid], d)
    sums = defaultdict(lambda: [0, 0.0, 0.0])   # band -> games, reviews a day before, during
    small = defaultdict(lambda: [0, 0.0, 0.0])
    for appid, r in rev.items():
        if before not in r or start not in r or end not in r:
            continue
        b = next(lab for lo, hi, lab in SALE_BANDS if lo <= disc[appid] <= hi)
        pre = (r[start] - r[before]) / (start - before)
        dur = (r[end] - r[start]) / (end - start)
        if pre < 0 or dur < 0:
            continue
        for s in (sums, small) if paid[appid].reviews < 500 else (sums,):
            s[b][0] += 1
            s[b][1] += pre
            s[b][2] += dur

    def table(s):
        base = s["Not on sale"]
        base_lift = base[2] / base[1] if base[1] else None
        out = []
        for _, _, lab in SALE_BANDS:
            n, pre, dur = s[lab]
            lift = dur / pre if pre else None
            out.append({"key": lab, "n": n, "lift": round(lift, 2) if lift and n >= MIN_N else None,
                        "vsNone": round(lift / base_lift, 2) if lift and base_lift and n >= MIN_N else None})
        return out
    return {"start": s0, "end": s1, "measured": [before, start, end], "all": table(sums), "small": table(small)}


# --- 4. Languages -----------------------------------------------------------------------------------------

LANGS = ("Simplified Chinese", "Russian", "German", "French", "Spanish - Spain", "Japanese", "Portuguese - Brazil",
         "Korean", "Traditional Chinese", "Polish", "Italian", "Turkish", "Spanish - Latin America", "Ukrainian")


def languages(rows: list[tuple[Any, bool]]) -> dict[str, Any]:
    """Per language: games with it against games without it, matched on price and how many other
    languages they have (so 'has Japanese' isn't just 'has ten languages')."""
    english = [(g, t) for g, t in rows if g.lang_names and "English" in g.lang_names]
    out = []
    for lang in LANGS:
        def stratum(g, lang=lang):
            others = len(g.lang_names) - (lang in g.lang_names)
            p = price_band(g.price)
            return None if p is None else (p, lang_band(max(1, others)))
        res = compare(english, lambda g, lang=lang: "with" if lang in g.lang_names else "without",
                      stratum, ["without", "with"], "without")
        without, with_ = res
        out.append({"lang": lang, "n": with_["n"], "share": with_["share"], "without": without["share"], "gap": with_["gap"],
                    "times": with_["times"], "median": with_["median"], "medianWithout": without["median"]})
    out.sort(key=lambda x: -(x["gap"] if x["gap"] is not None else -1))
    return {"langs": out, "games": len(english)}


# --- 5. Steam Deck ---------------------------------------------------------------------------------------

DECK_NAMES = {0: "Not rated", 1: "Unsupported", 2: "Playable", 3: "Verified"}


DECK_MIN_AGE = 90
DECK_MIN_CHANGES = 30   # fewest rated games before the before-and-after says anything


def deck(db: sqlite3.Connection, rows: list[tuple[Any, bool]], games: list, refresh: list[int]) -> dict[str, Any]:
    # Valve rates mostly games people already play, so unrated games aren't a fair base: the rated ones
    # are compared with Unsupported.
    labels = [DECK_NAMES[k] for k in (1, 2, 3)]
    status = compare(rows, lambda g: DECK_NAMES.get(g.deck) if g.deck else None, _alike, labels, "Unsupported")
    # Before and after: games whose rating changed, reviews a day in the week before and the week after,
    # against all paid games over the same days (so a busy week doesn't look like the rating's doing).
    first_last = db.execute("SELECT MIN(day), MAX(day) FROM app_daily").fetchone()
    changes = db.execute("SELECT appid, ts, new FROM app_changes WHERE field = 'deck'").fetchall()
    released = {g.appid: g.release_day for g in games if not g.is_free and g.release_day is not None}
    after: dict[str, list[float]] = defaultdict(list)
    if first_last and first_last[0] is not None:
        wanted = {}
        for appid, ts, new in changes:
            d = int(ts) // DAY
            pre = [x for x in refresh if x <= d]
            post = [x for x in refresh if x > d]
            if (appid in released and released[appid] <= d - DECK_MIN_AGE and len(pre) >= 2 and len(post) >= 1
                    and str(new) in ("2", "3")):
                # a week of reviews before the rating and the week after, between full refreshes
                wanted[appid] = ((pre[-2], pre[-1], post[0]), DECK_NAMES[int(new)])
        if wanted:
            days = sorted({x for w, _ in wanted.values() for x in w})
            marks = ",".join("?" * len(days))
            rev = defaultdict(dict)
            for appid, day, reviews in db.execute(f"SELECT appid, day, reviews FROM app_daily WHERE day IN ({marks})", days):
                if reviews is not None:
                    rev[appid][day] = reviews
            # Steam overall: the share of all reviews gained per day, before against after, for each day.
            totals = defaultdict(int)
            for appid, r in rev.items():
                for day, v in r.items():
                    totals[day] += v
            for appid, ((a, b, c), name) in wanted.items():
                r = rev.get(appid, {})
                if a in r and b in r and c in r:
                    pre, post = (r[b] - r[a]) / (b - a), (r[c] - r[b]) / (c - b)
                    steam_pre, steam_post = (totals[b] - totals[a]) / (b - a), (totals[c] - totals[b]) / (c - b)
                    if pre > 0 and steam_pre > 0 and steam_post > 0:
                        after[name].append((post / pre) / (steam_post / steam_pre))
    change = []
    for name in ("Playable", "Verified"):
        v = sorted(after[name])
        change.append({"key": name, "n": len(v), "median": round(v[len(v) // 2], 2) if len(v) >= DECK_MIN_CHANGES else None})
    return {"status": status, "change": change}


def build(db: sqlite3.Connection, games: list, today: int) -> dict[str, Any]:
    rows = counted(games, today)
    created = id_clock(games)
    refresh = refresh_days(db)
    years = sorted({time.gmtime(g.release_day * DAY).tm_year for g, _ in rows})
    return {"years": years, "games": len(rows),
            "leadTime": lead_time(rows, created),
            "demos": demos(rows, demo_ids(db), created),
            "releaseNumber": release_number(rows, games),
            "saleLift": sale_lift(db, games, refresh),
            "languages": languages(rows),
            "deck": deck(db, rows, games, refresh)}
