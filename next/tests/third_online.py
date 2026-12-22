"""Private third-party receivers, with synthetic direct and loopback WAHA devices."""
from tempfile import TemporaryDirectory
from time import time
from uuid import uuid4

from auto_portraits import HELPER, respond
from capture import workspace
from device import CONTACT, OTHER, SELF, grant, jid, message, poll, probe, server
from device_direct import temporary_device, until
from device_history import HistoryDevice
from direct_groups import bind
from seat_online import wait
from send_live import Replies, wait_for_round

THIRD = dict(account="T", role="third")
PEER = dict(THIRD, phone=CONTACT)


def configure(call, transport):
    call("maintenance.account", operation="bind", code="T", role="third", binding="三方测试",
         scope="all", transport=transport)
    assert not call("assistant.settings")
    setting, = call("assistant.settings", role="third")
    assert setting["account"] == "T" and not setting["archive"]
    call("assistant.authorize", account="T", archive=True, expect_error="用途")
    access = dict(grant(call, "T"), role="third")
    call("device.probe", **access, scope="all", me=SELF, consent=True, expect_error="归档")
    call("assistant.authorize", **THIRD, generation=setting["generation"], archive=True, media=True)
    call("device.info", **access, expect_error="授权")
    call("device.info", **grant(call, "T"), expect_error="授权")
    return dict(grant(call, "T"), role="third")


def pending(call):
    return call("assistant.pending", **PEER)


def waiting_reply(call, text):
    page = pending(call)
    assert page["composer"]["canSend"]
    proof = dict(PEER, generation=page["composer"]["generation"], expectedDraft="", expectedFile="")
    call("assistant.waitingDraft", **proof, text=text)
    return dict(proof, expectedDraft=text, waiting=True, latestPendingId=page["latestPendingId"])


def start(call, proof):
    call("send.prepare", **dict(proof, role="assistant"), expect_error="在线连接")
    preview = call("send.prepare", **proof, expectedSender=SELF)
    assert preview["sender"] == SELF and preview["phone"] == CONTACT and preview["account"] == "T"
    args = dict(proof, expectedSender=SELF, operation=preview["operation"], confirm=True)
    call("send.start", **dict(args, role="assistant"), expect_error="在线连接")
    result = call("send.start", **args)
    assert result["role"] == "third"
    call("send.poll", account="T", ticket=result["ticket"], expect_error="失效")
    return result["ticket"]


def sent(call, ticket):
    result = wait(lambda: call("send.poll", **THIRD, ticket=ticket), lambda r: r["phase"] != "sending")
    assert result["phase"] == "sent", result


def direct_reply(call, device, proof):
    count = len(device.commands("send"))
    ticket = start(call, proof)
    command = wait(lambda: device.commands("send"), lambda rows: len(rows) > count)[count]
    assert command["phone"] == CONTACT and command["text"] == proof["expectedDraft"]
    assert call("send.poll", **THIRD, ticket=ticket)["phase"] == "sending"
    device.private(command["text"], outgoing=True, key=command["id"], ack=2)
    device.emit("private-sent", id=command["id"])
    sent(call, ticket)
    device.emit("desktop-ack", id=command["id"], phone=CONTACT, outgoing=True, ack=3)
    assert len(device.commands("send")) == count + 1


