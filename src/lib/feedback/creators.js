// The dashboard's Creators page: every YouTube creator the server found making videos of Steam games
// (server/creators), with their emails and where each came from, how active they are, what kind of
// channel they are, and, for one of our games, who fits it best.
//
// The data is two files, server/creators/export.py's creators.json.gz and streamers.json.gz (loaded
// second, with progress), read through the game-data
// server's admin API (signed in as the owner only; it holds creators' emails). Everything else is
// worked out here in the browser:
//   - Active: from the channel's newest 50 uploads (the collector reads them every 14 days): active = an
//     upload in 30 days and 3+ in 90 (u90), quiet = 30-90 days or fewer uploads, inactive = 90+ days.
//     Until that's read, its newest video of a game we searched (lv). Twitch: we only see broadcasts of
//     games we searched, so after 30 days it's "not known", not inactive.
//   - Type (the server's cat): indie variety = 4+ games, mostly small ones (median under 5,000 reviews);
//     variety = 4+ games; one game = one game in 3+ videos; a few games = the rest.
//   - Genres (p): the Steam tags of the games they covered, weighted by videos and by how each game's
//     videos did against their typical views; generic tags left out. pn = how many games stand behind
//     it: an overlap counts x pn/(pn+2) (1 game 0.33, 4 games 0.67), so one video isn't a sure fit.
//   - Reach (YouTube): typical views per video (mv, the median of their NEWEST game videos of 3+
//     minutes, a week old or more), not subscribers: an 85k channel whose videos get 500 views sells
//     nothing, and a 3.5M one whose videos now get 2,500 sells little more - which is why the median
//     is over the newest dozen rather than everything stored.
//     5k-300k typical views is the sweet spot for a small studio (big enough to sell, small enough to
//     answer). Until mv is known, subscribers stand in, at most 0.6.
//   - Reach (Twitch): typical viewers (mv, mvk "live": the median viewer count seen while they were live
//     in a searched game; 50-2,000 is the sweet spot), or past broadcasts' views when never seen live
//     (mvk "vod", a weaker sign, at most 0.8). Until then followers stand in, at most 0.6.
//   - Views tier (badge and filter): Bronze 1k+, Silver 5k+, Gold 25k+, Diamond 100k+ typical views;
//     Twitch by typical live viewers: Bronze 10+, Silver 50+, Gold 200+, Diamond 1,000+.
//   - Fit for a game: how much their genres overlap the game's tags (its first tags count most, shrunk
//     by pn), times how active they are, their reach, and how their videos of small games do against
//     their typical views (sm, 0.7-1.3). Anyone who already covered the game gets a boost the size of
//     what that coverage did: their reach x how its videos did against their typical views, so a
//     60-view demo video doesn't beat a 50k-view channel that fits.
//   - Genre fit (filter, with a game picked): the genre half of that fit on its own, as a share of the
//     best fit on the list (FITS). Size and views filter reach already; this one filters only how close
//     their genres are, so "Great" is a short list to read rather than a long one to sort.
//   - Best overall: our games' creators first, then reach x activity x pn/(pn+2) (more games behind
//     their genres, more sure). Having an email is a filter, not a score.
//   - Email quality (badge and filter, e[2], graded on the server in quality.py): Diamond replied to us
//     or revealed and confirmed elsewhere, Platinum revealed or in the description, Gold typed into the
//     About links, a linked page or 2+ videos, Silver one recent video, Bronze one old video. Bounced
//     addresses are listed last and never copied or queued.
//   - fa: a soft flag for very few likes and comments per view on a big channel (maybe a bought or
//     auto-played audience). Shown only; not in any score.
//
// Contract (like market-merged.js): creatorsTop(ctx) fills the header, creatorsView(ctx) returns one
// root that redraws itself. ctx = the dashboard's helpers (h, chips, adminGet, copy, fmtNum, plural...).

const DAY = 86400;
const PAGE = 100;
// Subscriber stops for the size sliders. Fixed buckets ("1k–10k") couldn't say "everyone over
// 20k", and a plain linear slider would land the handle on 23,714. Every stop here is a round number
// you can say out loud, two to a decade, and the last one is no limit at all.
// The stops the handles can land on: two to a decade, every one a round number you can say out
// loud, so a handle never comes to rest on 23,714. The last is no limit at all.
const SUBS_STOPS = [0, 100, 200, 500, 1e3, 2e3, 5e3, 1e4, 2e4, 5e4, 1e5, 2e5, 5e5, 1e6, 2e6, 5e6, Infinity];
// Views per video runs on the same ladder; Twitch's live viewers are two decades smaller, so they
// get their own.
const VIEW_STOPS = { yt: SUBS_STOPS, tw: [0, 1, 2, 5, 10, 20, 50, 100, 200, 500, 1e3, 2e3, 5e3, 1e4, Infinity] };
const anyRange = (stops) => [0, stops.length - 1];
const viewStops = (tw) => VIEW_STOPS[tw ? "tw" : "yt"];
// Genre-fit bands, only with a game picked: the genre half of the fit (fit().genre, their best few
// games against ours times their indie breadth), as a share of the best fit on the list. Relative,
// not absolute, because the ceiling is a different height for each game, so one fixed cut would mean
// "a near twin" for one game and "nobody at all" for the next. Size and views already filter reach,
// so this filters only how close the games they cover are to ours.
// Genre fit runs 0-100, as a share of the best fit on the list, so its slider is simply per cent in
// fives. Both handles, like the other two: the top one is for working through the list a band at a
// time without the ones already seen.
// Fit and Look are percentages, so their slider steps 1% at a time: the useful cuts are not round
// (12% fit, 75% look), and a 5% step cannot express them.
const FIT_STOPS = [...Array.from({ length: 101 }, (_, i) => i), Infinity];

// The ready-made cuts of a game's list, tightest first, in real numbers. The numbers are the ones
// the owner's review of the Deadstop list settled on: look 75 is where his verdicts split (everyone
// he kept scored 80-100, everyone he ruled out 32-68), and the genre fit moves with how long a list
// he wants. Each says what it is for rather than how strict it sounds. The order is also the reveal
// queue's (server/creators/recommended.mjs): a channel in Tight is unlocked before one only in Wide.
export const PRESET_LINES = [
  ["tight", "Tight", "The surest few: genre fit 30%+, look 80%+, 5k+ subscribers, 1k+ views",
    { fit: 30, look: 80, subs: 5000, views: 1000 }],
  ["good", "Recommended", "Genre fit 20%+, look 75%+, 5k+ subscribers, 1k+ views",
    { fit: 20, look: 75, subs: 5000, views: 1000 }],
  ["generous", "Generous", "Half again as long, same look line: genre fit 15%+, look 75%+",
    { fit: 15, look: 75, subs: 5000, views: 1000 }],
  ["wide", "Wide", "Everything worth a glance: genre fit 12%+, look 65%+, 1k+ subscribers",
    { fit: 12, look: 65, subs: 1000, views: 1000 }],
];
// A preset's lines as slider handle pairs (each from its line to no limit).
function presetRanges(x, vstops = VIEW_STOPS.yt) {
  const at = (stops, v) => Math.max(0, stops.indexOf(v));
  const top = (stops) => stops.length - 1;
  return { fit: [x.fit, top(FIT_STOPS)], look: [x.look, top(FIT_STOPS)],
    subs: [at(SUBS_STOPS, x.subs), top(SUBS_STOPS)], views: [at(vstops, x.views), top(vstops)] };
}
// Views tiers: typical views per video (YouTube) or typical live viewers (Twitch), lowest first.
export const TIERS = ["bronze", "silver", "gold", "diamond"];
const TIER_NAME = { bronze: "Bronze", silver: "Silver", gold: "Gold", diamond: "Diamond" };
const TIER_EMOJI = { bronze: "🥉", silver: "🥈", gold: "🥇", diamond: "💎" };
export const TIER_MIN = { yt: { bronze: 1e3, silver: 5e3, gold: 25e3, diamond: 1e5 }, tw: { bronze: 10, silver: 50, gold: 200, diamond: 1000 } };
// Email quality, lowest first (the server's grade, e[2]; "bounced" sits below all of them).
export const EGRADES = ["bronze", "silver", "gold", "platinum", "diamond"];
const EGRADE_NAME = { bronze: "Bronze", silver: "Silver", gold: "Gold", platinum: "Platinum", diamond: "Diamond", bounced: "Bounced" };
const EGRADE_EMOJI = { bronze: "🥉", silver: "🥈", gold: "🥇", platinum: "🏆", diamond: "💎", bounced: "⚠️" };
const EGRADE_HELP = {
  diamond: "they replied to us from it, or the revealed email matches another source",
  platinum: "revealed by hand, or in their channel description",
  gold: "typed into their About links, on a page they link to, or under 2+ of their videos",
  silver: "under one of their videos from the last year, or on a page we read over a year ago",
  bronze: "only under one older video",
  bounced: "an email to it bounced; never sent to again",
};
// Their best email that didn't bounce, as [email, source, grade], or undefined.
export const bestEmail = (c) => c.e.find((e) => e[2] !== "bounced");
const egradeBadge = (g) => g && EGRADE_NAME[g]
  ? C.h(`span.cr-tier.is-${g}`, { title: `Email quality ${EGRADE_NAME[g]}: ${EGRADE_HELP[g]}` }, `${EGRADE_EMOJI[g]} ${EGRADE_NAME[g]}`) : null;
const TYPES = { "indie-variety": "Indie variety", variety: "Variety", "one-game": "One game", "few-games": "A few games" };
// Official and trailer channels: publishers, platform holders, award shows and trailer reposters
// (IGN, PlayStation, Nintendo, Ubisoft, GameTrailers, Indie Games Hub). They cover a great many small
// games, so the ranking rates them highly, but there is nobody there to pitch a game to: they belong
// with Press & trailers, not in the creator list.
//
// What tells them apart is that they post trailers and announcements, not playthroughs: almost none
// of their videos about a game run past LONG_VIDEO (3 minutes). Real creators are the other extreme
// (Splattercatgaming 93% of theirs, Wanderbots 98%, Idle cub 100%), so the gap is wide and a cut at
// FEED_LONG_SHARE sits in empty space. FEED_VIDEOS is the evidence needed before judging at all:
// below it a creator who happens to have had a few Shorts collected looks like a feed (CaptainSauce,
// 4 videos of ours, 1 of them long).
const FEED_LONG_SHARE = 0.3;
const FEED_VIDEOS = 8;
// Their videos about games we searched, and how many of those ran past 3 minutes (c.mvn).
export function isFeed(c) {
  const videos = c.g.reduce((a, g) => a + g[1], 0);
  return videos >= FEED_VIDEOS && (c.mvn ?? 0) / videos < FEED_LONG_SHARE;
}
// Games press with a YouTube channel: GamingBolt, Alpha Beta Gamer, Polygon, PCGamesN, Nintendo Life.
// Some of them post long videos of small indie games, so nothing in their numbers tells them apart
// from a creator, and the ranking puts them high (GamingBolt was 10th for Deadstop). But they are
// outlets, already on the press list with a newsroom address, and a pitch to them is a press pitch:
// Press & trailers is where they belong. Matched by name against that list, which is curated, so it
// costs nothing to keep up; all 21 matches on the list today are real outlets, none a creator.
const pressName = (s) => (s || "").toLowerCase().replace(/\s+/g, " ").trim();
function pressNames(data) {
  if (!data._pressNames) {
    data._pressNames = new Set((data.press || []).map((p) => pressName(p.name)).filter(Boolean));
  }
  return data._pressNames;
}
// Why this channel isn't a creator to pitch to: "press", "feed", or null when it is one.
//
// Events and showcases (Games Done Quick, Day of the Devs, a Summer Game Fest stream) are the gap
// here. They post long videos about many small games, so they look exactly like a creator, and their
// coverage doesn't even cluster in time enough to tell: Games Done Quick spreads over 29 days while a
// real creator, Zhain Gaming, uses 66 for 84 games, and 1% of channels cluster harder than either.
// There is nothing to derive, so the way to handle one is to put it on the press list, which this
// then picks up.
export function outlet(c, data) {
  if (data && pressNames(data).has(pressName(c.t))) return "press";
  return isFeed(c) ? "feed" : null;
}
// Creators the owner has ruled out for this game: "he won't play it" (server/creators/skips.py).
//
// Not another scoring rule, because the tags say the opposite and every way of asking them was
// tried. Camodo Gaming came 3rd for Deadstop; his best game (Nightmare Drive: Zombies, Driving,
// Survival) scores a perfect 1.0 here and 0.70 on the two-sided similarity used for look-alikes,
// above Splattercatgaming's best (0.475) and Idle cub's (0.527), and the share of a game's own tags
// that ours lacks is the same for him and Splattercatgaming (0.57). On the numbers they are the same
// channel, so any cut that moved him moved the ones we want. What rules him out - 3D realistic co-op
// automobile sims against our solo 2.5D side-scrolling incremental - simply isn't in the tags.
// Free mail: whatever it is called, the person reads it themselves. Only the custom domains can
// tell us anything, so these are taken out before the roster test below.
const FREE_MAIL = new Set(["gmail.com", "googlemail.com", "outlook.com", "hotmail.com", "hotmail.co.uk",
  "hotmail.fr", "hotmail.de", "live.com", "live.co.uk", "live.de", "yahoo.com", "yahoo.co.jp", "yahoo.fr",
  "ymail.com", "icloud.com", "me.com", "aol.com", "proton.me", "protonmail.com", "pm.me", "gmx.de",
  "gmx.net", "gmx.com", "web.de", "t-online.de", "mail.ru", "yandex.ru", "yandex.com", "naver.com",
  "daum.net", "qq.com", "163.com", "zoho.com", "tutanota.com", "fastmail.com", "mail.com", "orange.fr",
  "free.fr", "libero.it", "seznam.cz", "wp.pl", "o2.pl", "onet.pl", "abv.bg", "bk.ru", "list.ru", "inbox.ru"]);
// How many channels in the whole list answer at each custom domain. A creator's own domain is theirs
// alone; a network, label or management company answers for a roster, so its domain comes back again
// and again. That count is the whole signal - no list of agency names to keep up to date, and it
// catches the ones whose name says nothing (screenwavemedia.com answers for 16 channels).
export function rosterDomains(data) {
  if (!data._domains) {
    const m = new Map();
    for (const c of data?.creators || []) {
      for (const [addr] of c.e || []) {
        const dom = String(addr).split("@")[1]?.toLowerCase();
        if (!dom || FREE_MAIL.has(dom)) continue;
        if (!m.has(dom)) m.set(dom, new Set());
        m.get(dom).add(c.id);
      }
    }
    data._domains = new Map([...m].map(([dom, ids]) => [dom, ids.size]));
  }
  return data._domains;
}
// The address we would use, where it belongs to a company rather than to them. Three channels, not
// two: a creator with a second channel on their own domain makes two, and two of the 34 this first
// flagged were exactly that (maxpalaro.com.br, arhn.eu). It is a floor, not a count - an agency with
// one client on the list looks like a personal domain (7studiosagency.com did).
// A mailbox that names a function rather than a person or a channel. The distinction that matters is
// not whether an agency is involved - 23 of the 27 agency addresses on the Deadstop list are a
// mailbox named after the creator, 20.2M subscribers between them, and someone there is paid to
// handle that client. It is the general desk that kills a free-key pitch: it arrives beside invoices
// and sponsorship offers, read by whoever handles everything. So only 4 channels are worth a warning.
const DESK_MAILBOX = /^(info|business|biz|contact|kontakt|hello|hi|mail|e?mail|press|presse|media|marketing|support|help|admin|office|management|mgmt|booking|bookings|inquiries|enquiries|anfragen|team|sales|partner|partners|partnerships|collab|collabs|sponsor|sponsors|sponsorship|no-?reply|yt|youtube)([._-]?\d+)?$/i;
const bare = (x) => String(x || "").toLowerCase().replace(/[^a-z0-9]/g, "");
// Whether this mailbox carries the channel's own name, as handofblood@ does on HandOfUncut: then
// it is theirs however generic the domain is.
function namesThem(mailbox, c) {
  const mb = bare(mailbox);
  if (mb.length < 4) return false;
  return bare(c.t).includes(mb) || mb.includes(bare(c.h)) || bare(c.h).includes(mb);
}
// The case worth flagging: a company's domain AND a mailbox that names nobody.
export function companyDesk(c, data) {
  const co = companyRoute(c, data);
  if (!co) return null;
  const addr = sureEmail(c, data)?.addr || (c.e || [])[0]?.[0];
  const mailbox = addr ? String(addr).split("@")[0] : "";
  return DESK_MAILBOX.test(mailbox) && !namesThem(mailbox, c) ? { ...co, mailbox } : null;
}

export function companyRoute(c, data) {
  const addr = sureEmail(c, data)?.addr || (c.e || [])[0]?.[0];
  const dom = addr ? String(addr).split("@")[1]?.toLowerCase() : null;
  if (!dom || FREE_MAIL.has(dom)) return null;
  const channels = rosterDomains(data).get(dom) || 1;
  return channels >= 3 ? { domain: dom, channels } : null;
}

