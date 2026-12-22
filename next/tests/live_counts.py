"""Channel message counts and merged room lists in a disposable encrypted desktop workspace."""
from tempfile import TemporaryDirectory
from time import time

from account_delete import accounts, delete
from capture import group_customer, workspace
from device import CONTACT, OTHER, SELF, grant, poll
from device_direct import temporary_device, until
from device_history import HistoryDevice, request, finish
from direct_groups import FAKE, bind, open_seat
from seat_history import room
from seat_online import FIRST, SELF as SEAT_SELF, wait, watch


def counts(call, assistant=0, support=0, vip=0, third=0):
    # A list filter, a short page and an empty result cannot change global message totals.
    state = call("workspace.snapshot", limit=1, query="no such contact")
    expected = dict(assistant=assistant, support=support, vip=vip, third=third)
    assert state["chatUnread"] == expected, (state["chatUnread"], expected)
    assert call("chat.unread") == expected
    return state


def check_rooms(call):
    counts(call)
    support = room(call, "support", "S")
    backup = room(call, "support", "S2")
    vip = room(call, "vip", "V")
    third = room(call, "third", "T", "对方名称")

    def add(seat, sender, text, outgoing=False):
        return call("assistant.room", **seat, op="record", sender=sender, text=text, outgoing=outgoing)

    first = add(support, "成员甲", "第一条")["messages"][-1]["id"]
    add(support, "成员乙", "第二条")
    add(support, "不应替代成员乙", "本机记录", True)
    add(backup, "成员丙", "同名群，另一账号")
    call("assistant.room", **backup, op="draft", text="待发送")
    add(vip, "成员丁", "VIP 来信")
    add(third, "忽略此字段", "三方来信")
    state = counts(call, support=3, vip=1, third=1)
    assert state["unreadCount"] == 0
    local, = call("assistant.rooms", role="support")["rooms"]
    assert local["account"] == "S" and local["sender"] == "成员乙"
    assert local["unread"] == 2 and local["outgoing"] and local["preview"] == "本机记录"
    key = dict(role="support", allAccounts=True)
    merged = call("assistant.rooms", **key)
    assert merged["account"] == "" and [r["account"] for r in merged["rooms"]] == ["S2", "S"]
    assert merged["rooms"][0]["draft"] and not merged["rooms"][0]["outgoing"]
    assert call("assistant.rooms", **key, filter="draft")["rooms"] == merged["rooms"][:1]
    assert call("assistant.rooms", **key, offset=1)["rooms"] == [local]
    assert call("assistant.rooms", **key, query="#" + str(local["id"]))["rooms"] == [local]
    assert call("assistant.rooms", role="third", allAccounts=True)["rooms"][0]["sender"] == third["name"]
    # Unread totals stay complete even when both incoming rooms fall off the visible page.
    for i in range(200):
        extra = call("assistant.room", role="support", account="S", op="create", name=f"独立群 {i}")
        call("assistant.room", role="support", account="S", id=extra["id"], op="record",
             outgoing=True, text="本机回复", receiptOnly=True)
    first_page = call("assistant.rooms", **key)
    assert first_page["more"] and len(first_page["rooms"]) == 200
    assert all(row["sender"] == "" and not row["unread"] for row in first_page["rooms"])
    assert call("assistant.rooms", **key, offset=200)["rooms"] == merged["rooms"]
    counts(call, support=3, vip=1, third=1)
    call("assistant.room", op="read", last=first, **support)
    call("assistant.room", op="read", last=first, **backup)
    counts(call, support=2, vip=1, third=1)
    call("assistant.room", op="read", last=call("assistant.room", **support)["through"], **support)
    assert [r["account"] for r in call("assistant.rooms", **key, filter="unread")["rooms"]] == ["S2"]
    delete(call, accounts(call)["S2"])
    counts(call, vip=1, third=1)
    assert [r["account"] for r in call("assistant.rooms", **key, query=support["name"], includeDeleted=True)["rooms"]] == ["S"]
    assert call("assistant.rooms", role="support", account="S2", includeDeleted=True)["rooms"][0]["id"] == backup["id"]


