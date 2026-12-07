"""Which games to search YouTube for, from the Steam data collector's database (read only).

Our own games first (every week), then the rest by how many reviews they gained lately (games people
play now are the ones creators make videos of now), with games like ours ahead: up to 3x by tag
similarity (score.similarity: shared tags, first tags weigh most, meta tags like Indie left out).

Our own unreleased games count too (a "Coming soon" page already has its tags): they steer which
games are searched long before release, which is when the creators for a launch have to be found.

Size: games over max_reviews are left out, unless they're look-alikes of ours (similarity at least
LOOKALIKE_SIM), which are searched up to lookalike_max_reviews: a big game like ours brings creators
who fit, and the Creators page ranks them by typical views, so channels too big to answer sort
themselves out. Unrelated big games (Counter-Strike 2 and the like) stay out, so the quota isn't spent
on them.
"""

from __future__ import annotations

import json
import math
import re
import sqlite3
import unicodedata
from dataclasses import dataclass

from .score import META_TAGS, similarity

OWN_EVERY_DAYS = 7
# The tags compared with our games': a game's strongest 10 (Steam lists them strongest first).
TOP_TAGS = 10
# The gain is measured over up to this many days of history.
GAIN_DAYS = 28
# A game at least this similar to one of ours (score.similarity, 0 to 1) is a look-alike.
LOOKALIKE_SIM = 0.5
# A name longer than this is searched without its subtitle (search_name).
LONG_NAME = 40


@dataclass
class Game:
    appid: int
    name: str
    tags: list[int]
    reviews: int
    gain: int = 0
    own: bool = False
    priority: float = 0.0
    similar: float = 0.0   # how like our games it is, 0 to 1


def normalize(text: str | None) -> str:
    """Lower case, accents and ™/® gone, punctuation as spaces: "Café™: Rush!" -> "cafe rush"."""
    text = unicodedata.normalize("NFKD", re.sub(r"[™®©]", "", text or ""))
    text = "".join(c for c in text if not unicodedata.combining(c)).lower()
    return " ".join(re.sub(r"[^\w]+", " ", text).split())


def searchable(name: str) -> bool:
    """Names too short or too plain find mostly videos about something else ("Dig", "Home", "2048")."""
    n = normalize(name)
    return len(n) >= 4 and not n.isdigit()


