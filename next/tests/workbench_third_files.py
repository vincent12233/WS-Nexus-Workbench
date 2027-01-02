"""Third-party attachments under a separate file grant, in a disposable database with a synthetic device."""
from base64 import b64encode
from time import time

from capture import PASSWORD
from device import CONTACT, OTHER, SELF, grant, poll
from device_direct import until
from device_history import HistoryDevice
from direct_groups import bind
from seat_online import wait
from third_online import THIRD
from workbench_media_core import run_fixture

FILE = dict(filename="hi.txt", data="aGk=")


def verify(call, runtime):
    bind(call, "T", "third")
    auth = grant(call, "T")
    call("assistant.authorize", **THIRD, generation=auth["generation"], archive=True, media=True)
    device = HistoryDevice(runtime).profile(SELF)

    def connection():
        row, = call("device.list")["rows"]
        return row

    def reject(action, proof, *changes):
        for change in changes:
            call(action, **(proof | change), reject=True)

    def start(media):
        scope = dict(scope="all", role="third", media=media)
        ticket = call("device.probe", **grant(call, "T"), **scope, me=SELF, consent=True)["ticket"]
        assert poll(call, ticket)["phase"] == "ready"
        count = len(device.commands("sync-settings"))
        call("device.start", **scope, ticket=ticket, confirm=True, background=True)
        until(lambda: device.commands("sync-settings")[count:])
        device.emit("archive-ready")
        wait(connection, lambda r: r["phase"] == "online" and not r["archiveWaiting"])

    def pending():
        return call("assistant.pending", **THIRD, phone=CONTACT)

    def waiting():
        page = pending()
        composer = page["composer"]
        return dict(THIRD, phone=CONTACT, generation=auth["generation"], waiting=True,
                    latestPendingId=page["latestPendingId"], replyHead=page["replyHead"],
                    expectedDraft=composer["draft"], expectedFile=(composer["draftFile"] or {}).get("token", ""))

    def grant_for(target, files=True):
        row = connection()
        target = {k: v for k, v in target.items() if k not in ("expectedDraft", "expectedFile")}
        return dict(target, ticket=row["ticket"], approval=row["approval"], phone=SELF, peer=target["phone"],
                    sendFiles=files, confirm=True)

    def sending(target):
        row = connection()
        return dict(target, expectedSender=SELF, connection=row["ticket"], approval=row["approval"])

    def submit(target, outcome):
        count = len(device.commands("media-send"))
        proof = sending(target)
        reject("send.prepare", proof, {"role": "assistant"}, {"account": "A"}, {"generation": 999},
               {"expectedFile": "0" * 32}, {"expectedFile": ""}, {"connection": "stale"}, {"approval": -1},
               {"expectedSender": OTHER}, {"outgoingText": "translated"}, {"quoteId": 1})
        preview = call("send.prepare", **proof)
        assert preview["filename"] == FILE["filename"] and preview["size"] == 2
        assert preview["fileToken"] == target["expectedFile"] and preview["text"] == target["expectedDraft"]
        assert len(device.commands("media-send")) == count
        request = dict(proof, operation=preview["operation"], confirm=True)
        result = call("send.start", **request)
        command = until(lambda: device.commands("media-send")[count:])[0]
        assert command["phone"] == target["phone"] and command["data"] == FILE["data"]
        assert command["name"] == FILE["filename"] and command["text"] == target["expectedDraft"]
        reject("send.start", request, {})
        # A text receipt never confirms a file.
        device.emit("private-uploaded" if outcome == "sent" else "private-sent", id=command["id"], at=int(time()))
        done = wait(lambda: call("send.poll", **THIRD, ticket=result["ticket"]), lambda r: r["phase"] != "sending")
        assert done["phase"] == outcome, done
        return proof

    # Without received media on this connection, files stay closed even after a text grant.
    start(False)
    device.private("question", key="Q1")
    wait(pending, lambda p: p["total"] == 1)
    call("assistant.waitingRead", **waiting(), visible=[r["id"] for r in pending()["rows"]])
    reject("device.enableSend", grant_for(waiting()), {})
    assert not connection()["send"]
    call("device.enableSend", **grant_for(waiting(), files=False))
    attach = lambda: dict(sending(waiting()), text=pending()["composer"]["draft"], file=FILE)
    reject("assistant.waitingDraft", attach(), {})
    call("device.stop", ticket=connection()["ticket"])

    start(True)
    reject("assistant.waitingDraft", attach(), {})
    call("device.enableSend", **grant_for(waiting(), files=False))
    assert connection()["send"] and not connection()["sendFiles"]
    reject("assistant.waitingDraft", attach(), {})
    upgrade = grant_for(waiting())
    reject("device.enableSend", upgrade, {"role": "assistant"}, {"role": "support"}, {"account": "A"}, {"generation": 999},
           {"confirm": False}, {"ticket": "x"}, {"approval": -1}, {"peer": OTHER}, {"autoRead": True},
           {"latestPendingId": 0}, {"threadId": 1})
    call("device.enableSend", **upgrade)
    assert connection()["sendFiles"]
    reject("device.enableSend", upgrade, {})

    # An unmatched number: attach, remove, attach again and send.
    reject("assistant.waitingDraft", attach(), {"role": "assistant"}, {"generation": 999}, {"phone": OTHER},
           {"connection": "stale"}, {"approval": -1}, {"expectedSender": OTHER}, {"remove": True},
           {"file": dict(FILE, filename="bad.exe")}, {"file": dict(FILE, filename="bad.png")},
           {"file": dict(FILE, data=b64encode(b"x" * (8 * 1024 * 1024 + 1)).decode())})
    assert call("assistant.waitingDraft", **attach())["draftFile"]["filename"] == "hi.txt"
    reject("assistant.waitingDraft", attach(), {})
    composer = pending()["composer"]
    assert composer["canReplyFile"] and not composer["canReplyText"]
    assert not call("assistant.waitingDraft", **waiting(), text="", remove=True)["draftFile"]
    call("assistant.waitingDraft", **attach())
    call("assistant.waitingDraft", **waiting(), text="caption")
    submit(waiting(), "sent")
    page = pending()
    assert not page["composer"]["draftFile"] and not page["composer"]["draft"]
    assert next(r for r in page["rows"] if r["outgoing"])["filename"] == "hi.txt"
    assert not call("workspace.snapshot")["customerCount"]

    # The linked conversation proves its own recipient again.
    customer = call("customers.save", name="联络人", phone=CONTACT)
    contact, = call("workspace.snapshot", role="third", inboxPage=True)["contacts"]
    target = dict(THIRD, phone=CONTACT, threadId=contact["threadId"], customerId=customer["id"],
                  generation=auth["generation"], version=contact["version"])
    read = lambda: call("workspace.thread", **target)
    first = read()
    call("workspace.read", **target, lastId=first["lastId"], latestInsert=first["latestInsert"])

    def linked():
        page = read()
        return dict(target, lastId=page["lastId"], expectedDraft=page["draft"],
                    expectedFile=(page["draftFile"] or {}).get("token", ""))

    def caps():
        return call("workbench.capabilities", **target, kind="thread", target=target["threadId"])

    assert caps()["canSendFiles"]
    wrong = [{"role": "assistant"}, {"role": "support"}, {"account": "A"}, {"generation": 999}, {"phone": OTHER},
             {"customerId": 0}, {"threadId": 0}, {"waiting": True}]
    reject("workspace.attachDraft", linked() | FILE, *wrong, {"filename": "bad.exe"}, {"filename": "../bad.txt"},
           {"expectedSender": OTHER}, {"sendFiles": True}, {"expectedFile": "x"})
    assert call("workspace.attachDraft", **linked(), **FILE)["draftFile"]["filename"] == "hi.txt"
    assert call("assistant.file", **linked(), draft=True) == FILE
    reject("assistant.file", dict(linked(), draft=True, remove=True), *wrong, {"expectedFile": "x"}, {"lastId": -1})
    assert call("assistant.file", **linked(), draft=True, remove=True)["removed"]
    call("workspace.attachDraft", **linked(), **FILE)
    submit(linked(), "sent")
    assert read()["messages"][-1]["filename"] == "hi.txt" and not read()["draftFile"]

    # Forward between two third-party conversations. An assistant thread with the same number stays out of reach.
    bind(call, "A", "assistant")
    call("assistant.authorize", account="A", archive=True, media=True)
    second = call("customers.save", name="另一位", phone=OTHER)
    assistant = call("workspace.start", account="A", customerId=second["id"])["threadId"]
    device.private("other question", key="Q2", phone=OTHER)
    rows = lambda: {c["id"]: c for c in call("workspace.snapshot", role="third", inboxPage=True)["contacts"]}
    other = wait(rows, lambda r: second["id"] in r)[second["id"]]
    sent = read()["messages"][-1]
    chosen = dict(threadId=other["threadId"], customerId=second["id"], version=other["version"], phone=OTHER)
    forward = dict(THIRD, phone=CONTACT, threadId=target["threadId"], customerId=customer["id"], generation=auth["generation"],
                   messageId=sent["id"], expectedText=sent["text"], expectedName="hi.txt", target=chosen)
    reject("workbench.forward", forward, {"role": "assistant"}, {"account": "A"}, {"generation": 999},
           {"target": dict(chosen, threadId=assistant)}, {"target": dict(chosen, phone=CONTACT)})
    call("workbench.forward", **forward)
    page = call("workspace.thread", **dict(THIRD, phone=OTHER, generation=auth["generation"],
                                            threadId=other["threadId"], customerId=second["id"]))
    assert page["draftFile"]["filename"] == "hi.txt" and not page["draft"]
    assert len(device.commands("media-send")) == 2

    # An unknown result locks the same file until it is checked on the phone.
    call("workspace.attachDraft", **linked(), **FILE)
    call("workspace.draft", **linked(), text="another caption")
    proof = submit(linked(), "unknown")
    reject("assistant.file", dict(linked(), draft=True, remove=True), {})
    reject("workspace.draft", linked(), {"text": "different caption"})
    reject("send.prepare", proof, {})
    preview = call("send.prepare", **proof, allowReview=True)
    assert preview["unconfirmedAt"]
    call("send.resolve", **proof, verified="sent", operation=preview["operation"], confirm=True)
    assert not read()["draftFile"]

    # Locking and a new socket each end the file grant.
    call("workspace.attachDraft", **linked(), **FILE)
    page = read()
    call("workspace.read", **target, lastId=page["lastId"], latestInsert=page["latestInsert"])
    call("session.lock")
    call("session.unlock", password=PASSWORD)
    assert not connection()["send"] and not connection()["sendFiles"] and not caps()["canSendFiles"]
    reject("send.prepare", sending(linked()), {})
    call("device.enableSend", **grant_for(linked()))
    old = connection()["approval"]
    device.emit("reconnecting")
    wait(connection, lambda r: r["phase"] == "reconnecting")
    device.emit("online")
    wait(connection, lambda r: r["approval"] != old)
    device.emit("archive-ready")
    wait(connection, lambda r: r["phase"] == "online" and not r["archiveWaiting"])
    assert not connection()["sendFiles"] and not caps()["canSendFiles"]
    reject("send.prepare", sending(linked()), {})
    assert len(device.commands("media-send")) == 3 and not device.commands("send")
    assert not device.commands("desktop-read")


if __name__ == "__main__":
    run_fixture(verify)
    print("PASS third-party attachments: separate grant, both conversations, unknown result, lock and reconnect")
