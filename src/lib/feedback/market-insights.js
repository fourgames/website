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

const GOOD = 0.03;
const SWEET_STEP = 0.15;   // a longer lead time adding less than this many "× as likely" is past the sweet spot   // a matched gap this big (3 points) is shown as a real difference, in colour

let svgEl = null;
export function insightsSection(C, d, u) {
  svgEl = C.svgEl;
  const h = C.h, { section, pct } = u;
  const title = "Before and after launch";
  if (!d) return section(title, null, h("p.mm-note", "No numbers yet: they come with the next daily market build."));
  const blocks = [nthBlock, leadBlock, demoBlock, langBlock, deckBlock].map((f) => {
    try { return f(h, d, u); } catch (e) { console.error(e); return null; }
  });
  return section(title, `Paid games of ${d.years[0]}–${d.years.at(-1)}, at least a year old (${u.num(d.games)}). A top earner is in the top 20% of its year by estimated revenue (normal: 20%). `
    + "“Against alike games” compares each group with games of the same price and number of languages, so bigger games doing more of everything doesn't count.", ...blocks);
}

// The sale lift has only weeks of data, so it sits with the other too-early numbers at the bottom.
export function saleEarly(C, d, u) {
  if (!d) return null;
  try { return saleBlock(C.h, d, u); } catch (e) { console.error(e); return null; }
}

const usd = (n) => n == null ? "–" : n >= 1e6 ? `$${(n / 1e6).toFixed(1)}M` : n >= 1e4 ? `$${Math.round(n / 1e3)}k` : `$${Math.round(n).toLocaleString("en-US")}`;
// "1.4× as likely": the matched gap as a multiple, easier to read than points
const times = (t) => t == null ? null : Math.abs(t - 1) < 0.05 ? "about as likely" : `${t.toFixed(1)}× as likely`;
const points = (x) => { const p = Math.round(x * 100); return p === 0 ? "the same" : `${p > 0 ? "+" : "−"}${Math.abs(p)} point${Math.abs(p) === 1 ? "" : "s"}`; };
const tone = (x) => x == null ? null : x >= GOOD ? "is-good" : x <= -GOOD ? "is-avoid" : null;
const toneT = (t) => t == null ? null : t >= 1.15 ? "is-good" : t <= 0.87 ? "is-avoid" : null;

// Cards: one per group, the share of top earners big, the matched gap under it.
// Cards: the median game's earnings big, the share of top earners, and how much likelier to be a top
// earner than alike games in the base group.
function cards(h, rows, pct, num, base, baseName, star) {
  // ★ on the strongest card with enough games (100+), unless a sweet spot is given
  const ok = rows.filter((b) => b.n >= 100 && b.times != null);
  const top = star ? null : ok.length ? ok.reduce((a, b) => (b.times > a.times ? b : a)) : null;
  return h("div.mm-days", ...rows.map((b) => h("div.mm-day", { class: toneT(b.times), title: `${num(b.n)} games · ${pct(b.share)} top earners` },
    h("div.mm-day-name", b.key === star || b === top ? "★ " + b.key : b.key),
    b.key === star ? h("span.mm-cal-tag.is-good.is-top", "Sweet spot") : null,
    h("div.mm-day-pct", usd(b.median)),
    h("span.mm-small", "median game"),
    h("div.mm-small", `${b.share == null ? "–" : pct(b.share)} top earners`),
    h("div.mm-small", b.key === base ? "the base" : b.times == null ? "too few to match" : `${times(b.times)} as alike games ${baseName}`),
    h("div.mm-small", `${num(b.n)} games`),
    b.same != null ? h("div.mm-small", { title: "What one developer's games here made against that developer's own other games (1.00 = no difference), so who picks this is taken out." },
      `Same developer ×${b.same.toFixed(2)} ±${Math.round(b.samePm * 100)}%`) : null)));
}

