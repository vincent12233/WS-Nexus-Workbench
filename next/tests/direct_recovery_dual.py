"""Delayed direct replies when one of two accounts is revoked during an outage."""
from tempfile import TemporaryDirectory
from time import monotonic, sleep, time

from capture import group_customer, workspace
from connection_restart import per_account, starts, stoppable
from device import CONTACT, grant, poll
from device_direct import temporary_device, until
from device_history import HistoryDevice
from direct_groups import FAKE, bind


OWNERS = {"A": "+12025550201", "B": "+12025550202"}
DRAFT = {"A": "A 的报价", "B": "B 的报价"}


def check(call, runtime):
    customer = group_customer(call, "同一位客户", CONTACT)
    devices, targets, tickets, attempts, commands = {}, {}, {}, {}, {}

    def read(code):
        return call("workspace.thread", **targets[code])

    def texts(code):
        return [m["text"] for m in read(code)["messages"]]

    def status(code):
        return call("send.poll", account=code, ticket=attempts[code]["ticket"])["phase"]

    def unread(a, b):
        data = call("chat.unread", byAccount=True)
        assert data["chatUnread"]["assistant"] == a + b, data
        assert {r["account"]: r["unread"] for r in data["accountUnread"]} == {"A": a, "B": b}, data

    for code, phone in OWNERS.items():
        bind(call, code, "assistant")
        call("assistant.authorize", account=code, archive=True)
        thread = call("workspace.start", account=code, customerId=customer["id"])
        targets[code] = dict(account=code, customerId=customer["id"], threadId=thread["threadId"],
                             phone=CONTACT, version=customer["version"])
        device = devices[code] = HistoryDevice(runtime).profile(phone)
        scope = dict(scope="single", peer=CONTACT)
        ticket = call("device.probe", **grant(call, code), **scope, me=phone, consent=True)["ticket"]
        tickets[code] = ticket
        assert poll(call, ticket)["phase"] == "ready"
        call("device.start", **scope, ticket=ticket, background=True, send=True, resume=True, confirm=True)
        until(lambda: device.commands("add"))

    for code, device in devices.items():
        state = read(code)
        proof = dict(targets[code], generation=state["generation"], lastId=state["lastId"], expectedFile="")
        call("workspace.draft", **proof, text=DRAFT[code], expectedDraft="")
        proof["expectedDraft"] = DRAFT[code]
        op = call("send.prepare", **proof)["operation"]
        attempts[code] = call("send.start", **proof, operation=op, confirm=True)
        command, = until(lambda: device.commands("send"))
        assert command["phone"] == CONTACT and command["text"] == DRAFT[code]
        commands[code] = command
        assert status(code) == "sending"

    # Incoming activity begins after confirmation. Unread threads cannot send.
    for code, device in devices.items():
        device.private(code + " 来信", key="SAME")
        until(lambda: texts(code) == [code + " 来信"])
    unread(1, 1)
    a, b = devices["A"], devices["B"]
    old_a, old_b = (commands[k]["connectionId"] for k in OWNERS)
    key_a, key_b = (commands[k]["id"] for k in OWNERS)
    assert old_a != old_b and key_a != key_b
    prior = grant(call, "A")
    # A stale confirmation must not disconnect either in-flight operation.
    call("maintenance.account", operation="revoke", code="A", role="assistant",
         revision=prior["revision"] + 1, confirm=True, expect_error="账号已变化")
    assert {r["account"]: r["ticket"] for r in call("device.list")["rows"]} == tickets
    assert status("A") == status("B") == "sending"
    before_b = len(b.commands("add"))
    b.emit("reconnecting")
    until(lambda: call("device.poll", ticket=tickets["B"])["phase"] == "reconnecting")
    a.emit("offline")
    until(lambda: call("device.poll", ticket=tickets["A"])["phase"] == "reconnecting")
    retry_start = monotonic()
    call("maintenance.account", operation="revoke", code="A", role="assistant",
         revision=prior["revision"], confirm=True)
    # A slow machine may have retried A before the revocation. Nothing may start afterwards.
    started_a, before_a = starts(a), len(a.commands("add"))
    immediate = call("device.list")
    assert [row["account"] for row in immediate["rows"]] == ["B"], immediate
    assert immediate["rows"][0]["ticket"] == tickets["B"]
    assert not immediate["errors"], immediate["errors"]
    b.emit("online")
    until(lambda: len(b.commands("add")) > before_b)
    current = b.commands("add")[-1]["connectionId"]
    assert current not in (old_a, old_b)
    until(lambda: status("B") == "unknown")
    assert status("A") == "unknown"
    call("device.resume", **prior, expect_error="授权已变化")
    assert not call("send.available", account="A", peer=CONTACT)["available"]

    def pending(code):
        state = read(code)
        assert state["deliveryWarning"] and state["draft"] == DRAFT[code], state
        assert status(code) == "unknown"

    def receipt(key, connection, ack):
        b.emit("desktop-ack", phone=CONTACT, outgoing=True, id=key, connectionId=connection, ack=ack)

    # Hold back stale message and receipt packets until B has a new socket.
    # Reuse the incoming ID below so an old packet cannot claim it first.
    for link in (old_b, old_a):
        b.private("旧连接的来信", key="LATE", connectionId=link)
        b.private(DRAFT["B"], key=key_b, outgoing=True, ack=3, connectionId=link)
        receipt(key_b, link, 3)
    stamp = int(time())
    b.private("B 新来信", key="LATE", at=stamp)
    b.private("B 新来信", key="LATE", at=stamp)
    until(lambda: "B 新来信" in texts("B"))
    assert texts("B") == ["B 来信", "B 新来信"]
    assert texts("A") == ["A 来信"]
    unread(1, 2)
    pending("A")
    pending("B")

    # Even a valid B echo with A's exact peer, text and operation ID belongs
    # to B. A's unknown attempt is historical and cannot be confirmed by B.
    b.private(DRAFT["A"], key=key_a, outgoing=True, ack=3, at=stamp + 1)
    b.private(DRAFT["B"], key=key_b, outgoing=True, ack=0, at=stamp + 2)
    until(lambda: len(texts("B")) == 4)
    assert [m["delivery"] for m in read("B")["messages"][-2:]] == ["已读", "等待平台确认"]
    pending("A")
    pending("B")
    receipt(key_b, current, 2)
    until(lambda: status("B") == "sent")
    receipt(key_b, old_b, 3)
    b.private("B 仍在接收", key="BARRIER", at=stamp + 3)
    until(lambda: "B 仍在接收" in texts("B"))
    assert texts("B") == ["B 来信", "B 新来信", DRAFT["A"], DRAFT["B"], "B 仍在接收"]
    final = read("B")
    assert not final["draft"] and not final["deliveryWarning"]
    assert final["messages"][-2]["delivery"] == "已送达"
    # The first supervisor retry is due after one second.
    sleep(max(0, 1.5 - (monotonic() - retry_start)))
    active = call("device.list")
    job, = active["rows"]
    assert (job["account"], job["ticket"], job["phase"]) == ("B", tickets["B"], "online")
    assert not active["errors"], active["errors"]
    assert starts(a) == started_a and starts(b) == 1 and len(a.commands("add")) == before_a
    assert len(b.commands("add")) == before_b + 1
    for code, device in devices.items():
        assert device.commands("send") == [commands[code]]
        assert not device.commands("desktop-read") and not device.commands("media-send")
    pending("A")
    assert texts("A") == ["A 来信"]
    unread(1, 3)
    assert call("maintenance.health")["integrity"]


if __name__ == "__main__":
    with temporary_device(per_account(stoppable(FAKE))) as runtime, TemporaryDirectory() as home:
        with workspace(home, create=True) as call:
            check(call, runtime)
    print("PASS dual disconnect: revoked A stays stopped, B rejects stale packets, only B reconciles, no resend")
