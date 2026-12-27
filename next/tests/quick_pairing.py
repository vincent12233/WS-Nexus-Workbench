"""Offline checks for first-device identity and phone read synchronization."""
from tempfile import TemporaryDirectory
from shutil import which
from time import time
from playwright.sync_api import sync_playwright, expect

from capture import PASSWORD, group_customer, workspace
from desktop import connect
from device import grant, poll
from device_direct import temporary_device, until
from direct_groups import Fixture, bind
from device import CONTACT
from device_history import HistoryDevice
from visible_receipts import SCRIPT as FAKE
from seat_online import SELF, VIP, FIRST, SECOND, directory, watch, wait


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
    # A stale archive notification cannot revoke the current group's read grant.
    device.emit("archive-wait")
    # The desktop clock can lead the timestamp of a live WhatsApp notification.
    # Neither the unread badge nor the visible read receipt may be lost.
    stamp = int(time()) - 48
    device.incoming(FIRST, "one", id="FIRST", at=stamp-1, fresh=True)
    device.incoming(FIRST, "two", id="SECOND", at=stamp, fresh=True)
    page = wait(lambda: call("assistant.room", **room), lambda r: len(r["messages"]) == 2)
    assert page["unread"] == 2 and call("chat.unread")[role] == 2, page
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
    # Appended history, very old packets and a duplicate of a read message stay quiet.
    device.incoming(FIRST, "append", id="APPEND", at=stamp)
    device.incoming(FIRST, "legacy", id="LEGACY", at=stamp, fresh="yes")
    device.incoming(FIRST, "old", id="OLD", at=stamp-3600, fresh=True)
    device.incoming(FIRST, "two", id="SECOND", at=stamp, fresh=True)
    wait(lambda: call("device.poll", **seat), lambda row: row["duplicate"] == 1)
    page = call("assistant.room", **room)
    assert len(page["messages"]) == 8 and page["unread"] == 0, page
    assert len(device.commands("group-read")) == 2
    call("device.stop", **seat)


def private_ui(browser, home, runtime):
    with workspace(home, create=True) as call:
        bind(call, "A", "assistant")
        call("assistant.authorize", account="A", archive=True)
        group_customer(call, "阅读测试", CONTACT)
    fixture = HistoryDevice(runtime).profile(SELF, qr=True)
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
        setup = page.get_by_role("dialog", name="接收私聊 · A", exact=True)
        expect(quick).to_be_visible()
        expect(setup.get_by_label("本人登录号码")).to_have_count(0)
        expect(setup.get_by_role("checkbox")).to_have_count(0)
        expect(setup).to_contain_text("下次解锁自动恢复接收")
        expect(setup).to_contain_text("对方可能看到蓝勾")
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
        # Exercise the actual scroll observer and the desktop receipt queue in
        # one session. Jumping directly to the bottom skips a long message.
        page.locator(".unified-toggle").click()
        for i in range(56):
            fixture.private(("很长的一条消息\n" * 100) if i == 23 else f"消息 {i}", key=f"READ{i:02d}")
        total = page.locator(".live-total b")
        expect(total).to_have_text("56", timeout=30000)
        page.locator(".unified-list .live-row").filter(has_text="阅读测试").click()
        pane = page.locator(".chat-center .messages")
        expect(pane.locator("[data-unread-live=true]")).to_have_count(56, timeout=12000)
        pane.evaluate("el=>el.scrollTop=0")
        page.wait_for_timeout(160)
        pane.evaluate("el=>el.scrollTop=el.scrollHeight")
        page.wait_for_timeout(280)
        expect(total).to_have_text("56")
        assert not fixture.commands("desktop-read")
        page.locator(".read-guide").click()
        pane.evaluate("""async el=>{
            el.scrollTop=0
            const pause=()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))
            await pause()
            for(let i=0;i<200&&el.scrollTop+el.clientHeight<el.scrollHeight-1;i++){
                el.scrollTop+=Math.max(20,Math.floor(el.clientHeight/3))
                await pause()
            }
        }""")
        expect(total).to_have_text("0", timeout=15000)
        commands = wait(lambda: fixture.commands("desktop-read"), lambda c: len(c) == 2)
        keys = [[cmd["originalId"], *cmd["additionalIds"]] for cmd in commands]
        assert [len(k) for k in keys] == [50, 6], keys
        assert sorted(keys[0] + keys[1]) == [f"READ{i:02d}" for i in range(56)]
        assert not fixture.commands("send")
        assert not errors, errors
    finally:
        page.close()
        process.stdin.close()
        process.wait(timeout=20)


