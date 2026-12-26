"""A crash after dispatch must not leave a permanent 'sending' or replay a group send."""
from pathlib import Path
from tempfile import TemporaryDirectory

from capture import workspace
from device_direct import temporary_device, until
from direct_groups import FAKE, Fixture, bind, open_seat
from seat_online import FIRST, SELF, draft, review, wait, watch

HELD = FAKE.replace("if(text==='refuse'||", "if(text==='held')continue; if(text==='refuse'||")


def check(home, runtime):
    with workspace(home, create=True) as call:
        bind(call, "S", "support")
        dev = Fixture(runtime)
        seat = open_seat(call, dev, "S", "support", SELF, send=True)
        room = watch(call, seat, FIRST)
        proof = review(call, draft(call, room, "held"))
        call("seat.send", **proof)
        cmd, = until(lambda: dev.commands("group-send"))
        assert call("device.syncOverview")["rows"][0]["sending"] == 1
        # Preserve the encrypted committed state before a normal shutdown
        # finalizes the pending operation. No WAL or live file is replaced.
        database, = Path(home).rglob("workspace.db")
        snapshot = database.read_bytes()
    database.write_bytes(snapshot)
    with workspace(home) as call:
        seat = open_seat(call, dev, "S", "support", SELF, send=True)
        room = watch(call, seat, FIRST, room["id"])
        row, = call("device.syncOverview")["rows"]
        assert row["sending"] == 0 and row["unconfirmed"] == 1, row
        dev.incoming(FIRST, "held", id=cmd["id"], outgoing=True, author="我", ack=3)
        state = wait(lambda: call("assistant.room", **room), lambda r: len(r["messages"]) == 1)
        assert not state["needsReview"] and not state["draft"]
        assert call("device.syncOverview")["rows"][0]["unconfirmed"] == 0
        assert not dev.commands("group-send")
        call("device.stop", **seat)


if __name__ == "__main__":
    with temporary_device(HELD) as runtime, TemporaryDirectory() as temp:
        check(temp, runtime)
    print("PASS group dispatch crash, delayed confirmation, no resend")
