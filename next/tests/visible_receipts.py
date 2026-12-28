"""Synthetic device only: local read is independent of opt-in, scoped, visible WhatsApp receipts."""
from tempfile import TemporaryDirectory
from time import time

from capture import group_customer, workspace
from device import CONTACT, OTHER, SELF, grant, poll
from device_direct import temporary_device, until
from device_history import HistoryDevice
from device_self_read import badge
from direct_groups import FAKE, bind
from seat_online import wait


# The real helper validates the inbound key cache. This fixture records which exact keys
# the desktop authorized, and never sends anything to WhatsApp.
SCRIPT = FAKE.replace("    if(assistant && ['send'", """
    if(assistant && q.action==='desktop-cancel-read')continue
    if(assistant && q.action==='desktop-read'){
        if(['PAUSE','SLOW','BLOCK','LONG-00'].includes(q.originalId))continue
        assert.equal(q.connectionId,connectionId)
        if(q.originalId==='UNCERTAIN'){
            emit('private-command-error',{id:q.id,dispatched:true})
            continue
        }
        emit('private-read',{id:q.id,phone:q.phone,originalId:q.originalId})
        continue
    }
    if(assistant && ['send'""")


def check(call, runtime, role, enable):
    account = "T" if role == "third" else "A"
    scope = dict(account=account, role=role)
    bind(call, account, role)
    call("assistant.authorize", **scope, archive=True)
    device = HistoryDevice(runtime).profile(SELF)
    ticket = call("device.probe", **grant(call, account), role=role, scope="all", me=SELF, consent=True)["ticket"]
    assert poll(call, ticket)["phase"] == "ready"
    call("device.start", ticket=ticket, scope="all", role=role, background=True, confirm=True,
         send=True, autoRead=enable)
    until(lambda: device.commands("sync-settings"))
    device.emit("archive-ready")
    info = lambda: call("device.list")["rows"][0]
    row = wait(info, lambda d: not d["archiveWaiting"])
    assert row["autoRead"] == enable
    peer = dict(scope, phone=CONTACT)
    opt = dict(readTicket=ticket, readApproval=row["approval"])
    commands = lambda: device.commands("desktop-read")
    device.private("not visible", key="HIDDEN")
    device.private("visible", key="VISIBLE")
    device.private("withdrawn", key="REVOKED")
    badge(call, role, 3)
    device.emit("desktop-change", id="REVOKED", phone=CONTACT, outgoing=False, body="", at=int(time()), change="revoke")
    wait(lambda: call("assistant.pending", **peer), lambda p: any(m["body"] == "[消息已撤回]" for m in p["rows"]))
    pending = call("assistant.pending", **peer)
    visible = [m["id"] for m in pending["rows"] if m["body"] != "not visible"]
    selection = dict(peer, **opt, latestPendingId=pending["latestPendingId"], generation=row["generation"],
                     visible=visible, readIds=visible)
    call("assistant.waitingRead", **selection)
    call("assistant.waitingRead", **selection)
    badge(call, role, 1)
    if enable:
        cmd = until(commands)[0]
        assert cmd["originalId"] == "VISIBLE" and not cmd["additionalIds"]
    group_customer(call, "客户", CONTACT)
    device.private("online", key="ONE")
    device.private("online too", key="TWO")
    device.private("my phone", key="OWN", outgoing=True)
    badge(call, role, 3)
    contact = call("workspace.snapshot", **scope)["contacts"][0]
    thread = dict(peer, threadId=contact["threadId"], customerId=contact["id"])

    def selection():
        page = call("workspace.thread", **thread)
        ids = [m["id"] for m in page["messages"] if m["text"] != "not visible"]
        return dict(thread, **opt, lastId=page["lastId"], latestInsert=page["latestInsert"], readIds=ids)

    old = selection()
    device.private("late file", key="LATE", at=int(time()) - 500)
    badge(call, role, 4)
    assert call("workspace.read", **old)["stale"]
    current = selection()
    call("workspace.read", **current)
    call("workspace.read", **current)
    badge(call, role, 0)
    if enable:
        result = wait(commands, lambda r: len(r) == 2, timeout=6)[1]
        assert result["phone"] == CONTACT
        assert sorted([result["originalId"], *result["additionalIds"]]) == ["LATE", "ONE", "TWO"]
        assert not wait(info, lambda r: r["readSubmitted"] == 4)["readIssue"]
    else:
        assert info()["readSubmitted"] == 0
    device.private("expired approval", key="BAD")
    badge(call, role, 1)
    call("workspace.read", **(selection() | dict(readApproval=-10)))
    badge(call, role, 0)
    device.private("previous account", key="OTHER")
    badge(call, role, 1)
    call("workspace.read", **(selection() | dict(readTicket="0"*32)))
    badge(call, role, 0)
    if enable and role == "third":
        device.private("awaiting privacy check", key="PAUSE")
        badge(call, role, 1)
        call("workspace.read", **selection())
        pending = wait(commands, lambda c: len(c) == 3)[-1]
        call("session.lock")
        cancelled = until(lambda: device.commands("desktop-cancel-read"))[0]
        assert pending["id"] == cancelled["id"] and pending["connectionId"] == cancelled["connectionId"]
        return
    if enable:
        # The helper handles only one privacy check at a time. Switching peers
        # during that check must not drop the next receipt or stall local reads.
        device.private("still checking", key="SLOW")
        badge(call, role, 1)
        call("workspace.read", **selection())
        slow = wait(commands, lambda r: len(r) == 3)[-1]
        assert slow["originalId"] == "SLOW"
        device.private("second chat", key="SECOND", phone=OTHER)
        badge(call, role, 1)
        other = call("assistant.pending", **scope, phone=OTHER)
        ids = [m["id"] for m in other["rows"]]
        call("assistant.waitingRead", **scope, **opt, phone=OTHER, generation=row["generation"],
             latestPendingId=other["latestPendingId"], visible=ids, readIds=ids)
        badge(call, role, 0)
        assert len(commands()) == 3, commands()
        device.emit("private-read", id=slow["id"], phone=CONTACT, originalId="SLOW")
        result = wait(commands, lambda r: len(r) == 4)[-1]
        assert result["originalId"] == "SECOND" and result["phone"] == OTHER
        # Browsing an older unmatched page can mark it locally. Never transmit
        # its IDs as if they were visible at the bottom of the latest page.
        for i in range(51):
            device.private("pending "+str(i), key="OLD-"+str(i), phone=OTHER)
        badge(call, role, 51)
        page = call("assistant.pending", **scope, phone=OTHER, offset=50)
        before = [m["id"] for m in page["rows"] if m["unread"]]
        assert len(before) == 1
        call("assistant.waitingRead", **scope, **opt, phone=OTHER, generation=row["generation"],
             latestPendingId=page["latestPendingId"], visible=before, readIds=before)
        badge(call, role, 50)
        page = call("assistant.pending", **scope, phone=OTHER)
        latest = [m["id"] for m in page["rows"]]
        call("assistant.waitingRead", **scope, **opt, phone=OTHER, generation=row["generation"],
             latestPendingId=page["latestPendingId"], visible=latest)
        badge(call, role, 0)
        assert len(commands()) == 4, commands()
        # One slow SDK check must not drop the ninth visible update. Locally
        # rereading the same positions must not enqueue duplicate receipts.
        device.private("gate", key="BLOCK")
        badge(call, role, 1)
        call("workspace.read", **selection())
        block = wait(commands, lambda r: len(r) == 5)[-1]
        burst = ["FAST" + str(i) for i in range(12)]
        for key in burst:
            device.private(key, key=key)
            badge(call, role, 1)
            args = selection()
            call("workspace.read", **args)
            call("workspace.read", **args)
            badge(call, role, 0)
        assert len(commands()) == 5
        assert info().get("readPending") == 1 + len(burst), info()
        device.emit("private-read", id=block["id"], phone=CONTACT, originalId="BLOCK")
        drained = wait(info, lambda d: d["readPending"] == 0, timeout=6)
        assert drained["readSubmitted"] == 7 + len(burst) and not drained["readIssue"], drained
        assert sorted(key for cmd in commands()[5:] for key in [cmd["originalId"], *cmd["additionalIds"]]) == sorted(burst)
        # A failed post-dispatch acknowledgement is visible even after the
        # local unread badge clears. Never blindly resend it.
        device.private("uncertain", key="UNCERTAIN")
        badge(call, role, 1)
        args = selection()
        call("workspace.read", **args)
        badge(call, role, 0)
        failure = wait(info, lambda d: d["readIssue"])
        assert failure["readFailure"] == "unconfirmed"
        assert failure["readUnconfirmed"] == 1 and failure["readSubmitted"] == drained["readSubmitted"]
        call("workspace.read", **args)
        assert [cmd["originalId"] for cmd in commands()].count("UNCERTAIN") == 1
    command_count = len(commands())
    device.emit("reconnecting")
    device.emit("online")
    wait(info, lambda d: d["approval"] != row["approval"])
    assert not info()["autoRead"]
    assert info()["readPause"] == ("reconnect" if enable else "local")
    device.private("reconnected", key="NEW")
    badge(call, role, 1)
    call("workspace.read", **(selection() | dict(readApproval=info()["approval"])))
    badge(call, role, 0)
    assert len(commands()) == command_count, commands()
    assert not device.commands("send")
    call("device.stop", **scope, ticket=ticket)


