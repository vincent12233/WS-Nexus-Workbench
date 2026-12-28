"""Group-only profile grants, synthetic linked device and loopback WAHA in disposable workspaces."""
import json
from tempfile import TemporaryDirectory
from time import time
from urllib.parse import parse_qs, urlsplit

from capture import workspace
from chat_cards import flat_png
from device import jid, solid_png
from device_direct import temporary_device, until
from direct_groups import FAKE, Fixture, bind
from group_recheck import peer
from group_sync import FIRST, SECOND, GRANT, PIXEL, SELF, Mock, poll, wait_background
from seat_online import TITLE


def member(phone, **fields):
    return dict(phone=phone, identity=phone[1:] + "@s.whatsapp.net", **fields)


def profile(call, phone):
    row, = call("customers.list", q=phone)["rows"]
    assert row["phone"] == phone
    return row, call("customers.detail", id=row["id"])["photo"]


def monitored_portrait(call, runtime):
    bind(call, "", "monitor")
    person = "+12025550183"
    rows = {FIRST: [member(person, name="专用号客户", photo=PIXEL)], SECOND: []}

    def start():
        device = Fixture(runtime).profile(SELF, rosters=rows)
        (device.run / "hold-profile").touch()
        ticket = call("groupSync.probe", consent=True, me=SELF, transport="device", **GRANT)["ticket"]
        assert poll(call, ticket)["phase"] == "ready"
        call("groupSync.start", ticket=ticket, phone=SELF, confirm=True, members=True, confirmMembers=True,
             profiles=True, background=True, interval=15, confirmBackground=True)
        request = until(lambda: device.commands("group-profile"))[0]
        assert request["jid"] == FIRST and request["customerPortrait"] and request["photo"] and not request["name"]
        return device, ticket, request

    def finish(device, request, photo):
        device.emit("group-profile", jid=FIRST, request=request["request"], token=request["token"],
                    result="ok", name="", data=photo.split(",")[1], **member(person))
        result = wait_background(call, lambda state: state["errors"] or state["rows"] and
                                 state["rows"][0]["phase"] == "waiting" and not state["rows"][0]["profilePending"])
        assert not result["errors"], result
        return result["rows"][0]

    device, ticket, request = start()
    initial, original = profile(call, person)
    assert original == PIXEL
    assert finish(device, request, flat_png())["profilePhotos"] == 1
    updated, photo = profile(call, person)
    assert updated["version"] == initial["version"]+1 and photo == flat_png()
    assert not call("workspace.snapshot")["contacts"]
    # A repeat roster in the same session must not immediately redownload a large photo.
    group = next(r for r in call("groups.directory")["rows"] if r["externalId"] == FIRST)
    call("groupSync.refreshRoster", ticket=ticket, groupId=group["id"], externalId=FIRST,
         generation=1, version=group["version"])
    wait_background(call, lambda state: state["rows"] and state["rows"][0]["phase"] == "waiting"
                    and not state["rows"][0]["profilePending"])
    assert len(device.commands("group-profile")) == 1
    call("groupSync.stop", ticket=ticket)

    device, ticket, request = start()
    assert finish(device, request, PIXEL)["profilePhotos"] == 0
    current, photo = profile(call, person)
    assert current["version"] == updated["version"] and photo == flat_png()
    call("groupSync.stop", ticket=ticket)


