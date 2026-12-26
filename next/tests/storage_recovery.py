"""Another program can hold the workspace file for a while. Receiving and AI tasks wait and lose nothing."""
import json
import sys
from contextlib import contextmanager
from http.server import ThreadingHTTPServer
from pathlib import Path
from queue import Queue
from subprocess import PIPE, STDOUT, Popen
from tempfile import TemporaryDirectory
from threading import Thread
from time import monotonic, sleep, time

import seat_online as seat
from capture import group_chat, group_customer, workspace
from device import CONTACT, SELF as PERSONAL, account, grant, jid, message, poll, probe, server
from device_direct import temporary_device, until
from device_history import HistoryDevice, seed_private
from direct_groups import Fixture, bind, open_seat
from connection_restart import STOPS, starts
from embedded_engine_ui import NATIVE
from group_monitor_order import Monitor
from group_events import Peer, event
from group_sync import FIRST, GRANT, MEMBER, SELF as WATCHER, poll as monitor_poll, wait_background
from model import service
from online_sync import status

# A write gives up after five seconds. This is long enough for more than one attempt.
HOLD = 12
HOLDER = """
import fcntl, sys, time
with open(sys.argv[1], 'r+b') as file:
    while True:
        try:
            fcntl.lockf(file, fcntl.LOCK_EX | fcntl.LOCK_NB, 512, 0x40000000)
            break
        except OSError:
            time.sleep(.005)
    print('held', flush=True)
    sys.stdin.read()
"""


@contextmanager
def held(home):
    """File locks belong to a process, so another process takes the lock that a backup or antivirus tool takes."""
    file = next(Path(home).rglob("workspace.db"))
    with Popen([sys.executable, "-c", HOLDER, str(file)], stdin=PIPE, stdout=PIPE, text=True) as process:
        try:
            assert process.stdout.readline() == "held\n"
            yield
        finally:
            process.stdin.close()
            process.wait(10)


def storage(call):
    return call("desk.version")["storage"]


def interrupted(call, home, action, ticket, arrive):
    """The same authorized job goes on. The person sees why it waits, and nothing more once it works."""
    notes = set()
    with held(home):
        arrive()
        begun = monotonic()
        while monotonic() - begun < HOLD:
            state = call(action)
            assert not state["errors"], state["errors"]
            assert [row["ticket"] for row in state["rows"]] == [ticket], state
            if monotonic() - begun > 7:
                notes.add(storage(call))
            sleep(.2)
    assert notes and all("正在重试" in note for note in notes), notes
    seat.wait(lambda: storage(call), lambda note: not note, timeout=40)
    state = call(action)
    assert not state["errors"] and [row["ticket"] for row in state["rows"]] == [ticket], state


def monitoring(home):
    with temporary_device(STOPS, native=NATIVE) as runtime, workspace(home, create=True) as call:
        monitor = Monitor(call, runtime)

        def arrive():
            monitor.event("during-1", "进群", 10, "+12025550151")
            monitor.event("during-2", "进群", 11, "+12025550152")

        interrupted(call, home, "groupSync.list", monitor.ticket, arrive)
        state = monitor.progress(eventCreated=2)
        assert state["eventDuplicates"] == state["eventConflicts"] == 0, state
        monitor.event("after", "进群", 12, "+12025550153")
        state = monitor.progress(eventCreated=3)
        assert state["eventDuplicates"] == state["eventConflicts"] == 0, state
        assert len(monitor.rows("events")) == 3


def private(home):
    with temporary_device(STOPS, native=NATIVE) as runtime, workspace(home, create=True) as call:
        target = seed_private(call)
        device = HistoryDevice(runtime).profile(PERSONAL)
        ticket = call("device.probe", **grant(call), scope="customers", me=PERSONAL, consent=True)["ticket"]
        assert poll(call, ticket)["phase"] == "ready"
        call("device.start", ticket=ticket, scope="customers", confirm=True, background=True)
        until(lambda: device.commands("sync-settings"))
        device.emit("archive-ready")

        def texts():
            return [m["text"] for m in call("workspace.thread", **target)["messages"]]

        device.private("before")
        seat.wait(texts, lambda rows: rows[-1:] == ["before"])
        now = int(time())
        interrupted(call, home, "device.list", ticket,
                    lambda: [device.private(f"during-{i}", at=now + i) for i in range(3)])
        device.private("after", at=now + 5)
        rows = seat.wait(texts, lambda rows: "after" in rows)
        assert sorted(rows) == sorted(["before", "during-0", "during-1", "during-2", "after"]), rows


