"""Offline direct workspace through the Windows policy pipe and a pinned synthetic device."""
from base64 import b64encode
import json
import os
from pathlib import Path
from shutil import which
import subprocess
from tempfile import TemporaryDirectory
from time import time

from capture import PASSWORD, group_chat
from device import CONTACT, OTHER, SELF, grant, poll, solid_png
from device_direct import until
from device_history import HistoryDevice, seed_private
from private_submission import HELD
from send_live import wait_for_result


def verify(call, runtime):
    target = seed_private(call)
    second = group_chat(call, "范围外", OTHER)
    call("assistant.authorize", account="A", archive=True, media=True)
    device = HistoryDevice(runtime).profile(SELF)

    def row():
        status = call("device.list")
        assert not status["errors"], status
        return status["rows"][0]

    def start(media):
        scope = dict(scope="single", peer=CONTACT, media=media)
        ticket = call("device.probe", **grant(call), **scope, me=SELF, consent=True)["ticket"]
        assert poll(call, ticket)["phase"] == "ready"
        current = call("device.start", **scope, ticket=ticket, background=True, send=True,
                       sendFiles=True, autoRead=True, confirm=True)
        assert current["media"] == media and not any(current[k] for k in ("send", "sendFiles", "autoRead"))

    def authorization():
        current = row()
        return dict(target, phone=SELF, peer=CONTACT, confirm=True, sendFiles=True,
                    **{k: current[k] for k in ("ticket", "generation", "approval")})

    def read():
        return call("workspace.thread", **target)

    def proof():
        page = read()
        return dict(target, generation=page["generation"], lastId=page["lastId"],
                    expectedDraft=page["draft"], expectedFile=(page["draftFile"] or {}).get("token", ""))

    def caps(files, quote):
        result = call("workbench.capabilities", kind="thread", target=target["threadId"], **proof())
        assert result["canQuote"] == quote and result["canSendFiles"] == files and not result["canMarkRead"], result

    def reject(action, payload, *changes):
        for change in changes:
            call(action, **(payload | change), reject=True)

    start(False)
    reject("device.enableSend", authorization(), {}, {"media": True})
    assert not row()["send"]
    call("device.stop", ticket=row()["ticket"])
    start(True)
    caps(False, False)
    auth = authorization()
    outside = dict(threadId=second["threadId"], customerId=second["id"], version=second["version"])
    wrong = [{"generation": -1}, {"role": "third"}, {"threadId": -1}, {"customerId": -1},
             {"waiting": True}, {"account": "B"}]
    reject("device.enableSend", auth, *wrong, {"confirm": False}, {"ticket": "x"}, {"approval": -1},
           {"phone": OTHER}, {"peer": OTHER, **outside}, {"autoRead": True})
    assert not row()["send"]

    # Receiving media requires neither writing nor sending read receipts.
    device.emit("private-media-offer", key="IN", token="IN", phone=CONTACT, outgoing=False)
    assert until(lambda: device.commands("media-fetch"))[0]["allow"]
    device.emit("private-media", phone=CONTACT, at=int(time()), outgoing=False, key="IN",
                caption="", name="hi.txt", data="aGk=", mime="text/plain", notify=True)
    message = until(lambda: read()["messages"])[0]
    call("workspace.read", **proof(), latestInsert=read()["latestInsert"], readTicket=row()["ticket"])
    assert not device.commands("desktop-read")
    data = call("assistant.file", **proof(), id=message["id"])
    assert data == {"filename": "hi.txt", "data": "aGk="}
    # Only a freshly staged draft can cross the device pipe.
    reject("assistant.file", proof(), data, {"remove": True}, {"remove": True, "id": message["id"]})
    reject("assistant.message", proof(), dict(op="forward", id=message["id"]))
    reject("workspace.attachDraft", proof() | data, {}, {"sendFiles": True})
    call("device.enableSend", **dict(auth, sendFiles=False))
    caps(False, True)
    reject("workspace.attachDraft", proof() | data, {})
    assert not row()["sendFiles"]
    call("device.enableSend", **auth)
    assert row()["sendFiles"]
    caps(True, True)
    reject("workspace.attachDraft", proof() | data, *wrong, {"expectedFile": "x"}, {"phone": OTHER, **outside},
           {"expectedSender": OTHER},
           {"filename": "bad.png"}, {"filename": "bad.exe"}, {"filename": "../bad.txt"},
           {"data": b64encode(b"x" * (8 * 1024 * 1024 + 1)).decode()}, {"quoteId": message["id"]})
    assert read()["draftFile"] is None

    def attach(file):
        staged = call("workspace.attachDraft", **proof(), **file)["draftFile"]
        assert staged == read()["draftFile"] and staged["filename"] == file["filename"]
        return staged

    def remove():
        return dict(proof(), draft=True, remove=True)

    for name, payload in [("file.txt", b"x" * (8 * 1024 * 1024)), ("voice.mp3", b"ID3header"),
                          ("clip.mp4", b"0000ftypisom"), ("photo.PNG", b"\x89PNG\r\n\x1a\nimage")]:
        assert attach(dict(filename=name, data=b64encode(payload).decode()))["size"] == len(payload)
        assert call("assistant.file", **remove())["removed"]

    first = attach(data)
    assert first["size"] == 2 and call("assistant.file", **proof(), draft=True) == data
    reject("assistant.file", remove(), *wrong, {"expectedFile": "x"}, {"lastId": -1}, {"id": message["id"]})
    assert call("assistant.file", **remove())["removed"]
    current = attach(data)
    assert current["token"] != first["token"]
    reject("assistant.file", remove(), {"expectedFile": first["token"]})
    send = dict(proof(), expectedSender=SELF)
    reject("send.prepare", send, *wrong, {"expectedFile": ""}, {"expectedFile": first["token"]},
           {"expectedSender": OTHER}, {"quoteId": message["id"]}, {"outgoingText": "translation"})
    preview = call("send.prepare", **send)
    assert preview["text"] == "" and preview["size"] == 2 and preview["filename"] == "hi.txt"
    assert preview["fileToken"] == current["token"] and not preview["quote"]
    stale = dict(send, operation=preview["operation"], confirm=True)
    reject("send.resolve", stale, {"verified": "sent"})
    reject("send.start", stale, {})
    assert not device.commands("media-send")

    # A new socket invalidates file authorization even if it keeps the same account and ticket.
    device.emit("online")
    until(lambda: row()["approval"] != auth["approval"])
    assert not row()["sendFiles"]
    reject("device.enableSend", auth, {})
    reject("send.prepare", send, {}, {"sendFiles": True}, {"expectedFile": ""})
    call("device.enableSend", **authorization())
    preview = call("send.prepare", **send)
    call("session.lock")
    call("session.unlock", password=PASSWORD)
    caps(False, False)
    assert not row()["sendFiles"] and not row()["send"]
    call("device.enableSend", **authorization())
    caps(True, True)
    reject("send.start", send, dict(operation=preview["operation"], confirm=True))
    assert not device.commands("media-send")

    def submit(index):
        payload = dict(proof(), expectedSender=SELF)
        operation = call("send.prepare", **payload)["operation"]
        request = dict(payload, operation=operation, confirm=True)
        sent = call("send.start", **request)
        command = until(lambda: device.commands("media-send")[index:])[0]
        assert command["text"] == payload["expectedDraft"] and command["phone"] == CONTACT
        assert command["data"] == data["data"] and command["name"] == data["filename"] and not command.get("quote")
        reject("send.start", request, {})
        reject("assistant.file", remove(), {})
        return sent, command["id"]

    sent, key = submit(0)
    device.emit("private-uploaded", id=key, at=int(time()))
    wait_for_result(call, sent, "sent")
    assert not read()["draftFile"] and read()["messages"][-1]["filename"] == "hi.txt"
    call("workspace.draft", **proof(), text="caption")
    attach(data)
    sent, key = submit(1)
    device.emit("private-sent", id=key)  # a text receipt cannot confirm a file
    wait_for_result(call, sent, "unknown")
    reject("assistant.file", remove(), {})
    reject("workspace.draft", proof(), {"text": "different caption"})
    pending = dict(proof(), expectedSender=SELF)
    reject("send.prepare", pending, {})
    preview = call("send.prepare", **pending, allowReview=True)
    assert preview["unconfirmedAt"] and preview["fileToken"] == pending["expectedFile"]
    reject("send.start", pending, dict(operation=preview["operation"], confirm=True, confirmRepeat=True))
    preview = call("send.prepare", **pending, allowReview=True)
    call("send.resolve", **pending, verified="sent", operation=preview["operation"], confirm=True)
    assert not read()["draftFile"] and len(device.commands("media-send")) == 2 and not device.commands("send")
    device.private("original", key="SOURCE")
    source = until(lambda: next((m for m in read()["messages"] if m["text"] == "original"), None))
    call("workspace.read", **proof(), latestInsert=read()["latestInsert"])
    call("workspace.draft", **proof(), text="reply")
    quoted = dict(proof(), quoteId=source["id"], expectedSender=SELF)
    preview = call("send.prepare", **quoted)
    assert preview["quote"]["text"] == "original"
    sent = call("send.start", **quoted, operation=preview["operation"], confirm=True)
    command = until(lambda: device.commands("send"))[0]
    assert command["quote"]["text"] == "original" and command["quote"]["id"] == "SOURCE"
    device.private("reply", key=command["id"], outgoing=True, ack=2)
    device.emit("private-sent", id=command["id"])
    wait_for_result(call, sent, "sent")
    attach(data)
    call("device.stop", ticket=row()["ticket"])
    reject("send.prepare", dict(proof(), expectedSender=SELF), {})
    assert call("assistant.file", **remove())["removed"]


