"""Reopen an encrypted workspace with synthetic paired devices and no network."""
from pathlib import Path
from tempfile import TemporaryDirectory
from capture import workspace, group_chat
from device_known import seed, authorize_threads, CONTACT, SECOND as OTHER, SELF as PERSONAL
from device_history import HistoryDevice
from device import grant, poll
from device_direct import temporary_device, until
from direct_groups import bind, Fixture, FAKE, MONITOR
from embedded_engine_ui import NATIVE
from group_sync import GRANT, wait_background
from seat_online import FIRST, SECOND, SELF, VIP, wait, watch, directory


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
            assert call("device.resume", **access, send=True, sendFiles=True, scope="all")["started"]
            assert not call("device.resume", **access)["started"]
            row, = wait(lambda: call("device.list")["rows"], lambda rows: rows and rows[0]["catalogReady"])
            assert row["watching"] == [room["id"]] and not row["send"] and not row["sendFiles"]
            until(lambda: set(dev.watch()) == {FIRST})
            assert dev.watch()[FIRST] != old
            dev.emit("archive-ready")
            dev.incoming(FIRST, "重连后收到", id="new")
            wait(lambda:call("chat.unread"), lambda counts:counts[role]==1)
            call("device.stop", ticket=row["ticket"])
            assert not plan.exists()
            assert not call("device.resume", **access)["started"]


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
    with temporary_device(FAKE,native=NATIVE) as runtime:
        frozen(runtime)
        print("PASS private scope intersection")
        for engine,role,phone in (("baileys","support",SELF),("whatsmeow","vip",VIP)):
            seat(runtime,engine,role,phone)
            print("PASS",role,engine)
            monitor(runtime,engine)
            print("PASS monitor",engine)
