"""Explicit monitor session startup, QR approval and roster scope on a loopback double."""
from shutil import which
from tempfile import TemporaryDirectory
from time import monotonic, sleep

from playwright.sync_api import expect, sync_playwright

from capture import PASSWORD, workspace
from desktop import connect
from device import SELF, SESSION, account, rejected, server
from device_control import SessionHandler
from device_direct import temporary_device
from direct_groups import FAKE
from group_sync import GRANT


class MonitorSession(SessionHandler):
    def do_GET(self):
        if not self.path.startswith("/api/default/groups?"):
            return super().do_GET()
        self.server.requests.append(self.path)
        assert self.headers["X-Api-Key"] == "test" and self.server.status == "WORKING"
        assert "exclude=participants" in self.path
        self.send_response(200)
        self.send_header("Content-Length", "2")
        self.end_headers()
        self.wfile.write(b"[]")


def setup(call, mock, mode):
    mock.RequestHandlerClass = MonitorSession
    mock.status, mock.posts, mock.post_status = "MISSING", [], 204
    mock.details = {"engine": {"engine": "GOWS"}}
    call("maintenance.account", operation="bind", role="monitor", scope="all", code="",
         binding="专用监控", transport=mode)


def check_api(home, mock):
    with workspace(home, create=True) as call:
        setup(call, mock, "waha")
        config = dict(source="default", port=mock.port, secret="test", consent=True)

        def poll(ticket):
            deadline = monotonic()+8
            while monotonic() < deadline:
                state = call("groupSync.poll", ticket=ticket)
                if state["phase"] not in ("checking", "loadingCode"):
                    return state
                sleep(.02)
            raise AssertionError(state)

        def inspect():
            ticket = call("groupSync.probe", **GRANT, **config)["ticket"]
            assert poll(ticket)["status"] == mock.status
            return ticket

        def control(ticket, op, confirm=True):
            call("groupSync.control", ticket=ticket, operation=op, confirm=confirm)
            return poll(ticket)

        for op in ("stop", "restart", "logout", "start"):
            rejected(lambda: control(inspect(), op), "状态")
        rejected(lambda: control(inspect(), "create", False), "确认")
        assert not mock.posts
        auth = account(call)
        ticket = inspect()
        # The monitor still holds this exact session until explicitly stopped.
        rejected(lambda: call("device.probe", **auth, **config, manage=True), "独占")
        assert control(ticket, "create")["phase"] == "pair"
        assert mock.posts == ["/api/sessions"] and not any("/auth/qr" in p for p in mock.requests)
        call("groupSync.code", ticket=ticket, confirm=False, expect_error="核对")
        assert not any("/auth/qr" in p for p in mock.requests)
        mock.status = "STOPPED"
        ticket = inspect()
        # The same name and owner do not suffice if the service was reconfigured.
        mock.details = {"engine": {"engine": "NOWEB"}, "config": {"noweb": {"store": {"enabled": False}}}}
        rejected(lambda: control(ticket, "start"), "身份")
        ticket = inspect()
        mock.details["config"]["noweb"]["store"]["enabled"] = True
        rejected(lambda: control(ticket, "start"), "身份")
        assert mock.posts == ["/api/sessions"]
        mock.details = {"engine": {"engine": "GOWS"}}
        ticket = inspect()
        state = control(ticket, "start")
        assert state["phase"] == "ready" and state["phone"] == SELF and state["engine"] == "GOWS"
        assert mock.posts == ["/api/sessions", SESSION+"/start"]
        assert not call("groupSync.info", **GRANT)["phone"]
        call("groupSync.start", ticket=ticket, confirm=True, phone=SELF, members=True, expect_error="名册")
        assert not any("/groups" in p for p in mock.requests)
        mock.status, mock.post_status = "MISSING", 503
        rejected(lambda: control(inspect(), "create"), "结果未知")
        assert mock.posts == ["/api/sessions", SESSION+"/start", "/api/sessions"]
        mock.status = "STOPPED"
        ticket = inspect()
        with workspace(home) as editor:
            editor("maintenance.account", operation="pause", code="", role="monitor", revision=1)
        rejected(lambda: control(ticket, "start"), "授权")
        assert len(mock.posts) == 3


