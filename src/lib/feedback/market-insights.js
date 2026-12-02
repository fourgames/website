// The Market page's "Before and after launch" section (How is Steam doing? tab): five questions a small
// studio asks, from growth.json's insights (server/steamdata/insights.py):
//   1. How long before launch was the game set up on Steam?   (the app id as a clock)
//   2. Does a demo help, and how early?                       (the demo's app id as a clock)
//   3. How much does a Steam sale lift a game?                (the daily history, one sale so far)
//   4. Which extra languages go with doing better?            (matched on price and language count)
//   5. Steam Deck: does the rating matter?                    (rated games only; before and after)
// Each comparison is "matched": made inside groups of games alike in full price and number of languages,
// so a gap isn't just bigger games doing more of everything. Each block says what it can't tell.
//
// Contract: insightsSection(C, d, u) returns one element. C is the dashboard context (C.h), d is
// growth.insights, u = { section, pct, num }.

const GOOD = 0.03;   // a matched gap this big (3 points) is shown as a real difference, in colour

export function insightsSection(C, d, u) {
  const h = C.h, { section, pct } = u;
  const title = "Before and after launch";
  if (!d) return section(title, null, h("p.mm-note", "No numbers yet: they come with the next daily market build."));
  const blocks = [leadBlock, demoBlock, saleBlock, langBlock, deckBlock].map((f) => {
    try { return f(h, d, u); } catch (e) { console.error(e); return null; }
  });
  return section(title, `Paid games of ${d.years[0]}–${d.years.at(-1)}, at least a year old (${u.num(d.games)}). A top earner is in the top 20% of its year by estimated revenue (normal: 20%). `
    + "“Against alike games” compares each group with games of the same price and number of languages, so bigger games doing more of everything doesn't count.", ...blocks);
}

const points = (x) => { const p = Math.round(x * 100); return p === 0 ? "the same" : `${p > 0 ? "+" : "−"}${Math.abs(p)} point${Math.abs(p) === 1 ? "" : "s"}`; };
const tone = (x) => x == null ? null : x >= GOOD ? "is-good" : x <= -GOOD ? "is-avoid" : null;

// Cards: one per group, the share of top earners big, the matched gap under it.
function cards(h, rows, pct, num, base) {
  return h("div.mm-days", ...rows.map((b) => h("div.mm-day", { class: tone(b.gap), title: `${num(b.n)} games` },
    h("div.mm-day-name", b.key),
    h("div.mm-day-pct", b.share == null ? "–" : pct(b.share)),
    h("span.mm-small", "top earners"),
    h("div.mm-small", b.key === base ? "the base" : b.gap == null ? "too few to match" : `${points(b.gap)} against alike games`),
    h("div.mm-small", `${num(b.n)} games`))));
}

function leadBlock(h, d, { pct, num }) {
  const b = d.leadTime?.bands;
  if (!b) return null;
  const first = b.find((x) => x.key === d.leadTime.base) || b[0], last = b.at(-1);
  return h("div.mm-days-wrap",
    h("h3.mm-lw-h", "How long before launch was the game set up on Steam?"),
    h("p.mm-line", `Games set up on Steam ${last.key.toLowerCase()} before launch became top earners ${pct(last.share)} of the time, against ${pct(first.share)} for ${first.key.toLowerCase()}`
      + (last.gap != null ? ` (${points(last.gap)} against alike games).` : ".")),
    cards(h, b, pct, num, first.key),
    h("p.mm-small", "The app id dates when a game was set up only to within a few weeks, so the shortest steps are rough."),
    h("p.mm-weak", h("b", "Mostly says: games that took longer did better. "),
      "Steam doesn't keep when a store page went public, so this uses when the game's Steam app was created (its app id counts up over time), which includes development time. "
      + "It isn't proof that an early page helps. The server now records store pages as they appear, so the real “page up how long” answer comes once those games have been out a year."));
}

function demoBlock(h, d, { pct, num }) {
  const any = d.demos?.any, b = d.demos?.bands;
  if (!any || !b) return null;
  const has = any.find((x) => x.key === "Demo"), early = b.at(-1);
  return h("div.mm-days-wrap",
    h("h3.mm-lw-h", "Does a demo help, and how early?"),
    h("p.mm-line", `Games with a demo: ${pct(has.share)} top earners against ${pct(any[0].share)} without`
      + (has.gap != null ? `, ${points(has.gap)} against alike games. ` : ". ")
      + (early.gap != null ? `A demo set up ${early.key.toLowerCase()} before launch: ${points(early.gap)}.` : "")),
    cards(h, b, pct, num, "No demo"),
    h("p.mm-small", "When the demo was set up comes from its app id, like above. Next Fest isn't recorded per game yet, so it can't be split out. Games with an early demo are often bigger projects too."));
}

