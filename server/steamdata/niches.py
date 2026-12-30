"""Niches: Claude reads each game's store text and says what you actually do in it.

Steam's tags are too broad to plan a game by ("Cleaning" or "Organization" is popular, but which kind?).
This sorts every recent game into one fine-grained niche (sometimes two) from a stable two-level list
(a family like "cleaning sim", then niches like "power-washing sim" or "crime-scene cleanup"), so the
dashboard's Market can show which kinds inside a popular family or tag do well, and which niches are
new and doing well. Each game is sorted once and kept by app id; it's only sorted again when its name or
store text changes.

The list is Claude's own, merged into a stable list:

  1. discover: Claude names the niche of a sample of games in its own words (Haiku 5.5), then one call
     merges the names into families (Sonnet 5.5: the families shape everything after it).
  2. split: each sampled name goes to a family, then each family is split into its niches (Haiku).
  3. texts: the games to sort get their long description ("About This Game"): this marks their store
     metadata as due, and the collector (steamdata.service) reads it at its own pace and keeps the text
     in steam.db's app_text. A game is only sorted once its text is there.
  4. classify: each game gets a niche from the list, or "none fits" and a proposed new name. A few games
     straight away (--sync, for a sample), or everything through the Message Batches API (half price;
     the list is a cached prefix, so each request pays ~10% for it).
  5. fold: the proposed names are merged once more: into an existing niche, or a new niche when enough
     games share it (so new kinds of game join the list as they appear).

Reads steam.db read-only (except `texts`, which only moves details_due); writes its own SQLite file,
NICHES_DB (/srv/fourgames/steamdata/niches.db). market.py adds each game's niches and the list to
games.json when that file exists. Every Claude call's tokens and dollars go in the `spend` table;
`estimate` says what a run would cost before anything is sent. The key is ANTHROPIC_API_KEY (the
game-data server's, in gamedata.env).

  cd /srv/fourgames/own/server
  set -a; . /etc/fourgames/gamedata.env; set +a
  /srv/fourgames/steamdata-venv/bin/python -m steamdata.niches status
  ... estimate | discover | split | texts | classify --sync --limit 400 | classify --batch | collect | fold

Standard library only, like the rest of steamdata.
"""

from __future__ import annotations

import argparse
import concurrent.futures
import hashlib
import json
import logging
import os
import random
import sqlite3
import sys
import threading
import time
import urllib.error
import urllib.request
from typing import Any, Callable

from .config import DEFAULT_DB_PATH

log = logging.getLogger("steamdata.niches")

DEFAULT_NICHES_DB = "/srv/fourgames/steamdata/niches.db"
API = "https://api.anthropic.com/v1"
VERSION = "2023-06-01"
SORT_MODEL = "claude-haiku-5-5"     # names, splits and sorts: cheap, plenty for this
# What the dashboard may pick for sorting games (niches.json "model"); every other step keeps its own model.
SORT_MODELS = (SORT_MODEL, "claude-sonnet-5-6", "claude-opus-5-6")
# Or MIX: BETTER_MODEL for every released game, once each, most reviews first, also those SORT_MODEL sorted before;
# SORT_MODEL for coming ones. Games with few reviews count too: they show how crowded a niche is. Of 300 games judged
# blind, Sonnet put 68% in the right niche, Opus 67% and Haiku 35% (2026-12-30).
MIX, BETTER_MODEL = "mix", "claude-sonnet-5-6"
# A changed store text only sorts a game again after this many days: three of four games sent were such edits.
RESORT_DAYS, RESORT_SOON_DAYS = 365, 90
LIST_MODEL = "claude-sonnet-5-5"    # merges the names into families, once
# Dollars per million tokens: input, output, cache read, cache write (1 hour). The Batches API halves all.
PRICES = {"claude-haiku-5-5": (0.10, 0.50, 0.01, 0.20), "claude-sonnet-5-5": (2.0, 10.0, 0.10, 4.0),
          "claude-sonnet-5-6": (2.0, 10.0, 0.10, 4.0), "claude-opus-5-6": (4.0, 20.0, 0.20, 8.0)}
# Haiku 5.5 costs five times as much for the whole request when its prompt (cached parts too) is over this.
LONG_PROMPT = 100_000
LONG_PROMPT_TIMES = {"claude-haiku-5-5": 5}
ALWAYS_THINK = ("claude-sonnet-5-6", "claude-opus-5-6")
RECENT_DAYS = 3 * 365               # released games: what market.py puts in games.json
UPCOMING_DAYS = 540                 # coming soon: dated within this many days (or with a demo), as upcoming.json
PER_REQUEST = 20                    # games per classify request (40 mixed games up)
PER_DISCOVER = 60                   # games per discover request
MAX_SHORT = 600                     # characters of the short description sent
MAX_LONG = 2000                     # characters of the long description sent (~600 tokens)
MAX_IDEA = 1500                     # characters of a game idea from the dashboard's idea checker
IDEAS_PER_DAY = 200                 # idea checks a day at most (each ~$0.002)
TOP_TAGS = 6                        # tag names sent with each game
FOLD_NAMES = 400                    # proposed names per fold, most shared first: fits one answer and a cheap prompt
FOLD_EVERY = 20 * 3600              # auto folds at most about once a day
NEW_MIN = 4                         # games that must share a proposed name before fold makes it a niche
SYNC_PARALLEL = 4
QUEUED_BELOW = 1_000_000_000        # details_due under this: put first in line by `texts`, not read yet
BATCH_REQUESTS = 1500               # requests per Message Batch: ~80 KB each, well under the 256 MB cap
AUTO_MIN_GAMES = 100                # auto sends a batch once this many wait, or once a day for fewer
AUTO_WAIT_SHARE = 0.01              # auto waits while more than this share of the games still queue for text
DEFAULT_CAP = 20.0                  # dollars spent on niches in all, unless the dashboard sets capUsd
CAP_NOTE = ("Niche sorting stopped: it has used its ${cap:.2f} limit. Raise the cap at the top of the page to go on: "
            "<https://fourgames.se/fb-dash#app=market&m=niches>")
CREDIT_MARGIN = 1.00                # like feedback/billing.py: stop with this much credit still unspent
# The dashboard's files on the server (the feedback loop keeps this checkout of the data repo current):
# niches.json {paused, capUsd, model} from Market section 7; credit.json and index.json claudeBilling, the credit.
DEFAULT_FEEDBACK_DATA = "/srv/fourgames/own/feedback/data"
DEFAULT_MARKET_DIR = "/srv/fourgames/steamdata/market"
# A rough token count for the estimate.
CHARS_PER_TOKEN = 2.85  # measured on the sample: 686 tokens for a 1,950-character game line

SCHEMA_SQL = """
CREATE TABLE IF NOT EXISTS families (
    id      INTEGER PRIMARY KEY,
    name    TEXT NOT NULL UNIQUE,
    tag     TEXT,                   -- the Steam tag it sits under most
    about   TEXT,
    added   INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS niches (
    id      INTEGER PRIMARY KEY,
    family  INTEGER,                -- families.id
    name    TEXT NOT NULL UNIQUE,
    tag     TEXT,
    about   TEXT,                   -- one line: what you do
    added   INTEGER NOT NULL,       -- unix time
    source  TEXT NOT NULL           -- split | fold
);
CREATE TABLE IF NOT EXISTS game_niche (
    appid    INTEGER PRIMARY KEY,
    hash     TEXT NOT NULL,         -- of the name and store text sorted
    niche    INTEGER,               -- NULL: none fitted (see proposed)
    niche2   INTEGER,
    proposed TEXT,                  -- Claude's name for a niche not in the list
    family   INTEGER,               -- the family Claude put a proposed niche in
    model    TEXT,
    at       INTEGER NOT NULL
);
-- Free-form names from discover (family: set by split), so the list can be rebuilt without asking again.
CREATE TABLE IF NOT EXISTS labels (appid INTEGER PRIMARY KEY, label TEXT NOT NULL, tag TEXT, family INTEGER, at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS batches (
    id       TEXT PRIMARY KEY,
    created  INTEGER NOT NULL,
    games    TEXT NOT NULL,         -- JSON {custom_id: [[appid, hash], ...]}
    status   TEXT NOT NULL,         -- sent | done
    done_at  INTEGER
);
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT);
CREATE TABLE IF NOT EXISTS spend (
    at INTEGER NOT NULL, what TEXT NOT NULL, model TEXT NOT NULL, batch INTEGER NOT NULL,
    input INTEGER NOT NULL, output INTEGER NOT NULL, cache_read INTEGER NOT NULL, cache_write INTEGER NOT NULL,
    usd REAL NOT NULL
);
"""


