"""Outreach: short, one-to-one emails to the creators and press on our lists, in small daily drips.

How it works:
  1. On the dashboard (Creators page, Outreach) the owner picks a game and recipients (the best
     creators for it, or press filtered by country and language), writes a subject and a short body
     with placeholders, and saves a draft. Each recipient gets their own message, filled in here.
  2. The owner reads the previews and approves the batch. Nothing is sent before that.
  3. send.py (creators-send.timer) sends approved messages slowly: at most DAILY_MAX a day across all
     campaigns, only in sending hours, spread out, one at a time. It also reads the inbox for replies,
     opt-outs ("no", "unsubscribe"...) and bounces, and marks the messages.

Rules that always hold, whatever a campaign says:
  - Never to an address that opted out or bounced (the suppress table), ever again.
  - Never twice to the same address within RECONTACT_DAYS, across all campaigns.
  - Every email carries a List-Unsubscribe header (send.py), so there is always a way to say no.

Placeholders in the subject and body: {name} (a creator's first name when we're sure of it, see
first_name(); else the channel; for press the outlet), {game}, {steam} (the store
link with this campaign's UTM tags, see steam_link()), {press} (the game's press page on
press.fourgames.se), {their_game} (for a creator: the game they covered that is most like the
campaign's game, by Steam tags; for press: empty), {pitch} (what you do in the game, in the
store's own words: its Steam short description), {disclosure} (the generative-AI sentence, filled
only for the channels whose own note asks about it and empty for everyone else, so the line it sits
on closes up; a translation may give the wording in its language), {key} (a Steam key for the game from the key bot's pool, put in when the email is
sent; see keys.py). Anything else is written as it is.

This module is the database side, used by send.py and by the game-data server's admin routes
(server/gamedata/outreach.py), both on the same SQLite file.
"""

from __future__ import annotations

import json
import re
import sqlite3
import time
from typing import Any

from . import coverage
from . import keys as K
from .db import Store
from .dmarc import summary as dmarc_summary
from .score import load_steam, similarity
from .zones import zone_for

RECONTACT_DAYS = 90
MAX_RECIPIENTS = 500
MAX_SUBJECT = 150
MAX_BODY = 5000
STATUSES = ("draft", "approved", "paused", "done")
EMAIL = re.compile(r"^[A-Za-z0-9._%+'-]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}$")
FIELD = re.compile(r"\{(name|game|steam|press|their_game|pitch|key|disclosure)\}")
# How to say no. Mailbox providers read the List-Unsubscribe header (send.py sets it on every
# message), and that header - with SPF, DKIM and DMARC - is what actually keeps the domain out of the
# spam folders. A sentence in the body does nothing for them, and it makes an email written to one
# person read like a mailing list, which was the whole thing we were trying not to look like. So: no
# line by default. A campaign, or one language's translation, can still ask for one with
# "opt_out": "..." - SUGGESTED_OPT_OUT is the wording if it is ever wanted back.
OPT_OUT_LINE = ""
SUGGESTED_OPT_OUT = "Not for you? Say so and I won't write again."

# The generative-AI line, for the channels that ask about it and only those. Not in the default body
# (creators.js TEMPLATES): a declared store page is itself a proper disclosure, which is what the one
# channel whose rule turns on disclosure actually asks for, and the two who say not to contact them at
# all are better left uncontacted than written to with a paragraph they did not ask to read. Put
# {disclosure} in a campaign's body and this fills it per recipient; leave it out and no mail carries
# it. Kept because the next game may want it and the wording is the part worth not re-deciding.
#
# It says only what is true and only what is player-facing: the text is machine-translated, the art
# is not. Code is deliberately absent - Steam's January 2026 wording separates player-facing content
# from AI development tools, so it is not disclosable and a claim about it would be untrue anyway.
# Never widen this to "human-reviewed" or similar unless a fluent person actually reads the output:
# a second model checking the first is still AI, and an inaccurate disclosure is what the blacklist
# is for.
AI_DISCLOSURE = ("Generative AI is used only to localize the game, so more people can play it. "
                 "All art is human-made.")
# Whose note asks for it: the same test the dashboard's AI flag uses (creators.js NOTE_FLAGS).
AI_NOTE = re.compile(r"generativ|\bIA G|100% human|AI[- ]generated", re.I)

