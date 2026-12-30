"""Games close to a niche that Claude filed elsewhere, for Market section 7's "Similar games".

A niche holds only the games Claude put in it, so a forging roguelite is missing from "blacksmith crafting
sim". This finds such games from the words in the store text, with no Claude call: a niche's theme is the
words most of its games share and few other games use (forge, blacksmith, smelt), and a game is close when
its name, Claude's own words for it or its short description carry them. Words for the format (roguelite,
co-op, tycoon) count a quarter, since every theme has those, but more when the niche is named for one: an
idle dungeon crawler is closer to other idle games than to any dungeon game.

The market build runs it nightly, as a process of its own before it loads its games (python -m
steamdata.similar steam.db niches.db), so the memory both need is never in use at once: the build's unit
has a 600 MB cap. The words are kept as packed numbers, so 35,000 games take some 100 MB.
"""

from __future__ import annotations

import json
import math
import re
import sqlite3
import subprocess
import sys
from array import array
from collections import Counter, defaultdict
from typing import Any, Iterable, Iterator

from . import niches as niche_store

MIN_REVIEWS = 10      # games with fewer reviews are nobody's idea of a similar game
ABOUT_CHARS = 1500    # of the long description
KEEP = 16             # games per niche in games.json
POOL = 60             # the closest ones, of which the best known are kept
INDIE = 492           # the Indie user tag
SMALL_PRICE = 2499    # cents; with INDIE: the games section 7 judges, as is_small() in market.py
TIMEOUT = 300         # seconds
SHARE = 0.3           # a theme word is in at least this share of the niche's games
THEME = 12            # words in a theme
CORE = 4              # the strongest of them: a similar game must have one outside its long description
FLOOR = 0.4           # at least this much of what the niche's own middle game scores
FORMAT_WEIGHT = 0.25
NAMED_FORMAT_WEIGHT = 0.6   # in the niche's own name; for the order only, not for who is close enough
LONG, SHORT, NAMED = 1, 2, 3                       # where a word was found
WORTH = {LONG: 0.2, SHORT: 0.5, NAMED: 1.0}

WORD = re.compile(r"[a-z][a-z0-9]{2,}")
STOP = frozenset("""the and you your with for that this from are can will have has into all not but its their they them our out
one more each every game games play player players new also where when what who how there these those than then through about
other some any only own make making get steam features feature experience world she his her him was were been would could while
even does""".split())
FORMAT_WORDS = """sim simulator simulation roguelite roguelike rpg jrpg crpg arpg idle clicker incremental coop online multiplayer
singleplayer management manager manage tycoon action adventure strategy puzzle first third person shooter fps rts turn based card
deck deckbuilder deckbuilding builder building build visual novel story interactive fiction casual cozy sandbox open survival
crafting craft arcade platformer hack slash top down side scrolling pixel retro party local battle battler combat fight fantasy
medieval realistic physics auto automatic multiple various unique different unlock upgrade collect explore create discover choose
choice customers business shop sell run level enemies skill skills weapon weapons items resources quest quests hero character
characters life mode modes style single general mechanics hybrid light lite like"""


def stem(w: str) -> str:
    """Rough on purpose: forge, forged and forging become one word."""
    for end in ("smithing", "smiths", "smithy"):
        if w.endswith(end):
            return w[:-len(end)] + "smith"
    for end in ("ings", "ing", "ers", "er", "ies", "es", "ed", "s", "e"):
        if w.endswith(end) and len(w) - len(end) >= 4:
            w = w[:-len(end)]
            break
    if len(w) > 4 and w[-1] == w[-2]:
        w = w[:-1]
    return w[:-1] if len(w) > 4 and w[-1] in "yi" else w


FORMAT = frozenset(stem(w) for w in FORMAT_WORDS.split())


def words(text: str | None) -> set[str]:
    return {stem(w) for w in WORD.findall((text or "").lower()) if w not in STOP}


Doc = tuple[int, str, str, str, str, list[int], bool]