def admin_ui(browser, home, runtime):
    with workspace(home, create=True) as call:
        call("desk.newWhatsApp", role="assistant", expect_error="确认")
        call("desk.newWhatsApp", role="monitor", confirm=True, expect_error="用途")
        bind(call, "WA001", "assistant")
        call("maintenance.account", operation="delete", code="WA001", role="assistant",
             revision=1, confirm=True)
        for role in ("support", "vip", "third"):
            result = call("desk.newWhatsApp", role=role, confirm=True, media=True, model=True)
            assert result["generation"] == 1 and result["role"] == role
        third, = call("assistant.settings", role="third")
        assert third["archive"] and not third["model"] and not third["media"]
        assert not call("device.list")["rows"]
        assert not call("desk.admin")["rows"][0].get("phone")
    fixture = Fixture(runtime).profile(SELF, qr=True, desktop=True)
    page, process, errors = connect(browser.new_context(offline=True, viewport={"width": 1360, "height": 880}), home)
    page.set_default_timeout(20000)
    try:
        page.locator("input[name=password]").fill(PASSWORD)
        page.get_by_role("button", name="解锁并进入").click()
        page.locator("nav [data-page=admin]").click()
        admin = page.locator("[data-screen=admin]")
        expect(admin.get_by_label("一次性配对码")).to_have_attribute("type", "password")
        page.get_by_role("button", name="工作区设置", exact=True).click()
        prefs = page.get_by_role("dialog", name="工作区设置")
        prefs.get_by_role("button", name="外观与布局", exact=True).click()
        expect(prefs.get_by_label("界面密度")).to_have_value("comfortable")
        expect(prefs.get_by_label("消息工作台默认视图")).to_have_value("unified")
        prefs.get_by_role("button", name="取消", exact=True).click()
        page.locator("nav [data-page=accounts]").click()
        accounts = page.locator("[data-screen=accounts]")
        accounts.get_by_role("button", name="添加 WhatsApp").click()
        wizard = page.get_by_role("dialog", name="添加 WhatsApp")
        wizard.get_by_role("button", name="客服群聊", exact=True).click()
        expect(wizard).to_contain_text("全部群聊")
        expect(wizard).to_contain_text("新加入")
        expect(wizard).to_contain_text("不自动建档")
        wizard.get_by_role("button", name="普通助理", exact=True).click()
        expect(wizard.get_by_role("textbox")).to_have_count(0)
        expect(wizard).to_contain_text("手动发送")
        expect(wizard).to_contain_text("回传已读")
        wizard.get_by_role("button", name="扫码登录 WhatsApp").click()
        expect(page.get_by_alt_text("本机会话配对码")).to_be_visible(timeout=15000)
        fixture.emit("online")
        expect(page.get_by_alt_text("本机会话配对码")).to_have_count(0, timeout=15000)
        row = accounts.locator(".device-row").filter(has_text="WA002")
        expect(row).to_contain_text("可直接发送", timeout=15000)
        expect(row).to_contain_text("已开启私聊已读回传")
        expect(row.get_by_label("下次解锁自动恢复接收")).to_be_checked()
        assert not fixture.commands("send") and not fixture.commands("desktop-read")
        assert not errors, errors
    finally:
        page.close()
        process.stdin.close()
        process.wait(timeout=20)
    with workspace(home) as call:
        item = next(a for a in call("desk.admin")["rows"] if a["code"] == "WA002")
        assert item["receiver"]["paired"] and item["receiver"]["saved"]
        assert "phone" not in item and "ticket" not in item
        account = next(a for a in call("assistant.settings") if a["account"] == "WA002")
        assert account["archive"] and not account["model"] and not account["media"]
        assert not call("device.list")["rows"]


