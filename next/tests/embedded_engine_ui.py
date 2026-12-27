"""Real Bridge and two pinned offline executables. No Docker, external account or send."""
from shutil import which
from tempfile import TemporaryDirectory
from time import time

from playwright.sync_api import expect, sync_playwright

from capture import PASSWORD, workspace
from desktop import connect
from device import CONTACT, SELF, grant, poll
from device_archive import click
from device_direct import temporary_device, until
from device_history import HistoryDevice
from direct_groups import FAKE, Fixture, MONITOR, bind
from group_sync import GRANT
from seat_online import SELF as SUPPORT, VIP, wait

# Exercise the real native launch path. The synthetic helper uses its own
# marker and validates the native handshake rather than accepting the Node one.
NATIVE = '''#!/bin/sh
D=$(dirname "$0")
exec "$D/node" "$D/login.mjs" whatsmeow
'''


def check(context, home, runtime):
    with workspace(home, create=True) as call:
        bind(call, "A", "assistant")
        bind(call, "S", "support")
        bind(call, "V", "vip")
        bind(call, "", "monitor")
        call("assistant.authorize", account="A", archive=True, media=True)
        access = grant(call)
        HistoryDevice(runtime).profile(SELF)
        ticket = call("device.probe", **access, me=SELF, consent=True, scope="all")["ticket"]
        assert poll(call, ticket)["phase"] == "ready"
        call("device.start", ticket=ticket, scope="all", confirm=True, background=True)
        call("device.stop", ticket=ticket)
        assert call("device.info", **access)["remembered"]
        assert not call("device.info", **access, engine="whatsmeow")["remembered"]

    device = HistoryDevice(runtime).profile(SELF, qr=True)
    context.clock.install()
    page, process, errors = connect(context, home)
    panel = page.locator("[data-screen=accounts]")
    dialog = page.locator("dialog[open]").last
    method = dialog.get_by_label("接入方式")
    immediate = dialog.get_by_label("核对时直接显示二维码")
    image = dialog.get_by_alt_text("本机会话配对码")
    identity = dialog.get_by_label("我允许检查")
    verify = dialog.get_by_role("button", name="核对身份", exact=True)
    scope = dialog.get_by_label("接收范围")
    account = panel.locator(".account-card").filter(has_text="测试设备-A")
    page.set_default_timeout(14000)

    def embedded():
        expect(method).to_have_value("whatsmeow")
        expect(dialog.get_by_label("本机端口")).to_have_count(0)
        expect(dialog.get_by_label("访问密钥")).to_have_count(0)
        expect(dialog.get_by_label("会话名称")).to_have_count(0)
        expect(dialog.get_by_text("使用本机 WAHA", exact=True)).not_to_be_visible()
        expect(dialog).not_to_contain_text("Docker")
        expect(verify).to_be_disabled()

    try:
        page.locator("input[name=password]").fill(PASSWORD)
        click("解锁并进入", page)
        click("更多模块", page)
        page.locator("[data-launch=accounts]").click()
        click("检查本机配置", account)
        expect(account.get_by_role("status")).to_contain_text("设备登录")
        expect(dialog).not_to_be_visible()
        click("设备登录", account)
        expect(method).to_have_value("device")
        expect(immediate).to_have_count(0)
        expect(dialog.get_by_role("button", name="清除本机配对")).to_be_visible()
        scope.select_option("single")
        dialog.get_by_label("指定联系人号码").fill(CONTACT)
        dialog.get_by_label("本次允许媒体附件").check()
        identity.check()
        method.select_option("whatsmeow")
        embedded()
        expect(dialog).to_contain_text("通过电脑网络连接 WhatsApp")
        expect(scope).to_have_value("single")
        expect(dialog.get_by_label("指定联系人号码")).to_have_value(CONTACT)
        expect(dialog.get_by_label("本次允许媒体附件")).to_have_count(0)
        expect(dialog.get_by_role("button", name="清除本机配对")).to_have_count(0)
        expect(identity).not_to_be_checked()
        expect(dialog.get_by_label("本人登录号码")).to_have_value(SELF)
        scope.select_option("all")
        expect(immediate).not_to_be_checked()
        immediate.check()
        expect(verify).to_be_disabled()
        identity.check()
        verify.click()
        expect(image).to_be_visible()
        # Rotate to a second synthetic PNG after part of the original display
        # grant. A replacement must not restart the 30-second consent timer.
        rotated = page.evaluate("""() => {
            const canvas = document.createElement('canvas')
            canvas.width = canvas.height = 160
            canvas.getContext('2d').fillRect(0, 0, 160, 160)
            return canvas.toDataURL()
        }""")
        assert image.get_attribute("src") != rotated
        context.clock.fast_forward(17000)
        device.emit("qr", image=rotated.split(",")[1])
        expect(image).to_have_attribute("src", rotated, timeout=5000)
        context.clock.fast_forward(14000)
        expect(image).to_have_count(0, timeout=4000)
        expect(dialog).to_contain_text("配对码已隐藏")
        click("重新核对", dialog)
        immediate.check()
        identity.check()
        verify.click()
        expect(image).to_be_visible()
        page.evaluate("window.dispatchEvent(new Event('blur'))")
        expect(dialog.get_by_alt_text("本机会话配对码")).to_have_count(0)
        expect(dialog).to_contain_text("配对码已隐藏")
        click("重新核对", dialog)
        expect(immediate).not_to_be_checked()
        expect(identity).not_to_be_checked()
        identity.check()
        verify.click()
        expect(dialog.get_by_role("button", name="显示配对码")).to_be_disabled()
        dialog.get_by_label("我确认这是自己的本机会话").check()
        click("显示配对码", dialog)
        expect(image).to_be_visible()
        device.emit("reconnecting")
        expect(image).to_have_count(0, timeout=5000)
        device.emit("qr", image=rotated.split(",")[1])
        expect(image).to_have_attribute("src", rotated, timeout=5000)
        device.emit("paired")
        expect(image).to_have_count(0, timeout=5000)
        assert not device.commands("sync-settings")
        device.emit("online")
        expect(dialog).to_contain_text(SELF)
        expect(dialog).to_contain_text("内置备用 · Whatsmeow")
        expect(dialog.get_by_label("允许逐条发送")).not_to_be_checked()
        expect(dialog.get_by_label("自动采集会话头像")).to_have_count(0)
        expect(dialog.get_by_role("button", name="开始接收")).to_be_disabled()
        assert not device.commands("sync-settings")
        dialog.get_by_label("我确认这是助理 A").check()
        click("开始接收", dialog)
        current = panel.locator(".device-row").filter(has_text="助理 A")
        expect(current).to_contain_text("内置备用 · Whatsmeow")
        expect(current).to_contain_text("仅接收")
        settings, = until(lambda: device.commands("sync-settings"))
        assert settings["includeArchived"] and not settings["historyMedia"]
        device.emit("archive-ready")
        device.emit("private-batch", texts=[dict(phone=CONTACT, key="HX", body="备用旧消息",
                                                outgoing=False, at=int(time()) - 180, archived=True)])
        switch = page.locator(".page-switch select")
        switch.select_option("chat")
        page.locator(".live-mode").get_by_text("四栏总览", exact=True).click()
        column = page.locator(".live-column[data-role=assistant]")
        expect(column).to_contain_text("备用旧消息")
        expect(page.locator(".live-total b")).to_have_text("0")
        device.private("备用新消息")
        expect(column).to_contain_text("备用新消息")
        expect(page.locator(".live-total b")).to_have_text("1")
        assert not device.commands("send")
        switch.select_option("accounts")
        click("停止连接", current)
        expect(current).to_have_count(0)
        click("设备登录", account)
        embedded()
        click("清除本机配对", dialog)
        expect(dialog).to_contain_text("内置备用 · Whatsmeow")
        click("确认清除本机配对", dialog)
        expect(dialog.get_by_role("button", name="清除本机配对")).to_have_count(0)
        embedded()
        method.select_option("device")
        expect(dialog.get_by_role("button", name="清除本机配对")).to_be_visible()
        expect(identity).not_to_be_checked()
        page.keyboard.press("Escape")
        with workspace(home) as inspect:
            assert inspect("device.info", **access, engine="baileys")["remembered"]
            assert not inspect("device.info", **access, engine="whatsmeow")["remembered"]

        # Returning from a saved external setup must respect the explicit engine,
        # even when another local engine still has a valid pairing.
        click("设备登录", account)
        dialog.get_by_text("高级选项", exact=True).click()
        click("使用本机 WAHA", dialog)
        click("确认切换到本机 WAHA", dialog)
        expect(method).to_have_value("waha")
        expect(immediate).to_have_count(0)
        dialog.get_by_label("访问密钥").fill("unused")
        identity.check()
        method.select_option("whatsmeow")
        click("确认切换到内置备用 · Whatsmeow", dialog)
        embedded()
        expect(identity).not_to_be_checked()
        expect(dialog.get_by_role("button", name="清除本机配对")).to_have_count(0)
        page.keyboard.press("Escape")

        # Hold a real rotated image in the desktop reply queue, then switch
        # accounts. The delayed result must not appear in the new dialog.
        old = Fixture(runtime).profile(SUPPORT, qr=True)
        click("连接群聊", panel.locator(".account-card").filter(has_text="测试设备-S"))
        click("手动设置（可选）", dialog)
        dialog.get_by_label("本人登录号码").fill(SUPPORT)
        immediate.check()
        identity.check()
        verify.click()
        expect(image).to_be_visible()
        page.evaluate("""() => {
            const dispatch = window.dispatch
            window.dispatch = async request => {
                const reply = await dispatch(request)
                if (request.action === 'device.poll' && reply.result?.image) {
                    window.dispatch = dispatch
                    await new Promise(resolve => { window.releaseOldQR = resolve })
                }
                return reply
            }
        }""")
        old.emit("qr", image=rotated.split(",")[1])
        until(lambda: page.evaluate("() => !!window.releaseOldQR"))
        page.keyboard.press("Escape")
        expect(image).to_have_count(0)
        click("连接群聊", panel.locator(".account-card").filter(has_text="测试设备-V"))
        click("手动设置（可选）", dialog)
        expect(immediate).not_to_be_checked()
        page.evaluate("""async () => {
            window.releaseOldQR()
            await new Promise(requestAnimationFrame)
        }""")
        expect(image).to_have_count(0)
        expect(identity).not_to_be_checked()
        page.keyboard.press("Escape")

        for code, number in (("S", SUPPORT), ("V", VIP)):
            seat = Fixture(runtime).profile(number, qr=True)
            click("连接群聊", panel.locator(".account-card").filter(has_text="测试设备-" + code))
            expect(method).to_have_value("device")
            click("手动设置（可选）", dialog)
            if code == "V":
                immediate.check()
                method.select_option("whatsmeow")
                embedded()
            expect(immediate).not_to_be_checked()
            dialog.get_by_label("本人登录号码").fill(number)
            expect(scope).to_have_count(0)
            immediate.check()
            identity.check()
            verify.click()
            expect(dialog.get_by_alt_text("本机会话配对码")).to_be_visible()
            seat.emit("online")
            expect(dialog.get_by_role("button", name="读取群目录")).to_be_disabled()
            assert not seat.commands("groups-refresh")
            page.keyboard.press("Escape")

        monitor = Fixture(runtime).profile(MONITOR, qr=True)
        monitor_row = panel.locator(".account-card").filter(has=page.get_by_role("button", name="同步群组", exact=True))
        expect(monitor_row).to_contain_text("未启动后台同步")
        click("检查本机配置", monitor_row)
        expect(monitor_row.get_by_role("status")).to_contain_text("本机配置正常")
        expect(monitor_row.get_by_role("status")).to_contain_text("同步群组")
        expect(page.get_by_text("本机配置通过检查，未连接外网", exact=True)).to_have_count(0)
        expect(dialog).not_to_be_visible()
        assert not monitor.commands("groups-refresh")
        click("同步群组", panel)
        dialog.get_by_label("允许本次连接批量").check()
        dialog.get_by_label("我同意核对").check()
        method.select_option("whatsmeow")
        embedded()
        expect(dialog.get_by_label("我同意核对")).not_to_be_checked()
        expect(dialog.get_by_label("允许本次连接批量")).not_to_be_checked()
        dialog.get_by_label("专用号登录号码").fill(MONITOR)
        expect(immediate).not_to_be_checked()
        immediate.check()
        expect(verify).to_be_disabled()
        dialog.get_by_label("我同意核对").check()
        verify.click()
        expect(dialog.get_by_alt_text("专用号配对码")).to_be_visible()
        monitor.emit("online")
        expect(dialog).to_contain_text(MONITOR)
        expect(dialog.get_by_label("同步范围")).to_have_value("headers")
        expect(dialog.get_by_label("我已核实")).not_to_be_checked()
        assert not monitor.commands("groups-refresh")
        # Closing between the QR scan and scope confirmation leaves a pairing
        # without an identity row. Recheck the original number, without a QR.
        page.keyboard.press("Escape")
        expect(dialog).not_to_be_visible()
        page.locator("button.grp-monitor").click()
        method.select_option("whatsmeow")
        expect(dialog).to_contain_text("上次扫码的专用号")
        dialog.get_by_label("专用号登录号码").fill(MONITOR)
        dialog.get_by_label("我同意核对").check()
        verify.click()
        expect(dialog.get_by_label("同步范围")).to_have_value("headers")
        expect(dialog.get_by_alt_text("专用号配对码")).to_have_count(0)
        assert not monitor.commands("groups-refresh")
        dialog.get_by_label("同步频率").select_option("0")
        dialog.get_by_label("我已核实").check()
        click("开始同步", dialog)
        expect(dialog).to_contain_text("本轮同步完成")
        assert monitor.commands("groups-refresh") and not monitor.commands("watch-groups")
        click("重新核对", dialog)
        embedded()
        click("清除本机配对", dialog)
        click("确认清除", dialog)
        embedded()
        with workspace(home) as inspect:
            assert not inspect("groupSync.info", **GRANT, engine="whatsmeow")["remembered"]
        assert not errors, errors
    except Exception:
        print(page.locator("body").inner_text()[-700:], errors)
        raise
    finally:
        page.close()
        process.stdin.close()
        process.wait(timeout=15)


