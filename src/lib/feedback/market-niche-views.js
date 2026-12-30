// Market section 7's "after a hit": a breakout game, then the similar games that came out after it and how
// they did. followUps() has no DOM and is tested.

const HIT = 90;
const GENERIC = new Set([492, 4182, 19, 597, 21]);   // Indie, Singleplayer, Action, Casual, Adventure: say little about the kind
const KEY_TAGS = 8;                                    // a game's kind: its first eight other tags, first counts most
export const FOLLOW = { minReviews: 5000, minEarn: 95, minAge: 90, gap: 14, within: 730, minSim: 0.6, close: 0.85, maxPrice: 2499, quiet: 90 };
const INDIE = 492;

const num = (n) => n == null || !Number.isFinite(n) ? "–" : Math.round(n).toLocaleString("en-US");
const pct = (x, d = 0) => x == null || !Number.isFinite(x) ? "–" : `${(x * 100).toFixed(d)}%`;
const share = (x) => x == null || !Number.isFinite(x) ? "–" : x >= 0.095 ? `${Math.round(x * 100)}%` : x >= 0.0095 ? `${(x * 100).toFixed(1)}%` : `${(x * 100).toFixed(2)}%`;
const times = (x) => x == null || !Number.isFinite(x) ? "–" : `×${x.toFixed(x >= 10 ? 0 : 1)}`;
const usd = (n) => n == null || !Number.isFinite(n) ? "–" : n >= 1e6 ? `$${+(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `$${Math.round(n / 1e3)}k` : `$${Math.round(n)}`;
const median = (xs) => { if (!xs.length) return null; const s = [...xs].sort((a, b) => a - b); const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
const storeUrl = (appid) => `https://store.steampowered.com/app/${appid}/`;
const oneIn = (x) => !x ? "none" : x >= 0.25 ? `${Math.round(x * 10)} in 10` : `1 in ${Math.max(2, Math.round(1 / x))}`;
const month = (day) => new Date(day * 86400000).toLocaleDateString("en-GB", { month: "short", year: "numeric", timeZone: "UTC" });

// --- E. After a hit (no DOM) ------------------------------------------------------------------

const keyTags = (g) => (g.allTags || g.tags || []).filter((t) => !GENERIC.has(t)).slice(0, KEY_TAGS);

// How alike two games' kinds are, 0–1: their key tags overlap, weighted by rank, both ways averaged.
export function likeness(a, b) {
  const ta = keyTags(a), tb = keyTags(b);
  if (!ta.length || !tb.length) return 0;
  const one = (x, y) => { const ys = new Set(y); let got = 0, all = 0; x.forEach((t, i) => { const w = KEY_TAGS - i; all += w; if (ys.has(t)) got += w; }); return got / all; };
  return (one(ta, tb) + one(tb, ta)) / 2;
}

// Had the hit gone quiet by `day` (no patch or update post in the `quiet` days before)? null: its posts aren't read yet.
// Also how many days since its last update then (null: none before that day).
export function hitStateAt(hit, day, quiet = FOLLOW.quiet) {
  if (!Array.isArray(hit.updDays)) return { quiet: null, since: null };
  let last = null;
  for (const d of hit.updDays) if (d <= day && (last == null || d > last)) last = d;
  return { quiet: last == null || day - last >= quiet, since: last == null ? null : day - last };
}

