"""Reopen an encrypted workspace with synthetic paired devices and no network."""
import json
from pathlib import Path
from tempfile import TemporaryDirectory
from time import time
from capture import workspace, group_chat
from device_known import seed, authorize_threads, CONTACT, SECOND as OTHER, SELF as PERSONAL
from device_history import HistoryDevice
from device import grant, poll
from device_direct import temporary_device, until
from direct_groups import bind, Fixture, FAKE, MONITOR
from embedded_engine_ui import NATIVE
from group_sync import GRANT, wait_background
from seat_online import FIRST, SECOND, SELF, VIP, wait, watch, directory, draft, review


# Keep the existing socket and directory grant while simulating a new join.
JOINING = FAKE.replace("emit('directory',{result:'catalog'", """
        if(existsSync(path('joined')) && groups.length===2)
            groups.push(JSON.parse(readFileSync(path('joined'))))
        if(existsSync(path('hold-directory')))continue
        emit('directory',{result:'catalog'""")


def expand_existing(call, dev, row):
    job = {key: row[key] for key in ("ticket", "account", "role", "generation", "approval")}
    scope = dict(job, allRooms=True, allRoomMedia=True)
    original = dev.watch()[FIRST]
    call("seat.watchAll", **scope, expect_error="授权")
    call("seat.watchAll", **dict(scope, approval=-1), confirm=True, expect_error="授权")
    call("seat.watchAll", **scope, confirm=True, sendFiles=True, expect_error="授权")
    assert dev.watch() == {FIRST: original}
    call("device.enableMessaging", **job, confirm=True)
    enabled = call("seat.watchAll", **scope, confirm=True, sendFiles=True)
    assert enabled["allRooms"] and enabled["sendFiles"] and len(enabled["mediaRooms"]) == 2
    until(lambda: set(dev.watch()) == {FIRST, SECOND})
    retained = dev.watch()
    last = dev.commands("watch-groups")[-1]
    assert retained[FIRST] == original and last["sendFiles"] and last["allRooms"]
    third = "99661104@g.us"
    joined = dict(id=third, title="同一连接中新加入的群")
    (dev.run / "joined").write_text(json.dumps(joined))
    hold = dev.run / "hold-directory"
    hold.touch()
    # The first room deliberately has unread messages. Preview a reply in the other.
    other = next(r for r in directory(call, job)["rows"] if r["jid"] == SECOND)
    room = dict(job, id=other["id"], jid=SECOND)
    before = len(dev.commands("groups-refresh"))
    for _ in range(3):
        dev.emit("group-discovery")
    request = wait(lambda: dev.commands("groups-refresh"), lambda rows: len(rows) > before, timeout=10)[-1]
    # A refresh hint has no authority to admit a JID. Existing verified rooms
    # remain usable while the actual directory response is in flight.
    assert call("device.poll", **job)["catalogReady"] and dev.watch() == retained
    assert review(call, draft(call, room, "核对发送预览"))["operation"]
    hold.unlink()
    groups = json.loads((dev.runtime / "profile").read_text())["groups"]
    dev.emit("directory", result="catalog", request=request["request"], groups=[*groups, joined])
    until(lambda: third in dev.watch())
    assert len(dev.commands("groups-refresh")) == before+1
    added, = [r for r in directory(call, job)["rows"] if r["jid"] == third]
    assert added["watching"] and added["media"]
    assert retained.items() <= dev.watch().items()
    # Delayed signals must still match both the exact watched room and its grant.
    dev.emit("group-discovery-gap", jid="99550022@g.us", token=dev.watch()[third])
    dev.emit("group-discovery-gap", jid=third, token=retained[FIRST])
    dev.incoming(third, "新群首条消息", id="joined", fresh=True)
    wait(lambda: call("assistant.room", **job, id=added["id"]), lambda room: room["unread"] == 1)
    assert not call("device.poll", **job)["groupGap"]
    dev.emit("group-discovery-gap", jid=third, token=dev.watch()[third])
    alert = wait(lambda: call("device.poll", **job), lambda state: state["groupGap"])
    assert "部分群消息未确认写入" in alert["notice"] and third not in alert["notice"]
    # A failed directory cannot authorize sends, but the current room grant
    # continues to admit messages while waiting for a verified replacement.
    hold.touch()
    dev.emit("group-discovery")
    retry = wait(lambda: dev.commands("groups-refresh"), lambda rows: len(rows) > before+1, timeout=10)[-1]
    dev.emit("directory", result="query-error", request=retry["request"])
    wait(lambda: call("device.poll", **job), lambda state: not state["catalogReady"])
    call("seat.prepare", **draft(call, room, "失效时禁止发送"), expect_error="授权")
    dev.incoming(third, "刷新失败仍接收", id="pending", fresh=True)
    wait(lambda: call("assistant.room", **job, id=added["id"]), lambda room: room["unread"] == 2)
    assert call("customers.list")["total"] == 0 and not dev.commands("group-send")