# --- The games ---------------------------------------------------------------------------------

def game_hash(name: str, short: str, long: str) -> str:
    return hashlib.sha1(f"{name}\n{short}\n{long}".encode()).hexdigest()[:16]


def clip(text: str, n: int) -> str:
    text = " ".join((text or "").split())
    return text if len(text) <= n else text[:n].rsplit(" ", 1)[0] + " …"


def read_games(steam_db: str, now: float) -> list[dict[str, Any]]:
    """The games to sort: released in the last three years (games.json), and coming soon with a date
    in the next year and a half or a demo out (upcoming.json). long is None until the collector has
    kept the game's long description."""
    db = sqlite3.connect(f"file:{steam_db}?mode=ro", uri=True)
    try:
        tags = dict(db.execute("SELECT tagid, name FROM tags"))
        has_text = db.execute("SELECT 1 FROM sqlite_master WHERE name = 'app_text'").fetchone() is not None
        now = int(now)
        rows = db.execute(
            "SELECT a.appid, a.name, a.short_description, a.tags, a.reviews, a.coming_soon, a.details_due, "
            + ("t.about " if has_text else "NULL ") + "FROM apps a "
            + ("LEFT JOIN app_text t ON t.appid = a.appid " if has_text else "")
            + "WHERE a.type = 'game' AND a.name <> '' AND ((a.coming_soon = 0 AND a.release_ts >= ?) "
            "OR (a.coming_soon = 1 AND ((a.release_ts BETWEEN ? AND ?) OR (a.demos IS NOT NULL AND a.demos NOT IN ('', '[]')))))",
            (now - RECENT_DAYS * 86400, now - 30 * 86400, now + UPCOMING_DAYS * 86400)).fetchall()
    finally:
        db.close()
    return games_from_rows(rows, tags)


def read_games_by_id(steam_db: str, appids: list[int]) -> list[dict[str, Any]]:
    """These games, whenever they came out (the owner's own, for Market section 7's "My games"), in the
    same shape as read_games. Games steam.db doesn't know are left out."""
    if not appids:
        return []
    db = sqlite3.connect(f"file:{steam_db}?mode=ro", uri=True)
    try:
        tags = dict(db.execute("SELECT tagid, name FROM tags"))
        has_text = db.execute("SELECT 1 FROM sqlite_master WHERE name = 'app_text'").fetchone() is not None
        rows = db.execute(
            "SELECT a.appid, a.name, a.short_description, a.tags, a.reviews, a.coming_soon, a.details_due, "
            + ("t.about " if has_text else "NULL ") + "FROM apps a "
            + ("LEFT JOIN app_text t ON t.appid = a.appid " if has_text else "")
            + f"WHERE a.appid IN ({','.join('?' * len(appids))}) AND a.name <> ''", [int(a) for a in appids]).fetchall()
    finally:
        db.close()
    # Not waiting for a long text: they're sorted with whatever text there is.
    return [{**g, "queued": False} for g in games_from_rows(rows, tags)]


def games_from_rows(rows: list[tuple], tags: dict[int, str]) -> list[dict[str, Any]]:
    out = []
    for appid, name, short, tag_json, reviews, soon, due, long in rows:
        try:
            ids = json.loads(tag_json or "[]")
        except ValueError:
            ids = []
        short = clip(short, MAX_SHORT)
        long_ = None if long is None else clip(long, MAX_LONG)
        # The long text often starts with the short one: don't send it twice.
        if long_ and short and long_.startswith(short[:80]):
            long_ = clip(long_[len(short):], MAX_LONG)
        out.append({"appid": appid, "name": name.strip(), "short": short, "long": long_,
                    "tags": [tags[t] for t in ids if t in tags][:TOP_TAGS], "reviews": reviews or 0,
                    "soon": bool(soon), "hash": game_hash(name.strip(), short, long_ or ""),
                    # Still waiting in the collector's queue for its long text (texts sets details_due 1, 2, 3...).
                    "queued": long is None and due is not None and due < QUEUED_BELOW})
    return out


def game_line(i: int, g: dict[str, Any], long: bool = True) -> str:
    line = f"[{i}] {g['name']} | tags: {', '.join(g['tags']) or '-'} | {g['short'] or '(no short description)'}"
    if long and g.get("long"):
        line += f"\n    About: {g['long']}"
    return line


# --- Claude ------------------------------------------------------------------------------------

class ClaudeError(Exception):
    pass


Transport = Callable[[str, str, "dict | None", dict], "tuple[int, bytes]"]


def urllib_transport(method: str, url: str, body: dict | None, headers: dict) -> tuple[int, bytes]:
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(url, data=data, method=method, headers=headers)
    try:
        with urllib.request.urlopen(req, timeout=600) as res:
            return res.status, res.read()
    except urllib.error.HTTPError as error:
        with error:
            return error.code, error.read() if error.fp else b""


class Claude:
    def __init__(self, key: str, transport: Transport = urllib_transport, sleep: Callable[[float], None] = time.sleep):
        if not key:
            raise ClaudeError("ANTHROPIC_API_KEY isn't set (source /etc/fourgames/gamedata.env)")
        self.key, self.transport, self.sleep = key, transport, sleep

    def call(self, method: str, path: str, body: dict | None = None, raw: bool = False) -> Any:
        headers = {"x-api-key": self.key, "anthropic-version": VERSION, "content-type": "application/json"}
        url = path if path.startswith("http") else API + path
        for attempt in range(6):
            status, data = self.transport(method, url, body, headers)
            if status == 200:
                return data if raw else json.loads(data)
            if status in (429, 500, 502, 503, 504, 529) and attempt < 5:
                wait = min(120, 5 * 2 ** attempt)
                log.warning("Claude answered %s; trying again in %ss", status, wait)
                self.sleep(wait)
                continue
            raise ClaudeError(f"Claude answered {status}: {data[:300].decode(errors='replace')}")
        raise ClaudeError("unreachable")


def cost(model: str, usage: dict, batch: bool) -> float:
    p_in, p_out, p_read, p_write = PRICES[model]
    prompt = (usage.get("input_tokens", 0) + (usage.get("cache_read_input_tokens") or 0)
              + (usage.get("cache_creation_input_tokens") or 0))
    if prompt > LONG_PROMPT:
        times = LONG_PROMPT_TIMES.get(model, 1)
        p_in, p_out, p_read, p_write = (x * times for x in (p_in, p_out, p_read, p_write))
    usd = (usage.get("input_tokens", 0) * p_in + usage.get("output_tokens", 0) * p_out
           + (usage.get("cache_read_input_tokens") or 0) * p_read
           + (usage.get("cache_creation_input_tokens") or 0) * p_write) / 1e6
    return usd * (0.5 if batch else 1.0)


def message_params(model: str, system: str, prompt: str, schema: dict, max_tokens: int, cache: bool = False,
                   effort: str = "low", thinking: bool = False) -> dict:
    sys_block: dict[str, Any] = {"type": "text", "text": system}
    if cache:
        sys_block["cache_control"] = {"type": "ephemeral", "ttl": "1h"}
    params = {"model": model, "max_tokens": max_tokens, "system": [sys_block],
              "messages": [{"role": "user", "content": prompt}],
              "output_config": {"effort": effort, "format": {"type": "json_schema", "schema": schema}}}
    if model in ALWAYS_THINK:  # can't be turned off (a 400): keep it short, and leave room for it
        params["output_config"]["effort"] = "low"
        params["max_tokens"] = max_tokens + 8000
    elif not thinking:
        params["thinking"] = {"type": "disabled"}
    return params