// Breakout hits (paid indie games: Indie in their tags or $24.99 or less, earn ≥ 95, 5,000+ reviews, out 90+ days) and, for each, the paid games that came
// out 2 weeks to 2 years after it and are the same kind: the same niche, or their key tags 60%+ alike.
// `pickHit` narrows which hits count (a family or a tag picked above).
export function followUps(games, today, pickHit = () => true, o = FOLLOW) {
  const paid = games.filter((g) => !g.free && g.earn != null);
  const byTag = new Map(), byNiche = new Map();
  const add = (m, k, g) => { let l = m.get(k); if (!l) m.set(k, l = []); l.push(g); };
  for (const g of paid) {
    for (const t of keyTags(g).slice(0, 4)) add(byTag, t, g);
    for (const n of g.niche || []) add(byNiche, n, g);
  }
  const indie = (g) => (g.allTags || g.tags || []).includes(INDIE) || (g.price != null && g.price <= o.maxPrice);
  const hits = paid.filter((g) => indie(g) && g.earn >= o.minEarn && g.reviews >= o.minReviews && today - g.day >= o.minAge && pickHit(g))
    .sort((a, b) => b.reviews - a.reviews);
  const out = [];
  for (const hit of hits) {
    const seen = new Set(), followers = [];
    const niches = new Set(hit.niche || []);
    const consider = (g) => {
      if (seen.has(g.appid) || g.appid === hit.appid) return;
      seen.add(g.appid);
      if (g.day < hit.day + o.gap || g.day > hit.day + o.within || g.day > today - 14) return;
      const sameNiche = (g.niche || []).some((n) => niches.has(n));
      const like = likeness(hit, g);
      if (!sameNiche && like < o.minSim) return;
      const then = hitStateAt(hit, g.day, o.quiet);
      followers.push({ ...g, like, sameNiche, of: hit.rev ? (g.rev || 0) / hit.rev : null, after: g.day - hit.day, hitQuiet: then.quiet, hitSince: then.since });
    };
    for (const t of keyTags(hit).slice(0, 2)) for (const g of byTag.get(t) || []) consider(g);
    for (const n of niches) for (const g of byNiche.get(n) || []) consider(g);
    followers.sort((a, b) => (b.rev || 0) - (a.rev || 0) || b.reviews - a.reviews);
    const hitsAfter = followers.filter((g) => g.earn >= HIT).length;
    const closest = followers.filter((g) => g.like >= o.close).sort((a, b) => b.like - a.like || (b.rev || 0) - (a.rev || 0)).slice(0, 3);
    out.push({ hit, followers, closest, n: followers.length, hits: hitsAfter, rate: followers.length ? hitsAfter / followers.length : null,
      best: followers[0] || null, medRev: median(followers.map((g) => g.rev).filter((x) => x != null)),
      medEarn: median(followers.map((g) => g.earn)), split: quietSplit(followers) });
  }
  return out;
}

// The games that came out while the hit was still updating against those after it went quiet: how many, how many hits, median earn.
export function quietSplit(followers) {
  const part = (gs) => ({ n: gs.length, hits: gs.filter((g) => g.earn >= HIT).length, rate: gs.length ? gs.filter((g) => g.earn >= HIT).length / gs.length : null,
    medEarn: median(gs.map((g) => g.earn).filter((x) => x != null)) });
  return { quiet: part(followers.filter((g) => g.hitQuiet === true)), active: part(followers.filter((g) => g.hitQuiet === false)),
    unknown: followers.filter((g) => g.hitQuiet == null).length };
}

// "Found no players" in words, against Steam's share `s` (nicheData's base.noPlayers).
export function noPlayersVs(r, s) {
  if (r.noPlayers == null || s == null) return "";
  return r.noPlayers >= s * 1.3 ? `more than Steam's ${pct(s)}: a low-effort game dies here, the bar is high`
    : r.noPlayers <= s * 0.7 ? `fewer than Steam's ${pct(s)}: even modest games find some players` : `about Steam's ${pct(s)}`;
}
// --- E. After a hit -----------------------------------------------------------------------------

const ago = (days) => days < 45 ? `${days} days` : days < 548 ? `${Math.round(days / 30.4)} months` : `${(days / 365).toFixed(1)} years`;

// The hit's updates now, in words: still updating, went quiet (since when), or not read yet.
function updateWords(hit, today) {
  if (hit.upd90 == null) return "its update history isn't read yet";
  if (hit.upd90 > 0) return `still updating: ${hit.upd90} update${hit.upd90 === 1 ? "" : "s"} in the last 90 days`;
  if (hit.updLast == null) return "no update posts on Steam";
  return `went quiet: last update ${month(hit.updLast)}, ${ago(today - hit.updLast)} ago`;
}

function splitWords(s, base) {
  if (!s.quiet.n && !s.active.n) return null;
  const one = (p) => p.n ? `${pct(p.rate)} earned a hit (${num(p.hits)} of ${num(p.n)}, median earn ${Math.round(p.medEarn)})` : "none came out";
  return `After it went quiet (no update in the 90 days before): ${one(s.quiet)}. While it was still updating: ${one(s.active)}.`;
}