def quick_channels(browser, home, runtime, role, label):
    with workspace(home, create=True):
        pass
    fixture = Fixture(runtime).profile(SELF, qr=True, desktop=role=="third")
    context = browser.new_context(offline=True, viewport=dict(width=1360, height=880))
    page, process, errors = connect(context, home)
    page.set_default_timeout(20000)
    try:
        page.locator("input[name=password]").fill(PASSWORD)
        page.get_by_role("button", name="解锁并进入").click()
        page.locator("nav [data-page=chat]").click()
        before = page.locator(".unified-list")
        before.get_by_label("会话来源").select_option(role)
        before.get_by_role("searchbox").fill("上次搜索")
        page.locator("nav [data-page=accounts]").click()
        page.locator("[data-screen=accounts]").get_by_role("button",name="添加 WhatsApp").click()
        wizard = page.get_by_role("dialog", name="添加 WhatsApp")
        wizard.get_by_role("button", name=label, exact=True).click()
        wizard.get_by_role("button",name="扫码登录 WhatsApp").click()
        expect(page.get_by_alt_text("本机会话配对码")).to_be_visible(timeout=15000)
        fixture.emit("online")
        feed = page.locator(".unified-list")
        expect(feed.get_by_label("会话来源")).to_have_value(role,timeout=15000)
        expect(feed.get_by_role("searchbox")).to_have_value("")
        expect(feed.get_by_label("收件箱账号")).to_have_value("")
        if role == "third":
            until(lambda: fixture.commands("sync-settings"))
            fixture.emit("archive-ready")
            fixture.emit("private-text",phone=CONTACT,key="TNEW",body="三方新来信",at=int(time()),outgoing=False,notify=True)
            expect(feed).to_contain_text("三方新来信",timeout=12000)
        else:
            until(lambda: set(fixture.watch())=={FIRST,SECOND})
            active = fixture.commands("watch-groups")[-1]
            assert not active["members"] and not active["events"] and not active["profiles"]
            assert active["sendFiles"] and all(g["media"] for g in active["groups"])
            fixture.incoming(SECOND,"新群消息",author="9988@lid")
            fixture.incoming(FIRST,"另一群消息")
            expect(feed).to_contain_text("新群消息",timeout=12000)
            expect(feed).to_contain_text("另一群消息")
        expect(page.locator(".chat-center .messages")).to_have_count(0)
        assert not fixture.commands("group-read") and not fixture.commands("desktop-read") and not errors
        if role in ("support","vip"):
            # More unread than fit on the latest page must not prevent replies.
            for i in range(51):
                fixture.incoming(FIRST, f"批量来信 {i}")
            feed.locator(".live-row").filter(has_text="批量来信 50").click()
            chat = page.locator(".chat-seats")
            unread = chat.locator(".seat-unread")
            expect(unread).to_contain_text("52 条未读")
            draft = chat.locator("textarea[data-chat-draft]")
            draft.fill("未读不阻塞群回复")
            send = chat.get_by_role("button", name="在线发送")
            expect(send).to_be_enabled()
            send.click()
            expect(chat.locator(".message.outgoing")).to_contain_text("未读不阻塞群回复")
            expect(unread).to_contain_text("52 条未读")
            sent, = fixture.commands("group-send")
            assert sent["jid"] == FIRST and not fixture.commands("group-read") and not errors
    finally:
        context.close()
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
            with TemporaryDirectory() as admin_home:
                admin_ui(browser, admin_home, runtime)
            for role,label in [("third","三方"),("support","客服群聊"),("vip","VIP 群聊")]:
                with TemporaryDirectory() as channel_home:
                    quick_channels(browser, channel_home, runtime, role, label)
            browser.close()
    print("PASS quick assistant QR and authorized support/VIP read receipts")