export function skipped(c, data, appid) {
  return !!(appid && data?.skips?.[appid]?.[c.id]);
}
// What this channel says about being pitched (notes.py). Half of a vetted list says something, and
// it changes what you send or where you send it, so it belongs on the row rather than in a file.
// Checked everywhere, or asked not to be emailed (dead_ends.py): there is no way to write to them.
// Only for a creator without an address, so a mark can never hide one that turns up later.
export function deadEnd(c, data) {
  return (!c.e?.length && data?.dead_ends?.[c.id]) || null;
}
export function pitchNote(c, data) {
  return data?.notes?.[c.id]?.note || null;
}
// The conditions worth a word of their own, because getting them wrong costs more than a no: AI
// bans (one of them blacklists developers who hide it), channels that only take paid placement,
// ones that answer no requests at all, and a side channel whose main one is somewhere else.
const NOTE_FLAGS = [
  [/generativ|\bIA G|100% human|AI generated|AI-generated/i, "AI", "They have a rule about generative AI - read the note before writing"],
  [/paid (promo|placement|only)|no longer accepts unpaid|sponsor(ship)?s? only|rate card|starts at \$/i, "paid only", "They take paid placement, not keys"],
  [/no reply|will not reply|does not accept (requests|submissions)|refuses dev|not accepting/i, "no requests", "They say they do not take pitches"],
  [/second(ary)? channel|main channel|side channel|routes .*(to|channel)|VOD (channel|archive)/i, "other channel", "The channel to pitch may be a different one"],
  [/agenc|management|mgmt|talent/i, "via agency", "Contact goes through an agency or manager"],
];
export function noteFlags(note) {
  return note ? NOTE_FLAGS.filter(([re]) => re.test(note)).map(([, label, help]) => ({ label, help })) : [];
}
const TYPE_HELP = {
  "indie-variety": "Plays lots of different games, mostly small ones",
  variety: "Plays lots of different games, often big ones",
  "one-game": "Mostly one game",
  "few-games": "Only a few of the games we searched so far",
  feed: "Posts trailers and announcements, not playthroughs: an official or trailer channel",
  press: "Games press with a YouTube channel: it's on the press list, so pitch it under Press & trailers",
  skipped: "You ruled them out for this game",
};
const SOURCES = { youtube: "on their YouTube channel (on our list)", description: "in their channel description", links: "on a page they link to (Linktree, website) or typed into their About links", video: "under one of their videos", revealed: "behind YouTube's View email button" };
const LANGS = { en: "English", ru: "Russian", de: "German", fr: "French", pt: "Portuguese", es: "Spanish", ja: "Japanese", tr: "Turkish", it: "Italian", pl: "Polish", ko: "Korean", zh: "Chinese", nl: "Dutch", sv: "Swedish", uk: "Ukrainian", ar: "Arabic", id: "Indonesian", vi: "Vietnamese", th: "Thai", cs: "Czech", hu: "Hungarian", fi: "Finnish", da: "Danish", no: "Norwegian", ro: "Romanian", el: "Greek", he: "Hebrew", hi: "Hindi" };

import { huntStrip, HUNT_CSS } from "./creators-hunt.js";
import { addressCounts, emailTrust, trustedEmail } from "./creators-trust.js";
import { launchView } from "./launch.js";
import { eventsView } from "./events.js";
import { keysOpened, keysView } from "./keys.js";
import { newsBadge } from "./news.js";

let C = null;
const st = { view: "creators", pf: { q: "", kind: "all", lang: "all", country: "all", reach: "all", email: "any" }, pshown: PAGE, data: null, error: null, loading: false, progress: null, tw: null, root: null, f: { q: "", email: "any", active: "all", subs: null, views: null, type: "all", lang: "all", genre: "all", game: "all", fit: null, look: null, sort: "best" }, shown: PAGE, open: new Set() };

const now = () => Math.floor(Date.now() / 1000);
const num = (n) => (n == null ? "–" : C.fmtNum(n));
const subs = (n) => n == null ? "hidden" : n >= 1e6 ? `${(n / 1e6).toFixed(n >= 1e7 ? 0 : 1)}M` : n >= 1e3 ? `${(n / 1e3).toFixed(n >= 1e4 ? 0 : 1)}k` : String(n);
const ago = (t) => { if (!t) return "–"; const d = Math.floor((now() - t) / DAY); return d < 1 ? "today" : d < 60 ? `${d} d ago` : d < 730 ? `${Math.round(d / 30)} mo ago` : `${Math.round(d / 365)} y ago`; };

// Newest upload (or newest video we found, until that's read) and what it says.
export function lastActive(c) { return c.lu || c.lv || null; }
export function activity(c, today = now()) {
  const t = lastActive(c);
  if (!t) return "unknown";
  const d = (today - t) / DAY;
  // Twitch: we only see their broadcasts of games we searched, so an old one doesn't mean they stopped.
  if (c.pl === "tw") return d <= 30 ? "active" : "unknown";
  if (d > 90) return "inactive";
  // One upload lately (a lone Short) isn't a habit: active needs 3+ uploads in 90 days, once that's read.
  return d > 30 || (c.u90 != null && c.u90 < 3) ? "quiet" : "active";
}
export function sizeFactor(s) {
  if (s == null) return 0.5;
  return s < 500 ? 0.4 : s < 1000 ? 0.65 : s <= 300000 ? 1 : s <= 1e6 ? 0.75 : 0.5;
}
// Typical views per video -> 0.05 (200 or fewer) rising evenly per tenfold to 1 at 5,000, 1 up to 300k,
// then down to 0.6 at 3M+ (too big to answer a small studio).
export function viewsFactor(v) {
  const l = Math.log10(Math.max(v, 1)), lo = Math.log10(200), hi = Math.log10(5000);
  if (l <= lo) return 0.05;
  if (l < hi) return 0.05 + 0.95 * (l - lo) / (hi - lo);
  if (l <= Math.log10(3e5)) return 1;
  return Math.max(0.6, 1 - 0.4 * (l - Math.log10(3e5)));
}
// Typical live viewers -> 0.05 (3 or fewer) rising evenly per tenfold to 1 at 50, 1 up to 2,000, then
// down to 0.6 at 20,000+.
export function viewersFactor(v) {
  const l = Math.log10(Math.max(v, 1)), lo = Math.log10(3), hi = Math.log10(50);
  if (l <= lo) return 0.05;
  if (l < hi) return 0.05 + 0.95 * (l - lo) / (hi - lo);
  if (l <= Math.log10(2000)) return 1;
  return Math.max(0.6, 1 - 0.4 * (l - Math.log10(2000)));
}
export function reach(c) {
  if (c.pl === "tw") return c.mv == null ? 0.6 * sizeFactor(c.s) : c.mvk === "live" ? viewersFactor(c.mv) : 0.8 * viewersFactor(c.mv);
  return c.mv != null ? viewsFactor(c.mv) : 0.6 * sizeFactor(c.s);
}
const ACTIVE_FACTOR = { active: 1, quiet: 0.6, inactive: 0.15, unknown: 0.5 };
// The views tier (TIERS) or null: below Bronze, not known, or Twitch never seen live.
export function tier(c) {
  if (c.mv == null || (c.pl === "tw" && c.mvk !== "live")) return null;
  const m = TIER_MIN[c.pl === "tw" ? "tw" : "yt"];
  return [...TIERS].reverse().find((t) => c.mv >= m[t]) || null;
}
// The small colored badge next to a channel's name, with what it means in its title.
function tierBadge(c) {
  const t = tier(c);
  if (!t) return null;
  const tw = c.pl === "tw";
  const min = TIER_MIN[tw ? "tw" : "yt"][t];
  return C.h(`span.cr-tier.is-${t}`, { title: `${TIER_NAME[t]}: typical ${num(c.mv)} ${tw ? "live viewers" : "views per video"} (${TIER_NAME[t]} is ${num(min)}+)` }, `${TIER_EMOJI[t]} ${TIER_NAME[t]}`);
}
// How sure a genre overlap is with n games behind it: 1 -> 0.33, 2 -> 0.5, 4 -> 0.67, 10 -> 0.83.
export function confidence(n) { return n > 0 ? n / (n + 2) : 0; }
// How their videos of small games (under 5,000 reviews, like ours) do against their typical views,
// damped to 0.7-1.3; 1 when not known.
export function smallGameFactor(c) {
  if (c.sm == null || !c.mv) return 1;
  return Math.min(1.3, Math.max(0.7, Math.sqrt(c.sm / c.mv)));
}
// For a creator who already covered the game: their reach x activity x how that coverage did against
// their typical views (at most 1.5x). Without typical views, how many views it got (viewsFactor).
export function playedBoost(c, appid, today = now()) {
  const g = c.g.find((x) => x[0] === appid);
  if (!g) return 0;
  const views = g[4] ?? (g[1] ? g[3] / g[1] : 0);  // typical views of their videos of it, else the average
  const perf = c.mv ? Math.min(1.5, views / c.mv) : c.pl === "tw" ? viewersFactor(views) : viewsFactor(views);
  return reach(c) * ACTIVE_FACTOR[activity(c, today)] * perf;
}
// Best overall: reach x activity x how many games stand behind their genres. Our games' creators
// first (callers add that); an email is a filter, not a score.
export function overallScore(c, today = now()) {
  return reach(c) * ACTIVE_FACTOR[activity(c, today)] * confidence(c.pn ?? c.g.length);
}

// A game's tags as weights: its first (non-generic) tags count most.
export function gameWeights(game, meta) {
  const w = new Map();
  (game?.t || []).filter((t) => !meta.has(t)).forEach((t, i) => w.set(t, Math.max(0.2, 1 - i / 8)));
  return w;
}
// A game this small (reviews) is the kind of game ours is: covering a lot of them is the signal we
// want. SMALL_GAME in server/creators/export.py.
const SMALL_GAME = 5000;
// How close one covered game has to be to count as a game of our kind.
const MATCH_HIT = 0.25;
// Covering this many small games counts as full indie breadth, and a channel with none still keeps
// BREADTH_FLOOR of its relevance.
//
// 16, not 8: at 8 the term saturated so early that it stopped telling the two apart. Camodo Gaming
// covers exactly 8 and so scored full breadth, level with Idle cub on 31, and came 3rd for Deadstop
// while mostly playing big games. Weighting by the share of their games that are small doesn't fix
// it, because that barely separates them either (Camodo 50%, Wanderbots 53%) - the count is what
// does: 8 against 24. Raising it moves Camodo to 38th while lifting every channel that really does
// live on small games (Wanderbots 209th to 95th, Splattercatgaming 17th to 10th, Idle cub 62nd to
// 33rd). Higher still would start burying honest small channels like iampanax, 11 small games and
// nothing else.
const BREADTH_GAMES = 16;
const BREADTH_FLOOR = 0.3;
// Tags per game that count, and the scale that puts a close neighbour of ours near 1.
const TOP_TAGS = 10;
const MATCH_SCALE = 3;
// Their best match counts in full; the next two only confirm it.
const MATCH_WEIGHTS = [1, 0.3, 0.15];
// How close one game they covered is to ours, 0 to 1. Each game is judged on its own and the result
// is divided by that game's own tag weight, never by the whole channel's, so covering fifty games
// cannot dilute a match the way a channel-wide genre profile does.
export function gameMatch(game, weights) {
  const tags = (game?.t || []).slice(0, TOP_TAGS);
  let hit = 0, all = 0;
  tags.forEach((t, i) => {
    const w = 1 - i / (TOP_TAGS + 2);
    all += w;
    hit += w * (weights.get(t) || 0);  // gameWeights already left the meta tags out
  });
  return all ? Math.min(1, hit / all * MATCH_SCALE) : 0;
}
// What a game looks like, from its own tags: flat (2D and the like) or solid (3D and the like). The
// genres never carry this. Deadstop is 2.5D side-scrolling, and the channels that ranked highest for
// it on genre alone - GameEdged, SullivanCooper, Kanzalone, Camodo Gaming - cover no flat games at
// all, while every channel the owner recognised as a fit covers them about half the time
// (Wanderbots 64%, Idle cub 75%, Angory Tom 67%, Splattercatgaming 53%). Someone who has never once
// picked up a 2D game is a poor bet for ours whatever the tags say.
const LOOK_TAGS = {
  flat: ["2D", "2.5D", "Side Scroller", "Pixel Graphics", "2D Platformer", "Hand-drawn"],
  solid: ["3D", "First-Person", "Third Person", "3D Platformer"],
};
// Top-Down and Isometric are deliberately out of both: plenty of them are 3D, so they would say the
// wrong thing rather than nothing.
export function lookSets(data) {
  if (!data._look) {
    const byName = new Map(Object.entries(data?.tags || {}).map(([id, n]) => [n, Number(id)]));
    const pick = (names) => new Set(names.map((n) => byName.get(n)).filter((t) => t != null));
    data._look = { flat: pick(LOOK_TAGS.flat), solid: pick(LOOK_TAGS.solid) };
  }
  return data._look;
}
// A game's look, or null when its tags say both or neither: no opinion beats a wrong one.
// A game's look. The export reads it from the game's whole tag list and puts it in "lk", because
// Steam's players often rank 2D or 3D past the ten tags we carry (How Many Dudes? has 2D at 19).
// The tag scan is the fallback for an export made before that, and sees only those ten.
export function lookOf(game, look) {
  if (game?.lk) return game.lk;
  if (!look) return null;
  const t = game?.t || [];
  for (const x of t) {
    if (look.flat.has(x)) return "flat";
    if (look.solid.has(x)) return "solid";
  }
  return null;
}
// Covering this share of games that look like ours counts in full; below it the fit fades to
// LOOK_FLOOR, never to zero, because a creator can always try something new.
const LOOK_SHARE = 0.5;
const LOOK_FLOOR = 0.25;
// How much of a creator's coverage looks like the game, 0 to 1. Only their games whose tags take a
// side count, and the verdict is shrunk by how many those are, so a channel we know from three
// games is nudged, not judged.
export function lookFactor(c, want, games, look) {
  if (!want) return 1;
  let n = 0, hit = 0;
  for (const g of c.g) {
    const l = lookOf(games?.[g[0]], look);
    if (!l) continue;
    n += 1;
    if (l === want) hit += 1;
  }
  if (!n) return 1;
  const raw = LOOK_FLOOR + (1 - LOOK_FLOOR) * Math.min(1, hit / n / LOOK_SHARE);
  return 1 - confidence(n) * (1 - raw);
}
// How well a creator fits a game: { score, base, bonus, genre, match, small, played }.
//
// It asks "would they cover our game?", not "is our genre what their channel is about?". Those come
// apart badly for the creators worth the most: someone who plays a wide spread of new indie games is
// the best target we have, but a channel-wide genre profile normalised over everything they touch
// gives them a thin slice of every tag, and the profile is cut to its 8 strongest tags on the way
// out, so our tags usually fall outside it and they score zero. Wanderbots (45 games) and Idle cub
// (31) both scored exactly 0 for Deadstop that way, while a channel with two driving games sat in
// the top twenty. So relevance is the best few games they actually covered, each judged on its own,
// and breadth of small-game coverage lifts rather than dilutes.
export function fit(c, appid, weights, games, today = now(), look = null) {
  const played = c.g.some((g) => g[0] === appid);
  const sims = c.g.map((g) => gameMatch(games?.[g[0]], weights)).sort((a, b) => b - a);
  // Their best match, plus fading credit for the next two confirming it. Not a mean of the top
  // three: a mean divides one real match by three and so dilutes breadth all over again, which is
  // the whole fault being fixed here. Everything else they cover can only add.
  const match = Math.min(1, MATCH_WEIGHTS.reduce((a, f, i) => a + f * (sims[i] || 0), 0));
  const small = c.g.filter((g) => ((games?.[g[0]] || {}).r ?? Infinity) < SMALL_GAME).length;
  const breadth = BREADTH_FLOOR + (1 - BREADTH_FLOOR) * Math.min(1, small / BREADTH_GAMES);
  const looks = lookFactor(c, lookOf(games?.[appid], look), games, look);
  const genre = Math.pow(match, 0.8) * breadth * looks;
  const base = genre * ACTIVE_FACTOR[activity(c, today)] * reach(c) * smallGameFactor(c);
  const bonus = played ? playedBoost(c, appid, today) : 0;
  return { score: base + bonus, base, bonus, genre, match, small, look: looks,
           hits: sims.filter((s) => s >= MATCH_HIT).length, played };
}

// Genre fit and look cut a game's list after the other filters: scores every row with fit() into
// scored, and gives each its gshare (genre fit against the best one left, the way the Fit column is
// a share of the best score: the Fit column counts reach too, so a tiny channel with a perfect genre
// match shows a low Fit but a high gshare). Look is how much of what they cover looks like this game
// (2D here, 3D for a 3D one): the one number that reproduced the owner's own read of the list.
export function cutByFit(rows, appid, f, data, today = now(), scored = new Map()) {
  // fit() doesn't depend on the filters, so each creator's is worked out once per game (and hour,
  // for its activity) and kept on the data: every chip and preset click used to score all 43,000
  // again, the biggest part of a redraw.
  const memoKey = `${appid}:${Math.floor(today / 3600)}`;
  if (data._fitKey !== memoKey) { data._fitKey = memoKey; data._fit = new Map(); }
  const memo = data._fit;
  let look = null, weights = null;
  for (const c of rows) {
    let r = memo.get(c.id);
    if (!r) {
      look ??= lookSets(data);
      weights ??= gameWeights(data.games[appid], data.metaSet || new Set(data.meta || []));
      r = fit(c, appid, weights, data.games, today, look);
      memo.set(c.id, r);
    }
    scored.set(c.id, r);
  }
  const best = Math.max(...rows.map((c) => scored.get(c.id).genre), 1e-9);
  for (const c of rows) scored.get(c.id).gshare = scored.get(c.id).genre / best * 100;
  const [fitMin, fitMax] = stopRange(f.fit, FIT_STOPS);
  if (fitMin > 0 || fitMax < Infinity) rows = rows.filter((c) => { const g = scored.get(c.id).gshare; return g >= fitMin && g <= fitMax; });
  const [lookMin, lookMax] = stopRange(f.look, FIT_STOPS);
  if (lookMin > 0 || lookMax < Infinity) rows = rows.filter((c) => { const l = scored.get(c.id).look * 100; return l >= lookMin && l <= lookMax; });
  return { rows, scored };
}
// Which preset each YouTube creator first makes for a game, tightest first: id -> { tier, score },
// tier the index in PRESET_LINES and score the Fit column's. Exactly the list the dashboard shows
// with that chip picked and nothing else changed, which is what the reveal queue orders by.
export function presetTiers(data, appid, today = now()) {
  const out = new Map();
  PRESET_LINES.forEach(([, , , x], tier) => {
    const f = { q: "", email: "any", active: "all", type: "all", lang: "all", genre: "all", game: String(appid),
      ...presetRanges(x) };
    const { rows, scored } = cutByFit(filterCreators(data.creators, f, data, today), appid, f, data, today);
    for (const c of rows) if (!out.has(c.id)) out.set(c.id, { tier, score: scored.get(c.id).score });
  });
  return out;
}

