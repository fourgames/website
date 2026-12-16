"""The key bot's command line, for the server (no Discord needed): python -m keybot.admin … (from server/).

  import-keys --game "Name" [--steam-app-id N] [--kind release|override|dev] FILE...
                                                         keys from .txt/.csv files (e.g. a Steamworks download)
  list                                                   the games and their counts

The database is DB_PATH from the environment (default /srv/fourgames/keybot/keys.db). It's safe to
run while the bot is running. Nothing here prints a key.
"""

from __future__ import annotations

import argparse
import os
import sys
from pathlib import Path

from .db import DEFAULT_KIND, KINDS, Store, role_ids
from .keyfile import KeyFileError, read_keys

DEFAULT_DB_PATH = "/srv/fourgames/keybot/keys.db"


def db_path(env=None) -> str:
    env = os.environ if env is None else env
    return env.get("DB_PATH", "").strip() or DEFAULT_DB_PATH


def stock_text(counts: dict[str, int]) -> str:
    """"840 release, 160 override", or just "1000" when they are all of one kind."""
    there = [(kind, n) for kind, n in counts.items() if n]
    if len(there) == 1:
        return str(there[0][1])
    return ", ".join(f"{n} {kind}" for kind, n in there) or "0"


def import_keys(store: Store, game_name: str, steam_app_id: int | None, files: list[str],
                kind: str = DEFAULT_KIND) -> int:
    game, created = store.add_game(game_name, steam_app_id)
    print(f"{'Created' if created else 'Using'} game {game['name']!r} (id {game['id']}"
          f"{', Steam app ' + str(game['steam_app_id']) if game['steam_app_id'] else ''})")
    total_added = total_known = 0
    for path in files:
        try:
            text = Path(path).read_bytes().decode("utf-8-sig", errors="replace")
            values, repeats = read_keys(text)
        except (OSError, KeyFileError) as error:
            print(f"{path}: couldn't read it: {error}", file=sys.stderr)
            return 1
        added, known = store.add_keys(game["id"], values, added_by="import", kind=kind)
        total_added += added
        total_known += known
        print(f"{path}: {len(values)} key(s) read, {added} added, {known} already in the database, "
              f"{repeats} repeated in the file")
    print(f"Added {total_added}{'' if kind == DEFAULT_KIND else ' ' + kind} , skipped {total_known}. "
          f"Available now: {stock_text(store.available_by_kind(game['id']))}.".replace(" ,", ","))
    return 0


def list_games(store: Store) -> int:
    rows = store.status_summary()
    if not rows:
        print("No games yet.")
        return 0
    by_id = {g["id"]: g for g in store.games()}
    for r in rows:
        game = by_id[r["id"]]
        given = sum((r[reason] or 0) for reason in ("member", "creator", "press", "manual"))
        roles = ",".join(str(i) for i in role_ids(game)) or "member role"
        kinds = store.available_by_kind(r["id"])
        split = f" ({stock_text(kinds)})" if sum(1 for n in kinds.values() if n) > 1 else ""
        print(f"{r['name']}: {r['available'] or 0} available{split}, {given} given, "
              f"{r['open_requests']} open request(s) | {'public' if r['public'] else 'private'}, "
              f"limit {r['per_user_limit'] or 'none'}, roles {roles}, Steam app {r['steam_app_id'] or '?'}")
    return 0


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="python -m keybot.admin", description="The key bot's command line.")
    commands = parser.add_subparsers(dest="command", required=True)

    p = commands.add_parser("import-keys", help="add keys from files to a game (creates the game if missing)")
    p.add_argument("--game", required=True, help="the game's name, as in Discord")
    p.add_argument("--steam-app-id", type=int, help="its Steam app id")
    p.add_argument("--kind", choices=KINDS, default=DEFAULT_KIND,
                   help="what these keys do: release (ordinary), override (plays before release), dev (autogrant)")
    p.add_argument("files", nargs="+", metavar="FILE", help=".txt (one key per line) or .csv")

    commands.add_parser("list", help="the games and their counts")

    args = parser.parse_args(argv)
    store = Store(db_path())
    try:
        if args.command == "import-keys":
            return import_keys(store, args.game, args.steam_app_id, args.files, args.kind)
        return list_games(store)
    finally:
        store.close()


if __name__ == "__main__":
    sys.exit(main())
