"""The owner's endpoints, /v1/admin/*, for the feedback dashboard (fourgames.se/fb-dash).

Signing in is the privacy page's Steam sign-in (web.auth_steam, ?return=/fb-dash): an admin is a
valid fg_privacy cookie whose pid is one of GAMEDATA_ADMIN_STEAMIDS' pids (the owner) or on the
owner's team list (DATA_DIR/team.json), worked out again at every request, so taking someone off
the team (or a steamid out of the env list, and restarting) ends their access at once. Their
sign-in lasts 30 days. Every admin
request, GET included, must come from the site (Origin: SITE_ORIGIN); a PUT or POST also needs a JSON body.
401 not_signed_in / 403 not_admin otherwise.

- GET /v1/admin/me: who's signed in (an admin, whether the owner, and until when).
- GET, POST /v1/admin/team and DELETE /v1/admin/team/<pid>: the owner's team list (owner only):
  who else may open the dashboard. Added by Steam profile link, SteamID64 or custom profile name;
  only the pid and the profile's display name are kept, never the steamid. PUT /v1/admin/team/<pid>
  {"areas": [...]} sets what they may open (AREAS); the games' feedback is always theirs to read,
  and without "edit" every write of theirs is refused (403 not_allowed).
- The GitHub proxy, /v1/admin/github/<repo>/<path>: the dashboard's reads and saves of
  fourgames/feedback-data (and its look at fourgames/website's workflow runs), with the server's
  token instead of one kept in the browser. Only the calls the dashboard makes are forwarded
  (ALLOWED below); anything else is 404 not_proxied. GitHub's answer comes back as it is (status,
  body, ETag, Link, rate-limit headers), except that its refusals of the token itself become
  502 github_token_refused / github_forbidden, so the dashboard never mistakes them for its own
  sign-in running out.
- GET /v1/admin/github-check: what the server's token can do.
- GET /v1/admin/sessions, /v1/admin/sessions/<id> and /v1/admin/sessions/<id>/summary: the
  players' sessions, one session in the shape the replay viewer reads, and its "Copy for Claude".
- GET /v1/admin/market/<name>: the Steam market files (overview, growth, games, godot, trends)
  that server/steamdata/market.py builds daily into MARKET_DIR, gzipped as they are on disk.
- GET /v1/admin/creators: the creator list (server/creators/export.py, hourly), gzipped; ?part=streamers the
  Twitch streamers. X-Raw-Size: its unpacked size, for the page's progress.
- GET/POST /v1/admin/creator-skips: the creators ruled out per game (server/creators/skips.py).
- GET /v1/admin/news: the fan mailing list's numbers (server/news writes stats.json), no addresses.
- GET /v1/admin/keys: the key bot's stock per game (server/keybot's SQLite, read-only): how many
  keys are left, how many went out and why. Never a key value.
- /v1/admin/ideas*: the owner's game ideas, scored by Claude against the market files (ideas.py).
- /v1/admin/outreach*: the creator and press emails: drafts, approvals, status (outreach.py).
- /v1/admin/tagcheck: Claude says which of a game's tags (and suggested ones) really fit it (tagcheck.py).
- /v1/admin/niches/mine and /niches/idea: the niche Claude puts our games and a typed game idea in, on the
  Market niche job's spend cap and pause (nichecheck.py).
- POST /v1/admin/players: the game data of the players behind a game's Steam posts, for the chips
  on the dashboard's post cards. The steamids the dashboard sends are only turned into pids, never
  kept or logged.

The logs show the first 8 characters of the admin's pid, paths and sizes; never the token.
"""

from __future__ import annotations

import asyncio
import base64
import json
import logging
import os
import re
import secrets
import sqlite3
import time
from datetime import datetime
from pathlib import Path
from typing import Any
from urllib.parse import urlencode

import aiohttp
from aiohttp import web
from multidict import CIMultiDict

from . import export, ideas, nichecheck, outreach, summary, tagcheck
from . import web as W
from .limits import Refused, read_json
from .signing import PID, make_pid, short, valid_steamid
from .steam import SteamError

log = logging.getLogger("gamedata.admin")

GITHUB_API = "https://api.github.com"
GITHUB_OWNER = "fourgames"
GITHUB = web.AppKey("github", object)

KB = 1024
MB = 1024 * 1024
# A contents answer for a file under 1 MB carries it in base64 (about 1.4 MB); bigger files come
# as a download_url the browser reads from GitHub itself.
GITHUB_MAX_BODY = 8 * MB
# A save: one of the dashboard's own files, in base64, inside a small JSON object.
PUT_CAPS = (2 * MB, 2 * MB)
GITHUB_TIMEOUT = aiohttp.ClientTimeout(total=20, connect=5)
GITHUB_PUT_TIMEOUT = aiohttp.ClientTimeout(total=30, connect=5)
# At most this many calls to GitHub at once (the box has one core).
GITHUB_PARALLEL = 6

# What the proxy forwards, from src/lib/feedback/dashboard.js:
#   feedback-data  GET contents/<file>.json?ref=<main or a commit>   (getJson, saveData's read)
#                  PUT contents/<one of the dashboard's own files>   (saveData)
#                  GET commits?per_page=1                            (apiBase: the newest data commit)
#   website        GET actions/workflows/{feedback,static}.yml/runs?per_page=1   (apiBase)
DATA_FILE = re.compile(r"^contents/(games/[0-9]{1,10}|[a-z0-9][a-z0-9_-]{0,63})\.json$")
WRITABLE = frozenset({"cleared", "credit", "bundles", "competitors", "research"})
WORKFLOW_RUNS = re.compile(r"^actions/workflows/(feedback|static)\.yml/runs$")
REF = re.compile(r"^(main|[0-9a-f]{7,40})$")
PER_PAGE = re.compile(r"^([1-9]|10)$")
SAFE_PATH = re.compile(r"^[A-Za-z0-9_./-]{1,200}$")
ACCEPT = frozenset({"application/vnd.github+json", "application/vnd.github.object+json", "application/json"})
SHA = re.compile(r"^[0-9a-f]{40}$")
BASE64 = re.compile(r"^[A-Za-z0-9+/=\r\n]*$")
# GitHub's headers the dashboard may need (CORS exposes them, see web.on_prepare).
PASS_HEADERS = ("ETag", "Last-Modified", "Link", "Retry-After", "X-RateLimit-Limit", "X-RateLimit-Remaining",
                "X-RateLimit-Reset", "X-RateLimit-Used", "X-RateLimit-Resource", "X-GitHub-Request-Id")
