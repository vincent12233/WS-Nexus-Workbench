"""Offline monitor replay, stale membership and revoked profile-grant checks."""
from tempfile import TemporaryDirectory
from time import time

from capture import workspace
from device import solid_png
from device_direct import temporary_device, until
from direct_groups import FAKE, Fixture, bind
from group_events import event
from group_profiles import member, profile
from group_recheck import Monitor as Handler, peer
from group_sync import FIRST, SECOND, GRANT, SELF, poll
from seat_online import wait


PERSON, OTHER = "+12025550141", "+12025550142"


class Monitor:
    def __init__(self, call, runtime, *, members=False, profiles=False, before_roster=None, shared_order=None):
        self.call = call
        bind(call, "", "monitor")
        self.device = Fixture(runtime).profile(SELF)
        for item in ("hold", "hold-profile"):
            (self.device.run / item).touch()
        self.ticket = call("groupSync.probe", **GRANT, consent=True, transport="device", me=SELF)["ticket"]
        assert poll(call, self.ticket)["phase"] == "ready"
        call("groupSync.start", ticket=self.ticket, phone=SELF, background=True, confirmBackground=True,
             interval=15, events=True, confirmEvents=True, profiles=profiles, members=members,
             confirmMembers=members, confirm=True)
        until(lambda: self.device.watch().get(FIRST))
        self.id = next(g["id"] for g in call("groups.batchTargets", generation=1) if g["externalId"] == FIRST)
        self.base = int(time()) - 120
        if shared_order:
            self.shared_rosters(shared_order, 0)
        elif members:
            self.device.emit("roster", jid=SECOND, token=self.device.watch()[SECOND], at=self.base,
                             complete=True, people=[])
            if before_roster:
                before_roster()
            self.roster(0, initial=True)
        self.progress(phase="waiting")

    def progress(self, **values):
        result = wait(lambda: self.call("groupSync.list"), lambda p: p["errors"] or p["rows"] and
                      all(p["rows"][0][k] == v for k, v in values.items()), timeout=12)
        assert not result["errors"], result
        return result["rows"][0]

    def target(self):
        return self.call("groups.directory", groupId=self.id)["selected"]

    def rows(self, tab="members"):
        return self.call("groups.list", groupId=self.id, generation=1, tab=tab)["rows"]

    def shared_rosters(self, order, offset):
        watches = self.device.watch()
        for key in order:
            self.device.emit("roster", jid=key, token=watches[key], at=self.base + offset,
                             complete=True, people=[member(PERSON)])

    def roster(self, offset, initial=False):
        token = self.device.watch()[FIRST]
        if not initial:
            self.call("groupSync.refreshRoster", groupId=self.id, version=self.target()["version"],
                      ticket=self.ticket, generation=1, externalId=FIRST)
            token = until(lambda: (current := self.device.watch().get(FIRST)) and current != token and current)
        self.device.emit("roster", jid=FIRST, token=token, at=self.base + offset,
                         complete=True, people=[member(PERSON)])
        return self.progress(phase="waiting")["recheck"]

    def event(self, source, kind, when, phone=PERSON, **fields):
        data = dict(jid=FIRST, token=self.device.watch()[FIRST], source=source,
                    kind=kind, at=self.base + when, **member(phone))
        self.device.emit("member-event", **(data | fields))


def replay(call, runtime):
    m = Monitor(call, runtime)
    m.event("join", "进群", 1, identity="23456@lid")
    m.progress(eventCount=1)
    m.event("join", "进群", 1, identity="23456@lid")
    m.event("join", "进群", 2, identity="23456@lid", name="changed")
    m.event("join", "退群", 3, identity="23456@lid")
    m.event("join", "进群", 4, "+12025550143", identity="23456@lid")
    m.event("after", "进群", 5, OTHER)
    state = m.progress(eventCount=2)
    assert state["eventDuplicates"] == 1 and state["eventSkipped"] == state["eventConflicts"] == 3, state
    assert len(m.rows("events")) == 2 and {r["phone"] for r in m.rows() if r["active"]} == {PERSON, OTHER}
    assert call("workspace.snapshot")["customerCount"] == 2
    # Explicit user-entered source IDs remain strictly checked.
    args = dict(generation=1, groupId=m.id, source="manual", kind="join", **member(OTHER))
    call("groups.event", **args)
    call("groups.event", **args, name="edited", expect_error="来源编号")


