"""A linked device reading our incoming messages is independent of outbound delivery receipts."""
from tempfile import TemporaryDirectory
from time import time
from uuid import uuid4

from capture import group_customer, workspace
from device import CONTACT, OTHER, SELF, grant, poll
from device_direct import temporary_device, until
from device_history import AUTHOR, HistoryDevice
from direct_groups import FAKE, Fixture, bind, open_seat
from live_counts import counts
from seat_online import FIRST, SECOND, SELF as SUPPORT, VIP, wait, watch


def read(device, key, **fields):
    device.emit("desktop-self-read", **(dict(id=key, outgoing=False) | fields))


def badge(call, role, value):
    wait(lambda: call("chat.unread")[role], lambda n: n == value, timeout=6)


def private(call, runtime):
    devices = []
    for code, role, owner in [("A", "assistant", SELF), ("T", "third", OTHER)]:
        bind(call, code, role)
        scope = dict(account=code, role=role)
        call("assistant.authorize", **scope, archive=True)
        device = HistoryDevice(runtime).profile(owner)
        ticket = call("device.probe", **grant(call, code), role=role, scope="all", me=owner, consent=True)["ticket"]
        assert poll(call, ticket)["phase"] == "ready"
        call("device.start", ticket=ticket, role=role, scope="all", background=True, confirm=True)
        until(lambda: device.commands("sync-settings"))
        device.emit("archive-ready")
        devices.append(device)
    a, t = devices
    a.private("first", key="shared")
    a.private("second", key="next")
    a.private("our reply", key="sent", outgoing=True, ack=1)
    t.private("same customer and ID, different account", key="shared")
    badge(call, "assistant", 2)
    badge(call, "third", 1)
    for invalid in [dict(phone="+12025550888"), dict(outgoing=True), dict(connectionId=str(uuid4())),
                    dict(jid=FIRST), dict(token="unrelated")]:
        read(a, "next", **(dict(phone=CONTACT) | invalid))
    read(a, "sent", phone=CONTACT)
    read(a, "shared", phone=CONTACT)
    read(a, "shared", phone=CONTACT)
    badge(call, "assistant", 1)
    counts(call, assistant=1, third=1)
    assert {r["account"]: r["readSynced"] for r in call("device.list")["rows"]} == {"A": 1, "T": 0}
    pending = call("assistant.pending", account="A", phone=CONTACT)["rows"]
    assert [m["body"] for m in pending if m["unread"]] == ["second"], pending
    group_customer(call, "同一客户", CONTACT)
    counts(call, assistant=1, third=1)
    contacts = {c["account"]: c for c in call("workspace.snapshot")["contacts"]}
    assert contacts["A"]["delivery"] == "服务器已接收"
    # Neither prior reading nor a late duplicate may erase a newer unread entry.
    a.private("late", key="late", at=int(time()) - 300)
    badge(call, "assistant", 2)
    read(a, "shared", phone=CONTACT)
    read(a, "next", phone=CONTACT)
    read(t, "shared", phone=CONTACT)
    badge(call, "third", 0)
    badge(call, "assistant", 1)
    counts(call, assistant=1)
    thread = contacts["A"]["threadId"]
    history = call("workspace.thread", threadId=thread)
    assert len(history["messages"]) == 4 and history["messages"][0]["text"] == "late"
    read(a, "late", phone=CONTACT)
    badge(call, "assistant", 0)
    # A read event can arrive before the corresponding payload. Use another
    # successful read as the barrier instead of depending on a sleep.
    read(a, "early", phone=CONTACT)
    a.private("barrier", key="barrier")
    badge(call, "assistant", 1)
    read(a, "barrier", phone=CONTACT)
    badge(call, "assistant", 0)
    a.private("from phone", key="early")
    a.private("keep this one", key="keep")
    wait(lambda: call("workspace.thread", threadId=thread), lambda h: len(h["messages"]) == 7)
    badge(call, "assistant", 1)
    call("workspace.read", threadId=thread)
    a.private("after local read", key="new")
    read(a, "keep", phone=CONTACT)
    a.private("after duplicate", key="another")
    badge(call, "assistant", 2)
    counts(call, assistant=2)
    for d in devices:
        assert not d.commands("desktop-read") and not d.commands("send")


def groups(call, runtime):
    for code, role, owner in [("S", "support", SUPPORT), ("V", "vip", VIP)]:
        bind(call, code, role)
        device = Fixture(runtime)
        seat = open_seat(call, device, code, role, owner)
        room = watch(call, seat, FIRST)
        second = watch(call, seat, SECOND)
        until(lambda: len(device.watch()) == 2)
        token = device.watch()[FIRST]
        now = int(time())

        def push(jid, key):
            device.emit("group-text", jid=jid, id=key, author=AUTHOR, token=device.watch()[jid],
                        at=now, outgoing=False, notify=True, body=key)

        push(FIRST, "one")
        push(FIRST, "two")
        push(SECOND, "one")
        badge(call, role, 3)
        read(device, "one", jid=SECOND, token=token)
        read(device, "one", jid=FIRST, token="stale")
        read(device, "one", jid=FIRST, token=token, outgoing=True)
        device.emit("archive-wait")
        read(device, "two", jid=FIRST, token=token, archived=True)
        read(device, "two", jid=FIRST, token=token, archived=True)
        badge(call, role, 2)
        assert next(r for r in call("device.list")["rows"] if r["role"] == role)["readSynced"] == 1
        detail = call("assistant.room", **room)
        assert [m["text"] for m in detail["messages"] if m["unread"]] == ["one"], detail
        assert call("assistant.room", **second)["unread"] == 1
        read(device, "early", jid=FIRST, token=token, archived=True)
        read(device, "one", jid=FIRST, token=token)
        badge(call, role, 1)
        push(FIRST, "early")
        push(FIRST, "new")
        wait(lambda: call("assistant.room", **room), lambda r: len(r["messages"]) == 4)
        badge(call, role, 2)
        call("seat.unwatch", **room)
        watch(call, seat, FIRST, room["id"])
        fresh = until(lambda: (val := device.watch().get(FIRST)) and val != token and val)
        read(device, "new", jid=FIRST, token=token)
        push(FIRST, "latest")
        read(device, "latest", jid=FIRST, token=fresh)
        wait(lambda: call("assistant.room", **room), lambda r: len(r["messages"]) == 5)
        badge(call, role, 2)
        assert not device.commands("group-send")
        call("device.stop", **seat)


if __name__ == "__main__":
    with temporary_device(FAKE) as runtime, TemporaryDirectory() as home:
        with workspace(home, create=True) as call:
            private(call, runtime)
            groups(call, runtime)
            assert not call("device.list")["errors"]
        with workspace(home) as call:
            counts(call, assistant=2, support=2, vip=2)
    print("PASS exact linked-device self-reads, pending/linked, scoped groups, out-of-order and restart")