function leadBlock(h, d, { pct, num }) {
  const b = d.leadTime?.bands;
  if (!b) return null;
  const first = b.find((x) => x.key === d.leadTime.base) || b[0], last = b.at(-1);
  // The sweet spot: the first step after which the next one adds less than SWEET_STEP (diminishing returns).
  const after = b.slice(b.indexOf(first) + 1).filter((x) => x.times != null);
  const sweet = after.find((x, i) => after[i + 1] && after[i + 1].times - x.times < SWEET_STEP) || null;
  return h("div.mm-days-wrap",
    h("h3.mm-lw-h", "How long before launch was the game set up on Steam?"),
    h("p.mm-line", `The median game set up on Steam ${last.key.toLowerCase()} before launch earned ${usd(last.median)}, against ${usd(first.median)} for ${first.key.toLowerCase()}`
      + (last.times != null ? `, and was ${times(last.times)} to be a top earner as an alike game.` : ".")),
    sweet ? h("p.mm-line", h("b", `★ Sweet spot: ${sweet.key.toLowerCase()}. `),
      `${sweet.times.toFixed(1)}× as likely to be a top earner as 1–3 months. Waiting longer adds little: ${Math.max(...after.map((x) => x.times)).toFixed(1)}× at most, however long.`) : null,
    cards(h, b, pct, num, first.key, `set up ${first.key.toLowerCase()} before`, sweet?.key),
    h("p.mm-small", "The app id dates when a game was set up only to within a few weeks, so the shortest steps are rough."),
    h("p.mm-weak", h("b", "Mostly says: games that took longer did better. "),
      "Steam doesn't keep when a store page went public, so this uses when the game's Steam app was created (its app id counts up over time), which includes development time. "
      + "It isn't proof that an early page helps. The server now records store pages as they appear, so the real “page up how long” answer comes once those games have been out a year."));
}

// Which of its developer's games it was: does it get better with each release? Plus how many games
// developers release at all (most stop after one).
function nthBlock(h, d, { pct, num }) {
  const r = d.releaseNumber;
  if (!r?.bands) return null;
  const b = r.bands, first = b[0];
  const ok = b.filter((x) => x.n >= 100 && x.times != null);
  const peak = ok.length ? ok.reduce((a, x) => (x.times > a.times ? x : a)) : null;
  const one = r.sizes[0], four = r.sizes.filter((s, i) => i >= 3).reduce((a, s) => a + s.devs, 0);
  const k1 = r.kept?.[0];
  const ord = (k) => /^\d+$/.test(k) ? k + (["th", "st", "nd", "rd"][(k % 100 > 10 && k % 100 < 14) ? 0 : Math.min(+k % 10, 4) % 4] || "th") + " game" : k + " games";
  return h("div.mm-days-wrap",
    h("h3.mm-lw-h", "Do developers get better with each game?"),
    peak ? h("p.mm-line", h("b", `Yes, up to a point: the ${ord(peak.key)} did best. `),
      `${times(peak.times)} to be a top earner as an alike 1st game, and the median game made ${usd(peak.median)} against ${usd(first.median)} for a 1st game. `
      + "After about ten games it drops again: those are mostly studios putting out many quick games.") : null,
    h("p.mm-line", `${pct(one.share)} of the ${num(r.developers)} developers on Steam released only one game. ${num(four)} (${pct(four / r.developers)}) got to four or more.`
      + (k1?.next != null ? ` After a 1st game, ${pct(k1.next)} made a 2nd; once past the 3rd, most keep going.` : "")),
    nthTowers(h, b, peak, pct, num, ord),
    h("div.mm-legend",
      h("span", h("i.mm-key", { style: "background:var(--sw-3)" }), "1.15× or more as likely to be a top earner as an alike 1st game"),
      h("span", h("i.mm-key", { style: "background:var(--fb-muted)" }), "About the same"),
      h("span", h("i.mm-key", { style: "background:var(--fb-negative)" }), "Less likely (0.87× or less)"),
      h("span", "Bar height: median game's estimated revenue · ★ best with 100+ games")),
    h("h4.mm-disc-h", "How many games do developers release?"),
    devTowers(h, r.sizes, pct, num),
    r.sizes[0].medianEarned != null ? h("div.mm-scroll", h("table.mm-disc-t",
      h("thead", h("tr", h("th", "Games released"), h("th", "Median developer earned"), h("th", "Average"), h("th", "Biggest earners"))),
      h("tbody", ...r.sizes.map((s) => h("tr", h("th", s.key),
        h("td", usd(s.medianEarned)), h("td", usd(s.meanEarned)), h("td.mm-small", (s.top || []).join(", "))))))) : null,
    r.sizes[0].medianEarned != null ? h("p.mm-small", "Estimated revenue of all of a developer's games together (gross, before Steam's cut). The median is the typical developer; the average is pulled up by a few giants, named on the right.") : null,
    r.kept ? keptTowers(h, r.kept, pct, num) : null,
    h("p.mm-small", "Counted per developer (the first one listed), all its released games in order, free ones too. "
      + "Developers who reached their 4th game are partly the ones whose first games went well enough to keep going, so this mixes learning with who stays."));
}

