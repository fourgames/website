"""Handouts: one key per game per person by default, never the same key twice, even under concurrent claims."""

import threading

import pytest

from keybot.db import ROLE_GRANT_KINDS, STOCK_LOW, STOCK_OUT, Store


@pytest.fixture
def path(tmp_path):
    return str(tmp_path / "keys.db")


@pytest.fixture
def store(path):
    s = Store(path)
    yield s
    s.close()


def make_game(store, name="Hidden Ones", keys=3):
    game, created = store.add_game(name, 123)
    assert created
    store.add_keys(game["id"], [f"{name[:3].upper()}{i:02d}-AAAAA-BBBBB" for i in range(keys)])
    return game


def test_wal_mode(store):
    assert store.db.execute("PRAGMA journal_mode").fetchone()[0] == "wal"


def test_one_key_per_game_per_user(store):
    game = make_game(store)
    first = store.give_key(game["id"], 1, "member")
    assert first.status == "given"
    again = store.give_key(game["id"], 1, "creator")  # any reason counts
    assert again.status == "already" and again.key_id == first.key_id and again.value == first.value
    assert store.available_count(game["id"]) == 2


def test_one_per_game_not_per_server(store):
    a = make_game(store, "A")
    b = make_game(store, "B")
    assert store.give_key(a["id"], 1, "member").status == "given"
    assert store.give_key(b["id"], 1, "member").status == "given"


def test_runs_out(store):
    game = make_game(store, keys=1)
    assert store.give_key(game["id"], 1, "member").status == "given"
    assert store.give_key(game["id"], 2, "member").status == "none"


def test_undo_puts_key_back_and_allows_claiming_again(store):
    game = make_game(store, keys=1)
    given = store.give_key(game["id"], 1, "member")
    assert store.undo_give(given.key_id, 1)
    assert store.available_count(game["id"]) == 1
    assert store.user_key(game["id"], 1) is None
    # Only the person it was given to can have it undone, and only once.
    again = store.give_key(game["id"], 1, "member")
    assert again.status == "given"
    assert not store.undo_give(again.key_id, 2)
    assert store.undo_give(again.key_id, 1)
    assert not store.undo_give(again.key_id, 1)


def test_unknown_reason_refused(store):
    game = make_game(store)
    with pytest.raises(ValueError):
        store.give_key(game["id"], 1, "friend")


def test_limit_is_checked_in_the_handout_not_by_an_index(store):
    # One key per game per person used to be a unique index; it's the game's per_user_limit now,
    # checked inside give_key's write transaction (see test_limits.py for the concurrent cases).
    names = {row[0] for row in store.db.execute("SELECT name FROM sqlite_master WHERE type = 'index'")}
    assert "keys_one_per_user" not in names and "keys_by_user" in names
    game = make_game(store)
    assert game["per_user_limit"] == 1  # the default keeps the old rule
    store.give_key(game["id"], 1, "member")
    assert store.give_key(game["id"], 1, "manual").status == "already"


def test_add_keys_skips_duplicates_across_games(store):
    a, _ = store.add_game("A")
    b, _ = store.add_game("B")
    assert store.add_keys(a["id"], ["K1", "K2"]) == (2, 0)
    assert store.add_keys(a["id"], ["K2", "K3"]) == (1, 1)
    assert store.add_keys(b["id"], ["K1"]) == (0, 1)  # a key is never stocked twice
    assert store.available_count(a["id"]) == 3


def test_add_game_is_case_insensitive_and_updates_app_id(store):
    game, created = store.add_game("Ships Ahoy")
    again, created_again = store.add_game("ships ahoy", 4242)
    assert created and not created_again
    assert again["id"] == game["id"] and again["steam_app_id"] == 4242


def test_claimable_games(store):
    a = make_game(store, "A", keys=2)
    b = make_game(store, "B", keys=1)
    make_game(store, "Empty", keys=0)
    assert [g["name"] for g in store.claimable_games(1)] == ["A", "B"]
    store.give_key(a["id"], 1, "member")
    assert [g["name"] for g in store.claimable_games(1)] == ["B"]
    store.give_key(b["id"], 2, "member")  # B is now out of keys for everyone
    assert [g["name"] for g in store.claimable_games(1)] == []
    assert [g["name"] for g in store.claimable_games(3)] == ["A"]


