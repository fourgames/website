// Market's "My game" plan: pick a game of ours, or describe one, and see its chance, price, tags, release time and rivals.
// Everything hangs on one niche (Claude's, market-niches.js), so the price and tags are read from the games really like it.
// The numbers are in market-mygame-numbers.js.
//
// myGameView(ctx, files, redraw) returns one element. files: the market files, plus when: { day, time, good, avoid } or null
// and calendar(): opens "How is Steam doing?".

import { nicheMarket } from "./market-niches.js";
import { trustOf } from "./market-niche-gaps.js";
import { ownGames, unpackPool, lookalikes } from "./market-tags.js";
import { HIT, ENOUGH, FULL, company, findNiches, nichePrices, nicheTags } from "./market-mygame-numbers.js";

const BROAD = ["Indie", "Singleplayer", "Casual", "Free to Play", "Early Access"];
const usd = (n) => n == null ? "–" : n >= 1e6 ? `$${+(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `$${Math.round(n / 1e3)}k` : `$${Math.round(n)}`;
const money = (cents) => cents == null ? "–" : `$${(cents / 100).toFixed(2)}`;
const pct = (x) => x == null ? "–" : `${Math.round(x * 100)}%`;
const num = (n) => Math.round(n).toLocaleString("en-US");

// --- The shared parts ----------------------------------------------------------------------------

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const short = (g) => g.name.split(":")[0];
const S = { id: null, own: null, q: "" };

const block = (h, title, answer, ...kids) => h("section.lk-block", h("h3", title), answer ? h("p.lk-answer", answer) : null, ...kids);

// One column per price band, its games stacked as pictures, hits first and framed.
function prices(x, r) {
  const { h, m } = x, set = x.company(r), borrowed = set.length - r.games.length, p = nichePrices(set), mine = x.own?.price > 0 ? x.own.price : null;
  if (p.n < 3) return block(h, "What to charge", "Too few games with a price here to say.");
  const best = p.bands.filter((b) => b.games.length >= 4).sort((a, b) => b.hits / b.games.length - a.hits / a.games.length)[0];
  return block(h, "What to charge", null,
    h("div.lk-tiles", h("div.lk-tile.is-good", h("span", "Hits charge"), h("b", p.hit == null ? "Too few hits" : money(p.hit))), h("div.lk-tile", h("span", "The others charge"), h("b", money(p.other))),
      mine ? h("div.lk-tile.is-mine", h("span", "You charge"), h("b", money(mine))) : null,
      h("div.lk-tile", h("span", "Trust in this"), h("b", ["Low", "Medium", "High"][p.level - 1]), m.trust([0, 10, 30][p.level - 1]), h("small", `${num(p.hits)} ${p.hits === 1 ? "hit" : "hits"} in ${num(p.n)} games`))),
    h("div.lk-ladder", ...p.bands.map((b) => { const own = mine != null && mine >= b.from && mine < b.to;
      return h("div.lk-band", { class: `${b === best && b.hits ? "is-best" : ""}${own ? " is-mine" : ""}` }, h("h4", b.name), own ? h("em", "Your price") : null,
        h("p", b.games.length ? [h("b", num(b.hits)), ` of ${num(b.games.length)} were hits`] : "No games"),
        h("i.lk-bar", { "aria-hidden": "true" }, h("i", { style: `width:${b.games.length ? b.hits / b.games.length * 100 : 0}%` })),
        h("div.lk-stack", ...b.games.slice(0, 12).map((g) => m.cover(g)))); })),
    h("p.lk-small", `${borrowed ? `This niche has only ${num(r.games.length)}, so ${num(borrowed)} similar games are counted too. ` : ""}Bigger games charge more and sell more, so a higher price alone won't make a hit.`), x.files.open ? h("button.mm-btn", { type: "button", onclick: () => x.files.open("price") }, "Price it in detail") : null);
}

