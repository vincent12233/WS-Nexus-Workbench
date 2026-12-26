"""Offline checks for first-device identity and phone read synchronization."""
from tempfile import TemporaryDirectory
from shutil import which
from playwright.sync_api import sync_playwright, expect

from capture import PASSWORD, workspace
from desktop import connect
from device import grant, poll
from device_direct import temporary_device, until
from direct_groups import FAKE, Fixture, bind
from seat_online import SELF, VIP, FIRST, directory, watch, wait


SCRIPT = FAKE.replace(
    "request:q.request,groups})",
    "request:q.request,groups:existsSync(path('rename'))?groups.map(g=>({...g,title:'Updated'})):groups})"
).replace("sourceIdentity,connectionId,...fields",
          "sourceIdentity,connectionId,owner:state==='online'?phone:undefined,...fields").replace(
    "    }else if(q.action==='group-profile'){", """
    }else if(q.action==='group-read'){
        assert.equal(watch.get(q.jid),q.token)
        emit(q.originalId==='THIRD'?'group-read-error':'group-read',
             {id:q.id,jid:q.jid,token:q.token,originalId:q.originalId})
    }else if(q.action==='group-profile'){""")


def room_read(call, runtime, account, role, number):
    bind(call, account, role)
    device = Fixture(runtime).profile(number, qr=True)
    args = dict(grant(call, account), role=role, transport="device", scope="rooms", manage=True, consent=True)
    t = call("device.probe", **args, identifyOwner=True)["ticket"]
    assert poll(call, t)["status"] == "SCAN_QR_CODE"
    call("device.code", ticket=t, confirm=True)
    assert call("device.poll", ticket=t)["image"]
    device.emit("online")
    info = wait(lambda: call("device.poll", ticket=t), lambda r: r["phase"] == "ready")
    assert info["phone"] == number and not device.commands("groups-refresh")
    seat = dict(account=account, role=role, ticket=t)
    result = call("device.start", **seat, scope="rooms", background=True, confirm=True, send=True, autoRead=True, resume=True)
    assert result["autoRead"]
    directory(call, seat)
    room = watch(call, seat, FIRST)
    device.incoming(FIRST, "one", id="FIRST")
    device.incoming(FIRST, "two", id="SECOND")
    page = wait(lambda: call("assistant.room", **room), lambda r: len(r["messages"]) == 2)
    _, b = [m["id"] for m in page["messages"]]
    options = dict(room, op="read", readTicket=t, readApproval=result["approval"], last=b, readIds=[b])
    call("assistant.room", **options)
    command = until(lambda: device.commands("group-read"))[0]
    assert command["originalId"] == "SECOND" and command["additionalIds"] == []
    call("assistant.room", **options)
    wait(lambda: call("device.list")["rows"][0], lambda row: row["readSubmitted"] == 1)
    assert len(device.commands("group-read")) == 1
    (device.run / "rename").touch()
    call("seat.refresh", **seat)
    renamed = directory(call, seat)["rows"]
    assert renamed[0]["title"] == "Updated" and renamed[0]["watching"] and not renamed[1]["watching"]
    device.incoming(FIRST, "after rename", id="AFTER")
    page = wait(lambda: call("assistant.room", **room), lambda r: len(r["messages"]) == 3)
    assert page["title"] == "Updated"
    device.incoming(FIRST, "three", id="THIRD")
    device.incoming(FIRST, "four", id="FOURTH")
    page = wait(lambda: call("assistant.room", **room), lambda r: len(r["messages"]) == 5)
    ids = [m["id"] for m in page["messages"][-2:]]
    options.update(last=ids[-1], readIds=ids)
    call("assistant.room", **options)
    call("assistant.room", **options)
    failure = wait(lambda: call("device.list")["rows"][0], lambda row: row["readIssue"])
    assert failure["readPending"] == 0 and failure["readUnconfirmed"] == 2 and failure["readSubmitted"] == 1
    first, failed = device.commands("group-read")
    assert failed["originalId"] == "THIRD" and failed["additionalIds"] == ["FOURTH"]
    assert failed["token"] == first["token"] and failed["jid"] == FIRST
    call("device.stop", **seat)


def private_ui(browser, home, runtime):
    with workspace(home, create=True) as call:
        bind(call, "A", "assistant")
        call("assistant.authorize", account="A", archive=True)
    fixture = Fixture(runtime).profile(SELF, qr=True, desktop=True)
    context = browser.new_context(offline=True, viewport={"width": 1440, "height": 900})
    page, process, errors = connect(context, home)
    page.set_default_timeout(20000)
    try:
        page.locator("input[name=password]").fill(PASSWORD)
        page.get_by_role("button", name="解锁并进入").click()
        page.locator(".page-switch select").select_option("chat")
        page.locator(".live-focus").click()
        page.get_by_role("button", name="登录 WhatsApp 并同步私聊").first.click()
        choose = page.get_by_role("button", name="助理 A · 测试设备-A")
        quick = page.get_by_role("button", name="扫码登录 WhatsApp", exact=True)
        expect(choose.or_(quick).first).to_be_visible(timeout=15000)
        if choose.is_visible():
            choose.click()
        quick.click()
        expect(page.get_by_alt_text("本机会话配对码")).to_be_visible(timeout=15000)
        fixture.emit("online")
        # Playwright has to service the exposed Bridge callback while the UI
        # polls the QR, validates the device and starts the receiver.
        expect(page.get_by_role("dialog", name="接收私聊 · A", exact=True)).to_have_count(0, timeout=20000)
        settings = until(lambda: fixture.commands("sync-settings"))
        assert settings[0]["discover"]
        expect(page.get_by_alt_text("本机会话配对码")).to_have_count(0)
        fixture.emit("archive-ready")
        page.get_by_role("button", name="消息同步中心", exact=True).click()
        center = page.get_by_role("dialog", name="消息同步中心")
        row = center.locator('[data-sync-account="A"]')
        expect(row).to_contain_text("已授权发送", timeout=15000)
        expect(row).to_contain_text("回传已开启")
        row.get_by_role("button", name="连接详情").click()
        expect(row.locator(".device-row")).to_be_visible()
        row.get_by_role("button", name="会话列表").click()
        expect(center).to_have_count(0)
        expect(page.locator(".chat-center .messages")).to_have_count(0)
        assert not fixture.commands("send") and not fixture.commands("desktop-read")
        assert not errors, errors
    finally:
        page.close()
        process.stdin.close()
        process.wait(timeout=20)


if __name__ == "__main__":
    with temporary_device(SCRIPT) as runtime:
        for code, role, number in [("S", "support", SELF), ("V", "vip", VIP)]:
            with TemporaryDirectory() as home, workspace(home, create=True) as call:
                room_read(call, runtime, code, role, number)
        with sync_playwright() as pw, TemporaryDirectory() as home:
            browser = pw.chromium.launch(executable_path=which("chromium"))
            private_ui(browser, home, runtime)
            browser.close()
    print("PASS quick assistant QR and authorized support/VIP read receipts")