def direct(call, runtime):
    bind(call, "", "monitor")
    first = call("groups.save", generation=1, name=TITLE, externalId=FIRST, channel="群专属渠道")["id"]
    old, new, manual, locked, excluded = [f"+120255501{i}" for i in range(40, 45)]
    call("customers.save", name="客户手工名", phone=manual, photo=PIXEL, channel="手工渠道")
    call("customers.save", name=locked, phone=locked, locked=True)
    call("maintenance.exclude", phone=excluded, reason="已排除")
    rows = {
        FIRST: [member(old), member(manual), member(locked, name="解锁后补齐", photo=PIXEL), member(excluded),
                dict(identity="123456789000@lid", phone="")],
        SECOND: [],
    }

    def connect(**args):
        device = Fixture(runtime).profile(SELF, rosters=rows)
        ticket = call("groupSync.probe", consent=True, me=SELF, transport="device", **GRANT)["ticket"]
        assert poll(call, ticket)["phase"] == "ready"
        call("groupSync.start", ticket=ticket, phone=SELF, confirm=True, **args)
        return device, ticket

    # A plain roster must not silently trigger any extra contact reads.
    roster = dict(members=True, confirmMembers=True)
    device, ticket = connect(**roster)
    assert poll(call, ticket)["created"] == 1
    assert not device.commands("group-profile")
    owner, photo = profile(call, old)
    assert owner["name"] == old and owner["channel"] == "群专属渠道" and not photo

    # No contact lookup or channel assignment can be granted for a directory alone.
    for setting in (dict(profiles=True), dict(defaultChannel="未获授权")):
        device, _ = connect(expect_error="授权", **setting)
        assert not device.commands("groups-refresh")

    # Identical first roster, newly discovered customer in the second same-named group.
    rows[SECOND] = [member(new, name="名册姓名")]
    device, ticket = connect(**roster, profiles=True, defaultChannel="同步默认渠道")
    result = poll(call, ticket)
    assert result["unchanged"] == result["created"] == 1 and result["profilePending"] == 0, result
    lookups = {q["phone"]: q for q in device.commands("group-profile")}
    assert set(lookups) == {old, new}, lookups
    assert lookups[old]["name"] and not lookups[new]["name"] and all(q["photo"] for q in lookups.values())
    assert result["profileNames"] == 1 and result["profilePhotos"] == 2, result
    assert call("workspace.snapshot")["customerCount"] == 4
    person, image = profile(call, old)
    assert person["id"] == owner["id"] and person["name"] == "设备显示名"
    assert person["channel"] == "群专属渠道" and person["group_code"] == FIRST
    assert image == "data:image/png;base64," + solid_png()
    second, photo = profile(call, new)
    assert second["name"] == "名册姓名" and second["channel"] == "同步默认渠道"
    assert second["group_code"] == SECOND and photo == image
    original, photo = profile(call, manual)
    assert (original["name"], original["channel"], photo) == ("客户手工名", "手工渠道", PIXEL)
    protected, photo = profile(call, locked)
    assert protected["name"] == locked and not protected["channel"] and not photo

    # The member list carries only a lazy thumbnail reference.
    row, = call("groups.list", generation=1, groupId=first, tab="members", customerId=person["id"])["rows"]
    assert row["hasAvatar"] and row["channel"] == person["channel"] and image not in str(row)
    proof = dict(generation=1, groupId=first, id=row["id"], customer=row["customer"], version=row["version"])
    assert call("groups.portrait", **proof)["photo"] == image
    detail = call("groups.member", stamp=row["stamp"], **proof)
    assert detail["available"] and [r["id"] for r in detail["memberships"]] == [first]
    assert detail["detail"]["nameSource"] == detail["detail"]["photoSource"] == "群组同步"
    assert not detail["detail"]["lastSpeech"] and image not in str(detail)
    assert not call("groups.member", stamp="stale", **proof)["available"]
    for invalid in ({"id": -1}, {"customer": second["id"]}, {"version": person["version"] + 1}):
        assert not call("groups.portrait", **(proof | invalid))["photo"]
        assert not call("groups.member", stamp=row["stamp"], **(proof | invalid))["available"]

    # A removed portrait and a manually edited channel must survive later scans.
    call("customers.save", id=person["id"], version=person["version"], photo="", channel="人工修订")
    device, ticket = connect(**roster, profiles=True, defaultChannel="其他渠道")
    assert poll(call, ticket)["created"] == 0 and not device.commands("group-profile")
    edited, photo = profile(call, old)
    assert edited["channel"] == "人工修订" and not photo

    # The same authorized roster can supply inline details after unlocking,
    # without a fresh event, a duplicate customer or a profile query.
    call("customers.save", id=protected["id"], version=protected["version"], locked=False)
    device, ticket = connect(**roster)
    result = poll(call, ticket)
    assert result["unchanged"] == 2 and not device.commands("group-profile")
    unlocked, photo = profile(call, locked)
    assert (unlocked["name"], unlocked["channel"], photo) == ("解锁后补齐", "群专属渠道", PIXEL)

    # Event-only authorization can enrich joins, without requesting a roster or touching other numbers.
    device, ticket = connect(events=True, confirmEvents=True, profiles=True, interval=15,
                             background=True, confirmBackground=True)
    token = until(lambda: device.watch().get(FIRST))
    call("groupSync.retryProfiles", ticket=ticket, all=True, expect_error="授权")
    assert call("groupSync.list")["rows"][0]["ticket"] == ticket

    def join(phone):
        device.emit("member-event", jid=FIRST, token=token, source="join-" + phone[1:], at=int(time()),
                    kind="进群", **member(phone))
        return until(lambda: next((q for q in device.commands("group-profile") if q["phone"] == phone), None))

    def settled():
        result = wait_background(call, lambda s: s["errors"] or s["rows"] and not s["rows"][0]["profilePending"])
        assert not result["errors"], result

    joined = "+12025550145"
    join(joined)
    settled()
    person, photo = profile(call, joined)
    assert person["channel"] == "群专属渠道" and person["name"] == "设备显示名" and photo == image

    # A valid in-flight response must be ignored after the customer gets locked.
    (device.run / "hold-profile").touch()
    late = "+12025550146"
    command = join(late)
    current, photo = profile(call, late)
    assert current["name"] == late and not photo
    call("customers.save", id=current["id"], version=current["version"], locked=True)
    device.emit("group-profile", request=command["request"], jid=FIRST, token=token, result="ok",
                name="已失效的回复", data=solid_png(), **member(late))
    settled()
    current, photo = profile(call, late)
    assert current["name"] == late and not photo
    # Even with the correct request ID, a response for another peer is not evidence.
    mismatch = "+12025550148"
    command = join(mismatch)
    device.emit("group-profile", request=command["request"], jid=FIRST, token=token, result="ok",
                name="其他人", data=solid_png(), **member(joined))
    settled()
    current, photo = profile(call, mismatch)
    assert current["name"] == mismatch and not photo
    # Public display names may arrive later than a usable portrait. A stale
    # token must not win the race or cause the photo or customer ID to change.
    delayed = "+12025550149"
    command = join(delayed)
    assert command["name"] and command["photo"]
    # An events-only connection has no replacement roster after a scheduled refresh.
    call("groupSync.now", ticket=ticket)
    wait_background(call, lambda s: s["rows"][0]["rounds"] == 2)
    assert device.watch().get(FIRST) == token
    device.emit("group-profile", request=command["request"], jid=FIRST, token=token, result="ok",
                name="", data=solid_png(), **member(delayed))
    settled()
    baseline, photo = profile(call, delayed)
    assert baseline["name"] == delayed and photo == image
    count = call("workspace.snapshot")["customerCount"]
    device.emit("group-profile-name", jid=FIRST, token="f" * 32, name="旧的令牌", **member(delayed))
    device.emit("group-profile-name", jid=FIRST, token=token, name="后来获得的昵称", **member(delayed))
    until(lambda: profile(call, delayed)[0]["name"] != delayed)
    updated, photo = profile(call, delayed)
    assert updated["id"] == baseline["id"] and updated["name"] == "后来获得的昵称"
    assert updated["channel"] == "群专属渠道" and photo == image
    assert call("workspace.snapshot")["customerCount"] == count
    reads = [q["phone"] for q in device.commands("group-profile") if not q.get("cancel")]
    assert reads == [joined, late, mismatch, delayed]
    call("groupSync.stop", ticket=ticket)