SCHEMA = """
CREATE TABLE IF NOT EXISTS outreach_campaigns (
    id          INTEGER PRIMARY KEY,
    appid       INTEGER,
    game        TEXT NOT NULL,
    label       TEXT,                   -- what the owner calls this campaign; the game's name when blank
    audience    TEXT NOT NULL,          -- creators or press
    from_name   TEXT NOT NULL,
    from_email  TEXT NOT NULL,
    subject     TEXT NOT NULL,
    body        TEXT NOT NULL,
    daily_limit INTEGER NOT NULL,       -- this campaign's share of the day (the global cap still holds)
    gif         INTEGER NOT NULL DEFAULT 0,  -- 1: also an HTML version with the game's GIF; 0: plain text only (least spam risk)
    unsub       INTEGER NOT NULL DEFAULT 1,  -- 1: send the List-Unsubscribe header; 0: don't (see send.py)
    status      TEXT NOT NULL,          -- draft, approved, paused, done
    created_at  INTEGER NOT NULL,
    approved_at INTEGER
);
CREATE TABLE IF NOT EXISTS outreach_messages (
    id          INTEGER PRIMARY KEY,
    campaign_id INTEGER NOT NULL,
    target_kind TEXT NOT NULL,          -- youtube, twitch or press
    target_id   TEXT NOT NULL,          -- channel id or press key
    name        TEXT,
    email       TEXT NOT NULL,
    subject     TEXT NOT NULL,
    body        TEXT NOT NULL,
    status      TEXT NOT NULL,          -- queued, sent, failed, skipped, replied, opted_out, bounced
    queued_at   INTEGER NOT NULL,
    sent_at     INTEGER,
    message_id  TEXT,                   -- the Message-ID we sent, to match replies
    replied_at  INTEGER,
    error       TEXT,
    language    TEXT                    -- the language it was written in (en, de, ja...)
);
CREATE INDEX IF NOT EXISTS outreach_messages_campaign ON outreach_messages (campaign_id, status);
CREATE INDEX IF NOT EXISTS outreach_messages_email ON outreach_messages (email);
CREATE TABLE IF NOT EXISTS outreach_suppress (
    email   TEXT PRIMARY KEY,
    reason  TEXT NOT NULL,              -- opted_out, bounced, manual
    at      INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS outreach_names (
    email   TEXT PRIMARY KEY,           -- the address we write to
    name    TEXT NOT NULL,              -- their first name, as they use it themselves
    source  TEXT NOT NULL,              -- reply (the name on a reply from that address) or manual
    at      INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS outreach_state (
    key     TEXT PRIMARY KEY,
    value   TEXT
);
"""


# Emails are plain text by default: the least spam risk. A campaign can add an HTML version (gif=1)
# that looks like a normal email from a person with the game's GIF (or header image) dropped in; the
# plain text stays in the same email as the fallback. One image, no buttons, no tracking pixels.
SITE = "https://fourgames.se"
GIF_DIR = "/images/outreach"
_URL = re.compile(r"https?://[^\s<>()\"']+[^\s<>()\"'.,;:!?]")


def image_for(game: str, appid: int | None, gifs: set[str] | None = None) -> str:
    """The game's gameplay GIF on fourgames.se when there is one (public/images/outreach/<slug>.gif),
    else its Steam header image."""
    slug = re.sub(r"[^a-z0-9]+", "-", game.lower()).strip("-")
    if gifs is not None and slug in gifs:
        return f"{SITE}{GIF_DIR}/{slug}.gif"
    return f"https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/{appid}/header.jpg" if appid else ""


def local_gifs() -> set[str]:
    """The game GIFs in this checkout's public/images/outreach (the website serves the same files)."""
    import os
    folder = os.path.join(os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))), "public", "images", "outreach")
    try:
        return {f[:-4] for f in os.listdir(folder) if f.endswith(".gif")}
    except OSError:
        return set()


def steam_link(appid: int | None, campaign: int | None = None, audience: str | None = None) -> str:
    """The game's store page with UTM tags, so Steamworks' UTM report (Marketing & Visibility) shows the
    visits and wishlists each campaign brought: utm_source = who (creators, streamers, press),
    utm_campaign = outreach-<campaign id>. UTM tags don't change the store's language (unlike ?l=)."""
    if not appid:
        return ""
    url = f"https://store.steampowered.com/app/{appid}/"
    if campaign:
        url += f"?utm_source={audience or 'outreach'}&utm_campaign=outreach-{campaign}"
    return url


def html_for(campaign: dict, body: str) -> str:
    appid = campaign.get("appid")
    steam = steam_link(appid, campaign.get("id"), campaign.get("audience"))
    return html_body(body, image=image_for(campaign["game"], appid, local_gifs()), steam=steam,
                     from_name=campaign["from_name"])


def html_body(text: str, *, image: str, steam: str, from_name: str) -> str:
    """The email as a person would write it in a mail app: plain paragraphs, links as text, and the
    game's GIF dropped in after the first paragraph that says what the game is (the second one, or
    the first if there is only one). No card, buttons or logo: cold emails that look designed read
    like marketing, land in spam or promotions more often and get fewer replies."""
    import html as h
    paragraphs = [p.strip() for p in re.split(r"\n\s*\n", text.strip()) if p.strip()]
    foot = ""
    if paragraphs and paragraphs[-1].startswith("--"):
        foot = paragraphs.pop()[2:].strip()

    def para(p: str) -> str:
        out = []
        last = 0
        for m in _URL.finditer(p):
            out.append(h.escape(p[last:m.start()]))
            out.append(f'<a href="{h.escape(m.group(0))}">{h.escape(m.group(0))}</a>')
            last = m.end()
        out.append(h.escape(p[last:]))
        return f'<p style="margin:0 0 14px">{"".join(out).replace(chr(10), "<br>")}</p>'

    parts = [para(p) for p in paragraphs]
    if image:
        gif = (f'<p style="margin:0 0 14px"><a href="{h.escape(steam or SITE)}"><img src="{h.escape(image)}" width="360" alt="" '
               f'style="display:block;width:100%;max-width:360px;height:auto;border:0;border-radius:6px"></a></p>')
        parts.insert(min(2, len(parts)), gif)
    if foot:
        parts.append(f'<p style="margin:18px 0 0;color:#888;font-size:12px">{h.escape(foot)}</p>')
    return ('<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"></head>'
            '<body style="margin:0;padding:12px;font-family:-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;'
            f'font-size:15px;line-height:1.5;color:#222;background:#fff"><div style="max-width:560px">{"".join(parts)}</div></body></html>')