// The hits' tags in the order to put them; with a game of ours, which ones it has.
function tags(x, r) {
  const { h } = x, every = nicheTags(x.company(r), x.broad), list = every.slice(0, 12), mine = x.own ? new Set(x.own.tags) : null;
  if (list.length < 3) return null;
  const name = (t) => (x.tagNames[t] || `tag ${t}`).trim(), missing = mine ? list.slice(0, 8).filter((t) => !mine.has(t.tag)) : [];
  const odd = mine ? x.own.tags.filter((t) => !x.broad.has(t) && !every.some((y) => y.tag === t)) : [];
  return block(h, "Which tags to use", null,
    h("div.lk-tags", ...list.map((t, i) => h("div.lk-tag", { class: mine ? mine.has(t.tag) ? "is-have" : "is-miss" : null },
      h("span.lk-n", String(i + 1)), h("b", name(t.tag)), h("i.lk-bar", { "aria-hidden": "true" }, h("i", { style: `width:${t.hits / t.of * 100}%` })), h("small", `${num(t.hits)} of ${num(t.of)} ${t.fromHits ? "hits" : "games"}`),
      mine ? h("em", mine.has(t.tag) ? "You have it" : "Add if true") : null))),
    mine ? h("p.lk-small", missing.length ? `${short(x.own)} misses ${num(missing.length)} of the top 8.` : `${short(x.own)} has all of the top 8.`, odd.length ? ` Tags no hit here uses: ${odd.slice(0, 5).map(name).join(", ")}.` : "")
      : h("p.lk-small", "In the order the hits have them. The first five matter most to Steam."),
    x.files.open ? h("button.mm-btn", { type: "button", onclick: () => x.files.open("tags") }, "Check every tag") : null);
}

// The first choice that goes with clearly more: "6–12 months" gives "6 months".
const enough = (list) => { const b = list.find((r) => r.same >= 1.1); return b ? b.key.replace(/[–-]\d+/, "").replace(/ (before|or more).*$/, "") : null; };
const bands = (list) => (list || []).filter((r) => r.same != null && r.n >= 100);

// A niche as four pictures and its chance. on: it's the picked one.
function poster(x, r, note = null) {
  const { h, m } = x, seen = [...r.games, ...r.near].slice(0, 4), up = r.chance >= m.base * 1.4;
  return h("button.lk-poster", { type: "button", "aria-pressed": String(S.id === r.id), onclick: () => x.pick(r) },
    h("span.lk-collage", { class: seen.length < 4 ? "is-one" : null, "aria-hidden": "true" }, ...(seen.length < 4 ? seen.slice(0, 1) : seen).map((g) => art(x, g))),
    h("b", r.name), h("span.lk-chance", { class: up ? "is-good" : r.chance < m.base ? "is-bad" : null }, `${pct(r.chance)} chance`), h("small", note || `${num(r.hits)} of ${num(r.n)} were hits`));
}
const art = (x, g) => x.h("img", { src: `https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/${g.appid}/${x.files.games?.art?.[g.appid] || "header.jpg"}`, alt: "", loading: "lazy", decoding: "async", onerror: (e) => e.currentTarget.remove() });

function search(x, placeholder) {
  const { h } = x, found = S.q.trim().length >= 3 ? findNiches(x.m.rows, S.q) : [];
  const input = h("input.lk-search", { type: "search", "data-key": "lk-q", value: S.q, placeholder, "aria-label": placeholder, oninput: (e) => { S.q = e.target.value; x.keep(e.target); } });
  return h("div", input, S.q.trim().length >= 3 ? found.length ? h("div.lk-posters", ...found.map((r) => poster(x, r))) : h("p.lk-small", "Nothing like that yet. Try other words.") : null);
}

// Our games as pictures.
function mine(x) {
  const { h } = x;
  return h("div.lk-owns", ...x.owns.map((g) => h("button.lk-own", { type: "button", "aria-pressed": String(S.own === g.appid), onclick: () => x.pickOwn(g) }, h("span.lk-pic", { "aria-hidden": "true" }, h("i", g.name), x.ctx.capsule?.(g.appid) ? h("img", { src: x.ctx.capsule(g.appid), alt: "" }) : art(x, g)), h("b", g.name), h("small", x.nicheOf(g)?.name || "No niche yet"))));
}


const head = (h, id, title, sub) => h("header.lk-head", { id }, h("h2", title), sub ? h("p", sub) : null);

// Hits with nothing else like them that share the most tags with your game.
function alike(x) {
  if (!x.own) return null;
  const { h, m } = x, has = new Set(x.own.tags.filter((t) => !x.broad.has(t)));
  const list = m.groups.alone.map((r) => [r, r.games[0].allTags.filter((t) => has.has(t)).length]).filter(([, n]) => n >= 3).sort((a, b) => b[1] - a[1] || b[0].games[0].day - a[0].games[0].day).slice(0, 8);
  return list.length ? h("section.lk-block", h("h3", "One of a kind hits closest to yours"), h("div.mng", h("div.mng-near-row", ...list.map(([r]) => m.game(r.games[0], r.name))))) : null;
}

