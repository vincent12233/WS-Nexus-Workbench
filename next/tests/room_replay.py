"""Out-of-order group ACKs and conflicting replays in disposable, offline workspaces."""
from tempfile import TemporaryDirectory
from time import time

from capture import workspace
from device_direct import temporary_device, until
from device_history import HistoryDevice, finish, request
from direct_groups import FAKE, bind, open_seat
from seat_online import FIRST, SECOND, SELF, Server, connect, directory, draft, review, settled, wait, watch

# The test supplies the send confirmation after an unrelated copy with the same ID.
HELD = FAKE.replace("if(file)assert(text.length<=1024)", "if(text==='hold')continue")


def check_direct(call, runtime):
    bind(call, "S", "support")
    device = HistoryDevice(runtime)
    seat = open_seat(call, device, "S", "support", SELF, send=True)
    one, two = watch(call, seat, FIRST), watch(call, seat, SECOND)
    token = until(lambda: device.watch().get(FIRST))

    def outgoing(group, key, text, **extra):
        device.incoming(group, text, id=key, outgoing=True, author="我", **extra)

    def ack(key, status):
        device.emit("desktop-ack", id=key, token=token, jid=FIRST, ack=status, outgoing=True)

    def read(room=one):
        return call("assistant.room", **room)

    def labels(room=one):
        return {m["text"]: m["delivery"] for m in read(room)["messages"]}

    outgoing(FIRST, "barrier", "probe")
    wait(labels, lambda rows: "probe" in rows)
    ack("live", 3)
    ack("live", 2)
    ack("old", 2)
    ack("unwatched", 3)
    ack("barrier", 1)  # Wait for the earlier receipts to leave the reader's queue.
    wait(labels, lambda rows: rows.get("probe") == "服务器已接收")
    outgoing(SECOND, "live", "foreign")
    other = wait(lambda: labels(two), lambda rows: "foreign" in rows)
    assert other["foreign"] == "已同步 · 无回执", other
    device.incoming(FIRST, "incoming", id="live")
    outgoing(FIRST, "live", "outgoing", ack=2)
    outgoing(FIRST, "embedded", "inline", ack=4)
    rows = wait(labels, lambda r: "inline" in r)
    assert rows["incoming"] == "" and rows["outgoing"] == rows["inline"] == "已有成员已读", rows
    assert read()["unread"] == 1

    operation, command = request(call, device, one)
    at = command["anchor"]["at"]
    device.reply(command, [dict(id="old", outgoing=True, body="history", at=at-10),
                           dict(id="barrier", outgoing=True, body="conflict", at=at)])
    saved = finish(call, operation)
    assert saved["added"] == saved["skipped"] == 1 and read()["unread"] == 1, saved
    assert labels()["history"] == "已有成员收到" and "conflict" not in labels()

    device.incoming(FIRST, "different text", id="live")
    device.incoming(FIRST, "incoming", id="live", author="1234@lid")
    device.incoming(SECOND, "still here")
    wait(lambda: labels(two), lambda r: "still here" in r)
    state = call("device.poll", **seat)
    assert state["invalid"] == 3 and "冲突" in state["notice"] and not call("device.list")["errors"], state
    assert labels()["incoming"] == "" and "different text" not in labels() and read()["unread"] == 1

    call("seat.unwatch", **one)
    watch(call, seat, FIRST, one["id"])
    token = until(lambda: (t := device.watch().get(FIRST)) and t != token and t)
    outgoing(FIRST, "unwatched", "new grant")
    assert wait(labels, lambda r: "new grant" in r)["new grant"] == "已同步 · 无回执"
    ack("stale", 3)
    ack("barrier", 2)
    wait(labels, lambda rows: rows.get("probe") == "已有成员收到")
    device.emit("reconnecting")
    wait(lambda: call("device.poll", **seat), lambda r: r["phase"] == "reconnecting")
    device.emit("online")
    directory(call, seat)
    until(lambda: device.watch().get(FIRST) not in (None, token))
    outgoing(FIRST, "stale", "new connection")
    assert wait(labels, lambda r: "new connection" in r)["new connection"] == "已同步 · 无回执"

    # Receiving may skip an inconsistent echo, but a send must never adopt it.
    call("assistant.room", **one, op="read", last=read()["through"])
    proof = review(call, draft(call, one, "hold"))
    call("seat.send", **proof)
    key = until(lambda: device.commands("group-send"))[-1]["id"]
    outgoing(FIRST, key, "other text")
    wait(labels, lambda rows: "other text" in rows)
    outgoing(FIRST, key, "hold", submitted=True)
    report = wait(lambda: call("seat.poll", **proof), lambda row: row["phase"] != "sending")
    assert report["phase"] == "unknown" and read()["draft"] == "hold" and "hold" not in labels(), report
    assert len(device.commands("group-send")) == 1

    # The right group and command ID do not turn another member into our sender.
    call("assistant.room", **two, op="read", last=read(two)["through"])
    proof = review(call, draft(call, two, "hold"))
    call("seat.send", **proof)
    key = until(lambda: device.commands("group-send")[1:])[0]["id"]
    device.incoming(SECOND, "hold", id=key, outgoing=True, author="12025550133@s.whatsapp.net", submitted=True)
    report = wait(lambda: call("seat.poll", **proof), lambda row: row["phase"] != "sending")
    assert report["phase"] == "unknown" and read(two)["draft"] == "hold" and "hold" not in labels(two), report
    assert len(device.commands("group-send")) == 2
    call("device.stop", **seat)


def check_waha(call, server):
    call("maintenance.account", operation="bind", code="S", role="support", binding="席位", scope="all")
    server.messages["support", FIRST] = []
    original = server.incoming("support", FIRST, "original", stamp=int(time())-30)
    seat = connect(call, server)
    previous = settled(call, seat)["rounds"]
    room = watch(call, seat, FIRST)
    previous = settled(call, seat, previous)["rounds"]
    original["body"] = "conflict"
    server.incoming("support", FIRST, "new")
    call("device.now", **seat)
    state = settled(call, seat, previous)
    assert state["invalid"] == 1 and "冲突" in state["notice"], state
    page = call("assistant.room", **room)
    assert [m["text"] for m in page["messages"]] == ["original", "new"] and page["unread"] == 1, page
    call("device.stop", **seat)


if __name__ == "__main__":
    with temporary_device(HELD) as runtime, TemporaryDirectory() as home, workspace(home, create=True) as call:
        check_direct(call, runtime)
    with Server() as server, TemporaryDirectory() as home, workspace(home, create=True) as call:
        check_waha(call, server)
    print("PASS group replay isolation, early partial receipts, scope renewal, strict send and WAHA conflicts")