export function afterView(ctx, list, base, v, paint, today = null) {
  const h = ctx.h;
  if (!list.length) return h("p.mm-note", "No breakout hit here (a paid indie game with 5,000+ reviews among the top 5% earners of its launch fortnight, out 90+ days).");
  const all = list.flatMap((x) => x.followers);
  const uniq = new Map(all.map((g) => [g.appid, g]));
  const allSplit = quietSplit(all);
  const fRate = uniq.size ? [...uniq.values()].filter((g) => g.earn >= HIT).length / uniq.size : null;
  const shown = v.afterShown || 10;
  const q = (v.afterQuery || "").trim().toLowerCase();
  if (!v.afterInput) {
    v.afterInput = h("input.mm-select", { type: "search", placeholder: "Find a game, e.g. Megabonk", "aria-label": "Find a breakout hit by name" });
    v.afterInput.addEventListener("input", () => { v.afterQuery = v.afterInput.value; v.afterShown = 10; paint(); });
  }
  const found = q ? list.filter((x) => x.hit.name.toLowerCase().includes(q) || x.followers.some((g) => g.name.toLowerCase().includes(q))) : list;
  const rows = found.slice(0, shown).map((x) => {
    const open = v.afterOpen === x.hit.appid, b = x.best;
    const line = h("div.mmn-card.mmn-after", { class: open ? "is-open" : null },
      h("div.mmn-after-head", { tabindex: "0", role: "button", "aria-expanded": open ? "true" : "false",
        onclick: () => { v.afterOpen = open ? null : x.hit.appid; paint(); },
        onkeydown: (e) => { if (e.key === "Enter") { v.afterOpen = open ? null : x.hit.appid; paint(); } } },
      h("div", h("a.mm-link", { href: storeUrl(x.hit.appid), target: "_blank", rel: "noopener", onclick: (e) => e.stopPropagation() }, h("b", x.hit.name)),
        h("span.mm-dim", ` · out ${month(x.hit.day)} · ${num(x.hit.reviews)} reviews · about ${usd(x.hit.rev)}`),
        today != null ? h("div.mm-small", { class: x.hit.upd90 === 0 ? "mmn-quiet" : x.hit.upd90 > 0 ? "mmn-active" : "mm-dim" }, updateWords(x.hit, today)) : null),
      h("p.mmn-words", x.n
        ? `${num(x.n)} similar games came out after it; ${num(x.hits)} earned a hit (${pct(x.rate)}, Steam ${pct(base)}). `
          + (b ? `The best, ${b.name}, made about ${usd(b.rev)}: ${share(b.of)} of it, earn index ${b.earn}. ` : "")
          + (x.medRev != null ? `A typical one made ${usd(x.medRev)} (earn index ${Math.round(x.medEarn)}).` : "")
        : "No similar paid game came out after it yet."),
      x.n && splitWords(x.split, base) ? h("p.mmn-words.mm-small", splitWords(x.split, base)) : null,
      x.closest.length ? h("p.mmn-words", h("b", "Closest to it: "), ...x.closest.flatMap((g, i) => [i ? "; " : "",
        h("a.mm-link", { href: storeUrl(g.appid), target: "_blank", rel: "noopener", onclick: (e) => e.stopPropagation() }, g.name),
        ` (${pct(g.like)} alike, ${month(g.day)}${g.hitQuiet ? `, ${g.hitSince == null ? "the hit had no update yet" : `${ago(g.hitSince)} after the hit's last update`}` : ""}): made ${usd(g.rev)}, ${share(g.of)} of it, earn ${g.earn}${g.earn >= HIT ? ", a hit" : ""}`]), ".") : null,
      x.n ? h("span.mm-small.mm-dim", open ? "Hide the games ▴" : "Show the games ▾") : null),
      open && x.n ? h("div.mm-small", "Sort: ", ...[["made", "most made first"], ["like", "most alike first"]].flatMap(([k, label], i) => [i ? " · " : "",
        (v.afterSort || "made") === k ? h("b", label) : h("button.mmn-linkbtn", { type: "button", onclick: () => { v.afterSort = k; paint(); } }, label)])) : null,
      open && x.n ? h("div.mm-scroll", h("table.mm-table.mmn-table",
        h("thead", h("tr", h("th", "Came after"), h("th.mm-num", "Out"), h("th.mm-num", "Reviews"), h("th.mm-num", { title: "Estimated lifetime net revenue so far" }, "Made"),
          h("th.mm-num", { title: "Its revenue against the breakout hit's" }, "Of the hit"), h("th.mm-num", { title: "Earn index: beat this % of paid games out the same fortnight. 90+ is a hit." }, "Earn"),
          h("th", { title: "Was the breakout hit still updating when this game came out? Quiet: no patch or update post in the 90 days before." }, "Hit then"),
          h("th", { title: "Why it counts as the same kind" }, "Match"))),
        h("tbody", ...(v.afterSort === "like" ? [...x.followers].sort((a, b) => b.like - a.like || (b.rev || 0) - (a.rev || 0)) : x.followers).slice(0, 15).map((g) => h("tr", { class: g.earn >= HIT ? "is-hit" : null },
          h("td", h("a.mm-link", { href: storeUrl(g.appid), target: "_blank", rel: "noopener" }, g.name)),
          h("td.mm-num", `${month(g.day)} (+${Math.round(g.after / 30.4)} mo)`),
          h("td.mm-num", num(g.reviews)), h("td.mm-num", usd(g.rev)), h("td.mm-num", share(g.of)),
          h("td.mm-num", g.earn >= HIT ? h("b", g.earn) : String(g.earn)),
          h("td.mm-small", g.hitQuiet == null ? "–" : g.hitQuiet ? `quiet${g.hitSince != null ? ` ${ago(g.hitSince)}` : ""}` : "updating"),
          h("td.mm-small", g.sameNiche ? "same niche" : `tags ${pct(g.like)} alike`)))))) : null,
      open && x.followers.length > 15 ? h("p.mm-small.mm-dim", `…and ${num(x.followers.length - 15)} more.`) : null);
    return line;
  });
  return h("div",
    h("p.mm-sub", "A breakout game leaves players wanting more of it. These are the biggest indie hits of the last three years, each followed by the paid games of the same kind that came out after it (2 weeks to 2 years later): the same niche, or the same main Steam tags. How well did coming second work?"),
    fRate != null ? h("p.mmn-words", h("b", `Games that came after a breakout hit earned a hit ${pct(fRate)} of the time`), `, against ${pct(base)} for every paid game on Steam (${num(uniq.size)} games).`) : null,
    allSplit.quiet.n + allSplit.active.n ? h("p.mmn-words", h("b", "Did the hit going quiet help? "), splitWords(allSplit, base),
      allSplit.unknown ? h("span.mm-dim", ` (${num(allSplit.unknown)} more not counted: their hit's update history isn't read yet.)`) : null)
      : h("p.mm-small.mm-dim", "Whether each hit kept updating shows here once the collector has read the hits' Steam posts (patch notes and updates)."),
    h("div.mm-filterbar", h("label.mmn-pick", h("b", "Find "), v.afterInput, h("span.mm-small.mm-dim", "a hit, or a game that came after one"))),
    ...rows,
    q && !found.length ? h("p.mm-note", "No breakout hit or game after one matches that name.") : null,
    found.length > shown ? h("button.mm-btn.mm-more", { type: "button", onclick: () => { v.afterShown = shown + 10; paint(); } }, `Show more hits (${num(found.length - shown)} more)`) : null,
    h("p.mm-small.mm-dim", "\"Same kind\" is matched from Steam's player tags and Claude's niche, not from what reviews say: Steam's review feed can't be read from here. Revenue is estimated from reviews and price. A newer game has had less time, so compare the earn index (a percentile among games out the same fortnight), not the money."));
}

export const VIEW_CSS = `
.mkv-merged .mmn-card { background: var(--fb-card); border: 1px solid var(--fb-line); border-radius: 10px; padding: 10px 14px; margin: 8px 0; }
.mkv-merged .mmn-card p { margin: 4px 0; }
.mkv-merged .mmn-words { line-height: 1.5; }
.mkv-merged .mmn-after-head { cursor: pointer; }
.mkv-merged .mmn-linkbtn { appearance: none; border: 0; background: none; padding: 0; font: inherit; color: var(--fb-accent); cursor: pointer; text-decoration: underline; }
.mkv-merged .mmn-after tr.is-hit td { color: var(--fb-positive); }
.mkv-merged .mmn-quiet { color: var(--fb-warning); }
.mkv-merged .mmn-active { color: var(--fb-positive); }
`;
