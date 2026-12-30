"""Real-time watchdog check with three local helpers, no network or incoming messages."""
from tempfile import TemporaryDirectory
from time import monotonic, sleep

from capture import workspace
from connection_restart import STOPS, per_account, starts
from device import CONTACT, grant, poll
from device_direct import temporary_device, until
from device_history import HistoryDevice
from direct_groups import bind


def check(call, runtime):
    helpers, tickets = {}, {}
    for i, code in enumerate(("A", "B", "C")):
        phone = f"+1202555023{i}"
        bind(call, code, "assistant")
        call("assistant.authorize", account=code, archive=True)
        device = helpers[code] = HistoryDevice(runtime).profile(phone)
        scope = dict(scope="single", peer=CONTACT)
        ticket = tickets[code] = call("device.probe", **grant(call, code), **scope, me=phone, consent=True)["ticket"]
        assert poll(call, ticket)["phase"] == "ready"
        call("device.start", ticket=ticket, **scope, background=True, confirm=True)
        until(lambda: device.commands("add"))

    def state():
        data = call("device.list")
        assert not data["errors"], data["errors"]
        rows = {row["account"]: row for row in data["rows"]}
        assert set(rows) == set(tickets)
        for code, row in rows.items():
            assert row["ticket"] == tickets[code]
            assert not row["send"] and not row["sendFiles"] and not row["autoRead"]
        return rows

    initial = state()
    # A stops making progress. B still retries with a normal backoff.
    # C remains online but has no messages at all.
    a, b, c = helpers.values()
    started = monotonic()
    a.emit("reconnecting")
    b.emit("reconnecting")
    until(lambda: all(state()[k]["phase"] == "reconnecting" for k in ("A", "B")))
    reminders = [55, 110]
    while True:
        elapsed = monotonic() - started
        now = state()
        if reminders and elapsed >= reminders[0]:
            b.emit("reconnecting")
            reminders.pop(0)
        assert starts(b) == starts(c) == 1 and now["C"]["phase"] == "online"
        assert now["B"]["phase"] == "reconnecting"
        if now["A"]["phase"] == "online" and len(a.commands("add")) == 2:
            assert elapsed >= 120 and starts(a) == 2 and not reminders
            break
        assert elapsed < 150, (elapsed, now["A"]["phase"], starts(a))
        sleep(.4)
    assert now["A"]["approval"] > initial["A"]["approval"]
    assert now["C"]["approval"] == initial["C"]["approval"]
    b.emit("online")
    until(lambda: state()["B"]["phase"] == "online" and len(b.commands("add")) == 2)
    assert [starts(d) for d in (a, b, c)] == [2, 1, 1]
    for device in helpers.values():
        assert all(cmd["phone"] == CONTACT for cmd in device.commands("add"))
        assert not device.commands("sync-settings")
        assert not device.commands("desktop-read") and not device.commands("send")
    print(f"PASS stalled reconnect recovered in {elapsed:.1f}s, retrying and quiet helpers retained")


if __name__ == "__main__":
    with temporary_device(per_account(STOPS)) as runtime, TemporaryDirectory() as home:
        with workspace(home, create=True) as call:
            check(call, runtime)