// Where the two handles sit, as real numbers. No pair, or both at the ends, means no limit either way.
export function stopRange(pair, stops) {
  const [a, b] = pair || anyRange(stops);
  return [stops[a] ?? 0, stops[b] ?? Infinity];
}
// What the pair reads as in words, so the slider always says what it is doing.
export function stopLabel(pair, stops, unit, any, fmt = subs) {
  const [lo, hi] = stopRange(pair, stops);
  if ((lo <= 0 || lo === Infinity) && hi === Infinity) return any;  // the handles can't both sit on "no limit"
  if (hi === Infinity) return `${fmt(lo)}+ ${unit}`;
  if (lo <= 0) return `up to ${fmt(hi)} ${unit}`;
  return `${fmt(lo)}\u2013${fmt(hi)} ${unit}`;
}
export function filterCreators(list, f, data, today = now()) {
  const q = f.q.trim().toLowerCase();
  const genre = f.genre === "all" ? null : Number(f.genre);
  return list.filter((c) => {
    if (q && !`${c.t || ""} ${c.h || ""} ${c.e.map((e) => e[0]).join(" ")} ${c.g.map((g) => data.games[g[0]]?.n || "").join(" ")}`.toLowerCase().includes(q)) return false;
    if (f.email === "yes" && !c.e.length) return false;
    if (f.email === "no" && c.e.length) return false;
    if (f.email === "hidden" && (c.e.length || c.b !== 1)) return false;
    if (f.email === "dead" && !(deadEnd(c, data) && !deadEnd(c, data).url)) return false;
    if (f.email === "form" && !deadEnd(c, data)?.url) return false;
    if (EGRADES.includes(f.email) && EGRADES.indexOf(bestEmail(c)?.[2]) < EGRADES.indexOf(f.email)) return false;
    if (f.active !== "all" && activity(c, today) !== f.active) return false;
    // Both ends inclusive, so "up to 10k" keeps a channel on exactly 10,000. A channel whose number
    // we don't have drops out only once a handle is actually off its end.
    const [sLo, sHi] = stopRange(f.subs, SUBS_STOPS);
    if ((sLo > 0 || sHi < Infinity) && (c.s == null || c.s < sLo || c.s > sHi)) return false;
    const [vLo, vHi] = stopRange(f.views, viewStops(c.pl === "tw"));
    if (vLo > 0 || vHi < Infinity) {
      const v = c.pl === "tw" && c.mvk !== "live" ? null : c.mv;  // a Twitch VOD count isn't live viewers
      if (v == null || v < vLo || v > vHi) return false;
    }
    // Outlets sit outside the breadth types: every other Type leaves them out, and their own two
    // show only them.
    const appid = f.game === "all" ? null : Number(f.game);
    const out = skipped(c, data, appid);
    if (f.type === "skipped") { if (!out) return false; }
    else if (out) return false;
    else {
      const kind = outlet(c, data);
      if (f.type === "feed" || f.type === "press") { if (kind !== f.type) return false; }
      else if (kind) return false;
      else if (f.type !== "all" && c.cat !== f.type) return false;
    }
    if (f.lang !== "all" && (c.l || "?") !== f.lang) return false;
    if (genre != null && !c.p.slice(0, 4).some(([t]) => t === genre)) return false;
    return true;
  });
}

// Reads a big answer as text while showing how far it got: the server says the unpacked size in
// X-Raw-Size (the browser unpacks the gzip as it reads), so done/total is a true fraction.
async function readText(res, onProgress) {
  const total = Number(res.headers.get("X-Raw-Size")) || 0;
  if (!res.body || !total) return res.text();
  const reader = res.body.getReader();
  const parts = [];
  let got = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    parts.push(value);
    got += value.length;
    onProgress(got, total);
  }
  const all = new Uint8Array(got);
  let at = 0;
  for (const p of parts) { all.set(p, at); at += p.length; }
  return new TextDecoder().decode(all);
}

const mb = (n) => (n / 1e6).toFixed(n < 1e7 ? 1 : 0);
const progressText = ({ got, total }) => `${Math.min(99, Math.floor(got / total * 100))}% (${mb(got)} of ${mb(total)} MB)`;
const fixUp = (list) => { for (const c of list) { c.e ||= []; c.g ||= []; c.p ||= []; c.k ||= {}; } };

// The YouTube creators and everything else first; the Twitch streamers, most of the bytes, after
// (export.py writes them to a file of their own), so the page is usable while they come in. Both
// through the browser's saved copies (C.saved, saved.js): the last list shows at once and the new
// one replaces it when it's in.
function useCreators(raw) {
  // A copy of the top level: the saved copy is the server's file as it came.
  const d = { ...raw, metaSet: new Set(raw.meta || []) };
  fixUp(d.creators);
  if (d.streamers) { fixUp(d.streamers); st.tw = { done: true }; }
  else d.streamers = st.data?.streamers && twReady() ? st.data.streamers : [];
  st.data = d;
}

async function load() {
  if (st.loading) return;
  st.loading = true;
  st.error = null;
  st.progress = null;
  try {
    const fetchIt = async () => {
      const res = C.dataOverride
        ? await fetch(`${C.dataOverride}/creators.json`, { cache: "no-store" })
        : await C.adminGet("creators", 600000);  // a slow line can need minutes
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return readText(res, (got, total) => {
        st.progress = { got, total };
        if (st.root && !st.data) st.root.firstChild && (st.root.firstChild.textContent = `Loading the creator list… ${progressText(st.progress)}`);
      });
    };
    const raw = C.saved ? await C.saved("admin:creators", fetchIt, { onFresh: (v) => { useCreators(v); creatorsTop(C); draw(); } }) : JSON.parse(await fetchIt());
    useCreators(raw);
    // An older export still has the streamers inside; a newer one leaves them for loadStreamers.
    if (!raw.streamers) loadStreamers();
  } catch (e) {
    if (e.signedOut) return;
    st.error = e.name === "TimeoutError" ? "The creator list took over 10 minutes to download; try again."
      : /not_built|404/.test(e.message) ? "The creator list isn't built yet: the server writes it after its next hourly run." : `Couldn't load the creator list: ${e.message}`;
  } finally {
    st.loading = false;
  }
  creatorsTop(C);
  draw();
}

async function loadStreamers() {
  if (st.tw && !st.tw.error) return;
  st.tw = { done: false, got: 0, total: 0, note: C.h("span.cr-muted.cr-twload") };
  const tw = st.tw;
  const show = () => { tw.note.textContent = tw.error ? `Twitch streamers didn't load: ${tw.error}` : tw.total ? `Loading Twitch streamers… ${progressText(tw)}` : "Loading Twitch streamers…"; };
  show();
  const use = (data) => {
    const list = data.streamers || [];
    fixUp(list);
    st.data.streamers = list;
    tw.done = true;
  };
  try {
    const fetchIt = async () => {
      const res = C.dataOverride
        ? await fetch(`${C.dataOverride}/streamers.json`, { cache: "no-store" })
        : await C.adminGet("creators?part=streamers", 900000);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return readText(res, (got, total) => { tw.got = got; tw.total = total; show(); });
    };
    use(C.saved ? await C.saved("admin:streamers", fetchIt, { onFresh: (v) => { use(v); creatorsTop(C); draw(); } }) : JSON.parse(await fetchIt()));
  } catch (e) {
    if (e.signedOut) return;
    tw.error = e.name === "TimeoutError" ? "it took too long; open the Twitch tab to try again" : /not_built|404/.test(e.message) ? "not built yet (the server writes them after its next hourly run)" : e.message;
    show();
  }
  creatorsTop(C);
  draw();
}

// True once the streamers are in; until then a view that needs them shows where loading is.
const twReady = () => st.tw?.done;
const twWait = () => C.h("div", C.h("p.empty", st.tw?.note || "Loading Twitch streamers…"), st.tw?.error ? C.h("button.btn", { onclick: () => loadStreamers() }, "Try again") : null);

export function creatorsTop(ctx) {
  C = ctx;
  const set = (id, ...kids) => { const el = document.getElementById(id); if (el) el.replaceChildren(...kids); };
  const cap = document.getElementById("fb-capsule"); if (cap) cap.hidden = true;
  set("fb-title", "Creators");
  const d = st.data;
  set("fb-updated", d ? `${C.plural(d.creators.length, "YouTube creator")} and ${twReady() ? C.plural(d.streamers.length, "Twitch streamer") : "the Twitch streamers"} who covered the ${num(d.searched)} Steam games searched so far · updated ${C.fmtDateTime(d.generated)}` : "YouTube creators who make videos of Steam games, from the server's collector");
  for (const id of ["fb-links", "fb-stats", "fb-expand"]) set(id);
}

export function creatorsView(ctx) {
  C = ctx;
  injectCss();
  st.root ??= C.h("div.crv");
  if (!st.data && !st.loading && !st.error) load();
  if (st.view === "keys") keysOpened();  // back on the page: a failed key load is tried again
  draw();
  return st.root;
}

