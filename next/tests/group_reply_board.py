"""One queue across support and VIP. Opening a task never reads the live tail."""
from datetime import datetime, timedelta
from shutil import which
from tempfile import TemporaryDirectory

from playwright.sync_api import expect, sync_playwright

from capture import PASSWORD, workspace
from desktop import connect, shots
from live_inbox import record
from seat_history import room


def seed(home):
    with workspace(home, create=True) as call:
        for role, code, name in (("support", "S", "客户服务一群"), ("vip", "V", "会员答疑群")):
            target = room(call, role, code, name)
            for sender, text in (("Meera", "周末也能办理吗？"), ("Sana", "请发一下报名链接")):
                page = record(call, target, sender, text)
                call("assistant.groupReplies", op="mark", role=role, account=code, id=target["id"],
                     messageId=page["messages"][-1]["id"], generation=page["generation"], version=0)
            record(call, target, "Ravi", "普通群聊不进入队列")
        return call("chat.unread")


def check(browser, home):
    unread = seed(home)
    ctx = browser.new_context(offline=True, viewport={"width": 1440, "height": 900})
    page, process, errors = connect(ctx, home)
    page.set_default_timeout(10000)

    def click(label, area=page):
        area.get_by_role("button", name=label, exact=True).click()

    try:
        page.locator("input[name=password]").fill(PASSWORD)
        click("解锁并进入")
        page.locator(".page-switch select").select_option("chat")
        # The toolbar counts all channels even while the inbox is scoped to assistants.
        expect(page.locator(".unified-list")).to_be_visible()
        total = page.locator(".live-waiting")
        expect(total).to_contain_text("待回复 4", timeout=10000)
        total.click()
        expect(page.locator(".live-mode").get_by_text("四栏总览", exact=True)).to_have_attribute("aria-pressed", "true")
        support = page.locator('.live-column[data-role="support"]')
        vip = page.locator('.live-column[data-role="vip"]')
        for column in (support, vip):
            expect(column.locator(".live-row")).to_have_count(2)
            expect(column).not_to_contain_text("普通群聊不进入队列")
        expect(page.locator(".live-total b")).to_have_text("6")
        if shots:
            page.screenshot(path=shots / "group-waiting.png")
        select = support.get_by_label("客服群聊待回复筛选")
        select.select_option("mention")
        expect(support.locator(".live-row")).to_have_count(0)
        select.select_option("manual")
        support.locator(".live-row").filter(has_text="报名链接").click()
        source = page.locator(".message.chat-anchor")
        expect(source).to_contain_text("报名链接")
        expect(page.locator(".live-total b")).to_have_text("6")
        click("认领", source)
        dialog = page.get_by_role("dialog", name="认领群消息")
        dialog.get_by_label("负责人", exact=True).fill("小陈")
        click("保存负责人", dialog)
        expect(source).to_contain_text("小陈")
        click("转交", source)
        dialog = page.get_by_role("dialog", name="转交群消息")
        dialog.get_by_label("负责人", exact=True).fill("小林")
        click("保存负责人", dialog)
        expect(source).to_contain_text("小林")
        if shots:
            page.screenshot(path=shots / "group-source.png")
        click("处理完成", source)
        expect(source).to_contain_text("恢复待回复")
        expect(total).to_contain_text("待回复 3", timeout=10000)
        click("四栏总览")
        select.select_option("done")
        expect(support.locator(".live-row")).to_have_count(1)
        support.locator(".live-row").filter(has_text="小林").click()
        click("恢复待回复", source)
        expect(source).to_contain_text("处理完成")
        other = page.locator(".message").filter(has_text="普通群聊不进入队列")
        click("标记待回复", other)
        expect(total).to_contain_text("待回复 5", timeout=10000)
        click("切换到VIP 群聊")
        expect(page.locator(".chat-seats .message")).to_have_count(0)
        total.click()
        expect(vip.locator(".live-row")).to_have_count(2)
        expect(support.locator(".live-row")).to_have_count(3)
        vip.locator(".live-row").filter(has_text="周末").click()
        expect(source).to_contain_text("周末")
        expect(source).not_to_contain_text("小林")
        expect(page.locator(".live-total b")).to_have_text("6")
        assert not errors, errors
    finally:
        ctx.close()
        process.stdin.close()
        process.wait(timeout=10)
    with workspace(home) as call:
        assert call("chat.unread") == unread
        rows = call("assistant.groupReplies")["rows"]
        assert len(rows) == 5 and sum(x["owner"] == "小林" for x in rows) == 1


def historical(browser, home):
    with workspace(home, create=True) as call:
        target = room(call, "vip", "VIP1", "会员咨询")
        stamp = (datetime.now() - timedelta(hours=26)).strftime("%Y-%m-%d %H:%M")
        source = dict(**target, source="c" * 64, order="dmy", self="本人",
                      rows=[dict(stamp=stamp, sender="Asha", body="昨天的问题还没有解决"),
                            dict(stamp=stamp, sender="本人", body="收到"), dict(stamp=stamp, sender="Sana", body="谢谢")])
        preview = call("assistant.seatHistory", **source, op="preview")
        call("assistant.seatHistory", **source, op="save", token=preview["token"], confirm=True)
        saved = call("assistant.room", **target)
        call("assistant.groupReplies", **target, op="mark", messageId=saved["messages"][0]["id"],
             generation=saved["generation"], version=0)
        for i in range(52):
            call("assistant.room", **target, op="record", sender="Sana", text=f"新消息 {i}", receiptOnly=True)
        unread = call("chat.unread")
    ctx = browser.new_context(offline=True, viewport={"width": 1280, "height": 800})
    page, process, errors = connect(ctx, home)
    try:
        page.locator("input[name=password]").fill(PASSWORD)
        page.get_by_role("button", name="解锁并进入").click()
        page.locator(".sidebar [data-page=home]").click()
        task = page.locator(".overview .waiting-row").filter(has_text="昨天的问题")
        expect(task).to_contain_text("紧急", timeout=12000)
        task.click()
        expect(page.locator(".message.chat-anchor")).to_contain_text("昨天的问题")
        expect(page.locator(".live-total b")).to_have_text("52")
        page.locator(".live-waiting").click()
        vip = page.locator('.live-column[data-role="vip"]')
        vip.get_by_role("button", name="超时 1", exact=True).click()
        expect(vip.locator(".live-row")).to_contain_text("1 天")
        page.set_viewport_size({"width": 820, "height": 720})
        assert vip.locator(".live-filter").evaluate("el=>el.scrollWidth<=el.clientWidth+1")
        vip.locator(".live-row").click()
        expect(page.locator(".message.chat-anchor")).to_contain_text("昨天的问题")
        expect(page.locator(".live-total b")).to_have_text("52")
        assert not errors, errors
    finally:
        ctx.close()
        process.stdin.close()
        process.wait(timeout=10)
    with workspace(home) as call:
        assert call("chat.unread") == unread


if __name__ == "__main__":
    with TemporaryDirectory() as temp, sync_playwright() as pw:
        browser = pw.chromium.launch(executable_path=which("chromium"))
        check(browser, temp)
        with TemporaryDirectory() as second:
            historical(browser, second)
    print("PASS group queue, per-message ownership, reopen, isolation and no implicit reading")