def answer_json(message: dict) -> dict:
    if message.get("stop_reason") in ("max_tokens", "refusal", "schema_enforcement_failed"):
        raise ClaudeError(f"Claude stopped: {message.get('stop_reason')}")
    text = next((b.get("text", "") for b in message.get("content", []) if b.get("type") == "text"), "")
    try:
        out = json.loads(text)
    except ValueError:
        raise ClaudeError("Claude's answer wasn't JSON") from None
    if not isinstance(out, dict):
        raise ClaudeError("Claude's answer wasn't an object")
    return out


def obj_schema(props: dict, key: str) -> dict:
    item = {"type": "object", "properties": props, "required": list(props), "additionalProperties": False}
    return {"type": "object", "properties": {key: {"type": "array", "items": item}}, "required": [key], "additionalProperties": False}


S, I = {"type": "string"}, {"type": "integer"}

# --- The prompts -------------------------------------------------------------------------------

STYLE = """A niche says what the player actually does, specific enough that two games in the same niche \
are real competitors for the same players, and broad enough that dozens of Steam games could share it. \
Name the core activity and, where it defines the game, the fantasy or setting. 2 to 6 words, lowercase \
except proper names. Good: "power-washing sim", "unpacking / tidying puzzle", "horde survivor (bullet \
heaven)", "roguelike deckbuilder", "cozy farming life sim", "idle factory incremental", "first-person \
co-op horror with proximity chat", "precision platformer", "detective deduction (fill-in-the-blanks)", \
"gas station / convenience store sim", "survivor-like with cards", "hidden object, hand-drawn", \
"sokoban puzzle", "fishing sim", "visual novel romance (otome)", "2D metroidvania", "boomer shooter", \
"tower defense roguelite", "auto battler (shop and merge)", "extraction shooter", "bus / truck driving \
sim", "mahjong solitaire". Bad: too broad ("puzzle game", "simulation", "action", "indie"), or one game \
only ("game about Bob's sandwich shop on Mars")."""

DISCOVER_SYSTEM = f"""You sort Steam games into niches for a small indie studio choosing what to make next. \
For each game you get its name, its strongest Steam tags and its store description. {STYLE}
For each game give its niche and the one Steam tag it sits under most (one of its tags, or the closest \
common Steam tag). Judge by the description first; tags are hints. Adult-only games: name them plainly \
too (e.g. "adult visual novel")."""
DISCOVER_SCHEMA = obj_schema({"i": I, "niche": S, "tag": S}, "games")

MERGE_SYSTEM = """You build the top level of a two-level list of game niches for a small indie studio's \
market dashboard. You get niche names that were given to a sample of recent Steam games, each with how \
many games got it and the Steam tag it sat under. Group them into families: a family is a broad kind \
of game ("cleaning sim", "roguelike deckbuilder", "visual novel romance", "survival horror"), about as \
broad as a specific Steam tag. Each family is split into finer niches later, so don't split here. Aim \
for {target} families. Every name must fit a family. For each family: its name (2 to 5 words, \
lowercase), the Steam tag it sits under most, and "about": one short line on what you do in it."""
MERGE_SCHEMA = obj_schema({"name": S, "tag": S, "about": S}, "niches")

ASSIGN_SYSTEM = """You file niche names under families for a game market dashboard. You get the list of \
families and a list of niche names given to Steam games. For each name, give the number of the family \
it belongs in: the one a player would file it under first."""
ASSIGN_SCHEMA = obj_schema({"i": I, "f": I}, "names")

SPLIT_SYSTEM = f"""You split one family of games into its niches for a small indie studio choosing what \
to make next. The point is to see which kinds of game inside a broad family do well, so be \
fine-grained: split by what the player actually does and by the fantasy, where players would see \
them as different games (cleaning sim: power-washing, house cleaning, crime-scene cleanup, car \
detailing, junk / hoarder clean-out, restoration...). {STYLE}
You get the family and the niche names given to a sample of its games (with how many games). Make \
between 2 and {{most}} niches that together cover every name (rarer names may join a near niche); add \
one or two you know are common on Steam if the sample missed them. A family that really is one kind of \
game gets one niche named like the family. For each niche: its name and "about", one short line on \
what you do."""
SPLIT_SCHEMA = obj_schema({"name": S, "about": S}, "niches")

CLASSIFY_INTRO = f"""You sort Steam games into niches for a small indie studio choosing what to make next. \
For each game you get its name, its strongest Steam tags, its short store description and usually its \
long one ("About"), and you pick its niche from the list below: the one that says best what the player \
actually does. Judge by the descriptions first; tags are hints. Answer with the niche's name copied \
exactly from the list (the part after "›"), and its family's name. Prefer a niche from the list whenever \
one fits reasonably; a near fit is better than a new name. Give "niche2" only when the game is truly two \
kinds at once (a second, different niche from the list a player would also call it); otherwise "". Only \
when nothing in the list fits at all, give a new niche name in the same style instead, with the family \
from the list it belongs in ("" if none). {STYLE}
Answer every game, by its number in square brackets.

"""

CLASSIFY_SCHEMA = obj_schema({"i": I, "niche": S, "niche2": S, "family": S}, "games")

FOLD_SYSTEM = f"""You keep a stable two-level list of game niches for a small indie studio's market \
dashboard. Games that fitted no niche in the list got a proposed name instead. You get the list and \
the proposed names (with how many games each, and the family suggested). For each proposed name, either \
map it to the existing niche that means the same kind of game ("niche": its name copied exactly from \
the list, "new": false), or, when it's a real kind of game the list lacks, put it in a new niche \
("niche": the new niche's name, "new": true, "family": a family's name from the list, "about": one line \
on what you do; several proposed names may share one new niche, with the same name). {STYLE}"""
FOLD_SCHEMA = obj_schema({"proposed": S, "niche": S, "new": {"type": "boolean"}, "family": S, "about": S}, "map")


# --- The store ---------------------------------------------------------------------------------