def rooms(home):
    with temporary_device(STOPS, native=NATIVE) as runtime, workspace(home, create=True) as call:
        bind(call, "S", "support")
        device = Fixture(runtime)
        opened = open_seat(call, device, "S", "support", seat.SELF)
        room = seat.watch(call, opened, FIRST)
        until(lambda: FIRST in device.watch())

        def texts():
            return [m["text"] for m in call("assistant.room", **room)["messages"]]

        now = int(time())
        interrupted(call, home, "device.list", opened["ticket"],
                    lambda: [device.incoming(FIRST, f"during-{i}", at=now + i) for i in range(3)])
        device.incoming(FIRST, "after", at=now + 5)
        rows = seat.wait(texts, lambda rows: "after" in rows)
        assert rows == ["during-0", "during-1", "during-2", "after"], rows


def waha(home):
    """The page has already left the local service when saving fails. It is read again."""
    with server() as mock, workspace(home, create=True) as call:
        group_customer(call, "回环", CONTACT)
        ticket, _ = probe(call, mock, account(call))
        call("device.start", ticket=ticket, confirm=True, scope="single", peer=CONTACT, background=True)
        status(call, "A", "waiting", 1)
        thread = call("workspace.snapshot")["contacts"][0]["threadId"]
        now = int(time())
        mock.messages[jid(CONTACT)] = [message(CONTACT, f"N{i}", f"during-{i}", stamp=now + i)
                                       for i in reversed(range(5))]
        mock.pause_on = f"/api/default/chats/{jid(CONTACT)}/messages"
        assert mock.blocked.wait(15)
        interrupted(call, home, "device.list", ticket, mock.release.set)

        def texts():
            return [m["text"] for m in call("workspace.thread", threadId=thread)["messages"]]

        rows = seat.wait(texts, lambda rows: "during-0" in rows, timeout=40)
        assert rows[-5:] == [f"during-{i}" for i in range(5)] and len(rows) == len(set(rows)), rows


@contextmanager
def event_server():
    with ThreadingHTTPServer(("127.0.0.1", 0), Peer) as mock:
        mock.me, mock.peers = WATCHER, Queue()
        mock.requests, mock.bad = [], []
        mock.repeat = mock.redirect = mock.busy = False
        mock.directory = [dict(id=FIRST, subject="一班")]
        thread = Thread(target=mock.serve_forever, daemon=True)
        thread.start()
        try:
            yield mock
            assert not mock.bad, mock.bad
        finally:
            mock.shutdown()
            thread.join()


def waha_monitor(home):
    with event_server() as mock, workspace(home, create=True) as call:
        call("maintenance.account", operation="bind", role="monitor", scope="all", code="",
             binding="测试专用", transport="waha")
        ticket = call("groupSync.probe", consent=True, source="watch", port=mock.server_port,
                      secret="synthetic", **GRANT)["ticket"]
        assert monitor_poll(call, ticket)["phase"] == "ready"
        call("groupSync.start", ticket=ticket, phone=WATCHER, confirm=True, interval=15, background=True,
             confirmBackground=True, events=True, confirmEvents=True)
        peer = mock.peers.get(timeout=10)
        wait_background(call, lambda s: s["rows"] and s["rows"][0]["phase"] == "waiting"
                        and s["rows"][0]["eventStatus"] == "live")
        interrupted(call, home, "groupSync.list", ticket, lambda: peer.send(event("during", "join", MEMBER, age=60)))
        state = wait_background(call, lambda s: s["errors"] or s["rows"][0]["eventCreated"] == 1)
        assert not state["errors"] and state["rows"][0]["eventDuplicates"] == 0, state