def pools(docs: Iterable[Doc], listed: dict[str, list]) -> dict[str, list[tuple[float, int]]]:
    """{niche id: [(closeness, appid), ...]}, closest first. docs: (appid, name, Claude's words for it,
    short, long, its niches, whether it may be suggested). listed: {id: [name, family, about, ...]}."""
    vocab: dict[str, int] = {}
    seen: Counter[int] = Counter()
    packed: dict[int, array] = {}
    members: dict[str, list[int]] = defaultdict(list)
    can: set[int] = set()
    for appid, name, named, short, long, niches, may in docs:
        if may:
            can.add(appid)
        at: dict[str, int] = {}
        for text, place in ((long[:ABOUT_CHARS] if long else "", LONG), (short, SHORT), (name, SHORT), (named, NAMED)):
            for w in words(text):
                at[w] = max(place, at.get(w, 0))
        ids = {vocab.setdefault(w, len(vocab)): place for w, place in at.items()}
        seen.update(ids.keys())
        packed[appid] = array("I", (i << 2 | place for i, place in ids.items()))
        for n in niches:
            members[str(n)].append(appid)
    total = len(packed)
    # Words in a handful of games are names and typos; words in a fifth of them say nothing.
    idf = {i: math.log(total / c) for i, c in seen.items() if 3 <= c <= max(3, total * 0.2)}
    plain = {vocab[w] for w in FORMAT if w in vocab}
    theme_of: dict[int, list[tuple[str, float, float, bool]]] = defaultdict(list)   # word → (niche, weight, weight for the order, core)
    for n, games in members.items():
        if n not in listed or len(games) < 2:
            continue
        count = Counter(i for a in games for i in (p >> 2 for p in packed[a]) if i in idf)
        in_name = {vocab[w] for w in words(listed[n][0]) if w in vocab}
        in_about = {vocab[w] for w in words(listed[n][2]) if w in vocab}
        weight, order = {}, {}
        for i in set(count) | {i for i in in_name | in_about if i in idf}:
            if (count[i] >= 2 and count[i] >= SHARE * len(games)) or i in in_name or i in in_about:
                w = idf[i] * (count[i] / len(games) + 0.5 * (i in in_name) + 0.25 * (i in in_about))
                weight[i] = w * (FORMAT_WEIGHT if i in plain else 1)
                order[i] = w * NAMED_FORMAT_WEIGHT if i in plain and i in in_name else weight[i]
        theme = [(i, weight[i]) for i in sorted(order, key=lambda i: -order[i])[:THEME]]
        core = {i for i, _ in [x for x in theme if x[0] not in plain][:CORE]}
        whole = sum(w for _, w in theme)
        for i, w in theme:
            theme_of[i].append((n, w / whole, order[i] / whole, i in core))
    own: dict[str, list[float]] = defaultdict(list)
    close: dict[str, list[tuple[float, float, int]]] = defaultdict(list)   # (for the order, closeness, appid)
    inside = {n: set(games) for n, games in members.items()}
    for appid, pack in packed.items():
        score: dict[str, float] = defaultdict(float)
        placed: dict[str, float] = defaultdict(float)
        strong = set()
        for p in pack:
            for n, w, o, core in theme_of.get(p >> 2, ()):
                score[n] += w * WORTH[p & 3]
                placed[n] += o * WORTH[p & 3]
                if core and p & 3 >= SHORT:
                    strong.add(n)
        for n, s in score.items():
            if appid in inside[n]:
                own[n].append(s)
            elif n in strong and appid in can:
                pool = close[n]
                pool.append((placed[n], s, appid))
                if len(pool) > POOL * 8:
                    pool.sort(reverse=True)
                    del pool[POOL:]
    out = {}
    for n, pool in close.items():
        middle = sorted(own[n])[len(own[n]) // 2] if own[n] else 0
        out[n] = [(o, a) for o, s, a in sorted(pool, reverse=True)[:POOL] if s >= FLOOR * middle]
    return {n: near for n, near in out.items() if near}


def rank(close: dict[str, list], earn: dict[int, float]) -> dict[str, list[int]]:
    """{niche id: [appid, ...]}: closeness times the earn index squared, since a known game says more than
    a closer unknown one. earn: {appid: earn index} of the games to suggest."""
    out = {}
    for n, pool in close.items():
        near = sorted((-s * (earn[a] / 100) ** 2, a) for s, a in pool if a in earn)
        if near:
            out[n] = [a for _, a in near[:KEEP]]
    return out


def read_docs(steam_db: str, niches_db: str, listed: dict[str, list]) -> Iterator[Doc]:
    """Every sorted game with enough reviews and its store text, one at a time. Small paid games that are
    out may be suggested."""
    db = sqlite3.connect(f"file:{steam_db}?mode=ro", uri=True)
    try:
        db.execute("ATTACH ? AS n", (f"file:{niches_db}?mode=ro",))
        for appid, name, short, long, n1, n2, proposed, soon, free, price, tags in db.execute(
                "SELECT a.appid, a.name, a.short_description, t.about, g.niche, g.niche2, g.proposed, a.coming_soon, a.is_free, "
                "COALESCE(a.price_original, a.price), a.tags FROM n.game_niche g JOIN apps a ON a.appid = g.appid "
                "LEFT JOIN app_text t ON t.appid = g.appid WHERE a.reviews >= ?", (MIN_REVIEWS,)):
            niches = [n for n in (n1, n2) if n]
            named = " ".join([listed[str(n)][0] for n in niches if str(n) in listed] + ([proposed] if proposed else []))
            small = (price is not None and price <= SMALL_PRICE) or INDIE in json.loads(tags or "[]")
            yield (appid, name or "", named, short or "", re.sub(r"<[^>]+>|https?://\S+", " ", long or ""), niches,
                   small and not soon and not free)
    finally:
        db.close()


def for_market(steam_db: str, niches_db: str) -> dict[str, list]:
    """pools() in a process of its own; rank() them once the games' earn indexes are known."""
    done = subprocess.run([sys.executable, "-m", "steamdata.similar", steam_db, niches_db], stdout=subprocess.PIPE,
                          timeout=TIMEOUT, check=True)
    return json.loads(done.stdout)


def main(argv: list[str]) -> int:
    steam_db, niches_db = argv
    data = niche_store.load_for_market(niches_db)
    listed = data[1]["niches"] if data else {}
    close = pools(read_docs(steam_db, niches_db, listed), listed) if listed else {}
    json.dump({n: [[round(s, 4), a] for s, a in near] for n, near in close.items()}, sys.stdout)
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
