"""Only a renewed direct scope may request the text between two live arrivals."""
from tempfile import TemporaryDirectory
from time import time

from capture import group_customer, workspace
from device import CONTACT, OTHER, SELF as MOBILE, grant, poll, rejected
from device_direct import temporary_device, until
from device_history import HistoryDevice, seed_private
from direct_groups import bind, open_seat
from outbound_changes import CHANGE_DEVICE
from private_changes import start
from private_submission import unlinked
from seat_online import FIRST, SELF, VIP, directory, draft, review, wait, watch
from send_live import wait_for_result


def check(call, runtime, role):
    group = role != "assistant"
    device = HistoryDevice(runtime)
    if group:
        bind(call, "S", role)
        seat = open_seat(call, device, "S", role, SELF if role == "support" else VIP)
        target = watch(call, seat, FIRST)
        ticket = seat["ticket"]
        read = lambda: call("assistant.room", **target)
        receive = lambda key, at: device.incoming(FIRST, key, id=key, at=at)
    else:
        target = seed_private(call)
        device.profile(MOBILE)
        scope = dict(scope="single", peer=CONTACT)
        ticket = call("device.probe", **grant(call), **scope, me=MOBILE, consent=True)["ticket"]
        assert poll(call, ticket)["phase"] == "ready"
        call("device.start", ticket=ticket, **scope, confirm=True, background=True)
        until(lambda: device.commands("add"))
        read = lambda: call("workspace.thread", **target)
        receive = lambda key, at: device.private(key, key=key, at=at)
    info = lambda: call("device.poll", ticket=ticket)

    def enable(value):
        row = info()
        args = {k: row[k] for k in ("ticket", "account", "role", "generation", "approval")}
        rejected(lambda: call("device.gapControl", **args, enabled=value), "授权|确认|变化")
        call("device.gapControl", **args, enabled=value, confirm=True)
        assert info()["gap"]["enabled"] == value

    def rotate():
        old = device.watch()[FIRST] if group else None
        device.emit("reconnecting")
        wait(info, lambda d: d["phase"] == "reconnecting")
        device.emit("online")
        if group:
            directory(call, seat)
            until(lambda: device.watch().get(FIRST) not in (None, old))
        wait(info, lambda d: d["phase"] == "online")

    def rows():
        return [m["text"] for m in read()["messages"]]

    assert not info()["gap"]["enabled"]
    enable(True)
    at = int(time()) + 1
    receive("A", at)
    until(lambda: "A" in rows())
    rotate()
    assert not device.commands("desktop-history")
    gap = info()["gap"]
    assert gap["started"] and gap["waiting"] == 1
    detail = {k: info()[k] for k in ("ticket", "account", "role", "generation", "approval")}
    detail["gapId"] = gap["marker"]
    scoped, = call("device.gapDetails", **detail)["rows"]
    assert scoped["state"] == "waiting" and not scoped["retryable"]
    assert FIRST not in str(scoped) and CONTACT not in str(scoped)
    rejected(lambda: call("device.gapDetails", **(detail | dict(generation=999))), "授权|变化")
    # A link that drops again before its first live arrival has no newer
    # anchor. The original authorized window must remain recoverable.
    if role == "support":
        # A replay of the boundary itself is not a new arrival either.
        receive("A", at)
        wait(info, lambda row: row["duplicate"] == 1)
    rotate()
    resumed = info()["gap"]
    assert resumed["waiting"] == 1 and resumed["marker"] == gap["marker"], resumed
    assert call("device.syncOverview")["rows"][0]["gapCount"] == 1
    assert not device.commands("desktop-history")
    receive("C", at + 2)
    command = device.request()
    assert command["anchor"]["key"] == "C"
    if role == "vip":
        # A timeout can be retried only from the exact same live window, with
        # explicit consent. Duplicate clicks and stale sessions cannot enqueue.
        device.reply(command, [], result="timeout")
        expired = wait(info, lambda d: d["gap"]["review"] == 1)
        detail["approval"] = expired["approval"]
        row, = call("device.gapDetails", **detail)["rows"]
        assert row["key"] == scoped["key"] and row["reason"] == "timeout" and row["retryable"]
        retry = detail | dict(key=row["key"])
        rejected(lambda: call("device.gapRetry", **retry), "授权|变化")
        retry["confirm"] = True
        for wrong in (dict(key="x"), dict(gapId=-1), dict(approval=-1)):
            rejected(lambda: call("device.gapRetry", **(retry | wrong)), "授权|变化")
        call("device.gapRetry", **retry)
        rejected(lambda: call("device.gapRetry", **retry), "授权|变化")
        device.reply(command, ["stale"])
        again = device.request(1)
        assert command["anchor"] == again["anchor"] and command["request"] != again["request"]
        command = again
    reply = [dict(id=k, at=t, outgoing=False, body=k) for k, t in (("A", at), ("B", at+1))]
    device.reply(command, reply)
    done = wait(info, lambda d: d["gap"]["checked"] == 1)
    assert done["gap"]["added"] == 1 and rows() == ["A", "B", "C"]
    assert not call("device.syncOverview")["rows"][0]["gapCount"]
    assert call("chat.unread")[role] == 3
    assert not device.commands("group-read") and not device.commands("desktop-read")
    assert not device.commands("group-send") and not device.commands("send")
    # One page is insufficient. Continue from the earliest returned original
    # while accepting same-second IDs, never the globally oldest local message.
    if group:
        rotate()
        receive("D", at + 4)
        head = device.request(2 if role == "vip" else 1)
        assert head["anchor"]["key"] == "D"
        batch = [dict(id=f"p{i}", at=at+3, outgoing=False, body=f"p{i}") for i in range(50)]
        device.reply(head, batch)
        second = device.request(3 if role == "vip" else 2)
        assert second["anchor"]["key"] == "p49"
        device.reply(second, [dict(id="C", at=at+2, outgoing=False, body="C"), batch[0]])
        done = wait(info, lambda d: d["gap"]["checked"] == 1)
        assert done["gap"]["added"] == 50 and call("chat.unread")[role] == 54
    rotate()
    receive("E", at + 4)
    late = device.request(4 if role == "vip" else 3 if group else 1)
    enable(False)
    device.reply(late, ["revoked"])
    receive("F", at + 5)
    until(lambda: "F" in rows())
    assert "revoked" not in rows()
    rotate()
    receive("G", at + 6)
    until(lambda: "G" in rows())
    assert len(device.commands("desktop-history")) == (5 if role == "vip" else 4 if group else 2)
    assert not info()["gap"]["started"] and not info()["gap"]["marker"]
    rejected(lambda: call("device.gapDetails", **detail), "授权|变化")
    assert not call("device.list")["errors"]
    summary, = call("device.syncOverview")["rows"]
    assert summary["gapCount"] == 1 and summary["gapSince"]
    receipt = {k: summary[k] for k in ("account", "generation", "role", "gapId")}
    rejected(lambda: call("device.gapReviewed", **receipt), "授权|确认|变化")
    call("device.gapReviewed", **receipt, confirm=True)
    rejected(lambda: call("device.gapReviewed", **receipt, confirm=True), "授权|确认|变化")
    assert not call("device.syncOverview")["rows"][0]["gapCount"]
    if role == "support":
        # A continuation anchor may be a third participant. Revocation during
        # that page must stop the request even if both live senders remain valid.
        enable(True)
        receive("X", at+7)
        until(lambda: "X" in rows())
        rotate()
        receive("Z", at+10)
        first = device.request(4)
        device.reply(first, [dict(id="CURSOR", at=at+9, body="cursor", outgoing=False,
                                  author="12025550177@s.whatsapp.net")])
        second = device.request(5)
        assert second["anchor"]["key"] == "CURSOR"
        call("maintenance.exclude", phone="+12025550177")
        device.reply(second, [dict(id="X", at=at+7, body="X", outgoing=False),
                              dict(id="AFTER", at=at+8, body="after exclusion", outgoing=False)])
        wait(info, lambda row: row["gap"]["review"] == 1)
        assert "after exclusion" not in rows()
        assert call("device.syncOverview")["rows"][0]["gapCount"] == 1


