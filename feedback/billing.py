"""Your Claude credit: how much free (promotional) credit is left, whether your own paid credit is being
used, and a stop before it is.

You set the starting point once on the dashboard (data/credit.json, see below). From then on:

- With ANTHROPIC_ADMIN_KEY (an Admin API key, platform.claude.com/settings/admin-keys), the real cost of
  everything the organization spends is read from Anthropic's Usage and Cost Analytics API, by product:
  the server's game ideas and outreach, this collector, Claude Code on an API key, all of it. Anthropic
  has no endpoint for the balance itself, so the balance is worked out: spend on products the free
  credit covers comes off it first (until it expires), and the rest (Claude Code, spend after it
  expires or past what's left) comes off your own credit. Anthropic's data lags 4 to 24 hours, so what
  this collector counted itself since then is added on top.
- Without it, only this collector's own count is known (estimated at list price).

With `onlyFree` on (the default), every Claude call of the collector stops once the free credit is
under MARGIN or has expired, so it never spends your own credit; Discord pings you once.

data/credit.json: {at, spent, free: {left, until, name} | null, own, onlyFree}. `at` is when you
copied the numbers from the billing page; `spent` this collector's counted cost at that moment;
`free.left` the promotional credit left then and `free.until` when it expires; `own` your purchased
credit then. An older file has {balance, at, spent}: that's read as `own`, with no free credit.
"""

import json
import os
import time
from datetime import datetime, timezone

MARGIN = 1.00  # dollars of free credit kept unspent: Anthropic's numbers are estimates until billed
# Products the promotional credit doesn't cover. It "applies to Agent SDK, API, Batch API, Playground,
# Managed Agents"; Claude Code bills purchased credit.
NOT_COVERED = {"claude_code"}
API = "/v1/organizations/analytics/cost"
BETA = "analytics-usage-cost-2026-08-24"
DAY = 86400


