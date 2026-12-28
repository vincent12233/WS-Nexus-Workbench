"""Direct send confirmations need the right peer, operation, type and original text."""
from tempfile import TemporaryDirectory
from time import time

from capture import workspace
from device import CONTACT, OTHER, SELF, grant, poll
from device_direct import temporary_device, until
from device_history import HistoryDevice, seed_private
from direct_groups import FAKE
from seat_online import wait
from send_live import wait_for_result
from third_online import THIRD, configure, pending, start, waiting_reply

HELD = FAKE.replace("['send','desktop-retry-sync']", "['send','media-send','desktop-retry-sync']")


def linked(call, runtime):
    target = seed_private(call)
    device = HistoryDevice(runtime).profile(SELF)
    call("assistant.authorize", account="A", archive=True, media=True)
    scope = dict(scope="single", peer=CONTACT, media=True)
    ticket = call("device.probe", **grant(call), **scope, me=SELF, consent=True)["ticket"]
    assert poll(call, ticket)["phase"] == "ready"
    call("device.start", **scope, ticket=ticket, background=True, send=True, confirm=True)

    def read():
        return call("workspace.thread", **target)

    def proof():
        state = read()
        return dict(target, generation=state["generation"], expectedDraft=state["draft"],
                    expectedFile=(state["draftFile"] or {}).get("token", ""), lastId=state["lastId"])

    def submit(text, file=False):
        action = "media-send" if file else "send"
        index = len(device.commands(action))
        call("workspace.draft", **proof(), text=text)
        if file:
            call("workspace.attachDraft", **proof(), filename="note.txt", data="aGk=")
        payload = proof()
        op = call("send.prepare", **payload)["operation"]
        result = call("send.start", **payload, confirm=True, operation=op)
        command = until(lambda: device.commands(action)[index:])[0]
        assert command["text"] == text
        return result, command["id"]

    def uncertain(result, text):
        wait_for_result(call, result, "unknown")
        state = read()
        assert state["draft"] == text and state["deliveryWarning"]
        assert all(m["text"] != text for m in state["messages"]), state
        call("send.prepare", **proof(), expect_error="阻止重复发送")

    # The real helper emits private-text (possibly with another SDK echo)
    # followed by an id-only private-sent. A matching replay must not regress its ACK.
    text = "Hi 👋\n第二行"
    result, key = submit(text)
    device.private(text, key=key, outgoing="true", ack=4)
    device.private(text, key=key, outgoing=True, archived="false", ack=4)
    device.private(text, key=key, outgoing=True, ack=2)
    device.private(text, key=key, outgoing=True, ack=0)
    device.emit("private-sent", id=key)
    wait_for_result(call, result, "sent")
    first, = read()["messages"]
    assert first["text"] == text and first["delivery"] == "已送达" and not read()["draft"]

    result, key = submit("wrong body")
    device.private("unexpected text", key=key, outgoing=True, ack=3)
    device.emit("private-sent", id=key)
    uncertain(result, "wrong body")

    result, key = submit("wrong type")
    device.emit("private-uploaded", id=key, at=int(time()))
    uncertain(result, "wrong type")

    result, key = submit("id alone")
    device.emit("private-sent", id=key)
    uncertain(result, "id alone")

    result, key = submit("wrong peer")
    device.private("wrong peer", key=key, outgoing=True)
    device.emit("private-sent", id=key, phone=OTHER)
    uncertain(result, "wrong peer")

    result, key = submit("failed status")
    device.private("failed status", key=key, outgoing=True, ack=-1)
    device.emit("private-sent", id=key)
    uncertain(result, "failed status")

    result, key = submit("early failure")
    device.emit("desktop-ack", id=key, phone=CONTACT, outgoing=True, ack=-1)
    device.private("early failure", key=key, outgoing=True, ack=0)
    device.emit("private-sent", id=key)
    uncertain(result, "early failure")

    result, key = submit("contradiction")
    device.private("contradiction", key=key, outgoing=True)
    device.emit("private-command-error", id=key, dispatched=False)
    uncertain(result, "contradiction")

    result, key = submit("receipt without text")
    device.emit("desktop-ack", phone=CONTACT, id=key, outgoing=True, ack=2)
    device.emit("private-command-error", id=key, dispatched=True)
    uncertain(result, "receipt without text")

    result, key = submit("conflicting destination")
    device.private("conflicting destination", key=key, outgoing=True, ack=2)
    device.emit("private-command-error", id=key, phone=OTHER, dispatched=True)
    uncertain(result, "conflicting destination")

    result, key = submit("reordered")
    device.emit("private-sent", id=key)
    device.private("reordered", key=key, outgoing=True, ack=1)
    wait_for_result(call, result, "sent")
    assert [m["text"] for m in read()["messages"]] == [text, "reordered"]

    result, key = submit("caption", file=True)
    device.emit("private-uploaded", id=key, at=int(time()))
    wait_for_result(call, result, "sent")
    assert read()["messages"][-1]["filename"] == "note.txt" and not read()["draftFile"]

    result, key = submit("another caption", file=True)
    device.private("another caption", key=key, outgoing=True)
    device.emit("private-sent", id=key)
    uncertain(result, "another caption")
    assert read()["draftFile"]["filename"] == "note.txt"
    assert not call("device.list")["errors"]
    call("device.stop", ticket=ticket)


