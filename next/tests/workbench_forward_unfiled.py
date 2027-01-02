"""Forward from a private chat without a customer profile into a filed conversation. Disposable database and synthetic device."""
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

THIRD_PHONE, OUTSIDE = "+12025550177", "+12025550178"
IMAGE = b"\x89PNG\r\n\x1a\nimage"


def verify(call, runtime):
    for code in "AB":
        bind(call, code, "assistant")
        call("assistant.authorize", account=code, archive=True, media=True)
    people = {phone: group_chat(call, name, phone) for name, phone in [("目标", OTHER), ("第三位", THIRD_PHONE)]}
    generation = lambda code="A": grant(call, code)["generation"]

    device = HistoryDevice(runtime).profile(SELF)
    scope = dict(scope="all", media=True)
    ticket = call("device.probe", **grant(call, "A"), **scope, me=SELF, consent=True)["ticket"]
    assert poll(call, ticket)["phase"] == "ready"
    call("device.start", **scope, ticket=ticket, confirm=True, background=True)
    until(lambda: device.commands("sync-settings"))
    device.emit("archive-ready")
    for index, text in enumerate(["  Price list attached\n第二行 ", "to recall", "[限时消息未保存]", "original"]):
        device.private(text, key=f"M{index}")
    device.private("other number", phone=OUTSIDE, key="X1")
    device.emit("private-media-offer", key="PIC", token="PIC", phone=CONTACT, outgoing=False)
    assert until(lambda: device.commands("media-fetch"))[0]["allow"]
    device.emit("private-media", phone=CONTACT, at=int(time()), outgoing=False, key="PIC", caption="Sample",
                name="photo.png", data=b64encode(IMAGE).decode(), mime="image/png", notify=True)

    def pending(phone=CONTACT):
        return call("assistant.pending", account="A", phone=phone)

    def read(phone):
        row = people[phone]
        return call("workspace.thread", role="assistant", account="A", phone=phone, threadId=row["threadId"],
                    customerId=row["id"], generation=generation())

    def to(phone):
        row = people[phone]
        version = next(r["version"] for r in call("customers.list", q=phone)["rows"] if r["id"] == row["id"])
        return dict(threadId=row["threadId"], customerId=row["id"], phone=phone, version=version)

    def payload(message, phone):
        return dict(role="assistant", account="A", phone=CONTACT, generation=generation(), waiting=True, messageId=message["id"],
                    expectedText=message["body"], expectedName=message["filename"], target=to(phone))

    def reject(proof, *changes):
        for change in changes:
            call("workbench.forward", **(proof | change), reject=True)

    def empty(*phones):
        for phone in phones:
            assert not read(phone)["draft"] and not read(phone)["draftFile"]

    page = wait(pending, lambda p: len(p["rows"]) == 5)
    wait(lambda: pending(OUTSIDE), lambda p: p["rows"])
    rows = {m["body"].strip(): m for m in page["rows"]}
    picture = next(m for m in page["rows"] if m["filename"])
    text, limited = rows["Price list attached\n第二行"], rows["[限时消息未保存]"]
    assert text["canForward"] and picture["canForward"] and not limited["canForward"]

    proof = payload(text, OTHER)
    source = people[THIRD_PHONE]
    reject(proof, {"role": "third"}, {"role": "support"}, {"account": "B"}, {"generation": 999}, {"phone": OTHER}, {"phone": OUTSIDE},
           {"phone": SELF}, {"waiting": False}, {"threadId": source["threadId"]}, {"customerId": source["id"]}, {"messageId": 0},
           {"messageId": pending(OUTSIDE)["rows"][0]["id"]}, {"expectedText": "changed"}, {"expectedName": "a.txt"},
           {"text": "injected"}, {"target": None},
           *({"target": to(OTHER) | bad} for bad in
             [dict(phone=CONTACT), dict(version=-1), dict(customerId=source["id"]), dict(threadId=source["threadId"]),
              dict(threadId=0, customerId=0, phone=OUTSIDE)]))
    reject(payload(limited, OTHER), {})
    empty(OTHER, THIRD_PHONE)

    assert call("workbench.forward", **proof) == {"threadId": people[OTHER]["threadId"]}
    assert read(OTHER)["draft"] == "Price list attached\n第二行" and not read(OTHER)["draftFile"]
    empty(THIRD_PHONE)
    # An existing draft is never replaced.
    reject(payload(picture, OTHER), {})
    call("workbench.forward", **payload(picture, THIRD_PHONE))
    staged = read(THIRD_PHONE)
    assert staged["draft"] == "Sample" and staged["draftFile"]["filename"] == "photo.png"
    file = call("assistant.file", role="assistant", account="A", phone=THIRD_PHONE, generation=generation(), draft=True,
                threadId=people[THIRD_PHONE]["threadId"], customerId=people[THIRD_PHONE]["id"], expectedFile=staged["draftFile"]["token"])
    assert file["data"] == b64encode(IMAGE).decode()
    # No profile appears for the number the message came from, and its own draft stays empty.
    assert call("workspace.snapshot")["customerCount"] == 2
    page = pending()
    assert len(page["rows"]) == 5 and not page["composer"]["draft"] and not page["linkedThread"]

    def clear():
        call("workspace.draft", role="assistant", account="A", generation=generation(), threadId=people[OTHER]["threadId"],
             customerId=people[OTHER]["id"], text="", expectedDraft=read(OTHER)["draft"], version=to(OTHER)["version"], lastId=read(OTHER)["lastId"])

    # Recalled text cannot come back through a forward, and an edit needs a fresh choice.
    clear()
    recalled, edited = payload(rows["to recall"], OTHER), payload(rows["original"], OTHER)
    device.emit("desktop-change", phone=CONTACT, id="M1", outgoing=False, change="revoke", at=int(time()))
    device.emit("desktop-change", phone=CONTACT, id="M3", outgoing=False, change="edit", body="corrected", at=int(time()))
    page = wait(pending, lambda p: any(m["body"] == "corrected" for m in p["rows"])
                and next(m for m in p["rows"] if m["id"] == rows["to recall"]["id"])["canForward"] is False)
    gone = next(m for m in page["rows"] if m["id"] == rows["to recall"]["id"])
    reject(recalled, {}, {"expectedText": gone["body"]})
    reject(edited, {})
    empty(OTHER)

    # Withdrawing local media access closes files but not text.
    call("assistant.authorize", account="A", archive=True, media=False)
    reject(payload(picture, OTHER), {})
    call("workbench.forward", **payload(next(m for m in page["rows"] if m["body"] == "corrected"), OTHER))
    assert read(OTHER)["draft"] == "corrected"
    clear()
    # Once the number belongs to a customer, the unfiled copy is no longer a source.
    proof = payload(text, OTHER)
    group_chat(call, "后来建档", CONTACT)
    reject(proof, {})
    empty(OTHER)
    assert not device.commands("send") and not device.commands("media-send")


if __name__ == "__main__":
    run_fixture(verify, REACTION_DEVICE)
    print("PASS forwarding from an unfiled chat: exact text and file, current scope only, no recalled or limited content, no profile, nothing sent")
