"""A conflicting replay cannot use the old row's read marker, in either direction."""
from tempfile import TemporaryDirectory

from capture import group_customer, workspace
from device import CONTACT, OTHER, SELF, grant, poll
from device_direct import temporary_device, until
from device_history import HistoryDevice, finish, request
from device_self_read import badge, read
from direct_groups import bind, open_seat
from seat_online import FIRST, SECOND, SELF as SUPPORT, wait, watch
from visible_receipts import SCRIPT


def private(call, runtime):
    scope = dict(account="T", role="third")
    bind(call, "T", "third")
    call("assistant.authorize", **scope, archive=True)
    device = HistoryDevice(runtime).profile(SELF)
    ticket = call("device.probe", **grant(call, "T"), role="third", scope="all", me=SELF, consent=True)["ticket"]
    assert poll(call, ticket)["phase"] == "ready"
    call("device.start", ticket=ticket, role="third", scope="all", background=True, confirm=True,
         send=True, autoRead=True)
    until(lambda: device.commands("sync-settings"))
    device.emit("archive-ready")
    info = lambda: call("device.list")["rows"][0]
    row = wait(info, lambda d: not d["archiveWaiting"])
    peer = dict(scope, phone=CONTACT)
    opt = dict(readTicket=ticket, readApproval=row["approval"])
    commands = lambda: device.commands("desktop-read")

    device.private("pending original", key="same")
    device.private("pending conflict", key="same")
    device.private("other phone", key="same", phone=OTHER)
    device.private("safe", key="ok")
    wait(info, lambda d: d["invalid"] == 1)
    badge(call, "third", 3)
    read(device, "same", phone=CONTACT)
    read(device, "same", phone=OTHER)
    wait(lambda: call("assistant.pending", **scope, phone=OTHER), lambda p: not p["rows"][0]["unread"])
    pending = call("assistant.pending", **peer)
    assert {m["body"] for m in pending["rows"] if m["unread"]} == {"pending original", "safe"}, pending
    ids = [m["id"] for m in pending["rows"]]
    call("assistant.waitingRead", **peer, **opt, latestPendingId=pending["latestPendingId"],
         generation=row["generation"], visible=ids, readIds=ids)
    cmd = until(commands)[0]
    assert cmd["originalId"] == "ok" and not cmd["additionalIds"], cmd
    badge(call, "third", 0)

    group_customer(call, "客户", CONTACT)
    contact = call("workspace.snapshot", **scope)["contacts"][0]
    thread = dict(peer, threadId=contact["threadId"], customerId=contact["id"])

    def local_read():
        page = call("workspace.thread", **thread)
        call("workspace.read", **thread, **opt, lastId=page["lastId"], latestInsert=page["latestInsert"],
             readIds=[m["id"] for m in page["messages"]])

    device.private("linked original", key="linked")
    device.private("linked conflict", key="linked")
    device.private("sibling", key="sibling")
    device.private("visible", key="visible")
    wait(info, lambda d: d["invalid"] == 2)
    badge(call, "third", 3)
    read(device, "linked", phone=CONTACT)
    read(device, "sibling", phone=CONTACT)
    # Another peer is the barrier for the previous two read events.
    device.private("barrier", key="barrier", phone=OTHER)
    read(device, "barrier", phone=OTHER)
    wait(lambda: call("assistant.pending", **scope, phone=OTHER),
         lambda p: len(p["rows"]) == 2 and not any(m["unread"] for m in p["rows"]))
    assert call("chat.unread")["third"] == 2
    original = next(m for m in call("workspace.thread", **thread)["messages"] if m["text"] == "linked original")
    manual = dict(thread, generation=row["generation"], version=contact["version"], messageId=original["id"],
                  expectedText=original["text"], connection=ticket, approval=row["approval"], change="read")
    assert not call("send.changeStatus", **manual)["read"]
    call("send.changePrepare", **manual, expect_error="已变化")
    local_read()
    cmd = wait(commands, lambda rows: len(rows) == 2)[-1]
    assert cmd["originalId"] == "visible" and not cmd["additionalIds"], cmd
    badge(call, "third", 0)

    # A rejected private history page rolls back. Its conflicting key must
    # stay blocked even if an embedded receipt arrives after that rollback.
    device.private("history source", key="page")
    badge(call, "third", 1)
    operation, command = request(call, device, dict(thread, ticket=ticket, version=contact["version"]))
    device.reply(command, [dict(id="page", outgoing=False, body="other", at=command["anchor"]["at"]-1)])
    read(device, "page", phone=CONTACT)
    device.private("after history", key="after", phone=OTHER)
    read(device, "after", phone=OTHER)
    wait(lambda: call("assistant.pending", **scope, phone=OTHER),
         lambda p: len(p["rows"]) == 3 and not any(m["unread"] for m in p["rows"]))
    assert call("chat.unread")["third"] == 1
    call("device.historyPoll", **operation, expect_error="同一会话")
    read(device, "page", phone=CONTACT)

    # A conflict can appear after the request reached the helper but before its privacy check finished.
    device.private("original", key="PAUSE")
    badge(call, "third", 2)
    local_read()
    paused = wait(commands, lambda rows: len(rows) == 3)[-1]
    assert paused["originalId"] == "PAUSE" and not paused["additionalIds"], paused
    # An ambiguous request still waiting on the privacy gate never reaches the pipe.
    device.private("queued", key="queued")
    badge(call, "third", 1)
    local_read()
    device.private("queued conflict", key="queued")
    wait(info, lambda d: d["invalid"] == 3)
    device.private("next", key="next")
    badge(call, "third", 1)
    local_read()
    device.private("colliding", key="PAUSE")
    cancelled = until(lambda: device.commands("desktop-cancel-read"))[0]
    assert paused["id"] == cancelled["id"] and paused["connectionId"] == cancelled["connectionId"]
    assert wait(commands, lambda rows: len(rows) >= 4)[3]["originalId"] == "next"
    assert wait(info, lambda d: d["readSubmitted"] == 3)["readIssue"]
    assert not device.commands("send")
    call("device.stop", **scope, ticket=ticket)