def test_user_keys_and_log(store):
    game = make_game(store)
    store.give_key(game["id"], 7, "press")
    mine = store.user_keys(7)
    assert len(mine) == 1 and mine[0]["game"] == "Hidden Ones" and mine[0]["value"]
    log = store.recent_handouts()
    assert len(log) == 1 and log[0]["reason"] == "press"
    assert "value" not in log[0].keys()  # the log never carries key values


def test_status_summary(store):
    game = make_game(store, keys=4)
    store.give_key(game["id"], 1, "member")
    store.give_key(game["id"], 2, "creator")
    store.create_request("press", game["id"], 3)
    row = store.status_summary()[0]
    assert (row["available"], row["member"], row["creator"], row["press"], row["open_requests"]) == (2, 1, 1, 0, 1)


def test_concurrent_claims_never_share_a_key(path):
    setup = Store(path)
    game = make_game(setup, keys=10)
    setup.close()
    results, errors = [], []
    barrier = threading.Barrier(30)

    def claim(user_id):
        store = Store(path)  # its own connection, like a second process would have
        try:
            barrier.wait()
            results.append(store.give_key(game["id"], user_id, "member"))
        except Exception as error:  # pragma: no cover - shows up as a failure below
            errors.append(error)
        finally:
            store.close()

    threads = [threading.Thread(target=claim, args=(user,)) for user in range(30)]
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    assert not errors
    given = [r for r in results if r.status == "given"]
    assert len(given) == 10
    assert len({r.key_id for r in given}) == 10
    assert sum(r.status == "none" for r in results) == 20


def test_concurrent_claims_by_one_user_get_one_key(path):
    setup = Store(path)
    game = make_game(setup, keys=10)
    setup.close()
    results = []
    barrier = threading.Barrier(10)

    def claim():
        store = Store(path)
        barrier.wait()
        results.append(store.give_key(game["id"], 42, "member"))
        store.close()

    threads = [threading.Thread(target=claim) for _ in range(10)]
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    assert sum(r.status == "given" for r in results) == 1
    assert {r.key_id for r in results} == {next(r.key_id for r in results if r.status == "given")}
    check = Store(path)
    assert check.available_count(game["id"]) == 9
    check.close()


def test_requests_open_count_and_single_decision(store):
    game = make_game(store)
    ids = [store.create_request("creator", game["id"], 5) for _ in range(2)]
    store.create_request("press", game["id"], 5, status="approved", decided_by="auto")
    assert store.open_request_count(5) == 2
    assert store.open_request_for(5, game["id"]) is not None
    assert store.start_decision(ids[0])
    assert not store.start_decision(ids[0])  # a second admin's click
    assert store.open_request_count(5) == 2  # processing still counts as open
    store.finish_request(ids[0], "approved", "99", key_id=None)
    assert store.open_request_count(5) == 1
    assert store.start_decision(ids[1])
    assert store.recover() == 1  # a restart mid-approval reopens it
    assert store.request(ids[1])["status"] == "open"


def test_states_are_one_time(store):
    store.save_state("abc", 1, 2, expires_at=2000, now=1000)
    assert store.state_usable("abc")
    assert store.use_state("abc")
    assert not store.use_state("abc")
    assert not store.state_usable("abc")
    assert not store.use_state("never-made")


def test_old_states_are_pruned(store):
    store.save_state("old", 1, 2, expires_at=1000, now=1000)
    store.save_state("new", 1, 2, expires_at=200000, now=100000)
    assert store.db.execute("SELECT nonce FROM oauth_states").fetchall()[0][0] == "new"


def test_old_open_requests_expire(store):
    game = make_game(store)
    old = store.create_request("creator", game["id"], 5)
    busy = store.create_request("press", game["id"], 6)
    store.start_decision(busy)  # an admin is approving it right now
    done = store.create_request("creator", game["id"], 7, status="approved", decided_by="auto")
    fresh = store.create_request("creator", game["id"], 8)
    store.db.execute("UPDATE requests SET created_at = '2026-01-01T00:00:00+00:00' WHERE id != ?", (fresh,))
    expired = store.expire_requests("2026-02-01T00:00:00+00:00")
    assert [row["id"] for row in expired] == [old]
    request = store.request(old)
    assert request["status"] == "denied" and request["decided_by"] == "expired" and request["decided_at"]
    assert store.request(busy)["status"] == "processing"
    assert store.request(done)["status"] == "approved"
    assert store.request(fresh)["status"] == "open"
    assert store.open_request_count(5) == 0  # the slot is free again
    assert store.expire_requests("2026-02-01T00:00:00+00:00") == []