class ProfileService(Mock):
    def do_GET(self):
        url = urlsplit(self.path)
        if url.path not in ("/api/contacts", "/api/contacts/profile-picture"):
            return super().do_GET()
        query = parse_qs(url.query)
        if self.headers.get("X-Api-Key") != "synthetic" or query != {
            "contactId": [jid(self.server.member)], "session": ["watch"]
        }:
            self.server.bad.append(self.path)
            self.send_error(400)
            return
        self.server.lookups.append(url.path)
        if url.path == "/api/contacts":
            if getattr(self.server, "fail_once", False):
                self.server.fail_once = False
                self.send_error(503)
                return
            result = dict(id=jid(self.server.member), name=self.server.member, pushName="服务昵称")
        else:
            if getattr(self.server, "photo_fail_once", False):
                self.server.photo_fail_once = False
                self.send_error(503)
                return
            result = dict(profilePictureURL="" if getattr(self.server, "hidden", False) else PIXEL)
        body = json.dumps(result).encode()
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)


def waha(call, server):
    server.RequestHandlerClass = ProfileService
    server.member = "+12025550147"
    server.lookups = []
    server.rosters[FIRST] = [dict(id=jid(server.member), role="participant")]
    server.rosters[SECOND] = []
    call("maintenance.account", operation="bind", role="monitor", scope="all", code="",
         binding="模拟监控", transport="waha")
    ticket = call("groupSync.probe", consent=True, source="watch", port=server.server_port,
                  secret="synthetic", **GRANT)["ticket"]
    assert poll(call, ticket)["phase"] == "ready"
    call("groupSync.start", ticket=ticket, phone=SELF, confirm=True, members=True,
         confirmMembers=True, profiles=True, defaultChannel="新群渠道")
    assert poll(call, ticket)["phase"] == "done"
    assert server.lookups == ["/api/contacts", "/api/contacts/profile-picture"]
    row, image = profile(call, server.member)
    assert (row["name"], row["channel"], image) == ("服务昵称", "新群渠道", PIXEL)