function draw() {
  const { h } = C;
  const root = st.root;
  if (!root) return;
  if (!st.data) {
    root.replaceChildren(h("p.empty", st.error || `Loading the creator list…${st.progress ? ` ${progressText(st.progress)}` : ""}`));
    return;
  }
  const d = st.data;
  const switcher = h("div.cr-row.cr-switch", C.chips([["creators", `YouTube creators (${num(d.creators.length)})`], ["twitch", twReady() ? `Twitch streamers (${num(d.streamers.length)})` : st.tw?.error ? "Twitch streamers (failed)" : "Twitch streamers (loading)"], ["press", `Press & trailers (${num((d.press || []).length)})`], ["outreach", "Outreach"], ["launch", "Launch checklist"], ["events", "Events & awards"], ["keys", "Keys"]],
    st.view, (v) => { if (v === "keys") keysOpened(); st.view = v; draw(); }, "Show"), newsBadge(C));
  if (st.view === "press") {
    root.replaceChildren(switcher, pressView(d));
    return;
  }
  if (st.view === "outreach") {
    root.replaceChildren(switcher, outreachView(d));
    return;
  }
  if (st.view === "events") {
    root.replaceChildren(switcher, eventsView(C, d, draw));
    return;
  }
  if (st.view === "launch") {
    root.replaceChildren(switcher, launchView(C, d, draw));
    return;
  }
  if (st.view === "keys") {
    root.replaceChildren(switcher, keysView(C, d, draw));
    return;
  }
  const today = now();
  // Twitch streamers come in the same shape as YouTube creators (export.py), so one view shows both.
  const tw = st.view === "twitch";
  if (tw && !twReady()) {
    root.replaceChildren(switcher, twWait());
    return;
  }
  const all = tw ? d.streamers : d.creators;
  const who = tw ? "streamer" : "creator";
  const ownGames = Object.entries(d.games).filter(([, g]) => g.own).map(([id, g]) => [Number(id), g]).sort((a, b) => a[1].n.localeCompare(b[1].n));
  const gameId = st.f.game === "all" ? null : Number(st.f.game);
  const weights = gameId ? gameWeights(d.games[gameId], d.metaSet) : null;

  // Summary cards: counts over the whole list, the same until the data changes, so worked out once.
  d._counts ??= {};
  const counts = d._counts[st.view] ??= (() => {
    const bySource = {};
    for (const c of all) for (const s of new Set(c.e.map((e) => e[1]))) bySource[s] = (bySource[s] || 0) + 1;
    const langCount = {}, genreCount = {};
    for (const c of all) {
      const l = c.l || "?"; langCount[l] = (langCount[l] || 0) + 1;
      for (const [t] of c.p.slice(0, 3)) genreCount[t] = (genreCount[t] || 0) + 1;
    }
    return { withEmail: all.filter((c) => c.e.length).length, bySource, own: all.filter((c) => c.own).length,
      yt: all.filter((c) => c.yt).length, hidden: all.filter((c) => !c.e.length && c.b === 1).length,
      active: all.filter((c) => activity(c, today) === "active").length, langCount, genreCount };
  })();
  const bySource = (s) => counts.bySource[s] || 0;
  const card = (label, value, sub, onclick) => h(onclick ? "button.cr-card.is-link" : "div.cr-card", onclick ? { type: "button", onclick } : null,
    h("div.cr-card-v", value), h("div.cr-card-l", label), sub ? h("div.cr-card-s", sub) : null);
  const setF = (patch) => { Object.assign(st.f, patch); st.shown = PAGE; draw(); };
  // Genre fit, size and views: one track with two handles each. Fixed buckets ("1k-10k") couldn't say
  // "everyone over 20k", and the view filter went by the badge tiers, which have no stop between
  // Silver's 5k and Gold's 25k, so "10k views or more" could not be asked for at all.
  //
  // Two range inputs laid over one another on the same track, not stacked one above the other: a
  // pair of tracks reads as two separate sliders. The inputs themselves let the pointer through, so
  // only the two thumbs are grabbable and the track underneath is drawn by the wrapper.
  //
  // Dragging must not rebuild the filter row the handle lives in - that would take the handle out
  // from under the pointer - so it writes the filter, redraws its own track and label, and leaves
  // the list until the dragging settles.
  function rangeFilter(key, stops, title, unit, any, fmt = undefined) {
    let timer = null;
    const last = stops.length - 1;
    const label = h("span.cr-rangeval", stopLabel(st.f[key], stops, unit, any, fmt));
    const track = h("div.cr-rangepair");
    const ends = [];
    const show = () => {
      label.textContent = stopLabel(st.f[key], stops, unit, any, fmt);
      const [a, b] = st.f[key] || anyRange(stops);
      track.style.setProperty("--cr-a", `${a / last * 100}%`);
      track.style.setProperty("--cr-b", `${b / last * 100}%`);
      // Whichever handle sits at an end would otherwise be buried when both meet there.
      ends[0].style.zIndex = a > last - a ? 3 : 2;
      ends[1].style.zIndex = a > last - a ? 2 : 3;
    };
    const apply = (moved) => {
      let [a, b] = ends.map((el) => Number(el.value));
      // Push the other handle along rather than refusing to move: dragging past is what people try.
      if (a > b) { if (moved === 0) b = a; else a = b; ends[0].value = String(a); ends[1].value = String(b); }
      st.f[key] = a === 0 && b === last ? null : [a, b];
      show();
      st.shown = PAGE;
      clearTimeout(timer);
      timer = setTimeout(drawList, 120);
    };
    const at = st.f[key] || anyRange(stops);
    for (const [i, name] of [[0, `least ${unit}`], [1, `most ${unit}`]]) {
      // The bottom handle stops one short of the top: "at least no limit" means nobody.
      const el = h("input.cr-range", { type: "range", min: "0", max: String(i === 0 ? last - 1 : last),
        step: "1", value: String(at[i]), "aria-label": `${title}, ${name}` });
      el.addEventListener("input", () => apply(i));
      ends.push(el);
    }
    track.append(...ends);
    show();
    // Full width, so the three of them stack under one another and the handles can be read against
    // each other rather than sitting two to a row.
    return [h("span.cr-flabel", title), h("div.cr-rangebox.cr-span", track, label)];
  }
  const cards = h("div.cr-cards",
    card(tw ? "Streamers" : "Creators", num(all.length), `${num(counts.own)} ${tw ? "streamed" : "made a video of"} our games`),
    card("With an email", num(counts.withEmail), tw ? `${num(bySource("description"))} description · ${num(bySource("youtube"))} from their YouTube` : `${num(bySource("description"))} description · ${num(bySource("links"))} links · ${num(bySource("video"))} videos · ${num(bySource("revealed"))} revealed`, () => setF({ email: "yes" })),
    tw ? card("Also on YouTube", num(counts.yt), "their YouTube channel is on our list")
      : card("Hidden email only", num(counts.hidden), "behind YouTube's captcha button", () => setF({ email: "hidden" })),
    card("Active", num(counts.active), tw ? "streamed a searched game in 30 days" : "uploaded in the last 30 days", () => setF({ active: "active" })));

  // Best for one of our games. Store titles run long - Deadstop's is 76 characters - so the chip is
  // the game's capsule and the name up to its colon, with the whole title as the tooltip and as what
  // a screen reader reads. The capsule is Steam's own by app id; if it doesn't load it simply goes,
  // leaving the short name.
  const shortName = (n) => { const head = n.split(": ")[0]; const t = head.length >= 3 ? head : n; return t.length > 24 ? `${t.slice(0, 23).trimEnd()}\u2026` : t; };
  const capsule = (id) => { const src = C.capsule?.(id); return src
    ? h("img.chip-thumb", { src, alt: "", loading: "lazy", onerror: (e) => { e.currentTarget.remove(); } }) : null; };
  const gamePick = h("div.cr-row", h("span.cr-label", "Best for"),
    C.chips([["all", "No game (everyone)"], ...ownGames.map(([id, g]) => [String(id), [capsule(id), shortName(g.n)], g.n])],
      st.f.game, (v) => setF({ game: v, fit: v === "all" ? null : st.f.fit, look: v === "all" ? null : st.f.look, sort: v === "all" ? (st.f.sort === "fit" ? "best" : st.f.sort) : "fit" }), "Best creators for a game"));

  // Filters.
  const langs = Object.entries(counts.langCount).sort((a, b) => b[1] - a[1]);
  const genres = Object.entries(counts.genreCount)
    .filter(([t]) => d.tags[t]).sort((a, b) => b[1] - a[1]).slice(0, 60);
  let fieldId = 0;
  const select = (label, value, options, key) => {
    const id = `cr-f${++fieldId}`;
    return [h("label.cr-flabel", { for: id }, label),
      h("select.cr-pick", { id, onchange: (e) => setF({ [key]: e.currentTarget.value }) },
        ...options.map(([v, text]) => h("option", { value: v, selected: v === value }, text)))];
  };
  const searchId = "cr-search";
  const search = h("input.cr-pick.cr-wide", { id: searchId, type: "search", placeholder: "Name, email or game", value: st.f.q });
  search.addEventListener("input", () => { st.f.q = search.value; st.shown = PAGE; drawList(); });
  // One grid: every label in the same column, every control starting at the same place, and the
  // three sliders under one another so their handles can be read against each other. Before this
  // the same eight filters came in four shapes spread over four ragged rows.
  // The ready-made cuts (PRESET_LINES), so the sliders can be played with and put back.
  const vstops = viewStops(tw);
  const PRESETS = [...PRESET_LINES.map(([v, t, help, x]) => [v, t, help, presetRanges(x, vstops)]),
    ["none", "No filter", "Clear the genre fit, look, size and views sliders",
      { fit: null, look: null, subs: null, views: null }]];
  const samePair = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
  const atPreset = PRESETS.find(([, , , f]) => samePair(st.f.fit, f.fit) && samePair(st.f.look, f.look)
    && samePair(st.f.subs, f.subs) && samePair(st.f.views, f.views));

  const filters = h("div.cr-filters",
    ...(gameId ? [h("span.cr-flabel", "Preset"),
      h("div.cr-span.cr-presets",
        C.chips(PRESETS.map(([v, t, help]) => [v, t, help]), atPreset ? atPreset[0] : null,
          (v) => setF(PRESETS.find((pp) => pp[0] === v)[3]), "Filter preset"),
        h("span.cr-presethint", atPreset ? atPreset[2] : "Your own settings"))] : []),
    h("label.cr-flabel", { for: searchId }, "Search"), h("div.cr-span", search),
    ...select("Email", st.f.email, [["any", "Any"], ["yes", "Has an email"], ["no", "No email yet"], ["hidden", "Hidden email only"], ["form", "By form or message"], ["dead", "No way in"], ["gold", "\u{1F947} Gold+ email"], ["platinum", "\u{1F3C6} Platinum+ email"], ["diamond", "\u{1F48E} Diamond email"]], "email"),
    ...select("Active", st.f.active, [["all", "Any"], ["active", "Active (30 days)"], ["quiet", "Quiet (30\u201390 days)"], ["inactive", "Inactive (90+ days)"], ["unknown", "Not known yet"]], "active"),
    ...select("Language", st.f.lang, [["all", "Any"], ...langs.map(([l, n]) => [l, `${LANGS[l] || (l === "?" ? "Not set" : l.toUpperCase())} (${n})`])], "lang"),
    ...select("Genre", st.f.genre, [["all", "Any"], ...genres.map(([t, n]) => [t, `${d.tags[t]} (${n})`])], "genre"),
    ...(gameId ? rangeFilter("fit", FIT_STOPS, "Genre fit", "genre fit", "Any genre fit", (n) => `${n}%`) : []),
    ...(gameId ? rangeFilter("look", FIT_STOPS, "Look", "like this game", "Any look", (n) => `${n}%`) : []),
    ...rangeFilter("subs", SUBS_STOPS, tw ? "Followers" : "Size", tw ? "followers" : "subscribers", "Any size"),
    ...rangeFilter("views", viewStops(tw), tw ? "Viewers" : "Views", tw ? "viewers" : "views", tw ? "Any viewers" : "Any views"),
    h("span.cr-flabel", "Type"),
    h("div.cr-span", C.chips([["all", "Any"], ...Object.entries(TYPES), ["press", "Press & outlets"],
      ["feed", "Trailer feeds"], ...(gameId ? [["skipped", "Ruled out"]] : [])],
      st.f.type, (v) => setF({ type: v }), "Type")));

  const list = h("div.cr-list");
  function drawList() {
    let rows = filterCreators(all, st.f, d, today);
    const scored = new Map();
    // Genre fit cuts before everything downstream, so the count, the emails and the Copy button all
    // mean the filtered list. gshare is each creator's genre fit against the best one left after the
    // other filters, the same way the Fit column's number is a share of the best score: the Fit column
    // counts reach too, so a tiny channel with a perfect genre match shows a low Fit but a high gshare,
    // and the row's tooltip says both.
    if (gameId) ({ rows } = cutByFit(rows, gameId, st.f, d, today, scored));
    const overall = (c) => (c.own ? 10 : 0) + overallScore(c, today);  // our games' creators first
    const key = {
      fit: (c) => scored.get(c.id)?.score || 0,
      best: overall,
      views: (c) => c.mv ?? -1,
      subs: (c) => c.s || 0,
      active: (c) => lastActive(c) || 0,
      games: (c) => c.g.length,
      new: (c) => c.first || 0,
    }[st.f.sort] || overall;
    rows = rows.map((c) => [key(c), c]).sort((a, b) => b[0] - a[0]).map(([, c]) => c);
    const top = gameId ? Math.max(...rows.map((c) => scored.get(c.id).score), 0.0001) : 1;
    const shown = rows.slice(0, st.shown);
    // "Ready to send" counts only the addresses that can be trusted to be the creator's own
    // (creators-trust.js). A scraped address that is really a merch platform's desk or an error
    // tracker's key is worse than none: it bounces, which the sending domain pays for, or it
    // reaches a stranger. Those are held back and counted apart, with the reason on each row.
    const trust = new Map(rows.map((c) => [c.id, sureEmail(c, d)]));
    const emails = rows.filter((c) => trust.get(c.id) && trust.get(c.id).level !== "doubtful");
    const head = h("div.cr-listhead",
      // How ready this exact list is to send, and what is still in the way: of the ones with no
      // address, the ones behind YouTube's "View email address" button are a captcha away, the rest
      // need another route. The line used to say "178 with an email" and left the obvious next
      // question - how do I reach the other 145? - unanswered.
      // Built the same way as the hunt strip's bar, because it answers the same question one list
      // down: not "how far through all 34k are we" but "how far is THIS campaign from going out".
      // It was a sentence of text, which is the wrong shape for a number you watch move.
      (() => {
        const doubtful = rows.filter((c) => trust.get(c.id)?.level === "doubtful").length;
        const missing = rows.filter((c) => !trust.get(c.id));
        const unlock = missing.filter((c) => c.b === 1 && !c.ra).length;
        // Checked everywhere and nothing found is an answer; "yet" is only for the ones still to look at.
        const checked = missing.filter((c) => deadEnd(c, d) && !(c.b === 1 && !c.ra));
        const form = checked.filter((c) => deadEnd(c, d).url).length;
        const dead = checked.length - form;
        const none = missing.length - unlock - checked.length;
        const n = rows.length || 1;
        const pct = (x) => `width:${x / n * 100}%`;
        const key = (cls, count, label, title) => count
          ? h("span.hn-k", { title }, h("i", { class: cls }), h("b", num(count)), ` ${label}`) : null;
        return h("div.cr-ready",
          // The game's own capsule and short name, so the block says which campaign it is counting
          // without being read: the strip above counts all 34k, this counts the list being built.
          h("div.hn-head.cr-rhead",
            gameId ? capsule(gameId) : null,
            h("span", gameId ? shortName(d.games[gameId]?.n || "the picked game") : "Everyone"),
            h("span.cr-muted", `${C.plural(rows.length, who)}${rows.length !== all.length ? ` of ${num(all.length)}` : ""}`)),
          // Every part in the legend gets a part of the bar, in the same order and the same colour.
          // "Held back" had a dot and no segment, so six of them were invisible here.
          h("div.hn-bar",
            h("div.hn-fill", { style: pct(emails.length) }),
            h("div.hn-fill.is-warn", { style: pct(doubtful) }),
            h("div.hn-fill.is-maybe", { style: pct(unlock) })),
          h("div.hn-key",
            key("is-have", emails.length, "ready to send", "An address we can trust to be theirs"),
            key("is-warn", doubtful, "held back", "The address may not be theirs - open a row for the reason. Campaigns leave these out."),
            key("is-maybe", unlock, "to unlock", "Behind YouTube's View email address button: a captcha each, about five a day"),
            key("is-none", none, "no way in yet", "No address and no hidden email so far; not everything has been checked"),
            key("is-dead", form, "by form or message", "No address, but they have a contact form or say where to message them: the Email column links to it"),
            key("is-dead", dead, "no way in", "Everything was checked and there is no address, or they asked not to be emailed. Looked at again after half a year.")));
      })(),
      // Sort orders the list; it never filters it, so it sits with the list and not in the filter box.
      h("label.cr-sort", h("span", "Sort"),
        h("select.cr-pick", { onchange: (e) => { st.f.sort = e.currentTarget.value; st.shown = PAGE; drawList(); } },
          ...[...(gameId ? [["fit", "Best fit for the game"]] : []), ["best", "Best overall"],
            ["views", tw ? "Most viewers" : "Most views per video"], ["subs", tw ? "Most followers" : "Most subscribers"],
            ["active", "Newest upload"], ["games", "Most games"], ["new", "Newest found"]]
            .map(([v, text]) => h("option", { value: v, selected: v === st.f.sort }, text)))),
      h("button.btn", { type: "button", disabled: !emails.length, title: "One email per creator, the surest of theirs; bounced ones and addresses that may not be theirs left out, one per line", onclick: (e) => C.copy(emails.map((c) => trust.get(c.id).addr).join("\n"), e.currentTarget) }, `Copy ${C.plural(emails.length, "email")}`));
    const table = h("table.cr-table",
      h("thead", h("tr", ...(gameId ? [h("th.cr-num", "Fit")] : []), h("th", "Channel"), h("th.cr-num", tw ? "Followers" : "Subs"), h("th.cr-num", { title: tw ? "Typical viewers: the median viewer count seen while they were live in a searched game, or, if never seen live, their past broadcasts' views (marked vod)" : "Typical views per video: the median of their game videos of 3+ minutes, a week old or more" }, tw ? "Viewers" : "Views"), h("th.cr-c-lang", "Lang"), h("th.cr-c-last", tw ? "Last stream" : "Last upload"),
        h("th.cr-c-games", "Games"), h("th.cr-c-type", "Type"), h("th.cr-genres", "Genres"), h("th", "Email"))),
      h("tbody", ...shown.flatMap((c) => row(c, gameId ? scored.get(c.id) : null, top, today))));
    const more = rows.length > st.shown ? h("button.btn.cr-more", { type: "button", onclick: () => { st.shown += PAGE; drawList(); } }, `Show ${Math.min(PAGE, rows.length - st.shown)} more`) : null;
    // The email itself, filled in with the creator at the top of this list and the picked game, so
    // you can read what goes out without making a draft first. Shut by default; it is a reference,
    // not something to look at every time.
    // A text that names a game of theirs ({their_game}) leaves out anyone with no game of theirs we
    // know (outreach.py create_campaign), so the sample is someone it would really go to, and the
    // summary says how many on this list it would leave out.
    const template = TEMPLATES[tw ? "streamers" : "creators"];
    const namesTheirs = usesTheirGame(template);
    const theirGameOf = (c) => {
      const closest = gameId && c.g.length
        ? [...c.g].sort((x, y) => gameMatch(d.games[y[0]], weights) - gameMatch(d.games[x[0]], weights))[0] : c.g[0];
      return closest && d.games[closest[0]]?.n;
    };
    const sure = (c) => trust.get(c.id) && trust.get(c.id).level !== "doubtful";
    const sample = rows.find((c) => sure(c) && (!namesTheirs || theirGameOf(c))) || rows.find(sure) || rows[0];
    const noGame = namesTheirs ? rows.filter((c) => !theirGameOf(c)).length : 0;
    const mail = sample ? (() => {
      const { subject, body, skip } = previewEmail(template, {
        name: sample.t, game: gameId ? shortName(d.games[gameId]?.n || "") : "", theirGame: theirGameOf(sample),
        // disclosure is left out: it is not in the default body, so there is nothing to fill. Put
        // {disclosure} in a campaign's body and outreach.py fills it per recipient from their note.
        pitch: gameId ? d.games[gameId]?.d : null });
      return h("details.cr-mailprev",
        h("summary", "What the email looks like", h("span.cr-muted", " · filled in for the first creator on this list"),
          noGame ? h("span.cr-muted", ` · ${noGame} of ${rows.length} have no game of theirs to name and would be left out`) : null,
          (() => {
            const n = rows.filter((c) => pitchNote(c, d)).length;
            return n ? h("span.cr-muted", ` · ${n} of ${rows.length} say something about how to pitch them`) : null;
          })()),
        h("div.cr-preview",
          h("div.cr-muted", `To ${greetingName(sample.t)} <${trust.get(sample.id)?.addr || "their address"}> · from ${SENDER.name} <${SENDER.email}>`),
          // What this one asked for, under the address it changes. The preview is the last thing
          // read before a campaign is made, so a condition shown anywhere else is shown too late.
          (() => {
            const note = pitchNote(sample, d);
            return note ? h("div.cr-notebox",
              h("b", "What they ask for: "), note,
              noteFlags(note).map((fl) => h("span.cr-flag", { title: fl.help }, fl.label))) : null;
          })(),
          skip ? h("p.cr-note", `No email for ${greetingName(sample.t)}: there is no game of theirs to name, so a campaign with this text leaves them out.`) : null,
          skip ? null : h("div", h("b", subject)),
          skip ? null : h("pre.cr-body", body),
          h("p.cr-muted", "{key} becomes a real Steam key when it is sent, and {pitch} is the game's own Steam description. Each person gets their own copy, in their language where we have the translation. The way to say no is the List-Unsubscribe header every message carries, which is what Gmail and Outlook read - so the body says nothing about it and reads like one person writing to one person.")));
    })() : null;
    list.replaceChildren(...[head, mail, rows.length ? h("div.cr-scroll", table) : h("p.empty", `No ${who}s match these filters.`), more].filter(Boolean));
  }

  // Ruling a creator out for this game, and putting them back. Per game: wrong for a 2.5D
  // side-scrolling incremental is not wrong for a 3D vehicle game later.
  function skipRow(c) {
    const out = skipped(c, d, gameId);
    const name = d.games[gameId]?.n || "this game";
    return h("div",
      h("p.cr-muted", out
        ? `Ruled out for ${name}${d.skips[gameId][c.id].note ? `: ${d.skips[gameId][c.id].note}` : ""}. Left out of the list and of outreach.`
        : "If they'd never cover it, rule them out: the tags can't always tell."),
      h("button.btn", {
        type: "button", disabled: st.skipBusy === c.id || undefined,
        onclick: async (e) => {
          e.stopPropagation();
          st.skipBusy = c.id;
          try {
            const note = out ? "" : (prompt(`Why isn't ${c.t} a fit for ${name}? (optional)`) ?? "").slice(0, 300);
            const res = await C.adminSend("creator-skips", "POST",
              { appid: gameId, creator: c.id, skip: !out, note }, 30000);
            d.skips = (await res.json()).skips || {};
          } catch (error) {
            alert(`Couldn't save that: ${error.message || error}`);
          } finally {
            st.skipBusy = null;
            drawList();
          }
        },
      }, out ? "Put back on the list" : "Not a fit — rule out"));
  }

  function row(c, f, top, today) {
    const open = st.open.has(c.id);
    const toggle = () => { open ? st.open.delete(c.id) : st.open.add(c.id); drawList(); };
    const act = activity(c, today);
    // With a game picked, show the creator's closest games to it first. The column and the detail
    // list then show the same evidence the Fit number is built from: two arbitrary games read as
    // "no fit" next to a high Fit, or as "good fit" next to a low one, and both readings are wrong.
    const gmatch = (g) => gameMatch(d.games[g[0]], weights);
    const glist = gameId ? [...c.g].sort((x, y) => gmatch(y) - gmatch(x)) : c.g;
    const games = glist.map((g) => d.games[g[0]]?.n || `App ${g[0]}`);
    const url = c.pl === "tw" ? `https://www.twitch.tv/${c.h}` : c.h ? `https://www.youtube.com/${c.h}` : `https://www.youtube.com/channel/${c.id}`;
    // The address and how far it can be trusted: a doubtful one is shown struck through with the
    // reason, because it is left out of campaigns and the row has to say why.
    const tr = sureEmail(c, d);
    const best = (tr && [tr.addr, tr.source, tr.grade]) || bestEmail(c) || c.e[0];
    const email = c.e.length
      ? h("span.cr-email", { class: tr?.level === "doubtful" ? "is-doubt" : null },
          h("a", { href: `mailto:${best[0]}`, title: `Found ${SOURCES[best[1]] || best[1]}` }, best[0]), egradeBadge(best[2]),
          tr && tr.level !== "sure" ? h("span.cr-badge", { class: tr.level === "doubtful" ? "is-warn" : null, title: tr.why },
            tr.level === "doubtful" ? "may not be theirs" : "unconfirmed") : null,
          c.e.length > 1 ? h("span.cr-muted", ` +${c.e.length - 1}`) : null,
          h("button.cr-copy", { type: "button", title: "Copy", onclick: (e) => { e.stopPropagation(); C.copy(best[0], e.currentTarget); } }, "Copy"),
          (() => {  // whose address it is, under the address itself
            const desk = companyDesk(c, d);
            return desk ? h("div", h("span.cr-flag", { title: `${desk.mailbox}@ is a general desk at ${desk.domain}, which answers for ${desk.channels} channels - a free key lands there beside invoices and sponsorship mail. A mailbox named after the creator at the same company is a different matter and is not flagged. If their channel has an unspent "View email address" button, unlocking it is how the named mailbox is usually found: that is how HandOfUncut went from info@ to a named one.` }, "company desk")) : null;
          })())
      : c.b === 1 ? h("span.cr-muted", { title: "Has a business email behind YouTube's View email address button (needs a captcha)" }, "hidden")
      : deadEnd(c, d)?.url ? h("a.cr-muted", { href: deadEnd(c, d).url, target: "_blank", rel: "noopener", title: deadEnd(c, d).why, onclick: (e) => e.stopPropagation() }, "write here ↗")
      : deadEnd(c, d) ? h("span.cr-muted", { title: deadEnd(c, d).why }, deadEnd(c, d).asked ? "asks for no email" : "no way in")
      : h("span.cr-muted", "–");
    const main = h("tr.cr-main", { class: open ? "is-open" : null, onclick: toggle },
      ...(f ? [h("td.cr-num", h("span.cr-fit", { title: `Closest game they covered ${Math.round(f.match * 100)}%, ${C.plural(f.small, "small game")} covered, ${Math.round(f.look * 100)}% for how often they pick up games that look like ours — ${Math.round(f.genre * 100)}% together, ${Math.round(f.gshare ?? 0)}% of the best fit here, what the Genre fit filter goes by${f.played ? `. Already ${tw ? "streamed" : "made a video of"} this game: +${Math.round(f.bonus / top * 100)} for how that did` : ""}` }, Math.round(f.score / top * 100)),
        f.played ? h("div.cr-muted", tw ? "streamed" : "played") : null)] : []),
      h("td.cr-chan", h("a", { href: url, target: "_blank", rel: "noopener", onclick: (e) => e.stopPropagation() }, c.t || c.id),
        tierBadge(c),
        c.own ? h("span.cr-badge", { title: tw ? "Streamed one of our games" : "Made a video of one of our games" }, "ours") : null,
        c.pk ? h("span.cr-badge", { title: "Twitch partner or affiliate" }, c.pk) : null,
        c.h ? h("div.cr-muted", c.h) : null,
        // The note's flags live here, not in the Genres cell they started in: that column is the
        // first to scroll off a narrow window, and a warning you have to scroll sideways to find is
        // a warning you do not see. Checked on a 1024-wide window, where every flag was off-screen.
        (() => {
          const note = pitchNote(c, d), flags = noteFlags(note);
          if (!note) return null;
          return h("div.cr-pitchnote", { title: note },
            flags.length ? flags.map((fl) => h("span.cr-flag", { title: fl.help }, fl.label))
                         : h("span.cr-muted", "note"));
        })()),
      h("td.cr-num", subs(c.s)),
      tw ? h("td.cr-num", c.mv != null ? { title: c.mvk === "live" ? `Median viewers in ${C.plural(c.mvn, "live stream")} we saw` : `Never seen live: median views of ${C.plural(c.mvn, "past broadcast")}`, class: c.mv < 20 ? "cr-low" : null } : { title: "Not known yet: never seen live, no past broadcast a week old" },
          c.mv != null ? subs(c.mv) : h("span.cr-muted", "–"), c.mv != null && c.mvk !== "live" ? h("span.cr-muted", " vod") : null)
        : h("td.cr-num", c.mv != null ? { title: `Median of ${C.plural(c.mvn, "long video")}${c.s ? `, ${Math.round(c.mv / c.s * 100)}% of subscribers` : ""}`, class: c.mv < 1000 ? "cr-low" : null } : { title: "Not known yet: no game video of 3+ minutes a week old" }, c.mv != null ? subs(c.mv) : h("span.cr-muted", "–"),
          c.fa != null ? h("span.cr-flag", { title: `Few likes and comments for the views: ${(c.fa * 1000).toFixed(1)} per 1,000 views (most channels get 20+). The audience may be bought or auto-played. Only a flag: it isn't in any score.` }, " ⚠") : null),

      h("td.cr-c-lang", { title: LANGS[c.l] || "" }, (c.l || "–").toUpperCase(), c.c ? h("span.cr-muted", ` ${c.c}`) : null),
      h("td.cr-c-last", h("span.cr-act", { class: `is-${act}`, title: tw ? "Newest broadcast of a game we searched. We only see those, so after 30 days it says not known, not inactive: they may stream other games." : c.lu ? `Newest upload of any kind${c.u90 != null ? ` · ${c.u90 >= 50 ? "50+" : c.u90} uploads in 90 days` : ""}` : c.lv ? "Newest video of a game we searched (the newest upload isn't read yet)" : "" }, ago(lastActive(c)))),
      h("td.cr-gamescol.cr-c-games", { title: games.join(", ") }, h("b", c.g.length), " ", h("span.cr-muted", games.slice(0, 2).join(", "))),
      h("td.cr-c-type", (() => {
        const kind = outlet(c, d);
        return kind
          ? h("span.cr-type", { title: TYPE_HELP[kind] }, kind === "press" ? "Press outlet" : "Trailer feed")
          : h("span.cr-type", { title: TYPE_HELP[c.cat] }, TYPES[c.cat] || c.cat);
      })()),
      h("td.cr-genres", c.p.slice(0, 3).map(([t]) => d.tags[t]).filter(Boolean).join(", ")),
      h("td", email));
    if (!open) return [main];
    const cols = (f ? 1 : 0) + 9;
    const links = Object.entries(c.k).map(([k, v]) => {
      const href = { youtube: `https://www.youtube.com/${v}`, twitch: `https://twitch.tv/${v}`, x: `https://x.com/${v}`, instagram: `https://instagram.com/${v}`, tiktok: `https://tiktok.com/@${v}`, discord: `https://discord.gg/${v}` }[k];
      return href ? h("a", { href, target: "_blank", rel: "noopener" }, k === "x" ? "X" : k[0].toUpperCase() + k.slice(1)) : null;
    }).filter(Boolean);
    const detail = h("tr.cr-detail", h("td", { colspan: cols },
      h("div.cr-detailgrid",
        h("div", h("div.cr-dh", "Emails"), c.e.length ? h("ul", ...c.e.map(([e, s, g]) => h("li", h("a", { href: `mailto:${e}` }, e), egradeBadge(g), h("span.cr-muted", ` ${SOURCES[s] || s}`)))) : h("p.cr-muted", deadEnd(c, d) && !(c.b === 1 && !c.ra) ? `${deadEnd(c, d).url ? "By form or message" : "No way in"}: ${deadEnd(c, d).why}` : c.b === 1 ? "None public. There's one behind YouTube's View email address button (the creator-emails skill, with a captcha)." : c.b === 0 ? "None found, and no hidden one on YouTube." : "None found yet.")),
        h("div", h("div.cr-dh", "Channel"), tw
          ? h("p", `${subs(c.s)} followers · ${C.plural(c.n || 0, "broadcast")} of searched games`, h("br"),
            c.mv == null ? "Typical viewers: not known yet" : c.mvk === "live" ? `Typical viewers: ${num(c.mv)} live (median of ${C.plural(c.mvn, "stream")} we saw)` : `Never seen live; past broadcasts get ${num(c.mv)} views (median of ${c.mvn})`, h("br"),
            `Newest broadcast: ${ago(c.lu)} · ${C.plural(c.v30 || 0, "broadcast")} in 30 days`)
          : h("p", `${subs(c.s)} subscribers · ${num(c.n)} videos`, h("br"),
          c.mv != null ? `Typical views: ${num(c.mv)} per video (median of ${C.plural(c.mvn, "game video")} of 3+ minutes)` : "Typical views: not known yet", h("br"),
          `Newest upload: ${c.lu ? ago(c.lu) : "not read yet"}${c.u90 != null ? ` · ${c.u90 >= 50 ? "50+" : c.u90} uploads in 90 days` : ""} · ${C.plural(c.v30 || 0, "video")} of searched games in 30 days`,
          c.sm != null ? h("br") : null, c.sm != null ? `Small games: ${num(c.sm)} typical views (${C.plural(c.smn, "video")})` : null),
          links.length ? h("p", "Also on ", ...links.flatMap((a, i) => [i ? " · " : null, a])) : null),
        h("div", h("div.cr-dh", gameId ? `Games (${c.g.length}), closest to this one first` : `Games (${c.g.length})`), h("ul.cr-games", ...glist.slice(0, 12).map(([id, n, last, views, typ]) =>
          h("li", h("a", { href: `https://store.steampowered.com/app/${id}/`, target: "_blank", rel: "noopener" }, d.games[id]?.n || `App ${id}`), d.games[id]?.own ? h("span.cr-badge", "ours") : null,
            gameId ? h("span.cr-gm", { title: "How close this game's tags are to the picked game's. The Fit number is built from the best few of these." }, ` ${Math.round(gameMatch(d.games[id], weights) * 100)}%`) : null,
            h("span.cr-muted", ` ${C.plural(n, tw ? "broadcast" : "video")}, ${num(views)} views${typ != null ? ` (typical ${num(typ)})` : ""}, ${ago(last)}`))), c.g.length > 12 ? h("li.cr-muted", `and ${c.g.length - 12} more`) : null)),
        h("div", h("div.cr-dh", `Genres (from ${C.plural(c.pn ?? c.g.length, "game")})`), h("p", c.p.map(([t, w]) => `${d.tags[t] || t} ${Math.round(w * 100)}%`).join(" · ") || "–")),
        gameId ? h("div", h("div.cr-dh", "Fit for this game"), skipRow(c)) : null)));
    return [main, detail];
  }

  // Collecting: YouTube's daily units, so a still number reads as "limit reached", not "broken".
  const q = d.quota;
  const clock = (t) => new Date(t * 1000).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  const resetAt = q ? clock(q.reset) : "";
  const collecting = tw ? h("p.cr-note.cr-quota.is-ok", "Twitch is read every hour: each game's past broadcasts this month and who's live in it now (ours every week, other games every 30 days). Twitch keeps broadcasts for 7 to 60 days, so the list grows with each pass.")
    : q ? h(q.exhausted ? "p.cr-note.cr-quota" : "p.cr-note.cr-quota.is-ok",
    q.exhausted
      ? `Collecting paused: today's YouTube limit is used (${num(q.spent)} of ${num(q.limit)} units). New creators again after ${resetAt}.`
      : `Collecting: ${num(q.spent)} of ${num(q.limit)} YouTube units used today, spread over the day (resets at ${resetAt}).`,
    d.generated ? ` Last run ${clock(d.generated)}.` : "") : null;

  drawList();
  root.replaceChildren(...[switcher, tw ? null : huntStrip(d, C), cards, collecting, gamePick, filters, list,
    h("details.about", h("summary", "How this works"),
      h("p", "The server searches YouTube every hour for videos of Steam games (ours every week, then games with 30 to 50,000 reviews, those like ours first; games like ours also when bigger, up to 1M reviews) and keeps the channels that made them. Emails come from the channel description, from pages they link to (Linktree, their website; the server follows those), or from YouTube's hidden View email button, which needs a captcha (the creator-emails skill)."),
      h("p", "Last upload: the channel's newest upload, read every 14 days with its newest 50. Active means an upload in 30 days and 3+ in 90 days (one lone Short isn't enough). Twitch: we only see streams of games we searched, so after 30 days it says not known, not inactive. Type comes from the games they covered: indie variety plays 4+ different, mostly small games; one game is mostly one title. Genres are the Steam tags of those games; a game whose videos did well for them counts more."),
      h("p", "Views badge: typical views per video. Bronze 1k+, Silver 5k+, Gold 25k+, Diamond 100k+. Twitch: typical live viewers. Bronze 10+, Silver 50+, Gold 200+, Diamond 1,000+. ⚠ next to views: very few likes and comments for the views (maybe a bought audience). Only a flag."),
      h("p", "Best for a game: the closest game they have actually covered (each judged on its own tags, so covering fifty games can't dilute a real match), how many small games they cover, whether they pick up games that look like ours at all (2D and the like against 3D and the like: someone who has never once played a 2D game is a poor bet for a 2D game of ours, whatever the genres say), how active they are, reach (typical views per video: the median of their game videos of 3+ minutes, a week old or more; not subscribers; 5k–300k is the sweet spot), and how their videos of small games do. Someone who already covered the game gets a boost as big as what that video did. Best overall: our games' creators first, then reach, activity and how many games we know them from. Contact status (emailed, replied, made a video) comes with sending: for 60 days after an email, the server looks at the creator's new uploads every 3 days for videos of the game."))].filter(Boolean));
}