class OutreachError(ValueError):
    """Something the dashboard asked for that can't be done; the message says why."""


def open_store(path: str) -> Store:
    store = Store(path)
    migrate(store)
    return store


def migrate(store: Store) -> None:
    """The outreach tables, with the columns added after the first databases were made."""
    store.db.executescript(SCHEMA)
    columns = {r[1] for r in store.db.execute("PRAGMA table_info(outreach_campaigns)")}
    message_columns = {r[1] for r in store.db.execute("PRAGMA table_info(outreach_messages)")}
    if "language" not in message_columns:
        store.db.execute("ALTER TABLE outreach_messages ADD COLUMN language TEXT")  # the language it was written in
    if "key_id" not in message_columns:  # the key bot's key in this email ({key}), once it was sent
        store.db.execute("ALTER TABLE outreach_messages ADD COLUMN key_id INTEGER")
    if "game_name" not in message_columns:  # the game's name as written in this email (localized), to spot their video
        store.db.execute("ALTER TABLE outreach_messages ADD COLUMN game_name TEXT")
    if "zone" not in message_columns:  # the recipient's likely time zone (zones.py), so it goes in their working hours
        store.db.execute("ALTER TABLE outreach_messages ADD COLUMN zone TEXT")
    coverage.ensure(store)
    for name, kind in (("gif", "INTEGER NOT NULL DEFAULT 0"),   # 1 = also the HTML version with the game's GIF
                       ("unsub", "INTEGER NOT NULL DEFAULT 1"), # 0 = no List-Unsubscribe header
                       ("paused_reason", "TEXT"),               # why the safety brake paused it
                       ("resumed_at", "INTEGER"),               # the brake only counts sends after this
                       ("preview_at", "INTEGER"),               # when the owner's copy went out (send.py's gate)
                       ("label", "TEXT")):                      # the owner's own name for the campaign
        if name not in columns:  # added after the first databases were made
            store.db.execute(f"ALTER TABLE outreach_campaigns ADD COLUMN {name} {kind}")


# The safety brake: a campaign pauses itself when too many of its emails bounce (a stale or bad list)
# or too many people say no (the wrong people or the wrong message), before it can hurt the domain's
# reputation. Counted over its sent emails since it was last resumed, once there are BRAKE_MIN_SENT.
BRAKE_MIN_SENT = 10
BRAKE_BOUNCES = 0.05
BRAKE_NOS = 0.08


def brake_reason(store: Store, campaign: dict) -> str | None:
    since = campaign.get("resumed_at") or 0
    row = store.db.execute(
        """SELECT COUNT(*), SUM(status IN ('bounced', 'failed')), SUM(status = 'opted_out')
           FROM outreach_messages WHERE campaign_id = ? AND sent_at IS NOT NULL AND sent_at >= ?""",
        (campaign["id"], since)).fetchone()
    sent, bounced, nos = row[0], row[1] or 0, row[2] or 0
    if sent < BRAKE_MIN_SENT:
        return None
    if bounced / sent > BRAKE_BOUNCES:
        return (f"{bounced} of {sent} emails bounced ({bounced / sent:.0%}, the limit is {BRAKE_BOUNCES:.0%}): "
                "the list may have old or wrong addresses.")
    if nos / sent > BRAKE_NOS:
        return (f"{nos} of {sent} people said no ({nos / sent:.0%}, the limit is {BRAKE_NOS:.0%}): "
                "the message or the match may be off.")
    return None


def apply_brake(store: Store, now: float) -> list[str]:
    """Pauses every sending campaign over the brake's limits. Returns what it paused, in words."""
    paused = []
    for c in store.db.execute("SELECT * FROM outreach_campaigns WHERE status = 'approved'").fetchall():
        c = dict(c)
        reason = brake_reason(store, c)
        if reason:
            with store.db:
                store.db.execute("UPDATE outreach_campaigns SET status = 'paused', paused_reason = ? WHERE id = ?",
                                 (reason, c["id"]))
            paused.append(f"{c['game']}: {reason}")
    return paused


def render(template: str, fields: dict[str, str]) -> str:
    # A field that renders empty must not leave the blank line it sat on: {disclosure} is empty for
    # all but a handful of recipients, and without this every other mail gets a gap in the middle.
    return re.sub(r"\n{3,}", "\n\n", FIELD.sub(lambda m: fields.get(m.group(1), ""), template))


def pitch_for(steam_db: str | None, appid: int | None) -> str:
    """What you do in the game, in the store's own words: its Steam short description. That text is
    already the one or two sentences tuned for someone deciding in five seconds, so there is no reason
    to leave a "[what you do in it]" bracket in the template for a human to fill in - a bracket left in
    a template is a bracket that eventually goes out to 250 strangers. Empty if the collector's
    database has nothing for this game; draft() then refuses rather than sending a colon and a full stop.
    """
    if not appid or not steam_db:
        return ""
    import sqlite3
    from .games import connect
    try:
        db = connect(steam_db)
    except sqlite3.Error:
        return ""
    try:
        row = db.execute("SELECT short_description FROM apps WHERE appid = ?", (appid,)).fetchone()
    except sqlite3.Error:
        return ""
    finally:
        db.close()
    text = re.sub(r"\s+", " ", (row["short_description"] if row else "") or "").strip()
    if len(text) > 300:  # long ones are a paragraph, not a pitch: first sentence only
        text = re.split(r"(?<=[.!?])\s", text)[0]
    return text[:300].rstrip()


