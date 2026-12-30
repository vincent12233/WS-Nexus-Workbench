"""A device helper that stops once must not end group monitoring or the message workbench."""
import json
import sys
from subprocess import PIPE, STDOUT, Popen
from tempfile import TemporaryDirectory
from time import monotonic, sleep

from capture import workspace
from device import CONTACT, SELF as PERSONAL, grant, poll, rejected
from device_direct import temporary_device, until
from device_history import HistoryDevice, seed_private
from direct_groups import FAKE, Fixture, bind, open_seat
from group_monitor_order import Monitor
from group_sync import FIRST, GRANT, SELF as MONITOR
from seat_online import SELF, wait, watch


# 'exit' ends the process without a word, as a crash does. A slow profile connects only when told to.
# Each order is taken before it is carried out, so that the next process does not see it again.
def stoppable(source):
    return source.replace("    unlinkSync(path('packet'))\n", "").replace("    emit(state,fields)", """
    unlinkSync(path('packet'))
    if(state==='exit')process.exit(1)
    if(state==='fail-directory'){writeFileSync(path('incomplete'),'');return}
    emit(state,fields)""").replace("        emit('connecting')\n", """
        appendFileSync(path('starts'),'x')
        emit('connecting')
        if(config.slow)continue
""").replace("monitor && existsSync(path('incomplete'))", "existsSync(path('incomplete'))")


def per_account(source):
    # The test launcher is shared, but every paired helper has its own working
    # directory. Reopening A must not silently use the last QR profile.
    return source.replace(
        "const config=JSON.parse(readFileSync(new URL('profile',import.meta.url)))",
        """const local='fixture-profile.json'
const config=JSON.parse(readFileSync(existsSync(local)?local:new URL('profile',import.meta.url)))"""
    ).replace("writeFileSync(paired,'synthetic marker')", """
        writeFileSync(local,JSON.stringify(config))
        writeFileSync(paired,'synthetic marker')""")


STOPS = stoppable(FAKE)
RECOVERABLE = ("exit", "failed", "offline")
FINAL = dict(replaced="另一台设备", revoked="重新配对", **{"session-error": "会话不可用", "identity-mismatch": "不一致"})


def starts(device):
    log = device.run / "starts"
    return len(log.read_text()) if log.exists() else 0


def recovered(call, action, ticket, renewed):
    """The same authorized job continues. It never shows as stopped and needs no click."""
    deadline = monotonic() + 40
    while not renewed():
        state = call(action)
        assert not state["errors"], state["errors"]
        assert [row["ticket"] for row in state["rows"]] == [ticket], state
        assert monotonic() < deadline, state
        sleep(.1)


def ended(call, action, device, reason):
    count = starts(device)
    device.emit(reason)
    state = wait(lambda: call(action), lambda s: s["errors"])
    assert not state["rows"] and FINAL[reason] in state["errors"][0]["error"], state
    sleep(4)
    assert starts(device) == count, "A final answer from WhatsApp must not be retried"


def monitoring(call, runtime):
    monitor = Monitor(call, runtime)
    device = monitor.device
    for index, reason in enumerate(RECOVERABLE, 1):
        previous = device.watch()[FIRST]
        device.emit(reason)
        recovered(call, "groupSync.list", monitor.ticket, lambda: device.watch().get(FIRST) not in (None, previous))
        assert starts(device) == index + 1
        monitor.event(f"after-{reason}", "进群", 10 + index, f"+1202555015{index}")
        monitor.progress(eventCreated=index)
    ended(call, "groupSync.list", device, "replaced")


def private(call, runtime):
    target = seed_private(call)
    device = HistoryDevice(runtime).profile(PERSONAL)
    ticket = call("device.probe", **grant(call), scope="customers", me=PERSONAL, consent=True)["ticket"]
    assert poll(call, ticket)["phase"] == "ready"
    call("device.start", ticket=ticket, scope="customers", confirm=True, background=True)
    for index, reason in enumerate(RECOVERABLE, 1):
        scopes = until(lambda: len(device.commands("sync-settings")) == index and device.commands("sync-settings"))
        assert scopes[-1]["known"] == [CONTACT] and not scopes[-1]["discover"]
        device.emit(reason)
        recovered(call, "device.list", ticket, lambda: len(device.commands("sync-settings")) > index)
        device.emit("archive-ready")
        device.private(f"after-{reason}")
        wait(lambda: call("workspace.thread", **target), lambda t: any(m["text"] == f"after-{reason}" for m in t["messages"]))
    ended(call, "device.list", device, "session-error")