def shared_phone(call, runtime, order):
    # Deliver through the real device packet parser, not the import endpoint.
    m = Monitor(call, runtime, members=True, shared_order=order)
    state = m.progress(phase="waiting", rounds=1, checkedGroups=2)
    assert state["created"] == 0 and state["pending"] == 2, state
    assert call("workspace.snapshot")["customerCount"] == 0
    pending = call("groups.conflicts")
    conflict, = pending["rows"]
    assert pending["total"] == 1 and conflict["customerId"] == 0 and conflict["phone"] == PERSON
    ids = {g["externalId"]: g["groupId"] for g in conflict["groups"]}
    assert set(ids) == {FIRST, SECOND}

    def roster(key):
        return call("groups.list", generation=1, groupId=ids[key], tab="members")["rows"]

    assert not roster(FIRST) and not roster(SECOND)
    result = call("groups.designate", generation=pending["generation"], phone=PERSON,
                  revision=conflict["revision"], groupId=ids[SECOND])
    # Replay both groups in the other order. The decision must survive the
    # repeat, and neither a repeat nor a rejected event should open a new case.
    old = m.device.watch()
    call("groupSync.now", ticket=m.ticket)
    until(lambda: all(m.device.watch().get(key) not in (None, old[key]) for key in order))
    m.shared_rosters(reversed(order), 10)
    m.progress(phase="waiting", rounds=2, checkedGroups=2)
    m.event("non-designated", "进群", 20)
    wait(lambda: m.rows("events"), lambda rows: any(
        r["kind"] == "join" and r["status"] == "rejected" for r in rows))
    assert not call("groups.conflicts")["total"] and not roster(FIRST)
    person, = call("customers.list")["rows"]
    registered, = roster(SECOND)
    assert registered["active"] and registered["customer"] == result["customerId"] == person["id"]
    assert person["effective_group_code"] == SECOND and not person["group_paused"]


def delayed_event(call, runtime):
    m = Monitor(call, runtime, members=True)
    assert m.roster(30)["unchanged"] and len(m.rows("syncLog")) == 1
    m.event("delayed", "退群", 10)
    m.event("barrier", "进群", 40, OTHER)
    wait(lambda: m.rows(), lambda people: len(people) == 2)
    assert all(row["active"] for row in m.rows()), m.rows()
    assert next(r for r in m.rows("events") if r["kind"] == "leave")["status"] == "stale"


def delayed_roster(call, runtime):
    m = Monitor(call, runtime, members=True)
    m.event("left", "退群", 20)
    m.progress(eventCount=1)
    m.roster(10)
    assert not m.rows()[0]["active"]
    # Repeating the same payload with a new observation time is fresh evidence.
    m.roster(30)
    assert m.rows()[0]["active"], m.rows()
    assert call("workspace.snapshot")["customerCount"] == 1


def excluded_roster(call, runtime):
    # Add a monitor exclusion after dispatch and before receiving the first response.
    m = Monitor(call, runtime, members=True,
                before_roster=lambda: call("groups.exclude", generation=1, phones=[PERSON[1:]]))
    assert not m.rows() and not m.rows("syncLog") and not m.target()["members"]
    call("maintenance.exclude", phone=PERSON)
    call("groups.restore", generation=1, phones=[PERSON])
    assert m.roster(10)["unchanged"] and not call("workspace.snapshot")["customerCount"]
    call("maintenance.exclude", phone=PERSON, remove=True)
    # Removing the last exclusion cannot replay an old observation.
    assert m.roster(0)["unchanged"] and not call("workspace.snapshot")["customerCount"]
    assert m.roster(20)["created"] == 1
    original, = m.rows()
    assert len(m.rows("syncLog")) == m.target()["members"] == 1
    call("groups.exclude", generation=1, phones=[PERSON])
    assert m.roster(30)["unchanged"] and not m.rows()
    call("groups.restore", generation=1, phones=[PERSON])
    assert m.rows() == [original]  # Ignored repeats cannot advance the member timestamp.
    assert m.roster(40)["unchanged"] and call("workspace.snapshot")["customerCount"] == 1


def departure_first(call, runtime):
    m = Monitor(call, runtime)
    m.event("departure", "退群", 20)
    m.progress(eventPending=1)
    m.event("old join", "进群", 10)
    m.event("new member", "进群", 25, OTHER)
    wait(lambda: m.rows("events"), lambda rows: len(rows) == 3)
    assert [r["phone"] for r in m.rows()] == [OTHER], m.rows()
    assert call("workspace.snapshot")["customerCount"] == 1
    m.event("confirmed return", "进群", 30)
    wait(lambda: m.rows("events"), lambda rows: len(rows) == 4)
    assert {r["phone"] for r in m.rows() if r["active"]} == {PERSON, OTHER}


def changed_profile(call, runtime):
    m = Monitor(call, runtime, profiles=True)
    m.event("join", "进群", 10)
    lookup = until(lambda: m.device.commands("group-profile"))[0]
    token = lookup["token"]
    m.device.emit("group-profile", jid=FIRST, token=token, request=lookup["request"],
                  name="", data=solid_png(), result="ok", **member(PERSON))
    m.progress(profilePhotos=1)
    for locked in (True, False):
        customer, photo = profile(call, PERSON)
        assert photo
        call("customers.save", id=customer["id"], version=customer["version"], locked=locked)
    m.device.emit("group-profile-name", jid=FIRST, token=token, name="stale name", **member(PERSON))
    m.event("barrier", "进群", 30, OTHER)
    m.progress(eventCount=2)
    assert profile(call, PERSON)[0]["name"] == PERSON