def with_opt_out(body: str, line: str = OPT_OUT_LINE) -> str:
    """Adds the opt-out line in the sender's own words (and language), before the sign-off ("Thanks,\nDanny"),
    unless the body already says how to opt out. No line (the default) leaves the body alone: the way to
    say no is the List-Unsubscribe header, and a reply, which every one of these emails invites anyway."""
    body = body.rstrip()
    if not line:
        return body
    low = body.lower()
    if (line.lower() in low or "email again" in low or "email you again" in low or "write again" in low
            or "reply \"no\"" in low or "unsubscribe" in low):
        return body
    paragraphs = body.split("\n\n")
    last = paragraphs[-1]
    if len(paragraphs) > 1 and "\n" in last and len(last) < 80:  # a sign-off: put the line above it
        return "\n\n".join(paragraphs[:-1] + [line, last])
    return f"{body}\n\n{line}"


def short_lang(code: str | None) -> str | None:
    return (code or "").split("-")[0].split("_")[0].lower()[:3] or None


def check_translations(spec_translations, subject: str, body: str) -> dict[str, dict[str, str]]:
    """{lang: {subject, body, opt_out, game?, steam_l?}}, checked: the same placeholders and links as the
    English. game: the game's own name in that language (fills {game}). The Steam link stays the same:
    Steam shows the store in the reader's own language (account or browser), and forcing one would override it."""
    if not spec_translations:
        return {}
    if not isinstance(spec_translations, dict) or len(spec_translations) > 40:
        raise OutreachError("translations must be {language: {subject, body, opt_out}}")
    want = sorted(set(FIELD.findall(subject + body)) | set(_URL.findall(body)))
    out = {}
    for lang, t in spec_translations.items():
        code = short_lang(str(lang))
        if not code or not isinstance(t, dict):
            raise OutreachError(f"bad translation for {lang!r}")
        sub, bod, opt = (str(t.get(k) or "").strip() for k in ("subject", "body", "opt_out"))
        game_local = str(t.get("game") or "").strip()[:150]
        # The generative-AI line in this language. Optional: without it the English sentence goes out,
        # which is worse than a translation and better than dropping a disclosure a channel asked for.
        dis_local = str(t.get("disclosure") or "").strip()[:400]
        steam_l = str(t.get("steam_l") or "").strip()
        if steam_l and not re.fullmatch(r"[a-z]{2,12}", steam_l):
            steam_l = ""
        if not sub or not bod or len(sub) > MAX_SUBJECT * 2 or len(bod) > MAX_BODY:
            raise OutreachError(f"the {lang} translation needs a subject and a body")
        have = sorted(set(FIELD.findall(sub + bod)) | set(_URL.findall(bod)))
        if have != want:
            raise OutreachError(f"the {lang} translation must keep the same placeholders and links as the English")
        out[code] = {"subject": sub, "body": bod, "opt_out": opt, "game": game_local, "steam_l": steam_l,
                     "disclosure": dis_local}
    return out


# Google delivers several spellings of one address to one inbox: googlemail.com is the same service
# as gmail.com (the name Google used in Germany and the UK), everything from a "+" is a label the
# owner chose, and dots in the name are ignored. Dex publishes one spelling in his description and a
# "+dex" tagged one behind YouTube's button - one person, two strings, and the recontact rule
# compares strings. Nobody is double-mailed today (no inbox in the list has two spellings yet), but
# unlocking addresses by hand is exactly what creates the second spelling, so this is the cheap
# version of the MaxPalaro fix: there it was two channels, here it would be two ways of writing one
# address. Only Google's rules are applied - elsewhere a dot can be a different person, and while
# "+" tagging is widely supported it is not universal, so only the tag is stripped.
GOOGLE_MAIL = {"gmail.com", "googlemail.com"}


def mailbox(email: str) -> str:
    """The inbox an address lands in, for comparing two addresses. Never for sending: we write to the
    address as published, so a creator who tagged theirs keeps the label they filter on."""
    addr = (email or "").strip().lower()
    if "@" not in addr:
        return addr
    local, _, domain = addr.rpartition("@")
    if domain in GOOGLE_MAIL:
        return f"{local.split('+')[0].replace('.', '')}@gmail.com"
    return f"{local.split('+')[0]}@{domain}"


def note_for(store: Store, creator_id: str) -> str:
    """What this channel says about being pitched (notes.py), or "" - read to decide whether the
    email needs the generative-AI line. Missing table or row is simply no note."""
    try:
        row = store.db.execute("SELECT note FROM creator_notes WHERE creator_id = ?", (creator_id,)).fetchone()
    except sqlite3.Error:
        return ""
    return (row[0] or "") if row else ""


