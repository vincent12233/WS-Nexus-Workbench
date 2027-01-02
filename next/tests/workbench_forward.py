"""Forward a message into another conversation's empty draft. Disposable database and synthetic device."""
from base64 import b64encode
from time import time

from capture import group_chat
from device import CONTACT, OTHER, SELF, grant, poll
from device_direct import until
from device_history import HistoryDevice
from direct_groups import bind
from private_reactions import REACTION_DEVICE
from seat_online import wait
from workbench_media_core import run_fixture

THIRD_PHONE = "+12025550177"
IMAGE = b"\x89PNG\r\n\x1a\nimage"


def verify(call, runtime):
    bind(call, "A", "assistant")
    bind(call, "B", "assistant")
    call("assistant.authorize", account="A", archive=True, media=True)
    call("assistant.authorize", account="B", archive=True, media=True)
    people = {phone: group_chat(call, name, phone) for name, phone in
              [("来源", CONTACT), ("目标", OTHER), ("第三位", THIRD_PHONE)]}

    def place(phone, account="A"):
        row = people[phone]
        thread = row["threadId"] if account == "A" else \
            call("workspace.start", customerId=row["id"], account=account)["threadId"]
        return dict(role="assistant", account=account, phone=phone, threadId=thread, customerId=row["id"],
                    generation=grant(call, account)["generation"])

    source, target, third = place(CONTACT), place(OTHER), place(THIRD_PHONE)
    device = HistoryDevice(runtime).profile(SELF)
    scope = dict(scope="all", media=True)
    ticket = call("device.probe", **grant(call, "A"), **scope, me=SELF, consent=True)["ticket"]
    assert poll(call, ticket)["phase"] == "ready"
    call("device.start", **scope, ticket=ticket, confirm=True, background=True)
    until(lambda: device.commands("sync-settings"))
    device.emit("archive-ready")
    for index, text in enumerate(["  Price list attached\n第二行 ", "to recall", "[限时消息未保存]", "original"]):
        device.private(text, key=f"M{index}")
    device.emit("private-media-offer", key="PIC", token="PIC", phone=CONTACT, outgoing=False)
    assert until(lambda: device.commands("media-fetch"))[0]["allow"]
    device.emit("private-media", phone=CONTACT, at=int(time()), outgoing=False, key="PIC", caption="Sample",
                name="photo.png", data=b64encode(IMAGE).decode(), mime="image/png", notify=True)

    def read(chat):
        return call("workspace.thread", **chat)

    page = wait(lambda: read(source), lambda p: len(p["messages"]) == 5)
    rows = {m["text"].strip(): m for m in page["messages"]}
    picture = next(m for m in page["messages"] if m["filename"])

    def to(chat):
        version = next(r["version"] for r in call("customers.list", q=chat["phone"])["rows"] if r["id"] == chat["customerId"])
        return dict(threadId=chat["threadId"], customerId=chat["customerId"], phone=chat["phone"], version=version)

    def payload(message, chat, origin=source):
        return dict(origin, messageId=message["id"], expectedText=message["text"],
                    expectedName=message["filename"], target=to(chat))

    def reject(proof, *changes):
        for change in changes:
            call("workbench.forward", **(proof | change), reject=True)

    def empty(*chats):
        for chat in chats:
            assert not read(chat)["draft"] and not read(chat)["draftFile"]

    text = rows["Price list attached\n第二行"]
    proof = payload(text, target)
    other = place(OTHER, "B")
    reject(proof, {"role": "third"}, {"role": "support"}, {"account": "B"}, {"generation": 999}, {"customerId": target["customerId"]},
           {"phone": OTHER}, {"threadId": target["threadId"]}, {"messageId": 0}, {"messageId": 999999}, {"expectedText": "changed"},
           {"expectedName": "a.txt"}, {"text": "injected"}, {"confirm": True}, {"target": None}, {"target": []},
           {"target": to(source)}, {"target": to(other)},
           *({"target": to(target) | bad} for bad in
             [dict(phone=CONTACT), dict(version=-1), dict(customerId=source["customerId"]), dict(threadId=third["threadId"])]))
    # A limited message only left a notice, so there is nothing to pass on.
    reject(payload(rows["[限时消息未保存]"], target), {})
    empty(source, target, third, other)

    assert call("workbench.forward", **proof) == {"threadId": target["threadId"]}
    assert read(target)["draft"] == "Price list attached\n第二行" and not read(target)["draftFile"]
    assert not read(target)["messages"] and not device.commands("send")
    empty(source, third, other)
    # An existing draft is never replaced.
    reject(payload(rows["original"], target), {})
    reject(payload(picture, target), {})
    assert read(target)["draft"] == "Price list attached\n第二行"

    # Files keep their exact bytes and caption. The source stays untouched.
    call("workbench.forward", **payload(picture, third))
    staged = read(third)
    assert staged["draft"] == "Sample" and staged["draftFile"]["filename"] == "photo.png"
    file = call("assistant.file", **third, draft=True, expectedFile=staged["draftFile"]["token"])
    assert file["data"] == b64encode(IMAGE).decode()
    assert len(read(source)["messages"]) == 5

    # Recalled text cannot come back through a forward, and an edit needs a fresh choice.
    call("workspace.draft", **target, text="", expectedDraft=read(target)["draft"], version=to(target)["version"],
         lastId=read(target)["lastId"])
    recalled = payload(rows["to recall"], target)
    edited = payload(rows["original"], target)
    device.emit("desktop-change", phone=CONTACT, id="M1", outgoing=False, change="revoke", at=int(time()))
    device.emit("desktop-change", phone=CONTACT, id="M3", outgoing=False, change="edit", body="corrected", at=int(time()))
    page = wait(lambda: read(source), lambda p: any(m["text"] == "corrected" for m in p["messages"])
                and any(m["change"] == "revoke" for m in p["messages"]))
    gone = next(m for m in page["messages"] if m["change"] == "revoke")
    reject(recalled, {}, {"expectedText": gone["text"]})
    reject(edited, {})
    empty(target)
    fixed = next(m for m in page["messages"] if m["text"] == "corrected")

    # Withdrawing local media access closes files but not text.
    call("assistant.authorize", account="A", archive=True, media=False)
    target["generation"] = source["generation"] = grant(call, "A")["generation"]
    reject(payload(picture, target), {})
    call("workbench.forward", **payload(fixed, target))
    assert read(target)["draft"] == "corrected"
    assert not device.commands("send") and not device.commands("media-send")


if __name__ == "__main__":
    run_fixture(verify, REACTION_DEVICE)
    print("PASS forwarding: exact text and file into an empty draft, isolated accounts, no recalled or limited content, nothing sent")
