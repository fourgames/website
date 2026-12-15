"""Unlinked collection, the server's default (GAMEDATA_LINKED off): every session is stored under a
fresh random pid, so nothing ties one session to another or to a Steam account. The account's real
pid is still worked out at session start, and used without being stored to honour an earlier opt-out
and to rate-limit per account.

The rest of the suite runs with GAMEDATA_LINKED=1 (harness.ENV), so these tests pass it off again."""

from __future__ import annotations

import time

from gamedata import retention
from gamedata.config import Config
from gamedata.signing import PID, make_pid
from gamedata.store import Store

from .harness import APP_ID, ENV, STEAMID, run

PID_OF_ACCOUNT = make_pid(ENV["GAMEDATA_PEPPER"], STEAMID)
UNLINKED = {"GAMEDATA_LINKED": "0"}


def test_off_by_default(tmp_path):
    """The default is what the privacy policy describes, so forgetting the setting can't start
    linked collection by accident."""
    base = {**ENV, "DATA_DIR": str(tmp_path)}
    assert Config.from_env({**base, "GAMEDATA_LINKED": ""}).linked is False
    assert Config.from_env({k: v for k, v in base.items() if k != "GAMEDATA_LINKED"}).linked is False
    assert Config.from_env({**base, "GAMEDATA_LINKED": "1"}).linked is True
    assert Config.from_env({**base, "GAMEDATA_LINKED": "true"}).linked is True
    assert Config.from_env({**base, "GAMEDATA_LINKED": "0"}).linked is False


def test_sessions_are_not_linked_to_the_account_or_to_each_other(tmp_path):
    async def steps(w):
        first = await w.started()
        second = await w.started()
        # Nothing at all under the account's own pid.
        assert w.store.rows("sessions", PID_OF_ACCOUNT) == []
        assert w.store.rows("hardware", PID_OF_ACCOUNT) == []
        assert w.store.player(PID_OF_ACCOUNT) is None
        rows = w.store.db.execute("SELECT session_id, pid FROM sessions ORDER BY started").fetchall()
        assert len(rows) == 2
        pids = {row["pid"] for row in rows}
        # Two sessions from one account: two different pids, neither the account's, both well-formed.
        assert len(pids) == 2 and PID_OF_ACCOUNT not in pids
        assert all(PID.match(pid) for pid in pids)
        # The session keeps working: the token names the stored pid, so uploads and the end match.
        for body in (first, second):
            assert (await w.upload(body["token"], body["session_id"], 0))[0] == 200
        # Every stored pid is already marked anonymised, so the retention pass has nothing to unlink.
        assert retention.run(w.cfg.data_dir, w.cfg.link_months, now=time.time() + 86400 * 365 * 5) == 0
    run(tmp_path, steps, **UNLINKED)


def test_an_earlier_opt_out_is_still_honoured(tmp_path):
    """The opt-out is the one thing kept against the account's real pid: without checking it, a
    player who opted out while collection was linked would quietly be collected again."""
    async def steps(w):
        w.store.set_opted_out(PID_OF_ACCOUNT, True)
        status, body = await w.start()
        assert status == 200 and body["opted_out"] and body["session_id"] is None
        assert w.store.db.execute("SELECT COUNT(*) FROM sessions").fetchone()[0] == 0
        # Opted back in: collected again, under a random pid as usual.
        w.store.set_opted_out(PID_OF_ACCOUNT, False)
        await w.started()
        [row] = w.store.db.execute("SELECT pid FROM sessions").fetchall()
        assert row["pid"] != PID_OF_ACCOUNT
    run(tmp_path, steps, **UNLINKED)


def test_the_page_says_there_is_nothing_to_show_but_keeps_the_switch(tmp_path):
    async def steps(w):
        await w.started()
        cookie = await w.sign_in()
        response = await w.client.get("/gamedata/v1/me", headers=w.page(cookie))
        # No games list: nothing is stored under this account. The opt-out is, so the switch draws.
        assert await response.json() == {"ok": True, "signed_in": True, "linked": False, "opted_out": False}
        # Signed out as well, so the page knows which card to show before anyone signs in.
        response = await w.client.get("/gamedata/v1/me", headers=w.page())
        assert await response.json() == {"ok": True, "signed_in": False, "linked": False}
        # Downloading and anonymising would hand back nothing, so they refuse rather than pretend.
        response = await w.client.get("/gamedata/v1/me/export", headers=w.page(cookie))
        assert response.status == 409 and (await response.json())["error"] == "collection_unlinked"
        response = await w.client.post("/gamedata/v1/me/anonymise", json={"confirm": True},
                                       headers=w.page(cookie))
        assert response.status == 409 and (await response.json())["error"] == "collection_unlinked"
    run(tmp_path, steps, **UNLINKED)


def test_the_opt_out_switch_still_works(tmp_path):
    """The one control that still means something: it's kept against the account's real pid, so it
    reaches the games even though nothing they send is linked to anyone."""
    async def steps(w):
        cookie = await w.sign_in()
        response = await w.client.post("/gamedata/v1/me/optout", json={"opted_out": True},
                                       headers=w.page(cookie))
        assert response.status == 200, await response.text()
        assert (await response.json())["opted_out"] is True
        assert w.store.opted_out(PID_OF_ACCOUNT)
        # The game hears it and stores nothing.
        status, body = await w.start()
        assert status == 200 and body["opted_out"] and body["session_id"] is None
        assert w.store.db.execute("SELECT COUNT(*) FROM sessions").fetchone()[0] == 0
        # And back on again.
        response = await w.client.post("/gamedata/v1/me/optout", json={"opted_out": False},
                                       headers=w.page(cookie))
        assert response.status == 200
        response = await w.client.get("/gamedata/v1/me", headers=w.page(cookie))
        assert (await response.json())["opted_out"] is False
        await w.started()
        assert w.store.db.execute("SELECT COUNT(*) FROM sessions").fetchone()[0] == 1
    run(tmp_path, steps, **UNLINKED)


def test_store_pid_writes_every_table_under_the_random_pid(tmp_path):
    store = Store(tmp_path / "data")
    try:
        session_id = store.start_session(
            PID_OF_ACCOUNT, APP_ID, {"game_version": "1.0.0", "consent_hardware": True},
            {"os": "Linux", "screen": [1280, 800]}, {"volume": 0.5}, store_pid="f" * 32)
        assert session_id is not None
        for table in ("sessions", "hardware", "settings"):
            assert store.rows(table, PID_OF_ACCOUNT) == []
            assert len(store.rows(table, "f" * 32)) == 1
        # No record that the account played, and the random pid counts as already anonymised.
        assert store.player(PID_OF_ACCOUNT) is None
        assert store.db.execute("SELECT COUNT(*) FROM anonymised WHERE pid = ?", ("f" * 32,)).fetchone()[0] == 1
        # The opt-out is still read from the account's pid, not the stored one.
        store.set_opted_out(PID_OF_ACCOUNT, True)
        assert store.start_session(PID_OF_ACCOUNT, APP_ID, {}, None, None, store_pid="e" * 32) is None
    finally:
        store.close()