def overlapping(call, runtime):
    """A second contact arrives during a brief reconnect. The first gap still needs its original key."""
    target = seed_private(call)
    group_customer(call, "另一位联系人", OTHER)
    device = HistoryDevice(runtime).profile(MOBILE)
    ticket = call("device.probe", **grant(call), scope="customers", me=MOBILE, consent=True)["ticket"]
    assert poll(call, ticket)["phase"] == "ready"
    call("device.start", ticket=ticket, scope="customers", confirm=True, background=True)
    assert set(until(lambda: device.commands("sync-settings"))[0]["known"]) == {CONTACT, OTHER}
    info = lambda: call("device.poll", ticket=ticket)
    access = {key: info()[key] for key in ("account", "generation", "role", "ticket", "approval")}
    call("device.gapControl", **access, enabled=True, confirm=True)

    def rotate():
        device.emit("reconnecting")
        wait(info, lambda d: d["phase"] == "reconnecting")
        device.emit("online")
        return wait(info, lambda d: d["phase"] == "online")["gap"]

    at = int(time())
    device.private("first", key="FIRST", at=at)
    wait(info, lambda d: d["linked"] == 1)
    before = rotate()
    device.private("other", phone=OTHER, key="OTHER", at=at + 1)
    wait(info, lambda d: d["linked"] + d["pending"] == 2)
    resumed = rotate()
    assert resumed["marker"] == before["marker"] and resumed["waiting"] == 2, resumed
    device.private("last", key="LAST", at=at + 3)
    cmd = device.request()
    assert cmd["phone"] == CONTACT and cmd["anchor"]["key"] == "LAST"
    first = dict(id="FIRST", body="first", outgoing=False, at=at)
    middle = dict(id="MID", body="middle", outgoing=False, at=at + 2)
    device.reply(cmd, [first, middle], partial=True)
    current = wait(info, lambda d: d["gap"]["review"] == 1)
    assert current["gap"]["checked"] == 0 and current["gap"]["added"] == 1
    access.update(approval=current["approval"], gapId=resumed["marker"])
    details = call("device.gapDetails", **access)["rows"]
    row, = [r for r in details if r["reason"] == "identity"]
    assert row["retryable"]
    call("device.gapRetry", **access, key=row["key"], confirm=True)
    retry = device.request(1)
    assert retry["anchor"] == cmd["anchor"] and retry["request"] != cmd["request"]
    # Even when every known row predates the gap the unresolved page
    # remains retryable. Do not save a row outside the approved interval.
    device.reply(retry, [dict(id="OLDER", body="older", outgoing=False, at=at-1)], partial=True)
    wait(info, lambda d: d["gap"]["review"] == 1)
    call("device.gapRetry", **access, key=row["key"], confirm=True)
    final = device.request(2)
    assert final["anchor"] == cmd["anchor"] and final["request"] != retry["request"]
    device.reply(final, [first, dict(id="RECOVERED", body="recovered", outgoing=False, at=at+1), middle])
    wait(info, lambda d: d["gap"]["checked"] == 1 and d["gap"]["added"] == 2)
    assert [m["text"] for m in call("workspace.thread", **target)["messages"]] == [
        "first", "recovered", "middle", "last"]
    assert call("device.syncOverview")["rows"][0]["gapCount"] == 1
    assert not device.commands("desktop-read") and not device.commands("send")
    call("device.stop", ticket=ticket)


