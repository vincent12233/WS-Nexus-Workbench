"""Filter the home queue without entering a conversation or consuming unread messages."""
from shutil import which
from tempfile import TemporaryDirectory

from playwright.sync_api import expect, sync_playwright

from capture import PASSWORD, workspace
from desktop import connect, shots
from live_inbox import record
from seat_history import room


def seed(home):
    with workspace(home, create=True) as call:
        # Use the workspace's own clock for both queues and trend dates.
        call("customers.save", name="趋势样例", phone="+12025550183")
        for role, code, count in (("vip", "V", 4), ("support", "S", 1)):
            target = room(call, role, code, "同名咨询群")
            for index in range(count):
                page = record(call, target, "测试成员", f"{code} 咨询 {index + 1}")
                call("assistant.groupReplies", op="mark", role=role, account=code, id=target["id"],
                     messageId=page["messages"][-1]["id"], generation=page["generation"], version=0)
        unread = call("chat.unread")
        assert unread["support"] == 1 and unread["vip"] == 4
        return unread


def check(browser, home):
    unread = seed(home)
    context = browser.new_context(offline=True, timezone_id="UTC", viewport={"width": 1440, "height": 900})
    page, process, errors = connect(context, home)
    try:
        page.locator("input[name=password]").fill(PASSWORD)
        page.get_by_role("button", name="解锁并进入", exact=True).click()
        overview = page.locator(".overview")
        rows = overview.locator(".waiting-row")
        picker = overview.get_by_label("筛选待回复账号")
        expect(overview.locator(".waiting-total b")).to_have_text("5")
        expect(rows).to_have_count(4)
        expect(rows.filter(has_text="V 咨询")).to_have_count(4)

        # The support task is outside the four-row preview. Filtering only the
        # displayed rows would produce an empty list instead of this message.
        picker.select_option("support:S")
        expect(rows).to_have_count(1)
        expect(rows.first).to_contain_text("S 咨询 1")
        expect(overview.locator(".waiting-total b")).to_have_text("5")
        expect(page.locator('.screen[data-screen="chat"]:visible')).to_have_count(0)
        if shots:
            page.screenshot(path=shots / "overview-filtered.png")
        overview.get_by_role("button", name="查看全部账号", exact=True).click()
        expect(picker).to_have_value("")
        expect(rows.filter(has_text="V 咨询")).to_have_count(4)
        expect(page.locator('.screen[data-screen="chat"]:visible')).to_have_count(0)

        trend = overview.get_by_role("region", name="客户趋势")
        legend = trend.get_by_role("group", name="切换趋势指标")
        created = legend.get_by_role("button", name="新建档案")
        enriched = legend.get_by_role("button", name="确认补档")
        lines = trend.locator(".chart svg path[stroke]")
        expect(lines).to_have_count(2)
        expect(created.locator("b")).to_have_text("1")
        created.click()
        expect(created).to_have_attribute("aria-pressed", "false")
        expect(enriched).to_have_attribute("aria-pressed", "true")
        expect(lines).to_have_count(1)
        trend.get_by_label("趋势时段").select_option("7")
        expect(trend.locator(".chart-hits button")).to_have_count(7)
        expect(lines).to_have_count(1)
        # The remaining series has zero activity. Its axis still has a valid scale.
        expect(trend.locator(".gridline span")).to_have_text(["0", "1", "2", "3"])
        enriched.click()
        expect(created).to_have_attribute("aria-pressed", "true")
        expect(enriched).to_have_attribute("aria-pressed", "false")
        enriched.click()
        expect(lines).to_have_count(2)
        expect(overview).to_be_visible()
        assert not errors, errors
    finally:
        context.close()
        process.stdin.close()
        process.wait(timeout=15)
    with workspace(home) as call:
        assert call("chat.unread") == unread
        assert call("assistant.groupReplies", limit=0)["open"] == 5


if __name__ == "__main__":
    expect.set_options(timeout=15000)
    with TemporaryDirectory() as home, sync_playwright() as pw:
        browser = pw.chromium.launch(executable_path=which("chromium"))
        check(browser, home)
        browser.close()
    print("PASS overview queue scope, reset, unread preservation and independent trend series")