// Press, aggregators, trailer channels and event organisers (server/creators/press.py), worldwide.
const KINDS = { press: "Press", aggregator: "Aggregator", "trailer-channel": "Trailer channel", event: "Event organiser" };
// What an outlet or event says about generative AI. A column of its own because for a showcase it
// decides eligibility before anything else about the pitch does, and the rules look alike until read:
// a ban on everything in production is a different question to a ban on what ships.
const AI_RULES = {
  banned: { label: "No AI", cls: "cr-low", title: "All generative AI prohibited, anywhere in production - not only what ships" },
  "player-facing": { label: "No AI in game", title: "Generative AI that ships in the game is prohibited; use in development is not" },
  disclose: { label: "Declare AI", title: "No ban: a disclosure of generative AI use is required, as Steam's store pages also require" },
  none: { label: "No rule", title: "Asked, and they have no rule on generative AI" },
};
const COUNTRY_NAMES = { INT: "International", US: "USA", GB: "UK", CA: "Canada", AU: "Australia", JP: "Japan", KR: "Korea", CN: "China", TW: "Taiwan", HK: "Hong Kong", DE: "Germany", AT: "Austria", CH: "Switzerland", FR: "France", BE: "Belgium", ES: "Spain", IT: "Italy", PL: "Poland", NL: "Netherlands", SE: "Sweden", NO: "Norway", DK: "Denmark", FI: "Finland", CZ: "Czechia", PT: "Portugal", BR: "Brazil", MX: "Mexico", AR: "Argentina", CL: "Chile", CO: "Colombia", RU: "Russia", UA: "Ukraine", TR: "Turkey", SA: "Saudi Arabia", AE: "UAE", EG: "Egypt", TH: "Thailand", VN: "Vietnam", ID: "Indonesia", PH: "Philippines", MY: "Malaysia", SG: "Singapore", IN: "India" };
export function filterPress(list, f) {
  const q = f.q.trim().toLowerCase();
  return list.filter((p) => {
    if (q && !`${p.name} ${p.url} ${p.email || ""} ${p.notes || ""} ${p.focus || ""}`.toLowerCase().includes(q)) return false;
    if (f.kind !== "all" && p.kind !== f.kind) return false;
    if (f.lang !== "all" && (p.language || "?") !== f.lang) return false;
    if (f.country !== "all" && (p.country || "?") !== f.country) return false;
    if (f.reach !== "all" && p.reach !== f.reach) return false;
    if (f.email === "yes" && !p.email) return false;
    if (f.email === "form" && p.email) return false;
    return true;
  });
}

function pressView(d) {
  const { h } = C;
  const all = d.press || [];
  const wrap = h("div");
  if (!all.length) {
    wrap.append(h("p.empty", "No press list yet: it's imported on the server with python -m creators.press import."));
    return wrap;
  }
  const setP = (patch) => { Object.assign(st.pf, patch); st.pshown = PAGE; draw(); };
  const count = (fn) => all.filter(fn).length;
  const card = (label, value, sub, onclick) => h(onclick ? "button.cr-card.is-link" : "div.cr-card", onclick ? { type: "button", onclick } : null,
    h("div.cr-card-v", value), h("div.cr-card-l", label), sub ? h("div.cr-card-s", sub) : null);
  const countries = new Set(all.map((p) => p.country).filter(Boolean));
  const langs = Object.entries(all.reduce((m, p) => { const l = p.language || "?"; m[l] = (m[l] || 0) + 1; return m; }, {})).sort((a, b) => b[1] - a[1]);
  const byCountry = Object.entries(all.reduce((m, p) => { const c = p.country || "?"; m[c] = (m[c] || 0) + 1; return m; }, {})).sort((a, b) => b[1] - a[1]);
  const cards = h("div.cr-cards",
    card("Outlets", num(all.length), `${num(countries.size)} countries, ${num(langs.length)} languages`),
    card("Press", num(count((p) => p.kind === "press")), `${num(count((p) => p.kind === "press" && p.focus === "indie"))} indie-focused`, () => setP({ kind: "press" })),
    card("Trailer channels", num(count((p) => p.kind === "trailer-channel")), "post trailers and showcases", () => setP({ kind: "trailer-channel" })),
    card("With an email", num(count((p) => p.email)), `${num(count((p) => !p.email))} by contact form only`, () => setP({ email: "yes" })));
  const select = (label, value, options, k) => h("label.cr-select", h("span", label),
    h("select", { onchange: (e) => setP({ [k]: e.currentTarget.value }) }, ...options.map(([v, text]) => h("option", { value: v, selected: v === value }, text))));
  const search = h("input.cr-input", { type: "search", placeholder: "Search outlet, email or notes", value: st.pf.q, "aria-label": "Search outlets" });
  search.addEventListener("input", () => { st.pf.q = search.value; st.pshown = PAGE; drawList(); });
  const filters = h("div.cr-filters",
    h("div.cr-row", search,
      select("Country", st.pf.country, [["all", "Any"], ...byCountry.map(([c, n]) => [c, `${COUNTRY_NAMES[c] || c} (${n})`])], "country"),
      select("Language", st.pf.lang, [["all", "Any"], ...langs.map(([l, n]) => [l, `${LANGS[l] || l.toUpperCase()} (${n})`])], "lang"),
      select("Contact", st.pf.email, [["any", "Any"], ["yes", "Has an email"], ["form", "Form only"]], "email")),
    h("div.cr-row", C.chips([["all", "Any kind"], ...Object.entries(KINDS)], st.pf.kind, (v) => setP({ kind: v }), "Kind"),
      C.chips([["all", "Any reach"], ["big", "Big"], ["mid", "Mid"], ["small", "Small"]], st.pf.reach, (v) => setP({ reach: v }), "Reach")));
  const list = h("div.cr-list");
  const REACH_ORDER = { big: 0, mid: 1, small: 2 };
  function drawList() {
    const rows = filterPress(all, st.pf).sort((a, b) => (a.kind === b.kind ? 0 : a.kind === "press" ? -1 : b.kind === "press" ? 1 : a.kind.localeCompare(b.kind))
      || (b.mv ?? -1) - (a.mv ?? -1) || (REACH_ORDER[a.reach] ?? 3) - (REACH_ORDER[b.reach] ?? 3) || a.name.localeCompare(b.name));
    const emails = [...new Set(rows.map((p) => p.email).filter(Boolean))];
    const head = h("div.cr-listhead", h("span", `${C.plural(rows.length, "outlet")}${rows.length !== all.length ? ` of ${num(all.length)}` : ""}, ${num(emails.length)} with an email`),
      h("button.btn", { type: "button", disabled: !emails.length, onclick: (e) => C.copy(emails.join("\n"), e.currentTarget) }, `Copy ${C.plural(emails.length, "email")}`));
    const table = h("table.cr-table", h("thead", h("tr", h("th", "Outlet"), h("th", "Kind"), h("th", "Where"), h("th", "Reach"), h("th.cr-num", { title: "YouTube trailer channels: typical views, the median of their newest videos of 3+ minutes, a week old or more (read every 30 days)" }, "Views"), h("th", "Focus"), h("th", { title: "Their rule on generative AI, where they have published one. Blank means nobody has looked it up." }, "AI"), h("th", "Contact"), h("th", "Notes"))),
      h("tbody", ...rows.slice(0, st.pshown).map((p) => h("tr",
        h("td.cr-chan", h("a", { href: p.url, target: "_blank", rel: "noopener" }, p.name), h("div.cr-muted", p.url.replace(/^https?:\/\/(www\.)?/, "").replace(/\/$/, ""))),
        h("td", h("span.cr-type", KINDS[p.kind] || p.kind)),
        h("td", { title: COUNTRY_NAMES[p.country] || "" }, p.country || "–", h("span.cr-muted", ` ${(p.language || "").toUpperCase()}`)),
        h("td", p.reach || "–"),
        h("td.cr-num", p.mv != null ? { title: `Median of ${C.plural(p.mvn, "video")}${p.s ? ` · ${subs(p.s)} subscribers` : ""}`, class: p.mv < 1000 ? "cr-low" : null } : null, p.mv != null ? subs(p.mv) : h("span.cr-muted", "–")),
        h("td", p.focus || "–"),
        h("td", AI_RULES[p.ai]
          ? h("span.cr-type", { title: AI_RULES[p.ai].title, class: AI_RULES[p.ai].cls || null }, AI_RULES[p.ai].label)
          : h("span.cr-muted", "–")),
        h("td", p.email
          ? h("span.cr-email", h("a", { href: `mailto:${p.email}` }, p.email), h("button.cr-copy", { type: "button", onclick: (e) => C.copy(p.email, e.currentTarget) }, "Copy"),
              p.contact_url ? h("div", h("a.cr-muted", { href: p.contact_url, target: "_blank", rel: "noopener" }, "form ↗")) : null)
          : p.contact_url ? h("a", { href: p.contact_url, target: "_blank", rel: "noopener" }, "Contact form ↗") : "–"),
        h("td.cr-genres", p.notes || "", p.source ? h("div", h("a.cr-muted", { href: p.source, target: "_blank", rel: "noopener", title: "Where the contact was found" }, "source ↗")) : null)))));
    const more = rows.length > st.pshown ? h("button.btn.cr-more", { type: "button", onclick: () => { st.pshown += PAGE; drawList(); } }, `Show ${Math.min(PAGE, rows.length - st.pshown)} more`) : null;
    list.replaceChildren(...[head, rows.length ? h("div.cr-scroll", table) : h("p.empty", "No outlets match these filters."), more].filter(Boolean));
  }
  drawList();
  wrap.append(cards, filters, list, h("details.about", h("summary", "How this works"),
    h("p", "Games press, aggregators (sites and newsletters that repost trailers and press releases) and YouTube trailer channels, worldwide, for launch announcements. Each contact was taken from the outlet's own contact or about page (source); none are guessed. Kept on the server, not in the public repository."),
    h("p", "Send one short, personal email per outlet in its language where you can, with the press release, trailer link and a key or Steam page; no mass mail. Many big sites prefer their tips address; trailer channels usually want an unlisted video link. Steam Curator Connect (in Steamworks) reaches curators separately."),
    h("p", "Trailer channels are listed by typical views (the median of their newest videos of 3+ minutes), which the server reads every 30 days; subscribers often say little about who still watches.")));
  return wrap;
}