CONDITIONAL = ("If-None-Match", "If-Modified-Since")

SESSION_ID = re.compile(r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$")
BEFORE = re.compile(r"^([0-9]{1,12})(?::([0-9a-f-]{36}))?$")
MAX_LIST = 200
# POST /v1/admin/players: up to 200 steamids (17 digits each, as strings or numbers).
PLAYERS_CAPS = (16 * KB, 16 * KB)
MAX_PLAYERS = 200
RECENT = 10


class GitHub:
    def __init__(self, session: aiohttp.ClientSession, base: str, token: str):
        self.session = session
        self.base = base.rstrip("/")
        self.token = token
        self.parallel = asyncio.Semaphore(GITHUB_PARALLEL)


# Who may


# What the owner can open to each team member, on top of the games' feedback (always open to them).
# A team member without "edit" only looks: every write is refused (POST /players is only a read).
AREAS = {
    "sales": "Sales and wishlists",
    "gamedata": "Game data (players' sessions)",
    "market": "Market and ideas",
    "creators": "Creators and outreach",
    "status": "Services and status (what runs, Claude credit)",
    "edit": "Change things (mark fixed, credit, ideas, emails)",
}
VIEW_AS = "X-View-As"
VIEWER = web.RequestKey("viewer", dict) if hasattr(web, "RequestKey") else "viewer"
SALES_FILES = re.compile(r"^github/feedback-data/contents/(sales|wishlists|steamworks|traffic|refunds)\.json$")


def area_of(path: str) -> str | None:
    """The area an admin path (after /v1/admin/) belongs to; None for what every team member has."""
    first = path.split("/", 1)[0]
    if SALES_FILES.match(path):
        return "sales"
    if first in ("sessions", "players"):
        return "gamedata"
    if first in ("market", "ideas", "tagcheck", "niches"):
        return "market"
    if first in ("creators", "creator-skips", "outreach", "news", "launch", "events", "keys"):
        return "creators"
    if first == "github-check" or path == "github/feedback-data/contents/credit.json":
        return "status"
    return None


class Team:
    """The owner's team: {pid: {"name", "added", "areas"}}, kept in DATA_DIR/team.json."""

    def __init__(self, data_dir: str | Path):
        self.path = Path(data_dir) / "team.json"
        try:
            data = json.loads(self.path.read_text())
        except FileNotFoundError:
            data = {}
        self.members: dict[str, dict[str, Any]] = {
            pid: m for pid, m in data.items() if isinstance(pid, str) and PID.match(pid) and isinstance(m, dict)}

    def __contains__(self, pid: object) -> bool:
        return pid in self.members

    def save(self) -> None:
        self.path.parent.mkdir(parents=True, exist_ok=True)
        temp = self.path.with_name(f".team.{secrets.token_hex(4)}.tmp")
        temp.write_text(json.dumps(self.members, indent=1, sort_keys=True))
        os.replace(temp, self.path)

    def list(self) -> list[dict[str, Any]]:
        return sorted(({"id": pid, **m, "areas": self.areas(pid), "games": self.games(pid)} for pid, m in self.members.items()),
                      key=lambda m: m.get("added", 0))

    def games(self, pid: str) -> list[int] | None:
        """The app ids they may see, None for every game."""
        got = self.members.get(pid, {}).get("games")
        return None if got is None else sorted({g for g in got if isinstance(g, int) and not isinstance(g, bool)})

    def areas(self, pid: str) -> list[str]:
        got = self.members.get(pid, {}).get("areas")
        return [a for a in AREAS if isinstance(got, list) and a in got]


# A Steam profile link (…/profiles/<steamid64> or …/id/<name>), a SteamID64 or a custom profile name.
PROFILE_LINK = re.compile(r"^(?:https?://)?(?:www\.)?steamcommunity\.com/(?:profiles|id)/([^/?#]+)/?(?:[?#].*)?$", re.I)


def require_admin(request: web.Request, areas: bool = True) -> str:
    """The admin's pid. Every admin route goes through here first. areas=False skips a team
    member's area check (require_owner refuses them anyway)."""
    limits = request.app[W.LIMITS]
    W.check_rate(limits.admin_ip, W.ip_key(request), "admin per IP")
    if request.headers.get("Origin", "").rstrip("/") != request.app[W.CONFIG].site_origin:
        raise Refused(403, "bad_origin", "not allowed from this site")
    if request.method not in ("GET", "HEAD") and request.content_type != "application/json":
        raise Refused(415, "unsupported_media_type", "send JSON (Content-Type: application/json)")
    pid = W.signed_in_pid(request)
    if pid is None:
        raise Refused(401, "not_signed_in", "sign in with Steam first")
    if not W.is_admin(request.app, pid):
        log.info("admin call from %s, who isn't an admin", short(pid))
        raise Refused(403, "not_admin", "this Steam account isn't one of the owner's")
    W.check_rate(limits.admin_pid, pid, f"admin calls for {short(pid)}")
    owner = pid in request.app[W.ADMIN_PIDS]
    team = request.app[W.TEAM]
    # The owner previewing a team member's view (the dashboard's "View as"): treated as them, and
    # nothing they do is saved.
    view_as = request.headers.get(VIEW_AS, "").strip()
    if owner and view_as and areas:
        if view_as not in team:
            raise Refused(404, "not_on_team", "that person isn't on the team any more")
        request[VIEWER] = {"pid": view_as, "owner": False, "preview": True}
    else:
        request[VIEWER] = {"pid": pid, "owner": owner, "preview": False}
    viewer = request[VIEWER]
    if areas and not viewer["owner"]:
        # A team member: only the areas the owner gave them.
        path = W.bare_path(request.path).removeprefix(W.ADMIN_PREFIX)
        given = team.areas(viewer["pid"])
        area = area_of(path)
        if area and area not in given:
            raise Refused(403, "not_allowed", f"you don't have access to {AREAS[area].split(' (')[0].lower()}")
        # The creators' pages (outreach, launch checklists, events) cover every game at once.
        if area == "creators" and team.games(viewer["pid"]) is not None:
            raise Refused(403, "not_allowed", "creators cover every game: only for someone with all games")
        if request.method not in ("GET", "HEAD") and path != "players":
            if viewer["preview"]:
                raise Refused(403, "not_allowed", "a preview: nothing is changed")
            if "edit" not in given:
                raise Refused(403, "not_allowed", "you can look here, but not change things")
    return pid


def allowed_games(request: web.Request) -> frozenset[int] | None:
    """The app ids the signed-in person (or the one the owner views as) may see: None for every
    game. A demo comes with its game (GAMEDATA_DEMO_APP_IDS)."""
    viewer = request.get(VIEWER) or {}
    if viewer.get("owner", True):
        return None
    games = request.app[W.TEAM].games(viewer["pid"])
    if games is None:
        return None
    demos = {demo for demo, game in request.app[W.CONFIG].demo_of.items() if game in games}
    return frozenset(games) | demos


def check_game(request: web.Request, app_id: object) -> None:
    games = allowed_games(request)
    if games is not None and app_id not in games:
        raise Refused(403, "not_allowed", "you don't have access to this game")


def require_owner(request: web.Request) -> str:
    pid = require_admin(request, areas=False)
    if pid not in request.app[W.ADMIN_PIDS]:
        raise Refused(403, "not_owner", "only the owner can do this")
    return pid


async def me(request: web.Request) -> web.Response:
    require_admin(request)
    claims = W.cookie_claims(request) or {}
    viewer = request[VIEWER]
    team = request.app[W.TEAM]
    games = None if viewer["owner"] else team.games(viewer["pid"])
    return W.ok({"admin": True, "owner": viewer["owner"], "until": claims.get("e"),
                 "areas": list(AREAS) if viewer["owner"] else team.areas(viewer["pid"]), "games": games,
                 "preview": team.members[viewer["pid"]]["name"] if viewer["preview"] else None})


# The team


async def team(request: web.Request) -> web.Response:
    require_owner(request)
    return W.ok({"members": request.app[W.TEAM].list(), "areas": AREAS})


async def team_add(request: web.Request) -> web.Response:
    owner = require_owner(request)
    body = await read_json(request, 4 * KB, 4 * KB, require_json_type=True)
    who = body.get("who")
    if not isinstance(who, str) or not who.strip() or len(who) > 200:
        raise Refused(400, "bad_request", 'send {"who": "<Steam profile link, SteamID64 or profile name>"}')
    who = who.strip()
    link = PROFILE_LINK.match(who)
    if link:
        who = link.group(1)
    try:
        found = await request.app[W.STEAM].profile(who)
    except SteamError as error:
        log.info("team add: Steam unavailable (%s)", error)
        raise Refused(502, "steam_unavailable", "Steam didn't answer; try again") from None
    if found is None:
        raise Refused(404, "no_such_profile", "no Steam account by that name: paste their profile link instead")
    steamid, name = found
    pid = make_pid(request.app[W.CONFIG].pepper, steamid)
    del steamid
    if pid in request.app[W.ADMIN_PIDS]:
        raise Refused(409, "is_owner", "that's one of the owner's own accounts")
    members = request.app[W.TEAM]
    if pid not in members:
        members.members[pid] = {"name": name or "Steam user", "added": int(time.time()), "areas": [], "games": []}
        members.save()
        log.info("%s added %s to the team", short(owner), short(pid))
    return W.ok({"member": {"id": pid, **members.members[pid]}, "members": members.list()}, 201)


async def team_update(request: web.Request) -> web.Response:
    owner = require_owner(request)
    pid = request.match_info["pid"]
    members = request.app[W.TEAM]
    if pid not in members:
        raise Refused(404, "not_on_team", "not on the team")
    body = await read_json(request, 16 * KB, 16 * KB, require_json_type=True)
    if not body or not set(body) <= {"areas", "games"}:
        raise Refused(400, "bad_request", 'send {"areas": [...]} and/or {"games": [app ids] or null}')
    member = members.members[pid]
    if "areas" in body:
        areas = body["areas"]
        if not isinstance(areas, list) or not all(a in AREAS for a in areas):
            raise Refused(400, "bad_request", f'areas: a list, each one of {", ".join(AREAS)}')
        member["areas"] = [a for a in AREAS if a in areas]
    if "games" in body:
        games = body["games"]
        if games is not None and (not isinstance(games, list) or len(games) > 500 or not all(
                isinstance(g, int) and not isinstance(g, bool) and 0 < g < 10**10 for g in games)):
            raise Refused(400, "bad_request", "games: a list of Steam app ids, or null for every game")
        member["games"] = None if games is None else sorted(set(games))
    members.save()
    log.info("%s gave %s: %s; games %s", short(owner), short(pid), ", ".join(members.areas(pid)) or "the feedback only",
             "all" if members.games(pid) is None else len(members.games(pid)))
    return W.ok({"members": members.list()})


async def team_remove(request: web.Request) -> web.Response:
    owner = require_owner(request)
    pid = request.match_info["pid"]
    members = request.app[W.TEAM]
    if pid not in members:
        raise Refused(404, "not_on_team", "not on the team")
    del members.members[pid]
    members.save()
    log.info("%s took %s off the team", short(owner), short(pid))
    return W.ok({"members": members.list()})


# The GitHub proxy


def allowed(method: str, repo: str, path: str, query) -> dict[str, str]:
    """The query to send on, if the dashboard makes this call; Refused otherwise."""
    def params(**rules: re.Pattern) -> dict[str, str]:
        out: dict[str, str] = {}
        for key in query:
            rule = rules.get(key)
            values = query.getall(key)
            if rule is None or len(values) != 1 or not rule.match(values[0]):
                raise Refused(400, "bad_query", f"the dashboard doesn't send {key}= like that here")
            out[key] = values[0]
        return out

    if repo == "feedback-data":
        file = DATA_FILE.match(path)
        if file and method == "GET":
            return params(ref=REF)
        if file and method == "PUT" and file.group(1) in WRITABLE:
            return params()
        if path == "commits" and method == "GET":
            return params(per_page=PER_PAGE)
    elif repo == "website":
        if WORKFLOW_RUNS.match(path) and method == "GET":
            return params(per_page=PER_PAGE)
    raise Refused(404, "not_proxied", "the dashboard's proxy doesn't forward that")


async def save_body(request: web.Request) -> dict[str, Any]:
    """A save (contents PUT) as the dashboard sends it, checked: {message, branch: "main", sha?, content}."""
    body = await read_json(request, *PUT_CAPS, require_json_type=True)
    if not set(body) <= {"message", "branch", "sha", "content"}:
        raise Refused(400, "bad_request", "a save is {message, branch, sha, content}")
    message, content, sha = body.get("message"), body.get("content"), body.get("sha")
    if not isinstance(message, str) or not 1 <= len(message) <= 500:
        raise Refused(400, "bad_request", "message must be a commit message")
    if body.get("branch") != "main":
        raise Refused(400, "bad_request", 'branch must be "main"')
    if sha is not None and (not isinstance(sha, str) or not SHA.match(sha)):
        raise Refused(400, "bad_request", "sha must be the file's blob sha")
    if not isinstance(content, str) or not BASE64.match(content):
        raise Refused(400, "bad_request", "content must be the file in base64")
    return {k: v for k, v in body.items() if v is not None}


def github_of(request: web.Request) -> GitHub:
    github: GitHub = request.app[GITHUB]
    if not github.token:
        raise Refused(503, "github_not_configured",
                      "the server has no GitHub token (GAMEDATA_GITHUB_TOKEN or GH_TOKEN in its environment)")
    return github


async def ask_github(github: GitHub, method: str, url: str, headers: dict[str, str],
                     body: dict[str, Any] | None = None) -> tuple[int, Any, bytes]:
    """(status, headers, body) of one call to GitHub, the body capped at GITHUB_MAX_BODY."""
    headers = {**headers, "Authorization": f"Bearer {github.token}", "X-GitHub-Api-Version": "2022-11-28",
               "User-Agent": "fourgames-gamedata"}
    timeout = GITHUB_PUT_TIMEOUT if method == "PUT" else GITHUB_TIMEOUT
    try:
        async with github.parallel, github.session.request(method, url, headers=headers, json=body,
                                                           timeout=timeout, allow_redirects=False) as response:
            data = bytearray()
            async for chunk in response.content.iter_chunked(64 * KB):
                data += chunk
                if len(data) > GITHUB_MAX_BODY:
                    raise Refused(502, "github_too_large", "GitHub's answer is too large to pass on")
            return response.status, response.headers, bytes(data)
    except TimeoutError:
        raise Refused(504, "github_timeout", "GitHub didn't answer in time; try again") from None
    except aiohttp.ClientError as error:
        log.warning("github %s: %s", method, type(error).__name__)
        raise Refused(502, "github_unavailable", "GitHub can't be reached; try again") from None


def github_message(body: bytes) -> str:
    try:
        message = json.loads(body).get("message")
    except (ValueError, AttributeError):
        return ""
    return message[:300] if isinstance(message, str) else ""


# A team member limited to some games gets the shared data files cut down to those games, and
# their saves merged into the rest (so they can't wipe what they can't see).
def _keys(data: Any, ok) -> Any:
    return {k: v for k, v in data.items() if ok(k)} if isinstance(data, dict) else {}


def _apps(data: Any, ok) -> Any:
    if isinstance(data, dict):
        data = {**data, "apps": _keys(data.get("apps"), ok)}
    return data


def _game_list(data: Any, games: frozenset[int] | None) -> Any:
    if games is not None and isinstance(data, dict) and isinstance(data.get("games"), list):
        data = {**data, "games": [g for g in data["games"] if isinstance(g, dict) and g.get("appId") in games]}
    return data


def _sales(data: Any, ok) -> Any:
    if not isinstance(data, dict):
        return data
    days = {d: _keys(apps, ok) for d, apps in (data.get("days") or {}).items()}
    return {**data, "days": {d: apps for d, apps in days.items() if apps}, "apps": _keys(data.get("apps"), ok)}


# What a game's own file (games/<id>.json) holds that belongs to "sales".
SALES_KEYS = ("refundStats",)

CUT_DOWN = {
    "index": lambda data, games, ok: _game_list(data, games),
    "research-index": lambda data, games, ok: _game_list(data, games),
    "cleared": lambda data, games, ok: _keys(data, ok),
    "competitors": lambda data, games, ok: _keys(data, ok),
    "bundles": lambda data, games, ok: _keys(data, ok),
    "research": lambda data, games, ok: _keys(data, ok),
    "sales": lambda data, games, ok: _sales(data, ok),
    "wishlists": lambda data, games, ok: _apps(data, ok),
    "traffic": lambda data, games, ok: _apps(data, ok),
    "steamworks": lambda data, games, ok: _apps(data, ok),
    "credit": lambda data, games, ok: data,
}
# The files kept per game ({app id: …}) that a game-limited team member may save to.
MERGED = frozenset({"cleared", "competitors", "bundles", "research"})


def key_ok(games: frozenset[int]):
    return lambda key: isinstance(key, str) and key.isdigit() and int(key) in games


def file_json(meta: dict[str, Any]) -> Any:
    return json.loads(base64.b64decode(meta.get("content") or ""))


async def read_file(github: GitHub, url: str) -> tuple[int, dict[str, Any] | None, Any]:
    """(status, contents meta, parsed file) of a data file, read in full (a big one from its
    download link) so it can be cut down or merged."""
    status, _, data = await ask_github(github, "GET", url, {"Accept": "application/vnd.github.object+json"})
    if status != 200:
        return status, None, None
    meta = json.loads(data)
    if not meta.get("content") and meta.get("download_url"):
        raw_status, _, raw = await ask_github(github, "GET", meta["download_url"], {"Accept": "application/vnd.github.raw"})
        if raw_status != 200:
            raise Refused(502, "github_unavailable", f"GitHub had a problem (HTTP {raw_status}); try again")
        return status, meta, json.loads(raw)
    return status, meta, file_json(meta)


def encode(value: Any) -> str:
    return base64.b64encode((json.dumps(value, indent=1, ensure_ascii=False) + "\n").encode()).decode()


async def limited_file(request: web.Request, games: frozenset[int] | None, name: str, url: str) -> web.Response:
    """A data file, read for a team member: cut down to their games (None: every game), and the
    game list without the services' state unless they have "status"."""
    github = github_of(request)
    try:
        status, meta, data = await read_file(github, url)
    except ValueError:
        raise Refused(502, "github_unavailable", "GitHub sent something that isn't JSON; try again") from None
    if meta is None:
        if status == 404:
            raise Refused(404, "not_found", "no such file yet")
        raise Refused(502, "github_unavailable", f"GitHub had a problem (HTTP {status}); try again")
    data = CUT_DOWN[name](data, games, key_ok(games) if games is not None else (lambda key: True))
    viewer = request[VIEWER]
    if name == "index" and isinstance(data, dict) and "status" not in request.app[W.TEAM].areas(viewer["pid"]):
        data = {k: v for k, v in data.items() if k not in ("status", "creditAlert", "claudeBilling")}
    content = encode(data)
    out = {k: meta.get(k) for k in ("name", "path", "sha", "type")}
    out.update({"content": content, "encoding": "base64", "size": len(content), "download_url": None})
    return web.json_response(out, headers={"Cache-Control": "no-store"})


async def game_file_without_sales(request: web.Request, url: str) -> web.Response:
    """A game's file for someone without "sales": its sales numbers taken out. Only a file too big
    to read here (a research game's, over 8 MB, which has none) goes as it is, by its link."""
    github = github_of(request)
    status, _, data = await ask_github(github, "GET", url, {"Accept": "application/vnd.github.object+json"})
    if status != 200:
        raise Refused(404 if status == 404 else 502, "not_found" if status == 404 else "github_unavailable",
                      "no such file yet" if status == 404 else f"GitHub had a problem (HTTP {status}); try again")
    try:
        meta = json.loads(data)
        game = None
        if meta.get("content"):
            game = file_json(meta)
        elif meta.get("download_url") and (meta.get("size") or 0) <= GITHUB_MAX_BODY:
            raw_status, _, raw = await ask_github(github, "GET", meta["download_url"], {"Accept": "application/vnd.github.raw"})
            if raw_status != 200:
                raise Refused(502, "github_unavailable", f"GitHub had a problem (HTTP {raw_status}); try again")
            game = json.loads(raw)
        if game is not None:
            if isinstance(game, dict):
                for key in SALES_KEYS:
                    game.pop(key, None)
            meta = {**{k: meta.get(k) for k in ("name", "path", "sha", "type")},
                    "content": encode(game), "encoding": "base64", "download_url": None}
    except ValueError:
        raise Refused(502, "github_unavailable", "GitHub sent something that isn't JSON; try again") from None
    return web.json_response(meta, headers={"Cache-Control": "no-store"})


async def merged_save(request: web.Request, games: frozenset[int], name: str, path: str,
                      body: dict[str, Any]) -> dict[str, Any]:
    """A game-limited team member's save: their games' entries from what they sent, everything
    else as it is on GitHub now. 409 when the file changed since they read it (the dashboard reads
    it again and retries)."""
    github = github_of(request)
    url = f"{github.base}/repos/{GITHUB_OWNER}/feedback-data/{path}?ref=main"
    status, meta, current = await read_file(github, url)
    if status not in (200, 404):
        raise Refused(502, "github_unavailable", f"GitHub had a problem (HTTP {status}); try again")
    sha = meta.get("sha") if meta else None
    if body.get("sha") != sha:
        raise Refused(409, "changed", "the file changed in the meantime; try again")
    try:
        sent = file_json(body)
    except ValueError:
        raise Refused(400, "bad_request", "content must be base64 of a JSON object") from None
    ok = key_ok(games)
    merged = {**{k: v for k, v in (current or {}).items() if not ok(k)}, **_keys(sent, ok)}
    return {**body, "content": encode(merged), **({"sha": sha} if sha else {})}


async def github_proxy(request: web.Request) -> web.StreamResponse:
    pid = require_admin(request)
    github = github_of(request)
    rest = W.bare_path(request.rel_url.raw_path)[len("/v1/admin/github/"):]
    repo, _, path = rest.partition("/")
    if not SAFE_PATH.match(rest) or ".." in rest or "//" in rest:
        raise Refused(404, "not_proxied", "the dashboard's proxy doesn't forward that")
    query = allowed(request.method, repo, path, request.rel_url.query)
    body = await save_body(request) if request.method == "PUT" else None
    games = allowed_games(request)
    file = DATA_FILE.match(path) if repo == "feedback-data" else None
    if file and not request[VIEWER]["owner"]:
        name = file.group(1)
        if name.startswith("games/"):
            if games is not None:
                check_game(request, int(name[len("games/"):]))
            if request.method == "GET" and "sales" not in request.app[W.TEAM].areas(request[VIEWER]["pid"]):
                url = f"{github.base}/repos/{GITHUB_OWNER}/{repo}/{path}" + (f"?{urlencode(query)}" if query else "")
                return await game_file_without_sales(request, url)
        elif request.method == "GET":
            if games is not None and name not in CUT_DOWN:
                raise Refused(403, "not_allowed", "you don't have access to this file")
            if games is not None or name == "index":
                url = f"{github.base}/repos/{GITHUB_OWNER}/{repo}/{path}" + (f"?{urlencode(query)}" if query else "")
                log.info("github GET %s/%s for %s, cut down", repo, path, short(pid))
                return await limited_file(request, games, name, url)
        elif games is None:
            pass
        elif name in MERGED:
            body = await merged_save(request, games, name, path, body)
        else:
            raise Refused(403, "not_allowed", "only the owner can change this")

    accept = request.headers.get("Accept", "")
    headers = {"Accept": accept if accept in ACCEPT else "application/vnd.github+json"}
    if request.method == "GET":
        for name in CONDITIONAL:
            value = request.headers.get(name)
            if value and len(value) <= 200:
                headers[name] = value
    url = f"{github.base}/repos/{GITHUB_OWNER}/{repo}/{path}" + (f"?{urlencode(query)}" if query else "")
    status, upstream, data = await ask_github(github, request.method, url, headers, body)
    log.info("github %s %s/%s for %s: %d, %d bytes", request.method, repo, path, short(pid), status, len(data))
    if request.method == "PUT" and not request[VIEWER]["owner"] and status in (200, 201):
        # GitHub's answer links to the whole saved file (with a key): not for a team member.
        try:
            answer = json.loads(data)
            answer["content"] = {"sha": (answer.get("content") or {}).get("sha")}
            data = json.dumps(answer).encode()
        except (ValueError, AttributeError, TypeError):
            data = b"{}"
    if games is not None and repo == "feedback-data" and path == "commits" and status == 200:
        # Only when the data last changed: a commit's message can name another game's bug.
        try:
            data = json.dumps([{"sha": c["sha"], "commit": {"committer": {"date": c["commit"]["committer"]["date"]}}}
                               for c in json.loads(data)]).encode()
        except (ValueError, KeyError, TypeError):
            data = b"[]"
        upstream = CIMultiDict(upstream)
        upstream.popall("ETag", None)

    reset = upstream.get("X-RateLimit-Reset")
    # The hourly limit (403 with none remaining) or a "secondary" one (403 or 429 with Retry-After).
    if status == 429 or (status == 403 and (upstream.get("X-RateLimit-Remaining") == "0" or "Retry-After" in upstream)):
        wait = upstream.get("Retry-After") or (str(max(1, int(reset) - int(time.time()))) if (reset or "").isdigit() else "60")
        raise Refused(429, "rate_limited", "GitHub's rate limit for the server's token is used up; try again later",
                      {"Retry-After": wait, **({"X-RateLimit-Reset": reset} if reset else {})})
    if status == 401:
        log.warning("github refused the token (401)")
        raise Refused(502, "github_token_refused",
                      "GitHub refused the server's token (GAMEDATA_GITHUB_TOKEN or GH_TOKEN): it's wrong, expired or revoked")
    if status == 403:
        needs = upstream.get("X-Accepted-GitHub-Permissions")
        log.warning("github said 403 to %s %s/%s", request.method, repo, path)
        raise Refused(502, "github_forbidden",
                      f"GitHub says the server's token can't do this ({github_message(data) or 'HTTP 403'})"
                      + (f"; it needs {needs}" if needs else ""))
    if status >= 500:
        raise Refused(502, "github_unavailable", f"GitHub had a problem (HTTP {status}); try again")

    response = web.Response(status=status, body=data if status != 304 else None)
    response.content_type = (upstream.get("Content-Type") or "application/json").split(";")[0]
    response.charset = "utf-8"
    for name in PASS_HEADERS:
        if name in upstream:
            response.headers[name] = upstream[name]
    # A commit's files never change: the browser may keep them as GitHub says (private, a minute).
    if request.method == "GET" and status in (200, 304) and "Cache-Control" in upstream:
        response.headers["Cache-Control"] = upstream["Cache-Control"]
    return response


async def github_check(request: web.Request) -> web.Response:
    """What the server's token can do for the dashboard: read feedback-data, read website's runs.
    Writing can't be tried without writing; a classic token's scopes (X-OAuth-Scopes) say it."""
    require_admin(request)
    github = github_of(request)
    repo = f"{github.base}/repos/{GITHUB_OWNER}"
    calls = {
        "feedback_data": f"{repo}/feedback-data",
        "feedback_data_contents": f"{repo}/feedback-data/contents/index.json?ref=main",
        "website_runs": f"{repo}/website/actions/workflows/feedback.yml/runs?per_page=1",
    }
    accept = {"Accept": "application/vnd.github.object+json"}
    answers = await asyncio.gather(*(ask_github(github, "GET", url, accept) for url in calls.values()),
                                   return_exceptions=True)
    statuses: dict[str, int | str] = {}
    scopes = None
    for name, answer in zip(calls, answers):
        if isinstance(answer, Refused):
            statuses[name] = answer.error
            continue
        if isinstance(answer, BaseException):
            raise answer
        status, headers, _ = answer
        statuses[name] = status
        scopes = headers.get("X-OAuth-Scopes", scopes)
    can = {"read_data": statuses["feedback_data_contents"] == 200, "read_runs": statuses["website_runs"] == 200,
           "write_data": ("repo" in [s.strip() for s in scopes.split(",")]) if scopes is not None else None}
    problems = []
    if 401 in statuses.values():
        problems.append("GitHub refuses the token")
    if not can["read_data"]:
        problems.append("it can't read fourgames/feedback-data (needs Contents: Read and write on it)")
    if not can["read_runs"]:
        problems.append("it can't read fourgames/website's workflow runs (needs Actions: Read on it)")
    if can["write_data"] is None and can["read_data"]:
        problems.append("whether it can save (Contents: Read and write on feedback-data) shows at the first save")
    return W.ok({"statuses": statuses, "scopes": scopes, "can": can,
                 "message": "; ".join(problems) if problems else "the token does everything the dashboard needs"})


# Sessions


def list_query(request: web.Request) -> dict[str, Any]:
    query = request.rel_url.query
    out: dict[str, Any] = {"app_id": None, "test": None, "limit": 50, "before": None}
    app_id = query.get("app_id", "")
    if app_id:
        if not app_id.isdigit() or len(app_id) > 10:
            raise Refused(400, "bad_request", "app_id must be a Steam app id")
        out["app_id"] = int(app_id)
    test = query.get("test", "").lower()
    if test in ("1", "true", "test"):
        out["test"] = True
    elif test in ("0", "false", "real"):
        out["test"] = False
    elif test not in ("", "all"):
        raise Refused(400, "bad_request", "test must be 1 (test sessions), 0 (real ones) or left out (both)")
    limit = query.get("limit", "")
    if limit:
        if not limit.isdigit() or not 1 <= int(limit) <= MAX_LIST:
            raise Refused(400, "bad_request", f"limit must be 1 to {MAX_LIST}")
        out["limit"] = int(limit)
    before = query.get("before", "")
    if before:
        match = BEFORE.match(before)
        if not match:
            raise Refused(400, "bad_request", "before must be the next value of the previous page")
        out["before"] = (int(match.group(1)), match.group(2) or "")
    return out


async def sessions(request: web.Request) -> web.Response:
    pid = require_admin(request)
    store = request.app[W.STORE]
    query = list_query(request)
    games = allowed_games(request)
    if query["app_id"] is not None:
        check_game(request, query["app_id"])
    rows, more = store.list_sessions(**query, app_ids=None if games is None else sorted(games))
    log.info("sessions list for %s: %d", short(pid), len(rows))
    apps = [a for a in store.session_apps() if games is None or a["app_id"] in games]
    return W.ok({"sessions": rows, "next": f"{more[0]}:{more[1]}" if more else None, "apps": apps})


async def one_session(request: web.Request) -> dict[str, Any]:
    session_id = request.match_info["session_id"]
    if not SESSION_ID.match(session_id):
        raise Refused(404, "not_found", "no session with that id")
    try:
        found = await asyncio.to_thread(export.session, request.app[W.CONFIG].data_dir, session_id)
    except export.SessionTooLarge:
        raise Refused(413, "too_large", "this session's events are too large to put together here") from None
    if found is None:
        raise Refused(404, "not_found", "no session with that id")
    check_game(request, found.get("app_id"))
    return found


async def session_detail(request: web.Request) -> web.Response:
    pid = require_admin(request)
    found = await one_session(request)
    log.info("session %s for %s: %d events", found["session_id"][:8], short(pid), len(found["events"]))
    response = W.ok({"session": found})
    response.enable_compression()
    return response


async def session_summary(request: web.Request) -> web.Response:
    pid = require_admin(request)
    found = await one_session(request)
    text = await asyncio.to_thread(summary.build, found)
    log.info("session summary %s for %s: %d bytes", found["session_id"][:8], short(pid), len(text))
    return web.Response(text=text, content_type="text/plain", charset="utf-8")


async def players(request: web.Request) -> web.Response:
    """{"steamids": [...], "app_id"?} -> {"players": {steamid: ...}}: see Store.players. Keyed by
    the steamids the dashboard sent (the server has none of its own); repeats count once."""
    pid = require_admin(request)
    body = await read_json(request, *PLAYERS_CAPS, require_json_type=True)
    if not set(body) <= {"steamids", "app_id"}:
        raise Refused(400, "bad_request", "send {steamids, app_id}")
    steamids = body.get("steamids")
    if not isinstance(steamids, list) or len(steamids) > MAX_PLAYERS:
        raise Refused(400, "bad_request", f"steamids must be a list of at most {MAX_PLAYERS} SteamID64s")
    app_id = body.get("app_id")
    if app_id is not None and (not isinstance(app_id, int) or isinstance(app_id, bool) or not 0 < app_id < 10**10):
        raise Refused(400, "bad_request", "app_id must be a Steam app id")
    if allowed_games(request) is not None:
        check_game(request, app_id)
    pepper = request.app[W.CONFIG].pepper
    by_pid: dict[str, str] = {}
    for index, value in enumerate(steamids):
        steamid = valid_steamid(value)
        if steamid is None:
            raise Refused(400, "bad_steamid", f"steamids[{index}] isn't a SteamID64 (17 digits)")
        by_pid[make_pid(pepper, steamid)] = steamid
    found = request.app[W.STORE].players(list(by_pid), app_id, RECENT)
    if allowed_games(request) is not None:
        # Someone limited to some games doesn't learn who plays the others.
        found = {p: entry for p, entry in found.items() if "other_games_sessions" not in entry}
    log.info("players for %s: %d steamids, %d with data or an opt-out", short(pid), len(by_pid), len(found))
    return W.ok({"players": {by_pid[p]: entry for p, entry in found.items()}})


# Plumbing


def github_context(base: str):
    async def context(app: web.Application):
        session = aiohttp.ClientSession()
        app[GITHUB] = GitHub(session, base, app[W.CONFIG].github_token)
        yield
        await session.close()
    return context


# The Steam market files (server/steamdata/market.py writes them; this only reads).


# niches-status: what the Market niche job (steamdata/niches.py auto) is doing, rewritten every 10 minutes.
MARKET_FILES = frozenset({"overview", "growth", "games", "godot", "trends", "upcoming", "niches-status"})
MARKET_DIR = "/srv/fourgames/steamdata/market"


async def market(request: web.Request) -> web.Response:
    require_admin(request)
    name = request.match_info["name"].removesuffix(".json")
    if name not in MARKET_FILES:
        raise Refused(404, "not_found", "no such market file")
    path = os.path.join(os.environ.get("MARKET_DIR", "").strip() or MARKET_DIR, f"{name}.json.gz")
    try:
        with open(path, "rb") as f:
            body = await asyncio.to_thread(f.read)
    except FileNotFoundError:
        raise Refused(404, "not_built", "the market files aren't built yet (steamdata-market.timer)") from None
    # Already gzipped: the browser unpacks it. The files change once a day.
    return web.Response(body=body, content_type="application/json",
                        headers={"Content-Encoding": "gzip", "Cache-Control": "private, max-age=300"})


# The creator list (server/creators/export.py writes it after every hourly run; this only reads).
CREATORS_FILE = "/srv/fourgames/creators/export/creators.json.gz"


async def creators(request: web.Request) -> web.Response:
    """?part=streamers: the Twitch streamers, written to their own file beside it (export.py)."""
    require_admin(request)
    path = os.environ.get("CREATORS_FILE", "").strip() or CREATORS_FILE
    if request.query.get("part") == "streamers":
        path = os.path.join(os.path.dirname(path), "streamers.json.gz")
    try:
        with open(path, "rb") as f:
            body = await asyncio.to_thread(f.read)
    except FileNotFoundError:
        raise Refused(404, "not_built", "the creator list isn't built yet (creators.timer)") from None
    # X-Raw-Size: the unpacked size (gzip's last 4 bytes), so the page can show how much is left -
    # what it reads is unpacked, and Content-Length counts the packed bytes.
    raw = int.from_bytes(body[-4:], "little") if len(body) >= 4 else 0
    # Creators' emails: never cached anywhere but this browser, and only briefly.
    return web.Response(body=body, content_type="application/json",
                        headers={"Content-Encoding": "gzip", "Cache-Control": "private, max-age=60", "X-Raw-Size": str(raw)})


# The fan mailing list's numbers (server/news writes them after every change; this only reads).
NEWS_STATS_FILE = "/srv/fourgames/news/stats.json"


async def news(request: web.Request) -> web.Response:
    require_admin(request)
    path = os.environ.get("NEWS_STATS_FILE", "").strip() or NEWS_STATS_FILE
    try:
        with open(path, "rb") as f:
            body = await asyncio.to_thread(f.read)
    except FileNotFoundError:
        raise Refused(404, "not_built", "the mailing list isn't running yet (news.service)") from None
    return web.Response(body=body, content_type="application/json", headers={"Cache-Control": "private, max-age=60"})


# The key bot's stock (server/keybot keeps it in its own SQLite file; both services run as the same
# user). Read-only, counts only: no key value is ever read here, let alone sent.
KEYBOT_DB = "/srv/fourgames/keybot/keys.db"
KEY_REASONS = ("member", "creator", "press", "manual")
# What a key does when it is activated (keybot/db.py KINDS): an ordinary release key, a release
# state override key (plays before release, kept for creators and press), or a developer autogrant.
KEY_KINDS = ("release", "override", "dev")
STOCK_SQL = """SELECT g.id, g.name, g.steam_app_id, g.public, g.per_user_limit,
                      COUNT(k.id) AS total,
                      SUM(k.status = 'available') AS available,
                      SUM(k.status = 'available' AND k.kind = 'release') AS release_left,
                      SUM(k.status = 'available' AND k.kind = 'override') AS override_left,
                      SUM(k.status = 'available' AND k.kind = 'dev') AS dev_left,
                      SUM(k.reason = 'member') AS member,
                      SUM(k.reason = 'creator') AS creator,
                      SUM(k.reason = 'press') AS press,
                      SUM(k.reason = 'manual') AS manual,
                      MAX(k.added_at) AS last_added,
                      (SELECT COUNT(*) FROM requests r WHERE r.game_id = g.id
                          AND r.status IN ('open', 'processing')) AS open_requests
               FROM games g LEFT JOIN keys k ON k.game_id = g.id
               GROUP BY g.id ORDER BY g.name"""


def epoch(stamp: str | None) -> int | None:
    """The bot keeps times as ISO strings; the dashboard reads unix seconds."""
    try:
        return int(datetime.fromisoformat(stamp).timestamp())
    except (TypeError, ValueError):
        return None


def read_key_stock(path: str) -> list[dict[str, Any]]:
    db = sqlite3.connect(f"file:{path}?mode=ro", uri=True, timeout=5)
    try:
        db.row_factory = sqlite3.Row
        rows = db.execute(STOCK_SQL).fetchall()
    finally:
        db.close()
    games = []
    for r in rows:
        given = {reason: int(r[reason] or 0) for reason in KEY_REASONS}
        games.append({
            "name": r["name"],
            "appId": r["steam_app_id"],
            "total": int(r["total"] or 0),
            "available": int(r["available"] or 0),
            "given": given,
            "givenTotal": sum(given.values()),
            "left": {kind: int(r[f"{kind}_left"] or 0) for kind in KEY_KINDS},
            "openRequests": int(r["open_requests"] or 0),
            "public": bool(r["public"]),
            "perUserLimit": int(r["per_user_limit"] or 0),
            "lastAdded": epoch(r["last_added"]),
        })
    return games


async def keys(request: web.Request) -> web.Response:
    require_admin(request)
    path = os.environ.get("KEYBOT_DB", "").strip() or KEYBOT_DB
    try:
        games = await asyncio.to_thread(read_key_stock, path)
    except sqlite3.OperationalError as error:
        # A database from before the key kinds is brought up to date by the bot itself, at its next
        # start; say so rather than claiming there is no database at all.
        if "no such column" in str(error) or "no such table" in str(error):
            raise Refused(503, "old_db", "the key bot's database is older than this page; "
                                         "restart keybot.service") from None
        raise Refused(404, "not_built", "the key bot has no database yet (keybot.service)") from None
    return web.json_response({"generated": int(time.time()), "games": games},
                             headers={"Cache-Control": "private, max-age=30"})


def add_routes(app: web.Application, prefix: str) -> None:
    v1 = f"{prefix}/v1/admin"
    add = app.router.add_route
    add("GET", f"{v1}/me", me)
    add("GET", f"{v1}/team", team)
    add("POST", f"{v1}/team", team_add)
    add("PUT", f"{v1}/team/{{pid}}", team_update)
    add("DELETE", f"{v1}/team/{{pid}}", team_remove)
    add("GET", f"{v1}/github-check", github_check)
    add("GET", f"{v1}/github/{{repo}}/{{path:.+}}", github_proxy)
    add("PUT", f"{v1}/github/{{repo}}/{{path:.+}}", github_proxy)
    add("GET", f"{v1}/sessions", sessions)
    add("GET", f"{v1}/sessions/{{session_id}}", session_detail)
    add("GET", f"{v1}/sessions/{{session_id}}/summary", session_summary)
    add("POST", f"{v1}/players", players)
    add("GET", f"{v1}/market/{{name}}", market)
    add("GET", f"{v1}/creators", creators)
    add("GET", f"{v1}/news", news)
    add("GET", f"{v1}/keys", keys)
    ideas.add_routes(app, v1)
    tagcheck.add_routes(app, v1)
    nichecheck.add_routes(app, v1)
    outreach.add_routes(app, v1)
    add("OPTIONS", f"{v1}/{{rest:.*}}", W.preflight)
