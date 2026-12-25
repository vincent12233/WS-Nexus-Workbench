"""Connection self-check through a loopback proxy. It must not log in, send, or export identifying details."""
import os
import shutil
import socket
import threading
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

from playwright.sync_api import expect, sync_playwright

from capture import PASSWORD, workspace
from desktop import connect, shots
from device import SELF
from device_direct import temporary_device
from direct_groups import FAKE, bind
from waiting_board import start_direct


class RefusingProxy:
    """Accepts CONNECT, records the target and refuses it. Nothing is forwarded."""
    def __init__(self):
        self.targets = []
        self.socket = socket.create_server(("127.0.0.1", 0))
        self.port = self.socket.getsockname()[1]
        threading.Thread(target=self.serve, daemon=True).start()

    def serve(self):
        while True:
            try:
                client, _ = self.socket.accept()
            except OSError:
                return
            with client:
                text = client.recv(8192).decode("latin1")
                self.targets.append(text.split("\r\n")[0])
                client.sendall(b"HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\nConnection: close\r\n\r\n")

    def close(self):
        # Closing alone leaves the blocked accept() holding the port on Linux.
        self.socket.shutdown(socket.SHUT_RDWR)
        self.socket.close()


def check(context, home, runtime, proxy):
    with workspace(home, create=True) as call:
        for code, role in (("A", "assistant"), ("T", "third")):
            bind(call, code, role)
            setting, = call("assistant.settings", role=role)
            call("assistant.authorize", account=code, role=role, generation=setting["generation"], archive=True)
        call("maintenance.account", operation="bind", code="W", role="assistant", binding="测试-W", scope="all", transport="waha")
        # Pair once so that the check has a saved pairing and an identity to report.
        device, ticket = start_direct(call, runtime, "A", "assistant", SELF)
        call("device.stop", ticket=ticket)
        call("connection.start", account="W", role="assistant", generation=1, expect_error="扫码账号")
        call("connection.start", account="A", role="assistant", generation=9, expect_error="刷新")

    def pairing():
        return sorted((p.name, p.stat().st_mtime_ns) for p in Path(home).rglob("*.device-*/*"))

    before = pairing()
    page, proc, errors = connect(context, home, secure=True)
    page.set_default_timeout(20000)
    expect.set_options(timeout=20000)
    dialog = page.get_by_role("dialog")
    result = dialog.locator(".check-list>div")

    def click(name, root=None):
        (root or dialog).get_by_role("button", name=name, exact=True).click()

    def snap(name):
        if shots:
            page.wait_for_timeout(250)
            page.screenshot(path=shots / ("check-" + name + ".png"))

    def line(name):
        return result.filter(has_text=name).locator("dd")

    try:
        page.locator("input[name=password]").fill(PASSWORD)
        click("解锁并进入", page)
        page.locator('[data-page="accounts"]').click()
        rows = page.locator(".account-card")
        expect(rows.filter(has_text="测试-W").get_by_role("button", name="连接自检")).to_have_count(0)
        click("连接自检", rows.filter(has_text="测试设备-A"))
        expect(result).to_have_count(7)
        expect(line("安全长连接")).to_have_text("代理拒绝了 WhatsApp")
        expect(line("网络代理")).to_have_text("使用环境变量中的代理")
        expect(line("连接组件")).to_have_text("正常")
        expect(line("本机配对")).to_have_text("已保存")
        expect(dialog.locator(".check-list")).to_contain_text("尾号 " + SELF[-4:])
        expect(dialog.locator(".check-advice li")).to_have_count(1)
        assert proxy.targets == ["CONNECT web.whatsapp.com:443 HTTP/1.1"], proxy.targets
        snap("result")

        # The preview is the exported file, line by line.
        click("预览并导出报告")
        report = dialog.get_by_label("自检报告").inner_text()
        for private in (SELF, SELF[-4:], "测试设备", "127.0.0.1", str(proxy.port), "助理 A", home):
            assert private not in report, (private, report)
        assert "代理拒绝了 WhatsApp" in report and "账号用途：助理私聊" in report, report
        snap("report")
        with page.expect_download() as download:
            click("导出这份报告")
        assert Path(download.value.path()).read_text("utf-8-sig").strip() == report.strip()
        click("返回")

        proxy.close()
        click("重新检查")
        expect(line("安全长连接")).to_have_text("无法连接代理")
        click("关闭")

        # An account that never paired is told to scan, before any network advice.
        click("连接自检", rows.filter(has_text="测试设备-T"))
        expect(line("本机配对")).to_have_text("没有配对资料")
        expect(line("安全长连接")).to_have_text("无法连接代理")
        expect(dialog.locator(".check-advice")).to_contain_text("重新扫码")
        page.set_viewport_size({"width": 390, "height": 780})
        snap("narrow")
        assert page.evaluate("document.documentElement.scrollWidth<=innerWidth")
        click("关闭")
        assert pairing() == before
        assert not [e for e in errors if not e.startswith("blob:")], errors
    finally:
        page.close()
        proc.stdin.close()
        proc.wait(timeout=15)


if __name__ == "__main__":
    proxy = RefusingProxy()
    clean = {k: v for k, v in os.environ.items() if k.lower() not in ("https_proxy", "http_proxy", "all_proxy", "no_proxy")}
    with sync_playwright() as pw, TemporaryDirectory() as home, temporary_device(FAKE) as runtime:
        # The browser starts first, so only the Bridge sees the proxy.
        browser = pw.chromium.launch(executable_path=shutil.which("chromium"))
        with patch.dict(os.environ, {**clean, "HTTPS_PROXY": f"http://127.0.0.1:{proxy.port}"}, clear=True):
            check(browser.new_context(offline=True, accept_downloads=True, viewport={"width": 1366, "height": 824}), home, runtime, proxy)
        browser.close()
    print("PASS connection self-check, private report and unchanged pairing")
