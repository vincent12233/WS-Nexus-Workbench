"""One failing group must not stop other authorized rosters or participant events."""
from tempfile import TemporaryDirectory
from urllib.parse import unquote

from capture import workspace
from device_direct import temporary_device, until
from direct_groups import FAKE
from group_events import event
from group_monitor_order import HoldSessionCheck, Monitor as DeviceMonitor, OTHER
from group_recheck import Monitor, peer
from group_sync import FIRST, SECOND, GRANT, MEMBER, SELF, poll, wait_background
from seat_online import wait


class RosterPeer(Monitor):
    def do_GET(self):
        server = self.server
        path = unquote(self.path)
        if path == f"/api/watch/groups/{FIRST}/participants/v2" and server.failures:
            server.requests.append(path)
            status = server.failures.pop(0)
            if server.switch:
                server.me = "+12025550199"
            self.send_error(status)
            return
        super().do_GET()


def start(call, server, *failures):
    server.RequestHandlerClass = RosterPeer
    server.failures = list(failures)
    server.rosters[SECOND] = [dict(id="12025550132@c.us", role="participant")]
    call("maintenance.account", operation="bind", role="monitor", scope="all", code="",
         binding="测试专用", transport="waha")
    ticket = call("groupSync.probe", consent=True, source="watch", port=server.server_port,
                  secret="synthetic", **GRANT)["ticket"]
    assert poll(call, ticket)["phase"] == "ready"
    call("groupSync.start", ticket=ticket, phone=SELF, confirm=True, interval=15,
         background=True, confirmBackground=True, members=True, confirmMembers=True,
         events=True, confirmEvents=True)
    return ticket, server.peers.get(timeout=10)


def progress(call, **values):
    state = wait_background(call, lambda s: s["errors"] or s["rows"] and
                            all(s["rows"][0][k] == v for k, v in values.items()))
    assert not state["errors"], state
    return state["rows"][0]


def rosters(server):
    return [p.split("/")[4] for p in server.requests if p.endswith("/participants/v2")]


def waiting_for_retry(call, server):
    # The healthy roster has been requested, but the first registration now
    # waits for the other group's retry to rule out a cross-group duplicate.
    wait(lambda: rosters(server), lambda requests: len(requests) >= 2)
    progress(call, phase="roster", failedRosters=1, checkedGroups=0)
    assert rosters(server) == [FIRST, SECOND], server.requests
    assert not call("workspace.snapshot")["customerCount"]


def missing(call, server):
    ticket, events = start(call, server, 404)
    result = progress(call, phase="waiting", rounds=1)
    assert result["failedRosters"] == result["checkedGroups"] == 1, result
    assert rosters(server) == [FIRST, SECOND]
    assert call("groupSync.poll", ticket=ticket)["rosterIssues"][0]["externalId"] == FIRST
    events.send(event("unaffected", "join", MEMBER, group=SECOND))
    progress(call, eventCreated=1)
    assert call("workspace.snapshot")["customerCount"] == 2
    call("groupSync.now", ticket=ticket)
    progress(call, phase="waiting", rounds=2, failedRosters=0)
    assert not events.closed.is_set() and call("workspace.snapshot")["customerCount"] == 2
    # The recovered first roster also contains the member who joined SECOND.
    assert call("groups.conflicts")["total"] == 1


def temporary(call, server):
    ticket, events = start(call, server, 503)
    waiting_for_retry(call, server)
    # A new exclusion applies to the retry and queued events. Another number
    # on the same event can still be filed on the existing live subscription.
    call("maintenance.exclude", phone="+12025550126")
    events.send(event("while-retrying", "join", MEMBER, dict(id="12025550133@c.us", role="participant"),
                      group=SECOND))
    progress(call, eventCreated=1, eventSkipped=1, phase="waiting", rounds=1, failedRosters=0)
    assert rosters(server) == [FIRST, SECOND, FIRST], server.requests
    assert {r["phone"] for r in call("customers.list")["rows"]} == {"+12025550132", "+12025550133"}
    assert not events.closed.is_set()
    call("groupSync.stop", ticket=ticket)