def blocked(store: Store, email: str, now: float, exclude: int | None = None, sent_only: bool = False) -> str | None:
    """Why this address can't be emailed now, or None: it opted out or bounced, or another message to
    it was sent (or, unless sent_only, is waiting in a campaign) in the last RECONTACT_DAYS."""
    store.db.create_function("mailbox", 1, mailbox)   # so the rows already stored need no backfill
    box = mailbox(email)
    row = store.db.execute(
        "SELECT reason FROM outreach_suppress WHERE email = ? OR mailbox(email) = ?", (email, box)).fetchone()
    if row:
        return row[0]
    recent = store.db.execute(
        f"""SELECT 1 FROM outreach_messages WHERE (email = ? OR mailbox(email) = ?)
            AND id != ? AND status NOT IN ('skipped', 'failed')
            {"AND sent_at IS NOT NULL" if sent_only else ""} AND COALESCE(sent_at, queued_at) >= ?""",
        (email, box, exclude or -1, now - RECONTACT_DAYS * 86400)).fetchone()
    return "contacted recently" if recent else None


def _creator(store: Store, channel_id: str, own: set[int]) -> dict | None:
    r = store.db.execute("SELECT channel_id, title, emails, revealed_email, language, country FROM youtube_channels WHERE channel_id = ?",
                         (channel_id,)).fetchone()
    if not r:
        return None
    from .quality import BOUNCED, channel_emails
    # Their best email (quality.py); never one that bounced.
    emails = [e for e, _, g in channel_emails(store.db, time.time(), channel_id).get(channel_id, []) if g != BOUNCED]
    if not emails:
        return None
    covered = store.db.execute(
        "SELECT appid, COUNT(*) FROM youtube_videos WHERE channel_id = ? GROUP BY appid ORDER BY COUNT(*) DESC",
        (channel_id,)).fetchall()
    # The language most of their videos are in; the channel's own setting (often left at a default) when none says.
    lang = (store.db.execute(
        """SELECT language FROM (SELECT MAX(language) AS language FROM youtube_videos
                                 WHERE channel_id = ? AND language IS NOT NULL GROUP BY video_id)
           GROUP BY language ORDER BY COUNT(*) DESC LIMIT 1""", (channel_id,)).fetchone() or [None])[0] or r["language"]
    return {"id": channel_id, "name": r["title"] or "", "email": emails[0].lower(), "lang": short_lang(lang),
            "games": [(a, n) for a, n in covered], "zone": zone_for(r["country"], lang)}


def _streamer(store: Store, target: str, own: set[int]) -> dict | None:
    """A Twitch streamer ("tw:" + their user id): the email in their description, else their YouTube
    channel's when it's on our list (export.py matches them the same way)."""
    from .twitch import ensure
    ensure(store.db)
    uid = target[3:]
    r = store.db.execute("SELECT user_id, login, name, emails, links, language FROM twitch_channels WHERE user_id = ?",
                         (uid,)).fetchone()
    if not r:
        return None
    emails = json.loads(r["emails"] or "[]")
    if not emails:
        yt_handle = (json.loads(r["links"] or "{}").get("youtube") or "").lower()
        row = store.db.execute(
            """SELECT channel_id FROM youtube_channels WHERE gone = 0 AND (lower(json_extract(links, '$.twitch')) = ?
                   OR (? != '' AND (lower(handle) = ? OR lower('channel/' || channel_id) = ?))) LIMIT 1""",
            ((r["login"] or "").lower(), yt_handle, yt_handle, yt_handle)).fetchone()
        yt = _creator(store, row[0], own) if row else None
        emails = [yt["email"]] if yt else []
    if not emails:
        return None
    covered = store.db.execute(
        "SELECT appid, COUNT(*) FROM twitch_streams WHERE user_id = ? GROUP BY appid ORDER BY COUNT(*) DESC", (uid,)).fetchall()
    return {"id": target, "name": r["name"] or r["login"] or "", "email": emails[0].lower(), "lang": short_lang(r["language"]),
            "games": [(a, n) for a, n in covered], "zone": zone_for(None, r["language"])}


def _press(store: Store, key: str) -> dict | None:
    r = store.db.execute("SELECT key, name, email, language, country FROM press WHERE key = ?", (key,)).fetchone()
    return {"id": r["key"], "name": r["name"], "email": r["email"].lower(), "lang": short_lang(r["language"]),
            "zone": zone_for(r["country"], r["language"])} if r and r["email"] else None


def their_game(games: list[tuple[int, int]], appid: int | None, own: set[int], tags: dict[int, list[int]],
               meta: set[int]) -> int | None:
    """The game they covered that is most like the campaign's game: by Steam tags (first tags weigh
    most, meta tags like Indie left out), then by their videos of it, then ours. The campaign's own game
    only when it's all they covered."""
    target = tags.get(appid) or []
    others = [(a, n) for a, n in games if a != appid]
    if not others:
        return appid if any(a == appid for a, _ in games) else None
    return max(others, key=lambda x: (similarity(tags.get(x[0]) or [], target, meta) if target else 0.0,
                                      x[1], x[0] in own))[0]


# Words a channel name often ends with that nobody would be greeted by ("Hi Bob Gaming Official").
NAME_TAIL = re.compile(r"(?:\s+(?:official|tv|yt|youtube|channel|ch\.?))+\s*$", re.IGNORECASE)
NAME_SPLIT = re.compile(r"\s+[|•·/]\s+|\s+[-–—]\s+|\s*[|•]\s*")


