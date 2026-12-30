"""Private direct recovery: a killed Bridge leaves an unknown send, never replays it,
and a later resume restores only the originally authorized receive scope."""
import json
import os
import subprocess
import time
from contextlib import contextmanager
from tempfile import TemporaryDirectory

import capture
from device import CONTACT, SELF as MOBILE, grant, poll
from device_direct import temporary_device, until
from device_history import HistoryDevice, seed_private
from direct_groups import FAKE


@contextmanager
def pipe(home, create=False):
    """Same newline-JSON pipe as capture.workspace, with an abrupt-kill handle."""
    env = {**os.environ, "HOME": home, "XDG_DATA_HOME": home}
    proc = subprocess.Popen(["dotnet", str(capture.bridge)], stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                            encoding="utf8", cwd=home, env=env)
    session = None

    def call(action, expect_error="", **args):
        print(json.dumps(dict(id=1, action=action, session=session, args=args)), file=proc.stdin, flush=True)
        line = proc.stdout.readline()
        if not line:
            raise AssertionError("Bridge exited before answering " + action)
        result = json.loads(line)
        if expect_error:
            assert expect_error in result.get("error", ""), result
            return
        assert "error" not in result, result
        return result["result"]

    def kill():
        if proc.poll() is None:
            proc.kill()
            proc.wait(timeout=10)

    try:
        session = call("session.create" if create else "session.unlock", password=capture.PASSWORD)["session"]
        yield call, kill
    finally:
        if proc.poll() is None:
            try:
                proc.stdin.close()
            except OSError:
                pass
            try:
                proc.wait(timeout=10)
            except Exception:
                proc.kill()


def overview(call):
    return next(row for row in call("device.syncOverview")["rows"] if row["account"] == "A")


def interrupt_send(home, runtime):
    with pipe(home, create=True) as (call, kill):
        target = seed_private(call)
        # A second known account is bound but never authorized for receive.
        call("maintenance.account", operation="bind", code="B", role="assistant",
             binding="测试设备-B", scope="all", transport="device")
        device = HistoryDevice(runtime).profile(MOBILE)
        scope = dict(scope="single", peer=CONTACT)
        ticket = call("device.probe", **grant(call), **scope, me=MOBILE, consent=True)["ticket"]
        assert poll(call, ticket)["phase"] == "ready"
        call("device.start", ticket=ticket, **scope, confirm=True, background=True, send=True, resume=True)
        until(lambda: device.commands("add"))
        data = call("workspace.thread", **target)
        proof = dict(account=target["account"], threadId=target["threadId"], customerId=target["customerId"],
                     version=target["version"], phone=CONTACT, generation=data["generation"],
                     expectedDraft=data["draft"], lastId=data["lastId"],
                     expectedFile=(data["draftFile"] or {}).get("token", ""))
        call("workspace.draft", **proof, text="held")
        payload = dict(proof, expectedDraft="held")
        preview = call("send.prepare", **payload)
        call("send.start", **payload, confirm=True, operation=preview["operation"])
        command = until(lambda: device.commands("send"))[-1]
        assert command["text"] == "held" and command["phone"] == CONTACT
        assert command["id"].lower() != preview["operation"].lower()
        assert overview(call)["sending"] == 1
        # Terminate the Bridge while the helper response is still outstanding.
        kill()
    return device, target, command


def check(home, runtime):
    device, target, command = interrupt_send(home, runtime)
    with pipe(home) as (call, kill):
        # B was bound but never started: process interruption must not give it a receive job.
        b = grant(call, "B")
        assert not call("device.resume", account="B", role="assistant", generation=b["generation"])["started"]
        a = grant(call)
        settings_before = len(device.commands("sync-settings"))
        old_adds = len(device.commands("add"))
        assert call("device.resume", account=a["account"], generation=a["generation"])["started"]
        until(lambda: len(device.commands("add")) > old_adds)
        # Restore only the saved single-contact receive scope; no discovery, no send permission.
        assert all(row["phone"] == CONTACT for row in device.commands("add")[old_adds:])
        assert len(device.commands("sync-settings")) == settings_before
        jobs = call("device.list")["rows"]
        assert [row["account"] for row in jobs] == ["A"], jobs
        assert not jobs[0]["send"]

        row = overview(call)
        assert row["sending"] == 0 and row["unconfirmed"] == 1, row
        assert not call("send.available", account="A", peer=CONTACT)["available"]

        # Reconnect with no new incoming message: reconnect itself must restore the scope.
        ticket = jobs[0]["ticket"]
        online_adds = len(device.commands("add"))
        device.emit("reconnecting")
        until(lambda: call("device.poll", ticket=ticket)["phase"] == "reconnecting")
        device.emit("online")
        until(lambda: len(device.commands("add")) > online_adds)
        assert all(row["phone"] == CONTACT for row in device.commands("add")[online_adds:])

        # Wait for any retry loop, then prove the interrupted send was not replayed.
        time.sleep(1.5)
        attempts = device.commands("send")
        assert len(attempts) == 1 and attempts[0]["id"] == command["id"], attempts
        assert overview(call)["unconfirmed"] == 1
        assert not call("send.available", account="A", peer=CONTACT)["available"]

        # An unacknowledged echo is insufficient, even if its body and id match.
        device.emit("private-text", phone=CONTACT, key=command["id"], body="held",
                    at=int(time.time()), outgoing=True, ack=0)
        messages = until(lambda: call("workspace.thread", **target)["messages"])
        assert [row["text"] for row in messages].count("held") == 1, messages
        assert overview(call)["unconfirmed"] == 1
        device.emit("desktop-ack", phone=CONTACT, id=command["id"], outgoing=True, ack=3)
        until(lambda: overview(call)["unconfirmed"] == 0)
        saved = call("workspace.thread", **target)
        assert not saved["draft"] and not saved["deliveryWarning"]
        assert [row["text"] for row in saved["messages"]].count("held") == 1
        assert len(device.commands("send")) == 1


if __name__ == "__main__":
    with temporary_device(FAKE) as runtime, TemporaryDirectory() as home:
        check(home, runtime)
    print("PASS direct private crash: receive scope restored, send unknown, no automatic resend, reconnect without new message")