def assistants(home):
    """A model reply that was paid for is kept until it can be saved. The model is not asked twice."""
    advice = dict(summary="询问安排", priority="普通", followUp="核对具体时间", reply="我来确认时间。")
    with service() as filing, service() as inbox, workspace(home, create=True) as call:
        call("maintenance.account", operation="bind", code="A", role="assistant", binding="测试助理", scope="all")
        call("assistant.authorize", account="A", archive=True, model=True)
        contacts = [group_chat(call, f"测试客户{i}", f"+1202555018{i}") for i in range(3)]
        filing.answer, inbox.answer = "[1]", json.dumps(advice, ensure_ascii=False)

        def record(contact, *texts):
            for index, text in enumerate(texts):
                call("workspace.record", threadId=contact["threadId"], outgoing=len(texts) == 2 and index == 0, text=text)

        def start(action, server, **options):
            endpoint = dict(provider="local", port=server.server_port)
            plan = call(action, op="preview", account="A", generation=1, model="test", limit=5, **endpoint, **options)
            call(action, op="start", token=plan["token"], confirm=True, confirmHost=plan["host"],
                 confirmFill=options.get("fill", False), **endpoint)

        def job(action):
            row = call(action, op="status")["job"]
            assert row["phase"] in ("scanning", "sending", "watching") and not row["error"], row
            return row

        def sweep():
            row = call("assistant.sweep", op="status")["rows"][0]
            assert row["phase"] in ("running", "watching"), row
            return row

        call("assistant.sweep", op="start", account="A", generation=1, confirm=True)
        record(contacts[0], "Which city?", "Delhi")
        for action, model, options in (("model.auto", filing, dict(history=True, watch=True, fill=True)),
                                       ("model.inbox", inbox, {})):
            model.wait.clear()
            start(action, model, **options)
            if action == "model.inbox":
                record(contacts[1], "明天几点开始营业？")
            assert model.started.wait(10)
            notes = set()
            with held(home):
                model.wait.set()
                begun = monotonic()
                while monotonic() - begun < HOLD:
                    job(action)
                    if monotonic() - begun > 7:
                        notes.add(storage(call))
                    sleep(.2)
            assert notes and all("正在重试" in note for note in notes), notes
            seat.wait(lambda: storage(call), lambda note: not note, timeout=40)
            saved = seat.wait(lambda: job(action), lambda r: r["phase"] != "sending", timeout=40)
            assert saved["requests"] == len(model.posts) == 1, saved
        assert next(r["city"] for r in call("customers.list")["rows"] if r["id"] == contacts[0]["id"]) == "Delhi"
        assert len(call("model.inbox", op="list", account="A")["rows"]) == 1
        record(contacts[2], "How old are you?", "32")
        seat.wait(sweep, lambda r: r["phase"] == "watching" and r["added"] >= 1, timeout=40)


def start_private(call, runtime, resume=False):
    target = seed_private(call)
    device = HistoryDevice(runtime).profile(PERSONAL)
    ticket = call("device.probe", **grant(call), scope="customers", me=PERSONAL, consent=True)["ticket"]
    assert poll(call, ticket)["phase"] == "ready"
    call("device.start", ticket=ticket, scope="customers", confirm=True, background=True, resume=resume)
    until(lambda: device.commands("sync-settings"))
    device.emit("archive-ready")
    return device, ticket, target


def restarting(home):
    """The key for a new helper is in the workspace file, so its restart has to wait for that file too."""
    with temporary_device(STOPS, native=NATIVE) as runtime, workspace(home, create=True) as call:
        device, ticket, target = start_private(call, runtime)
        interrupted(call, home, "device.list", ticket, lambda: device.emit("exit"))
        until(lambda: starts(device) == 2)
        until(lambda: len(device.commands("sync-settings")) == 2)
        device.emit("archive-ready")
        device.private("after")
        seat.wait(lambda: call("workspace.thread", **target)["messages"], lambda rows: rows and rows[-1]["text"] == "after")


def resuming(home):
    """A resumed receiver starts exactly what was approved, however long the file is held at that moment."""
    with temporary_device(STOPS, native=NATIVE) as runtime:
        with workspace(home, create=True) as call:
            _, _, target = start_private(call, runtime, resume=True)
            bind(call, "S", "support")
            fixture = Fixture(runtime)
            opened = open_seat(call, fixture, "S", "support", seat.SELF)
            room = seat.watch(call, opened, FIRST)
            call("device.autoResume", **opened, generation=1, confirm=True, enabled=True)
        with workspace(home) as call:
            def slow(device, phone):
                device.profile(phone)
                profile = runtime / "profile"
                profile.write_text(json.dumps(json.loads(profile.read_text()) | dict(slow=True)))
                return device

            chats = slow(HistoryDevice(runtime), PERSONAL)
            assert call("device.resume", **grant(call))["started"]
            until(lambda: starts(chats) == 1)
            rooms = slow(Fixture(runtime), seat.SELF)
            assert call("device.resume", **dict(grant(call, "S"), role="support"))["started"]
            until(lambda: starts(rooms) == 1)
            with held(home):
                chats.emit("online")
                rooms.emit("online")
                sleep(HOLD)
                assert "正在重试" in storage(call)
                state = call("device.list")
                assert len(state["rows"]) == 2 and not state["errors"], state
            until(lambda: chats.commands("sync-settings"))
            until(lambda: rooms.watch().get(FIRST))
            chats.private("resumed")
            rooms.incoming(FIRST, "resumed")
            seat.wait(lambda: call("workspace.thread", **target)["messages"], lambda r: r and r[-1]["text"] == "resumed")
            seat.wait(lambda: call("assistant.room", account="S", role="support", id=room["id"], jid=FIRST)["messages"],
                      lambda r: r and r[-1]["text"] == "resumed")
            assert starts(chats) == starts(rooms) == 1
            assert not storage(call) and not call("device.list")["errors"]