def _iso(t):
    return datetime.fromtimestamp(t, timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def _ts(text):
    return int(datetime.fromisoformat(text.replace("Z", "+00:00")).timestamp())


def read_credit(credit):
    """credit.json in today's shape (an older {balance} file is your own credit, no free credit)."""
    if not credit:
        return None
    if "own" not in credit:
        credit = {**credit, "own": credit.get("balance", 0), "free": None}
    return {"onlyFree": True, **credit}


def fetch_costs(since, until=None):
    """[(start, end, product, dollars)] hourly from Anthropic, and the time its data is complete to.
    Uses the SDK's own request method: this SDK release has no typed call for the analytics endpoint."""
    import anthropic

    client = anthropic.Anthropic(api_key=os.environ["ANTHROPIC_ADMIN_KEY"], max_retries=2, timeout=60)
    until = until or int(time.time())
    since -= since % 3600  # the hour `at` falls in counts whole: a little too much, never too little
    rows, refreshed = [], None
    while since < until:
        end = min(since + 31 * DAY, until)  # at most 31 days per request; the open hour is in the lag
        page = None
        while True:
            params = {"starting_at": _iso(since), "ending_at": _iso(end), "time_bucket_width": "1h",
                      "group_by[]": "product", "order_by": "time", "order": "asc", "limit": 1000}
            if page:
                params["page"] = page
            body = client.get(API, cast_to=object, options={"params": params, "headers": {"anthropic-beta": BETA}})
            refreshed = body.get("data_refreshed_at") or refreshed
            for row in body.get("data", []):
                rows.append((_ts(row["starting_at"]), _ts(row["ending_at"]), (row.get("group") or {}).get("product") or "api",
                             float(row["cost"]["amount"]) / 100))
            page = body.get("next_page") if body.get("has_more") else None
            if not page:
                break
        since = end
    return rows, (_ts(refreshed) if refreshed else None)


def compute(credit, counted, counted_days, at=None, others=None):
    """What's left. `counted` is this collector's counted cost in total now, `counted_days` the same per
    UTC day ({"2026-11-30": dollars}), for the hours Anthropic's data doesn't reach yet. `others`:
    [(time, product, dollars)] other jobs on the key count themselves (the Market niches,
    server/steamdata/niches.py); without an admin key they'd be missing from the estimate. Only what's
    after `credit.at` counts."""
    at = at or int(time.time())
    credit = read_credit(credit)
    if not credit:
        return None
    free = credit.get("free")
    out = {"at": at, "creditAt": credit["at"], "source": "estimate", "refreshedAt": None, "byProduct": {}, "error": None}
    spends = []  # (time, product, dollars), oldest first
    if os.environ.get("ANTHROPIC_ADMIN_KEY", "").strip():
        try:
            rows, refreshed = fetch_costs(credit["at"], at)
            out["source"], out["refreshedAt"] = "anthropic", refreshed
            spends = [(start, product, usd) for start, end, product, usd in rows if end > credit["at"]]
            # After Anthropic's data ends: what this collector counted on those days, whole days (too much
            # rather than too little).
            lag_from = max(refreshed or credit["at"], credit["at"])
            day = datetime.fromtimestamp(lag_from, timezone.utc).strftime("%Y-%m-%d")
            lag = sum(v for d, v in counted_days.items() if d >= day)
            if lag:
                spends.append((lag_from, "collector (not in Anthropic's data yet)", lag))
        except Exception as error:  # noqa: BLE001 - fall back to the collector's own count
            print(f"[credit] couldn't read the cost from Anthropic ({type(error).__name__}: {error})")
            out["error"] = f"{type(error).__name__}: {str(error)[:200]}"
    if out["source"] == "estimate":
        spends = [(credit["at"], "collector", max(counted - credit.get("spent", 0), 0))]
        spends += [(t, product, usd) for t, product, usd in (others or []) if t > credit["at"] and usd > 0]

    free_used = own_used = 0.0
    for t, product, usd in sorted(spends, key=lambda s: s[0]):
        out["byProduct"][product] = round(out["byProduct"].get(product, 0) + usd, 4)
        take = 0.0
        if free and product not in NOT_COVERED and t < free["until"]:
            take = min(usd, max(free["left"] - free_used, 0))
        free_used += take
        own_used += usd - take
    if free:
        left = 0.0 if at >= free["until"] else max(free["left"] - free_used, 0)
        out["free"] = {"name": free.get("name"), "until": free["until"], "left": round(left, 4)}
    else:
        out["free"] = None
    out["own"] = {"left": round(credit["own"] - own_used, 4), "spent": round(own_used, 4)}
    out["paused"] = None
    if credit.get("onlyFree") and free:
        if at >= free["until"]:
            out["paused"] = "The free credit expired, so Claude is paused to keep your own credit untouched."
        elif out["free"]["left"] < MARGIN:
            out["paused"] = f"Under ${MARGIN:.2f} of free credit is left, so Claude is paused to keep your own credit untouched."
    return out


def alert(index, billing):
    """Pings Discord once per credit you set: when Claude pauses, and when your own credit is used."""
    import notify

    if not billing:
        return
    sent = index.get("creditAlert") if isinstance(index.get("creditAlert"), dict) else {}
    if sent.get("creditAt") != billing["creditAt"]:
        sent = {"creditAt": billing["creditAt"]}
    link = "https://platform.claude.com/settings/billing"
    if billing["paused"] and not sent.get("paused"):
        sent["paused"] = billing["at"]
        notify.send([{"title": "Claude is paused: the free credit is used up",
                      "description": billing["paused"] + " Posts wait unsorted. Turn off \"Only use free credit\" on the dashboard to keep going on your own credit.",
                      "url": link, "color": 0xFAB219}], ping=True)
    if billing["own"]["spent"] >= 0.25 and not sent.get("own"):
        sent["own"] = billing["at"]
        what = ", ".join(f"{p} ${v:.2f}" for p, v in billing["byProduct"].items() if v >= 0.01)
        notify.send([{"title": f"Your own Claude credit is being used: ${billing['own']['spent']:.2f} so far",
                      "description": f"Spent since you last set your credit: {what}. Claude Code isn't covered by the free credit.",
                      "url": link, "color": 0xFAB219}], ping=True)
    index["creditAlert"] = sent


if __name__ == "__main__":  # python billing.py: print what's left, from data/credit.json
    import sys
    from pathlib import Path

    data = Path(os.environ.get("FEEDBACK_DATA_DIR") or Path(__file__).parent / "data")
    credit = json.loads((data / "credit.json").read_text()) if (data / "credit.json").exists() else None
    if len(sys.argv) > 1 and sys.argv[1] == "raw":  # the per-product spend since a date, e.g. raw 2026-11-11
        rows, refreshed = fetch_costs(_ts(sys.argv[2] + "T00:00:00Z"))
        totals = {}
        for _, _, product, usd in rows:
            totals[product] = totals.get(product, 0) + usd
        print(json.dumps({"refreshedAt": refreshed and _iso(refreshed), "byProduct": totals}, indent=1))
    else:
        print(json.dumps(compute(credit, 0, {}), indent=1))