// Outreach: drafts, approvals and status of the emails (server/creators/outreach.py and send.py,
// through the game-data server's /admin/outreach routes). Nothing is sent before a batch is approved.
const TEMPLATES = {
  // Short, one thing to do (play it: the key is right there), plain text by default. {key} is a Steam
  // key from the key bot's pool, put in when the email is sent.
  //
  // Three things the first draft got wrong. "with no marketing budget" was asking for sympathy, and a
  // 23-year-old solo developer has already said it. "You played {their_game}" named whatever game of
  // theirs matched ours best, which for a variety channel is one video from months ago they may barely
  // remember - it read as a stranger reciting your history rather than as a reason (the field is still
  // there to type in where it is genuinely true; it is not in the default). And "[what you do in it,
  // in one simple sentence]" was a bracket waiting to be shipped as a bracket: {pitch} is the game's
  // own Steam short description, already written for someone deciding in five seconds.
  //
  // It is short on purpose. SplatterCat, asked how to pitch him, said to "keep the emails brief" and
  // that with a long one he finds himself "just scanning for the requisite links/materials" - the
  // trailer and the key art do the selling, so the email's job is to get out of their way.
  //
  // {disclosure} exists but is not in the default, the same way {their_game} is not: a field to type
  // in where it is genuinely wanted. It carries one sentence about generative AI, filled only for the
  // channels whose own note asks about it. It is out of the default because the store page already
  // declares the game's AI use, and a declared store page is what satisfies a "proper disclosure"
  // rule by itself - so the line changed nothing for the one channel whose rule turns on disclosure,
  // and the two who said not to contact them at all are better not contacted than written to with a
  // paragraph they did not ask to read. Left in the default it would also force every translation to
  // carry a placeholder that renders to nothing for all but a handful of recipients.
  //
  // The sign-off is one name. "Four Games" under it turned a short note into a signature block, and
  // the studio is already in the From line, the address and every link. The key line lost "Free" for
  // the same reason rather than any spam-filter one: a key is free by definition to a creator, so the
  // word carried nothing, while "Steam" at least says which store it opens.
  creators: {
    subject: "Steam key for {game}",
    body: "Hi {name},\n\nI'm Danny, a 23-year-old solo developer from Sweden. I made {game}: {pitch}\n\nSteam: {steam}\nPress kit: {press}\n\nSteam key: {key}\n\nThanks,\nDanny",
  },
  streamers: {
    subject: "Steam key for {game}",
    body: "Hi {name},\n\nI'm Danny, a 23-year-old solo developer from Sweden. I made {game}: {pitch} It could be fun on stream.\n\nSteam: {steam}\nPress kit: {press}\n\nSteam key: {key}\n\nThanks,\nDanny",
  },
  press: {
    subject: "{game}: [the news, in a few words]",
    body: "Hi {name} team,\n\n[The news in one simple sentence, with the date.]\n\nI'm Danny, a 23-year-old solo developer from Sweden. I made {game}: {pitch}\n\nSteam: {steam}\nPress kit (screenshots, trailer, logo): {press}\n\nFor a key, join https://discord.fourgames.se and type /request type:press.\n\nThanks,\nDanny",
  },
};
// What one of these emails actually looks like, built the same way the server builds it
// (outreach.py: greeting_name, render, with_opt_out), so the page can show it without a draft
// existing. Kept beside TEMPLATES so the two are changed together.
// No opt-out sentence in the body. What mailbox providers read is the List-Unsubscribe header, which
// send.py puts on every message; a sentence does nothing for them and makes an email written to one
// person read like a mailing list. A campaign can still ask for one (outreach.py: "opt_out").
const OPT_OUT_LINE = "";
export const SUGGESTED_OPT_OUT = "Not for you? Say so and I won't write again.";
const NAME_SPLIT = /\s[|\u2013\u2014-]\s/;
const NAME_TAIL = /\s*(official|tv|yt|channel|gaming)$/i;
// The channel name as it reads after "Hi": without a tagline after " | " or " - ", and without a
// trailing "Official", "TV" or "Channel". The whole name when that would leave nothing.
export function greetingName(name) {
  const whole = (name || "").trim();
  const head = whole.split(NAME_SPLIT)[0].trim();
  const short = head.replace(NAME_TAIL, "").replace(/^[\s\u2013\u2014|,.-]+|[\s\u2013\u2014|,.-]+$/g, "").trim();
  return short || head || whole;
}
// An opt-out line, when a campaign asks for one, goes above the sign-off rather than under it, so it
// does not read like a mass mailing. No line (the default) leaves the body as it was written.
export function withOptOut(body, line = OPT_OUT_LINE) {
  const text = body.replace(/\s+$/, ""), low = text.toLowerCase();
  if (!line) return text;
  if (low.includes(line.toLowerCase()) || low.includes("email again") || low.includes("unsubscribe")) return text;
  const paras = text.split("\n\n"), last = paras[paras.length - 1];
  if (paras.length > 1 && last.includes("\n") && last.length < 80) {
    return [...paras.slice(0, -1), line, last].join("\n\n");
  }
  return `${text}\n\n${line}`;
}
// {their_game} in the subject or body: the server leaves out anyone with no game of theirs to name.
export function usesTheirGame(template) {
  return /\{their_game\}/.test(`${template.subject || ""}\n${template.body || ""}`);
}
// skip: why the server would leave this person out of a campaign (outreach.py create_campaign), or
// null. A text that names a game of theirs is never sent with a stand-in for it, so neither is the preview.
export function previewEmail(template, { name, game, theirGame, pitch, disclosure }) {
  const skip = usesTheirGame(template) && !theirGame ? "no game of theirs to name" : null;
  const fields = {
    name: greetingName(name) || "there",
    game: game || "the game",
    their_game: theirGame || "",
    pitch: pitch || "[what you do in it, in one simple sentence]",
    key: "{key}",
    steam: "https://store.steampowered.com/app/...",
    press: `https://press.fourgames.se/${(game || "game").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "")}`,
    disclosure: disclosure || "",
  };
  // An empty field must not leave the blank line it sat on, or every mail that needs no disclosure
  // gets a gap in the middle of it. The server's render() collapses the same way.
  const fill = (t) => t.replace(/\{(\w+)\}/g, (m, k) => (k in fields ? fields[k] : m)).replace(/\n{3,}/g, "\n\n");
  return { subject: fill(template.subject), body: withOptOut(fill(template.body)), skip };
}

// Outreach comes from a person, not a game: one address creators get to know across all our games
// (the game is in the subject). Any alias of the mailbox can still be typed in the form.
// Just the first name. "Danny from Four Games" said the studio twice - the address is already
// @fourgames.se - and a From line that introduces itself reads like a company writing, which is the
// opposite of what this mail is doing. The name can still be typed over in the form.
const SENDER = { name: "Danny", email: "danny@fourgames.se" };
const MSG_STATUS = { queued: "Waiting", sent: "Sent", replied: "Replied", opted_out: "Said no", bounced: "Bounced", failed: "Failed", skipped: "Skipped" };
const CAMPAIGN_STATUS = { draft: "Draft: not approved", approved: "Sending", paused: "Paused", done: "Done" };
const ot = { data: null, error: null, loading: false, open: null, openData: null, form: null, busy: false, msg: null, shownMsg: null };

async function loadOutreach() {
  if (ot.loading) return;
  ot.loading = true;
  try {
    ot.data = await (await C.adminGet("outreach")).json();
    ot.error = null;
    if (ot.open) ot.openData = await (await C.adminGet(`outreach/${ot.open}`)).json();
  } catch (e) {
    if (!e.signedOut) ot.error = `Couldn't load outreach: ${e.message}`;
  } finally {
    ot.loading = false;
  }
  draw();
}
async function outreachSend(path, body, ok) {
  ot.busy = true; ot.msg = null; draw();
  try {
    const res = await C.adminSend(path, "POST", body, 60000);
    const out = await res.json();
    ok?.(out);
  } catch (e) {
    if (!e.signedOut) ot.msg = e.message;
  } finally {
    ot.busy = false;
    await loadOutreach();
  }
}

function outreachView(d) {
  const { h } = C;
  const wrap = h("div");
  if (C.dataOverride) { wrap.append(h("p.empty", "Outreach needs the server (not available with ?data=).")); return wrap; }
  if (!ot.data && !ot.loading && !ot.error) loadOutreach();
  if (!ot.data) { wrap.append(h("p.empty", ot.error || "Loading outreach…")); return wrap; }
  const o = ot.data;
  const contacted = new Set(o.contacted || []);
  const err = o.state?.last_error;
  const lastRun = o.state?.last_run ? Number(o.state.last_run) : null;
  const card = (label, value, sub) => h("div.cr-card", h("div.cr-card-v", value), h("div.cr-card-l", label), sub ? h("div.cr-card-s", sub) : null);
  const sum = (k) => o.campaigns.reduce((a, c) => a + (c.counts[k] || 0), 0);
  const add = (...els) => wrap.append(...els.filter(Boolean));
  add(
    err ? h("p.cr-alert", err) : null,
    !lastRun ? h("p.cr-note", "The sender hasn't run yet: it needs the mailbox login in /etc/fourgames/outreach.env and creators-send.timer on the server (server/creators/README.md, Outreach). Drafts can be made already.") : null,
    h("div.cr-cards",
      card("Sent", num(sum("sent") + sum("replied") + sum("opted_out") + sum("bounced")), `${num(o.sent_24h)} in the last 24 hours`),
      card("Waiting", num(sum("queued")), "approved or draft, not sent yet"),
      card("Replied", num(sum("replied")), `${num(sum("opted_out"))} said no`),
      card("Made a video", num(o.campaigns.reduce((a, c) => a + (c.videos?.new || 0), 0)),
        `new coverage · ${num(o.campaigns.reduce((a, c) => a + (c.videos?.repeat || 0), 0))} more had covered it before · ${num(o.campaigns.reduce((a, c) => a + (c.videos?.views || 0), 0))} views`),
      card("Never email again", num(o.suppressed), "opted out or bounced")),
    ot.msg ? h("p.cr-alert", ot.msg) : null);
  add(healthBox(o));
  if (ot.open && ot.openData) { add(campaignView(d)); return wrap; }
  add(h("div.cr-listhead", h("b", "Campaigns"), h("button.btn.primary", { type: "button", onclick: () => { ot.form = ot.form ? null : newForm(d); draw(); } }, ot.form ? "Close" : "New campaign")));
  if (ot.form) wrap.append(formView(d, contacted));
  wrap.append(o.campaigns.length ? h("div.cr-scroll", h("table.cr-table", h("thead", h("tr", h("th", "Campaign"), h("th", "Status"), h("th.cr-num", "Waiting"), h("th.cr-num", "Sent"), h("th.cr-num", "Replied"), h("th.cr-num", "Made a video"), h("th.cr-num", "No / bounced"), h("th", ""))),
    h("tbody", ...o.campaigns.map(({ campaign: c, counts: n, videos: v }) => h("tr.cr-main", { onclick: () => { ot.open = c.id; ot.openData = null; loadOutreach(); } },
      h("td.cr-chan", h("b", c.label || c.game), h("div.cr-muted", `${c.label ? `${c.game} · ` : ""}${c.audience === "press" ? "Press" : c.audience === "streamers" ? "Streamers" : "YouTubers"} · from ${c.from_name} · ${C.fmtDate(c.created_at)}`)),
      h("td", h("span.cr-type", { title: c.paused_reason || "" }, c.paused_reason ? "Paused by the safety brake" : CAMPAIGN_STATUS[c.status] || c.status)),
      h("td.cr-num", num(n.queued || 0)), h("td.cr-num", num((n.sent || 0) + (n.replied || 0) + (n.opted_out || 0) + (n.bounced || 0))),
      h("td.cr-num", num(n.replied || 0)), h("td.cr-num", { title: `${num(v?.new || 0)} new (no video of the game before the email), ${num(v?.repeat || 0)} repeat${v?.views ? ` · ${num(v.views)} views` : ""}` }, num(v?.new || 0), v?.repeat ? h("span.cr-muted", ` +${v.repeat}`) : null),
      h("td.cr-num", `${num(n.opted_out || 0)} / ${num(n.bounced || 0)}`),
      h("td", h("span.cr-muted", "Open ›")))))))
    : h("p.empty", "No campaigns yet."));
  wrap.append(h("details.about", h("summary", "How this works"),
    h("p", "Make a draft: a game, who to email (the best creators for it, or the press list with the Press tab's filters), and a short message. Each person gets their own copy with their name filled in. People who said no, bounced or were emailed in the last 90 days are left out, and every email carries a List-Unsubscribe header, so there is always a way to say no."),
    h("p", "Read the previews, then Approve. The server sends slowly on weekdays during the day, at most DAILY_MAX a day in all, through your Strato mailbox, and reads the inbox: replies show here, and anyone who answers \"no\" is never emailed again."),
    h("p", "Made a video: new = they had no video (or stream) of the game before the email, the email's real result. +N = repeat creators, who had covered it before. Twitch streamers count when we see them stream the game."),
    h("p", "Each email goes out in the person's own working hours (their channel's or outlet's country, else their language; Stockholm when neither says)."),
    h("p", "The {steam} link has UTM tags (utm_source = creators, streamers or press; utm_campaign = outreach-<number>). Steamworks' UTM report (Marketing & Visibility → UTM Analytics) shows the visits and wishlists from each campaign. UTM doesn't change the store's language."),
    h("p", `Everything goes out from one address, ${SENDER.email}, across every game and every campaign - not a per-game address. A creator who got a key last year should recognise the sender this year, and a person's address reads as a person writing; a game's address reads as a mailing list. Strato aliases still work if one is ever typed into the form.`)));
  return wrap;
}

// Mail health: what Gmail, Outlook, Yahoo... reported about mail from fourgames.se (DMARC aggregate
// reports, read by the server), and the safety brake's limits.
function healthBox(o) {
  const { h } = C;
  const dm = o.dmarc || { by: [], ever: 0, failed_from: {} };
  const b = o.brake || {};
  const pct = (x) => `${Math.round(x * 100)}%`;
  const fails = Object.entries(dm.failed_from || {});
  const bad = dm.by.some((r) => r.passed < r.messages);
  return h("details.cr-filters.cr-health", { open: bad || undefined },
    h("summary", h("b", "Mail health "), h("span.cr-muted", !dm.ever ? "· waiting for the first DMARC reports"
      : bad ? "· some mail failed checks: look inside" : `· all mail passed in the last ${dm.days} days`)),
    !dm.ever
      ? h("p.cr-muted", "Once the DMARC record at Strato points to dmarc@fourgames.se, Gmail, Outlook, Yahoo and others report every day how many emails from fourgames.se they got and whether they passed. The server reads those reports and files them into a DMARC folder, so they never fill your inbox.")
      : h("table.cr-table", h("thead", h("tr", h("th", "Reported by"), h("th.cr-num", "Emails"), h("th.cr-num", "Passed"), h("th", "Latest"))),
          h("tbody", ...dm.by.map((r) => h("tr", h("td", r.org), h("td.cr-num", num(r.messages)),
            h("td.cr-num", h("span", { class: r.passed < r.messages ? "cr-bad" : "cr-good" }, r.messages ? pct(r.passed / r.messages) : "–")),
            h("td.cr-muted", r.last ? C.fmtDate(r.last) : "–"))))),
    fails.length ? h("p.cr-alert", `Mail that failed came from: ${fails.map(([ip, n]) => `${ip} (${n})`).join(", ")}. If that isn't Strato, someone may be sending as fourgames.se (p=reject blocks it); if it is, the signing broke.`) : null,
    h("p.cr-muted", `Safety brake: a campaign pauses itself once ${b.min_sent || 10}+ emails are sent and more than ${pct(b.bounces || 0.05)} bounce or more than ${pct(b.nos || 0.08)} say no. Gmail's own view: postmaster.google.com.`));
}