def interrupted(call, runtime, command_error=False):
    target = seed_private(call)
    device = HistoryDevice(runtime).profile(SELF)
    scope = dict(scope="single", peer=CONTACT)
    ticket = call("device.probe", **grant(call), **scope, me=SELF, consent=True)["ticket"]
    assert poll(call, ticket)["phase"] == "ready"
    call("device.start", **scope, ticket=ticket, background=True, send=True, confirm=True)

    def read():
        return call("workspace.thread", **target)

    def available():
        return call("send.available", account="A", peer=CONTACT)["available"]

    for index, text in enumerate(("early receipt", "inline receipt", "unconfirmed", "changed approval")):
        state = read()
        call("workspace.draft", **target, expectedDraft=state["draft"], text=text)
        proof = dict(target, generation=state["generation"], expectedDraft=text, lastId=state["lastId"])
        operation = call("send.prepare", **proof)["operation"]
        result = call("send.start", **proof, operation=operation, confirm=True)
        key = until(lambda: device.commands("send")[index:])[0]["id"]
        device.emit("desktop-ack", phone=OTHER, id=key, outgoing=True, ack=4)
        if index == 0:
            device.emit("desktop-ack", phone=CONTACT, id=key, outgoing=True, ack=3)
        device.private(text, key=key, outgoing=True, ack=2 if index in (1, 3) else 0)
        if index == 3:
            # The same socket can become available again with a different
            # archive approval. The previous observation cannot clear a draft.
            device.emit("archive-wait")
            device.emit("archive-ready")
        # The helper can lose its final private-sent event either because
        # the socket closes or because the SDK throws after dispatch.
        if command_error:
            device.emit("private-command-error", id=key, dispatched=True)
        else:
            device.emit("reconnecting")
            wait(available, lambda ready: not ready)
            device.emit("online")
            wait(available, bool)
        wait_for_result(call, result, "unknown" if index >= 2 else "sent")
        saved = read()
        assert len(device.commands("send")) == index + 1
        if index == 3:
            assert saved["draft"] == text and saved["deliveryWarning"]
            assert len(saved["messages"]) == index
        elif index == 2:
            assert saved["draft"] == text and saved["deliveryWarning"]
            call("send.prepare", **dict(proof, lastId=saved["lastId"]), expect_error="阻止重复发送")
            # The phone can send just the ACK after reconnecting. The earlier
            # matching echo must still be available, without replaying the send.
            device.emit("desktop-ack", phone=CONTACT, id=key, outgoing=True, ack=2)
            saved = wait(read, lambda state: not state["deliveryWarning"], timeout=5)
            assert not saved["draft"] and len(saved["messages"]) == index + 1
            assert saved["messages"][-1]["delivery"] == "已送达" and len(device.commands("send")) == 3
            assert not wait_for_result(call, result, "sent")["error"]
        else:
            assert not saved["draft"] and not saved["deliveryWarning"] and len(saved["messages"]) == index + 1
            assert saved["messages"][-1]["delivery"] == ("已读" if index == 0 else "已送达")
    call("device.stop", ticket=ticket)


