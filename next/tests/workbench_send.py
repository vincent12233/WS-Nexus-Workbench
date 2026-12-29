"""M1. An approved translation, never the source draft, crosses the fake device pipe."""
from tempfile import TemporaryDirectory

from capture import workspace
from device import SELF, CONTACT, grant, poll
from device_direct import temporary_device, until
from device_history import HistoryDevice, seed_private
from private_submission import HELD
from send_live import wait_for_result


def run(call, runtime):
    target = seed_private(call)
    device = HistoryDevice(runtime).profile(SELF)
    scope = dict(scope="single", peer=CONTACT)
    ticket = call("device.probe", **grant(call), **scope, me=SELF, consent=True)["ticket"]
    assert poll(call, ticket)["phase"] == "ready"
    call("device.start", **scope, ticket=ticket, background=True, send=True, confirm=True)

    def read():
        return call("workspace.thread", **target)

    def proof():
        state = read()
        return dict(target, generation=state["generation"], expectedDraft=state["draft"],
                    expectedFile="", lastId=state["lastId"], expectedSender=SELF)

    source, translated = "您好，明天见。", "Hola, hasta mañana."
    call("workspace.draft", **proof(), text=source)
    payload = dict(proof(), outgoingText=translated)
    preview = call("send.prepare", **payload)
    assert preview["text"] == translated and read()["draft"] == source
    assert not device.commands("send")
    call("send.start", **dict(payload, outgoingText="Other text"), confirm=True,
         operation=preview["operation"], expect_error="变化")
    assert not device.commands("send")
    call("send.prepare", **dict(payload, outgoingText="   "), expect_error="译文")
    preview = call("send.prepare", **payload)
    sent = call("send.start", **payload, confirm=True, operation=preview["operation"])
    command = until(lambda: device.commands("send"))[0]
    assert command["text"] == translated
    device.private(translated, key=command["id"], outgoing=True, ack=2)
    device.emit("private-sent", id=command["id"])
    wait_for_result(call, sent, "sent")
    assert read()["draft"] == "" and [m["text"] for m in read()["messages"]] == [translated]

    call("workspace.draft", **proof(), text="还有一个问题")
    payload = dict(proof(), outgoingText="One more question")
    op = call("send.prepare", **payload)["operation"]
    sent = call("send.start", **payload, confirm=True, operation=op)
    command = until(lambda: device.commands("send")[1:])[0]
    device.emit("private-sent", id=command["id"])
    wait_for_result(call, sent, "unknown")
    assert read()["draft"] == payload["outgoingText"] and read()["deliveryWarning"]
    call("send.prepare", **proof(), expect_error="阻止重复发送")
    preview = call("send.prepare", **proof(), allowReview=True)
    assert preview["unconfirmedAt"] and preview["text"] == payload["outgoingText"]
    call("send.resolve", **proof(), verified="sent", confirm=True, operation=preview["operation"])
    assert len(device.commands("send")) == 2 and not read()["draft"]

    source, translated = "请稍候。", "Un momento, por favor."
    call("workspace.draft", **proof(), text=source)
    payload = dict(proof(), outgoingText=translated)
    op = call("send.prepare", **payload)["operation"]
    sent = call("send.start", **payload, confirm=True, operation=op)
    command = until(lambda: device.commands("send")[2:])[0]
    device.emit("private-command-error", id=command["id"], dispatched=False)
    wait_for_result(call, sent, "failed")
    assert read()["draft"] == source and len(device.commands("send")) == 3


if __name__ == "__main__":
    with temporary_device(HELD) as runtime, TemporaryDirectory() as home, workspace(home, create=True) as call:
        run(call, runtime)
    print("PASS M1 translated delivery, preview tampering, echo, uncertainty and manual resolution")