function newForm(d) {
  const own = Object.entries(d.games).filter(([, g]) => g.own).map(([id, g]) => [Number(id), g.n]);
  const [appid, game] = own[0] || [null, ""];
  return { appid, game, label: game ? `${game} - YouTubers` : "", audience: "creators", n: 30, activeOnly: true, gif: false, unsub: true, from_name: SENDER.name, from_email: SENDER.email, daily_limit: 20, ...TEMPLATES.creators };
}

// The name a campaign gets unless you type your own: the game and who it goes to.
const AUDIENCE_NAME = { creators: "YouTubers", streamers: "Streamers", press: "press" };
function suggestLabel(f) {
  return f.game ? `${f.game} - ${AUDIENCE_NAME[f.audience] || "YouTubers"}` : "";
}

// How many channels carry each address; one pass over the list, kept until the data changes.
let addrSeen = null, addrFor = null;
function addrCount(d) {
  if (addrFor !== d) { addrFor = d; addrSeen = addressCounts(d.creators); }
  return addrSeen;
}

// The address to use for this creator and how far it can be trusted (creators-trust.js). bestEmail
// picks by grade and bounces; this prefers a surer address when the best-graded one is doubtful, so
// a campaign uses the channel's own address where there is one at all.
// Kept per creator on the data (the same for every redraw): checking every address on each click
// was the second biggest part of a redraw.
export function sureEmail(c, d) {
  d._sure ??= new Map();
  if (d._sure.has(c.id)) return d._sure.get(c.id);
  const r = sureEmailOf(c, d);
  d._sure.set(c.id, r);
  return r;
}
function sureEmailOf(c, d) {
  const best = bestEmail(c);
  if (!best) return null;
  const n = addrCount(d);
  const t = emailTrust(c, best[0], best[1], n);
  if (t.level !== "doubtful") return { addr: best[0], source: best[1], grade: best[2], ...t };
  const surer = trustedEmail(c, n);
  return surer && surer.level !== "doubtful" ? surer : { addr: best[0], source: best[1], grade: best[2], ...t };
}

function recipientsFor(d, f, contacted) {
  if (f.audience === "press") {
    return filterPress(d.press || [], st.pf).filter((p) => p.email && !contacted.has(p.email.toLowerCase()))
      .map((p) => ({ id: pressKey(p.url), label: p.name, email: p.email, lang: (p.language || "en").slice(0, 2) }));
  }
  const weights = gameWeights(d.games[f.appid], d.metaSet);
  const today = now();
  // Streamers: Twitch streamers, and YouTube creators with a Twitch channel; one email each.
  const pool = f.audience === "streamers" ? [...d.streamers, ...d.creators.filter((c) => c.k.twitch)] : d.creators;
  const seen = new Set();
  // Outlets and trailer feeds are not creators to pitch: the press audience already covers the ones
  // with a newsroom address, and a creator pitch to them is the wrong letter twice over.
  return pool.filter((c) => !outlet(c, d) && !skipped(c, d, f.appid))
    // Only addresses that can be trusted to be the creator's own (creators-trust.js): an address
    // that is really a platform's support desk or an error tracker's key would bounce or reach a
    // stranger, and the sending domain pays for both.
    .map((c) => [c, sureEmail(c, d)]).filter(([, t]) => t && t.level !== "doubtful")
    .filter(([c, t]) => !contacted.has(t.addr) && (!f.activeOnly || activity(c, today) !== "inactive"))
    .map(([c, t]) => [fit(c, f.appid, weights, d.games, today, lookSets(d)).score, c, t]).sort((a, b) => b[0] - a[0])
    .filter(([, , t]) => !seen.has(t.addr) && seen.add(t.addr)).slice(0, f.n)
    .map(([, c, t]) => ({ id: c.id, label: c.t, email: t.addr, lang: (c.l || "en").slice(0, 2) }));
}
export function pressKey(url) {
  const u = new URL(url);
  return u.host.toLowerCase().replace(/^www\./, "") + u.pathname.replace(/\/+$/, "").toLowerCase();
}

function formView(d, contacted) {
  const { h } = C;
  const f = ot.form;
  const own = Object.entries(d.games).filter(([, g]) => g.own).map(([id, g]) => [String(id), g.n]);
  const set = (patch, redraw = true) => { Object.assign(f, patch); if (redraw) draw(); };
  const input = (label, key, attrs = {}) => { const el = h("input.cr-input", { value: f[key], ...attrs }); el.addEventListener("input", () => set({ [key]: attrs.type === "number" ? Number(el.value) : el.value }, false)); if (key === "n") el.addEventListener("change", () => draw()); return h("label.cr-field", h("span", label), el); };
  const area = (label, key, rows) => { const el = h("textarea.cr-area", { rows }, f[key]); el.addEventListener("input", () => { const stale = !!f.translations; set({ [key]: el.value, translations: null }, false); if (stale) draw(); }); return h("label.cr-field", h("span", label), el); };
  const people = recipientsFor(d, f, contacted);
  const leftover = /\[[^\]]{3,}\]/.test(f.subject + f.body);
  const create = () => {
    // A streamer campaign made before the Twitch streamers are in would leave most of them out.
    if (f.audience === "streamers" && !twReady()) { ot.msg = "Wait for the Twitch streamers to finish loading (see the Twitch tab) first."; draw(); return; }
    if (leftover) { ot.msg = "Fill in the [bracketed] parts of the subject and message first."; draw(); return; }
    outreachSend("outreach", { appid: f.appid, game: f.game, label: f.label, audience: f.audience, from_name: f.from_name, from_email: f.from_email,
      subject: f.subject, body: f.body, daily_limit: f.daily_limit, gif: f.gif, unsub: f.unsub ? 1 : 0, recipients: people.map((p) => p.id),
      translations: f.translations || undefined },
      (out) => {
        ot.form = null; ot.open = out.id;
        // Who the server left out, and why: above all those with no game of theirs to name when the
        // text has {their_game} (outreach.py create_campaign), so the count of drafts isn't a surprise.
        const left = Object.entries(out.skipped || {}).filter(([, n]) => n);
        if (left.length) {
          const total = left.reduce((a, [, n]) => a + n, 0);
          ot.msg = `Left ${num(total)} ${total === 1 ? "person" : "people"} out: ${left.map(([why, n]) => `${num(n)} ${why}`).join(", ")}.`;
        }
      });
  };
  return h("div.cr-filters.cr-form",
    h("div.cr-row", h("span.cr-label", "Game"), C.chips(own, String(f.appid), (v) => { const g = d.games[v]?.n || ""; set({ appid: Number(v), game: g, label: f.label === suggestLabel(f) ? suggestLabel({ ...f, game: g }) : f.label }); }, "Game")),
    // A name of your own, so two campaigns for the same game are told apart later. It follows the
    // game and audience chips until you type over it; blank just shows the game's name.
    h("div.cr-row", h("span.cr-label", "Name"), input("", "label", { maxlength: 80, placeholder: f.game || "This campaign", style: "min-width:18em" }),
      h("span.cr-presethint", "Only for you, to tell campaigns apart")),
    h("div.cr-row", h("span.cr-label", "Who"), C.chips([["creators", "YouTubers"], ["streamers", "Streamers"], ["press", "Press list"]], f.audience, (v) => set({ audience: v, translations: null, label: f.label === suggestLabel(f) ? suggestLabel({ ...f, audience: v }) : f.label, ...TEMPLATES[v] }), "Audience"),
      f.audience !== "press" ? input("How many", "n", { type: "number", min: 1, max: 500, style: "max-width:6em" }) : null,
      f.audience !== "press" ? h("label.cr-select", h("input", { type: "checkbox", checked: f.activeOnly, onchange: (e) => set({ activeOnly: e.currentTarget.checked }) }), h("span", "Skip inactive channels")) : null),
    h("p.cr-muted", f.audience === "press"
      ? `${C.plural(people.length, "outlet")} with an email from the Press tab's current filters (country, language, kind, reach), not emailed before. Change the filters there to change who's in.`
      : f.audience === "streamers"
        ? !twReady() ? "The Twitch streamers are still loading, so only YouTubers with a Twitch channel are counted yet." : `The ${C.plural(people.length, "streamer")} who fit ${f.game} best (Twitch streamers, and YouTubers with a Twitch channel), with an email, not emailed before.`
        : `The ${C.plural(people.length, "creator")} who fit ${f.game} best, with an email, not emailed before. Change "How many" to pick more or fewer.`),
    h("div.cr-row", input("From name", "from_name"), input("From address", "from_email", { type: "email" }), input("Per day", "daily_limit", { type: "number", min: 1, max: 200, style: "max-width:6em" })),
    h("p.cr-muted", "The from address must be your Strato mailbox or one of its aliases (add a game address as an alias in Strato's mail settings first)."),
    h("label.cr-select", h("input", { type: "checkbox", checked: f.gif, onchange: (e) => set({ gif: e.currentTarget.checked }, false) }),
      h("span", "Add the game's GIF (makes it an HTML email; plain text has the lowest spam risk)")),
    h("label.cr-select", h("input", { type: "checkbox", checked: f.unsub, onchange: (e) => set({ unsub: e.currentTarget.checked }, false) }),
      h("span", "Send the List-Unsubscribe header (invisible, but Gmail reads it)")),
    // The honest trade, in the one place it gets decided. Off, a reply is the only way out - which the
    // server does honour, but which no filter can see.
    h("p.cr-muted", "Nobody sees that header; it gives Gmail its own Unsubscribe button, which is a far better place for someone's annoyance to land than Report spam. It is also one of the signals that say \"bulk\", so it nudges a little toward the Promotions tab. Keep it on for anything over a hundred people or any HTML version. Turning it off leaves replying as the only way out and, for US recipients, no stated opt-out at all."),
    input("Subject", "subject"),
    area("Message", "body", 14),
    translateView(f, people, leftover),
    h("p.cr-muted", "{name} = the channel or outlet, {game}, {steam} = the store link (with this campaign's UTM tags, for Steamworks' UTM report), {press} = the game's press page, {their_game} = a game the creator made a video of, {pitch} = the game's own Steam short description, {key} = a Steam key from the key bot (taken when the email is sent; the game needs its Steam app id in the bot and enough keys to approve). Replace the [bracketed] parts. Keep it short and simple (creators skim, and many read English as a second language), and true. The game's GIF goes in after the second paragraph; the way to say no is the List-Unsubscribe header, not a line in the body."),
    h("div.cr-row", h("button.btn.primary", { type: "button", disabled: ot.busy || !people.length, onclick: create }, ot.busy ? "Saving…" : `Save draft for ${people.length === 1 ? "1 person" : `${num(people.length)} people`}`),
      h("span.cr-muted", "Nothing is sent until you approve the draft.")),
    people.length ? h("details", h("summary.cr-muted", `Who's in (${people.length})`), h("p.cr-muted", people.slice(0, 200).map((p) => p.label).join(", "))) : null);
}

// Each recipient gets the email in their language (their channel's or outlet's), translated by Claude
// from the English in the same short, plain style; the owner reads and can edit each one. Languages
// without a translation get the English.
const LANG_LABEL = { de: "German", fr: "French", es: "Spanish", pt: "Portuguese", it: "Italian", pl: "Polish", ru: "Russian", uk: "Ukrainian", tr: "Turkish", ja: "Japanese", ko: "Korean", zh: "Chinese", nl: "Dutch", sv: "Swedish", da: "Danish", no: "Norwegian", fi: "Finnish", cs: "Czech", hu: "Hungarian", ro: "Romanian", id: "Indonesian", vi: "Vietnamese", th: "Thai", ar: "Arabic", hi: "Hindi", el: "Greek", he: "Hebrew" };
function translateView(f, people, leftover) {
  const { h } = C;
  const counts = {};
  for (const p of people) if (p.lang && p.lang !== "en" && LANG_LABEL[p.lang]) counts[p.lang] = (counts[p.lang] || 0) + 1;
  const langs = Object.entries(counts).sort((a, b) => b[1] - a[1]);
  if (!langs.length) return h("p.cr-muted", "Everyone here gets the English email (no other languages among them).");
  const english = people.length - langs.reduce((a, [, n]) => a + n, 0);
  const go = async (e) => {
    if (leftover) { ot.msg = "Fill in the [bracketed] parts first, then localize."; draw(); return; }
    e.currentTarget.disabled = true; e.currentTarget.textContent = "Localizing…";
    try {
      const out = await (await C.adminSend("outreach/translate", "POST", { subject: f.subject, body: f.body, languages: langs.map(([l]) => l), appid: f.appid }, 200000)).json();
      f.translations = out.translations;
      ot.msg = out.skipped?.length ? `Left in English (the translation changed a link or placeholder): ${out.skipped.map((l) => LANG_LABEL[l] || l).join(", ")}.` : null;
    } catch (err) { if (!err.signedOut) ot.msg = `Localizing failed: ${err.message}`; }
    draw();
  };
  const t = f.translations;
  return h("div.cr-translate",
    h("div.cr-row", h("span.cr-label", "Languages"),
      h("span.cr-muted", `${langs.map(([l, n]) => `${LANG_LABEL[l]} ${n}`).join(" · ")}${english ? ` · English ${english}` : ""}`),
      h("button.btn", { type: "button", onclick: go }, t ? "Localize again" : `Localize for ${C.plural(langs.length, "language")}`)),
    t ? h("div", ...Object.entries(t).map(([l, tr]) => {
      const sub = h("input.cr-input", { value: tr.subject }); sub.addEventListener("input", () => { tr.subject = sub.value; });
      const bod = h("textarea.cr-area", { rows: 9 }, tr.body); bod.addEventListener("input", () => { tr.body = bod.value; });
      const opt = h("input.cr-input", { value: tr.opt_out }); opt.addEventListener("input", () => { tr.opt_out = opt.value; });
      const game = h("input.cr-input", { value: tr.game || "" }); game.addEventListener("input", () => { tr.game = game.value; });
      return h("details.cr-lang", h("summary", `${LANG_LABEL[l] || l} (${counts[l] || 0})${tr.game ? ` · ${tr.game}` : ""}`),
        h("label.cr-field", h("span", "Game name in this language (fills {game}; from your Steam page)"), game),
        h("label.cr-field", h("span", "Subject"), sub), h("label.cr-field", h("span", "Message"), bod), h("label.cr-field", h("span", "Opt-out line"), opt));
    }), h("p.cr-muted", "Each uses your game\'s Steam name in that language and says the game is in their language when it is (Steam opens in their language by itself). Open one to read or fix it. Changing the English clears these; localize again after.")) : h("p.cr-muted", "Optional: without localizing, everyone gets the English."));
}

function campaignView(d) {
  const { h } = C;
  const { campaign: c, counts: n, messages: msgs, videos: made } = ot.openData;
  const action = (label, status, primary) => h(primary ? "button.btn.primary" : "button.btn", { type: "button", disabled: ot.busy,
    onclick: () => outreachSend(`outreach/${c.id}/status`, { status }, status === "deleted" ? () => { ot.open = null; ot.openData = null; } : null) }, label);
  const preview = msgs.find((m) => m.id === ot.shownMsg) || msgs[0];
  return h("div",
    h("div.cr-listhead", h("button.btn", { type: "button", onclick: () => { ot.open = null; ot.openData = null; draw(); } }, "‹ All campaigns"),
      h("span", c.status === "draft" ? action("Approve and start sending", "approved", true) : null, " ",
        c.status === "paused" ? action("Resume", "approved", true) : null, c.status === "approved" ? action("Pause", "paused") : null, " ",
        c.status === "draft" ? action("Delete draft", "deleted") : null)),
    c.paused_reason ? h("p.cr-alert", h("b", "Paused by the safety brake: "), c.paused_reason, " Fix the list or the message before resuming; resuming counts afresh.") : null,
    h("h3.cr-h", `${c.game} · ${c.audience} · ${CAMPAIGN_STATUS[c.status] || c.status}`),
    h("p.cr-muted", `From ${c.from_name} <${c.from_email}> · up to ${c.daily_limit} a day · ${Object.entries(n).map(([k, v]) => `${MSG_STATUS[k] || k} ${v}`).join(" · ")}`),
    made?.creators ? h("p.cr-note", h("b", `${C.plural(made.new || 0, "new creator")} made a video`), ` after the email${made.repeat ? `, and ${num(made.repeat)} who had covered it before` : ""}: ${C.plural(made.videos, "video")}, ${num(made.views)} views so far.`) : null,
    c.appid ? h("p.cr-muted", `Steam link: store.steampowered.com/app/${c.appid}/?utm_source=${c.audience}&utm_campaign=outreach-${c.id}. Steamworks' UTM report shows its visits and wishlists.`) : null,
    preview ? h("div.cr-preview", h("div.cr-muted", `To ${preview.name || ""} <${preview.email}> · from ${c.from_name}`), h("div", h("b", preview.subject)),
      preview.html ? h("iframe.cr-frame", { title: "Email preview", sandbox: "", srcdoc: preview.html }) : h("pre.cr-body", preview.body),
      preview.html ? h("details", h("summary.cr-muted", "Plain-text version (sent inside the same email)"), h("pre.cr-body", preview.body)) : null) : null,
    h("div.cr-scroll", h("table.cr-table", h("thead", h("tr", h("th", "To"), h("th", "Subject"), h("th", "Status"), h("th", "When"), h("th", ""))),
      h("tbody", ...msgs.map((m) => h("tr.cr-main", { class: m.id === preview?.id ? "is-open" : null, onclick: () => { ot.shownMsg = m.id; draw(); } },
        h("td.cr-chan", h("b", m.name || m.email), h("div.cr-muted", `${m.email}${m.language && m.language !== "en" ? ` · ${LANG_LABEL[m.language] || m.language}` : ""}`)),
        h("td.cr-genres", m.subject),
        h("td", h("span.cr-type", { title: m.error || "" }, MSG_STATUS[m.status] || m.status),
          ...(m.videos || []).map((v) => h("div", h("a.cr-made", { href: v.url || `https://www.youtube.com/watch?v=${v.id}`, target: "_blank", rel: "noopener", title: `${v.title || ""}${v.repeat ? " · they had covered the game before the email" : ""}`, onclick: (e) => e.stopPropagation() },
            `${v.twitch ? "🎮 Streamed it" : "🎬 Made a video"}${v.repeat ? " (repeat)" : ""} · ${num(v.views || 0)} ${v.live ? "viewers" : "views"} · ${C.fmtDate(v.published)}`)))),
        h("td.cr-muted", m.replied_at ? `replied ${C.fmtDate(m.replied_at)}` : m.sent_at ? C.fmtDateTime(m.sent_at) : "–"),
        h("td", m.status === "queued" ? h("button.cr-copy", { type: "button", onclick: (e) => { e.stopPropagation(); outreachSend(`outreach/messages/${m.id}/skip`, undefined); } }, "Leave out") : null)))))));
}

