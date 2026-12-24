// The Creators page's email hunt strip: how far through the hidden emails behind YouTube's "View
// email address" button we are (the yt-email-unlock skill, a captcha each), and the streak of days
// with a reveal, so keeping at it is visible.
//
// From creators.json (export.py): a creator's hidden email was looked at when it has ra (that time),
// found when one of its emails came from "revealed". Days are the viewer's local days.
// reveal_limit {hit, ready}: YouTube's daily reveal limit was last hit then, so the strip counts down
// to ready instead of offering a round.


export function dayKey(t) {
  const d = new Date(t * 1000);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}
const shift = (key, days) => { const [y, m, d] = key.split("-").map(Number); return dayKey(new Date(y, m - 1, d + days, 12).getTime() / 1000); };

// Streaks over days with at least one reveal: { current, best, today, atRisk }. Up to two missed
// days in a row don't end a streak, three do: YouTube's limit is a rolling 24 hours, so the round
// slides later each day and now and then skips a calendar day, and a day can also be lost to
// something outside the hunt. Missed days aren't counted. atRisk: the last two days were missed
// and today has no round yet, so the streak ends tonight.
export function streaks(days, now) {
  const today = dayKey(now);
  const near = (a, b) => shift(a, 1) === b || shift(a, 2) === b || shift(a, 3) === b;
  let best = 0, run = 0, prev = null;
  for (const k of [...days.keys()].sort()) { run = prev && near(prev, k) ? run + 1 : 1; best = Math.max(best, run); prev = k; }
  const last = [today, shift(today, -1), shift(today, -2), shift(today, -3)].find((k) => days.has(k));
  let current = 0;
  for (let k = last; k; k = [shift(k, -1), shift(k, -2), shift(k, -3)].find((p) => days.has(p))) current++;
  return { current, best, today: days.has(today), atRisk: !!last && last === shift(today, -3) };
}

// "3h 05m" / "12m" until t.
export function untilText(t, now) {
  const m = Math.max(0, Math.ceil((t - now) / 60));
  return m >= 60 ? `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, "0")}m` : `${m}m`;
}

const clock = (t, opts) => new Date(t * 1000).toLocaleString(undefined, { hour: "2-digit", minute: "2-digit", hourCycle: "h23", ...opts });

// The countdown to when YouTube should allow reveals again; it ticks while it's on the page.
function limitNote(h, limit, ready) {
  const today = dayKey(limit.ready) === dayKey(Date.now() / 1000);
  const left = h("b.hn-big.hn-wait");
  const el = h("div.hn-limit", h("span.hn-icon", "⏳"), left,
    h("div", h("div", "until YouTube lets you reveal emails again"),
      h("div.cr-muted", `Daily limit hit ${clock(limit.hit, { weekday: "short" })} · next round ${today ? "today " + clock(limit.ready) : clock(limit.ready, { weekday: "long" })}`)));
  let seen = false;
  const tick = () => {
    if (el.isConnected) seen = true; else if (seen) return clearInterval(timer);
    const now = Date.now() / 1000;
    if (now < limit.ready) left.textContent = untilText(limit.ready, now);
    // The button was decided once, when the page drew, so until now the countdown could run out and
    // leave nothing to press: you had to reload the page to be told you could go again.
    else { clearInterval(timer); el.replaceChildren(h("span.hn-icon", "\u2705"),
      h("b", "The limit should be over: you can do a round again."), ready ? h("span.hn-go", ready()) : null); }
  };
  const timer = setInterval(tick, 15000);
  tick();
  return el;
}

export function huntStats(all, now, d = null) {
  const looked = all.filter((c) => c.ra);
  const found = looked.filter((c) => c.e.some((e) => e[1] === "revealed")).length;
  const left = all.filter((c) => c.b === 1 && !c.e.length && !c.ra).length;
  // Where the whole list stands, not just this hunt: how many of everyone we know of we could write
  // to today, and how many of the rest are reachable at all (a hidden email, or a site to follow).
  const reach = all.filter((c) => c.e.length).length;
  const isDead = (c) => !c.e.length && !(c.b === 1 && !c.ra) && !!d?.dead_ends?.[c.id] && !d.dead_ends[c.id].url;
  const dead = all.filter(isDead).length;
  const reachable = all.filter((c) => !c.e.length && !isDead(c) && (c.b === 1 || c.k?.site || c.k?.twitter)).length;
  const days = new Map();
  for (const c of looked) days.set(dayKey(c.ra), (days.get(dayKey(c.ra)) || 0) + 1);
  return { looked: looked.length, found, left, days, streak: streaks(days, now), reach, reachable, dead, all: all.length };
}

