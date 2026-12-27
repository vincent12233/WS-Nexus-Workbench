"""Connect from the four columns, without WebView or a real phone."""
from shutil import which
from tempfile import TemporaryDirectory
from time import time

from playwright.sync_api import expect, sync_playwright

from capture import PASSWORD, workspace
from desktop import connect
from device import CONTACT, SELF, grant, jid, server
from direct_groups import bind
from waha_gows import LID, row


def check(browser, home, mock):
    with workspace(home, create=True) as call:
        call("maintenance.account", operation="bind", code="A", role="assistant",
             binding="主助理", scope="all", transport="device")
        bind(call, "T", "third")
        bind(call, "V", "vip")
        bind(call, "S", "support")
        original = grant(call)
    mock.details = {"engine": {"engine": "GOWS"}}
    mock.resolve = lambda key: dict(lid=LID, pn=jid(CONTACT))
    mock.chats = [dict(id=LID)]
    mock.messages = {LID: [row("HISTORY")]}
    page, process, errors = connect(browser.new_context(offline=True, viewport={"width": 1380, "height": 890}), home)
    page.set_default_timeout(12000)
    dialog = page.locator("dialog[open]").last

    def click(name, parent=dialog):
        parent.get_by_role("button", name=name, exact=True).click()

    try:
        page.locator("input[name=password]").fill(PASSWORD)
        click("解锁并进入", page)
        page.locator("nav [data-page=chat]").click()
        page.locator(".live-mode").get_by_text("四栏总览", exact=True).click()
        click("关联设备", page)
        expect(dialog.locator("[data-connect-account]")).to_have_count(4)
        dialog.locator("[data-connect-account=S]").click()
        method = dialog.get_by_role("combobox", name="接入方式", exact=True)
        expect(method).to_have_value("device")
        dialog.get_by_text("高级选项", exact=True).click()
        click("使用本机 WAHA")
        expect(dialog.get_by_label("本机端口")).to_have_value("3000")
        expect(dialog.get_by_label("会话名称")).to_have_value("ws-support-S")
        page.keyboard.press("Escape")
        click("关联设备", page)
        dialog.locator("[data-connect-account=A]").click()
        click("检查助理授权")
        expect(dialog.get_by_label("授权账号")).to_have_value("A")
        expect(dialog.get_by_label("授权账号").locator("option")).to_have_count(1)
        archive = dialog.get_by_label("允许导入一对一聊天记录")
        expect(archive).not_to_be_checked()
        archive.check()
        click("保存设置")
        # Saving a grant stays in the four columns. It does not connect or change transport.
        expect(page.get_by_role("dialog", name="接收私聊 · A")).to_be_visible()
        expect(method).to_have_value("device")
        assert not mock.requests
        dialog.get_by_text("高级选项", exact=True).click()
        click("使用本机 WAHA")
        click("取消操作")
        expect(method).to_have_value("device")
        assert not mock.requests
        dialog.get_by_text("高级选项", exact=True).click()
        click("使用本机 WAHA")
        click("确认切换到本机 WAHA")
        expect(method).to_have_value("waha")
        expect(dialog.get_by_label("我允许检查")).not_to_be_checked()
        expect(dialog.get_by_label("会话名称")).to_have_value("ws-assistant-A")
        dialog.get_by_label("本机端口").fill(str(mock.port))
        dialog.get_by_label("会话名称").fill("default")
        dialog.get_by_label("访问密钥").fill("test")
        dialog.get_by_label("我允许检查").check()
        click("核对身份")
        expect(dialog).to_contain_text(SELF)
        expect(dialog).to_contain_text("GOWS")
        expect(dialog.get_by_label("保持在线连接")).to_be_checked()
        expect(dialog.get_by_label("接收范围")).to_have_value("all")
        expect(dialog.get_by_role("button", name="开始接收")).to_be_disabled()
        assert not mock.pages
        dialog.get_by_label("我确认这是助理 A").check()
        click("开始接收")
        expect(page.locator(".live-column[data-role=assistant]")).to_contain_text("HISTORY")
        expect(page.locator(".live-column[data-role=third]")).not_to_contain_text("HISTORY")
        # The service supplies history without a per-message unread signal.
        # Old history stays silent. A new message on the next poll increments once.
        expect(page.locator(".live-total b")).to_have_text("0")
        page.wait_for_timeout(1100)
        mock.messages[LID].insert(0, dict(row("LIVE"), timestamp=int(time())))
        expect(page.locator(".live-column[data-role=assistant]")).to_contain_text("LIVE", timeout=30000)
        expect(page.locator(".live-total b")).to_have_text("1")
        with workspace(home) as call:
            current = grant(call)
            assert current["generation"] == original["generation"] and current["revision"] > original["revision"]
            assert call("chat.unread")["assistant"] == 1
            assert call("workspace.snapshot")["customerCount"] == 0
        assert not errors, errors
    finally:
        page.close()
        process.stdin.close()
        process.wait(timeout=15)


if __name__ == "__main__":
    expect.set_options(timeout=15000)
    with TemporaryDirectory() as home, server() as mock, sync_playwright() as pw:
        browser = pw.chromium.launch(executable_path=which("chromium"))
        check(browser, home, mock)
        browser.close()
    print("PASS inbox transports, no implicit grant, local GOWS identity, inbox routing and badge")
