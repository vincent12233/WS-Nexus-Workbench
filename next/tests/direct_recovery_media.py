"""Interrupted direct attachments need both the reviewed file and its positive receipt."""
from base64 import b64encode
from tempfile import TemporaryDirectory
from time import time

from device import CONTACT, SELF, grant, poll
from device_direct import temporary_device, until
from device_history import HistoryDevice, seed_private
from direct_recovery_private import overview, pipe
from private_submission import HELD

FILE = dict(filename="offer.txt", data=b64encode(b"quote 42").decode())


def check(home, runtime, *, caption, mismatch=None, ack_first=False):
    with pipe(home, create=True) as (call, kill):
        target = seed_private(call)
        call("assistant.authorize", account="A", archive=True, media=True)
        device = HistoryDevice(runtime).profile(SELF)
        scope = dict(scope="single", peer=CONTACT, media=True)
        ticket = call("device.probe", **grant(call), **scope, me=SELF, consent=True)["ticket"]
        assert poll(call, ticket)["phase"] == "ready"
        call("device.start", **scope, ticket=ticket, background=True, send=True, resume=True, confirm=True)
        state = call("workspace.thread", **target)
        proof = dict(target, generation=state["generation"], lastId=state["lastId"], expectedFile="")
        if caption:
            call("workspace.draft", **proof, text=caption, expectedDraft="")
        proof["expectedDraft"] = caption
        staged = call("workspace.attachDraft", **proof, **FILE)["draftFile"]
        proof["expectedFile"] = staged["token"]
        preview = call("send.prepare", **proof)
        call("send.start", **proof, operation=preview["operation"], confirm=True)
        command, = until(lambda: device.commands("media-send"))
        key = command["id"]
        assert key.lower() != preview["operation"].lower() and command["phone"] == CONTACT
        assert command["text"] == caption and command["data"] == FILE["data"]
        assert overview(call)["sending"] == 1
        kill()  # The device got the bytes. The workspace never got its result.

    with pipe(home) as (call, _):
        old = len(device.commands("add"))
        assert call("device.resume", account="A", generation=grant(call)["generation"])["started"]
        until(lambda: len(device.commands("add")) > old)
        job, = call("device.list")["rows"]
        assert not job["send"] and not job["sendFiles"] and job["media"]

        def read():
            return call("workspace.thread", **target)

        def pending():
            row, state = overview(call), read()
            assert row["unconfirmed"] == 1 and row["sending"] == 0, row
            assert state["deliveryWarning"] and state["draft"] == caption and state["draftFile"] == staged
            assert call("assistant.file", **dict(proof, lastId=state["lastId"]), draft=True) == FILE
            assert device.commands("media-send") == [command] and not device.commands("send")

        pending()
        stamp = int(time())
        device.emit("private-uploaded", id=key, at=stamp)
        ack = dict(phone=CONTACT, id=key, outgoing=True, ack=2)
        if ack_first:
            device.emit("desktop-ack", **ack)
        device.emit("private-media-offer", phone=CONTACT, key=key, token=key, outgoing=True)
        fetch, = until(lambda: device.commands("media-fetch"))
        assert fetch["allow"] and fetch["token"] == key
        pending()  # No upload event or delivery status alone attests to the file.
        packet = dict(phone=CONTACT, key=key, outgoing=True, at=stamp, name=FILE["filename"],
                      mime="text/plain", caption=caption, data=FILE["data"])
        if mismatch:
            packet.update(mismatch)
        device.emit("private-media", **packet, ack=0)
        echo, = until(lambda: read()["messages"])
        assert echo["filename"] == FILE["filename"]
        if not ack_first:
            pending()
            device.emit("desktop-ack", **ack)
        until(lambda: read()["messages"][0]["delivery"] == "已送达")
        if mismatch:
            pending()
            print("PASS mismatched", *mismatch, "keeps the original file pending", flush=True)
            return

        result = read()
        assert overview(call)["unconfirmed"] == 0, (result["deliveryWarning"], result["draftFile"])
        assert not result["draft"] and not result["draftFile"] and not result["deliveryWarning"]
        # Duplicate replay may advance delivery, never insert or send another file.
        device.emit("private-media", **packet, ack=3)
        until(lambda: read()["messages"][0]["delivery"] == "已读")
        saved, = read()["messages"]
        assert saved["id"] == echo["id"]
        assert call("assistant.file", **target, id=saved["id"]) == FILE
        assert device.commands("media-send") == [command] and not device.commands("send")
        assert not call("device.list")["errors"]
        print("PASS interrupted file, exact echo and receipt, no resend, ack_first =", ack_first, flush=True)


if __name__ == "__main__":
    with temporary_device(HELD) as runtime:
        for case in [
            dict(caption="附件说明", mismatch={"data": b64encode(b"quote 43").decode()}),
            dict(caption="附件说明", mismatch={"caption": "其他说明"}),
            dict(caption="附件说明"),
            dict(caption="", ack_first=True),
        ]:
            with TemporaryDirectory() as home:
                check(home, runtime, **case)