function myGame(x) {
  const { h, m, r, own } = x, p = r ? nichePrices(x.company(r)) : null, w = x.files.when;
  const lead = enough(bands(x.files.growth?.insights?.leadTime?.bands)) || "–";
  const step = (n, label, big, note, cls = null) => h("div.lk-step", { class: cls }, h("span", label), h("b", big), h("small", note));
  return [head(h, "lk-top", "What are you making?"), mine(x), h("p.lk-or", "or something new"), search(x, "Describe your idea: a cozy shop where you repair old radios"),
    !r ? [head(h, "lk-pick", "Need an idea?", "The niches with the best chance right now"), h("div.lk-posters", ...m.groups.chance.slice(0, 8).map((y) => poster(x, y)))]
      : [head(h, "lk-pick", own ? own.name : r.name, own ? `Compared with: ${r.name}` : null),
        h("div.lk-steps", step(1, "Chance of a hit", pct(r.chance), `average ${pct(m.base)}`, r.chance >= m.base * 1.4 ? "is-good" : r.chance < m.base ? "is-bad" : null), step(2, "Trust in this", trustOf(r.n)[2], `${num(r.n)} ${r.n === 1 ? "game" : "games"} to go by`),
          step(3, "Charge", money(p.hit ?? p.other), p.hit == null ? "what most here charge, few hits" : "what hits here charge"), step(4, "Best time to release", w?.day ? `${w.day}${w.time ? ` ${w.time}` : ""}` : "–", w?.avoid.length ? `not in ${w.avoid.join(", ")}` : "your time"), step(5, "On Steam", lead, "or more before release")),
        prices(x, r), tags(x, r), w ? h("section.lk-block", h("h3", "When to release"), h("div.lk-months", ...MONTHS.map((n) => h("span", { class: w.good.includes(n) ? "is-good" : w.avoid.includes(n) ? "is-bad" : null }, h("b", n), h("small", w.good.includes(n) ? "Good" : w.avoid.includes(n) ? "Weak" : "Normal")))),
          h("p.lk-small", "It only helps a little. ", h("button.mm-btn", { type: "button", onclick: x.files.calendar }, "See every day and hour"))) : null, alike(x), h("section.lk-block", h("h3", "Who you're up against"), m.card(r))]].flat();
}

// --- Putting it together -------------------------------------------------------------------------

let pools = null;
export function myGameView(ctx, files, redraw) {
  const h = ctx.h, m = nicheMarket(ctx, files, redraw), tagNames = files.overview?.tags || {};
  css();
  if (!pools || pools.games !== files.games) {
    const pool = unpackPool(files), ids = new Set((ctx.ownGames ? ctx.ownGames() : []).map((g) => Number(g.appId)));
    const own = ownGames(pool); for (const id of ids) { const g = pool.get(id); if (g && !own.includes(g)) own.push(g); }
    pools = { games: files.games, pool, by: new Map(m.d.all.map((g) => [g.appid, g])), kin: new Map(), own, niche: new Map([...m.d.all, ...m.d.soon].filter((g) => g.niche?.length).map((g) => [g.appid, g.niche])),
      broad: new Set(Object.entries(tagNames).filter(([, n]) => BROAD.includes(n.trim())).map(([t]) => Number(t))) };
  }
  const draw = redraw;
  let timer = S.timer;
  const today = files.overview?.today ?? Math.floor(Date.now() / 86400000);
  const x = { ctx, h, m, files, tagNames, draw, today, owns: pools.own, broad: pools.broad,
    nicheOf: (g) => (pools.niche.get(g.appid) || []).map((id) => m.row(id)).find(Boolean) || findNiches(m.rows, `${g.name} ${g.tags.slice(0, 5).map((t) => tagNames[t] || "").join(" ")}`, 1)[0] || null,
    keep: (el) => { clearTimeout(timer); timer = S.timer = setTimeout(() => { const at = el.selectionStart; draw(); const to = document.querySelector("[data-key=lk-q]"); if (to) { to.focus({ preventScroll: true }); try { to.setSelectionRange(at, at); } catch {} } }, 250); },
    pick: (r, jump = false) => { S.id = r.id; S.own = null; draw(); if (jump) document.getElementById("lk-pick")?.scrollIntoView({ behavior: "smooth", block: "start" }); },
    pickOwn: (g) => { S.own = g.appid; S.id = x.nicheOf(g)?.id ?? null; draw(); },
    company: (r) => { const own = x.own, key = `${r.id}:${own?.appid || ""}`;
      if (!pools.kin.has(key)) pools.kin.set(key, company(r, r.games.length + r.near.length < FULL && r.games.length < ENOUGH ? lookalikes(own?.tags || r.games[0].allTags, pools.pool, { today: today - 14, exclude: own?.appid, skip: pools.broad, k: FULL }).map((g) => pools.by.get(g.appid)).filter((g) => g?.earn != null) : []));
      return pools.kin.get(key); } };
  x.own = x.owns.find((g) => g.appid === S.own) || null;
  x.r = S.id == null ? null : m.row(S.id);
  m.mine(x.own);
  return h("div.lk", ...myGame(x));
}