def check_ui(home, mock, context):
    with workspace(home, create=True) as call:
        setup(call, mock, "device")
    page, process, errors = connect(context, home)
    dialog = page.locator("dialog[open]").last
    groups = page.locator(".grp:visible")

    def click(name, scope=dialog):
        scope.get_by_role("button", name=name, exact=True).click()

    def probe():
        dialog.get_by_label("访问密钥").fill("test")
        dialog.get_by_label("我同意核对").check()
        click("核对身份")

    try:
        page.locator("input[name=password]").fill(PASSWORD)
        click("解锁并进入", page)
        page.locator("nav [data-page=groups]").click()
        click("同步群组", groups)
        mode = dialog.get_by_label("接入方式")
        expect(mode).to_have_value("device")
        expect(mode.locator("option")).to_have_text(["设备直连", "内置备用 · Whatsmeow"])
        dialog.get_by_text("高级选项", exact=True).click()
        click("使用本机 WAHA")
        expect(dialog).to_contain_text("Start-WAHA.cmd")
        expect(dialog.get_by_label("本机端口")).to_have_value("3000")
        expect(dialog.get_by_label("会话名称")).to_have_value("monitor")
        dialog.get_by_label("会话名称").fill("default")
        dialog.get_by_label("本机端口").fill(str(mock.port))
        probe()
        expect(dialog.get_by_role("button", name="创建并启动")).to_be_disabled()
        assert not mock.posts
        dialog.get_by_label("我确认创建并启动").check()
        click("创建并启动")
        expect(dialog.get_by_role("button", name="显示配对码")).to_be_disabled()
        assert mock.posts == ["/api/sessions"]
        dialog.get_by_label("我确认要为此专用监控号配对").check()
        click("显示配对码")
        expect(dialog.get_by_alt_text("专用号配对码")).to_be_visible()
        mock.status = "STARTING"
        click("已扫码，核对身份")
        expect(dialog).to_contain_text("会话正在启动")
        expect(dialog.get_by_alt_text("专用号配对码")).to_have_count(0)
        mock.status = "WORKING"
        click("重新核对")
        frequency = dialog.get_by_label("同步频率")
        expect(frequency).to_have_value("15")
        expect(dialog.get_by_label("我同意在工作区")).to_be_checked()
        expect(dialog.get_by_label("同步范围")).to_have_value("headers")
        expect(dialog.get_by_label("我已核实")).not_to_be_checked()
        expect(dialog.get_by_label("我同意实时监测")).not_to_be_checked()
        dialog.get_by_label("同步范围").select_option("members")
        dialog.get_by_label("我已核实").check()
        expect(dialog.get_by_role("button", name="开始同步")).to_be_disabled()
        dialog.get_by_label("同步范围").select_option("headers")
        assert not any("/groups" in p for p in mock.requests)
        dialog.get_by_label("我已核实").check()
        click("开始同步")
        expect(dialog).to_contain_text("等待下一轮")
        click("停止同步")
        click("返回群目录")
        mock.status = "STOPPED"
        click("同步群组", groups)
        expect(mode).to_have_value("waha")
        expect(dialog.get_by_label("会话名称")).to_have_value("default")
        expect(dialog.get_by_label("本机端口")).to_have_value(str(mock.port))
        probe()
        expect(dialog.get_by_role("button", name="启动会话")).to_be_disabled()
        dialog.get_by_label("我确认启动此专用监控号会话").check()
        click("启动会话")
        expect(frequency).to_have_value("0")
        expect(dialog.get_by_role("button", name="开始同步")).to_be_disabled()
        assert mock.posts == ["/api/sessions", SESSION+"/start"]
        assert not errors, errors
    finally:
        page.close()
        process.stdin.close()
        process.wait(timeout=15)


if __name__ == "__main__":
    expect.set_options(timeout=12000)
    with TemporaryDirectory() as home, server() as mock:
        check_api(home, mock)
    with temporary_device(FAKE), TemporaryDirectory() as home, server() as mock, sync_playwright() as pw:
        browser = pw.chromium.launch(executable_path=which("chromium"))
        check_ui(home, mock, browser.new_context(offline=True, viewport=dict(width=1350, height=900)))
        browser.close()
    print("PASS monitor GOWS startup, session guards, QR and sync approvals")