// Towers: one per game number, height = the median game's money, colour = × against alike 1st games.
function nthTowers(h, rows, peak, pct, num, ord) {
  const W = 760, H = 230, M = { top: 30, right: 8, bottom: 34, left: 8 };
  const max = Math.max(...rows.map((r) => r.median || 0)) * 1.15 || 1;
  const n = rows.length, step = (W - M.left - M.right) / n;
  const y = (v) => H - M.bottom - (v / max) * (H - M.top - M.bottom);
  const svg = svgEl("svg", { viewBox: `0 0 ${W} ${H}`, class: "mm-svg", role: "img", "aria-label": "Median game revenue by which of its developer's games it was" });
  const text = (a, t) => { const e = svgEl("text", a); e.textContent = t; svg.append(e); return e; };
  text({ x: M.left, y: 12, class: "mm-axis mm-axis-title" }, "Median game, by which of the developer's games it was");
  svg.append(svgEl("line", { x1: M.left, x2: W - M.right, y1: H - M.bottom, y2: H - M.bottom, class: "mm-base" }));
  rows.forEach((r, i) => {
    const cx = M.left + (i + 0.5) * step, v = r.median || 0;
    const fill = r.times == null ? "var(--fb-muted)" : r.times >= 1.15 ? "var(--sw-3)" : r.times <= 0.87 ? "var(--fb-negative)" : "var(--fb-muted)";
    const rect = svgEl("rect", { x: cx - step * 0.36, width: step * 0.72, y: y(v), height: H - M.bottom - y(v), rx: 2, fill, opacity: r.n < 100 ? 0.4 : 0.85 });
    const t = svgEl("title");
    t.textContent = `${ord(r.key)}: median ${usd(r.median)}, ${pct(r.share)} top earners, ${i ? (times(r.times) || "–") + " as an alike 1st game" : "the base"} · ${num(r.n)} games`;
    rect.append(t); svg.append(rect);
    text({ x: cx, y: y(v) - 5, "text-anchor": "middle", class: "mm-axis" }, (r === peak ? "★ " : "") + usd(r.median));
    text({ x: cx, y: H - M.bottom + 14, "text-anchor": "middle", class: "mm-axis" }, r.key);
    text({ x: cx, y: H - M.bottom + 27, "text-anchor": "middle", class: "mm-axis" }, pct(r.share));
  });
  return h("div.mm-chart", svg, h("p.mm-small.mm-tight", "Under each tower: the game number, then the share of top earners. Faded: under 100 games."));
}

// Towers: how many developers released 1, 2, 3... games.
function devTowers(h, sizes, pct, num) {
  const W = 760, H = 210, M = { top: 30, right: 8, bottom: 36, left: 8 };
  const max = Math.max(...sizes.map((s) => s.devs)) * 1.15 || 1;
  const n = sizes.length, step = (W - M.left - M.right) / n;
  const y = (v) => H - M.bottom - (v / max) * (H - M.top - M.bottom);
  const svg = svgEl("svg", { viewBox: `0 0 ${W} ${H}`, class: "mm-svg", role: "img", "aria-label": "Developers by how many games they released" });
  const text = (a, t) => { const e = svgEl("text", a); e.textContent = t; svg.append(e); return e; };
  text({ x: M.left, y: 12, class: "mm-axis mm-axis-title" }, "Share of all developers, by how many games they released (count under each)");
  svg.append(svgEl("line", { x1: M.left, x2: W - M.right, y1: H - M.bottom, y2: H - M.bottom, class: "mm-base" }));
  sizes.forEach((s, i) => {
    const cx = M.left + (i + 0.5) * step;
    const rect = svgEl("rect", { x: cx - step * 0.3, width: step * 0.6, y: y(s.devs), height: H - M.bottom - y(s.devs), rx: 2, fill: i ? "var(--sw-1)" : "var(--fb-muted)", opacity: 0.85 });
    const t = svgEl("title"); t.textContent = `${s.key}: ${num(s.devs)} developers`; rect.append(t); svg.append(rect);
    const sh = s.share * 100;
    text({ x: cx, y: y(s.devs) - 5, "text-anchor": "middle", class: "mm-axis" }, `${sh >= 1 ? Math.round(sh) : sh.toFixed(1)}%`);
    text({ x: cx, y: H - 20, "text-anchor": "middle", class: "mm-axis" }, s.key.replace(" games", "").replace(" game", "").replace(" or more", "+"));
    text({ x: cx, y: H - 6, "text-anchor": "middle", class: "mm-axis" }, s.devs >= 1e4 ? `${Math.round(s.devs / 1e3)}k` : num(s.devs));
  });
  return h("div.mm-chart", svg);
}

