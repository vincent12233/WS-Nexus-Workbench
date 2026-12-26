"""Exercise the actual sealed receive journal across disposable desktop restarts."""
from pathlib import Path
import sys
from tempfile import TemporaryDirectory

from capture import workspace
from device import CONTACT, SELF, grant, poll
from device_direct import temporary_device, until
from device_history import HistoryDevice, seed_private
from direct_groups import FAKE, bind, open_seat
from seat_online import FIRST, SELF as SUPPORT, VIP, wait, watch


def capture_checkpoint(database, path, deliver):
    # Hold only SQLite's RESERVED byte. The receiver can validate, read and
    # seal the batch, but the transaction cannot commit before we copy it.
    with database.open("r+b") as file:
        if sys.platform == "win32":
            import msvcrt
            file.seek(0x40000001)
            msvcrt.locking(file.fileno(), msvcrt.LK_LOCK, 1)
        else:
            import fcntl
            fcntl.lockf(file, fcntl.LOCK_EX, 1, 0x40000001)
        deliver()
        until(path.exists)
        return path.read_bytes()


def check(runtime, role, account, phone):
    private = role == "assistant"
    access = dict(account=account, role=role, generation=1)
    with TemporaryDirectory() as home:
        with workspace(home, create=True) as call:
            if private:
                target = seed_private(call)
                HistoryDevice(runtime).profile(phone)
                ticket = call("device.probe", **grant(call), scope="all", me=phone, consent=True)["ticket"]
                assert poll(call, ticket)["phase"] == "ready"
                call("device.start", ticket=ticket, scope="all", background=True, confirm=True, resume=True)
            else:
                bind(call, account, role)
                job = open_seat(call, HistoryDevice(runtime), account, role, phone)
                target = watch(call, job, FIRST)
                call("device.autoResume", **job, generation=1, confirm=True, enabled=True)

        def start(call):
            dev = HistoryDevice(runtime).profile(phone)
            assert call("device.resume", **access)["started"]
            until(lambda: dev.commands("sync-settings") if private else dev.watch().get(FIRST))
            dev.emit("archive-ready")
            return dev

        def messages(call):
            page = call("workspace.thread", **target) if private else call("assistant.room", **target)
            return [m["text"] for m in page["messages"]]

        database, = Path(home).rglob("workspace.db")
        plan, = Path(home).rglob("receive.sealed")
        path = plan.with_name("incoming.sealed")
        # Capture both sides of the same write on this isolated fixture.
        before = database.read_bytes()
        with workspace(home) as call:
            dev = start(call)
            body = "sealed-restart-" + role
            deliver = lambda: dev.private(body, key="restart") if private else dev.incoming(FIRST, body, id="restart")
            saved = capture_checkpoint(database, path, deliver)
            assert body.encode() not in saved and CONTACT.encode() not in saved
            wait(lambda: messages(call), lambda rows: rows == [body])
        assert not path.exists()
        database.write_bytes(before)
        for duplicate in (False, True):
            # Simulate termination before commit, then after commit but before unlink.
            path.write_bytes(saved)
            with workspace(home) as call:
                start(call)
                until(lambda: not path.exists())
                assert messages(call) == [body]
                row, = call("device.list")["rows"]
                assert row["duplicate"] == int(duplicate), row
                assert row["added"] == row["liveReceived"] == int(not duplicate), row
                assert row["replayed"] == int(not duplicate) and row["replayDuplicates"] == int(duplicate), row
                assert row["historyReceived"] == 0 and (duplicate or row["lastLive"] and row["lastComplete"]), row
                assert not row["send"] and not row["autoRead"]


if __name__ == "__main__":
    with temporary_device(FAKE) as runtime:
        for args in [("assistant", "A", SELF), ("support", "S", SUPPORT), ("vip", "V", VIP)]:
            check(runtime, *args)
    print("PASS primary private and group checkpoint replay, commit accounting and deduplication")