def rooms(call, runtime):
    bind(call, "S", "support")
    device = Fixture(runtime)
    seat = open_seat(call, device, "S", "support", SELF)
    room = watch(call, seat, FIRST)
    until(lambda: FIRST in device.watch())
    for index, reason in enumerate(RECOVERABLE, 1):
        previous = device.watch()[FIRST]
        device.emit(reason)
        recovered(call, "device.list", seat["ticket"], lambda: device.watch().get(FIRST) not in (None, previous))
        device.incoming(FIRST, f"after-{reason}")
        wait(lambda: call("assistant.room", **room), lambda r: r["messages"] and r["messages"][-1]["text"] == f"after-{reason}")
    # The directory is read again every few minutes. One failed answer is not the end of the connection.
    previous, token = len(device.commands("groups-refresh")), device.watch()[FIRST]
    device.emit("fail-directory")
    until(lambda: (device.run / "incomplete").exists())
    call("seat.refresh", **seat)
    until(lambda: len(device.commands("groups-refresh")) == previous + 1)
    device.incoming(FIRST, "while-directory-fails", token=token)
    wait(lambda: call("assistant.room", **room), lambda r: r["messages"][-1]["text"] == "while-directory-fails")
    assert not call("seat.directory", **seat)["ready"]
    recovered(call, "device.list", seat["ticket"], lambda: call("seat.directory", **seat)["ready"])
    assert len(device.commands("groups-refresh")) == previous + 2
    ended(call, "device.list", device, "revoked")


def unapproved(call, runtime):
    # Before the person confirms a start, a failure is shown at once and nothing runs again by itself.
    bind(call, "", "monitor")
    device = Fixture(runtime).profile(MONITOR, qr=True)
    ticket = call("groupSync.probe", **GRANT, consent=True, transport="device", me=MONITOR)["ticket"]
    wait(lambda: call("groupSync.poll", ticket=ticket), lambda p: p["phase"] == "pair")
    device.emit("exit")
    rejected(lambda: wait(lambda: call("groupSync.poll", ticket=ticket), lambda p: False), "结束")
    sleep(3)
    assert starts(device) == 1


def slow_unlock(home, runtime):
    # After unlock on a poor network, WhatsApp can take longer than a minute to answer the first time.
    with workspace(home, create=True) as call:
        monitor = Monitor(call, runtime)
        assert call("groupSync.autoResume", ticket=monitor.ticket, generation=1, confirm=True, enabled=True)["autoResume"]
        seed_private(call)
        HistoryDevice(runtime).profile(PERSONAL)
        ticket = call("device.probe", **grant(call), scope="customers", me=PERSONAL, consent=True)["ticket"]
        assert poll(call, ticket)["phase"] == "ready"
        call("device.start", ticket=ticket, scope="customers", confirm=True, background=True, resume=True)
    with workspace(home) as call:
        def slow(device, phone):
            device.profile(phone)
            profile = runtime / "profile"
            profile.write_text(json.dumps(json.loads(profile.read_text()) | dict(slow=True)))
            return device

        groups = slow(Fixture(runtime), MONITOR)
        assert call("groupSync.resume", role="monitor", account="", generation=1)["started"]
        until(lambda: starts(groups) == 1)
        chats = slow(HistoryDevice(runtime), PERSONAL)
        assert call("device.resume", **grant(call))["started"]
        until(lambda: starts(chats) == 1)
        begun = monotonic()
        while monotonic() - begun < 64:
            for action in ("groupSync.list", "device.list"):
                state = call(action)
                assert state["rows"] and not state["errors"], (action, round(monotonic() - begun), state)
            sleep(1)
        groups.emit("online")
        chats.emit("online")
        until(lambda: groups.watch().get(FIRST))
        until(lambda: chats.commands("sync-settings"))


CASES = dict(monitoring=monitoring, private=private, rooms=rooms, unapproved=unapproved, slow_unlock=slow_unlock)


def run(name):
    # These scenarios use the primary direct connection, including the monitor.
    with temporary_device(STOPS) as runtime, TemporaryDirectory() as home:
        if name == "slow_unlock":
            slow_unlock(home, runtime)
        else:
            with workspace(home, create=True) as call:
                CASES[name](call, runtime)


if __name__ == "__main__":
    if sys.argv[1:]:
        run(sys.argv[1])
    else:
        # The cases mostly wait. Separate processes keep them from adding up.
        parts = {name: Popen([sys.executable, "-X", "utf8", __file__, name], stdout=PIPE, stderr=STDOUT, text=True)
                 for name in CASES}
        failed = []
        for name, part in parts.items():
            output = part.communicate()[0]
            if part.returncode:
                failed.append(name)
                print(name, output, sep="\n")
        assert not failed, failed
        print("PASS one-off helper stops, failed directories and slow starts recover; final answers stay final")