# Key kinds: what a key does when it is activated, and who may be given it (KIND_ORDER).


def test_keys_are_ordinary_release_keys_unless_told_otherwise(store):
    game = make_game(store, keys=2)
    assert store.available_by_kind(game["id"]) == {"release": 2, "override": 0, "dev": 0}


def test_a_member_never_gets_an_override_key(store):
    game, _ = store.add_game("Deadstop", 5629700)
    store.add_keys(game["id"], ["OVER1-AAAAA-BBBBB"], kind="override")
    # Nothing a /claim may take, though the game has a key left.
    assert store.available_count(game["id"]) == 1
    assert store.available_count(game["id"], "member") == 0
    assert store.give_key(game["id"], 7, "member").status == "none"
    assert store.claimable_games(7) == []
    # A creator gets exactly that key.
    given = store.give_key(game["id"], 8, "creator")
    assert given.status == "given" and given.value == "OVER1-AAAAA-BBBBB"


def test_creators_get_an_override_key_before_an_ordinary_one(store):
    game, _ = store.add_game("Deadstop", 5629700)
    store.add_keys(game["id"], ["REL01-AAAAA-BBBBB", "REL02-AAAAA-BBBBB"])
    store.add_keys(game["id"], ["OVER1-AAAAA-BBBBB"], kind="override")
    assert store.give_key(game["id"], 1, "creator").value == "OVER1-AAAAA-BBBBB"
    # None left, so the next one falls back to an ordinary key.
    assert store.give_key(game["id"], 2, "press").value == "REL01-AAAAA-BBBBB"
    # A member is left the ordinary keys only.
    assert store.give_key(game["id"], 3, "member").value == "REL02-AAAAA-BBBBB"


def test_dev_keys_are_only_handed_out_by_the_team(store):
    game, _ = store.add_game("Deadstop", 5629700)
    store.add_keys(game["id"], ["DEV01-AAAAA-BBBBB"], kind="dev")
    for reason in ("member", "creator", "press"):
        assert store.give_key(game["id"], 10 + len(reason), reason).status == "none"
    assert store.give_key(game["id"], 99, "manual").value == "DEV01-AAAAA-BBBBB"


def test_an_unknown_kind_is_refused(store):
    game = make_game(store, keys=1)
    with pytest.raises(ValueError):
        store.add_keys(game["id"], ["NOPE1-AAAAA-BBBBB"], kind="retail")


def test_the_status_summary_splits_the_stock_by_kind(store):
    game, _ = store.add_game("Deadstop", 5629700)
    store.add_keys(game["id"], ["REL01-AAAAA-BBBBB"])
    store.add_keys(game["id"], ["OVER1-AAAAA-BBBBB", "OVER2-AAAAA-BBBBB"], kind="override")
    row = next(r for r in store.status_summary() if r["id"] == game["id"])
    assert (row["available"], row["release_left"], row["override_left"], row["dev_left"]) == (3, 1, 2, 0)


def test_games_count_what_members_and_creators_may_take(store):
    # The /claim overview reads claimable, /request's game list requestable: neither counts dev keys,
    # and only claimable leaves out the override ones.
    game, _ = store.add_game("Deadstop", 5629700)
    store.add_keys(game["id"], ["REL01-AAAAA-BBBBB"])
    store.add_keys(game["id"], ["OVER1-AAAAA-BBBBB", "OVER2-AAAAA-BBBBB"], kind="override")
    store.add_keys(game["id"], ["DEV01-AAAAA-BBBBB"], kind="dev")
    only_override, _ = store.add_game("Unreleased", 1)
    store.add_keys(only_override["id"], ["OVER3-AAAAA-BBBBB"], kind="override")
    rows = {r["name"]: r for r in store.games()}
    assert (rows["Deadstop"]["available"], rows["Deadstop"]["claimable"], rows["Deadstop"]["requestable"]) == (4, 1, 3)
    assert (rows["Unreleased"]["available"], rows["Unreleased"]["claimable"]) == (1, 0)