// Towers: of developers who released a k-th game (over a year ago), the share who made a (k+1)-th.
function keptTowers(h, kept, pct, num) {
  const W = 760, H = 190, M = { top: 30, right: 8, bottom: 22, left: 8 };
  const n = kept.length, step = (W - M.left - M.right) / n;
  const y = (v) => H - M.bottom - v * (H - M.top - M.bottom);
  const svg = svgEl("svg", { viewBox: `0 0 ${W} ${H}`, class: "mm-svg", role: "img", "aria-label": "Share of developers who made another game after each game" });
  const text = (a, t) => { const e = svgEl("text", a); e.textContent = t; svg.append(e); return e; };
  text({ x: M.left, y: 12, class: "mm-axis mm-axis-title" }, "Made another game after their…");
  [0.5, 1].forEach((v) => svg.append(svgEl("line", { x1: M.left, x2: W - M.right, y1: y(v), y2: y(v), class: "mm-grid" })));
  svg.append(svgEl("line", { x1: M.left, x2: W - M.right, y1: H - M.bottom, y2: H - M.bottom, class: "mm-base" }));
  kept.forEach((k, i) => {
    if (k.next == null) return;
    const cx = M.left + (i + 0.5) * step;
    const fill = k.next >= 0.6 ? "var(--sw-3)" : k.next < 0.35 ? "var(--fb-negative)" : "var(--fb-muted)";
    const rect = svgEl("rect", { x: cx - step * 0.3, width: step * 0.6, y: y(k.next), height: H - M.bottom - y(k.next), rx: 2, fill, opacity: k.devs < 100 ? 0.4 : 0.85 });
    const t = svgEl("title"); t.textContent = `After game ${k.k}: ${pct(k.next)} of ${num(k.devs)} developers made another`; rect.append(t); svg.append(rect);
    text({ x: cx, y: y(k.next) - 5, "text-anchor": "middle", class: "mm-axis" }, pct(k.next));
    text({ x: cx, y: H - 6, "text-anchor": "middle", class: "mm-axis" }, ["1st", "2nd", "3rd"][i] || `${k.k}th`);
  });
  return h("div.mm-chart", svg, h("p.mm-small.mm-tight", "Red: most quit there (under 35% went on). Green: most kept going (60%+). Only developers whose game came out over a year ago, so they had time to make the next one."));
}

function demoBlock(h, d, { pct, num }) {
  const any = d.demos?.any, b = d.demos?.bands;
  if (!any || !b) return null;
  const none = b[0], soon = b[1], early = b.at(-1);
  // The first step out from launch from which a demo clearly helps (1.15x or more against no demo).
  const from = b.slice(1).find((x, i, arr) => x.times != null && arr.slice(i).every((y) => y.times == null || y.times >= 1.15)) || null;
  const answer = !from ? "Not clearly: games with a demo did about as well as alike games without one."
    : `Yes, if it's out ${from.key.replace(" before", "").toLowerCase()} before launch or earlier: ${times(from.times)} to be a top earner as an alike game without one, up to ${times(Math.max(...b.slice(1).map((x) => x.times || 0)))}.`
      + (soon.times != null && soon.times < 0.95 ? ` A demo out ${soon.key.replace(" before", "").toLowerCase()} before launch did worse than none (${soon.times.toFixed(1)}×).` : "");
  // Sweet spot: the first step out from launch that gets within 0.05× of the best; earlier adds nothing.
  const timed = b.slice(1).filter((x) => x.times != null && x.n >= 100);
  const top = timed.length ? Math.max(...timed.map((x) => x.times)) : null;
  const sweet = from && top != null ? timed.find((x) => x.times >= top - 0.05) : null;
  return h("div.mm-days-wrap",
    h("h3.mm-lw-h", "Does a demo help?"),
    h("p.mm-line", h("b", answer.split(": ")[0] + ": "), answer.split(": ").slice(1).join(": ")),
    sweet ? h("p.mm-line", h("b", `★ Sweet spot: ${sweet.key.replace(" before", "").toLowerCase()} before launch. `),
      `${times(sweet.times)} to be a top earner as an alike game without a demo. Earlier adds nothing more.`) : null,
    h("p.mm-line", `Median game: ${usd(early.median)} with a demo out ${early.key.toLowerCase()} before launch, ${usd(none.median)} with no demo.`),
    cards(h, b, pct, num, "No demo", "with no demo", sweet?.key),
    h("p.mm-small", "When the demo was set up comes from its app id, like above (to within a few weeks), which can be earlier than the demo went public. Next Fest isn't recorded per game yet, so it can't be split out. Games with an early demo are often bigger projects too."));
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
  // green: a real lift (1.2× or more), red: clearly below no sale (0.75× or less), grey between
  const lift = (v) => v == null ? null : v >= 1.2 ? "is-good" : v <= 0.75 ? "is-avoid" : null;
  return h("div.mm-days-wrap",
    h("h3.mm-lw-h", "How much does a Steam sale lift a game?"),
    h("p.mm-weak", h("b", "⚠ One sale so far. "), `The sale of ${date(s.start)} – ${date(s.end)}: reviews a day in the sale week against the week before, for games on sale compared with games not on sale (Steam was busier for everyone). `
      + "Reviews come a while after sales, and one sale is one sale: it fills in with every sale from now on."),
    best ? h("p.mm-line", `Small games (under 500 reviews) at ${best.key} got ${x(best.vsNone)} the reviews a day of games not on sale. But each copy brought in less: roughly ${x(money(best))} the money of selling at full price.`) : null,
    h("table.mm-disc-t",
      h("thead", h("tr", h("th", ""), ...rows.map((r) => h("th", r.key)))),
      h("tbody",
        h("tr", h("th", "Reviews a day, small games"), ...rows.map((r) => h("td", { class: lift(r.vsNone), title: `${num(r.n)} games` }, (r === best ? "★ " : "") + x(r.vsNone)))),
        h("tr", h("th", "Money a day, roughly"), ...rows.map((r) => h("td", { class: lift(money(r)) }, x(money(r))))),
        h("tr", h("th", "Reviews a day, all games"), ...s.all.filter((r) => r.key !== "Not on sale").map((r) => h("td", { title: `${num(r.n)} games` }, x(r.vsNone)))))),
    h("p.mm-small", "Against games not on sale over the same days (1.0× = no lift). “Money, roughly”: the lift times what's left of the price at that discount, so a sale that doubles reviews at 75% off brings in less than half the money a day: deep sales buy reach (reviews, players, followers) more than money."));
}