SUBTITLE = re.compile(r"\s*[:\u2013\u2014]\s+")
# Ordinary English words. A name made only of these is a phrase people say about anything ("RAGE",
# "EMERGENCY", "Front Line" brought in Fox News), and so is any single word ("Deadstop" is a
# weightlifting term): their videos only count in YouTube's Gaming category (youtube.mentions).
ORDINARY = set("""
a able about above across act action advance after again against age air alarm alert alive all almost
alone along also always among and anger angry animal another answer any apart app area arm army around
art as ask at attack away back bad bag ball band bank base basic battle be beach bear beat beauty bed
been before begin behind being believe below best better between big bill bird bit black blade blind
block blood blow blue board boat body bomb bone book boom boss both bottom bound box boy brain branch
brave bread break breath bridge bright bring broken brother brown build building built burn bus but buy
by call calm camp can cannot cap capital car card care case cash cast castle cat catch cause cell center
chain chair chance change chaos charge chase check chief child choice choose church circle city claim
class clean clear climb clock close cloud club coast coat code cold collapse color come comfort command
common company control cook cool copy core corner cost count country course court cover crash crazy
cream crew crime cross crowd crush cry cut dark data day dead deal death deep defense degree delay
deliver demand deploy deployment depth desert design desk detail die different dig dinner direct dirt
dirty dish distance do doctor dog dollar done door double doubt down dozen draw dream dress drink drive
drop dry duck due dust duty each early earn earth east easy eat edge effect egg eight either else
emergency empire empty end enemy energy engine enough enter equal escape even evening event ever every
exact exit expect eye face fact fail fair fall false family famous far farm fast fat father fear feel
feet fell few field fight figure file fill film final find fine finger finish fire first fish fit five
fix flag flame flat flee flight floor flow flower fly focus fog follow food foot for force forest forget
fork form fort forward found four free fresh friend from front fruit full fun future game gang garden
gas gate gather gear general get giant gift girl give glass go goal god gold gone good got grab grand
grass grave great green ground group grow guard guess guide gun guy had hair half hall hand hang happen
happy hard has hat hate have he head health hear heart heat heavy held hell help her here hero hi hidden
hide high hill him his hit hold hole holy home honor hope horse hospital hot hour house how human hundred
hunger hungry hunt hurry hurt i ice idea if ill image in inch include inside instead into iron is island
issue it jail job join joke journey joy jump just keep key kick kid kill kind king kiss kitchen knee knife
knock know lab labor lady lake land language large last late laugh law lay lead leader leaf learn least
leave left leg legend less let letter level lie life lift light like limit line lion lip list listen little
live load local lock long look lord lose loss lost lot loud love low luck lunch machine mad made magic mail
main major make man many map march mark market marriage mass master match matter may maybe me meal mean
measure meat medical meet member memory men mercy message metal middle might mile milk million mind mine
minute miss mission mix model modern moment money month moon more morning most mother motion mountain
mouth move movie much music must my myself name nation nature near neck need neighbor never new news next
nice night nine no noise none noon nor north nose not note nothing notice now number nurse object ocean of
off offer office officer often oil ok old on once one only open or orange order other our out outside over
own pack page pain paint pair palace pale panic paper parent park part party pass past path pay peace pen
people perfect period person phone pick picture piece pig pile pilot pink pipe place plain plan plane plant
plate play please plus pocket point police pool poor port position post pot pound pour power press pretty
price pride prince print prison private prize problem profit promise protect proud public pull punch pure
push put queen question quick quiet quite race radio rage rail rain raise ran range rank rapid rare rat
rate rather reach read ready real reason record red reduce remain remember repair repeat report rescue
research rest result return rich ride right ring rise risk river road rock role roll roof room root rope
rose round row rule run rush sad safe sail salt same sand save say scale scene school science score sea
search season seat second secret see seed seem self sell send sense serious serve service set seven
several shadow shake shall shape share sharp she sheet shell shield shift shine ship shirt shock shoe
shoot shop short shot should shoulder shout show shut sick side sign silence silver simple since sing
single sink sir sister sit six size skin sky sleep slide slip slow small smart smile smoke snake snow
so soft soil soldier solid some son song soon sorry soul sound soup south space speak special speed
spell spend spin spirit split sport spot spread spring square stage stair stand star start state station
stay steal steam steel step stick still stock stone stop store storm story straight strange street
strength strike strong study stuff such sudden suffer sugar summer sun super supply support sure surface
surprise survive sweet swim switch sword system table tail take tale talk tall tank tape target task
taste tax tea teach team tear tell ten tent term test than thank that the their them then there these
they thick thin thing think third this those though thought thousand three throat through throw thus
tie tight time tiny tip tire title to today together told tomorrow tone tongue tonight too took tool
tooth top total touch tough tour toward tower town toy track trade train trap travel tree trial trick
trip trouble truck true trust truth try turn twelve twenty twice two type under union unit until up
upon us use usual valley value very victory video view village visit voice vote wait wake walk wall
want war warm warn was wash waste watch water wave way we weak wealth weapon wear weather week weight
welcome well went were west wet what wheel when where which while white who whole why wide wife wild
will win wind window wine wing winter wire wise wish with within without woman women wonder wood word
work world worry worse worth would wound wrap write wrong yard year yellow yes yesterday yet you young
your zone
""".split())


def weak_name(name: str) -> bool:
    """Is this name also a thing people say? One word, or ordinary words only (ORDINARY). Steam games
    called "RAGE", "EMERGENCY" or "Front Line" collected Fox News; "Deadstop" collected gyms."""
    words = normalize(name).split()
    return len(words) < 2 or all(w in ORDINARY for w in words)


def search_name(name: str) -> str:
    """What people actually call the game. A long Steam name with a subtitle ("Deadstop: I Drove a Car
    Through a Zombie Apocalypse, Then Bought a Bigger Car") is in no video title, so searching it finds
    nothing: search the part before the colon instead. Short names are left whole, so "Dead Rising 2:
    Off the Record" doesn't collect Dead Rising 2's videos."""
    head = SUBTITLE.split(name, 1)[0].strip()
    return head if len(name) > LONG_NAME and head != name and searchable(head) else name


def connect(path: str) -> sqlite3.Connection:
    db = sqlite3.connect(f"file:{path}?mode=ro", uri=True, timeout=30)
    db.row_factory = sqlite3.Row
    return db