def persistent(call, server):
    _, events = start(call, server, 503, 503)
    progress(call, phase="waiting", rounds=1, failedRosters=1, checkedGroups=1)
    assert rosters(server) == [FIRST, SECOND, FIRST]
    assert not events.closed.is_set() and call("workspace.snapshot")["customerCount"] == 1


def limited(call, server):
    ticket, events = start(call, server, 429)
    progress(call, phase="reconnecting")
    assert rosters(server) == [FIRST]
    call("groupSync.now", ticket=ticket)
    progress(call, phase="waiting", rounds=1, failedRosters=0)
    assert rosters(server) == [FIRST, FIRST, SECOND] and not events.closed.is_set()


def pause_resume(call):
    for watched in (False, True):
        group = next(g for g in call("groups.batchTargets", generation=1) if g["externalId"] == FIRST)
        call("groups.save", generation=1, id=group["id"], name=group["name"], version=group["version"],
             externalId=FIRST, watched=watched)


def paused(call, server):
    start(call, server, 503)
    waiting_for_retry(call, server)
    pause_resume(call)
    progress(call, phase="waiting", rounds=1)
    assert rosters(server) == [FIRST, SECOND] and call("workspace.snapshot")["customerCount"] == 1


def changed_identity(call, server):
    server.switch = True
    _, events = start(call, server, 404)
    state = wait_background(call, lambda s: s["errors"])
    assert not state["rows"] and "身份" in state["errors"][0]["error"], state
    assert events.closed.wait(5) and rosters(server) == [FIRST]
    assert not call("workspace.snapshot")["customerCount"]


def another_window(home, call, server):
    _, events = start(call, server)
    progress(call, phase="waiting", rounds=1)
    server.RequestHandlerClass = HoldSessionCheck
    server.block = True
    events.send(event("old", "join", dict(id="12025550141@c.us", role="participant")))
    assert server.started.wait(8)
    with workspace(home) as editor:
        pause_resume(editor)
    events.send(event("other", "join", dict(id="12025550142@c.us", role="participant"), group=SECOND))
    server.block = False
    server.release.set()
    wait(lambda: call("customers.list", q=OTHER), lambda p: p["rows"])
    assert not call("customers.list", q="+12025550141")["rows"]
    events.send(event("fresh", "join", dict(id="12025550143@c.us", role="participant")))
    progress(call, eventCreated=2)


def direct_window(home, call, runtime):
    monitor = DeviceMonitor(call, runtime)
    previous = monitor.device.watch()
    with workspace(home) as editor:
        pause_resume(editor)
    monitor.event("old", "进群", 1, token=previous[FIRST])
    monitor.event("barrier", "进群", 2, OTHER, jid=SECOND, token=previous[SECOND])
    wait(lambda: call("customers.list", q=OTHER), lambda p: p["rows"])
    assert not monitor.rows()
    until(lambda: monitor.device.watch().get(FIRST) not in (None, previous[FIRST]))
    assert monitor.device.watch()[SECOND] == previous[SECOND]
    monitor.event("fresh", "进群", 3)
    monitor.progress(eventCreated=2)


if __name__ == "__main__":
    for test in (missing, temporary, persistent, limited, paused, changed_identity):
        with peer() as server, TemporaryDirectory() as home, workspace(home, create=True) as call:
            test(call, server)
    with peer() as server, TemporaryDirectory() as home, workspace(home, create=True) as call:
        another_window(home, call, server)
    with temporary_device(FAKE) as runtime, TemporaryDirectory() as home, workspace(home, create=True) as call:
        direct_window(home, call, runtime)
    print("PASS group roster failure isolation, bounded retries and cross-window watch revocation")
