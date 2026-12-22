"""Overlap, exclusion and account isolation with temporary encrypted workspaces."""
from tempfile import TemporaryDirectory
from time import time
from capture import workspace, group_customer
from device import CONTACT, SELF, OTHER, grant, poll
from device_direct import temporary_device, until
from device_history import HistoryDevice
from direct_groups import FAKE, Fixture, bind
from embedded_engine_ui import NATIVE
from seat_online import FIRST, SELF as SUPPORT, directory, watch, wait
from uuid import uuid4


def ledger(call):
    name = "同名模拟客户"
    for phone in (CONTACT, OTHER):
        call("customers.save", name=name, phone=phone)
    row = dict(name=name, kind="入金", currency="USD", amount="10", day="2026-12-03")
    for blocked in (False, True):
        if blocked:
            call("maintenance.exclude", phone=CONTACT)
        for n in (1, 251):
            result = call("business.preview", rows=[row]*n)
            assert result["count"] == 0 and "同名" in result["issues"][0]["reason"]
    assert call("business.preview", rows=[dict(row, phone=OTHER)])["count"] == 1
    assert call("business.preview", rows=[dict(row, phone=CONTACT)])["count"] == 0


def membership(call, global_scope):
    gid = call("groups.save", name="模拟群", externalId="room-A")["id"]
    person = dict(phone=CONTACT, identity="A", name="临时客户")
    def members():
        return call("groups.directory", groupId=gid, selectedStatsOnly=True)["selected"]["members"]
    def exclude(on):
        if global_scope:
            call("maintenance.exclude", phone=CONTACT, remove=not on)
        else:
            call("groups.exclude" if on else "groups.restore", phones=[CONTACT])
    call("groups.roster", groupId=gid, rows=[person], batch="A", stamp="2026-02-02 10:00:00")
    assert members() == 1
    exclude(True)
    assert call("groups.event", groupId=gid, source="gone", kind="leave", stamp="2026-02-02 12:00:00", **person)["excluded"] == 1
    assert members() == 0
    exclude(False)
    assert members() == 0
    call("groups.roster", groupId=gid, rows=[person], batch="old", stamp="2026-02-02 11:00:00")
    assert members() == 0
    call("groups.roster", groupId=gid, rows=[person], batch="current", stamp="2026-02-03 10:00:00")
    assert members() == 1
    exclude(True)
    exclude(False)
    assert members() == 1


def overlap(call, runtime, linked):
    devices = []
    for account, owner in (("A", SELF), ("B", OTHER)):
        bind(call, account, "assistant")
        call("assistant.authorize", account=account, archive=True)
        d = HistoryDevice(runtime).profile(owner)
        ticket = call("device.probe", **grant(call, account), scope="all", me=owner, consent=True)["ticket"]
        assert poll(call, ticket)["phase"] == "ready"
        call("device.start", ticket=ticket, scope="all", background=True, confirm=True)
        until(lambda: d.commands("sync-settings"))
        d.emit("archive-ready")
        devices.append(d)
    if linked:
        group_customer(call, "临时客户", CONTACT)
    a, b = devices
    now = int(time())
    def count():
        return call("chat.unread")["assistant"]
    def history(d, key):
        d.emit("private-batch", texts=[dict(phone=CONTACT, body=key, key=key, at=now, outgoing=False)])
    def notify(d, key):
        d.private(key, key=key, at=now)
    def silent(d, key):
        history(d, key)
        d.private("本人", key="own"+key, at=now+1, outgoing=True)
    silent(a, "overlap")
    silent(b, "overlap")
    if linked:
        until(lambda: all(any(r.get("preview")=="本人" for r in call("workspace.snapshot",account=account)["contacts"]) for account in ("A","B")))
    else:
        until(lambda: call("workspace.snapshot")["waitingCount"] == 4)
    assert count() == 0
    notify(a, "overlap")
    notify(a, "overlap")
    a.private("后续消息", key="barrier", at=now+2)
    until(lambda: count() == 2)
    if not linked:
        for account in ("A","B"):
            pending = call("assistant.pending", account=account, phone=CONTACT)
            call("assistant.waitingRead", account=account, phone=CONTACT, generation=1, latestPendingId=pending["latestPendingId"])
        assert count() == 0
        for d in (a,b):
            notify(d,"overlap")
            d.private("同步完成",key="final",at=now+3)
        until(lambda:call("workspace.snapshot")["waitingCount"] == 7)
        assert count() == 2


def receipt_queue(call, runtime):
    bind(call, "S", "support")
    device = Fixture(runtime).profile(SUPPORT)
    access = dict(grant(call, "S"), role="support", transport="device", engine="whatsmeow")
    ticket = call("device.probe", **access, me=SUPPORT, scope="rooms", consent=True, manage=True)["ticket"]
    assert poll(call, ticket)["phase"] == "ready"
    seat = dict(account="S", role="support", ticket=ticket)
    call("device.start", **seat, scope="rooms", background=True, confirm=True)
    directory(call, seat)
    room = watch(call, seat, FIRST)
    def grant_row():
        return device.commands("watch-groups")[-1]["groups"][0]
    until(lambda: device.watch().get(FIRST))
    first = grant_row()
    assert len(first["queueId"]) == 32
    device.emit("archive-ready")
    receipt = str(uuid4())
    def send():
        device.incoming(FIRST, "合成群消息", id="LIVE-1", receipt=receipt)
    send()
    until(lambda: device.commands("group-committed"))
    assert device.commands("group-committed")[0]["ids"] == [receipt]
    assert len(call("assistant.room", **room)["messages"]) == 1
    device.emit("reconnecting")
    wait(lambda: call("device.poll", **seat), lambda row: row["phase"] == "reconnecting")
    device.emit("online")
    assert directory(call, seat)["rows"][0]["watching"]
    until(lambda: device.watch().get(FIRST) not in (first["token"], None))
    second = grant_row()
    assert second["queueId"] == first["queueId"]
    device.emit("archive-ready")
    device.incoming(FIRST, "旧授权", token=first["token"], receipt=str(uuid4()))
    send()
    until(lambda: len(device.commands("group-committed")) >= 2)
    assert device.commands("group-committed")[1]["ids"] == [receipt]
    assert len(call("assistant.room", **room)["messages"]) == 1
    assert call("chat.unread")["support"] == 1
    call("seat.unwatch", **room)
    until(lambda: not device.watch())
    watch(call, seat, FIRST, room["id"])
    until(lambda: device.watch().get(FIRST))
    assert grant_row()["queueId"] != first["queueId"]
    device.emit("group-gap")
    wait(lambda: call("device.poll", **seat), lambda row: row["groupGap"])


if __name__ == "__main__":
    queue_helper = FAKE.replace("}else if(q.action==='groups-refresh'){",
                                "}else if(q.action==='group-committed'){assert(native && q.ids.length)}else if(q.action==='groups-refresh'){")
    with temporary_device(queue_helper, native=NATIVE) as runtime, TemporaryDirectory() as home, workspace(home, create=True) as call:
        receipt_queue(call, runtime)
    for case in [ledger, lambda c: membership(c, True), lambda c: membership(c, False)]:
        with TemporaryDirectory() as home, workspace(home, create=True) as call:
            case(call)
    with temporary_device(FAKE) as runtime:
        for linked in (False, True):
            with TemporaryDirectory() as home, workspace(home, create=True) as call:
                overlap(call, runtime, linked)
    print("PASS duplicate names, exclusion restore, live/history overlap and cross-account isolation")
