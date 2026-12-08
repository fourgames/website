// How much an email address can be trusted to be the creator's own, before a campaign uses it.
//
// Only the ones the owner unlocked himself, behind YouTube's "View email address" button, are the
// channel's own by construction. Everything else was read off a page: the channel's About text, a
// site it links to, or a video description. Those are usually right and sometimes badly wrong - a
// merch platform's support desk, an error tracker's key, a sponsor's address from a video - and a
// wrong address costs more than a missing one: it bounces (which the sending domain pays for) or it
// reaches a stranger.
//
// So each address gets a level. "sure" and "likely" are ready to send; "doubtful" is held back and
// shown with the reason, so it can be checked or the hidden email unlocked instead.

// Mailbox providers: a personal address there says nothing about the domain, so only the local part
// can carry the channel's name.
const MAILBOX = /^(gmail|googlemail|yahoo|ymail|rocketmail|hotmail|live|msn|outlook|passport|proton|protonmail|pm|tutanota|gmx|web|mail|freenet|t-online|icloud|me|mac|aol|yandex|mail\.ru|rambler|naver|hanmail|daum|qq|163|126|sina|foxmail|seznam|interia|wp|o2|onet|orange|wanadoo|free|laposte|libero|alice|bol|uol|terra|hinet|zoho)$/;

// A scraper artifact, not an address: an HTML or JSON escape left stuck to the front of the local
// part ("u0022senolarras@gmail.com" was " - a quote - and the address under it is deliverable,
// but this string is not).
const MANGLED = /^(u00[0-9a-f]{2}|u20[0-9a-f]{2}|x[0-9a-f]{2}(?=[a-z0-9])|amp|quot|gt|lt|nbsp)/i;

// An error tracker's key or a calendar feed, picked up off a creator's own site. Shaped, not listed:
// the host is one per customer (o276638.ingest.us.sentry.io, sentry.zipify.com), the shape is not.
const TELEMETRY = /^[0-9a-f]{32}$/;
const TELEMETRY_HOST = /(^|\.)sentry(\.|$)|sentry\.io$|\.calendar\.google\.com$/;

// A desk, not a person. Fine on the channel's own domain (contact@casasplays.com), wrong on a
// platform's (support@g-portal.com, service@spreadshirt.com), which is why it is only a signal.
const ROLE = /^(info|support|contact|kontakt|service|help|hilfe|admin|webmaster|sales|billing|abuse|noreply|no-reply|donotreply|hello|hi|team|office|mail|post|enquiries|customerservice|shop|store|orders|merch)$/;

const norm = (s) => (s || "").toLowerCase().normalize("NFKD").replace(/[^a-z0-9]/g, "");

// Do the two strings share a run of 4 or more characters? Enough to tie "splattercatgaming" to
// "Splattercat" or "realcivilengineer.com" to "Real Civil Engineer", without tying two channels
// together on "gaming" alone - which is why the runs it tries are capped at 10 and "gaming",
// "games", "yt", "tv", "official" and the like are stripped first.
const FILLER = /(gaming|gameplay|games|game|youtube|yt|tv|official|channel|contact|business|enquiries|media|studio|real|the)/g;
function shares(a, b) {
  if (!a || !b) return false;
  const x = a.replace(FILLER, ""), y = b.replace(FILLER, "");
  if (x.length < 4 || y.length < 4) return false;
  for (let n = Math.min(x.length, 10); n >= 4; n--) {
    for (let i = 0; i + n <= x.length; i++) if (y.includes(x.slice(i, n + i))) return true;
  }
  return false;
}

// How many channels in the whole list carry each address. One address on several channels is often
// the same person's main and clips channel, which is fine; on channels with unrelated names it is a
// platform or an agency's shared desk, which is not.
export function addressCounts(creators) {
  const n = new Map();
  for (const c of creators) {
    for (const e of c.e || []) {
      const k = (e[0] || "").toLowerCase();
      if (k) n.set(k, (n.get(k) || 0) + 1);
    }
  }
  return n;
}

// { level: "sure" | "likely" | "doubtful", why } for one address of one creator.
// counts: addressCounts(all creators). source: where the address was read ("revealed" = the owner
// unlocked it himself and a person typed it, so it is the channel's own by construction).
export function emailTrust(creator, addr, source, counts) {
  const [local = "", domain = ""] = String(addr || "").toLowerCase().split("@");
  const host = domain.replace(/\.[a-z]{2,}$/, "");
  if (!local || !domain) return { level: "doubtful", why: "not an address" };
  if (MANGLED.test(local)) return { level: "doubtful", why: "the scraper left an escape on the front, so it would bounce as written" };
  if (TELEMETRY.test(local) || TELEMETRY_HOST.test(domain)) return { level: "doubtful", why: "an error tracker's key off their site, not an inbox" };
  if (source === "revealed") return { level: "sure", why: "you unlocked it yourself behind YouTube's button" };

  const named = shares(norm(creator.t), norm(local)) || shares(norm(creator.h), norm(local))
    || shares(norm(creator.t), norm(host)) || shares(norm(creator.h), norm(host));
  const copies = counts ? counts.get(String(addr).toLowerCase()) || 1 : 1;
  const role = ROLE.test(local);
  const mailbox = MAILBOX.test(host);

  if (named) {
    return { level: "sure", why: source === "description"
      ? "their own About page, and it carries the channel's name"
      : `read off ${source === "links" ? "a site they link to" : "a video of theirs"}, and it carries the channel's name` };
  }
  // Three or more. Two channels on one address is nearly always one person's main and clips
  // channel, or one creator's agency: of thirty such addresses reviewed by hand, every pair was
  // the creator's own and only the threes and sixes were platform desks.
  if (copies > 2) {
    return { level: "doubtful", why: `the same address is on ${copies} channels and carries none of their names - a platform or an agency desk` };
  }
  if (role && !mailbox) {
    return { level: "doubtful", why: `a "${local}@" desk on a domain that is not theirs` };
  }
  if (source === "description") {
    return { level: "likely", why: "their own About page, though the address carries no name of theirs" };
  }
  // A video description is where creators put their own contact block, so an unnamed address there
  // is unconfirmed rather than wrong: of the reviewed ones, most were the creator's own, under a
  // heading like "Business:" in their own video. Only a site they link to is doubtful, because the
  // site can belong to a sponsor, a shop or a server host rather than to them.
  if (source === "video") {
    return { level: "likely", why: "read off a video description, where a sponsor's address can also sit" };
  }
  if (copies > 1) {
    return { level: "likely", why: `read off a site they link to, and also on ${copies - 1} other channel` };
  }
  return { level: "doubtful", why: "read off a site they link to, and it carries no name of theirs - the site may be a shop's or a host's" };
}

// The address a campaign should use, and how far it can be trusted: the surest of the creator's
// addresses, not simply the first. Returns null when they have none.
export function trustedEmail(creator, counts) {
  const RANK = { sure: 0, likely: 1, doubtful: 2 };
  let best = null;
  for (const e of creator.e || []) {
    const t = emailTrust(creator, e[0], e[1], counts);
    if (!best || RANK[t.level] < RANK[best.level]) best = { addr: e[0], source: e[1], ...t };
    if (best.level === "sure") break;
  }
  return best;
}