class Niches:
    def __init__(self, path: str, claude: Claude | None = None, now: Callable[[], float] = time.time):
        # The sync calls run in a few threads; every write goes through the lock.
        self.db = sqlite3.connect(path, timeout=60, check_same_thread=False)  # other jobs write here too
        self.db.executescript(SCHEMA_SQL)
        self.lock = threading.Lock()
        self.claude, self.now = claude, now
        self.model, self.mix = SORT_MODEL, False  # what sorts the games: use_model() sets the dashboard's pick

    def close(self) -> None:
        self.db.close()

    def write(self, sql: str, args: Any = (), many: bool = False) -> int:
        with self.lock:
            cur = self.db.executemany(sql, args) if many else self.db.execute(sql, args)
            self.db.commit()
            return cur.lastrowid if sql.lstrip().upper().startswith("INSERT") and not many else cur.rowcount

    def use_model(self, control: dict) -> str:
        """The dashboard's pick. Under MIX, the owner's games and ideas (one at a time) get the better model."""
        picked = control.get("model")
        self.mix = picked == MIX
        self.model = BETTER_MODEL if self.mix else picked if picked in SORT_MODELS else SORT_MODEL
        return MIX if self.mix else self.model

    def matters(self, g: dict) -> bool:
        return self.mix and not g["soon"]

    def answered_by(self, message: dict) -> str:
        """The model to price an answer by: the one that wrote it (a batch may be older than the pick)."""
        model = message.get("model")
        return model if model in PRICES else self.model

    def reprice(self) -> float:
        """Once: requests over LONG_PROMPT were written down at the short-prompt price. Returns the dollars added."""
        if self.meta("repriced"):
            return 0.0
        before = self.spent()
        rows = self.db.execute("SELECT rowid, model, batch, input, output, cache_read, cache_write FROM spend "
                               "WHERE input + cache_read + cache_write > ?", (LONG_PROMPT,)).fetchall()
        self.write("UPDATE spend SET usd = ? WHERE rowid = ?",
                   [(cost(m, {"input_tokens": i, "output_tokens": o, "cache_read_input_tokens": cr, "cache_creation_input_tokens": cw}, bool(b)), rid)
                    for rid, m, b, i, o, cr, cw in rows], many=True)
        self.meta("repriced", str(int(self.now())))
        added = self.spent() - before
        log.info("repriced %d long requests: $%.2f more than written down", len(rows), added)
        return added

    def record(self, what: str, model: str, usage: dict, batch: bool) -> float:
        usd = cost(model, usage, batch)
        self.write("INSERT INTO spend VALUES (?,?,?,?,?,?,?,?,?)", (
            int(self.now()), what, model, int(batch), usage.get("input_tokens", 0), usage.get("output_tokens", 0),
            usage.get("cache_read_input_tokens") or 0, usage.get("cache_creation_input_tokens") or 0, usd))
        return usd

    def ask(self, what: str, params: dict) -> dict:
        assert self.claude
        message = self.claude.call("POST", "/messages", params)
        self.record(what, params["model"], message.get("usage", {}), False)
        return answer_json(message)

    def parallel(self, fn: Callable, items: list) -> list:
        with concurrent.futures.ThreadPoolExecutor(SYNC_PARALLEL) as pool:
            return list(pool.map(fn, items))

    def families(self) -> list[tuple[int, str, str, str]]:
        return self.db.execute("SELECT id, name, tag, about FROM families ORDER BY id").fetchall()

    def niche_list(self) -> list[tuple]:
        return self.db.execute("SELECT n.id, f.id, f.name, n.name, n.about FROM niches n LEFT JOIN families f ON f.id = n.family "
                               "ORDER BY f.id, n.id").fetchall()

    def list_text(self) -> str:
        """The list as Claude sees it, by name: numbers out of ~900 get mixed up, names don't."""
        lines, last = [], None
        for _, fid, fn, n, a in self.niche_list():
            if fid != last:
                lines.append(f"\n{fn or '(no family)'}")
                last = fid
            # Names only: the one-line descriptions tripled the list (~45k tokens a request) for little gain.
            lines.append(f"  › {n}")
        return "The niches, under their families (family, then › niche):" + "\n".join(lines)

    def names(self) -> tuple[dict[str, int], dict[str, int]]:
        """{niche name: id}, {family name: id}, lowercase."""
        return ({n.lower(): i for i, n in self.db.execute("SELECT id, name FROM niches")},
                {n.lower(): i for i, n in self.db.execute("SELECT id, name FROM families")})

    def todo(self, games: list[dict]) -> list[dict]:
        """Games whose text is in (or that the store had no long text for) and that aren't sorted (or whose
        text changed since, RESORT_DAYS), and aren't in an open batch."""
        done = {appid: (h, model, at) for appid, h, model, at in self.db.execute("SELECT appid, hash, model, at FROM game_niche")}

        def wants(g: dict) -> bool:
            if g["appid"] not in done:
                return True
            h, model, at = done[g["appid"]]
            if self.matters(g) and model != BETTER_MODEL:
                return True
            return h != g["hash"] and self.now() - at > (RESORT_SOON_DAYS if g["soon"] else RESORT_DAYS) * 86400

        sent = set()
        for (games_json,) in self.db.execute("SELECT games FROM batches WHERE status = 'sent'"):
            for pairs in json.loads(games_json).values():
                sent.update(a for a, _ in pairs)
        return [g for g in games if (g["long"] is not None or not g.get("queued", True))
                and g["appid"] not in sent and wants(g)]

    # 1. discover

    def discover(self, games: list[dict], sample: int, target: str, seed: int = 1) -> dict:
        rng = random.Random(seed)
        have = {a for (a,) in self.db.execute("SELECT appid FROM labels")}
        pool = [g for g in games if (g["short"] or g["long"]) and not g["soon"]]
        # Two thirds from games people bought (20+ reviews), so the list leans to what sells; a third from any.
        known = [g for g in pool if g["reviews"] >= 20]
        pick = rng.sample(known, min(len(known), sample * 2 // 3))
        chosen = {g["appid"] for g in pick}
        rest = [g for g in pool if g["appid"] not in chosen]
        pick += rng.sample(rest, min(len(rest), sample - len(pick)))
        pick = [g for g in pick if g["appid"] not in have]
        chunks = [pick[i:i + PER_DISCOVER] for i in range(0, len(pick), PER_DISCOVER)]
        log.info("naming %d sampled games in %d requests", len(pick), len(chunks))

        def one(chunk: list[dict]) -> None:
            prompt = "\n".join(game_line(i, g, long=False) for i, g in enumerate(chunk))
            out = self.ask("discover", message_params(SORT_MODEL, DISCOVER_SYSTEM, prompt, DISCOVER_SCHEMA, 8000))
            rows = [(chunk[r["i"]]["appid"], str(r["niche"]).strip().lower()[:80], str(r.get("tag", ""))[:40], None, int(self.now()))
                    for r in out.get("games", []) if isinstance(r.get("i"), int) and 0 <= r["i"] < len(chunk) and str(r.get("niche", "")).strip()]
            self.write("INSERT OR REPLACE INTO labels VALUES (?,?,?,?,?)", rows, many=True)

        self.parallel(one, chunks)
        return self.build_families(target)

    def label_counts(self) -> dict[str, list]:
        counts: dict[str, list] = {}
        for label, tag in self.db.execute("SELECT label, tag FROM labels"):
            c = counts.setdefault(label, [0, {}])
            c[0] += 1
            c[1][tag] = c[1].get(tag, 0) + 1
        return counts

    def build_families(self, target: str) -> dict:
        counts = self.label_counts()
        lines = [f"{label} ({n}, {max(tags, key=tags.get)})" for label, (n, tags) in sorted(counts.items(), key=lambda kv: -kv[1][0])]
        log.info("merging %d names into families", len(lines))
        out = self.ask("merge", message_params(LIST_MODEL, MERGE_SYSTEM.replace("{target}", target), "\n".join(lines),
                                               MERGE_SCHEMA, 32000, effort="medium", thinking=True))
        added = 0
        for n in out.get("niches", []):
            name = str(n.get("name", "")).strip().lower()[:80]
            if name and self.write("INSERT OR IGNORE INTO families (name, tag, about, added) VALUES (?,?,?,?)",
                                   (name, str(n.get("tag", ""))[:40], str(n.get("about", ""))[:200], int(self.now()))):
                added += 1
        return {"names": len(lines), "families": added}

    # 2. split

    def split(self, most: int = 12) -> dict:
        fams = self.families()
        if not fams:
            raise ClaudeError("no families yet: run discover first")
        fam_text = "\n".join(f"{i}: {n} | {a}" for i, n, _, a in fams)
        valid = {f[0] for f in fams}
        # Each distinct name goes to a family.
        names = sorted({label for (label,) in self.db.execute("SELECT label FROM labels WHERE family IS NULL")})
        chunks = [names[i:i + 300] for i in range(0, len(names), 300)]

        def assign(chunk: list[str]) -> None:
            prompt = fam_text + "\n\nThe names:\n" + "\n".join(f"[{i}] {n}" for i, n in enumerate(chunk))
            out = self.ask("assign", message_params(SORT_MODEL, ASSIGN_SYSTEM, prompt, ASSIGN_SCHEMA, 16000))
            rows = [(r["f"], chunk[r["i"]]) for r in out.get("names", [])
                    if isinstance(r.get("i"), int) and 0 <= r["i"] < len(chunk) and r.get("f") in valid]
            self.write("UPDATE labels SET family = ? WHERE label = ?", rows, many=True)

        log.info("filing %d names under %d families", len(names), len(fams))
        self.parallel(assign, chunks)
        done = {f for (f,) in self.db.execute("SELECT DISTINCT family FROM niches WHERE family IS NOT NULL")}

        def split_one(fam: tuple) -> int:
            fid, fname, ftag, fabout = fam
            labels = self.db.execute("SELECT label, COUNT(*) FROM labels WHERE family = ? GROUP BY label ORDER BY 2 DESC", (fid,)).fetchall()
            if len(labels) < 3:
                rows = [{"name": fname, "about": fabout}]
            else:
                cap = max(2, min(most, len(labels) // 3 + 1))
                prompt = f"Family: {fname} ({fabout})\n\nNames given to its games:\n" + "\n".join(f"{l} ({n})" for l, n in labels)
                rows = self.ask("split", message_params(SORT_MODEL, SPLIT_SYSTEM.replace("{most}", str(cap)), prompt, SPLIT_SCHEMA,
                                                        8000, effort="medium")).get("niches", [])
            made = 0
            for r in rows:
                name = str(r.get("name", "")).strip().lower()[:80]
                if name and self.write("INSERT OR IGNORE INTO niches (family, name, tag, about, added, source) VALUES (?,?,?,?,?, 'split')",
                                       (fid, name, ftag, str(r.get("about", ""))[:200], int(self.now()))):
                    made += 1
            return made

        made = sum(self.parallel(split_one, [f for f in fams if f[0] not in done]))
        made += self.general_niches()
        return {"names": len(names), "families": len(fams), "niches_made": made,
                "niches": self.db.execute("SELECT COUNT(*) FROM niches").fetchone()[0]}

    def general_niches(self) -> int:
        """Every family also gets a general niche named like it, for its games that aren't one of the
        finer kinds (without it, Claude proposes the family's name as a "new" niche)."""
        made = 0
        for fid, fname, ftag, fabout in self.families():
            if not self.db.execute("SELECT 1 FROM niches WHERE name = ?", (fname,)).fetchone():
                self.write("INSERT INTO niches (family, name, tag, about, added, source) VALUES (?,?,?,?,?, 'split')",
                           (fid, fname, ftag, f"general: {fabout}" if fabout else "general", int(self.now())))
                made += 1
        return made

    # 3. texts

    def mark_texts(self, steam_db: str, games: list[dict], limit: int = 0) -> dict:
        """Asks the collector for the long text of the games without one: their metadata becomes due
        now (biggest first), and the collector reads it at the store's pace (~30,000 a day spare)."""
        need = sorted((g for g in games if g["long"] is None), key=lambda g: -g["reviews"])
        if limit:
            need = need[:limit]
        db = sqlite3.connect(steam_db, timeout=60)
        try:
            # details_due 1, 2, 3...: before every other due game, biggest first.
            db.executemany("UPDATE apps SET details_due = ? WHERE appid = ?", [(k + 1, g["appid"]) for k, g in enumerate(need)])
            db.commit()
        finally:
            db.close()
        return {"marked": len(need), "with_text": sum(1 for g in games if g["long"] is not None), "games": len(games)}

    # 4. classify

    def classify_params(self, chunk: list[dict]) -> dict:
        return message_params(self.model, CLASSIFY_INTRO + self.list_text(), "\n".join(game_line(i, g) for i, g in enumerate(chunk)),
                              CLASSIFY_SCHEMA, max(2000, 80 * len(chunk)), cache=True, effort="medium")

    def save(self, chunk: list[tuple[int, str]], out: dict, model: str) -> int:
        niches, fams = self.names()
        clean = lambda x: str(x or "").strip().lstrip("›").strip().lower()[:80]
        rows = []
        for r in out.get("games", []):
            i = r.get("i")
            if not isinstance(i, int) or not 0 <= i < len(chunk):
                continue
            name = clean(r.get("niche"))
            if not name:
                continue  # nothing usable: it's sorted again next time
            n = niches.get(name)
            n2 = niches.get(clean(r.get("niche2"))) if n else None
            appid, h = chunk[i]
            rows.append((appid, h, n, n2 if n2 != n else None, None if n else name,
                         None if n else fams.get(clean(r.get("family"))), model, int(self.now())))
        self.write("INSERT OR REPLACE INTO game_niche VALUES (?,?,?,?,?,?,?,?)", rows, many=True)
        return len(rows)

    def classify_sync(self, games: list[dict]) -> dict:
        chunks = [games[i:i + PER_REQUEST] for i in range(0, len(games), PER_REQUEST)]

        def one(chunk: list[dict]) -> int:
            message = self.claude.call("POST", "/messages", self.classify_params(chunk))
            self.record("classify", self.answered_by(message), message.get("usage", {}), False)
            return self.save([(g["appid"], g["hash"]) for g in chunk], answer_json(message), message.get("model", self.model))

        return {"requests": len(chunks), "saved": sum(self.parallel(one, chunks))}

    def classify_batch(self, games: list[dict]) -> dict:
        """Sends the games as Message Batches of up to BATCH_REQUESTS requests (the API takes 256 MB a batch)."""
        chunks = [games[i:i + PER_REQUEST] for i in range(0, len(games), PER_REQUEST)]
        sent = []
        for b in range(0, len(chunks), BATCH_REQUESTS):
            requests, ids = [], {}
            for k, chunk in enumerate(chunks[b:b + BATCH_REQUESTS]):
                cid = f"c{k}"
                requests.append({"custom_id": cid, "params": self.classify_params(chunk)})
                ids[cid] = [[g["appid"], g["hash"]] for g in chunk]
            out = self.claude.call("POST", "/messages/batches", {"requests": requests})
            self.write("INSERT INTO batches VALUES (?,?,?,'sent',NULL)", (out["id"], int(self.now()), json.dumps(ids)))
            sent.append(out["id"])
            log.info("sent batch %s: %d requests", out["id"], len(requests))
        return {"batch": sent[0] if len(sent) == 1 else sent, "requests": len(chunks), "games": len(games)}

    def collect(self) -> list[dict]:
        report = []
        for bid, games_json in self.db.execute("SELECT id, games FROM batches WHERE status = 'sent'").fetchall():
            info = self.claude.call("GET", f"/messages/batches/{bid}")
            if info.get("processing_status") != "ended":
                report.append({"batch": bid, "status": info.get("processing_status"), "counts": info.get("request_counts")})
                continue
            ids = json.loads(games_json)
            raw = self.claude.call("GET", info["results_url"], raw=True)
            saved = failed = 0
            for line in raw.decode().splitlines():
                if not line.strip():
                    continue
                r = json.loads(line)
                res = r.get("result", {})
                if res.get("type") != "succeeded":
                    failed += 1
                    continue
                message = res["message"]
                self.record("classify", self.answered_by(message), message.get("usage", {}), True)
                try:
                    saved += self.save([tuple(p) for p in ids.get(r["custom_id"], [])], answer_json(message), message.get("model", self.model))
                except ClaudeError as error:
                    failed += 1
                    log.warning("%s: %s", r.get("custom_id"), error)
            self.write("UPDATE batches SET status = 'done', done_at = ? WHERE id = ?", (int(self.now()), bid))
            report.append({"batch": bid, "status": "ended", "saved": saved, "failed": failed})
        return report

    # 5. fold

    def fold(self, min_games: int = NEW_MIN) -> dict:
        """FOLD_NAMES names at a time, the most shared first (in turn by chance among equals): all of them
        (35,000) made a 755,000-token request whose answer was cut off."""
        props = self.db.execute("SELECT proposed, COUNT(*), MAX(family) FROM game_niche WHERE niche IS NULL AND proposed IS NOT NULL "
                                "GROUP BY proposed ORDER BY 2 DESC, RANDOM() LIMIT ?", (FOLD_NAMES,)).fetchall()
        if not props:
            return {"proposed": 0}
        fam_names = dict((i, n) for i, n, _, _ in self.families())
        prompt = (self.list_text() + "\n\nProposed names (games, suggested family):\n"
                  + "\n".join(f"{p} ({n}, {fam_names.get(f, '-')})" for p, n, f in props))
        out = self.ask("fold", message_params(SORT_MODEL, FOLD_SYSTEM, prompt, FOLD_SCHEMA, 32000, effort="medium", thinking=True))
        niches, fams = self.names()
        clean = lambda x: str(x or "").strip().lstrip("›").strip().lower()[:80]
        count = {p: n for p, n, _ in props}
        new_games: dict[str, int] = {}
        for m in out.get("map", []):
            key = clean(m.get("niche"))
            if key and key not in niches:
                new_games[key] = new_games.get(key, 0) + count.get(clean(m.get("proposed")), 0)
        mapped = created = 0
        for m in out.get("map", []):
            prop, key = clean(m.get("proposed")), clean(m.get("niche"))
            if prop not in count or not key:
                continue
            target = niches.get(key)
            if target is None:
                if new_games.get(key, 0) < min_games:
                    continue  # too few games yet: stays proposed, folded again later
                target = self.write("INSERT INTO niches (family, name, tag, about, added, source) VALUES (?,?,?,?,?, 'fold')",
                                    (fams.get(clean(m.get("family"))), key, None, str(m.get("about", ""))[:200], int(self.now())))
                niches[key] = target
                created += 1
            if target is not None:
                mapped += self.write("UPDATE game_niche SET niche = ?, proposed = NULL WHERE niche IS NULL AND proposed = ?", (target, prop))
        return {"proposed": len(props), "games_mapped": mapped, "new_niches": created}

    # 6. auto: the unattended job

    def spent(self, since: float | None = None) -> float:
        if since is None:
            return self.db.execute("SELECT COALESCE(SUM(usd), 0) FROM spend").fetchone()[0]
        return self.db.execute("SELECT COALESCE(SUM(usd), 0) FROM spend WHERE at > ?", (since,)).fetchone()[0]

    def meta(self, key: str, value: str | None = None) -> str | None:
        if value is None:
            row = self.db.execute("SELECT value FROM meta WHERE key = ?", (key,)).fetchone()
            return row[0] if row else None
        self.write("INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)", (key, value))
        return value

    def credit_room(self, billing: dict | None, credit: dict | None) -> float | None:
        """Dollars Claude may still spend, by the dashboard's credit (feedback/billing.py: index.json
        claudeBilling, which counts this job's spend too): the free credit only when "only use free
        credit" is on (the default), else free and own. Our spend since that was worked out comes off.
        None when no credit is set."""
        if not billing:
            return None
        free, own = billing.get("free"), billing.get("own") or {}
        free_left = 0.0 if not free or self.now() >= free.get("until", 0) else float(free.get("left") or 0)
        only_free = (credit or {}).get("onlyFree", True) and free is not None
        room = free_left if only_free else free_left + float(own.get("left") or 0)
        return room - self.spent(billing.get("at") or 0)  # our spend since then

    def stop_reason(self, control: dict, cap: float, billing: dict | None, credit: dict | None) -> tuple[str, str] | None:
        if control.get("paused"):
            return "paused", "Paused on the dashboard: no Claude credit is used until you resume."
        if self.spent() >= cap:
            return "capped", f"Stopped at the ${cap:.2f} cap: raise it on the dashboard to go on."
        if billing and billing.get("paused"):
            return "credit", billing["paused"]
        room = self.credit_room(billing, credit)
        if room is not None and room < CREDIT_MARGIN:
            return "credit", f"Under ${CREDIT_MARGIN:.2f} of the credit Claude may use is left, so niche sorting stops (like the rest of Claude)."
        return None

    def cancel_open(self) -> int:
        """Cancels the open batches: requests Claude hasn't started aren't billed. Their finished ones
        are still collected (they're paid for)."""
        n = 0
        for (bid,) in self.db.execute("SELECT id FROM batches WHERE status = 'sent'").fetchall():
            if self.meta(f"canceled:{bid}"):
                continue
            try:
                self.claude.call("POST", f"/messages/batches/{bid}/cancel", {})
                n += 1
            except ClaudeError as error:
                log.warning("couldn't cancel %s: %s", bid, error)
            self.meta(f"canceled:{bid}", str(int(self.now())))
        return n

    def auto(self, games: list[dict], control: dict, cap: float, notify: Callable[[str], None],
             billing: dict | None = None, credit: dict | None = None) -> dict:
        """One step of the unattended run (steamdata-niches.timer, every 10 minutes): collect finished
        batches (then fold the proposals), stop when paused on the dashboard, at the cap or when the
        credit guard says so (cancelling open batches), wait while the collector still fetches long
        texts, and send what's left as batches, only as many as the cap and the credit allow.
        Returns what it did, with "state" and "reason" for the dashboard. Discord (`notify`) only hears
        that the cap is reached, once: the owner can raise it. The steps go to the log and the dashboard;
        the credit running out is told by feedback/billing.py."""
        out: dict[str, Any] = {}
        self.reprice()
        self.use_model(control)
        stop = self.stop_reason(control, cap, billing, credit)
        if stop and self.db.execute("SELECT 1 FROM batches WHERE status = 'sent'").fetchone():
            out["canceled"] = self.cancel_open()
        if self.db.execute("SELECT 1 FROM batches WHERE status = 'sent'").fetchone():
            got = self.collect()
            out["collected"] = got
            ended = [r for r in got if r.get("status") == "ended"]
            if ended:
                log.info("%s", f"Niches: {len(ended)} batch{'es' if len(ended) > 1 else ''} done, {sum(r['saved'] for r in ended):,} games sorted. "
                       f"Spent on niches so far: ${self.spent():.2f} of the ${cap:.2f} cap.")
            if self.db.execute("SELECT 1 FROM batches WHERE status = 'sent'").fetchone():
                return {**out, "state": "stopping" if stop else "running",
                        "reason": stop[1] if stop else "Claude is sorting a batch (back within 24 hours)."}
            if ended:
                fold: dict = {}
                if self.now() - float(self.meta("last_fold") or 0) > FOLD_EVERY:
                    self.meta("last_fold", str(int(self.now())))  # before asking: a failed one waits a day too
                    out["fold"] = fold = self.fold()
                st = self.status()
                log.info("%s", f"Niches: all batches in. {fold.get('new_niches', 0)} new niches from proposals; {st['sorted_with_niche']:,} games have a niche. "
                       f"Spent on niches in all: ${st['usd_total']:.2f}. Market shows it after tonight's rebuild.")
                if not stop:
                    return {**out, "state": "idle", "reason": "All batches are in; games still to sort go in the next run."}
        if stop:
            if self.meta("stopped") != stop[0]:
                log.info("Niches: %s", stop[1])
                if stop[0] == "capped":
                    notify(CAP_NOTE.format(cap=cap))
            self.meta("stopped", stop[0])
            return {**out, "state": stop[0], "reason": stop[1]}
        if self.meta("stopped"):
            log.info("Niches: running again.")
            self.meta("stopped", "")
        queued = sum(1 for g in games if g.get("queued"))
        out["queued_for_text"] = queued
        if queued > AUTO_WAIT_SHARE * len(games):
            return {**out, "state": "waiting", "reason": f"Waiting for the store texts of {queued:,} games (the collector reads ~34,000 a day)."}
        todo = self.todo(games)
        out["todo"] = len(todo)
        if not todo:
            return {**out, "state": "idle", "reason": "Every game is sorted; new ones join as they come out."}
        last = float(self.meta("last_sent") or 0)
        if len(todo) < AUTO_MIN_GAMES and self.now() - last < 86400:
            return {**out, "state": "idle", "reason": f"{len(todo)} new games wait: sent once 100 wait, or within a day."}
        # Only as many games as the cap and the credit leave room for, priced as if nothing were cached.
        room = cap - self.spent()
        left = self.credit_room(billing, credit)
        if left is not None:
            room = min(room, left - CREDIT_MARGIN)
        groups = [(self.model, todo)]
        if self.mix:                    # the cheap ones first, so new games never wait for room
            groups = [(SORT_MODEL, [g for g in todo if not self.matters(g)]), (BETTER_MODEL, [g for g in todo if self.matters(g)])]
        send, need = [], 0.0
        for model, group in groups:
            if not group:
                continue
            usd = estimate(group, self.list_text(), model=model)["usd_if_not_cached"]
            need += usd
            fit = int(room / (usd / len(group))) if usd > 0 else len(group)
            if fit >= min(len(group), PER_REQUEST):
                send.append((model, sorted(group, key=lambda g: (g["soon"], -g["reviews"]))[:fit]))
                room -= usd * min(1.0, fit / len(group))
        if not send:
            reason = f"Not enough room under the cap or the credit for the {len(todo):,} games left (about ${need:.2f})."
            if self.meta("stopped") != "capped":
                log.info("Niches: %s", reason)
                if left is None or cap - self.spent() <= left - CREDIT_MARGIN:  # the cap, not the credit
                    notify(CAP_NOTE.format(cap=cap))
            self.meta("stopped", "capped")
            return {**out, "state": "capped", "reason": reason}
        out["sent"] = []
        for model, group in send:
            self.model = model
            est = estimate(group, self.list_text(), model=model)
            sent = self.classify_batch(group)
            self.meta("last_sent", str(int(self.now())))
            out["sent"].append({**sent, "model": model})
            log.info("%s", f"Niches: sent {len(group):,} games to {model} ({sent['requests']:,} requests, back within 24 hours). "
                   f"Estimate ${est['usd_if_cached']:.2f}-${est['usd_if_not_cached']:.2f}; spent so far ${self.spent():.2f} of the ${cap:.2f} cap.")
        return {**out, "state": "running", "reason": f"Claude is sorting {sum(len(g) for _, g in send):,} games (back within 24 hours)."}

    # 7. one at a time, from the dashboard (server/gamedata/nichecheck.py): the owner's games and ideas.
    # Same prompt, list and spend table as the batches, so the cap, the pause and the credit guard
    # cover these too; each is one request with the list cached (~$0.001-0.003).

    def niche_info(self, nid: int | None) -> dict | None:
        if nid is None:
            return None
        row = self.db.execute("SELECT n.id, n.name, n.about, n.family, f.name FROM niches n LEFT JOIN families f ON f.id = n.family "
                              "WHERE n.id = ?", (nid,)).fetchone()
        return None if row is None else {"id": row[0], "name": row[1], "about": row[2] or "", "family": row[3], "familyName": row[4] or ""}

    def placed(self, appid: int) -> dict | None:
        row = self.db.execute("SELECT hash, niche, niche2, proposed, family, at FROM game_niche WHERE appid = ?", (appid,)).fetchone()
        if row is None:
            return None
        fam = self.db.execute("SELECT name FROM families WHERE id = ?", (row[4],)).fetchone() if row[4] else None
        return {"hash": row[0], "niche": self.niche_info(row[1]), "niche2": self.niche_info(row[2]), "proposed": row[3],
                "proposedFamily": fam[0] if fam else None, "at": row[5]}

    def sort_own(self, games: list[dict], stop: tuple[str, str] | None) -> dict:
        """The owner's games: each one's niche, sorting those not sorted yet (or whose text changed) unless
        `stop` (stop_reason) says no. {"games": {appid: {...placed, name}}, "sortedNow": n, "usd": spent, "stopped": reason}."""
        todo = [g for g in games if (self.placed(g["appid"]) or {}).get("hash") != g["hash"]]
        out: dict[str, Any] = {"sortedNow": 0, "usd": 0.0, "stopped": None}
        if todo and stop:
            out["stopped"] = stop[1]
        elif todo:
            before = self.spent()
            out["sortedNow"] = self.classify_sync(todo)["saved"]
            out["usd"] = round(self.spent() - before, 5)
        out["games"] = {str(g["appid"]): {"name": g["name"], **(self.placed(g["appid"]) or {})} for g in games}
        for v in out["games"].values():
            v.pop("hash", None)
        return out

    def idea(self, text: str, stop: tuple[str, str] | None) -> dict:
        """Where a game idea (a sentence or two) would sit: the classify prompt with the idea as the one
        game. Nothing is kept but the spend."""
        if stop:
            raise ClaudeError(stop[1])
        g = {"name": "A game idea", "tags": [], "short": clip(text, MAX_IDEA), "long": None}
        message = self.claude.call("POST", "/messages", self.classify_params([g]))
        usd = self.record("idea", self.answered_by(message), message.get("usage", {}), False)
        answer = next((r for r in answer_json(message).get("games", []) if r.get("i") == 0), None)
        if not answer:
            raise ClaudeError("Claude didn't place the idea; try again")
        niches, fams = self.names()
        clean = lambda x: str(x or "").strip().lstrip("›").strip().lower()[:80]
        n = niches.get(clean(answer.get("niche")))
        n2 = niches.get(clean(answer.get("niche2"))) if n else None
        fam = fams.get(clean(answer.get("family")))
        fam_name = self.db.execute("SELECT name FROM families WHERE id = ?", (fam,)).fetchone() if fam else None
        return {"niche": self.niche_info(n), "niche2": self.niche_info(n2 if n2 != n else None),
                "proposed": None if n else clean(answer.get("niche")) or None,
                "proposedFamily": None if n else (fam_name[0] if fam_name else None),
                "model": message.get("model", self.model), "usd": round(usd, 5)}

    def ideas_today(self) -> int:
        return self.db.execute("SELECT COUNT(*) FROM spend WHERE what = 'idea' AND at > ?", (int(self.now()) - 86400,)).fetchone()[0]

    # status

    def status(self) -> dict:
        q = lambda sql: self.db.execute(sql).fetchone()[0]
        spend = self.db.execute("SELECT what, model, batch, COUNT(*), SUM(input), SUM(output), SUM(cache_read), SUM(cache_write), SUM(usd) "
                                "FROM spend GROUP BY what, model, batch").fetchall()
        return {"families": q("SELECT COUNT(*) FROM families"), "niches": q("SELECT COUNT(*) FROM niches"),
                "sorted": q("SELECT COUNT(*) FROM game_niche"),
                "sorted_with_niche": q("SELECT COUNT(*) FROM game_niche WHERE niche IS NOT NULL"),
                "proposed_waiting": q("SELECT COUNT(*) FROM game_niche WHERE niche IS NULL"),
                "batches_open": q("SELECT COUNT(*) FROM batches WHERE status = 'sent'"),
                "usd_total": round(q("SELECT COALESCE(SUM(usd), 0) FROM spend"), 4),
                "spend": [{"what": w, "model": m, "batch": bool(b), "calls": c, "input": i, "output": o, "cache_read": cr,
                           "cache_write": cw, "usd": round(u, 4)} for w, m, b, c, i, o, cr, cw, u in spend]}


# --- The estimate ------------------------------------------------------------------------------

def estimate(games: list[dict], list_text: str, out_per_game: float = 40, per_request: int = PER_REQUEST,
             long_chars: float | None = None, model: str = SORT_MODEL) -> dict:
    """What classify --batch would cost for these games, before sending anything. Tokens are counted
    roughly from characters. For games whose long text isn't in yet, long_chars (the average among the
    games that have it) stands in; out_per_game is measured by the sample run (the JSON per game)."""
    n = len(games)
    requests = -(-n // per_request)
    have = [g for g in games if g["long"] is not None]
    avg_long = long_chars if long_chars is not None else (sum(len(g["long"]) for g in have) / len(have) if have else MAX_LONG * 0.8)
    chars = sum(len(game_line(0, g)) + 2 + (0 if g["long"] is not None else avg_long + 12) for g in games)
    game_tokens = chars / CHARS_PER_TOKEN
    prefix = (len(CLASSIFY_INTRO) + len(list_text)) / CHARS_PER_TOKEN
    out_tokens = n * out_per_game + requests * (1500 if model in ALWAYS_THINK else 15)  # room for the thinking
    p_in, p_out, p_read, p_write = (x * 0.5 for x in PRICES[model])
    cached = (game_tokens * p_in + requests * prefix * p_read + out_tokens * p_out + 40 * prefix * p_write) / 1e6
    uncached = (game_tokens * p_in + requests * prefix * p_in + out_tokens * p_out) / 1e6
    return {"games": n, "with_long_text": len(have), "avg_long_chars": round(avg_long), "requests": requests,
            "prefix_tokens": round(prefix), "game_tokens": round(game_tokens), "output_tokens": round(out_tokens),
            "usd_if_cached": round(cached, 2), "usd_if_not_cached": round(uncached, 2)}


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="python -m steamdata.niches", description="Sorts recent Steam games into niches with Claude.")
    sub = parser.add_subparsers(dest="cmd", required=True)
    sub.add_parser("status")
    sub.add_parser("estimate")
    d = sub.add_parser("discover")
    d.add_argument("--sample", type=int, default=3000)
    d.add_argument("--target", default="120 to 200")
    d.add_argument("--relist", action="store_true", help="only merge the saved names into families again")
    sp = sub.add_parser("split")
    sp.add_argument("--most", type=int, default=12, help="most niches per family")
    t = sub.add_parser("texts")
    t.add_argument("--limit", type=int, default=0)
    c = sub.add_parser("classify")
    c.add_argument("--sync", action="store_true", help="ask straight away (for a sample) instead of a batch")
    c.add_argument("--batch", action="store_true", help="send every game still to do as one Message Batch")
    c.add_argument("--limit", type=int, default=0)
    c.add_argument("--seed", type=int, default=2)
    c.add_argument("--released", action="store_true", help="only released games (not coming soon)")
    c.add_argument("--min-reviews", type=int, default=0, help="only games with at least this many reviews")
    sub.add_parser("collect")
    sub.add_parser("fold")
    sub.add_parser("auto", help="the unattended job: collect, wait for texts, send, fold; obeys niches.json and the credit")
    args = parser.parse_args(argv)
    logging.basicConfig(level=os.environ.get("LOG_LEVEL", "INFO"), format="%(levelname)s %(name)s: %(message)s")
    steam_db = os.environ.get("DB_PATH", "").strip() or DEFAULT_DB_PATH
    path = os.environ.get("NICHES_DB", "").strip() or DEFAULT_NICHES_DB
    needs_claude = args.cmd in ("discover", "split", "classify", "collect", "fold", "auto")
    store = Niches(path, Claude(os.environ.get("ANTHROPIC_API_KEY", "").strip()) if needs_claude else None)
    try:
        now = time.time()
        if args.cmd == "status":
            out: Any = store.status()
        elif args.cmd == "estimate":
            games = read_games(steam_db, now)
            out = {"all": estimate(games, store.list_text()), "still_to_do": estimate(
                [g for g in games if g["appid"] not in {a for (a,) in store.db.execute("SELECT appid FROM game_niche")}], store.list_text())}
        elif args.cmd == "discover":
            out = store.build_families(args.target) if args.relist else store.discover(read_games(steam_db, now), args.sample, args.target)
        elif args.cmd == "split":
            out = store.split(args.most)
        elif args.cmd == "texts":
            out = store.mark_texts(steam_db, read_games(steam_db, now), args.limit)
        elif args.cmd == "classify":
            if not store.niche_list():
                raise SystemExit("no niches yet: run discover and split first")
            todo = [g for g in store.todo(read_games(steam_db, now))
                    if (not args.released or not g["soon"]) and g["reviews"] >= args.min_reviews]
            if args.sync:
                rng = random.Random(args.seed)
                todo = rng.sample(todo, min(len(todo), args.limit or 400))
                out = store.classify_sync(todo)
            elif args.batch:
                out = store.classify_batch(todo[:args.limit] if args.limit else todo)
            else:
                raise SystemExit("say --sync (a sample, now) or --batch (everything, half price, within 24 hours)")
        elif args.cmd == "collect":
            out = store.collect()
        elif args.cmd == "auto":
            control, cap, billing, credit = guard_inputs()
            hook = (os.environ.get("NICHES_DISCORD_WEBHOOK", "").strip() or os.environ.get("DISCORD_WEBHOOK_URL", "").strip())
            out = store.auto(read_games(steam_db, now), control, cap, lambda text: discord(hook, text),
                             billing=billing, credit=credit)
            write_status(os.environ.get("MARKET_DIR", "").strip() or DEFAULT_MARKET_DIR, store, out, control, cap,
                         store.credit_room(billing, credit))
            if out.get("state") in ("idle", "running", "waiting"):   # not paused, capped or out of credit
                from . import voices    # what players say in each niche: a few niches a run
                try:
                    out["voices"] = voices.run(store, steam_db)
                except Exception:       # an extra on the cards mustn't fail the sorting
                    log.exception("what players say failed")
                from . import effort    # how much work new niches are
                try:
                    out["effort"] = effort.run(store, steam_db)
                except Exception:
                    log.exception("rating the work failed")
        else:
            out = store.fold()
        out = {"result": out, "usd_total": store.status()["usd_total"]} if args.cmd != "status" else out
        print(json.dumps(out, indent=1))
    finally:
        store.close()
    return 0


def guard_inputs(data: str | None = None) -> tuple[dict, float, dict | None, dict | None]:
    """What every niche spend obeys, from the dashboard's files: (niches.json {paused, capUsd, model}, the cap,
    index.json claudeBilling, credit.json). For Niches.stop_reason."""
    data = data or os.environ.get("FEEDBACK_DATA_DIR", "").strip() or DEFAULT_FEEDBACK_DATA
    control = read_json(os.path.join(data, "niches.json")) or {}
    cap = control.get("capUsd")
    cap = float(cap) if isinstance(cap, (int, float)) and cap > 0 else DEFAULT_CAP
    billing = (read_json(os.path.join(data, "index.json")) or {}).get("claudeBilling")
    return control, cap, billing, read_json(os.path.join(data, "credit.json"))


def read_json(path: str) -> Any:
    try:
        with open(path) as f:
            return json.load(f)
    except (OSError, ValueError):
        return None


def write_status(market_dir: str, store: Niches, out: dict, control: dict, cap: float, room: float | None) -> None:
    """niches-status.json.gz beside the market files, for the dashboard's Market section 7 (served by
    the game-data API like them): what the job is doing and why, and the money."""
    import gzip
    st = store.status()
    body = {"at": int(store.now()), "state": out.get("state"), "reason": out.get("reason"), "paused": bool(control.get("paused")),
            "model": store.use_model(control), "cap": cap, "spent": round(st["usd_total"], 4), "creditRoom": None if room is None else round(room, 2),
            "sorted": st["sorted"], "withNiche": st["sorted_with_niche"], "proposed": st["proposed_waiting"],
            "openBatches": st["batches_open"], "queuedForText": out.get("queued_for_text"), "todo": out.get("todo")}
    try:
        os.makedirs(market_dir, exist_ok=True)
        tmp = os.path.join(market_dir, ".niches-status.json.gz")
        with gzip.open(tmp, "wt") as f:
            json.dump(body, f)
        os.replace(tmp, os.path.join(market_dir, "niches-status.json.gz"))
    except OSError as error:
        log.warning("couldn't write the status file: %s", error)


def discord(webhook: str, text: str) -> None:
    log.info("%s", text)
    if not webhook:
        return
    body = json.dumps({"username": "Market niches", "content": text[:1900], "allowed_mentions": {"parse": []}}).encode()
    req = urllib.request.Request(webhook, data=body, method="POST", headers={"Content-Type": "application/json", "User-Agent": "FourGamesSteamData/1.0"})
    try:
        with urllib.request.urlopen(req, timeout=20) as r:
            r.read()
    except Exception as error:  # a failed post mustn't stop the run
        log.warning("posting to Discord failed: %s", error)


def load_for_market(path: str) -> tuple[dict[int, list[int]], dict[str, Any]] | None:
    """For market.py: ({appid: [niche, niche2?]}, {"families": {id: [name, tag]}, "niches": {id: [name,
    family, about, added]}, "alone": {appid: [Claude's own name for it, how many games got that name]}});
    None without the file. "alone" is the games that fit no niche in the list."""
    if not path or not os.path.exists(path):
        return None
    try:
        db = sqlite3.connect(f"file:{path}?mode=ro", uri=True)
    except sqlite3.Error:
        return None
    try:
        fams = {str(i): [n, t] for i, n, t in db.execute("SELECT id, name, tag FROM families")}
        listed = {str(i): [n, f, a, added] for i, n, f, a, added in db.execute("SELECT id, name, family, about, added FROM niches")}
        per = {appid: [n] + ([n2] if n2 else []) for appid, n, n2 in
               db.execute("SELECT appid, niche, niche2 FROM game_niche WHERE niche IS NOT NULL")}
        alone = {appid: [name, n] for appid, name, n in db.execute(
            "SELECT g.appid, g.proposed, c.n FROM game_niche g JOIN (SELECT proposed, COUNT(*) AS n FROM game_niche "
            "WHERE niche IS NULL AND proposed IS NOT NULL GROUP BY proposed) c ON c.proposed = g.proposed WHERE g.niche IS NULL")}
    except sqlite3.Error:
        return None
    finally:
        db.close()
    return per, {"families": fams, "niches": listed, "alone": alone}


if __name__ == "__main__":
    sys.exit(main())