def retry_profiles(call, server):
    server.RequestHandlerClass = ProfileService
    server.member = "+12025550147"
    server.lookups = []
    server.fail_once = server.hidden = True
    server.rosters[FIRST] = [dict(id=jid(server.member), role="participant")]
    server.rosters[SECOND] = []
    call("maintenance.account", operation="bind", role="monitor", scope="all", code="",
         binding="模拟监控", transport="waha")
    ticket = call("groupSync.probe", consent=True, source="watch", port=server.server_port,
                  secret="synthetic", **GRANT)["ticket"]
    assert poll(call, ticket)["phase"] == "ready"
    call("groupSync.start", ticket=ticket, phone=SELF, confirm=True, members=True, profiles=True,
         confirmMembers=True, interval=15, background=True, confirmBackground=True)

    def done():
        state = wait_background(call, lambda s: s["errors"] or s["rows"] and
                                s["rows"][0]["phase"] == "waiting" and not s["rows"][0]["profilePending"])
        assert not state["errors"], state
        return state["rows"][0]

    assert done()["profileRetries"] == 1
    assert server.lookups == ["/api/contacts", "/api/contacts", "/api/contacts/profile-picture"]
    group = next(r for r in call("groups.directory")["rows"] if r["externalId"] == FIRST)
    scope = dict(ticket=ticket, generation=1, groupId=group["id"], externalId=FIRST, version=group["version"])
    row, = call("groups.list", tab="members", profile="photo", groupId=group["id"])["rows"]
    target = dict(id=row["id"], customer=row["customer"], customerVersion=row["version"], stamp=row["stamp"])
    coverage = call("groups.directory", groupId=group["id"])["selected"]
    assert (coverage["named"], coverage["pictured"], coverage["members"]) == (1, 0, 1)
    call("groupSync.retryProfiles", **(scope | {"externalId": SECOND}), all=True, expect_error="授权")
    assert not call("groupSync.retryProfiles", **scope, **(target | {"customerVersion": 99}))["count"]
    # A local roster, even with a syntactically correct JID, is not a remote grant.
    call("groups.roster", groupId=group["id"], batch="本地", rows=[member("+12025550148")])
    server.hidden = False
    server.photo_fail_once = True
    assert call("groupSync.retryProfiles", **scope, **target)["count"] == 1
    assert not call("groupSync.retryProfiles", **scope, all=True)["count"]
    result = done()
    assert result["profilePhotos"] == 1 and result["profileRetries"] == 2
    assert profile(call, server.member)[1] == PIXEL and len(server.lookups) == 7
    assert call("groups.list", tab="members", profile="complete", groupId=group["id"])["total"] == 1
    call("groupSync.stop", ticket=ticket)


def ambiguous_profiles(call):
    first, second = [call("groups.save", name="同名群", externalId=key, channel=key)["id"] for key in [FIRST, SECOND]]
    phone = "+12025550143"
    call("customers.save", name=phone, phone=phone, group_name="同名群")
    call("groups.roster", groupId=first, batch="初始", rows=[dict(phone=phone, identity="opaque", photo=PIXEL)])
    customer, image = profile(call, phone)
    assert image == PIXEL and not customer["group_code"] and not customer["channel"], customer
    assert call("groups.event", groupId=second, kind="join", source="矛盾来源",
                identity="opaque", phone="+12025550144")["pending"] == 1
    assert call("groups.directory", scope="issues")["total"] == 1
    row, = call("groups.list", groupId=first, profile="review")["rows"]
    assert not row["linked"] and not row["hasAvatar"]
    proof = dict(id=row["id"], customer=row["customer"], version=row["version"], groupId=first, generation=0)
    assert not call("groups.portrait", **proof)["photo"]
    assert not call("groups.member", stamp=row["stamp"], **proof)["available"]
    assert call("groups.event", groupId=second, kind="join", source="缺号码",
                identity="opaque", name="争议姓名")["pending"] == 1
    assert call("groups.event", groupId=first, kind="join", source="缺标识",
                phone=phone, name="另一份争议姓名")["pending"] == 1
    assert profile(call, phone)[0]["name"] == phone
    call("customers.save", phone="12025550149", name="本机客户")
    count = call("workspace.snapshot")["customerCount"]
    assert call("groups.roster", groupId=first, batch="不同写法",
                rows=[member("+12025550149", name="未核实姓名", photo=PIXEL)])["pending"] == 1
    assert call("workspace.snapshot")["customerCount"] == count
    assert not profile(call, "12025550149")[1]


if __name__ == "__main__":
    with TemporaryDirectory() as home, workspace(home, create=True) as call:
        ambiguous_profiles(call)
    with peer() as server, TemporaryDirectory() as home, workspace(home, create=True) as call:
        retry_profiles(call, server)
    with temporary_device(FAKE) as runtime, TemporaryDirectory() as home, workspace(home, create=True) as call:
        direct(call, runtime)
        with TemporaryDirectory() as second, workspace(second, create=True) as fresh:
            monitored_portrait(fresh, runtime)
    with peer() as server, TemporaryDirectory() as home, workspace(home, create=True) as call:
        waha(call, server)
    print("Group profiles, scoped reads, repeat scans, channel precedence, live joins and locked records passed.")