def test_stock_warning_fires_when_the_claimable_keys_run_out(store):
    # Override keys on the shelf must not hide that /claim has nothing left.
    game, _ = store.add_game("Deadstop", 5629700)
    store.add_keys(game["id"], [f"REL{i:02d}-AAAAA-BBBBB" for i in range(10)])
    store.add_keys(game["id"], [f"OVR{i:02d}-AAAAA-BBBBB" for i in range(50)], kind="override")
    assert store.stock_counts(game["id"]) == (10, 10)
    levels = [store.next_stock_warning(game["id"])]
    for user in range(10):
        assert store.give_key(game["id"], user, "member").status == "given"
        levels.append(store.next_stock_warning(game["id"]))
    assert STOCK_LOW in levels and levels[-1] == STOCK_OUT
    assert store.stock_counts(game["id"]) == (0, 10)
    assert store.available_count(game["id"]) == 50  # all override, none of them claimable


def test_a_creators_only_game_is_watched_by_what_creators_take(store):
    game, _ = store.add_game("Unreleased", 1)
    store.add_keys(game["id"], ["OVER1-AAAAA-BBBBB"], kind="override")
    store.add_keys(game["id"], ["DEV01-AAAAA-BBBBB"], kind="dev")
    assert store.stock_kinds(game["id"]) == ("override", "release")
    assert store.stock_counts(game["id"]) == (1, 1)
    store.give_key(game["id"], 1, "creator")
    assert store.next_stock_warning(game["id"]) == STOCK_OUT  # the dev key left doesn't count


def test_only_a_watched_kind_restocks_the_warnings(store):
    # Override or dev keys added after the release keys ran out leave /claim empty: no second
    # "Out of keys" on the next handout. Release keys restock it.
    game, _ = store.add_game("Deadstop", 5629700)
    store.add_keys(game["id"], ["REL01-AAAAA-BBBBB"])
    store.give_key(game["id"], 1, "member")
    assert store.next_stock_warning(game["id"]) == STOCK_OUT
    store.add_keys(game["id"], ["OVER1-AAAAA-BBBBB"], kind="override")
    store.add_keys(game["id"], ["DEV01-AAAAA-BBBBB"], kind="dev")
    assert store.next_stock_warning(game["id"]) is None
    store.add_keys(game["id"], ["REL02-AAAAA-BBBBB"])
    store.give_key(game["id"], 2, "member")
    assert store.next_stock_warning(game["id"]) == STOCK_OUT

    # A game that never had release keys is watched by override keys, so those restock it.
    game, _ = store.add_game("Unreleased", 1)
    store.add_keys(game["id"], ["OVER2-AAAAA-BBBBB"], kind="override")
    store.give_key(game["id"], 1, "creator")
    assert store.next_stock_warning(game["id"]) == STOCK_OUT
    store.add_keys(game["id"], ["DEV02-AAAAA-BBBBB"], kind="dev")
    assert store.next_stock_warning(game["id"]) is None
    store.add_keys(game["id"], ["OVER3-AAAAA-BBBBB"], kind="override")
    store.give_key(game["id"], 2, "creator")
    assert store.next_stock_warning(game["id"]) == STOCK_OUT


def test_a_role_grant_takes_release_keys_only(store):
    game, _ = store.add_game("Deadstop", 5629700)
    store.add_keys(game["id"], ["REL01-AAAAA-BBBBB"])
    store.add_keys(game["id"], ["OVER1-AAAAA-BBBBB"], kind="override")
    store.add_keys(game["id"], ["DEV01-AAAAA-BBBBB"], kind="dev")
    assert store.available_count(game["id"], "manual", kinds=ROLE_GRANT_KINDS) == 1
    assert store.give_key(game["id"], 1, "manual", kinds=ROLE_GRANT_KINDS).value == "REL01-AAAAA-BBBBB"
    assert store.give_key(game["id"], 2, "manual", kinds=ROLE_GRANT_KINDS).status == "none"
    # One person granted by hand may still get the others.
    assert store.give_key(game["id"], 2, "manual").value == "OVER1-AAAAA-BBBBB"


def test_kinds_must_be_within_the_reasons_own(store):
    game = make_game(store, keys=1)
    with pytest.raises(ValueError):
        store.give_key(game["id"], 1, "member", kinds=("override",))
    with pytest.raises(ValueError):
        store.available_count(game["id"], "member", kinds=("dev",))
