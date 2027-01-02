"""Windows direct third-party replies in a disposable database with a synthetic device."""
from time import time

from capture import PASSWORD
from device import CONTACT, OTHER, SELF, grant, poll
from device_direct import until
from device_history import HistoryDevice
from direct_groups import bind
from seat_online import wait
from private_reactions import REACTION_DEVICE
from third_online import THIRD, PEER, pending
from workbench_media_core import run_fixture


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

    def grant_for(target):
        row = connection()
        return dict(target, ticket=row["ticket"], approval=row["approval"], phone=SELF, peer=CONTACT, confirm=True)

    def payload(target, draft):
        row = connection()
        return dict(target, expectedSender=SELF, expectedDraft=draft, expectedFile="",
                    connection=row["ticket"], approval=row["approval"])

    def send(proof, unknown=False, quote=None):
        count = len(device.commands("send"))
        preview = call("send.prepare", **proof, allowReview=True)
        for key in ("account", "generation", "phone"):
            assert preview[key] == proof[key]
        assert preview["sender"] == SELF and preview["text"] == proof["expectedDraft"]
        assert not preview.get("filename") and len(device.commands("send")) == count
        request = dict(proof, operation=preview["operation"], confirm=True)
        reject("send.start", request, {"confirm": False}, {"connection": "stale"}, {"phone": OTHER})
        assert len(device.commands("send")) == count
        # A failed recipient check consumes the original single-use preview.
        request["operation"] = call("send.prepare", **proof)["operation"]
        result = call("send.start", **request)
        command = until(lambda: device.commands("send")[count:])[0]
        assert command["phone"] == CONTACT and command["text"] == proof["expectedDraft"]
        assert (command.get("quote") or None) == quote, command
        reject("send.start", request, {})
        call("send.poll", account="T", role="assistant", ticket=result["ticket"], reject=True)
        if not unknown:
            device.private(command["text"], outgoing=True, key=command["id"], ack=2)
        device.emit("private-sent", id=command["id"])
        done = wait(lambda: call("send.poll", **THIRD, ticket=result["ticket"]), lambda r: r["phase"] != "sending")
        assert done["phase"] == ("unknown" if unknown else "sent"), done
        assert len(device.commands("send")) == count + 1

    def waiting():
        page = pending(call)
        return dict(PEER, generation=auth["generation"], waiting=True,
                    latestPendingId=page["latestPendingId"], replyHead=page["replyHead"])

    scope = dict(scope="all", role="third")
    ticket = call("device.probe", **grant(call, "T"), **scope, me=SELF, consent=True)["ticket"]
    assert poll(call, ticket)["phase"] == "ready"
    result = call("device.start", **scope, ticket=ticket, confirm=True, background=True,
                  autoRead=True, send=True, sendFiles=True)
    assert not any(result[key] for key in ("send", "sendFiles", "autoRead"))
    until(lambda: device.commands("sync-settings"))
    device.emit("archive-ready")
    device.private("outgoing only", outgoing=True, key="OLD")
    page = wait(lambda: pending(call), lambda p: p["total"] == 1)
    assert not page["composer"]["canReplyText"]
    reject("device.enableSend", grant_for(waiting()), {})
    device.private("inbound", key="FIRST")
    page = wait(lambda: pending(call), lambda p: p["total"] == 2)
    assert page["composer"]["canReplyText"] and not page["composer"]["pendingReply"]
    target = waiting()
    wrong = [dict(role="assistant"), dict(role="support"), dict(account="A"), dict(generation=999),
             dict(phone=OTHER), dict(autoRead=True), dict(sendFiles=True), dict(quoteId=999999)]
    local = dict(target, visible=[r["id"] for r in page["rows"]])
    reject("assistant.waitingRead", local, *wrong, dict(readTicket=ticket), dict(visible=[]))
    assert not call("assistant.waitingRead", **local)["stale"]
    reject("assistant.waitingDraft", dict(target, text="wrong"), *wrong, dict(file={"data": "aGk="}))
    call("assistant.waitingDraft", **target, text="first reply")
    reject("send.prepare", payload(target, "first reply"), {})
    grant_request = grant_for(target)
    reject("device.enableSend", grant_request, *wrong, dict(ticket="invalid"), dict(confirm=False),
           dict(approval=-1), dict(latestPendingId=0), dict(replyHead=0), dict(peer=OTHER))
    assert call("device.enableSend", **grant_request)["send"]
    assert call("send.available", **THIRD, peer=CONTACT)["available"]
    assert not call("send.available", **THIRD, peer=OTHER)["available"]
    rule=call("workbench.preferences")
    rule=call("workbench.preferences",field="block",enabled=True,confirm=True,revision=rule["revision"])
    call("assistant.waitingDraft", **target, text="中文", expectedDraft="first reply")
    call("send.prepare", **payload(target,"中文"), reject=True)
    assert not device.commands("send")
    call("assistant.waitingDraft", **target, text="first reply", expectedDraft="中文")
    proof = payload(target, "first reply")
    reject("send.prepare", proof, *wrong, dict(outgoingText="different"), dict(expectedFile="file"),
           dict(expectedSender=OTHER), dict(approval=-1), dict(connection="invalid"), dict(waiting=False))
    preview = call("send.prepare", **proof)
    device.private("more", key="SECOND")
    wait(lambda: pending(call), lambda p: p["total"] == 3)
    reject("send.start", dict(proof, operation=preview["operation"], confirm=True), {})
    assert not device.commands("send")
    # A quote must be a message of this conversation, before and after linking.
    asked = next(r for r in pending(call)["rows"] if r["body"] == "more")
    assert asked["canQuote"]
    proof = payload(waiting(), "first reply")
    assert call("send.prepare", **proof, quoteId=asked["id"])["quote"]["text"] == "more"
    send(dict(proof, quoteId=asked["id"]), quote=dict(id="SECOND", text="more", outgoing=False))
    # Show this computer's own copy of the original. An unknown or malformed
    # reference never discards the message, and never shows the sender's version.
    device.private("about yours", key="ANSWER", replyTo="FIRST")
    device.private("about another", key="LOST", replyTo="NOT-HERE")
    device.private("malformed", key="ODD", replyTo="bad key@x")
    page = wait(lambda: pending(call), lambda p: p["total"] == 7)
    replies = {r["body"]: r["reply"] for r in page["rows"]}
    first = next(r["id"] for r in page["rows"] if r["body"] == "inbound")
    assert replies["about yours"] == dict(id=first, outgoing=False, text="inbound", filename="")
    assert replies["first reply"]["text"] == "more" and replies["about another"] == {}
    assert replies["malformed"] is None and replies["inbound"] is None
    assert not pending(call)["composer"]["draft"] and not call("workspace.snapshot")["customerCount"]

    # A manual link changes the routing proof. Neither the last pending
    # approval nor its draft API may target the newly linked conversation.
    before = waiting()
    call("assistant.waitingDraft", **before, text="linked reply")
    old = payload(before, "linked reply")
    pending_preview = call("send.prepare", **old)
    customer = call("customers.save", name="联络人", phone=CONTACT)
    reject("send.start", dict(old, operation=pending_preview["operation"], confirm=True), {})
    reject("assistant.waitingDraft", dict(before, expectedDraft="linked reply", text="overwritten"), {})
    contact, = call("workspace.snapshot", role="third", inboxPage=True)["contacts"]
    linked = dict(PEER, threadId=contact["threadId"], customerId=customer["id"],
                  generation=auth["generation"], version=contact["version"])
    page = call("workspace.thread", **linked)
    assert page["draft"] == "linked reply"
    call("workspace.read", **linked, lastId=page["lastId"], latestInsert=page["latestInsert"])
    caps = call("workbench.capabilities", **linked, kind="thread", target=linked["threadId"])
    assert caps["canSend"] and caps["canQuote"] and not any(caps[k] for k in ("canSendFiles", "canTranslate", "canMarkRead"))
    changed = dict(linked, lastId=page["lastId"])
    reject("workspace.draft", dict(changed, text="no", expectedDraft=page["draft"]), *wrong)
    call("workspace.draft", **changed, text="new text", expectedDraft=page["draft"])
    shown = {m["text"]: m["reply"] for m in page["messages"]}
    asked = next(m for m in page["messages"] if m["text"] == "inbound")
    assert shown["about yours"] == dict(id=asked["id"], outgoing=False, text="inbound", filename="")
    assert shown["first reply"]["text"] == "more" and shown["about another"] == {} and shown["malformed"] is None
    assert asked["canQuote"]
    send(dict(payload(changed, "new text"), quoteId=asked["id"]), quote=dict(id="FIRST", text="inbound", outgoing=False))
    page = call("workspace.thread", **linked)
    assert not page["draft"] and page["messages"][-1]["text"] == "new text"
    assert page["messages"][-1]["reply"]["id"] == asked["id"]
    # A linked conversation can be changed like an assistant one, under this same grant.
    changed = dict(linked, lastId=page["lastId"])
    rows = lambda: {m["text"]: m for m in call("workspace.thread", **linked)["messages"]}
    peer_text = rows()["more"]

    def request(row, kind, text="", **extra):
        return dict(linked, messageId=row["id"], expectedText=row["text"], change=kind, text=text, **extra)

    def change(row, kind, text=""):
        proof = request(row, kind, text)
        action = {"react": "desktop-react", "pin": "desktop-pin", "unpin": "desktop-pin"}.get(kind, "desktop-change")
        count = len(device.commands(action))
        preview = call("send.changePrepare", **proof)
        assert preview["sender"] == SELF and len(device.commands(action)) == count
        reject("send.changeStart", dict(proof, operation=preview["operation"], confirm=True), {"confirm": False})
        operation = call("send.changePrepare", **proof)["operation"]
        result = call("send.changeStart", **proof, operation=operation, confirm=True)
        command = until(lambda: device.commands(action)[count:])[0]
        assert command["phone"] == CONTACT
        now = time()
        if kind == "react":
            device.emit("private-reacted", phone=CONTACT, id=command["id"], originalId=command["originalId"],
                        outgoing=command["outgoing"], emoji=text, at=int(now*1000))
        elif action == "desktop-pin":
            device.emit("private-pinned", phone=CONTACT, id=command["id"], originalId=command["originalId"],
                        outgoing=command["outgoing"], seconds=int(text or 0), at=int(now*1000))
        else:
            device.emit("private-changed", phone=CONTACT, id=command["id"], originalId=command["originalId"],
                        outgoing=True, change=kind, body=text, at=int(now))
        done = wait(lambda: call("send.poll", **THIRD, ticket=result["ticket"]), lambda r: r["phase"] != "sending")
        assert done["phase"] == "sent", done

    state = call("send.changeStatus", **request(peer_text, "react"))
    assert state["react"] and not state["edit"] and not state["revoke"]
    reject("send.changePrepare", request(peer_text, "react", "👍"), dict(role="assistant"), dict(role="support"), dict(account="A"),
           dict(generation=999), dict(phone=OTHER), dict(customerId=0), dict(threadId=0), dict(waiting=True), dict(change="read", text=""),
           dict(change="edit"), dict(change="revoke", text=""), dict(expectedText="other"))
    change(peer_text, "react", "👍")
    assert rows()["more"]["myReaction"] == "👍"
    shared = lambda: [(p["text"], p["mine"]) for p in call("workspace.thread", **linked)["pins"] if p["shared"]]
    change(peer_text, "pin", "86400")
    assert shared() == [("more", True)] and call("send.changeStatus", **request(peer_text, "pin"))["pinned"]
    change(peer_text, "unpin")
    assert not shared() and not call("send.changeStatus", **request(peer_text, "pin"))["pinned"]
    change(rows()["new text"], "edit", "better text")
    assert "new text" not in rows()
    change(rows()["better text"], "revoke")
    assert "better text" not in rows()
    page = call("workspace.thread", **linked)
    # Recalling the original also recalls every excerpt of it.
    device.emit("desktop-change", phone=CONTACT, id="FIRST", outgoing=False, change="revoke", at=int(time()))
    page = wait(lambda: call("workspace.thread", **linked),
                lambda p: next(m for m in p["messages"] if m["id"] == asked["id"])["change"] == "revoke")
    assert all("inbound" not in (m["text"], (m["reply"] or {}).get("text")) for m in page["messages"])
    changed = dict(linked, lastId=page["lastId"])
    call("workspace.draft", **changed, text="uncertain")
    proof = payload(changed, "uncertain")
    send(proof, unknown=True)
    reject("workspace.draft", dict(changed, text="replacement", expectedDraft="uncertain"), {})
    preview = call("send.prepare", **proof, allowReview=True)
    assert preview["unconfirmedAt"]
    call("send.resolve", **proof, confirm=True, operation=preview["operation"], verified="sent")
    assert not call("workspace.thread", **linked)["draft"]
    assert not device.commands("desktop-read") and not device.commands("media-send")
    assert len(device.commands("send")) == 3

    call("session.lock")
    call("session.unlock", password=PASSWORD)
    assert not connection()["send"]
    reject("device.enableSend", grant_request, {})
    reject("send.prepare", proof, {})
    reject("send.changePrepare", request(rows()["more"], "react", ""), {})
    regrant = grant_for(linked)
    reject("device.enableSend", regrant, dict(customerId=0), dict(threadId=0), dict(peer=OTHER))
    assert call("device.enableSend", **regrant)["send"]
    device.emit("reconnecting")
    assert not wait(connection, lambda r: r["phase"] == "reconnecting")["send"]
    device.emit("online")
    wait(connection, lambda r: r["approval"] != regrant["approval"])
    device.emit("archive-ready")
    assert not wait(connection, lambda r: r["phase"] == "online" and not r["archiveWaiting"])["send"]
    reject("device.enableSend", regrant, {})
    assert len(device.commands("send")) == 3


if __name__ == "__main__":
    run_fixture(verify, REACTION_DEVICE)
    print("PASS direct third-party text replies, changes, sender and peer checks, stale previews, lock and reconnect")
