"""Global and monitor exclusions must follow live group lists and customer creation."""
from shutil import which
from tempfile import TemporaryDirectory

from playwright.sync_api import expect, sync_playwright

from capture import PASSWORD, workspace
from desktop import connect

ONE = "+12025550907"
TWO = "+12025550908"
NEW = "+12025550909"


def check(context, home, call):
    group_id = call("groups.save", name="排除联动", externalId="local-roster")["id"]
    call("groups.roster", groupId=group_id, batch="名册", rows=[
        dict(name="林小华", phone=ONE), dict(name="李雅", phone=TWO)])
    page, process, errors = connect(context, home)
    page.set_default_timeout(12000)
    group = page.locator(".grp:visible")
    members = group.locator(".grp-roster tbody tr")
    side = group.locator(".grp-side")
    accounts = page.locator("[data-screen=accounts]")
    dialog = page.locator("dialog[open]")

    def click(label, scope=group):
        scope.get_by_role("button", name=label, exact=True).click()

    def check_count(n):
        expect(members).to_have_count(n)
        expect(group.locator(".grp-facts > div").first).to_contain_text(str(n))
        expect(group.locator(".grp-links button").first).to_contain_text(str(n)+" 人")

    try:
        page.locator("input[name=password]").fill(PASSWORD)
        click("解锁并进入", page)
        page.locator("nav [data-page=groups]").click()
        check_count(2)
        click("林小华")
        group.get_by_label("选择林小华", exact=True).check()
        expect(side).to_contain_text("林小华")
        click("更多模块", page)
        page.locator("[data-launch=accounts]").click()
        click("排除范围", accounts)
        click("排除号码", accounts)
        dialog.get_by_label("完整号码").fill(ONE[1:])
        click("确认排除", dialog)
        expect(accounts.locator("tbody")).to_contain_text(ONE[1:])

        # A held list must not reveal a previously excluded customer even briefly.
        page.evaluate("""() => {
            const dispatch=window.dispatch
            let held=new Promise(resolve=>window.releaseList=resolve)
            window.dispatch=async req=>{
                const reply=await dispatch(req)
                if(req.action==='groups.list' && req.args.tab==='members') {
                    document.documentElement.dataset.held='yes'
                    await held
                }
                return reply
            }
        }""")
        page.locator("nav [data-page=groups]").click()
        expect(page.locator("html")).to_have_attribute("data-held", "yes")
        expect(members).to_have_count(0, timeout=1000)
        expect(side).to_have_count(0)
        page.evaluate("releaseList()")
        check_count(1)
        expect(group).not_to_contain_text("林小华")

        # The global and monitor rules are independent even for the same number.
        call("groups.exclude", phones=[ONE, NEW], note="本群规则")
        click("群组操作")
        click("排除号码")
        exclusions = group.locator(".grp-main tbody tr")
        expect(exclusions).to_have_count(3)
        global_row = exclusions.filter(has_text="全局")
        expect(global_row).to_contain_text(ONE[1:])
        click("管理全局排除", global_row)
        expect(accounts.get_by_label("查询被排除的号码")).to_have_value(ONE[1:])
        click("解除", accounts)
        click("确认解除", dialog)
        expect(dialog).to_have_count(0)
        click("查看群组排除", accounts)
        expect(exclusions).to_have_count(2)
        click("返回群组")
        check_count(1)
        click("群组操作")
        click("排除号码")
        click("解除", exclusions.filter(has_text=ONE))
        expect(exclusions).to_have_count(1)
        click("返回群组")
        check_count(2)

        # A rule added elsewhere also invalidates selected actions immediately.
        click("李雅")
        group.get_by_label("选择李雅", exact=True).check()
        expect(group.get_by_role("button", name="排除所选号码")).to_be_visible()
        call("maintenance.exclude", phone=TWO, reason="跨窗口")
        check_count(1)
        expect(group).not_to_contain_text("李雅")
        expect(group.get_by_role("button", name="排除所选号码")).to_have_count(0)
        expect(group.get_by_label("选择林小华", exact=True)).to_be_enabled()
        call("maintenance.exclude", phone=TWO, remove=True)
        check_count(2)
        click("林小华")
        group.get_by_label("选择林小华", exact=True).check()
        click("排除所选号码")
        click("预览", dialog)
        click("确认写入", dialog)
        check_count(1)
        expect(group).not_to_contain_text("林小华")
        expect(group.get_by_label("选择李雅", exact=True)).to_be_enabled()
        assert call("customers.list", q=ONE)["total"] == 1

        page.locator("nav [data-page=customers]").click()
        click("新建客户", page.locator("[data-screen=customers]"))
        dialog.locator("input[name=name]").fill("不可新建")
        phone = dialog.locator("input[name=phone]")
        phone.fill(NEW[1:])
        click("保存档案", dialog)
        expect(dialog.get_by_role("alert")).to_contain_text("排除")
        expect(phone).to_have_value(NEW[1:])
        assert not call("customers.list", q=NEW[1:])["rows"]
        assert not errors, errors
    finally:
        page.close()
        process.stdin.close()
        process.wait(timeout=15)


if __name__ == "__main__":
    expect.set_options(timeout=12000)
    with TemporaryDirectory() as home, workspace(home, create=True) as call, sync_playwright() as pw:
        browser = pw.chromium.launch(executable_path=which("chromium"))
        check(browser.new_context(offline=True, viewport=dict(width=1600, height=1000)), home, call)
        browser.close()
    print("PASS independent monitor/global rules, instant removal, selection safety and filing guard")