def check(binary, scenario=verify, after=None):
    with TemporaryDirectory() as home:
        path = Path(home)
        (path / ".workbench-fixture").touch()
        (path / "WSNexus-Next").mkdir()
        (path / "WSNexus-Next/workbench.mode").write_text("WSNexus.Workbench/1 direct", encoding="ascii")
        env = {**os.environ, "HOME": home, "XDG_DATA_HOME": home}
        key = None
        with subprocess.Popen(["dotnet", str(binary), "--workbench-fixture", "pipe"], env=env,
                              cwd=home, stdin=subprocess.PIPE, stdout=subprocess.PIPE, encoding="utf8") as pipe:
            def call(action, reject=False, **args):
                nonlocal key
                print(json.dumps(dict(id=1, session=key, action=action, args=args)), file=pipe.stdin, flush=True)
                response = json.loads(pipe.stdout.readline())
                if reject:
                    assert response.get("error"), action
                    return
                assert "result" in response, (action, response)
                if action in ("session.create", "session.unlock"):
                    key = response["result"]["session"]
                return response["result"]

            call("session.create", password=PASSWORD)
            scenario(call, binary.parent / "Device")
        if after:
            after(home, binary, env)


def run_fixture(scenario, source=HELD, after=None):
    with TemporaryDirectory() as temp:
        path = Path(temp)
        (path / "login.mjs").write_text(source.replace("__PNG__", solid_png()), encoding="utf8")
        (path / "LICENSES.txt").write_text("fixture")
        subprocess.run(["dotnet", "build", str(Path(__file__).resolve().parents[1] / "Checks"), "-c", "Release",
                        "--artifacts-path", str(path / "artifacts"), "-p:DeviceRuntime=" + temp,
                        "-p:NuGetAudit=false", "-p:UseSharedCompilation=false"], check=True)
        app = path / "artifacts/bin/Nexus.Checks/release"
        if os.name != "nt":  # Windows uses the installed node.exe, not this Linux symlink.
            (app / "Device/node").symlink_to(which("node"))
        check(app / "Nexus.Checks.dll", scenario, after)


if __name__ == "__main__":
    run_fixture(verify)
    print("PASS direct private media grants, receive, draft ownership, forwarding and reconciliation")