const SALE_MID = { "Under 25% off": 0.15, "25–49% off": 0.37, "50–74% off": 0.62, "75% off or more": 0.8 };

function saleBlock(h, d, { num }) {
  const s = d.saleLift;
  if (!s) return h("div.mm-days-wrap", h("h3.mm-lw-h", "How much does a Steam sale lift a game?"),
    h("p.mm-note", "Waiting for the first Steam sale in the daily history."));
  const date = (day) => new Date(day * 86400 * 1000).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
  const x = (v) => v == null ? "–" : `${v.toFixed(1)}×`;
  const rows = s.small.filter((r) => r.key !== "Not on sale");
  const best = rows.filter((r) => r.vsNone != null).reduce((a, r) => (!a || r.vsNone > a.vsNone ? r : a), null);
  const money = (r) => r.vsNone == null ? null : r.vsNone * (1 - SALE_MID[r.key]);
  return h("div.mm-days-wrap",
    h("h3.mm-lw-h", "How much does a Steam sale lift a game?"),
    h("p.mm-weak", h("b", "⚠ One sale so far. "), `The sale of ${date(s.start)} – ${date(s.end)}: reviews a day in the sale week against the week before, for games on sale compared with games not on sale (Steam was busier for everyone). `
      + "Reviews come a while after sales, and one sale is one sale: it fills in with every sale from now on."),
    best ? h("p.mm-line", `Small games (under 500 reviews) at ${best.key} got ${x(best.vsNone)} the reviews a day of games not on sale. But each copy brought in less: roughly ${x(money(best))} the money of selling at full price.`) : null,
    h("table.mm-disc-t",
      h("thead", h("tr", h("th", ""), ...rows.map((r) => h("th", r.key)))),
      h("tbody",
        h("tr", h("th", "Reviews a day, small games"), ...rows.map((r) => h("td", { class: r.vsNone >= 1.2 ? "is-good" : null, title: `${num(r.n)} games` }, x(r.vsNone)))),
        h("tr", h("th", "Money a day, roughly"), ...rows.map((r) => h("td", { class: money(r) != null && money(r) >= 1 ? "is-good" : null }, x(money(r))))),
        h("tr", h("th", "Reviews a day, all games"), ...s.all.filter((r) => r.key !== "Not on sale").map((r) => h("td", { title: `${num(r.n)} games` }, x(r.vsNone)))))),
    h("p.mm-small", "Against games not on sale over the same days (1.0× = no lift). “Money, roughly”: the lift times what's left of the price at that discount, so a sale that doubles reviews at 75% off brings in less than half the money a day: deep sales buy reach (reviews, players, followers) more than money."));
}

function langBlock(h, d, { pct, num }) {
  const L = d.languages?.langs;
  if (!L) return null;
  const good = L.filter((l) => l.gap != null && l.gap >= GOOD).slice(0, 3);
  return h("div.mm-days-wrap",
    h("h3.mm-lw-h", "Which extra languages go with doing better?"),
    h("p.mm-line", good.length ? `Against alike English games without it, these did best: ${good.map((l) => `${l.lang} (${points(l.gap)})`).join(", ")}.` : "No language stands out against alike games."),
    h("table.mm-disc-t.mm-lang-t",
      h("thead", h("tr", h("th", "Language"), h("th", "Games with it"), h("th", "Top earners with"), h("th", "without"), h("th", "Against alike games"))),
      h("tbody", ...L.map((l) => h("tr", h("th", l.lang), h("td", num(l.n)), h("td", pct(l.share)), h("td", pct(l.without)),
        h("td", { class: tone(l.gap) }, l.gap == null ? "–" : points(l.gap)))))),
    h("p.mm-small", "Among games with English. Alike: the same price and the same number of other languages, so “has Japanese” isn't just “has ten languages”. Studios that translate also tend to market more, so a gap is a hint, not a promise."));
}

function deckBlock(h, d, { pct, num }) {
  const st = d.deck?.status, ch = d.deck?.change;
  if (!st) return null;
  return h("div.mm-days-wrap",
    h("h3.mm-lw-h", "Steam Deck: does the rating matter?"),
    h("p.mm-line", "Only games Valve has rated: Valve rates games people already play, so unrated games aren't a fair base and are left out."),
    cards(h, st, pct, num, "Unsupported"),
    h("p.mm-line", h("b", "When a game gets its rating: "), ...(ch || []).map((c, i) => [i ? " · " : "", c.median == null
      ? `${c.key}: collecting (${num(c.n)} games so far, shown from 30)`
      : `${c.key}: ${c.median >= 1 ? "+" : "−"}${Math.abs(Math.round((c.median - 1) * 100))}% reviews a day the week after, against Steam overall (${num(c.n)} games)`]).flat()),
    h("p.mm-small", "Before and after: games out at least 90 days, a week of reviews either side of the rating, between the weekly full review refreshes."));
}