def long_read(call, runtime):
    scope = dict(account="A", role="assistant")
    bind(call, "A", "assistant")
    call("assistant.authorize", **scope, archive=True)
    group_customer(call, "当前客户", CONTACT)
    group_customer(call, "另一客户", OTHER)
    device = HistoryDevice(runtime).profile(SELF)
    ticket = call("device.probe", **grant(call, "A"), role="assistant", scope="all", me=SELF, consent=True)["ticket"]
    assert poll(call, ticket)["phase"] == "ready"
    call("device.start", ticket=ticket, scope="all", role="assistant", background=True, confirm=True,
         send=True, autoRead=True)
    until(lambda: device.commands("sync-settings"))
    device.emit("archive-ready")
    info = lambda: call("device.list")["rows"][0]
    row = wait(info, lambda d: not d["archiveWaiting"])
    assert row["autoRead"]
    commands = lambda: device.commands("desktop-read")
    keys = [f"LONG-{i:02}" for i in range(78)]
    stamp = int(time()) - 100
    device.private("not shown", key="NOT-SHOWN", at=stamp-1)
    for i, key in enumerate(keys):
        device.private(key, key=key, at=stamp+i)
    device.private("outgoing", key="OUT", outgoing=True)
    device.private("another chat", key="FOREIGN", phone=OTHER)
    badge(call, "assistant", 80)
    contacts = call("workspace.snapshot", **scope)["contacts"]

    def page(phone):
        person = next(c for c in contacts if c["phone"] == phone)
        thread = dict(scope, phone=phone, threadId=person["threadId"], customerId=person["id"])
        current = call("workspace.thread", **thread)
        proof = dict(thread, readTicket=ticket, readApproval=row["approval"],
                     lastId=current["lastId"], latestInsert=current["latestInsert"])
        return proof, {m["text"]: m["id"] for m in current["messages"]}

    proof, ids = page(CONTACT)
    other, foreign = page(OTHER)
    # A single foreground read supplies 78 local IDs. Device batches must use
    # chronological order, even when the caller supplies IDs in reverse order.
    selected = dict(proof, readIds=[ids[k] for k in reversed(keys)])
    call("workspace.read", **selected)
    badge(call, "assistant", 1)
    first = wait(commands, lambda rows: len(rows) == 1, timeout=6)[0]
    assert [first["originalId"], *first["additionalIds"]] == keys[:50], first
    call("workspace.read", **selected)
    assert info()["readPending"] == 78 and len(commands()) == 1
    device.emit("private-read", id=first["id"], phone=CONTACT, originalId=keys[0])
    drained = wait(info, lambda d: d["readPending"] == 0, timeout=6)
    first, second = commands()
    assert [second["originalId"], *second["additionalIds"]] == keys[50:], second
    assert first["id"] != second["id"] and first["connectionId"] == second["connectionId"]
    assert all(c["phone"] == CONTACT and c["syncChat"] for c in [first, second])
    assert drained["readSubmitted"] == 78 and not drained["readUnconfirmed"] and not drained["readIssue"]
    call("workspace.read", **selected)
    assert not info()["readPending"] and len(commands()) == 2

    # A large list does not bypass the insert watermark, authorize a different
    # thread, or turn repeated, previously read or outgoing IDs into receipts.
    device.private("fresh", key="FRESH")
    badge(call, "assistant", 2)
    current, ids = page(CONTACT)
    foreign_id = foreign["another chat"]
    mixed = [ids["fresh"], foreign_id, ids["outgoing"], ids["not shown"]] * 128
    assert call("workspace.read", **proof, readIds=mixed)["stale"]
    badge(call, "assistant", 2)
    call("workspace.read", **current, readIds=mixed)
    badge(call, "assistant", 1)
    last = wait(info, lambda d: d["readPending"] == 0 and d["readSubmitted"] == 79, timeout=6)
    item = commands()[-1]
    assert len(commands()) == 3 and item["phone"] == CONTACT
    assert item["originalId"] == "FRESH" and not item["additionalIds"] and not last["readIssue"]

    # Over the limit the entire remote receipt is rejected, including a real
    # unread key at the start. A later replay cannot upgrade a local-only read.
    call("workspace.read", **other, readIds=[foreign_id] * 513)
    badge(call, "assistant", 0)
    call("workspace.read", **other, readIds=[foreign_id])
    assert info()["readSubmitted"] == 79 and not info()["readPending"]
    assert len(commands()) == 3 and not device.commands("send")
    call("device.stop", **scope, ticket=ticket)