def read(steam_db: str, own_appids: tuple[int, ...], min_reviews: int, max_reviews: int = 50_000,
         own_studio: str = "Four Games", max_price: int = 3000, lookalike_max_reviews: int = 1_000_000) -> list[Game]:
    """Every game worth searching, best first. Ours: the app ids given, and every game whose developer
    or publisher is exactly own_studio. Games over max_reviews are left out unless they're look-alikes
    of ours (then up to lookalike_max_reviews), and so are games over max_price cents (full price): new
    AAA releases that don't have the reviews yet."""
    db = connect(steam_db)
    try:
        last, first = db.execute("SELECT MAX(day), MIN(day) FROM app_daily").fetchone()
        earlier: dict[int, int] = {}
        if last is not None:
            day = max(first, last - GAIN_DAYS)
            earlier = dict(db.execute("SELECT appid, reviews FROM app_daily WHERE day = ? AND reviews IS NOT NULL",
                                      (day,)).fetchall())
        try:
            meta = {t for t, name in db.execute("SELECT tagid, name FROM tags") if name in META_TAGS}
        except sqlite3.Error:
            meta = set()
        own = set(own_appids)
        cap = max(max_reviews, lookalike_max_reviews)
        rows = db.execute(
            """SELECT appid, name, tags, reviews, developers, publishers, COALESCE(price_original, price) AS full_price FROM apps
               WHERE name IS NOT NULL AND COALESCE(type, 'game') = 'game'
                 AND ((COALESCE(coming_soon, 0) = 0 AND COALESCE(reviews, 0) BETWEEN ? AND ?)
                      OR developers LIKE ? OR publishers LIKE ?)""",
            (min_reviews, cap, f'%"{own_studio}"%', f'%"{own_studio}"%')).fetchall()
        if own:
            seen = {r["appid"] for r in rows}
            missing = [a for a in own if a not in seen]
            if missing:
                rows += db.execute(f"""SELECT appid, name, tags, reviews, developers, publishers, NULL AS full_price FROM apps
                                       WHERE name IS NOT NULL AND appid IN ({",".join("?" * len(missing))})""",
                                   missing).fetchall()
    finally:
        db.close()
    games = []
    for r in rows:
        studios = set(_json(r["developers"])) | set(_json(r["publishers"]))
        is_own = r["appid"] in own or own_studio in studios
        if not is_own and (not min_reviews <= (r["reviews"] or 0) <= cap or (r["full_price"] or 0) > max_price):
            continue
        try:
            tags = [int(t) for t in json.loads(r["tags"] or "[]")][:TOP_TAGS]
        except (ValueError, TypeError):
            tags = []
        reviews = r["reviews"] or 0
        games.append(Game(r["appid"], r["name"], tags, reviews,
                          gain=max(0, reviews - earlier.get(r["appid"], reviews)), own=is_own))
    rank(games, meta)
    # Over max_reviews: only look-alikes of ours.
    games[:] = [g for g in games if g.own or g.reviews <= max_reviews or g.similar >= LOOKALIKE_SIM]
    return games


def own_appids(steam_db: str, appids: tuple[int, ...], own_studio: str = "Four Games") -> set[int]:
    """Our games: the app ids given plus every game whose developer or publisher is exactly own_studio."""
    own = set(appids)
    try:
        db = connect(steam_db)
    except sqlite3.Error:
        return own
    try:
        for r in db.execute("SELECT appid, developers, publishers FROM apps WHERE developers LIKE ? OR publishers LIKE ?",
                            (f'%"{own_studio}"%', f'%"{own_studio}"%')):
            if own_studio in set(_json(r["developers"])) | set(_json(r["publishers"])):
                own.add(r["appid"])
    except sqlite3.Error:
        pass
    finally:
        db.close()
    return own


def _json(text: str | None) -> list:
    try:
        value = json.loads(text or "[]")
    except ValueError:
        return []
    return value if isinstance(value, list) else []


def rank(games: list[Game], meta: set[int] | None = None) -> None:
    """Sorts in place: ours first, then by recent reviews, lifted up to 3x by how like one of ours a
    game is (score.similarity: meta tags left out, first tags weigh most). Sets each game's similar."""
    meta = meta or set()
    own_tags = [g.tags for g in games if g.own and g.tags]
    for g in games:
        g.similar = max((similarity(g.tags, tags, meta) for tags in own_tags), default=0.0)
        # Gain first; a game with no history yet counts a little by its total.
        activity = math.log1p(g.gain) + 0.2 * math.log1p(g.reviews)
        g.priority = activity * (1 + 2 * g.similar)
    games.sort(key=lambda g: (not g.own, -g.priority, g.appid))