def groups(call, runtime):
    bind(call, "S", "support")
    device = HistoryDevice(runtime)
    seat = open_seat(call, device, "S", "support", SUPPORT)
    one, two = watch(call, seat, FIRST), watch(call, seat, SECOND)
    tokens = until(lambda: (t := device.watch()) and len(t) == 2 and t)
    device.incoming(FIRST, "original", id="same")
    device.incoming(FIRST, "original", id="same", author="1234@lid")
    device.incoming(FIRST, "history", id="old")
    device.incoming(FIRST, "exact", id="exact")
    device.incoming(FIRST, "outside", id="skipped")
    device.incoming(SECOND, "other room", id="same")
    badge(call, "support", 5)
    operation, command = request(call, device, one)
    at = command["anchor"]["at"]
    device.reply(command, [dict(id="old", outgoing=False, body="changed", at=at),
                           dict(id="exact", outgoing=False, body="exact", at=at),
                           dict(id="skipped", outgoing=False, body="outside", at=at+1)])
    # The helper emits embedded reads directly after the history response, before the UI polls.
    for key in ("same", "old", "exact", "skipped"):
        read(device, key, jid=FIRST, token=tokens[FIRST])
    read(device, "same", jid=SECOND, token=tokens[SECOND])
    wait(lambda: call("assistant.room", **two), lambda r: not r["unread"])
    assert call("assistant.room", **one)["unread"] == 4
    assert finish(call, operation)["skipped"] == 2
    state = call("device.poll", **seat)
    assert state["invalid"] == state["readSynced"] == 2, state
    detail = call("assistant.room", **one)
    assert {m["text"] for m in detail["messages"] if m["unread"]} == {"original", "history", "outside"}, detail
    assert not device.commands("desktop-read")
    call("device.stop", **seat)


if __name__ == "__main__":
    with temporary_device(SCRIPT) as runtime:
        for check in (private, groups):
            with TemporaryDirectory() as home, workspace(home, create=True) as call:
                check(call, runtime)
                assert not call("device.list")["errors"]
    print("PASS ambiguous inbound keys retain unread, suppress auto-read and preserve sibling receipts")