def greeting_name(name: str) -> str:
    """The channel name as it reads after "Hi": without a tagline after " | " or " - ", and without a
    trailing "Official", "TV", "YT" or "Channel". The whole name when that would leave nothing."""
    name = (name or "").strip()
    short = NAME_SPLIT.split(name)[0].strip()
    short = NAME_TAIL.sub("", short).strip(" -–—|,.") or short
    return short or name


# A wrong first name is worse than none, so {name} is a first name only when the creator uses it
# themselves: the name on a reply they sent us from that address (saved by send.py), or a personal
# address like mark.jensen@gmail.com. Anything else gets the channel name, as creators go by it.
FREE_MAIL = {"gmail.com", "googlemail.com", "outlook.com", "hotmail.com", "live.com", "msn.com", "yahoo.com",
             "icloud.com", "me.com", "proton.me", "protonmail.com", "gmx.de", "gmx.net", "gmx.com", "web.de",
             "yandex.ru", "mail.ru", "aol.com", "hotmail.co.uk", "yahoo.co.uk", "outlook.de", "hotmail.fr",
             "orange.fr", "free.fr", "libero.it", "naver.com", "qq.com", "t-online.de"}
NOT_A_NAME = {"gaming", "games", "game", "gamer", "plays", "play", "lets", "the", "team", "info", "contact", "business",
              "press", "media", "official", "yt", "tv", "channel", "collab", "collabs", "management", "mgmt", "booking",
              "inquiries", "enquiries", "hello", "hi", "admin", "support", "marketing", "studio", "studios", "real",
              "its", "mr", "mrs", "ms", "dr", "sir", "mister", "youtube", "twitch", "stream", "streams", "live",
              "partner", "partners", "sponsor", "sponsorships", "agency", "network", "group", "noreply", "no"}


def _word(w: str) -> bool:
    return 2 <= len(w) <= 15 and w.isalpha() and w.lower() not in NOT_A_NAME


def name_from_email(email: str) -> str | None:
    """'Mark' for mark.jensen@gmail.com: a first.last address on a free mail service. Not on a company
    domain, where it may be a manager's or an agency's address, and not for a single word (mark@,
    splattercat@), which can as well be a channel or a nickname."""
    local, _, domain = (email or "").lower().partition("@")
    parts = re.split(r"[._]", local)
    if domain not in FREE_MAIL or len(parts) != 2 or not all(_word(w) for w in parts):
        return None
    return parts[0].capitalize()


def name_from_display(display: str) -> str | None:
    """'Mark' for a reply from "Mark Jensen <...>": two or three words that are all names, so not a
    channel name like "Bob Gaming" or "Splattercat"."""
    words = (display or "").replace('"', "").split()
    if not 2 <= len(words) <= 3 or not all(_word(w.replace("-", "").replace("'", "")) for w in words):
        return None
    first = words[0]
    return first if not first.isupper() and not first.islower() else first.capitalize()


def save_name(store: Store, email: str, name: str, source: str, now: float) -> None:
    """Remembers a first name for an address. A manual one is never replaced by a guessed one."""
    with store.db:
        store.db.execute(
            """INSERT INTO outreach_names (email, name, source, at) VALUES (?, ?, ?, ?)
               ON CONFLICT(email) DO UPDATE SET name = excluded.name, source = excluded.source, at = excluded.at
               WHERE outreach_names.source != 'manual' OR excluded.source = 'manual'""",
            (email.lower(), name, source, int(now)))


def first_name(store: Store, email: str) -> tuple[str, str] | None:
    """(first name, where it came from) when we're sure of it, else None."""
    r = store.db.execute("SELECT name, source FROM outreach_names WHERE email = ?", ((email or "").lower(),)).fetchone()
    if r:
        return r["name"], r["source"]
    guess = name_from_email(email)
    return (guess, "email_address") if guess else None


def check_keys_exist(appid: int | None, game: str) -> None:
    """A campaign with {key} needs the game in the key bot (matched by its Steam app id)."""
    if not appid:
        raise OutreachError("{key} needs the game's Steam app id")
    try:
        keys = K.open_keys()
    except Exception:  # noqa: BLE001 - the key bot's database missing or unreadable
        raise OutreachError("{key} needs the key bot's database, and it couldn't be opened") from None
    try:
        if K.available(keys, appid) is None:
            raise OutreachError(f"the key bot has no game with {game}'s Steam app id ({appid}): set it with "
                                "/keys game steam_app_id:")
    finally:
        keys.close()


def check_enough_keys(store: Store, campaign: dict) -> None:
    """Approving a campaign with {key}: the key bot must have a key for every waiting email (a channel
    that already got one by email gets the same key again, so it needs none)."""
    targets = store.db.execute("SELECT target_kind, target_id FROM outreach_messages WHERE campaign_id = ? "
                               "AND status = 'queued'", (campaign["id"],)).fetchall()
    try:
        keys = K.open_keys()
    except Exception:  # noqa: BLE001
        raise OutreachError("{key} needs the key bot's database, and it couldn't be opened") from None
    try:
        # Only the kinds an email may carry (override, then release; never dev): keybot KIND_ORDER.
        left = K.available(keys, campaign["appid"], "press" if campaign.get("audience") == "press" else "creator")
        if left is None:
            raise OutreachError(f"the key bot has no game with {campaign['game']}'s Steam app id")
        need = sum(not K.already_has(keys, campaign["appid"], K.holder(t["target_kind"], t["target_id"])) for t in targets)
    finally:
        keys.close()
    if need > left:
        raise OutreachError(f"this campaign needs {need} keys for {campaign['game']} and the key bot has {left} left that "
                            "can go in an email (override or release; dev keys never do): "
                            "add keys with /keys add, or leave some emails out")


