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


def interrupted(call, runtime):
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

    for index, text in enumerate(("early receipt", "inline receipt", "unconfirmed")):
        state = read()
        call("workspace.draft", **target, expectedDraft=state["draft"], text=text)
        proof = dict(target, generation=state["generation"], expectedDraft=text, lastId=state["lastId"])
        operation = call("send.prepare", **proof)["operation"]
        result = call("send.start", **proof, operation=operation, confirm=True)
        key = until(lambda: device.commands("send")[index:])[0]["id"]
        device.emit("desktop-ack", phone=OTHER, id=key, outgoing=True, ack=4)
        if index == 0:
            device.emit("desktop-ack", phone=CONTACT, id=key, outgoing=True, ack=3)
        device.private(text, key=key, outgoing=True, ack=2 if index == 1 else 0)
        # The socket closes before the helper's final private-sent event.
        device.emit("reconnecting")
        wait(available, lambda ready: not ready)
        device.emit("online")
        wait(available, bool)
        wait_for_result(call, result, "unknown" if index == 2 else "sent")
        saved = read()
        assert len(device.commands("send")) == index + 1
        if index == 2:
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


def unlinked(call, runtime):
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
    device.private("different pending text", key=key, outgoing=True, ack=3)
    device.emit("private-sent", id=key)
    report = wait(lambda: call("send.poll", **THIRD, ticket=operation), lambda row: row["phase"] != "sending")
    assert report["phase"] == "unknown" and pending(call)["composer"]["draft"] == "third pending", report
    call("send.prepare", **payload, expect_error="阻止重复发送")
    assert len(device.commands("send")) == 1 and not call("device.list")["errors"]
    call("device.stop", ticket=ticket)


if __name__ == "__main__":
    with temporary_device(HELD) as runtime:
        for check in (linked, unlinked, interrupted):
            with TemporaryDirectory() as home, workspace(home, create=True) as call:
                check(call, runtime)
    print("PASS private text echo, confirmation order, upload type, unknown outcomes and pending third-party draft safety")