def restart(home, runtime):
    with workspace(home, create=True) as call:
        target = seed_private(call)
        device = HistoryDevice(runtime).profile(MOBILE)
        scope = dict(scope="single", peer=CONTACT)
        ticket = call("device.probe", **grant(call), **scope, me=MOBILE, consent=True)["ticket"]
        assert poll(call, ticket)["phase"] == "ready"
        call("device.start", ticket=ticket, **scope, confirm=True, background=True, resume=True)
        until(lambda: device.commands("add"))
        info = lambda: call("device.poll", ticket=ticket)
        access = dict(account="A", generation=1, role="assistant")
        call("device.gapControl", **access, ticket=ticket, enabled=True, confirm=True, approval=info()["approval"])
        at = int(time())
        device.private("first", key="FIRST", at=at)
        wait(info, lambda r: r["linked"] == 1)
        device.emit("reconnecting")
        wait(info, lambda r: r["phase"] == "reconnecting")
        device.emit("online")
        wait(info, lambda r: r["phase"] == "online")
        device.private("last", key="LAST", at=at+3)
        device.reply(device.request(), [dict(id="MID", at=at+2, body="kept", outgoing=False)])
        expired = device.request(1)
        summary, = call("device.syncOverview")["rows"]
        assert summary["gapCount"] == 1 and CONTACT not in str(summary) and "kept" not in str(summary)
        receipt = dict(access, gapId=summary["gapId"], confirm=True)
        rejected(lambda: call("device.gapReviewed", **receipt), "授权|确认|变化|进行")

    with workspace(home) as call:
        current = HistoryDevice(runtime).profile(MOBILE)
        assert call("device.resume", **access)["started"]
        until(lambda: current.commands("add"))
        row, = call("device.list")["rows"]
        assert not row["gap"]["enabled"]
        current.reply(expired, ["expired"])
        current.private("new", key="NEW", at=at+4)
        wait(lambda: call("chat.unread"), lambda n: n["assistant"] == 4)
        assert [m["text"] for m in call("workspace.thread", **target)["messages"]] == ["first", "kept", "last", "new"]
        assert not current.commands("desktop-history") and not current.commands("desktop-read")
        assert call("device.syncOverview")["rows"][0]["gapId"] == receipt["gapId"]
        call("device.stop", ticket=row["ticket"])
        call("assistant.authorize", account="A", archive=False)
        assert not call("device.syncOverview")["rows"][0]["gapCount"]
        rejected(lambda: call("device.gapReviewed", **receipt), "授权|确认|变化")
        call("assistant.authorize", account="A", archive=True)
        assert call("device.syncOverview")["rows"][0]["gapCount"] == 1
        old = grant(call)
        call("maintenance.account", operation="revoke", role="assistant", code="A", revision=old["revision"], confirm=True)
        assert not call("device.syncOverview")["rows"]
        rejected(lambda: call("device.resume", **access), "授权|变化")
        call("maintenance.account", operation="bind", role="assistant", code="A", binding="replacement",
             scope="all", transport="device", revision=old["revision"]+1, expect_error="请使用新编号")
        bind(call, "B", "assistant")
        call("assistant.authorize", account="B", archive=True)
        summary, = call("device.syncOverview")["rows"]
        assert summary["account"] == "B" and not summary["gapCount"]
        for owner in (access, dict(account="B"), dict(generation=2)):
            rejected(lambda: call("device.gapReviewed", **(receipt | owner)), "变化")


