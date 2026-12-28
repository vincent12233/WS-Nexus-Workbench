"""The sync center must show offline accounts without opening a chat or marking it read."""
from shutil import which
from tempfile import TemporaryDirectory

from playwright.sync_api import expect, sync_playwright

from capture import PASSWORD, workspace
from desktop import connect
from direct_groups import bind
from live_inbox import record
from seat_history import room


def check(browser, home):
    with workspace(home, create=True) as call:
        bind(call, "A", "assistant")
        bind(call, "", "monitor")
        support = room(call, "support", "S")
        room(call, "vip", "V")
        record(call, support, "Neha", "unread before inspection")
        unread = call("chat.unread")
        assert unread["support"] == 1, unread
    ctx = browser.new_context(offline=True, viewport={"width": 1440, "height": 900})
    page, process, errors = connect(ctx, home)
    try:
        page.locator("input[name=password]").fill(PASSWORD)
        page.get_by_role("button", name="解锁并进入").click()
        page.locator(".page-switch select").select_option("chat")
        page.get_by_role("button", name="消息同步中心", exact=True).click(timeout=7000)
        dialog = page.get_by_role("dialog", name="消息同步中心")
        expect(dialog).to_be_visible()
        expect(dialog.locator("[data-sync-account]")).to_have_count(3)
        expect(dialog).not_to_contain_text("unread before inspection")
        expect(dialog).to_contain_text("0 个接收就绪")
        dialog.get_by_role("button", name="接收排查", exact=True).click()
        expect(dialog.locator("[data-sync-account]")).to_have_count(3)
        dialog.get_by_role("button", name="已读待查", exact=True).click()
        expect(dialog).to_contain_text("暂无需要核查的已读回传")
        dialog.get_by_role("button", name="生成售后报告", exact=True).click()
        preview = page.get_by_role("dialog", name="售后报告预览")
        expect(preview.get_by_role("button", name="保存报告")).to_be_enabled()
        expect(preview).to_contain_text("主资料库")
        expect(preview).not_to_contain_text("unread before inspection")
        preview.get_by_role("button", name="返回", exact=True).click()
        expect(dialog.get_by_role("button", name="已读待查", exact=True)).to_have_attribute("aria-pressed", "true")
        dialog.get_by_role("button", name="VIP 群聊", exact=True).click()
        expect(dialog.locator("[data-sync-account]")).to_have_count(1)
        expect(dialog.locator('[data-sync-account="V"]')).to_contain_text("未连接")
        page.set_viewport_size({"width": 460, "height": 720})
        assert dialog.evaluate("el=>el.scrollWidth<=el.clientWidth+1")
        dialog.get_by_role("button", name="关闭", exact=True).click()
        expect(page.locator(".live-total b")).to_have_text("1")
        expect(page.locator(".unified-list")).to_be_visible()
        expect(page.locator(".chat-center")).to_have_count(0)
        assert not errors, errors
    finally:
        ctx.close()
        process.stdin.close()
        process.wait(timeout=10)
    with workspace(home) as call:
        assert call("chat.unread") == unread


if __name__ == "__main__":
    with TemporaryDirectory() as temp, sync_playwright() as pw:
        check(pw.chromium.launch(executable_path=which("chromium")), temp)
    print("PASS sync center scope, mobile layout and unread isolation")
