// The chart over Market's niche list: every niche as a dot, few new games to the left, high chance of a hit on top.
// A dot's size is what a typical game in it made, and how solid it is how far to trust it. Niches outside the picked
// preset and filters are faint. Clicking a dot opens that niche's card under the chart.
//
// With work: true ("Easy and pays well") the chart is the months to make against what a try is worth, and the green corner is
// quick and well paid.
//
// nicheMap(ctx, { rows, listed, base, picked, onpick, trustOf, usd, work }) returns one element; rows as gapData() makes them.

const W = 760, H = 520, M = { top: 14, right: 18, bottom: 50, left: 52 };
const SOLID = { 1: 0.12, 2: 0.45, 3: 0.95 };    // by trust level
export const ZONE_CHANCE = 1.4;                 // the green corner: this many times the average chance, and fewer new games than half of them

export function nicheMap(ctx, { rows, listed, base, picked, onpick, trustOf, usd, work = false }) {
  const h = ctx.h, s = ctx.svgEl;
  if (rows.length < 3) return null;
  const median = (xs) => [...xs].sort((a, b) => a - b)[xs.length >> 1];
  const xOf = (r) => work ? r.work.months : r.made, yOf = (r) => work ? r.worth : r.chance, ys = rows.map(yOf);
  const lx = (v) => Math.log10(work ? v : v + 1), x0 = work ? lx(Math.min(...rows.map(xOf))) - 0.05 : 0, x1 = lx(Math.max(...rows.map(xOf))) * 1.03;
  const ly = (v) => work ? Math.log10(v) : v, lo = work ? ly(Math.min(...ys)) - 0.05 : Math.max(0, Math.min(...ys) - 0.01), hi = work ? ly(Math.max(...ys)) + 0.1 : Math.max(...ys) + 0.015;
  const x = (v) => M.left + (lx(v) - x0) / (x1 - x0) * (W - M.left - M.right), y = (v) => H - M.bottom - (ly(v) - lo) / (hi - lo) * (H - M.top - M.bottom);
  const top = Math.max(...rows.map((r) => r.typical || 0), 1), size = (v) => 3 + 10 * Math.sqrt((v || 0) / top);
  const splitX = median(rows.map(xOf)), splitY = work ? median(ys) : base * ZONE_CHANCE;
  const percent = (v) => `${Math.round(v * 100)}%`;
  const svg = s("svg", { viewBox: `0 0 ${W} ${H}`, class: "mnm-svg", role: "img", "aria-label": work ? "Niches: months to make against what a try is worth" : "Every niche: new games last year against the chance of a hit" });
  const text = (attrs, words) => { const el = s("text", attrs); el.textContent = words; svg.append(el); return el; };
  svg.append(s("rect", { x: M.left, y: M.top, width: x(splitX) - M.left, height: y(splitY) - M.top, rx: 8, class: "mnm-zone" }));
  const steps = work ? [1000, 2000, 5000, 10000, 20000, 50000, 100000, 200000].filter((v) => ly(v) >= lo && ly(v) <= hi) : [];
  if (!work) for (let v = Math.ceil(lo * 20) / 20; v <= hi; v += 0.05) steps.push(v);
  for (const v of steps) {
    svg.append(s("line", { x1: M.left, x2: W - M.right, y1: y(v), y2: y(v), class: "mnm-grid" }));
    text({ x: M.left - 7, y: y(v) + 4, "text-anchor": "end", class: "mnm-axis" }, work ? usd(v) : percent(v));
  }
  for (const v of work ? [1, 2, 3, 6, 12, 24, 36] : [0, 1, 3, 10, 30, 100, 300, 1000]) if (lx(v) >= x0 && lx(v) <= x1) text({ x: x(v), y: H - M.bottom + 17, "text-anchor": "middle", class: "mnm-axis" }, v.toLocaleString("en-US"));
  text({ x: (M.left + W - M.right) / 2, y: H - 8, "text-anchor": "middle", class: "mnm-axis" }, work ? "Months to make (Claude's guess)" : "New games last year");
  text({ x: 14, y: (M.top + H - M.bottom) / 2, "text-anchor": "middle", transform: `rotate(-90 14 ${(M.top + H - M.bottom) / 2})`, class: "mnm-axis" }, work ? "What a try is worth" : "Chance of a hit");
  if (!work) svg.append(s("line", { x1: M.left, x2: W - M.right, y1: y(base), y2: y(base), class: "mnm-average" }));
  if (!work) text({ x: W - M.right, y: y(base) - 5, "text-anchor": "end", class: "mnm-axis" }, `Average ${percent(base)}`);

  const inZone = (r) => xOf(r) <= splitX && yOf(r) >= splitY, on = (r) => listed.has(r.key);
  const spots = new Map(rows.map((r) => [r, { cx: x(xOf(r)), cy: y(yOf(r)), r: size(r.typical) }]));
  const order = [...rows].sort((a, b) => on(a) - on(b) || (a.key === picked) - (b.key === picked) || spots.get(b).r - spots.get(a).r);
  for (const r of order) {
    const { cx, cy, r: R } = spots.get(r), [, level, word] = trustOf(r.n);
    const g = s("g", { class: `mnm-dot${on(r) ? "" : " is-out"}${r.key === picked ? " is-picked" : ""}`, tabindex: on(r) ? "0" : "-1", role: "button", "aria-label": `${r.name}: ${percent(r.chance)} chance, ${r.made} new last year, ${word.toLowerCase()} trust` });
    g.append(s("circle", { cx, cy, r: R, style: `fill-opacity:${SOLID[level]}` }), s("circle", { cx, cy, r: Math.max(R + 3, 9), class: "mnm-reach" }));
    g.__row = r;
    svg.append(g);
  }
  // Names where they fit: the picked one, then the green corner, then the best of the rest.
  const placed = [], dots = rows.filter(on).map((r) => { const { cx, cy, r: R } = spots.get(r); return [cx - R, cy - R, cx + R, cy + R, r]; });
  const clear = (b, own) => ![...placed, ...dots].some((p) => p[4] !== own && b[0] < p[2] && b[2] > p[0] && b[1] < p[3] && b[3] > p[1]);
  for (const r of rows.filter(on).sort((a, b) => (b.key === picked) - (a.key === picked) || inZone(b) - inZone(a) || (work ? b.worth / b.work.months - a.worth / a.work.months : b.chance - a.chance))) {
    if (placed.length >= 30) break;
    const { cx, cy, r: R } = spots.get(r), name = r.name.length > 34 ? `${r.name.slice(0, 32).trimEnd()}…` : r.name, w = name.length * 5.7 + 4;
    const at = [[cx + R + 4, cy - 6], [cx - R - 4 - w, cy - 6], [cx - w / 2, cy - R - 14], [cx - w / 2, cy + R + 3]].map(([l, t]) => [l, t, l + w, t + 12])
      .find((b) => b[0] > M.left && b[2] < W - 2 && b[1] > M.top - 4 && b[3] < H - M.bottom && clear(b, r));
    if (!at) continue;
    placed.push(at);
    text({ x: at[0], y: at[1] + 10, class: `mnm-name${r.key === picked ? " is-picked" : ""}` }, name).__row = r;
  }

  const tip = h("div.mnm-tip", { hidden: true });
  const box = h("div.mnm",
    h("p.mnm-key", h("i.mnm-corner"), h("b", "Green corner:"), work ? " quick to make, and worth more than most. " : " few new games, high chance. ", h("b", "Bigger dot:"), " a typical game made more. ", h("b", "More solid dot:"), " more to trust. Click a dot to see the niche."), work ? h("p.mnm-key", h("b", "What a try is worth:"), " its chance of a hit times what a typical hit made.") : null,
    h("div.mnm-scroll", svg), tip);
  const find = (e) => e.target.__row || e.target.closest?.(".mnm-dot")?.__row;
  svg.addEventListener("pointermove", (e) => {
    const r = find(e);
    tip.hidden = !r;
    if (!r) return;
    tip.replaceChildren(h("b", r.name), h("span", `${percent(r.chance)} chance of a hit`), h("span", `${trustOf(r.n)[2]} trust, ${r.n} games`), work ? h("span", `About ${r.work.months} months to make`) : h("span", `${r.made} new last year`), h("span", `A typical one made ${usd(r.typical)}`));
    const b = box.getBoundingClientRect(), left = e.clientX - b.left + 14;
    tip.style.left = `${left + 210 > b.width ? Math.max(4, left - 238) : left}px`;
    tip.style.top = `${e.clientY - b.top + 14}px`;
  });
  svg.addEventListener("pointerleave", () => { tip.hidden = true; });
  svg.addEventListener("click", (e) => { const r = find(e); if (r) onpick(r.key === picked ? null : r); });
  svg.addEventListener("keydown", (e) => { const r = find(e); if (r && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); onpick(r.key === picked ? null : r); } });
  return box;
}

