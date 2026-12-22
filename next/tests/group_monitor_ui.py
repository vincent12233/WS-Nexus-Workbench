"""Offline first pairing, continued monitoring, reopening and explicit one-shot sync."""
from shutil import which
from tempfile import TemporaryDirectory

from playwright.sync_api import expect, sync_playwright

from capture import PASSWORD, workspace
from desktop import connect
from device_direct import temporary_device
from direct_groups import FAKE, Fixture, MONITOR


def check(context, home, runtime):
    with workspace(home, create=True):
        pass
    device = Fixture(runtime).profile(MONITOR, qr=True)
    page, process, errors = connect(context, home)
    page.set_default_timeout(12000)
    dialog = page.locator("dialog[open]")
    groups = page.locator(".grp:visible")

    def click(label, parent=dialog):
        parent.get_by_role("button", name=label, exact=True).click()

    def setup():
        expect(dialog.get_by_label("接入方式")).to_have_value("device")
        identity = dialog.get_by_label("专用号登录号码")
        if identity.is_enabled():
            identity.fill(MONITOR)
        expect(identity).to_have_value(MONITOR)
        expect(dialog.get_by_label("允许本次连接批量")).not_to_be_checked()
        dialog.get_by_label("我同意核对").check()
        click("核对身份")

    try:
        page.locator("input[name=password]").fill(PASSWORD)
        click("解锁并进入", page)
        click("更多模块", page)
        page.locator("[data-launch=accounts]").click()
        accounts = page.locator("[data-screen=accounts]")
        click("新增账号", accounts)
        dialog.get_by_label("用途").select_option("monitor")
        preference = dialog.get_by_label("接入偏好")
        expect(preference).to_have_value("device")
        dialog.get_by_label("绑定名称").fill("专用设备")
        dialog.get_by_label("授权接收范围").select_option("all")
        click("登记本机绑定")
        click("同步群组", accounts)
        setup()
        # An impatient click arrives before the synthetic phone finishes
        # linking. This must wait for identity instead of displaying a new QR.
        page.evaluate("""() => {
            const dispatch = window.dispatch
            window.dispatch = async req => {
                if (req.action==='groupSync.code' || req.action==='groupSync.check') {
                    if(req.args.confirmBackground || req.args.members || req.args.events)
                        document.documentElement.dataset.overreach='yes'
                }
                const reply = await dispatch(req)
                if (req.action === 'groupSync.check')
                    document.documentElement.dataset.monitor = reply.result?.phase || 'error'
                return reply
            }
        }""")
        dialog.get_by_label("我确认要为此专用监控号配对").check()
        click("显示配对码")
        expect(dialog.get_by_alt_text("专用号配对码")).to_be_visible()
        click("已扫码，核对身份")
        expect(page.locator("html")).to_have_attribute("data-monitor", "checking")
        assert not page.locator("html").get_attribute("data-overreach")
        expect(dialog.get_by_alt_text("专用号配对码")).to_have_count(0)
        device.emit("paired")
        device.emit("online")
        frequency = dialog.get_by_label("同步频率")
        expect(frequency).to_be_visible()
        expect(frequency).to_have_value("15")
        expect(dialog.get_by_label("同步范围")).to_have_value("headers")
        expect(dialog.get_by_label("离开页面或锁定工作区后继续同步")).to_be_checked()
        expect(dialog.get_by_label("我同意实时监测")).not_to_be_checked()
        expect(dialog.get_by_role("button", name="开始同步")).to_be_disabled()
        confirmation = dialog.get_by_label("我已核实")
        expect(confirmation).not_to_be_checked()
        expect(confirmation.locator("..")).to_contain_text("锁定")
        confirmation.check()
        click("开始同步")
        expect(dialog).to_contain_text("等待下一轮")
        click("离开并继续同步")
        expect(groups.locator(".grp-links button")).to_have_count(2)
        expect(groups.locator(".grp-monitor")).to_contain_text("在线")
        page.locator(".page-switch select").select_option("accounts")
        expect(accounts.locator(".device-row")).to_contain_text("监控号")
        page.locator(".page-switch select").select_option("groups")
        click("同步群组", groups)
        expect(dialog).to_contain_text("等待下一轮")
        click("停止同步")
        click("重新核对")
        expect(dialog).to_contain_text("本机有已保存的配对")
        setup()
        expect(frequency).to_have_value("15")
        expect(dialog.get_by_alt_text("专用号配对码")).to_have_count(0)
        confirmation.check()
        frequency.select_option("0")
        expect(confirmation).not_to_be_checked()
        expect(dialog.get_by_label("离开页面或锁定工作区后继续同步")).to_have_count(0)
        confirmation.check()
        click("开始同步")
        expect(dialog).to_contain_text("本轮同步完成")
        click("返回群目录")
        expect(groups.locator(".grp-monitor")).to_contain_text("未连接")
        assert not device.commands("watch-groups")
        assert not errors, errors
    finally:
        page.close()
        process.stdin.close()
        process.wait(timeout=15)


if __name__ == "__main__":
    expect.set_options(timeout=12000)
    with temporary_device(FAKE) as runtime, TemporaryDirectory() as home, sync_playwright() as pw:
        browser = pw.chromium.launch(executable_path=which("chromium"))
        check(browser.new_context(offline=True, viewport=dict(width=1440,height=900)), home, runtime)
        browser.close()
    print("PASS monitor pairing, continuous background connection, resume and single sync")