def revoked_profile(call, runtime):
    m = Monitor(call, runtime, profiles=True)
    m.event("join", "进群", 10)
    lookup = until(lambda: m.device.commands("group-profile"))[0]
    old = lookup["token"]
    for watch in (False, True):
        group = m.target()
        call("groups.save", id=m.id, externalId=FIRST, generation=1, name=group["name"],
             version=group["version"], watched=watch)
    m.device.emit("group-profile", jid=FIRST, token=old, request=lookup["request"], name="old grant",
                  data=solid_png(), result="ok", **member(PERSON))
    m.device.emit("group-profile-name", jid=FIRST, token=old, name="old nickname", **member(PERSON))
    m.progress(profilePending=0)
    customer, image = profile(call, PERSON)
    assert customer["name"] == PERSON and not image, (customer, image)
    until(lambda: m.device.watch().get(FIRST) not in (None, old))
    m.event("old", "进群", 11, OTHER, token=old)
    m.event("barrier", "退群", 12)
    m.progress(eventCount=2)
    assert len(m.rows()) == 1 and not m.rows()[0]["active"]
    m.event("return", "进群", 13)
    m.progress(eventCount=3)
    requests = lambda: [q for q in m.device.commands("group-profile") if not q.get("cancel")]
    new = wait(requests, lambda rows: len(rows) == 2)[-1]
    assert new["token"] != old
    m.device.emit("group-profile", jid=FIRST, token=new["token"], request=new["request"], name="new grant",
                  data=solid_png(), result="ok", **member(PERSON))
    m.progress(profilePending=0, profilePhotos=1)
    assert profile(call, PERSON)[0]["name"] == "new grant"


class HoldSessionCheck(Handler):
    def do_GET(self):
        if self.path == "/api/sessions/watch" and self.server.block:
            self.server.started.set()
            self.server.release.wait(10)
        super().do_GET()


def revoke_in_flight(call, server):
    # WAHA verifies the owner after receiving events. Do not forward a
    # pre-pause event into a re-enabled group while that request is waiting.
    server.RequestHandlerClass = HoldSessionCheck
    call("maintenance.account", operation="bind", role="monitor", scope="all", code="",
         binding="测试专用", transport="waha")
    ticket = call("groupSync.probe", consent=True, source="watch", port=server.server_port,
                  secret="synthetic", **GRANT)["ticket"]
    assert poll(call, ticket)["phase"] == "ready"
    call("groupSync.start", ticket=ticket, phone=SELF, confirm=True, interval=15,
         background=True, confirmBackground=True, events=True, confirmEvents=True)
    feed = server.peers.get(timeout=10)
    wait(lambda: call("groupSync.list"), lambda p: p["rows"][0]["phase"] == "waiting")
    server.block = True
    feed.send(event("old", "join", dict(id="12025550141@c.us", role="participant")))
    assert server.started.wait(8)
    feed.send(event("other", "join", dict(id="12025550142@c.us", role="participant"), group=SECOND))
    for watched in (False, True):
        group = next(g for g in call("groups.batchTargets", generation=1) if g["externalId"] == FIRST)
        call("groups.save", generation=1, id=group["id"], name=group["name"], version=group["version"],
             externalId=FIRST, watched=watched)
    server.block = False
    server.release.set()
    feed.send(event("fresh", "join", dict(id="12025550143@c.us", role="participant")))
    wait(lambda: call("customers.list", q="+12025550143"), lambda p: p["rows"])
    assert {r["phone"] for r in call("customers.list")["rows"]} == {OTHER, "+12025550143"}
    call("groupSync.stop", ticket=ticket)


if __name__ == "__main__":
    with temporary_device(FAKE) as runtime:
        for order in ((FIRST, SECOND), (SECOND, FIRST)):
            with TemporaryDirectory() as home, workspace(home, create=True) as call:
                shared_phone(call, runtime, order)
                assert not call("groupSync.list")["errors"]
        for test in (replay, delayed_event, delayed_roster, excluded_roster, departure_first, changed_profile, revoked_profile):
            with TemporaryDirectory() as home, workspace(home, create=True) as call:
                test(call, runtime)
                assert not call("groupSync.list")["errors"]
    with peer() as server, TemporaryDirectory() as home, workspace(home, create=True) as call:
        revoke_in_flight(call, server)
    print("PASS shared-phone roster order, monitor replay isolation, dated rosters and per-group grant revocation")