def check_group_replays(call, runtime):
    bind(call, "G", "support")
    device = HistoryDevice(runtime)
    seat = open_seat(call, device, "G", "support", SEAT_SELF)
    target = watch(call, seat, FIRST)
    at = int(time())
    for _ in range(2):
        device.incoming(FIRST, "本人消息", id="ME", author="我", outgoing=True, at=at+1)
        device.incoming(FIRST, "实时来信", id="LIVE", author="12025550134@s.whatsapp.net", at=at)
    live = wait(lambda: call("assistant.room", **target), lambda page: len(page["messages"]) == 2)
    assert live["unread"] == 1
    customer = call("customers.save", phone="+12025550134", name="Nisha")
    incoming, own = call("assistant.room", **target)["messages"]
    assert incoming["author"]["id"] == customer["id"] and incoming["author"]["name"] == "Nisha"
    assert incoming["sender"] == "+12025550134" and not own.get("author")
    call("customers.save", phone="12025550134", name="待核实")
    assert not call("assistant.room", **target)["messages"][0].get("author")
    counts(call, support=1, vip=1, third=1)
    # The phone can return an earlier message stamped in the very same second.
    # It must not replace the last live sender when the preview is our own reply.
    operation, command = request(call, device, target)
    device.reply(command, [dict(id="HISTORY", at=at, outgoing=False, body="补收的旧消息")])
    assert finish(call, operation)["added"] == 1
    row, = call("assistant.rooms", role="support", allAccounts=True, query=FIRST)["rooms"]
    assert row["outgoing"] and row["preview"] == "本人消息"
    assert row["unread"] == 1 and row["sender"] == "+12025550134", row
    call("assistant.room", **target, op="read", last=live["through"])
    counts(call, vip=1, third=1)
    call("device.stop", **seat)


def check_private(call, runtime):
    devices = []
    for code, owner in (("A", SELF), ("B", OTHER)):
        bind(call, code, "assistant")
        call("assistant.authorize", account=code, archive=True)
        device = HistoryDevice(runtime).profile(owner)
        ticket = call("device.probe", **grant(call, code), scope="all", me=owner, consent=True)["ticket"]
        assert poll(call, ticket)["phase"] == "ready"
        call("device.start", ticket=ticket, scope="all", background=True, confirm=True)
        until(lambda: device.commands("sync-settings"))
        device.emit("archive-ready")
        devices.append(device)
    a, b = devices
    now = int(time()) - 10
    a.private("来自 A", key="shared", at=now)
    a.private("来自 A", key="shared", at=now)
    b.private("来自 B", key="shared", at=now)
    a.private("第二条", key="second", at=now+1)
    a.private("己方", key="out", at=now+2, outgoing=True)
    a.emit("private-batch", texts=[dict(phone=CONTACT, body="静默历史", key="past", at=now-600, outgoing=False)])
    wait(lambda: call("workspace.snapshot"), lambda x: x["waitingCount"] == 5)
    state = counts(call, assistant=3, vip=1, third=1)
    assert state["unreadCount"] == 2
    assert [(r["account"], r["waiting"], r["unread"]) for r in state["privateCounts"]] == [("A", 4, 2), ("B", 1, 1)]
    waiting, = call("assistant.coverage", kind="inbox", account="A")["rows"]
    assert waiting["outgoingLast"] and waiting["outgoing"] and waiting["unreadMessages"] == 2
    pending = call("assistant.pending", account="B", phone=CONTACT)
    call("assistant.waitingRead", account="B", phone=CONTACT, generation=1, latestPendingId=pending["latestPendingId"])
    counts(call, assistant=2, vip=1, third=1)
    group_customer(call, "共有客户", CONTACT)
    assert counts(call, assistant=2, vip=1, third=1)["unreadCount"] == 1
    contact, = call("workspace.snapshot", account="A")["contacts"]
    assert contact["outgoing"] and contact["unreadMessages"] == 2 and contact["preview"] == "己方"
    thread = contact["threadId"]
    before = call("workspace.thread", threadId=thread)
    a.private("延迟入站", key="delayed", at=now-5)
    a.private("来自 A", key="shared", at=now)
    after = wait(lambda: call("workspace.thread", threadId=thread), lambda x: len(x["messages"]) == 5)
    assert call("workspace.read", threadId=thread, lastId=before["lastId"], latestInsert=before["latestInsert"])["stale"]
    counts(call, assistant=3, vip=1, third=1)
    call("workspace.read", threadId=thread, lastId=after["lastId"], latestInsert=after["latestInsert"])
    counts(call, vip=1, third=1)
    b.private("删除前的来信", key="archive", at=now+3)
    b.private("未关联来信", key="archive", at=now+4, phone="+12025550555")
    wait(lambda: call("chat.unread"), lambda x: x["assistant"] == 2)
    delete(call, accounts(call)["B"])
    assert counts(call, vip=1, third=1)["unreadCount"] == 2
    # Retired account history is still readable, without ghost unread badges.
    archived, = call("workspace.snapshot", account="B")["contacts"]
    pending, = call("assistant.coverage", kind="inbox", account="B")["rows"]
    assert all(not r["unread"] and not r["unreadMessages"] for r in (archived, pending))
    assert not call("workspace.snapshot", account="B", unreadOnly=True)["contacts"]
    assert not call("assistant.coverage", kind="inbox", account="B", unreadOnly=True)["rows"]
    call("session.lock", disconnect=True)
    call("chat.unread", expect_error="锁定")


if __name__ == "__main__":
    with temporary_device(FAKE) as runtime, TemporaryDirectory() as home, workspace(home, create=True) as call:
        check_rooms(call)
        check_group_replays(call, runtime)
        check_private(call, runtime)
    print("PASS whole inbox counts, per-seat sender and direction, pending migration and stale reads")
