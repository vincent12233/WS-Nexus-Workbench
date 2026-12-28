"""Cross-group decisions and departure evidence, using disposable synthetic records only."""
import csv
from shutil import which
from tempfile import TemporaryDirectory

from playwright.sync_api import expect, sync_playwright

from capture import PASSWORD, workspace
from desktop import connect

KNOWN, NEW = "+12025550151", "+12025550152"
A, B = "registration-a", "registration-b"
TITLE = "同名资料群"


def seed(call):
    first, second = [call("groups.save", name=TITLE, externalId=key)["id"] for key in (A, B)]
    people = [dict(name="登记甲", phone=KNOWN), dict(name="主动退出", phone="+12025550153"),
              dict(name="管理员移除", phone="+12025550154"), dict(name="名册缺员", phone="+12025550155")]
    call("groups.roster", groupId=first, batch="初始名册", rows=people, stamp="2025-01-01 10:00:00")
    for person, kind in zip(people[1:3], ("leave", "remove")):
        call("groups.event", groupId=first, kind=kind, source=kind, evidence="合成明确事件",
             stamp="2025-01-02 10:00:00", **person)
    call("groups.roster", groupId=first, batch="完整名册", rows=people[:1],
         stamp="2025-01-02 12:00:00", complete=True, expected=1)
    customer, = call("customers.list", q=KNOWN)["rows"]
    call("groups.event", groupId=second, source="new-group", kind="join",
         stamp="2025-01-03 10:00:00", **people[0])
    # First observation in two groups. Neither iteration order nor viewing a
    # reminder should create a customer on behalf of the operator.
    args = dict(rows=[dict(group=key, title=TITLE, name="首次导入", phone=NEW) for key in (B, A)],
                stamp="2025-01-04 10:00:00", dated=True)
    preview = call("groups.importPreview", **args)
    call("groups.import", **args, revision=preview["revision"], confirmed=True)
    assert call("customers.list", q=NEW)["total"] == 0
    assert call("groups.conflicts")["total"] == 2
    return first, second, customer["id"]