def create_campaign(store: Store, spec: dict[str, Any], game_names: dict[int, str], own: set[int],
                    now: float, steam_db: str | None = None) -> dict[str, Any]:
    """A draft campaign with one filled-in message per usable recipient. spec: {appid, game, audience,
    from_name, from_email, subject, body, daily_limit, recipients: [ids]} (channel ids or press keys).
    steam_db: the Steam data collector's database, for the games' tags ({their_game}); default: the
    STEAM_DB setting or its usual path."""
    audience = spec.get("audience")
    if audience not in ("creators", "streamers", "press"):
        raise OutreachError("audience must be creators, streamers or press")
    game = str(spec.get("game") or "").strip()
    subject = str(spec.get("subject") or "").strip()
    body = str(spec.get("body") or "").strip()
    from_name = str(spec.get("from_name") or "").strip()
    from_email = str(spec.get("from_email") or "").strip().lower()
    # A name of the owner's own, so two campaigns for the same game are told apart in the list
    # ("Deadstop - 2D YouTubers" next to "Deadstop - press"). Blank falls back to the game's name.
    label = str(spec.get("label") or "").strip()[:80]
    if not game or not subject or not body or not from_name:
        raise OutreachError("a campaign needs a game, a subject, a body and a from name")
    if len(subject) > MAX_SUBJECT or len(body) > MAX_BODY or len(from_name) > 80:
        raise OutreachError(f"keep the subject under {MAX_SUBJECT} and the body under {MAX_BODY} characters")
    if not EMAIL.match(from_email):
        raise OutreachError("the from address isn't an email address")
    try:
        daily = int(spec.get("daily_limit") or 20)
    except (TypeError, ValueError):
        raise OutreachError("daily limit must be a number") from None
    if not 1 <= daily <= 200:
        raise OutreachError("daily limit must be between 1 and 200")
    ids = [str(x) for x in (spec.get("recipients") or []) if isinstance(x, (str, int))]
    if not ids or len(ids) > MAX_RECIPIENTS:
        raise OutreachError(f"pick between 1 and {MAX_RECIPIENTS} recipients")
    translations = check_translations(spec.get("translations"), subject, body)
    appid = spec.get("appid")
    appid = appid if type(appid) is int else None
    if K.uses_key(subject + body):
        check_keys_exist(appid, game)
    skipped: dict[str, int] = {}
    with store.db:
        cur = store.db.execute(
            """INSERT INTO outreach_campaigns (appid, game, label, audience, from_name, from_email, subject, body,
                                               daily_limit, gif, unsub, status, created_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'draft', ?)""",
            (appid, game, label or None, audience, from_name, from_email, subject, body, daily,
             int(bool(spec.get("gif"))), int(spec.get("unsub", 1) not in (0, False, "0", "")), int(now)))
        campaign = cur.lastrowid
        steam = steam_link(appid, campaign, audience)
        tags: dict[int, list[int]] = {}
        meta: set[int] = set()
        import os
        from .config import DEFAULT_STEAM_DB
        db_path = steam_db or os.environ.get("STEAM_DB", "").strip() or DEFAULT_STEAM_DB
        if audience != "press":
            tags, meta, _, _, _ = load_steam(db_path, set(game_names) | ({appid} if appid else set()))
        pitch = pitch_for(db_path, appid)
        used = set(FIELD.findall(subject + body))
        if "pitch" in used and not pitch:
            raise OutreachError("no Steam short description for this game: write the sentence instead of {pitch}")
        seen: set[str] = set()
        for target in dict.fromkeys(ids):
            who = (_press(store, target) if audience == "press" else
                   _streamer(store, target, own) if target.startswith("tw:") else _creator(store, target, own))
            if not who:
                skipped["no email"] = skipped.get("no email", 0) + 1
                continue
            why = "listed twice" if mailbox(who["email"]) in seen else blocked(store, who["email"], now)
            if why:
                skipped[why] = skipped.get(why, 0) + 1
                continue
            pick = their_game([(a, n) for a, n in who.get("games", []) if a in game_names or a == appid],
                              appid, own, tags, meta)
            their = game if pick is not None and pick == appid else game_names.get(pick, "") if pick is not None else ""
            # "You played , so..." reads worse than no email at all, and a made-up stand-in ("one of your
            # videos") is the fake familiarity the template exists to avoid. A text that names a game of
            # theirs only fits someone we know covered one; streamers often have none matched. Leave them out.
            if "their_game" in used and not their:
                skipped["no game of theirs to name"] = skipped.get("no game of theirs to name", 0) + 1
                continue
            seen.add(mailbox(who["email"]))
            known = None if audience == "press" else first_name(store, who["email"])  # press: "Hi {name} team"
            fields = {"name": known[0] if known else greeting_name(who["name"]), "game": game, "key": K.PLACEHOLDER, "steam": steam, "their_game": their, "pitch": pitch,
                      "press": f"https://press.fourgames.se/{re.sub(r'[^a-z0-9]+', '-', game.lower()).strip('-')}",
                      "disclosure": AI_DISCLOSURE if AI_NOTE.search(note_for(store, who["id"])) else ""}
            t = translations.get(who.get("lang") or "")
            lang = who.get("lang") if t else "en"
            sub, bod, opt = (t["subject"], t["body"], t["opt_out"]) if t else (subject, body, OPT_OUT_LINE)
            if t:  # localized: the game's own name in that language (Steam itself opens in the reader's language)
                fields = {**fields, "game": t.get("game") or game}
                if fields["disclosure"] and t.get("disclosure"):  # their language if the translation gave one
                    fields = {**fields, "disclosure": t["disclosure"]}
            store.db.execute(
                """INSERT INTO outreach_messages (campaign_id, target_kind, target_id, name, email, subject, body,
                                                  status, queued_at, language, game_name, zone)
                   VALUES (?, ?, ?, ?, ?, ?, ?, 'queued', ?, ?, ?, ?)""",
                (campaign, "press" if audience == "press" else "twitch" if target.startswith("tw:") else "youtube", who["id"], who["name"], who["email"],
                 render(sub, fields), with_opt_out(render(bod, fields), opt), int(now), lang, fields["game"], who.get("zone")))
    return {"id": campaign, "skipped": skipped, **summary(store, campaign)}