def unresolved(call, runtime):
    bind(call, "S", "support")
    device = HistoryDevice(runtime)
    seat = open_seat(call, device, "S", "support", SELF, send=True)
    target = watch(call, seat, FIRST)
    proof = review(call, draft(call, target, "interrupt"))
    call("seat.send", **proof)
    assert wait(lambda: call("seat.poll", **proof), lambda r: r["phase"] != "sending")["phase"] == "unknown"
    device.incoming(FIRST, "external body", id="R")
    message, = wait(lambda: call("assistant.room", **target), lambda page: page["unread"] == 1)["messages"]
    summary, = call("device.syncOverview")["rows"]
    args = {k: summary[k] for k in ("account", "generation", "role")}
    assert "external body" not in str(summary) and summary["unconfirmed"] == 1
    rejected(lambda: call("device.syncDetails", **(args | dict(generation=-1))), "变化")
    row, = call("device.syncDetails", **args)["rows"]
    assert row["kind"] == "room" and row["available"] and row["label"]
    assert all(word not in str(row) for word in ("external body", "interrupt", FIRST, proof["operation"]))
    nav = call("device.syncDetails", **args, locate=True, key=row["key"])
    # The only stored message is unrelated. Open the room without selecting it.
    assert nav["roomId"] == target["id"] and nav["roomAnchor"] == 0
    assert call("assistant.room", **target)["unread"] == 1
    assert len(device.commands("group-send")) == 1 and not device.commands("group-read")
    rejected(lambda: call("device.syncDetails", **args, locate=True, key="0"*64), "变化")
    # A matching copy with no server ACK can be located, but cannot confirm success.
    device.incoming(FIRST, "interrupt", id=device.commands("group-send")[0]["id"], outgoing=True, author="我", ack=0)
    echo = wait(lambda: call("assistant.room", **target), lambda page: len(page["messages"]) == 2)["messages"][-1]
    nav = call("device.syncDetails", **args, locate=True, key=row["key"])
    assert nav["roomAnchor"] == echo["id"] and echo["id"] != message["id"]
    assert call("device.syncOverview")["rows"][0]["unconfirmed"] == 1


