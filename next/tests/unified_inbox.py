"""Unified view, isolated seats, explicit reads, draft and navigation preservation."""
from shutil import which
from tempfile import TemporaryDirectory

from playwright.sync_api import expect, sync_playwright

from capture import PASSWORD, workspace
from desktop import connect
from live_inbox import seed, record, DAY
from seat_history import room


def check(browser, home):
    seed(home)
    with workspace(home) as call:
        call("maintenance.account", operation="bind", role="assistant", code="A2", binding="测试-A2", scope="all")
        call("assistant.authorize", account="A2", archive=True)
        call("assistant.import", account="A2", phone="0960010000", privateConfirmed=True,
             rows=[dict(stamp=f"{DAY} 07:00", body="第二助理私聊", direction="来信", external="second-assistant")])
        record(call, room(call,"third","T2","另一三方"),"客户","第二三方私聊")
        before = call("chat.unread")
        usage = call("desk.adminUsage")
        assert usage["databaseBytes"] > 0 and usage["managedBytes"] > 0
        assert {c["account"] for c in usage["channels"]} >= {"A", "S", "S2", "V", "T"}, usage
    ctx = browser.new_context(offline=True, viewport=dict(width=1440, height=900))
    page, process, errors = connect(ctx, home)
    page.set_default_timeout(12000)
    try:
        page.locator("input[name=password]").fill(PASSWORD)
        page.get_by_role("button", name="解锁并进入").click()
        chat = page.locator("nav [data-page=chat]")
        chat.click()
        feed = page.locator(".unified-list")
        rows = feed.locator(".live-row")
        center = page.locator(".chat-center")
        source = feed.get_by_label("会话来源")
        account = feed.get_by_label("收件箱账号")
        expect(source).to_have_value("assistant")
        expect(source.locator('option[value=""]')).to_have_count(0)
        expect(rows).to_have_count(8)
        expect(feed).to_contain_text("第二助理私聊")
        expect(feed).not_to_contain_text("第二三方私聊")
        expect(account.locator('option[value^="third/"]')).to_have_count(0)
        account.select_option("assistant/A2")
        expect(rows).to_have_count(1)
        expect(rows).to_contain_text("第二助理私聊")
        feed.get_by_role("searchbox").fill("第二助理")
        for _ in range(2):
            page.locator(".live-channels [data-role=third]").click()
            expect(source).to_have_value("third")
            expect(feed.get_by_role("searchbox")).to_have_value("")
            expect(rows).to_have_count(6)
            expect(feed).to_contain_text("第二三方私聊")
            expect(feed).to_contain_text("Anika Das")
            expect(feed).not_to_contain_text("第二助理私聊")
            expect(account.locator('option[value^="assistant/"]')).to_have_count(0)
        account.select_option("third/T2")
        expect(rows).to_have_count(1)
        expect(rows).to_contain_text("第二三方私聊")
        source.select_option("support")
        expect(rows).to_have_count(6)
        expect(center).to_have_count(0)
        feed.get_by_role("button", name="发送异常").click()
        dialog = page.get_by_role("dialog", name="消息同步中心")
        expect(dialog.get_by_role("button", name="发送异常")).to_have_attribute("aria-pressed", "true")
        dialog.get_by_role("button", name="关闭", exact=True).click()
        search = feed.get_by_role("searchbox")
        page.keyboard.press("Control+f")
        expect(search).to_be_focused()
        search.fill("孟买")
        search.press("Enter")
        expect(rows).to_have_count(2)
        search.press("ArrowDown")
        expect(rows.first).to_be_focused()
        expect(center).to_have_count(0)
        feed.get_by_label("收件箱账号").select_option("support/S2")
        expect(rows).to_have_count(1)
        expect(rows).to_contain_text("另一账号的会话")
        expect(center).to_have_count(0)
        with workspace(home) as call:
            assert call("chat.unread") == before
        rows.click()
        expect(center).to_contain_text("另一账号的会话")
        expect(center).not_to_contain_text("请问今天的课程")
        expect(page.locator(".room-speakers")).to_contain_text("Vikram")
        page.get_by_role("button", name="收起会话资料").click()
        expect(page.locator(".live-info")).to_have_count(0)
        page.get_by_role("button", name="展开会话资料").click()
        feed.get_by_label("收件箱账号").select_option("support/S")
        expect(center).to_have_count(0)
        expect(rows).to_contain_text("请问今天的课程")
        search.fill("")
        feed.get_by_label("会话来源").select_option("assistant")
        expect(rows).to_have_count(8)
        feed.get_by_text("未读", exact=True).click()
        expect(center).to_have_count(0)
        expect(rows.filter(has_text="Riya Shah")).to_have_count(2)
        rows.filter(has_text="Riya Shah").filter(has_text="周六下午").click()
        expect(center).to_contain_text("周六下午")
        editor = center.locator("textarea[data-chat-draft]")
        editor.fill("仅保留在当前助理的草稿")
        center.get_by_role("button", name="在工作台内浮动会话").click()
        expect(center).to_have_attribute("data-floating", "true")
        expect(editor).to_have_value("仅保留在当前助理的草稿")
        center.locator(".float-grip").press("ArrowLeft")
        center.get_by_role("button", name="停靠会话").click()
        expect(editor).to_have_value("仅保留在当前助理的草稿")
        feed.get_by_text("全部", exact=True).click()
        page.locator(".live-channels [data-role=vip]").click()
        expect(center).to_have_count(0)
        expect(rows).to_have_count(5)
        rows.first.click()
        expect(center).to_be_visible()
        expect(center).not_to_contain_text("仅保留在当前助理的草稿")
        page.locator("nav [data-page=admin]").click()
        expect(page.locator("[data-screen=admin]")).to_be_visible()
        expect(page.locator("[data-screen=admin]").get_by_label("服务器地址")).to_be_visible()
        expect(page.locator("[data-screen=admin]")).not_to_contain_text("今日消息与存储")
        chat.click()
        expect(center).to_have_count(0)
        expect(feed.get_by_label("会话来源")).to_have_value("vip")
        feed.get_by_label("会话来源").select_option("third")
        for width in (1440, 1152, 960, 720, 460):
            page.set_viewport_size(dict(width=width, height=720))
            expect(feed).to_be_visible()
            assert feed.evaluate("el=>el.scrollWidth<=el.clientWidth+1"), width
            assert page.locator(".chat-workspace").evaluate("el=>el.scrollWidth<=el.clientWidth+1"), width
        expect(center).to_have_count(0)
        assert not errors, errors
    finally:
        ctx.close()
        process.stdin.close()
        process.wait(timeout=10)


if __name__ == "__main__":
    with TemporaryDirectory() as home, sync_playwright() as pw:
        browser = pw.chromium.launch(executable_path=which("chromium"))
        check(browser, home)
        browser.close()
    print("Unified inbox, scoped selection, floating conversation and narrow layouts passed.")
