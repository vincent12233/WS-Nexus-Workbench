"""M1 regression baseline. Six local fake devices, one disposable encrypted Bridge."""
import json
from tempfile import TemporaryDirectory
from time import time

from capture import group_customer, workspace
from device import CONTACT, OTHER, grant, poll
from device_direct import temporary_device, until
from device_history import HistoryDevice
from direct_groups import FAKE, Fixture, bind, open_seat
from group_sync import GRANT, SELF as MONITOR, wait_background
from seat_online import FIRST, SELF, VIP, draft, review, wait, watch


def check(call, runtime):
    rows = []

    def record(role, alias, scenario, observed, expected):
        assert observed == expected, (role, alias, scenario, observed, expected)
        rows.append(dict(mode="bridge", role=role, accountAlias=alias, scenario=scenario,
                         observed=observed, source="simulated"))

    customer = group_customer(call, "同一客户", CONTACT)
    private = {}
    for index, code in enumerate(("A", "B", "T")):
        role = "third" if code == "T" else "assistant"
        bind(call, code, role)
        call("assistant.authorize", account=code, role=role, archive=True)
        owner = f"+120255502{index:02}"
        device = HistoryDevice(runtime).profile(owner)
        scope = dict(scope="single", peer=CONTACT, role=role)
        ticket = call("device.probe", **grant(call, code), **scope, me=owner, consent=True)["ticket"]
        assert poll(call, ticket)["phase"] == "ready"
        call("device.start", **scope, ticket=ticket, background=True, confirm=True)
        assert until(lambda: device.commands("add"))[0]["phone"] == CONTACT
        device.emit("archive-ready")
        device.private("outside", phone=OTHER, key="OUTSIDE")
        stamp = int(time())
        for _ in range(2):
            device.private(code, key="SHARED", at=stamp)
        private[code] = device

    def received():
        status = call("device.list")
        assert not status["errors"]
        return status["rows"]

    status = wait(received, lambda items: len(items) == 3 and all(r["duplicate"] >= 1 for r in items))
    targets = {}
    for item in sorted(status, key=lambda row: row["account"]):
        code, role = item["account"], item["role"]
        record(role, code, "received/duplicate", [item["liveReceived"], item["duplicate"]], [1, 1])
        record(role, code, "send/autoRead", [item["send"], item["autoRead"]], [False, False])
        contacts = call("workspace.snapshot", inboxPage=True, role=role)["contacts"]
        row, = [r for r in contacts if r["account"] == code]
        assert row["id"] == customer["id"]
        target = dict(account=code, role=role, customerId=row["id"], threadId=row["threadId"])
        targets[code] = target
        page = call("workspace.thread", **target)
        record(role, code, "private messages", [m["text"] for m in page["messages"]], [code])
        call("workspace.draft", **target, text="draft-" + code)
        call("send.prepare", **target, phone=CONTACT, expect_error="只允许接收")
        call("send.prepare", **target, phone=OTHER, expect_error="范围")
        assert not private[code].commands("send")

    assert len({t["threadId"] for t in targets.values()}) == 3
    assert call("workspace.snapshot")["waitingCount"] == 0
    drafts = []
    for code in ("A", "B", "T", "A"):
        target = targets[code]
        page = call("workspace.thread", **target)
        drafts.append(page["draft"])
    record("assistant", "A", "switch A/B/T/A", drafts, ["draft-A", "draft-B", "draft-T", "draft-A"])
    call("workspace.read", **targets["A"], lastId=page["lastId"], latestInsert=page["latestInsert"])
    call("workspace.attachDraft", **targets["A"], phone=CONTACT, generation=page["generation"],
         version=customer["version"], lastId=page["lastId"], expectedDraft=page["draft"], expectedFile="",
         filename="pending.txt", data="aGk=")
    record("assistant", "A", "unsubmitted attachment",
           [bool(call("workspace.thread", **targets[c])["draftFile"]) for c in ("A", "B")], [True, False])

    rooms = {}
    for code, role, owner in (("S", "support", SELF), ("V", "vip", VIP)):
        bind(call, code, role)
        device = Fixture(runtime)
        seat = open_seat(call, device, code, role, owner, send=code == "S")
        room = watch(call, seat, FIRST)
        device.incoming(FIRST, code, id="SAME-GROUP-ID")
        page = wait(lambda: call("assistant.room", **room), lambda p: p["messages"])
        record(role, code, "same group, separate messages", [m["text"] for m in page["messages"]], [code])
        rooms[code] = room
    assert rooms["S"]["id"] != rooms["V"]["id"]
    record("assistant", "A", "unread after reading only A", call("chat.unread"),
           dict(assistant=1, third=1, support=1, vip=1))
    support = call("assistant.room", **rooms["S"])
    call("assistant.room", **rooms["S"], op="read", last=support["through"])
    proof = review(call, draft(call, rooms["S"], "interrupt"))
    call("seat.send", **proof)
    result = wait(lambda: call("seat.poll", **proof), lambda r: r["phase"] != "sending")
    record("support", "S", "interrupted delivery", result["phase"], "unknown")
    assert call("assistant.room", **rooms["S"])["needsReview"]
    assert not call("assistant.room", **rooms["V"])["needsReview"]

    bind(call, "", "monitor")
    monitor = Fixture(runtime).profile(MONITOR)
    ticket = call("groupSync.probe", **GRANT, transport="device", me=MONITOR, consent=True)["ticket"]
    wait(lambda: call("groupSync.poll", ticket=ticket), lambda r: r["phase"] == "ready")
    call("groupSync.start", ticket=ticket, phone=MONITOR, confirm=True,
         background=True, interval=15, confirmBackground=True)
    sync = wait_background(call, lambda s: s["errors"] or s["rows"] and s["rows"][0]["phase"] == "waiting")
    assert not sync["errors"] and not monitor.commands("watch-groups") and not monitor.commands("monitor-action")
    record("monitor", "M", "chat receivers / monitor jobs", [len(received()), len(sync["rows"])], [5, 1])
    assert all(row["account"] in targets or row["account"] in rooms for row in received())
    assert call("workspace.snapshot")["customerCount"] == 1
    return rows


if __name__ == "__main__":
    with temporary_device(FAKE) as runtime, TemporaryDirectory() as home, workspace(home, create=True) as call:
        print(json.dumps(check(call, runtime), indent=2))
