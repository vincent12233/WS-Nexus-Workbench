"""Customer and group profiles navigate the loaded page without touching checks."""
from shutil import which
from tempfile import TemporaryDirectory
from datetime import date, timedelta

from playwright.sync_api import expect, sync_playwright

from capture import PASSWORD, workspace
from desktop import connect


def check(home, context):
    with workspace(home, create=True) as call:
        group = call("groups.save", name="演练小组", externalId="demo-profiles")["id"]
        call("groups.roster", groupId=group, batch="名册", rows=[
            dict(phone=f"+1202555012{i}", name="成员"+name) for i, name in enumerate("甲乙丙")
        ])
        for person in call("customers.list")["rows"]:
            for delta, title in [(-2,"核实资料"),(3,"准备回访")]:
                call("business.task",customer=person["id"],title=title,owner="本机负责人",
                     due=(date.today()+timedelta(days=delta)).isoformat())
    page, proc, errors = connect(context, home)
    page.set_default_timeout(12000)

    def step(side, rows, field, noun):
        expect(rows).to_have_count(3)
        first = rows.first.locator(field).inner_text()
        second = rows.nth(1).locator(field).inner_text()
        mark = rows.first.get_by_role("checkbox")
        mark.check()
        previous = side.get_by_role("button", name="上一位"+noun)
        following = side.get_by_role("button", name="下一位"+noun)
        expect(previous).to_be_disabled()
        following.press("Enter")
        expect(side).to_contain_text(second)
        expect(following).to_be_focused()
        previous.click()
        expect(side).to_contain_text(first)
        expect(mark).to_be_checked()
        mark.uncheck()

    try:
        page.locator("input[name=password]").fill(PASSWORD)
        page.get_by_role("button", name="解锁并进入").click()
        page.locator("nav [data-page=customers]").click()
        clients = page.locator(".crm-board-list tbody tr")
        step(page.locator(".crm-side"), clients, ".crm-name strong", "客户")
        clients.first.locator(".crm-name").click()
        detail = page.locator(".crm-card")
        empty = detail.locator(".crm-grid").get_by_text("—", exact=True)
        toggle = detail.get_by_label("仅显示已填写的资料")
        expect(toggle).to_be_visible()
        fields = detail.locator(".crm-grid dd")
        before = fields.count()
        toggle.check()
        assert 0 < fields.count() < before
        expect(empty).to_have_count(0)
        toggle.uncheck()
        expect(fields).to_have_count(before)
        detail.get_by_role("button", name="查看待跟进任务").click()
        follow = detail.get_by_role("region", name="客户跟进")
        expect(follow.locator(".row")).to_have_count(2)
        expect(follow.locator(".row").first).to_contain_text("核实资料")
        expect(follow.locator(".row").first).to_contain_text("本机负责人")
        follow_filters = follow.get_by_role("group", name="按跟进状态筛选")
        follow_filters.get_by_role("button", name="已逾期").click()
        expect(follow.locator(".row")).to_have_count(1)
        expect(follow).not_to_contain_text("准备回访")
        follow_filters.get_by_role("button", name="全部任务").click()
        expect(follow.locator(".row")).to_have_count(2)
        page.keyboard.press("Escape")
        page.locator("nav [data-page=groups]").click()
        groups = page.locator(".grp:visible")
        rows = groups.locator(".grp-roster tbody tr")
        step(groups.locator(".grp-side"), rows, ".grp-member strong", "成员")
        missing = groups.get_by_role("button", name="筛选头像待补充的成员")
        missing.press("Enter")
        expect(groups.get_by_label("资料状态")).to_have_value("photo")
        expect(missing).to_have_attribute("aria-pressed","true")
        missing.click()
        expect(groups.get_by_label("资料状态")).to_have_value("")
        groups.get_by_label("角色筛选").select_option("member")
        groups.get_by_label("搜索成员姓名或号码").fill("成员乙")
        expect(rows).to_have_count(1)
        expect(groups.locator(".record-steps")).to_have_count(0)
        filters = groups.get_by_role("group", name="成员筛选条件")
        filters.get_by_role("button", name="移除筛选 成员", exact=True).click()
        expect(groups.get_by_label("角色筛选")).to_have_value("")
        expect(rows).to_have_count(1)
        filters.get_by_role("button", name="清除成员筛选").click()
        expect(filters).to_have_count(0)
        expect(rows).to_have_count(3)
        expect(groups.locator(".grp-heading")).to_contain_text("演练小组")
        assert not errors, errors
    finally:
        page.close()
        proc.stdin.close()
        proc.wait(timeout=15)


if __name__ == "__main__":
    expect.set_options(timeout=12000)
    with TemporaryDirectory() as home, sync_playwright() as pw:
        browser = pw.chromium.launch(executable_path=which("chromium"))
        try:
            check(home, browser.new_context(offline=True, viewport=dict(width=1600, height=960)))
        finally:
            browser.close()
    print("Profile navigation, visible fields and roster filter reset passed")
