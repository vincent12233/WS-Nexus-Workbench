"""Pinned, muted and follow-up flags on isolated, same-number device chats."""
from tempfile import TemporaryDirectory
from time import time

from capture import workspace
from device import SELF
from device_direct import temporary_device
from device_history import HistoryDevice
from direct_groups import bind
from quick_pairing import SCRIPT
from seat_online import wait
from workbench_archive_sync import linked, start, ready, FIRST, SECOND, PENDING


def check(call, runtime):
    for name in ("A", "B"):
        bind(call, name, "assistant")
        call("assistant.authorize", account=name, archive=True)
    call("desk.save", revision=0, options=dict(start="chat", notifications=True))
    customer, first = linked(call, "甲客户", FIRST)
    _, second = linked(call, "乙客户", SECOND)
    call("workspace.start", account="B", customerId=customer["id"])
    device = HistoryDevice(runtime).profile(SELF)
    ticket = start(call, device, scope="all")
    ready(call, device, ticket)
    args = dict(account="A", role="assistant", privateFlags=True, pinFirst=True)

    def threads(**more):
        return call("workspace.snapshot", recentFirst=True, inboxPage=True, **{**args, **more})["contacts"]

    def pending(**more):
        return call("assistant.coverage", kind="inbox", **{**args, **more})["rows"]

    def notifications():
        return call("desk.alerts", inboxSignals=True)["inboxUnread"]["assistant"]

    def flags(*rows):
        device.emit("private-chat-flags", chats=list(rows))

    device.private("first", phone=FIRST, key="FLAG-1")
    device.private("second", phone=SECOND, key="FLAG-2")
    device.private("waiting", phone=PENDING, key="FLAG-3")
    wait(lambda: notifications(), lambda n: n == 3)
    assert threads()[0]["threadId"] == second
    flags(dict(phone=FIRST, pinned=True, muteUntil=-1), dict(phone=PENDING, muteUntil=-1),
          dict(phone=SECOND, pinned=1, muteUntil=9999999999999))
    wait(lambda: notifications(), lambda n: n == 1)
    assert call("chat.unread")["assistant"] == 3
    row, = threads(pinnedOnly=True)
    assert row["threadId"] == first and row["muteUntil"] == -1
    assert threads(limit=1)[0]["threadId"] == first
    assert threads(offset=1, limit=1)[0]["threadId"] == second
    assert not threads(account="B", pinnedOnly=True)
    assert not threads(account="B")[0]["muteUntil"]
    assert pending()[0]["muteUntil"] == -1
    identity = dict(role="assistant", account="A", phone=FIRST, threadId=first,
                    customerId=customer["id"], generation=row["chatGeneration"])

    def change(op, **extra):
        return call("workspace.manageChat", op=op, **{**identity, **extra})

    for wrong in (dict(generation=identity["generation"] + 1), dict(phone=SECOND), dict(role="third")):
        change("unmute", expect_error="已变化", **wrong)
    change("unmute")
    assert notifications() == 2
    change("unpin")
    assert not threads(pinnedOnly=True)
    flags(dict(phone=PENDING, pinned=True), dict(phone=FIRST, pinned=True, muteUntil=-1))
    wait(lambda: pending(pinnedOnly=True), lambda result: len(result) == 1)
    assert not threads(pinnedOnly=True) and notifications() == 2
    change("follow")
    assert threads(pinnedOnly=True)[0]["threadId"] == first and notifications() == 1
    for expected in (False, True):
        call("assistant.message", op="pinThread", **identity)
        assert bool(threads(pinnedOnly=True)) is expected
    change("follow")
    for op, seconds in (("mute8h", 28800), ("mute7d", 604800)):
        change(op)
        assert abs(threads()[0]["muteUntil"] - time() - seconds) < 5
    change("mark")
    assert threads()[0]["marked"] and call("chat.unread")["assistant"] == 3
    call("device.stop", ticket=ticket)
    call("assistant.authorize", account="A", archive=False)
    change("unmute", expect_error="已变化")
    call("assistant.authorize", account="A", archive=True)
    assert not threads(pinnedOnly=True) and not pending(pinnedOnly=True)
    assert not any(r["marked"] or r["muteUntil"] for r in threads()+pending())
    assert not any(device.commands(op) for op in ("send", "media-send", "desktop-read"))
    assert call("maintenance.health")["integrity"]


if __name__ == "__main__":
    with temporary_device(SCRIPT) as runtime, TemporaryDirectory() as home, workspace(home, create=True) as call:
        check(call, runtime)
    print("PASS scoped phone flags, local overrides, expiry units, inbox paging, mute isolation and revoke")