export function huntStrip(d, C) {
  const { h } = C;
  const now = Math.floor(Date.now() / 1000);
  const s = huntStats(d.creators, now, d);
  const total = s.looked + s.left;
  if (!total) return null;
  const num = (n) => C.fmtNum(n);
  const command = "/yt-email-unlock 10";

  const { current, best, atRisk } = s.streak;
  const limit = d.reveal_limit && d.reveal_limit.ready > now ? d.reveal_limit : null;
  const copyBtn = () => h("button.btn", { type: "button", title: "Paste it into Claude Code to start a round of 10",
    onclick: (e) => C.copy(command, e.currentTarget) }, `Copy ${command}`);

  return h("div.hn",
    h("div.hn-top",
      h("div.hn-prog",
        // Two bars, and the second one is a piece of the first: of everyone we know of, some can be
        // written to today, some are behind YouTube's button, the rest we have no way to reach - and
        // the hunt bar is how far into that middle piece we have got. The first version of this
        // stacked both bars with nothing saying which was which, and both said "10k" meaning two
        // different things, so each now carries its own heading and a legend naming every part.
        h("div.hn-head", "Who we can reach", h("span.cr-muted", ` · ${num(s.all)} creators`)),
        h("div.hn-bar",
          h("div.hn-fill", { style: `width:${(s.reach / s.all) * 100}%` }),
          h("div.hn-fill.is-maybe", { style: `width:${(s.reachable / s.all) * 100}%` })),
        h("div.hn-key",
          h("span.hn-k", h("i.is-have"), h("b", num(s.reach)), " have an email"),
          h("span.hn-k", { title: `${num(s.found)} unlocked so far, about five a day` },
            h("i.is-maybe"), h("b", num(s.reachable)), ` behind YouTube's button · ${num(s.found)} done`),
          h("span.hn-k", h("i.is-none"), h("b", num(Math.max(0, s.all - s.reach - s.reachable - s.dead))), " no way in yet"),
          s.dead ? h("span.hn-k", { title: "Everything was checked, or they asked not to be emailed" }, h("i.is-dead"), h("b", num(s.dead)), " no way in") : null),
        ),
      h("div.hn-streak", h("b.hn-big", { class: current ? "is-hot" : null }, current ? `🔥 ${current}` : "0"),
        h("div", h("div.cr-muted", `${current === 1 ? "day" : "days"} in a row · best ${best}`),
          atRisk && !limit ? h("div.hn-keep", "Do a round today to keep it") : null)),
      s.left && !limit ? copyBtn() : null),
    limit ? limitNote(h, limit, copyBtn) : null);
}

export const HUNT_CSS = `
.crv .hn { background: var(--fb-card); border: 1px solid var(--fb-line); border-radius: 12px; padding: 10px 14px; margin: 0 0 12px; }
.crv .hn-top { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 20px; }
.crv .hn-prog { flex: 1 1 200px; min-width: 0; }
.crv .hn-streak { display: flex; align-items: center; gap: 8px; }
.crv .hn .btn { white-space: nowrap; }
.crv .hn-big { font-size: 1.4rem; font-weight: 800; color: var(--fb-title); font-variant-numeric: tabular-nums; }
.crv .hn-big.is-hot { color: var(--fb-warning); }
.crv .hn-bar { display: flex; height: 10px; border-radius: 999px; background: var(--fb-card-2); border: 1px solid var(--fb-line); overflow: hidden; margin-top: 6px; }
.crv .hn-fill { height: 100%; background: var(--fb-good-text); border-radius: 999px; }
.crv .hn-fill.is-maybe { background: var(--fb-good-text); opacity: 0.35; }
.crv .hn-head { font-weight: 650; color: var(--fb-title); margin-bottom: 4px; }
.crv .hn-sub { margin-top: 12px; }
.crv .hn-sub .hn-head { font-size: 0.9rem; font-weight: 600; }
.crv .hn-bar-2 { height: 6px; }
/* 135 of 10,552 is about 1%, which rounds to an empty bar and reads as broken rather than early. */
.crv .hn-bar .hn-fill { min-width: 3px; }
.crv .hn-key { display: flex; flex-wrap: wrap; gap: 2px 14px; margin-top: 5px; font-size: 0.82rem; color: var(--fb-ink-2); }
.crv .hn-k { display: inline-flex; align-items: center; gap: 5px; }
.crv .hn-k i { width: 9px; height: 9px; border-radius: 3px; background: var(--fb-good-text); }
.crv .hn-k i.is-maybe { opacity: 0.35; }
.crv .hn-k i.is-none { background: var(--fb-line); }
.crv .hn-k i.is-dead { background: transparent; box-shadow: inset 0 0 0 1.5px var(--fb-line); }
.crv .hn-keep { font-size: 0.78rem; font-weight: 600; color: var(--fb-warning); }
.crv .hn-limit { display: flex; align-items: center; gap: 10px; margin-top: 10px; padding-top: 10px; border-top: 1px solid var(--fb-line); }
.crv .hn-icon { font-size: 1.3rem; }
.crv .hn-wait { color: var(--fb-warning); min-width: 5.5ch; }
.crv .hn-go { margin-left: 10px; }
`;