function langBlock(h, d, { pct, num }) {
  const L = d.languages?.langs;
  if (!L) return null;
  const good = L.filter((l) => l.gap != null && l.gap >= GOOD).slice(0, 3);
  return h("div.mm-days-wrap",
    h("h3.mm-lw-h", "Which extra languages go with doing better?"),
    h("p.mm-line", good.length ? `The best picks: ${good.map((l) => `${l.lang} (${times(l.times)})`).join(", ")} to be a top earner as alike games that picked other languages instead.` : "No language stands out against alike games."),
    h("table.mm-disc-t.mm-lang-t",
      h("thead", h("tr", h("th", "Language"), h("th", "Games with it"), h("th", "Median game with"), h("th", "without"), h("th", "As a pick"))),
      h("tbody", ...L.map((l) => h("tr", h("th", l.lang), h("td", num(l.n)), h("td", usd(l.median)), h("td", usd(l.medianWithout)),
        h("td", { class: toneT(l.times) }, l.times == null ? "–" : (l === L[0] ? "★ " : "") + times(l.times)))))),
    h("p.mm-small", "Among games with English. “As a pick” compares games with the same price and the same number of languages, so a game with this language is one that chose it instead of another. "
      + "Below 1.0× doesn't mean the language loses players: it was a weaker pick than the bigger ones (a game with Italian among three languages usually skipped Chinese). Studios that translate also tend to market more, so it's a hint, not a promise."));
}

function deckBlock(h, d, { pct, num }) {
  const st = d.deck?.status, ch = d.deck?.change;
  if (!st) return null;
  return h("div.mm-days-wrap",
    h("h3.mm-lw-h", "Steam Deck: does the rating matter?"),
    h("p.mm-line", "Only games Valve has rated: Valve rates games people already play, so unrated games aren't a fair base and are left out."),
    cards(h, st, pct, num, "Unsupported", "rated Unsupported"),
    h("p.mm-weak", h("b", "Mostly successful games doing what successful games do. "), "Games that sell get rated and polished for the Deck; a small gain here doesn't show the badge itself sells copies. The before-and-after below will tell, once enough games have changed rating."),
    h("p.mm-line", h("b", "When a game gets its rating: "), ...(ch || []).map((c, i) => [i ? " · " : "", c.median == null
      ? `${c.key}: collecting (${num(c.n)} games so far, shown from 30)`
      : `${c.key}: ${c.median >= 1 ? "+" : "−"}${Math.abs(Math.round((c.median - 1) * 100))}% reviews a day the week after, against Steam overall (${num(c.n)} games)`]).flat()),
    h("p.mm-small", "Before and after: games out at least 90 days, a week of reviews either side of the rating, between the weekly full review refreshes."));
}