def check(context, home, call):
    first, second, customer = seed(call)
    page, proc, errors = connect(context, home)
    groups = page.locator(".grp:visible")
    rows = groups.locator(".grp-roster tbody tr")
    clients = page.locator("[data-screen=customers]")
    card = clients.locator(".crm-card")
    review = page.get_by_role("dialog", name="跨群登记核对", exact=True)
    confirm = review.get_by_role("button", name="确认唯一有效群")
    note = review.locator(".grp-conflict>p[role=status]").first

    def click(where, label):
        where.get_by_role("button", name=label, exact=True).click()

    def choose(code):
        review.locator(".grp-candidates label").filter(has_text=code).get_by_role("radio").check()
        expect(review.locator("input:checked")).to_have_count(1)
        expect(confirm).to_be_enabled()

    def export():
        with page.expect_download() as response:
            click(groups, "导出筛选结果")
        with response.value.path().open(encoding="utf-8-sig") as stream:
            return list(csv.DictReader(stream))

    try:
        page.locator("input[name=password]").fill(PASSWORD)
        click(page, "解锁并进入")
        page.locator("nav [data-page=groups]").click()
        groups.locator(".grp-links button").filter(has_text=A).click()
        expect(rows).to_have_count(4)
        expect(groups.locator(".grp-pause-banner")).to_contain_text("暂停登记 2")
        expect(rows.filter(has_text="登记甲")).to_contain_text("暂停登记")
        click(groups, "筛选")
        status = groups.get_by_label("在群状态", exact=True)
        for kind, label in [("remove", "已移除"), ("leave", "已退群"), ("unknown", "已离群（原因未知）")]:
            status.select_option(kind)
            expect(rows).to_have_count(1)
            expect(rows).to_contain_text(label)
            expect(groups.locator(".grp-side")).to_contain_text(label)
            result, = export()
            assert result["在群状态"] == label, result
        status.select_option("left")
        expect(rows).to_have_count(3)
        status.select_option("")
        expect(rows).to_have_count(4)

        page.locator("nav [data-page=customers]").click()
        clients.locator(".crm-name").filter(has_text="登记甲").click()
        click(card, "群关系")
        click(card, "登记已暂停，核对跨群记录")
        expect(review.locator(".grp-candidates label")).to_have_count(2)
        expect(confirm).to_be_disabled()
        choose(A)
        choose(B)
        # Change the evidence behind an open dialog. The previous radio
        # selection must be discarded, even if both candidates still exist.
        call("groups.event", groupId=second, source="newer", kind="join", name="登记甲",
             phone=KNOWN, stamp="2025-01-05 10:00:00")
        confirm.click()
        expect(note).to_contain_text("重新选择")
        expect(review.locator(".grp-candidates")).to_contain_text("2025-01-05")
        expect(review.locator("input:checked")).to_have_count(0)
        expect(confirm).to_be_disabled()
        choose(B)
        confirm.click()
        expect(note).to_contain_text("指定为唯一有效群")
        click(review, "关闭窗口")
        summary = card.locator(".grp-registration")
        expect(summary.locator("dd")).to_have_text([TITLE+" · "+A, TITLE+" · "+B])
        expect(card.locator(".crm-membership").filter(has_text=A)).to_contain_text("在群")
        expect(card.locator(".crm-membership").filter(has_text=B)).to_contain_text("唯一有效群")
        page.keyboard.press("Escape")
        expect(card).to_have_count(0)
        click(clients, "筛选与视图")
        page.locator('dialog[open] input[name=effective_group]').fill(TITLE)
        click(page.locator("dialog[open]"), "应用筛选")
        expect(clients.locator(".crm-criteria")).to_contain_text("唯一有效群")

        click(page, "提醒中心")
        group_link = page.locator("dialog[open] .row").filter(has_text="群组提醒")
        expect(group_link).to_contain_text("跨群登记暂停 1 人")
        group_link.click()
        notices = page.locator("[data-screen=notices]")
        notices.get_by_role("button", name="跨群登记核对").click()
        expect(review.locator("option:checked")).to_contain_text("尚未建档")
        expect(confirm).to_be_disabled()
        assert not call("customers.list", q=NEW)["total"]
        choose(A)
        confirm.click()
        expect(note).to_contain_text("指定为唯一有效群")
        click(review, "关闭窗口")
        assert call("groups.conflicts")["total"] == 0
        assert call("customers.list", q=NEW)["total"] == 1
        person = call("customers.detail", id=customer)["row"]
        assert (person["group_code"], person["effective_group_code"]) == (A, B), person
        assert call("customers.list", effective_group="不存在的有效群")["total"] == 0
        page.locator("nav [data-page=groups]").click()
        groups.locator(".grp-links button").filter(has_text=A).click()
        click(rows.filter(has_text="登记甲"), "登记甲")
        expect(groups.locator(".grp-side .grp-registration dd")).to_have_text([TITLE+" · "+A, TITLE+" · "+B])
        existing, = [r for r in export() if r["客户姓名"] == "登记甲"]
        assert (existing["来源群编号"], existing["有效群编号"], existing["在群状态"]) == (A, B, "在群")
        click(groups.locator(".grp-side"), "重新指定有效群")
        correction = page.get_by_role("dialog", name="重新指定有效群", exact=True)
        save = correction.get_by_role("button", name="保存更正")
        expect(correction.locator(".grp-candidates label").filter(has_text=B).locator("input")).to_be_disabled()
        correction.locator(".grp-candidates label").filter(has_text=A).click()
        expect(save).to_be_disabled()
        correction.get_by_label("更改原因").fill("核对两群编号后更正")
        expect(save).to_be_disabled()
        correction.get_by_role("checkbox").check()
        save.click()
        expect(correction.locator(".grp-conflict>p[role=status]").first).to_contain_text("指定为唯一有效群")
        click(correction, "关闭窗口")
        expect(groups.locator(".grp-side .grp-registration dd")).to_have_text([TITLE+" · "+A, TITLE+" · "+A])
        person = call("customers.detail", id=customer)["row"]
        assert (person["group_code"], person["effective_group_code"]) == (A, A), person
        assert not errors, errors
    finally:
        page.close()
        proc.stdin.close()
        proc.wait(timeout=15)


if __name__ == "__main__":
    expect.set_options(timeout=15000)
    with TemporaryDirectory() as home, workspace(home, create=True) as call, sync_playwright() as pw:
        browser = pw.chromium.launch(executable_path=which("chromium"))
        check(browser.new_context(offline=True, viewport={"width": 1600, "height": 1000}), home, call)
        browser.close()
    print("PASS cross-group decisions, delayed evidence, initial import, statuses and export")
