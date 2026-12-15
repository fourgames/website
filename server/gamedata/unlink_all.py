"""One-off: unlink every player's data that still carries their own pid.

Run once when switching to unlinked collection (GAMEDATA_LINKED off), so what was collected while
it was linked matches what the privacy policy now says. It is the same operation as the automatic
retention pass and as a player asking on the privacy page: each player's rows get one fresh random
pid, so their sessions stay grouped and nothing links them to a Steam account any more. Nothing is
deleted, and opt-outs are left exactly as they are.

    python -m gamedata.unlink_all            # says what it would do, changes nothing
    python -m gamedata.unlink_all --yes      # does it

Afterwards there is nothing to undo: the pids are gone, and the data can't be tied back to anyone.
Take a copy of DATA_DIR first if you want to be able to go back.
"""

from __future__ import annotations

import sys
import time

from .config import Config, ConfigError
from .store import Store

CHUNK = 100


def main(argv: list[str]) -> int:
    confirm = "--yes" in argv
    try:
        cfg = Config.from_env()
    except ConfigError as error:
        print(f"unlink_all: {error}", file=sys.stderr)
        return 2
    if cfg.linked and confirm:
        print("unlink_all: GAMEDATA_LINKED is on, so the games would start linking again straight "
              "away. Turn it off and restart the service first.", file=sys.stderr)
        return 2

    store = Store(cfg.data_dir)
    try:
        # Everything so far. stale_pids wants last_seen strictly before the cutoff, and a session
        # started this second has last_seen == now, so the cutoff is a second ahead.
        now = time.time()
        cutoff = now + 1
        total, session_rows = store.db.execute(
            """SELECT COUNT(DISTINCT pid), COUNT(*) FROM sessions
               WHERE pid NOT IN (SELECT pid FROM anonymised)""").fetchone()
        if not total:
            print("Nothing to unlink: no data carries a player's own pid.")
            return 0
        if not confirm:
            print(f"Would unlink {total} players' data ({session_rows} sessions) in {cfg.data_dir}.\n"
                  f"Nothing changed. Run again with --yes to do it.")
            return 0
        players = sessions = 0
        while pids := store.stale_pids(cutoff, CHUNK):
            for pid in pids:
                _, counts = store.anonymise(pid, now, opt_out=False)
                players += 1
                sessions += counts["sessions"]
            print(f"unlinked {players} players so far…")
        print(f"Done: {players} players, {sessions} sessions. Nothing was deleted, and no row "
              f"carries a Steam-derived pid any more.")
        return 0
    finally:
        store.close()


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