const CSS = `
.lk { --mng-hit: #0b8a5c; color: var(--fb-ink); }
@media (prefers-color-scheme: dark) { .lk { --mng-hit: #5cc894; } }
.lk h2, .lk h3, .lk h4, .lk p { margin: 0; }
.lk-head { margin: 38px 0 14px; scroll-margin-top: 64px; }
.lk-head h2 { font-size: 1.6rem; line-height: 1.2; color: var(--fb-title); }
.lk-head p { color: var(--fb-ink-2); margin-top: 4px; }
.lk-small { color: var(--fb-ink-2); font-size: 0.85rem; }
.lk .lk-small { margin-top: 12px; }
.lk-block > .mm-btn { margin-top: 12px; }
.lk-block { background: var(--fb-card); border: 1px solid var(--fb-line); border-radius: 14px; padding: 20px; margin: 0 0 14px; min-width: 0; }
.lk-block > h3 { font-size: 1.25rem; color: var(--fb-title); margin: 0 0 14px; }
.lk-block > .mng > .mng-card { border: 0; padding: 0; margin: 0; }
.lk-pic { position: relative; display: block; aspect-ratio: 460 / 215; border-radius: 8px; overflow: hidden; background: var(--fb-line); }
.lk-pic img { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; display: block; }
.lk-pic i { position: absolute; inset: 0; display: grid; place-items: center; padding: 8px; font-style: normal; font-size: 0.8rem; text-align: center; color: var(--fb-ink-2); }
.lk-bar { display: block; height: 8px; border-radius: 4px; background: var(--fb-line); overflow: hidden; }
.lk-bar > i { display: block; height: 100%; border-radius: 4px; background: var(--mng-hit); }
.lk-nows { display: grid; grid-template-columns: repeat(auto-fit, minmax(165px, 1fr)); gap: 12px; }
.lk button.lk-poster, .lk button.lk-own { appearance: none; font: inherit; color: inherit; text-align: left; background: var(--fb-card); border: 1px solid var(--fb-line); border-radius: 12px; padding: 10px; display: flex; flex-direction: column; min-width: 0; cursor: pointer; }
.lk button.lk-poster:hover, .lk button.lk-own:hover { border-color: var(--fb-ink-2); }
.lk-poster small, .lk-own small { color: var(--fb-ink-2); font-size: 0.82rem; }
.lk-posters { display: grid; grid-template-columns: repeat(auto-fill, minmax(205px, 1fr)); gap: 12px; margin: 12px 0; }
.lk-collage { display: grid; grid-template-columns: 1fr 1fr; gap: 3px; border-radius: 8px; overflow: hidden; aspect-ratio: 460 / 215; background: var(--fb-line); }
.lk-collage.is-one { grid-template-columns: 1fr; }
.lk-collage img { width: 100%; height: 100%; min-height: 0; object-fit: cover; display: block; }
.lk-poster > b { margin: 9px 0 3px; line-height: 1.25; color: var(--fb-title); flex: 1; }
.lk-chance { font-size: 1.2rem; font-weight: 700; color: var(--fb-title); }
.lk-chance.is-good { color: var(--mng-hit); } .lk-chance.is-bad { color: var(--fb-negative); }
.lk button[aria-pressed="true"].lk-poster, .lk button[aria-pressed="true"].lk-own { border-color: var(--fb-accent); box-shadow: 0 0 0 2px var(--fb-accent); }
.lk-tiles, .lk-steps { display: grid; grid-template-columns: repeat(auto-fit, minmax(140px, 1fr)); gap: 10px; margin: 0 0 16px; }
.lk-tile, .lk-step { display: flex; flex-direction: column; background: var(--fb-hover); border-radius: 10px; padding: 12px 14px; min-width: 0; }
.lk-tile span:first-child, .lk-step span, .lk-tile small, .lk-step small { color: var(--fb-ink-2); font-size: 0.84rem; }
.lk-tile > b { font-size: 1.5rem; line-height: 1.3; color: var(--fb-title); }
.lk-step { background: var(--fb-card); border: 1px solid var(--fb-line); }
.lk-step > b { font-size: 1.6rem; line-height: 1.25; margin: 2px 0; color: var(--fb-title); }
.lk-tile.is-good > b, .lk-step.is-good > b { color: var(--mng-hit); } .lk-tile.is-bad > b, .lk-step.is-bad > b { color: var(--fb-negative); } .lk-tile.is-mine > b { color: var(--fb-accent); }
.lk-ladder { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 10px; }
.lk-band { border: 1px solid var(--fb-line); border-radius: 10px; padding: 12px; min-width: 0; }
.lk-band.is-best { border-color: var(--mng-hit); } .lk-band.is-mine { box-shadow: 0 0 0 2px var(--fb-accent); }
.lk-band h4 { color: var(--fb-title); font-size: 1rem; } .lk-band p { color: var(--fb-ink-2); font-size: 0.86rem; margin: 3px 0 7px; } .lk-band p b { color: var(--mng-hit); font-size: 1.1rem; }
.lk-band em, .lk-tag em { font-style: normal; font-size: 0.8rem; font-weight: 650; color: var(--fb-accent); }
.lk-stack { display: grid; gap: 7px; margin-top: 10px; }
/* Four pictures per price: games without one step aside for those that have it. */
.lk-stack:has(> :not(.no-art)) > .no-art, .lk-stack > :nth-child(n + 5 of :not(.no-art)), .lk-stack:not(:has(> :not(.no-art))) > :nth-child(n + 5) { display: none; }
.lk-months { display: grid; grid-template-columns: repeat(12, minmax(0, 1fr)); gap: 6px; }
.lk-months span { display: grid; justify-items: center; padding: 10px 2px; border-radius: 9px; background: var(--fb-hover); color: var(--fb-title); }
.lk-months small { color: var(--fb-ink-2); font-size: 0.75rem; }
.lk-months .is-good { box-shadow: inset 0 0 0 2px var(--mng-hit); } .lk-months .is-good small { color: var(--mng-hit); }
.lk-months .is-bad { box-shadow: inset 0 0 0 2px var(--fb-negative); } .lk-months .is-bad small { color: var(--fb-negative); }
.lk-tags { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 9px 26px; }
.lk-tag { display: grid; grid-template-columns: 1.7em minmax(0, 9.5em) minmax(40px, 1fr) max-content; align-items: center; gap: 9px; font-size: 0.92rem; }
.lk-tags:has(em) { grid-template-columns: 1fr; } .lk-tags:has(em) .lk-tag { grid-template-columns: 1.7em minmax(0, 11em) minmax(40px, 1fr) max-content 6.5em; }
.lk-n { color: var(--fb-muted); text-align: right; font-variant-numeric: tabular-nums; }
.lk-tag b { color: var(--fb-title); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; } .lk-tag small { color: var(--fb-ink-2); }
.lk-tag.is-have em { color: var(--mng-hit); } .lk-tag.is-miss em { color: var(--fb-warning); }
.lk-search { box-sizing: border-box; width: 100%; font: inherit; font-size: 1.05rem; padding: 13px 15px; border: 1px solid var(--fb-line); border-radius: 11px; background: var(--fb-card); color: var(--fb-ink); }
.lk-search:focus { outline: 2px solid var(--fb-accent); }
.lk-owns { display: grid; grid-template-columns: repeat(auto-fill, minmax(165px, 1fr)); gap: 12px; }
.lk-own > b { margin-top: 8px; color: var(--fb-title); line-height: 1.25; flex: 1; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
.lk .lk-or { margin: 18px 0 8px; color: var(--fb-ink-2); }
.lk .mm-btn[aria-pressed="true"] { background: var(--fb-title); color: var(--fb-card); }
@media (max-width: 760px) {
  .lk-months { grid-template-columns: repeat(4, minmax(0, 1fr)); }
  .lk-ladder { grid-template-columns: repeat(2, minmax(0, 1fr)); } .lk-tags { grid-template-columns: 1fr; } .lk-tags:has(em) .lk-tag { grid-template-columns: 1.7em minmax(0, 1fr) max-content; } .lk-tags:has(em) .lk-tag .lk-bar, .lk-tags:has(em) .lk-tag small { display: none; }
}
`;
function css() {
  if (document.getElementById("lk-style")) return;
  const el = document.createElement("style"); el.id = "lk-style"; el.textContent = CSS; document.head.append(el);
}
