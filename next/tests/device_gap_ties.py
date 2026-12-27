"""A recovered group message must not take over a same-second live preview."""
from tempfile import TemporaryDirectory
from time import time

from capture import workspace
from device_direct import temporary_device, until
from device_history import HistoryDevice
from device_self_read import read
from direct_groups import FAKE, bind, open_seat
from seat_online import FIRST, SELF, VIP, directory, wait, watch


def same_second(home, runtime, role):
    def verify(call, expected):
        latest, = call("assistant.rooms", role=role, account="S", query=FIRST)["rooms"]
        assert latest["preview"] == "C" and latest["unread"] == expected, latest
        history = call("assistant.room", **target)
        assert [m["text"] for m in history["messages"]] == ["A", "B", "C"]
        a, b, c = history["messages"]
        assert b["time"] == c["time"] and b["id"] > c["id"] > a["id"]
        assert a["unread"] and c["unread"] and b["unread"] == (expected == 3)
        assert history["unread"] == expected == call("chat.unread")[role]
        unread = call("assistant.room", **target, unreadOnly=True)["messages"]
        assert {m["text"] for m in unread} == ({"A", "B", "C"} if expected == 3 else {"A", "C"})

    with workspace(home, create=True) as call:
        bind(call, "S", role)
        device = HistoryDevice(runtime)
        seat = open_seat(call, device, "S", role, SELF if role == "support" else VIP)
        target = watch(call, seat, FIRST)
        poll = lambda: call("device.poll", **seat)
        settings = poll()
        call("device.gapControl", **seat, generation=settings["generation"],
             approval=settings["approval"], enabled=True, confirm=True)
        at = int(time()) + 1
        device.incoming(FIRST, "A", id="A", at=at)
        wait(poll, lambda row: row["linked"] == 1)
        old = device.watch()[FIRST]
        device.emit("reconnecting")
        wait(poll, lambda row: row["phase"] == "reconnecting")
        device.emit("online")
        directory(call, seat)
        until(lambda: device.watch().get(FIRST) not in (None, old))
        device.incoming(FIRST, "C", id="C", at=at+1)
        command = device.request()
        assert command["anchor"]["key"] == "C"
        device.reply(command, [dict(id="B", at=at+1, body="B", outgoing=False),
                               dict(id="A", at=at, body="A", outgoing=False)])
        state = wait(poll, lambda row: row["gap"]["added"] == 1)
        verify(call, 3)
        assert state["gap"]["review"] == 1 and not state["gap"]["checked"]
        assert call("device.syncOverview")["rows"][0]["gapCount"] == 1
        backup = call("maintenance.backup")["id"]
        read(device, "B", jid=FIRST, token=device.watch()[FIRST])
        wait(lambda: call("chat.unread"), lambda counts: counts[role] == 2)
        verify(call, 2)
        assert not device.commands("group-read") and not device.commands("group-send")
        call("device.stop", **seat)
    with workspace(home) as call:
        verify(call, 2)
        plan = call("maintenance.preview", id=backup)
        assert call("maintenance.restore", id=backup, preview=plan["preview"], confirm="恢复当前工作区")["restored"]
    with workspace(home) as call:
        verify(call, 3)


if __name__ == "__main__":
    with temporary_device(FAKE) as runtime:
        for channel in ("support", "vip"):
            with TemporaryDirectory() as home:
                same_second(home, runtime, channel)
    print("PASS same-second recovered group previews, unread, linked-device read, reopen and restore")