def seat(runtime, engine, role, phone):
    code = "S" if role == "support" else "V"
    access = dict(account=code, role=role, generation=1)
    with TemporaryDirectory() as home:
        with workspace(home, create=True) as call:
            bind(call, code, role)
            dev = Fixture(runtime).profile(phone)
            ticket = call("device.probe", **dict(grant(call, code), role=role, transport="device", engine=engine),
                          me=phone, consent=True, manage=True, scope="rooms")["ticket"]
            assert poll(call, ticket)["phase"] == "ready"
            job = dict(ticket=ticket, account=code, role=role)
            call("device.start", **job, scope="rooms", background=True, confirm=True, send=True, resume=True)
            directory(call, job)
            room = watch(call, job, FIRST)
            other = watch(call, job, SECOND)
            call("seat.unwatch", **other)
            until(lambda: set(dev.watch()) == {FIRST})
            old = dev.watch()[FIRST]
        plan, = Path(home).rglob("receive.sealed")
        assert FIRST.encode() not in plan.read_bytes()
        with workspace(home) as call:
            dev = Fixture(runtime).profile(phone, qr=True)
            assert not call("device.resume", **dict(access, generation=2))["started"]
            assert not call("device.resume", **access, engine="whatsmeow" if engine=="baileys" else "baileys")["started"]
            assert call("device.resume", **access, send=True, sendFiles=True, scope="all",
                        allRooms=True, allRoomMedia=True)["started"]
            assert not call("device.resume", **access)["started"]
            row, = wait(lambda: call("device.list")["rows"], lambda rows: rows and rows[0]["catalogReady"])
            assert row["watching"] == [room["id"]] and not row["send"] and not row["sendFiles"]
            assert not row["allRooms"] and not row["mediaRooms"]
            until(lambda: set(dev.watch()) == {FIRST})
            assert dev.watch()[FIRST] != old
            dev.emit("archive-ready")
            if engine == "baileys":
                # A manual watch does not authorize all-room discovery warnings.
                dev.emit("group-discovery-gap", jid=FIRST, token=dev.watch()[FIRST])
            dev.incoming(FIRST, "重连后收到", id="new")
            wait(lambda:call("chat.unread"), lambda counts:counts[role]==1)
            if engine == "baileys":
                assert not call("device.poll", ticket=row["ticket"])["groupGap"]
                expand_existing(call, dev, row)
            call("device.stop", ticket=row["ticket"])
            assert not plan.exists()
            assert not call("device.resume", **access)["started"]


def all_rooms(runtime, engine, role, phone):
    code = "S" if role == "support" else "V"
    access = dict(account=code, role=role, generation=1)
    media = engine == "baileys"
    with TemporaryDirectory() as home:
        with workspace(home, create=True) as call:
            bind(call, code, role)
            Fixture(runtime).profile(phone)
            # Only the first group exists when this receiver is authorized.
            profile = runtime / "profile"
            data = json.loads(profile.read_text())
            data["groups"] = data["groups"][:1]
            profile.write_text(json.dumps(data))
            ticket = call("device.probe", **dict(grant(call, code), role=role, transport="device", engine=engine),
                          me=phone, consent=True, manage=True, scope="rooms")["ticket"]
            assert poll(call, ticket)["phase"] == "ready"
            call("device.start", ticket=ticket, **access, scope="rooms", background=True, confirm=True, resume=True,
                 allRooms=True, allRoomMedia=media, send=True)
            page = directory(call, dict(access, ticket=ticket))
            assert len(page["rows"]) == 1 and page["rows"][0]["watching"]
        joined_at = int(time())
        with workspace(home) as call:
            dev = Fixture(runtime).profile(phone, qr=True)
            until(lambda: int(time()) > joined_at)
            # The saved grant, never the resume caller, determines both scopes.
            assert call("device.resume", **access, allRooms=False, allRoomMedia=not media)["started"]
            row, = wait(lambda: call("device.list")["rows"], lambda rows: rows and rows[0]["catalogReady"])
            assert len(row["watching"]) == 2 and row["allRooms"], row
            assert set(row["mediaRooms"]) == (set(row["watching"]) if media else set())
            assert not row["send"] and not row["autoRead"]
            until(lambda: set(dev.watch()) == {FIRST, SECOND})
            # A delayed notification that arrived while offline is still
            # live, but a pre-grant message must not increase unread counts.
            dev.incoming(SECOND, "授权前", id="earlier", at=joined_at-3600)
            dev.incoming(SECOND, "离线时已加入", id="joined", at=joined_at)
            wait(lambda: call("device.list")["rows"][0], lambda state: state["linked"] == 2)
            assert call("chat.unread")[role] == 1
            job = dict(access, ticket=row["ticket"])
            second, = [r for r in directory(call, job)["rows"] if r["jid"] == SECOND]
            call("seat.unwatch", **job, id=second["id"], jid=SECOND)
            until(lambda: set(dev.watch()) == {FIRST})
        with workspace(home) as call:
            dev = Fixture(runtime).profile(phone, qr=True)
            assert call("device.resume", **access, allRooms=True)["started"]
            row, = wait(lambda: call("device.list")["rows"], lambda rows: rows and rows[0]["catalogReady"])
            assert not row["allRooms"] and len(row["watching"]) == 1
            until(lambda: set(dev.watch()) == {FIRST})
            call("device.stop", ticket=row["ticket"])