def changed(call, runtime):
    target, device, ticket = start(call, runtime)
    device.private("original", outgoing=True, key="ORIGINAL", at=int(time())-30, ack=2)
    device.private("not the target", key="LATEST")
    page = wait(lambda: call("workspace.thread", **target), lambda state: len(state["messages"]) == 2)
    identity = dict(target, generation=page["generation"], messageId=page["messages"][0]["id"],
                    expectedText="original", change="edit", text="replacement")
    operation = call("send.changePrepare", **identity)["operation"]
    result = call("send.changeStart", operation=operation, confirm=True, **identity)
    until(lambda: device.commands("desktop-change"))
    device.emit("reconnecting")
    wait_for_result(call, result, "unknown")
    call("device.stop", ticket=ticket)
    args = dict(account="A", role="assistant", generation=page["generation"])
    row, = call("device.syncDetails", **args)["rows"]
    assert row["edited"] and row["available"] and row["kind"] == "thread"
    assert all(word not in str(row) for word in ("original", "replacement", CONTACT, operation))
    nav = call("device.syncDetails", **args, key=row["key"], locate=True)
    assert nav["messageId"] == identity["messageId"] and nav["threadId"] == target["threadId"]
    assert nav["customerId"] == target["customerId"] and call("chat.unread")["assistant"] == 1
    call("assistant.authorize", account="A", archive=False)
    rejected(lambda: call("device.syncDetails", **args, key=row["key"], locate=True), "变化")


def echoed(call, runtime):
    target, device, ticket = start(call, runtime)
    state = call("workspace.thread", **target)
    args = dict(account="A", role="assistant", generation=state["generation"])
    body = "uncertain original"
    call("workspace.draft", **target, text=body)
    proof = dict(target, generation=state["generation"], expectedDraft=body, expectedFile="", lastId=0)
    operation = call("send.prepare", **proof)["operation"]
    reply = call("send.start", **proof, operation=operation, confirm=True)
    key = until(lambda: device.commands("send"))[0]["id"]
    device.private(body, key=key, outgoing=True, ack=0)
    device.emit("reconnecting")
    wait_for_result(call, reply, "unknown")
    call("device.stop", ticket=ticket)
    row, = call("device.syncDetails", **args)["rows"]
    assert not row["edited"] and row["available"] and body not in str(row)
    nav = call("device.syncDetails", **args, key=row["key"], locate=True)
    saved = call("workspace.thread", **target)
    assert nav["messageId"] == saved["messages"][0]["id"] and nav["threadId"] == target["threadId"]
    assert saved["draft"] == body and saved["deliveryWarning"] and len(device.commands("send")) == 1


def waiting(call, runtime):
    unlinked(call, runtime)
    summary, = call("device.syncOverview")["rows"]
    args = {k: summary[k] for k in ("account", "generation", "role")}
    row, = call("device.syncDetails", **args)["rows"]
    assert row["kind"] == "waiting" and row["available"]
    assert CONTACT not in str(row) and "third pending" not in str(row)
    nav = call("device.syncDetails", **args, locate=True, key=row["key"])
    assert nav["phone"] == CONTACT and nav["kind"] == "waiting"


if __name__ == "__main__":
    with temporary_device(CHANGE_DEVICE) as runtime:
        with TemporaryDirectory() as home:
            restart(home, runtime)
        for run in (changed, echoed, unresolved, waiting, overlapping):
            with TemporaryDirectory() as home, workspace(home, create=True) as call:
                run(call, runtime)
        for channel in ("assistant", "support", "vip"):
            with TemporaryDirectory() as home, workspace(home, create=True) as call:
                check(call, runtime, channel)
    print("PASS scoped reconnect gap requests, endpoint verification, revocation and no read/send side effects")