def resume_native(home, runtime):
    """Only the last verified engine may consume the encrypted restore plan."""
    with workspace(home, create=True) as call:
        bind(call, "A", "assistant")
        call("assistant.authorize", account="A", archive=True)
        settings = dict(scope="all", includeArchived=True)
        for engine in ("baileys", "whatsmeow"):
            device = HistoryDevice(runtime).profile(SELF)
            ticket = call("device.probe", **grant(call), **settings, me=SELF, consent=True, engine=engine)["ticket"]
            assert poll(call, ticket)["phase"] == "ready"
            call("device.start", ticket=ticket, **settings, confirm=True, background=True, resume=True, send=True)
            until(lambda: device.commands("sync-settings"))
            if engine == "baileys":
                call("device.stop", ticket=ticket)
    with workspace(home) as call:
        access = grant(call)
        assert call("device.info", **access)["engine"] == "whatsmeow"
        # Forgetting the other engine must not erase the active engine's grant.
        call("device.forget", **access, engine="baileys", confirm=True)
        assert not call("device.info", **access, engine="baileys")["remembered"]
        assert call("device.info", **access, engine="whatsmeow")["remembered"]
        HistoryDevice(runtime).profile(SELF)
        assert call("device.resume", **access)["started"]
        row, = wait(lambda: call("device.list")["rows"], lambda rows: rows and rows[0]["phase"] == "online")
        assert row["engine"] == "whatsmeow" and row["autoResume"] and not row["send"]
        call("device.stop", ticket=row["ticket"])
        call("device.forget", **access, engine="whatsmeow", confirm=True)
        assert not call("device.resume", **access)["started"]


if __name__ == "__main__":
    expect.set_options(timeout=15000)
    with temporary_device(FAKE, native=NATIVE) as runtime, TemporaryDirectory() as home, sync_playwright() as pw:
        browser = pw.chromium.launch(executable_path=which("chromium"))
        check(browser.new_context(offline=True, viewport=dict(width=1360, height=880)), home, runtime)
        browser.close()
        with TemporaryDirectory() as restore:
            resume_native(restore, runtime)
    print("PASS native QR, explicit permissions, history, live messages, badges, seats and monitor pairing isolation")