def unlinked(call, runtime, delayed=False, link_before_echo=False):
    auth = configure(call, "device")
    device = HistoryDevice(runtime).profile(SELF)
    scope = dict(scope="all", role="third")
    ticket = call("device.probe", **auth, scope="all", me=SELF, consent=True)["ticket"]
    assert poll(call, ticket)["phase"] == "ready"
    call("device.start", **scope, ticket=ticket, background=True, send=True, confirm=True)
    until(lambda: device.commands("sync-settings"))
    device.emit("archive-ready")
    device.private("inbound")
    wait(lambda: pending(call), lambda state: state["rows"])
    payload = waiting_reply(call, "third pending")
    operation = start(call, payload)
    key = until(lambda: device.commands("send"))[0]["id"]
    if delayed:
        # Waiting conversations do not have a linked wa_delivery row. Their
        # poll still needs to reflect a later, exact ACK after reconnecting.
        if not link_before_echo:
            device.private("third pending", key=key, outgoing=True, ack=0)
        device.emit("reconnecting")
        status = lambda: call("send.poll", **THIRD, ticket=operation)
        report = wait(status, lambda row: row["phase"] != "sending")
        assert report["phase"] == "unknown" and pending(call)["composer"]["draft"] == "third pending"
        device.emit("online")
        wait(lambda: call("device.poll", ticket=ticket), lambda row: row["phase"] == "online")
        device.emit("archive-ready")
        if link_before_echo:
            # The original poll ticket still refers to the waiting operation.
            # The customer link and delivery record migrate before the echo.
            customer = call("customers.save", phone=CONTACT, name="linked after dispatch", channel="客户中心")
            contact, = call("workspace.snapshot", inboxPage=True, role="third")["contacts"]
            assert contact["id"] == customer["id"]
            thread = lambda: call("workspace.thread", **THIRD, threadId=contact["threadId"], customerId=customer["id"])
            assert thread()["deliveryWarning"] and status()["phase"] == "unknown"
            device.private("third pending", key=key, outgoing=True, ack=0)
            message = wait(thread, lambda state: len(state["messages"]) == 2)["messages"][-1]
        device.emit("desktop-ack", phone=OTHER, id=key, outgoing=True, ack=4)
        if link_before_echo:
            # Wait for another acknowledged outgoing message as a processing
            # barrier. Neither a wrong peer nor repeated text proves this send.
            device.private("third pending", key="WRONG", outgoing=True, ack=3)
            other = wait(thread, lambda state: len(state["messages"]) == 3)
            assert other["deliveryWarning"] and other["draft"] == "third pending"
        assert status()["phase"] == "unknown"
        device.emit("desktop-ack", phone=CONTACT, id=key, outgoing=True, ack=2)
        if link_before_echo:
            saved = wait(thread, lambda state: not state["deliveryWarning"])
            original, = [row for row in saved["messages"] if row["id"] == message["id"]]
            assert not saved["draft"] and original["delivery"] == "已送达"
        report = wait(status, lambda row: row["phase"] == "sent", timeout=6)
        assert not report["error"] and CONTACT not in str(report) and key not in str(report)
        if not link_before_echo:
            assert not pending(call)["composer"]["draft"]
        assert len(device.commands("send")) == 1
        call("device.stop", ticket=ticket)
        return
    device.private("different pending text", key=key, outgoing=True, ack=3)
    device.emit("private-sent", id=key)
    report = wait(lambda: call("send.poll", **THIRD, ticket=operation), lambda row: row["phase"] != "sending")
    assert report["phase"] == "unknown" and pending(call)["composer"]["draft"] == "third pending", report
    call("send.prepare", **payload, expect_error="阻止重复发送")
    assert len(device.commands("send")) == 1 and not call("device.list")["errors"]
    call("device.stop", ticket=ticket)


if __name__ == "__main__":
    with temporary_device(HELD) as runtime:
        with TemporaryDirectory() as home, workspace(home, create=True) as call:
            interrupted(call, runtime, command_error=True)
        for migrate in (True, False):
            with TemporaryDirectory() as home, workspace(home, create=True) as call:
                unlinked(call, runtime, delayed=True, link_before_echo=migrate)
        for check in (linked, unlinked, interrupted):
            with TemporaryDirectory() as home, workspace(home, create=True) as call:
                check(call, runtime)
    print("PASS private text echo, confirmation order, upload type, unknown outcomes and pending third-party draft safety")