export const MAP_CSS = `
.mnm { position: relative; background: var(--fb-card); border: 1px solid var(--fb-line); border-radius: 12px; padding: 14px; margin: 12px 0; }
.mng .mnm-key { color: var(--fb-ink-2); font-size: 0.85rem; margin: 0 0 8px; }
.mnm-key b { color: var(--fb-title); }
.mnm-corner { display: inline-block; width: 15px; height: 12px; border-radius: 3px; background: var(--mng-hit); opacity: 0.35; margin-right: 6px; vertical-align: -1px; }
.mnm-scroll { overflow-x: auto; }
.mnm-svg { display: block; width: 100%; min-width: 620px; height: auto; }
.mnm-zone { fill: var(--mng-hit); opacity: 0.13; }
.mnm-grid { stroke: var(--fb-line); }
.mnm-average { stroke: var(--fb-ink-2); stroke-dasharray: 5 4; }
.mnm-axis { fill: var(--fb-ink-2); font-size: 11px; }
.mnm-dot { cursor: pointer; outline: none; }
.mnm-dot circle { fill: var(--mng-hit); stroke: var(--mng-hit); stroke-width: 1.3; }
.mnm-dot .mnm-reach { fill: transparent; stroke: none; }
.mnm-dot.is-out { opacity: 0.14; }
.mnm-dot.is-out circle:first-child { fill: var(--fb-muted); stroke: var(--fb-muted); }
.mnm-dot:hover circle:first-child, .mnm-dot:focus-visible circle:first-child { stroke: var(--fb-title); stroke-width: 2.5; }
.mnm-dot.is-picked { opacity: 1; }
.mnm-dot.is-picked circle:first-child { stroke: var(--fb-title); stroke-width: 3; }
.mnm-name { fill: var(--fb-ink); font-size: 10.5px; cursor: pointer; paint-order: stroke; stroke: var(--fb-card); stroke-width: 3px; stroke-linejoin: round; }
.mnm-name.is-picked { font-weight: 700; }
.mnm-tip { position: absolute; z-index: 3; width: 210px; pointer-events: none; display: flex; flex-direction: column; background: var(--fb-card); border: 1px solid var(--fb-line); border-radius: 9px; padding: 9px 11px; font-size: 0.84rem; color: var(--fb-ink-2); box-shadow: 0 6px 20px rgba(0, 0, 0, 0.25); }
.mnm-tip[hidden] { display: none; }
.mnm-tip b { color: var(--fb-title); }
.mng-pick { margin: 0 0 14px; }
.mng-pick .mng-card { border-color: var(--mng-hit); margin-bottom: 8px; }
`;