def withdrawn(home):
    """Waiting never extends a permission. What arrived is dropped once the person withdraws it."""
    with temporary_device(STOPS, native=NATIVE) as runtime, workspace(home, create=True) as call:
        device, ticket, target = start_private(call, runtime)
        with held(home):
            device.private("too late")
            sleep(HOLD)
            assert "正在重试" in storage(call)
        call("assistant.authorize", account="A", archive=False)
        state = seat.wait(lambda: call("device.list"), lambda s: s["errors"], timeout=40)
        assert not state["rows"] and "授权已变化" in state["errors"][0]["error"], state
        assert all(m["text"] != "too late" for m in call("workspace.thread", **target)["messages"])


def diagnostics(home):
    """The local log says what stopped and when. It never says who wrote, what they wrote, or where files are."""
    secret, person = "私密正文-4721", "+12025550151"
    with temporary_device(STOPS, native=NATIVE) as runtime, workspace(home, create=True) as call:
        monitor = Monitor(call, runtime)
        monitor.device.emit("exit")
        until(lambda: starts(monitor.device) == 2)
        until(lambda: monitor.device.watch().get(FIRST))
        target = seed_private(call)
        call("workspace.record", threadId=target["threadId"], outgoing=False, text=secret)
        interrupted(call, home, "groupSync.list", monitor.ticket, lambda: monitor.event("e", "进群", 10, person))
        monitor.device.emit("replaced")
        seat.wait(lambda: call("groupSync.list"), lambda s: s["errors"])
        text = call("maintenance.diagnostics")["text"]
        for entry in ("helper.exit", "helper.start", "storage.wait", "SqliteException", "sqlite=5",
                      "storage.ready", "receiver.end", "role=monitor"):
            assert entry in text, (entry, text)
        for private_text in (secret, person[1:], CONTACT[1:], monitor.ticket, FIRST, home, "测试", str(runtime)):
            assert private_text not in text, (private_text, text)
        files = list(Path(home).rglob("workspace*.log"))
        assert len(files) == 1 and files[0].read_text("utf8").strip() in text
    # The log is plain text beside the encrypted file, so it must stay small and survive a restart.
    files[0].write_text("旧" * 400_000, "utf8")
    with workspace(home) as call:
        assert "app.open" in call("maintenance.diagnostics")["text"]
        sizes = [p.stat().st_size for p in Path(home).rglob("workspace*.log")]
        assert max(sizes) <= 1_300_000 and len(sizes) == 2, sizes
    with workspace(home) as call:
        assert len(list(Path(home).rglob("workspace*.log"))) == 2


CASES = dict(monitoring=monitoring, private=private, rooms=rooms, waha=waha, waha_monitor=waha_monitor,
             assistants=assistants, restarting=restarting, resuming=resuming, withdrawn=withdrawn, diagnostics=diagnostics)


if __name__ == "__main__":
    if sys.argv[1:] and sys.argv[1] in CASES:
        with TemporaryDirectory() as folder:
            CASES[sys.argv[1]](folder)
    else:
        running = {name: Popen([sys.executable, "-X", "utf8", __file__, name], stdout=PIPE, stderr=STDOUT, text=True)
                   for name in CASES}
        failed = []
        for name, process in running.items():
            output = process.communicate(timeout=240)[0]
            if process.returncode:
                failed.append(name)
                print(name, output)
        assert not failed, failed
        print("PASS A held workspace file delays receiving and AI tasks, and nothing is lost or saved twice")