def frozen(runtime):
    with TemporaryDirectory() as home:
        with workspace(home, create=True) as call:
            seed(call,direct=True)
            authorize_threads(call)
            HistoryDevice(runtime).profile(PERSONAL)
            scope=dict(scope="known",includeArchived=True)
            ticket=call("device.probe", **grant(call), **scope, me=PERSONAL, consent=True)["ticket"]
            assert poll(call,ticket)["phase"]=="ready"
            call("device.start",ticket=ticket,**scope,confirm=True,background=True,resume=True)
        with workspace(home) as call:
            group_chat(call,account="A",name="晚于授权",phone="+12025550145")
            call("maintenance.exclude",phone=OTHER)
            dev=HistoryDevice(runtime).profile(PERSONAL)
            assert call("device.resume",**grant(call),scope="all")["started"]
            cmd=until(lambda:dev.commands("sync-settings"))[0]
            assert cmd["known"]==[CONTACT] and not cmd["discover"] and not cmd["automatic"]
            call("session.lock",disconnect=True)
        assert not list(Path(home).rglob("receive.sealed"))


def monitor(runtime, engine):
    access = dict(role="monitor",account="",generation=1)
    with TemporaryDirectory() as home:
        with workspace(home, create=True) as call:
            bind(call, "", "monitor")
            Fixture(runtime).profile(MONITOR)
            ticket = call("groupSync.probe", **GRANT, transport="device", engine=engine,
                          me=MONITOR, consent=True, monitorActions=True)["ticket"]
            wait(lambda:call("groupSync.poll",ticket=ticket),lambda x:x["phase"]=="ready")
            call("groupSync.start",ticket=ticket,phone=MONITOR,confirm=True,interval=30,
                 members=True,confirmMembers=True,background=True,confirmBackground=True,
                 events=True,confirmEvents=True,defaultChannel="自动恢复",resume=True)
            wait_background(call,lambda s:s["rows"] and s["rows"][0]["phase"]=="waiting")
        plan, = Path(home).rglob("receive.sealed")
        raw=plan.read_bytes()
        assert MONITOR.encode() not in raw and "自动恢复".encode() not in raw
        with workspace(home) as call:
            dev = Fixture(runtime).profile(MONITOR, qr=True)
            plan.write_bytes(raw[:-1]+bytes([raw[-1]^1]))
            assert not call("groupSync.resume",**access)["started"]
            plan.write_bytes(raw)
            assert not call("groupSync.resume",**dict(access,generation=2))["started"]
            assert call("groupSync.resume",**access,monitorActions=True,interval=15)["started"]
            assert not call("groupSync.resume",**access)["started"]
            state=wait_background(call,lambda s:s["errors"] or s["rows"] and s["rows"][0]["phase"]=="waiting")
            assert not state["errors"],state
            row,=state["rows"]
            assert row["members"] and row["events"] and row["background"] and row["autoResume"]
            assert not row["monitorActions"] and row["interval"]==30 and row["defaultChannel"]=="自动恢复"
            assert set(dev.watch())=={FIRST,SECOND}
            change=dict(ticket=row["ticket"],generation=1,confirm=True)
            assert not call("groupSync.autoResume",**change,enabled=False)["autoResume"]
            assert not plan.exists()
            assert call("groupSync.autoResume",**change,enabled=True)["autoResume"]
            assert plan.exists()
            call("groupSync.stop",ticket=row["ticket"])
            assert not plan.exists()
            assert not call("groupSync.resume",**access)["started"]


if __name__=="__main__":
    with temporary_device(JOINING,native=NATIVE) as runtime:
        frozen(runtime)
        print("PASS private scope intersection")
        for engine,role,phone in (("baileys","support",SELF),("whatsmeow","vip",VIP)):
            seat(runtime,engine,role,phone)
            print("PASS",role,engine)
            all_rooms(runtime,engine,role,phone)
            print("PASS all rooms",role,engine)
            monitor(runtime,engine)
            print("PASS monitor",engine)
