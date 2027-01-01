"""Four concurrent roles, scoped unread navigation and synthetic desktop activation."""
from shutil import which
from tempfile import TemporaryDirectory
from time import time

from playwright.sync_api import expect, sync_playwright

from capture import PASSWORD, group_customer, workspace
from desktop import shots
from device import CONTACT, OTHER
from device_direct import temporary_device, until
from device_history import HistoryDevice
from direct_groups import Fixture, bind
from quick_pairing import SCRIPT
from seat_online import FIRST
from workbench_modes import workbench


ROLES = dict(assistant="A", third="T", support="S", vip="V")


def check(context, home, runtime):
    with workspace(home, create=True) as call:
        for role, code in ROLES.items():
            bind(call, code, role)
            if role in ("assistant", "third"):
                call("assistant.authorize", account=code, role=role, archive=True)
        group_customer(call, "Lin Chen", CONTACT)
        group_customer(call, "Hana Park", OTHER)
        call("desk.save", revision=0, options={"start": "chat"})
    page, process, errors = workbench(context, home, device=True)
    page.set_default_timeout(20000)
    expect.set_options(timeout=20000)
    desk = page.locator(".direct-desk")
    bar = desk.locator(".direct-channels")
    feed = desk.locator(".unified-list")
    rows = feed.locator(".live-row")
    devices = {}

    def button(name):
        return desk.get_by_role("button", name=name, exact=True)

    def role_tab(role):
        return bar.locator('button[data-role="' + role + '"]')

    def badge(role, count):
        value = role_tab(role).locator("strong")
        if count:
            expect(value).to_have_text(str(count))
        else:
            expect(value).to_have_count(0)

    def pair(role, number):
        private = role in ("assistant", "third")
        device = devices[role] = (HistoryDevice if private else Fixture)(runtime).profile(number, qr=True)
        button("关联设备").click()
        page.locator('[data-connect-account="' + ROLES[role] + '"]').click()
        setup = page.locator("dialog[open]").last
        setup.get_by_role("button", name="扫码登录 WhatsApp", exact=True).click()
        expect(setup.get_by_alt_text("本机会话配对码")).to_be_visible()
        device.emit("online")
        expect(setup).to_have_count(0)
        if private:
            until(lambda: device.commands("sync-settings"))
            device.emit("archive-ready")
        else:
            until(lambda: device.watch().get(FIRST))
        expect(role_tab(role)).to_have_attribute("aria-pressed", "true")

    def shot(label):
        if shots:
            page.screenshot(path=str(shots / (label + ".png")), animations="disabled")

    try:
        page.evaluate("""() => {
          const dispatch=window.dispatch
          window.alerts=[]
          window.dispatch=async req=>{
            if(req.action==='desk.alerts')await new Promise(done=>setTimeout(done,window.slowAlerts||0))
            const result=await dispatch(req)
            if(req.action==='desk.alerts'&&result.result?.inboxUnread)window.alerts.push(result.result.inboxUnread)
            return result
          }
        }""")
        page.locator("input[name=password]").fill(PASSWORD)
        page.get_by_role("button", name="解锁并进入").click()
        expect(bar.locator("[data-role]")).to_have_count(4)
        button("消息设置").click()
        settings = page.get_by_role("dialog", name="消息设置")
        alerts = settings.get_by_role("switch", name="桌面通知")
        expect(alerts).not_to_be_checked()
        # The switch keeps the focus while it saves, so Escape still closes the dialog.
        page.evaluate("window.slowAlerts=1500")
        alerts.click()
        expect(alerts).to_be_checked()
        expect(alerts).to_have_attribute("aria-busy", "true")
        page.keyboard.press("Escape")
        expect(settings).to_have_count(0, timeout=1000)
        page.evaluate("window.slowAlerts=0")
        for i, role in enumerate(ROLES):
            pair(role, "+1202555021" + str(i))
        expect(desk.locator(".direct-online")).to_have_text("在线 4 / 4")
        # Scanning when everyone is online skips a list of disabled accounts.
        button("关联设备").click()
        wizard = page.get_by_role("dialog", name="添加 WhatsApp")
        expect(wizard.get_by_role("button", name="扫码登录 WhatsApp", exact=True)).to_be_visible()
        expect(wizard.get_by_role("textbox")).to_have_count(0)
        page.keyboard.press("Escape")
        expect(wizard).to_have_count(0)
        # A second login from the top bar must inherit the displayed role.
        button("添加VIP账号").click()
        wizard = page.get_by_role("dialog", name="添加 WhatsApp")
        wizard.locator("summary").click()
        expect(wizard.locator(".wa-roles [aria-pressed=true]")).to_contain_text("VIP")
        page.keyboard.press("Escape")
        expect(wizard).to_have_count(0)
        devices["assistant"].private("请问样品什么时候可以寄出？")
        devices["third"].private("请确认明天的会议时间。", phone=OTHER)
        devices["support"].incoming(FIRST, "请问在哪里签到？", fresh=True)
        devices["vip"].incoming(FIRST, "明天的分享会还有席位吗？", fresh=True)
        for role in ROLES:
            badge(role, 1)
        total = button("全部未读").locator("strong")
        expect(total).to_have_text("4")
        button("全部未读").click()
        expect(rows).to_have_count(4)
        for role in ROLES:
            expect(feed.locator('.live-row[data-role="' + role + '"][data-unread=true]')).to_have_count(1)
        page.wait_for_function("() => window.alerts.some(x=>x.assistant===1&&x.third===1&&x.support===1&&x.vip===1)")
        expect(desk.locator(".direct-seats button")).to_have_count(4)
        if shots:
            expect(page.get_by_text("正在同步全部群聊", exact=False).first).not_to_be_visible()
        shot("channels")
        for width in (1030, 390, 1500):
            page.set_viewport_size({"width": width, "height": 950})
            assert bar.evaluate("el=>el.scrollWidth<=el.clientWidth+1"), width
            # At intermediate widths the desktop navigation and actual label
            # widths decide whether all four chips fit alongside the channels.
            overflow = desk.locator(".direct-strip").evaluate(
                "el=>el.querySelector('.direct-seat-items').offsetWidth>el.clientWidth+1")
            if width in (390, 1500):
                assert overflow == (width == 390), width
            if overflow:
                button("向右查看账号").click()
                expect(button("向左查看账号")).to_be_enabled()
                button("向左查看账号").click()
                expect(button("向左查看账号")).to_be_disabled()
            else:
                expect(button("向右查看账号")).to_have_count(0)
            if width < 1500:
                shot("channels-" + str(width))
        expect(total).to_have_text("4")
        rows.filter(has_text="明天的分享会").click()
        thread = desk.locator(".direct-thread")
        expect(thread).to_contain_text("明天的分享会")
        expect(thread).not_to_contain_text("请问在哪里签到")
        expect(button("全部未读")).to_have_attribute("aria-pressed", "true")
        badge("vip", 0)
        expect(total).to_have_text("3")
        rows.filter(has_text="明天的会议时间").click()
        draft = thread.get_by_label("回复草稿", exact=True)
        expect(draft).to_be_editable()
        draft.fill("明天上午十点，稍后发您链接。")
        badge("third", 0)
        devices["support"].incoming(FIRST, "下午还可以报名吗？", fresh=True, at=int(time()))
        badge("support", 2)
        expect(total).to_have_text("3")
        expect(draft).to_have_value("明天上午十点，稍后发您链接。")
        expect(rows).to_have_count(2)
        shot("channels-reply")
        page.evaluate("""() => window.dispatchEvent(new CustomEvent("nexus-activate",
                        {detail:{unreadRole:"support"}}))""")
        expect(role_tab("support")).to_have_attribute("aria-pressed", "true")
        expect(feed.get_by_role("button", name="未读", exact=True)).to_have_attribute("aria-pressed", "true")
        expect(rows).to_have_count(1)
        rows.filter(has_text="下午还可以报名吗").click()
        expect(thread).to_contain_text("请问在哪里签到")
        badge("support", 0)
        badge("assistant", 1)
        role_tab("third").click()
        button("切换到三方 T").click()
        expect(draft).to_have_value("明天上午十点，稍后发您链接。")
        expect(desk.locator(".direct-scope")).to_have_text("三方私聊")
        shot("channels-third")
        expect(desk.locator(".direct-online")).to_have_text("在线 4 / 4")
        assert all(not dev.commands(action) for dev in devices.values()
                   for action in ("group-read", "desktop-read", "send", "group-send"))
        # Enable once for every already-connected receiver, without authorizing sends.
        button("消息设置").click()
        receipt = settings.get_by_role("switch", name="同步已读到手机")
        block = settings.get_by_role("switch", name="拦截中文回复")
        expect(receipt).not_to_be_checked()
        block.click()
        expect(block).to_be_checked()
        receipt.click()
        expect(receipt).to_be_checked()
        expect(receipt).to_be_enabled()
        shot("inbox-preferences")
        page.keyboard.press("Escape")
        button("全部未读").click()
        devices["third"].private("Third read", phone=OTHER, key="THIRD-READ")
        devices["support"].incoming(FIRST, "Support read", fresh=True, id="SUPPORT-READ")
        devices["vip"].incoming(FIRST, "VIP read", fresh=True, id="VIP-READ")
        expect(total).to_have_text("4")
        for role in ROLES:
            feed.locator('.live-row[data-role="' + role + '"]').click()
            badge(role, 0)
            action = "group-read" if role in ("support", "vip") else "desktop-read"
            cmd, = until(lambda: devices[role].commands(action))
            if role!="assistant":
                assert cmd["originalId"] == role.upper()+"-READ", cmd
            assert not cmd.get("additionalIds")
            if action == "desktop-read":
                assert cmd["syncChat"] and cmd["phone"] == (CONTACT if role=="assistant" else OTHER)
                expect(thread.locator(".chat-portrait img")).to_be_visible()
                button("联系人资料").click()
                info=page.get_by_role("dialog",name="联系人资料")
                expect(info).to_contain_text("Test "+cmd["phone"][-2:])
                expect(info).to_contain_text(cmd["phone"])
                assert not devices[role].commands("media-fetch")
            else:
                assert cmd["jid"]==FIRST
                button("群资料").click()
                info=page.get_by_role("dialog",name="群资料")
                expect(info).to_contain_text(FIRST)
                expect(info).to_contain_text(ROLES[role])
            page.keyboard.press("Escape")
            expect(info).not_to_be_visible()
        button("消息设置").click()
        expect(block).to_be_checked()
        receipt.click()
        expect(receipt).not_to_be_checked()
        expect(block).to_be_checked()
        page.keyboard.press("Escape")
        devices["assistant"].private("Local only", key="LOCAL")
        rows.filter(has_text="Local only").click()
        badge("assistant", 0)
        assert len(devices["assistant"].commands("desktop-read"))==1
        assert all(not dev.commands(action) for dev in devices.values() for action in ("send","group-send"))
        print("PASS read-only phone sync for four roles, one settings change and no send", flush=True)
        assert not errors, errors
    except Exception:
        print(page.locator("body").inner_text()[-1400:], errors, page.evaluate("window.alerts.slice(-2)"))
        raise
    finally:
        page.close()
        process.stdin.close()
        process.wait(timeout=20)


if __name__ == "__main__":
    with temporary_device(SCRIPT) as runtime, TemporaryDirectory() as home, sync_playwright() as pw:
        browser = pw.chromium.launch(executable_path=which("chromium"))
        check(browser.new_context(offline=True, viewport={"width": 1500, "height": 950}), home, runtime)
        browser.close()
    print("PASS four live roles, unread channels, background arrival, alert navigation and draft isolation")