def lock_during_read(runtime):
    from contextlib import closing
    from unittest.mock import patch
    import capture
    import rotation

    with patch.object(rotation, "bridge", capture.bridge), TemporaryDirectory() as home, \
            closing(rotation.Window(home, True, capture.PASSWORD)) as window:
        call = window.call
        bind(call, "A", "assistant")
        call("assistant.authorize", account="A", archive=True)
        device = HistoryDevice(runtime).profile(SELF)
        ticket = call("device.probe", **grant(call), scope="all", me=SELF, consent=True)["ticket"]
        assert poll(call, ticket)["phase"] == "ready"
        call("device.start", ticket=ticket, scope="all", background=True, confirm=True, send=True, autoRead=True)
        until(lambda: device.commands("sync-settings"))
        device.emit("archive-ready")
        info = lambda: call("device.list")["rows"][0]
        row = wait(info, lambda state: state["autoRead"] and not state["archiveWaiting"])
        peer = dict(account="A", role="assistant", phone=CONTACT)
        device.private("read on desktop", key="BLOCK")
        badge(call, "assistant", 1)
        page = call("assistant.pending", **peer)
        ids = [m["id"] for m in page["rows"]]
        call("assistant.waitingRead", **peer, readTicket=ticket, readApproval=row["approval"],
             generation=row["generation"], latestPendingId=page["latestPendingId"], visible=ids, readIds=ids)
        until(lambda: device.commands("desktop-read"))
        assert info()["readPending"] == 1
        assert call("session.lock")["background"]
        window.token = call("session.unlock", password=capture.PASSWORD)["session"]
        paused = wait(info, lambda state: state["readPending"] == 0)
        assert not paused["autoRead"] and paused["readPause"] == "locked"
        assert paused["readFailure"] == "cancelled" and paused["readUnconfirmed"] == 1
        permission = {k: paused[k] for k in ("ticket", "role", "account", "approval", "generation")}
        call("device.enableMessaging", **permission, confirm=True)
        assert info()["autoRead"] and not info()["readPause"]
        assert len(device.commands("desktop-read")) == 1 and not device.commands("send")
        call("device.stop", ticket=paused["ticket"])


if __name__ == "__main__":
    with temporary_device(SCRIPT) as runtime:
        lock_during_read(runtime)
        for role, enable in [("assistant", False), ("assistant", True), ("third", True)]:
            with TemporaryDirectory() as home, workspace(home, create=True) as call:
                check(call, runtime, role, enable)
        with TemporaryDirectory() as home, workspace(home, create=True) as call:
            long_read(call, runtime)
    print("PASS auto-read opt-in, exact visible inbound IDs, pending, duplicate, stale, reconnected, disabled, 78-key batches and ID boundaries")
