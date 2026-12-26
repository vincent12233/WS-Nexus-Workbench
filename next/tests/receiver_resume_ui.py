"""Use the actual unlock and reconnect controls with synthetic paired devices."""
from shutil import which
from tempfile import TemporaryDirectory
from playwright.sync_api import expect, sync_playwright
from capture import PASSWORD, workspace
from desktop import connect
from device_archive import click
from device_direct import temporary_device, until
from direct_groups import bind, Fixture, FAKE, MONITOR
from group_sync import GRANT, wait_background
from seat_online import wait
from web_resume import start, SELF, CONTACT, HistoryDevice


def check(context,home,runtime):
    with workspace(home,create=True) as call:
        bind(call,"","monitor")
        Fixture(runtime).profile(MONITOR)
        ticket=call("groupSync.probe",**GRANT,transport="device",me=MONITOR,consent=True)["ticket"]
        wait(lambda:call("groupSync.poll",ticket=ticket),lambda row:row["phase"]=="ready")
        call("groupSync.start",ticket=ticket,phone=MONITOR,confirm=True,background=True,
             interval=15,confirmBackground=True,resume=True)
        wait_background(call,lambda s:s["rows"] and s["rows"][0]["phase"]=="waiting")
    dev=Fixture(runtime).profile(MONITOR,qr=True)
    page,process,errors=connect(context,home)
    try:
        page.set_default_timeout(18000)
        page.locator("input[name=password]").fill(PASSWORD)
        click("解锁并进入",page)
        click("更多模块",page)
        page.locator("[data-launch=accounts]").click()
        panel=page.locator("[data-screen=accounts]")
        row=panel.locator(".account-card").filter(has_text="监控号")
        expect(row).to_contain_text("未启动后台同步")
        assert not dev.commands("groups-refresh")
        page.evaluate("window.dispatchEvent(new Event('online'))")
        expect(row).to_contain_text("后台同步中")
        until(lambda:dev.commands("groups-refresh"))
        assert len(dev.commands("groups-refresh"))==1 and not dev.watch()
        click("停止连接",panel)
        expect(row).to_contain_text("未启动后台同步")
        # Explicit stop revoked background access. A manual reconnect can still
        # verify the paired phone, but may not start reading until approved.
        dev=Fixture(runtime).profile(MONITOR,qr=True)
        click("重新连接",row)
        dialog=page.locator("dialog[open]").last
        expect(dialog.get_by_label("同步范围")).to_have_value("headers")
        expect(dialog.get_by_label("下次解锁自动恢复后台同步")).to_be_checked()
        expect(dialog.get_by_alt_text("专用号配对码")).to_have_count(0)
        assert not dev.commands("groups-refresh")
        dialog.get_by_label("我已核实").check()
        click("开始同步",dialog)
        until(lambda:dev.commands("groups-refresh"))
        assert not errors, errors
    finally:
        page.close()
        process.stdin.close()
        process.wait(timeout=15)


def check_private(context,home,runtime):
    with workspace(home,create=True) as call:
        start(call,runtime,"A",SELF,False)
    dev=HistoryDevice(runtime).profile(SELF,qr=True)
    page,process,errors=connect(context,home)
    try:
        page.set_default_timeout(18000)
        page.locator("input[name=password]").fill(PASSWORD)
        click("解锁并进入",page)
        click("更多模块",page)
        page.locator("[data-launch=accounts]").click()
        row=page.locator("[data-screen=accounts] .account-card").filter(has_text="测试设备-A")
        click("重新连接",row)
        dialog=page.locator("dialog[open]").last
        expect(dialog.get_by_label("下次解锁自动恢复接收")).to_be_checked()
        expect(dialog.get_by_alt_text("本机会话配对码")).to_have_count(0)
        assert not dev.commands("sync-settings")
        dialog.get_by_label("我确认这是").check()
        click("开始接收",dialog)
        until(lambda:dev.commands("sync-settings"))
        dev.emit("archive-ready")
        dev.private("恢复后到达",key="RECOVERED")
        with workspace(home) as call:
            wait(lambda:call("assistant.pending",account="A",phone=CONTACT),lambda result:result["total"]==1)
        assert not errors,errors
    finally:
        page.close()
        process.stdin.close()
        process.wait(timeout=15)


if __name__=="__main__":
    expect.set_options(timeout=18000)
    with temporary_device(FAKE) as runtime, TemporaryDirectory() as home, sync_playwright() as pw:
        browser=pw.chromium.launch(executable_path=which("chromium"))
        check(browser.new_context(offline=True,viewport=dict(width=1540,height=900)),home,runtime)
        with TemporaryDirectory() as private_home:
            check_private(browser.new_context(offline=True,viewport=dict(width=1540,height=900)),private_home,runtime)
        browser.close()
    print("PASS offline unlock, network return, manual reconnect and private / monitor consent")