def check_direct(home, runtime):
    with workspace(home, create=True) as call:
        access = configure(call, "device")
        bind(call, "A", "assistant")
        call("assistant.authorize", account="A", archive=True)
        device = HistoryDevice(runtime).profile(SELF)
        scope = dict(scope="all", media=True, includeArchived=True)
        args = dict(access, **scope, me=SELF, consent=True)
        call("device.probe", **args, webPhone=SELF, expect_error="号码不一致")
        ticket = call("device.probe", **args)["ticket"]
        assert poll(call, ticket)["phase"] == "ready"
        call("device.start", ticket=ticket, role="third", **scope, confirm=True, background=True, resume=True,
             profileNames=True, portraits=True)
        until(lambda: device.commands("sync-settings"))
        device.emit("archive-ready")
        device.private("third", key="IN")
        device.private("third", key="IN")
        device.private("old", key="OLD", history=True, notify=False, at=int(time())-100)
        wait(lambda: pending(call), lambda r: r["total"] == 2)
        assert not call("assistant.coverage", kind="inbox")["rows"]
        assert call("assistant.coverage", kind="inbox", role="third")["rows"][0]["account"] == "T"
        assert call("chat.unread") == dict(assistant=0, support=0, vip=0, third=1)
        assert not call("workspace.snapshot")["customerCount"]
        row, = call("device.list")["rows"]
        assert row["role"] == "third" and not row["send"] and row["autoResume"]
        enable = dict(ticket=ticket, account="T", approval=row["approval"], phone=SELF, peer=CONTACT, confirm=True)
        call("device.enableSend", **enable, expect_error="重新核对")
        call("device.enableSend", role="third", **enable)
        assert not call("send.available", account="T", peer=CONTACT)["available"]
        assert call("send.available", **THIRD, peer=CONTACT)["available"]
        direct_reply(call, device, waiting_reply(call, "unlinked"))
        page = wait(lambda: pending(call), lambda p: any(r["delivery"] == "已读" for r in p["rows"]))
        assert page["total"] == 3 and not page["composer"]["draft"]
        # Answer an outstanding pending thumbnail, then let an independent CRM write link the number.
        first = until(lambda: device.commands("desktop-contact"))[0]
        assert first["photo"] and not first["publicName"]
        respond(device, first, data="")
        customer = call("customers.save", phone=CONTACT, name=CONTACT, channel="客户中心")
        request = until(lambda: next((q for q in device.commands("desktop-contact") if q.get("publicName")), None))
        assert request["photo"]
        respond(device, request, data="", publicName=True, pushname="", name="private note")
        # A later contact event triggers a name-only recheck. It cannot block a message or supply a name.
        device.emit("desktop-name-ready", phone=CONTACT, connectionId=str(uuid4()))
        device.emit("desktop-name-ready", phone=CONTACT, pushname="unverified")
        recheck = until(lambda: next((q for q in device.commands("desktop-contact") if not q["photo"]), None))
        assert recheck["publicName"] and not recheck["thumbnail"]
        device.private("during lookup", key="M2")
        def linked():
            return call("workspace.snapshot", inboxPage=True, role="third")["contacts"]
        row, = wait(linked, lambda rows: rows and rows[0]["preview"] == "during lookup")
        assert row["name"] == CONTACT and row["role"] == "third" and row["id"] == customer["id"]
        assert not call("workspace.snapshot", inboxPage=True, role="assistant")["contacts"]
        respond(device, recheck, data="", thumbnail=False, publicName=True, pushname="public label")
        row, = wait(linked, lambda rows: rows[0]["name"] == "public label")
        target = dict(THIRD, threadId=row["threadId"], customerId=row["id"])
        thread = call("workspace.thread", **target)
        assert len(thread["messages"]) == 4 and not pending(call)["total"]
        call("workspace.read", **target, lastId=thread["lastId"], latestInsert=thread["latestInsert"])
        call("workspace.draft", **target, text="linked")
        direct_reply(call, device, dict(target, phone=CONTACT, version=row["version"], generation=thread["generation"],
            lastId=thread["lastId"], expectedDraft="linked", expectedFile=""))
        assert len(call("workspace.thread", **target)["messages"]) == 5
        # Same peer, same external ID on an independent assistant device must remain a separate message.
        assistant = HistoryDevice(runtime).profile(OTHER)
        ticket_a = call("device.probe", **grant(call), scope="all", me=OTHER, consent=True)["ticket"]
        assert poll(call, ticket_a)["phase"] == "ready"
        call("device.start", ticket=ticket_a, scope="all", confirm=True, background=True)
        until(lambda: assistant.commands("sync-settings"))
        assistant.private("assistant", key="IN")
        assistant_row, = wait(lambda: call("workspace.snapshot", inboxPage=True, role="assistant")["contacts"],
                              lambda rows: len(rows) == 1)
        assert assistant_row["account"] == "A" and assistant_row["role"] == "assistant"
        assert len(call("workspace.thread", **target)["messages"]) == 5
        # Existing draft forwarding may span accounts, but never private roles.
        phone = "+12025550138"
        call("customers.save", name="同角色目标", phone=phone)
        device.private("another", phone=phone)
        options = wait(lambda: call("workspace.snapshot", role="third", contactsOnly=True)["contacts"],
                       lambda rows: len(rows) == 2)
        assert all(row["role"] == "third" and row["account"] == "T" for row in options)
        other = next(row for row in options if row["phone"] == phone)
        destination = dict(THIRD, threadId=other["threadId"], customerId=other["id"])
        peer = dict(role="assistant", account="A", customerId=assistant_row["id"], threadId=assistant_row["threadId"])
        original = thread["messages"][0]
        payload = dict(target, ids=[original["id"]], value=original["text"], op="forwardSelected")
        call("assistant.message", **payload, targets=[other["threadId"], peer["threadId"]], expect_error="跨角色")
        call("assistant.message", **peer, op="forward", target=other["threadId"], value="cross", expect_error="跨角色")
        assert not call("workspace.thread", **peer)["draft"]
        assert not call("workspace.thread", **destination)["draft"]
        call("assistant.message", **payload, targets=[other["threadId"]])
        assert call("workspace.thread", **destination)["draft"] == original["text"]
        call("device.stop", ticket=ticket_a)

    with workspace(home) as call:
        device = HistoryDevice(runtime).profile(SELF)
        assert not call("device.resume", **grant(call, "T"))["started"]
        assert call("device.resume", **access, send=True)["started"]
        until(lambda: device.commands("sync-settings"))
        device.emit("archive-ready")
        device.private("after restart", key="NEXT")
        wait(lambda: call("workspace.thread", **target), lambda r: len(r["messages"]) == 6)
        assert not call("send.available", **THIRD, peer=CONTACT)["available"]
        call("assistant.authorize", **THIRD, generation=access["generation"], archive=False)
        until(lambda: not call("device.list")["rows"])
        assert not call("device.resume", **access)["started"]


