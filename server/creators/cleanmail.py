"""Re-check every stored address against the rules we have now, and drop the ones that were never
addresses: an error tracker's key read off a creator's site, and a string with a JSON escape still
stuck to the front (contacts.py decodes those now, but the rows collected before it did are still
in the database and would bounce).

    python -m creators.cleanmail          # say what would change, change nothing
    python -m creators.cleanmail --apply  # write it

Only the two kinds above are touched. Anything that could be a real inbox stays: whether an address
belongs to the creator or to a platform's support desk is the dashboard's call (creators-trust.js),
made per campaign, not a deletion.
"""
from __future__ import annotations

import argparse
import json
import re
import sys

from . import contacts
from .config import DEFAULT_DB_PATH
from .db import Store

# An escape left on the front, undecodable now that the page is gone, so the address is lost either
# way: "u0022senolarras@gmail.com" is not deliverable, and stripping "x30" off "x30nstillgaming"
# would quietly drop a digit.
STUCK = re.compile(r"^(?:u00[0-9a-f]{2}|u20[0-9a-f]{2}|x[0-9a-f]{2})(?=[a-z0-9])", re.IGNORECASE)
KEY = re.compile(r"^[0-9a-f]{32}$")
TELEMETRY_HOST = re.compile(r"(^|\.)sentry(\.|$)|sentry\.io$|\.calendar\.google\.com$")


def junk(address: str) -> str | None:
    """Why this is not an inbox, or None if it could be one."""
    local, _, domain = str(address or "").lower().partition("@")
    if not local or not domain:
        return "not an address"
    if STUCK.match(local):
        return "an escape the scraper left on the front"
    if KEY.match(local) or TELEMETRY_HOST.search(domain):
        return "an error tracker's key, not an inbox"
    return None


def clean(store: Store, apply: bool) -> dict[str, int]:
    counts = {"channels": 0, "sites": 0, "addresses": 0}
    for table, key, column in (("youtube_channels", "channel_id", "emails"), ("sites", "url", "emails")):
        rows = store.db.execute(f"SELECT {key}, {column} FROM {table} WHERE {column} IS NOT NULL AND {column} != '[]'").fetchall()
        for row_key, raw in rows:
            try:
                have = json.loads(raw)
            except (TypeError, ValueError):
                continue
            keep = [a for a in have if not junk(a)]
            if len(keep) == len(have):
                continue
            for a in have:
                why = junk(a)
                if why:
                    print(f"  {row_key}: {a} - {why}", file=sys.stderr)
            counts["addresses"] += len(have) - len(keep)
            counts["channels" if table == "youtube_channels" else "sites"] += 1
            if apply:
                store.db.execute(f"UPDATE {table} SET {column} = ? WHERE {key} = ?", (json.dumps(keep), row_key))
    revealed = store.db.execute(
        "SELECT channel_id, revealed_email FROM youtube_channels WHERE revealed_email IS NOT NULL").fetchall()
    for channel_id, address in revealed:
        if junk(address):
            print(f"  {channel_id}: revealed {address} - {junk(address)}", file=sys.stderr)
            counts["addresses"] += 1
            if apply:
                store.db.execute("UPDATE youtube_channels SET revealed_email = NULL WHERE channel_id = ?", (channel_id,))
    if apply:
        store.db.commit()
    return counts


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--apply", action="store_true", help="write the changes; without it nothing is touched")
    parser.add_argument("--db", default=DEFAULT_DB_PATH)
    args = parser.parse_args(argv)
    store = Store(args.db)
    counts = clean(store, args.apply)
    print(f"{'dropped' if args.apply else 'would drop'} {counts['addresses']} addresses "
          f"from {counts['channels']} channels and {counts['sites']} pages")
    if not args.apply and counts["addresses"]:
        print("run again with --apply to write it")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