const CSS = `
.crv { min-width: 0; color: var(--fb-ink);
  --cr-bronze: #8a4b16; --cr-bronze-bg: #f7e6d6; --cr-silver: #4f5863; --cr-silver-bg: #e9edf1;
  --cr-gold: #7a5a00; --cr-gold-bg: #fbefc2; --cr-diamond: #155e9c; --cr-diamond-bg: #dcefff;
  --cr-platinum: #4a5568; --cr-platinum-bg: #e6eaf0; --cr-bounced: #a12a2a; --cr-bounced-bg: #fbe3e3; }
@media (prefers-color-scheme: dark) {
  .crv { --cr-bronze: #e6a873; --cr-bronze-bg: #3b2a1b; --cr-silver: #c9d1da; --cr-silver-bg: #2c3238;
    --cr-gold: #f2cf55; --cr-gold-bg: #3a3214; --cr-diamond: #86c8ff; --cr-diamond-bg: #15304a;
    --cr-platinum: #d5dbe5; --cr-platinum-bg: #2c323c; --cr-bounced: #ff9a9a; --cr-bounced-bg: #4a1c1c; }
}
.crv .cr-tier { display: inline-block; margin-left: 6px; padding: 0 6px; border-radius: 999px; font-size: 0.68rem; font-weight: 700; vertical-align: 1px; border: 1px solid var(--fb-line); }
.crv .cr-tier.is-bronze { color: var(--cr-bronze); background: var(--cr-bronze-bg); }
.crv .cr-tier.is-silver { color: var(--cr-silver); background: var(--cr-silver-bg); }
.crv .cr-tier.is-gold { color: var(--cr-gold); background: var(--cr-gold-bg); }
.crv .cr-tier.is-diamond { color: var(--cr-diamond); background: var(--cr-diamond-bg); }
.crv .cr-tier.is-platinum { color: var(--cr-platinum); background: var(--cr-platinum-bg); }
.crv .cr-tier.is-bounced { color: var(--cr-bounced); background: var(--cr-bounced-bg); }
.crv .cr-flag { color: var(--fb-warning); cursor: help; }
.crv .cr-switch { margin-bottom: 14px; }
.crv .cr-cards { display: grid; grid-template-columns: repeat(auto-fit, minmax(170px, 1fr)); gap: 10px; margin: 0 0 16px; }
.crv .cr-card { background: var(--fb-card); border: 1px solid var(--fb-line); border-radius: 12px; padding: 10px 14px; text-align: left; font: inherit; color: var(--fb-ink); }
.crv .cr-card.is-link { cursor: pointer; }
.crv .cr-made { display: inline-block; margin-top: 4px; font-size: 0.8rem; font-weight: 650; color: var(--fb-good, #1a7f37); text-decoration: none; }
.crv .cr-made:hover { text-decoration: underline; }
.crv .cr-card.is-link:hover { background: var(--fb-hover); }
.crv .cr-card-v { font-size: 1.5rem; font-weight: 700; color: var(--fb-title); font-variant-numeric: tabular-nums; }
.crv .cr-card-l { font-weight: 600; font-size: 0.9rem; }
.crv .cr-card-s { color: var(--fb-muted); font-size: 0.78rem; margin-top: 2px; }
.crv .cr-row { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 12px; margin: 0 0 10px; }
.crv .cr-label { font-weight: 650; font-size: 0.88rem; }
.crv .cr-rangebox { display: flex; align-items: center; flex-wrap: wrap; gap: 4px 10px; min-width: 0; }
/* One track, drawn here, with the two inputs laid over it. */
.crv .cr-rangepair { position: relative; flex: 1 1 130px; max-width: 230px; height: 18px; }
.crv .cr-rangepair::before, .crv .cr-rangepair::after { content: ""; position: absolute; top: 7px; height: 4px; border-radius: 999px; }
.crv .cr-rangepair::before { left: 0; right: 0; background: var(--fb-line); }
.crv .cr-rangepair::after { left: var(--cr-a, 0%); right: calc(100% - var(--cr-b, 100%)); background: var(--fb-link); }
.crv .cr-range { position: absolute; left: 0; top: 0; width: 100%; height: 18px; margin: 0; -webkit-appearance: none; appearance: none; background: transparent; pointer-events: none; }
.crv .cr-range::-webkit-slider-runnable-track { height: 18px; background: transparent; }
.crv .cr-range::-moz-range-track { height: 18px; background: transparent; }
.crv .cr-range::-webkit-slider-thumb { pointer-events: auto; -webkit-appearance: none; appearance: none; width: 14px; height: 14px; margin-top: 2px; border-radius: 50%; background: var(--fb-link); border: 2px solid var(--fb-card); box-shadow: 0 0 0 1px var(--fb-link); cursor: pointer; }
.crv .cr-range::-moz-range-thumb { pointer-events: auto; width: 14px; height: 14px; border-radius: 50%; background: var(--fb-link); border: 2px solid var(--fb-card); box-shadow: 0 0 0 1px var(--fb-link); cursor: pointer; }
.crv .cr-range:focus-visible { outline: none; }
.crv .cr-range:focus-visible::-webkit-slider-thumb { box-shadow: 0 0 0 3px var(--fb-link); }
.crv .cr-range:focus-visible::-moz-range-thumb { box-shadow: 0 0 0 3px var(--fb-link); }
.crv .cr-rangeval { font-size: 0.85rem; font-weight: 650; color: var(--fb-ink); font-variant-numeric: tabular-nums; flex: 0 0 auto; min-width: 8.5em; }
/* Two label/control pairs across, dropping to one when there isn't room. Labels share a column, so
   every control starts at the same place whatever shape it is. */
.crv .cr-filters { display: grid; grid-template-columns: max-content minmax(0, 1fr) max-content minmax(0, 1fr);
  align-items: center; gap: 10px 14px; background: var(--fb-card); border: 1px solid var(--fb-line);
  border-radius: 12px; padding: 14px; margin: 0 0 12px; }
/* A floor on the label width so both label columns come out the same, and every control in the
   box starts at one of two x positions rather than six. */
.crv .cr-flabel { min-width: 5.5rem; font-size: 0.85rem; font-weight: 650; color: var(--fb-ink-2); white-space: nowrap; }
.crv .cr-span { grid-column: 2 / -1; min-width: 0; }
.crv .cr-span .cr-chips, .crv .cr-span > div { margin: 0; }
@media (max-width: 860px) { .crv .cr-filters { grid-template-columns: max-content minmax(0, 1fr); }
  .crv .cr-span { grid-column: 2; } }
.crv .cr-input { font: inherit; font-size: 0.9rem; color: var(--fb-ink); background: var(--fb-card-2); border: 1px solid var(--fb-line); border-radius: 8px; padding: 6px 10px; flex: 1 1 220px; max-width: 320px; min-width: 0; }
/* Still worn by the press view's own filters and the campaign form's checkboxes. */
.crv .cr-select { display: inline-flex; align-items: center; gap: 6px; font-size: 0.85rem; color: var(--fb-ink-2); }
.crv .cr-select select { font: inherit; font-size: 0.85rem; color: var(--fb-ink); background: var(--fb-card-2); border: 1px solid var(--fb-line); border-radius: 8px; padding: 5px 8px; max-width: 14em; }
.crv .cr-pick { font: inherit; font-size: 0.85rem; color: var(--fb-ink); background: var(--fb-card-2);
  border: 1px solid var(--fb-line); border-radius: 8px; padding: 6px 9px; width: 100%; max-width: 20em; min-width: 0; }
.crv .cr-wide { max-width: 100%; }
.crv .cr-sort { display: inline-flex; align-items: center; gap: 6px; font-size: 0.85rem; color: var(--fb-ink-2); margin-left: auto; }
.crv .cr-sort .cr-pick { width: auto; }
.crv .cr-listhead { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center; gap: 8px; margin: 0 0 8px; font-size: 0.9rem; color: var(--fb-ink-2); }
.crv .cr-scroll { overflow-x: auto; background: var(--fb-card); border: 1px solid var(--fb-line); border-radius: 12px; }
.crv .cr-table { width: 100%; border-collapse: collapse; font-size: 0.86rem; }
.crv .cr-table th { text-align: left; font-weight: 600; color: var(--fb-ink-2); font-size: 0.78rem; padding: 8px; border-bottom: 1px solid var(--fb-line); white-space: nowrap; }
.crv .cr-table td { padding: 7px 8px; border-bottom: 1px solid var(--fb-line); vertical-align: top; }
.crv .cr-main { cursor: pointer; }
.crv .cr-main:hover, .crv .cr-main.is-open { background: var(--fb-hover); }
.crv .cr-num { text-align: right; font-variant-numeric: tabular-nums; white-space: nowrap; }
.crv .cr-chan a { font-weight: 600; color: var(--fb-ink); text-decoration: none; }
.crv .cr-chan a:hover { text-decoration: underline; }
.crv .cr-chan { min-width: 12em; max-width: 20em; }
.crv .cr-muted { color: var(--fb-muted); font-size: 0.8rem; }
.crv .cr-low { color: var(--fb-muted); }
.crv .cr-gamescol { max-width: 16em; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.crv .cr-gm { font-weight: 650; color: var(--fb-link); }
.crv .cr-presets { display: flex; align-items: center; flex-wrap: wrap; gap: 4px 10px; }
.crv .cr-presethint { font-size: 0.8rem; color: var(--fb-ink-2); }
.crv .cr-email.is-doubt a { text-decoration: line-through; color: var(--fb-ink-2); }
.crv .cr-badge.is-warn { background: var(--fb-warning-bg, var(--fb-card-2)); color: var(--fb-warning); border-color: var(--fb-warning); }
.crv .cr-ready { flex: 1 1 260px; min-width: 0; max-width: 460px; }
.crv .cr-rhead { display: flex; align-items: center; gap: 8px; }
.crv .cr-rhead img { width: 46px; height: 21px; object-fit: cover; border-radius: 3px; flex: none; }
.crv .cr-rhead .cr-muted { font-weight: 400; }
.crv .cr-ready .hn-k i.is-warn, .crv .cr-ready .hn-fill.is-warn { background: var(--fb-warning); opacity: 1; }
.crv .cr-genres { color: var(--fb-ink-2); }
/* The list has to fit the window. Ten columns of creator will not, so the ones that are context
   rather than decision drop out as it narrows, widest-first: Games and Type, then Genres, then
   Language and Last upload. What is always there is what you choose by - the fit score, who they
   are, how big, how many views, and how to reach them - plus the note flags, which moved into the
   Channel cell for this reason. Everything dropped is still in the row you expand, so nothing is
   lost, and nobody has to scroll sideways to find a warning. */
/* Measured against the SPACE THE LIST HAS, not the window: with the dashboard's own chrome around
   it a 1024-wide window leaves the list 726, so window-width breakpoints fire at the wrong moment
   and the table still overflowed. cr-scroll keeps overflow-x for the stubborn cases. */
.crv .cr-scroll { container-type: inline-size; container-name: crlist; }
@container crlist (max-width: 1150px) { .crv .cr-c-games, .crv .cr-c-type { display: none; } }
@container crlist (max-width: 900px)  { .crv .cr-genres { display: none; } }
@container crlist (max-width: 760px)  { .crv .cr-c-last { display: none; } }
@container crlist (max-width: 640px)  { .crv .cr-c-lang { display: none; } }
.crv .cr-table { table-layout: auto; }
/* The email cell was 447px of an 801px table: a long address, the quality badge and the Copy button
   all on one line, none of them willing to wrap. Wrapping them and capping the cell is what finally
   made the list fit without a sideways scrollbar. */
.crv .cr-email { display: inline-flex; flex-wrap: wrap; align-items: baseline; gap: 3px 6px;
  max-width: 15em; overflow-wrap: anywhere; }
.crv .cr-email > a { overflow-wrap: anywhere; min-width: 0; }
.crv .cr-chan { min-width: 9em; }
.crv .cr-pitchnote { margin-top: .25rem; display: flex; flex-wrap: wrap; gap: .25rem; }
.crv .cr-flag { font-size: .75rem; padding: .05rem .4rem; border-radius: .6rem; white-space: nowrap;
  background: var(--fb-warn-bg, rgba(200,140,0,.14)); color: var(--fb-warn, #8a5a00); }
.crv .cr-notebox { margin: .4rem 0 .6rem; padding: .5rem .6rem; border-radius: .4rem; font-size: .85rem;
  background: var(--fb-warn-bg, rgba(200,140,0,.1)); display: flex; flex-wrap: wrap; gap: .35rem; align-items: baseline; }
.crv .cr-badge { display: inline-block; margin-left: 6px; padding: 0 6px; border-radius: 999px; font-size: 0.7rem; font-weight: 700; color: var(--fb-good-text); border: 1px solid var(--fb-positive); vertical-align: 1px; }
.crv .cr-type { display: inline-block; padding: 1px 8px; border-radius: 999px; font-size: 0.75rem; font-weight: 600; white-space: nowrap; background: var(--fb-card-2); border: 1px solid var(--fb-line); color: var(--fb-ink-2); }
.crv .cr-act { white-space: nowrap; font-weight: 600; }
.crv .cr-act.is-active { color: var(--fb-good-text); }
.crv .cr-act.is-quiet { color: var(--fb-warning); }
.crv .cr-act.is-inactive, .crv .cr-act.is-unknown { color: var(--fb-muted); font-weight: 400; }
.crv .cr-fit { display: inline-block; min-width: 2.2em; padding: 1px 6px; border-radius: 6px; background: var(--fb-card-2); border: 1px solid var(--fb-accent); font-weight: 700; text-align: center; }
.crv .cr-email { white-space: nowrap; }
.crv .cr-email a { color: var(--fb-link); }
.crv .cr-copy { margin-left: 6px; border: 1px solid var(--fb-line); background: var(--fb-card-2); color: var(--fb-ink-2); border-radius: 6px; font: inherit; font-size: 0.72rem; padding: 0 6px; cursor: pointer; }
.crv .cr-copy:hover { background: var(--fb-hover); }
.crv .cr-detail td { background: var(--fb-card-2); }
.crv .cr-detailgrid { display: grid; grid-template-columns: repeat(auto-fit, minmax(240px, 1fr)); gap: 8px 20px; padding: 4px 2px 8px; }
.crv .cr-detailgrid p, .crv .cr-detailgrid ul { margin: 4px 0; padding-left: 0; list-style: none; font-size: 0.84rem; }
.crv .cr-detailgrid li { margin: 2px 0; }
.crv .cr-detailgrid a { color: var(--fb-link); }
.crv .cr-dh { font-weight: 650; font-size: 0.8rem; color: var(--fb-ink-2); margin-top: 4px; }
.crv .cr-more { margin: 12px auto 0; display: block; }
.crv details.about { margin-top: 18px; }
.crv .cr-health summary { cursor: pointer; padding: 2px 0 10px; }
.crv .cr-health .cr-table { margin-bottom: 8px; }
.crv .cr-good { color: var(--fb-good-text); font-weight: 600; }
.crv .cr-bad { color: var(--fb-negative); font-weight: 600; }
.crv .cr-alert { background: var(--fb-card); border: 1px solid var(--fb-negative); border-left-width: 3px; border-radius: 8px; padding: 8px 12px; color: var(--fb-ink); }
.crv .cr-note { background: var(--fb-card); border: 1px solid var(--fb-line); border-left: 3px solid var(--fb-warning); border-radius: 8px; padding: 8px 12px; color: var(--fb-ink-2); font-size: 0.88rem; }
.crv .cr-quota { color: var(--fb-ink); font-size: 0.95rem; margin: 10px 0; }
.crv .cr-quota.is-ok { border-left-color: var(--fb-positive); }
.crv .cr-form { padding-bottom: 12px; }
.crv .cr-field { display: flex; flex-direction: column; gap: 4px; font-size: 0.82rem; color: var(--fb-ink-2); margin: 0 0 10px; flex: 1 1 220px; }
.crv .cr-field .cr-input { max-width: none; flex: none; }
.crv .cr-area { font: inherit; font-size: 0.9rem; color: var(--fb-ink); background: var(--fb-card-2); border: 1px solid var(--fb-line); border-radius: 8px; padding: 8px 10px; resize: vertical; }
.crv .cr-translate { border-top: 1px solid var(--fb-line); padding-top: 10px; margin: 6px 0 10px; }
.crv .cr-lang { margin: 6px 0; }
.crv .cr-lang > summary { cursor: pointer; font-weight: 600; font-size: 0.88rem; }
.crv .cr-h { margin: 12px 0 2px; color: var(--fb-title); font-size: 1.05rem; }
.crv .cr-mailprev { margin: 0 0 12px; }
.crv .cr-mailprev > summary { cursor: pointer; font-weight: 600; }
.crv .cr-body { white-space: pre-wrap; font: inherit; margin: 8px 0 0; }
.crv .cr-preview { background: var(--fb-card); border: 1px solid var(--fb-line); border-left: 3px solid var(--fb-accent); border-radius: 8px; padding: 10px 14px; margin: 10px 0 14px; }
.crv .cr-frame { display: block; width: 100%; height: 560px; border: 1px solid var(--fb-line); border-radius: 8px; margin-top: 10px; background: #fff; }
.crv .cr-body { white-space: pre-wrap; font: inherit; font-size: 0.88rem; margin: 8px 0 0; color: var(--fb-ink); }
@media (max-width: 640px) {
  .crv .cr-input { max-width: none; flex-basis: 100%; }
}
`;

function injectCss() {
  if (typeof document === "undefined" || document.getElementById("cr-style")) return;
  const el = document.createElement("style");
  el.id = "cr-style";
  el.textContent = CSS + HUNT_CSS;
  document.head.append(el);
}