def check_waha(call, mock):
    mock.RequestHandlerClass = Replies
    mock.posts, mock.code, mock.delay = [], 200, False
    mock.messages[jid(CONTACT)] = [message(CONTACT, "M1", "incoming")]
    ticket, room = probe(call, mock, configure(call, "waha"))
    assert room["phone"] == SELF
    call("device.start", ticket=ticket, role="third", scope="single", peer=CONTACT, confirm=True, background=True, send=True)
    wait_for_round(call, 1)
    assert pending(call)["total"] == 1
    assert not call("send.available", **THIRD, peer=OTHER)["available"]
    sent(call, start(call, waiting_reply(call, "loopback")))
    assert len(mock.posts) == 1 and mock.posts[0][1]["text"] == "loopback"
    mock.messages[jid(CONTACT)] = [dict(mock.reply, ack=3)]
    call("device.now", ticket=ticket)
    wait_for_round(call, 2)
    page = pending(call)
    assert page["total"] == 2 and page["rows"][0]["delivery"] == "已读"
    call("device.stop", ticket=ticket)


if __name__ == "__main__":
    with temporary_device(HELPER) as runtime, TemporaryDirectory() as home:
        check_direct(home, runtime)
    with TemporaryDirectory() as home, server() as mock, workspace(home, create=True) as call:
        check_waha(call, mock)
    print("PASS third private direct and WAHA, scoped drafts, receipt isolation, late public names and read-only resume")