def summary(store: Store, campaign: int) -> dict[str, Any]:
    c = store.db.execute("SELECT * FROM outreach_campaigns WHERE id = ?", (campaign,)).fetchone()
    if not c:
        raise OutreachError("no such campaign")
    counts = dict(store.db.execute("SELECT status, COUNT(*) FROM outreach_messages WHERE campaign_id = ? GROUP BY status",
                                   (campaign,)).fetchall())
    return {"campaign": dict(c), "counts": counts, "videos": coverage.totals(store, campaign)}


def campaigns(store: Store) -> list[dict[str, Any]]:
    return [summary(store, r[0]) for r in store.db.execute("SELECT id FROM outreach_campaigns ORDER BY id DESC")]


def messages(store: Store, campaign: int, limit: int = 600) -> list[dict[str, Any]]:
    """The campaign's emails, each with the videos of the game its creator made after it (coverage.py)."""
    videos = coverage.videos_by_message(store, campaign)
    return [{**dict(r), "videos": videos.get(r["id"], [])} for r in store.db.execute(
        """SELECT id, target_kind, target_id, name, email, subject, body, status, queued_at, sent_at, replied_at, error, language, zone
           FROM outreach_messages WHERE campaign_id = ? ORDER BY id LIMIT ?""", (campaign, limit))]


def set_status(store: Store, campaign: int, status: str, now: float) -> dict[str, Any]:
    c = summary(store, campaign)["campaign"]
    allowed = {"approved": ("draft", "paused"), "paused": ("approved",), "deleted": ("draft",)}
    if status not in allowed or c["status"] not in allowed[status]:
        raise OutreachError(f"a {c['status']} campaign can't be {status}")
    if status == "approved" and K.uses_key(c["subject"] + c["body"]):
        check_enough_keys(store, c)
    with store.db:
        if status == "deleted":
            store.db.execute("DELETE FROM outreach_messages WHERE campaign_id = ?", (campaign,))
            store.db.execute("DELETE FROM outreach_campaigns WHERE id = ?", (campaign,))
            return {"deleted": campaign}
        resumed = int(now) if status == "approved" and c["status"] == "paused" else c.get("resumed_at")
        store.db.execute("""UPDATE outreach_campaigns SET status = ?, approved_at = COALESCE(approved_at, ?),
                                   paused_reason = NULL, resumed_at = ? WHERE id = ?""",
                         (status, int(now) if status == "approved" else None, resumed, campaign))
    return summary(store, campaign)


def skip_message(store: Store, message: int) -> None:
    with store.db:
        n = store.db.execute("UPDATE outreach_messages SET status = 'skipped' WHERE id = ? AND status = 'queued'",
                             (message,)).rowcount
    if not n:
        raise OutreachError("only a message still waiting to be sent can be skipped")


def suppress(store: Store, email: str, reason: str, now: float) -> None:
    email = email.strip().lower()
    with store.db:
        store.db.execute("INSERT OR IGNORE INTO outreach_suppress (email, reason, at) VALUES (?, ?, ?)",
                         (email, reason, int(now)))
        store.db.execute("UPDATE outreach_messages SET status = 'skipped' WHERE email = ? AND status = 'queued'", (email,))


def overview(store: Store) -> dict[str, Any]:
    """What the dashboard's Outreach tab shows."""
    day_ago = time.time() - 86400
    return {
        "campaigns": campaigns(store),
        "sent_24h": store.db.execute("SELECT COUNT(*) FROM outreach_messages WHERE sent_at >= ?", (day_ago,)).fetchone()[0],
        "suppressed": store.db.execute("SELECT COUNT(*) FROM outreach_suppress").fetchone()[0],
        "contacted": [r[0] for r in store.db.execute(
            "SELECT DISTINCT email FROM outreach_messages WHERE status NOT IN ('skipped', 'failed')")],
        "state": dict(store.db.execute("SELECT key, value FROM outreach_state").fetchall()),
        "dmarc": dmarc_summary(store, time.time()),
        "brake": {"min_sent": BRAKE_MIN_SENT, "bounces": BRAKE_BOUNCES, "nos": BRAKE_NOS},
    }

