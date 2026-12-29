"""Offline direct recovery: the paired helper comes back after an outage, queued live
packets are accepted once, duplicate keys do not add unread twice, and revoking the
account while disconnected closes the receiver before any queued packet is accepted.

Uses only existing synthetic fixtures (direct_groups.FAKE, HistoryDevice,
device_direct.temporary_device and capture.workspace); checkpoint/restart replay stays
in checkpoint_replay.py and reconnect queue coverage stays in reconnect_queue.py.
"""
from tempfile import TemporaryDirectory
from time import sleep, time

from capture import workspace
from device import CONTACT, SELF as MOBILE, grant, poll
from device_direct import temporary_device, until
from device_history import HistoryDevice, seed_private
from direct_groups import FAKE


def unread(call):
    return call("chat.unread")["assistant"]


def texts(call, target):
    return [m["text"] for m in call("workspace.thread", **target)["messages"]]


def start(call, runtime):
    target = seed_private(call)
    device = HistoryDevice(runtime).profile(MOBILE)
    scope = dict(scope="single", peer=CONTACT)
    ticket = call("device.probe", **grant(call), **scope, me=MOBILE, consent=True)["ticket"]
    assert poll(call, ticket)["phase"] == "ready"
    call("device.start", ticket=ticket, **scope, confirm=True, background=True)
    until(lambda: device.commands("add"))
    return target, device, ticket


def offline_catchup(home, runtime):
    with workspace(home, create=True) as call:
        target, device, ticket = start(call, runtime)
        assert unread(call) == 0
        adds = len(device.commands("add"))
        # A real helper exits after 'offline'; the supervisor must relaunch the same
        # paired helper without a new QR, click, or message acting as the trigger.
        device.emit("offline")
        until(lambda: len(device.commands("add")) > adds)
        assert len(device.commands("add")) == adds + 1

        now = int(time()) - 30
        # Queued live packets after reconnecting. The first key counts once.
        packet = dict(phone=CONTACT, key="OFFLINE-A", body="offline-A", at=now, outgoing=False, notify=True)
        device.emit("private-text", **packet)
        until(lambda: texts(call, target) == ["offline-A"])
        until(lambda: unread(call) == 1)

        # A same-number duplicate packet must not add a second unread count or row.
        device.emit("private-text", **packet)
        device.emit("private-text", **packet)
        # Give the duplicate writes time to reach SQLite without adding a new message.
        sleep(.5)
        assert texts(call, target) == ["offline-A"]
        assert unread(call) == 1

        # A distinct key from the same number does add one unread; history keeps it unchanged.
        device.emit("private-text", phone=CONTACT, key="OFFLINE-B", body="offline-B",
                    at=now + 1, outgoing=False, notify=True)
        until(lambda: texts(call, target) == ["offline-A", "offline-B"])
        until(lambda: unread(call) == 2)
        device.emit("private-batch", texts=[
            dict(phone=CONTACT, key="SILENT-H1", body="silent-history", at=now - 10, outgoing=False),
            dict(phone=CONTACT, key="OFFLINE-B", body="offline-B", at=now + 1, outgoing=False),
        ])
        until(lambda: "silent-history" in texts(call, target))
        assert texts(call, target).count("offline-B") == 1
        assert unread(call) == 2
        assert not call("device.list")["errors"]
        assert call("maintenance.health")["integrity"]
        assert not device.commands("send") and not device.commands("desktop-read")
        call("device.stop", ticket=ticket)


def revoke_while_disconnected(home, runtime):
    with workspace(home, create=True) as call:
        target, device, ticket = start(call, runtime)
        now = int(time()) - 20
        device.emit("private-text", phone=CONTACT, key="BASE", body="base", at=now,
                    outgoing=False, notify=True)
        until(lambda: texts(call, target) == ["base"])
        until(lambda: unread(call) == 1)
        adds, settings = len(device.commands("add")), len(device.commands("sync-settings"))
        grant_before = grant(call)

        # Network outage: the helper has emitted offline and the supervisor is waiting
        # to relaunch it. Revoke before that relaunch; no queued packet may get a new
        # receiver or extend the old authorization.
        device.emit("offline")
        until(lambda: call("device.poll", ticket=ticket)["phase"] == "reconnecting")
        call("maintenance.account", operation="revoke", code="A", role="assistant",
             revision=grant_before["revision"], confirm=True)
        until(lambda: all(row["account"] != "A" for row in call("device.list")["rows"]))

        # Wait past the 1-second supervisor retry. A revoked account must not be relaunched.
        sleep(2.5)
        assert texts(call, target) == ["base"], texts(call, target)
        assert unread(call) == 1
        assert all(row["account"] != "A" for row in call("device.list")["rows"])
        assert len(device.commands("add")) == adds
        assert len(device.commands("sync-settings")) == settings
        assert not device.commands("send")
        assert call("maintenance.health")["integrity"]


if __name__ == "__main__":
    with temporary_device(FAKE) as runtime:
        with TemporaryDirectory() as home:
            offline_catchup(home, runtime)
        with TemporaryDirectory() as home:
            revoke_while_disconnected(home, runtime)
    print("PASS direct offline: helper relaunch catch-up, duplicate unread and revocation boundary")
