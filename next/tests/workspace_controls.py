"""Check short windows, scoped search, account filters and private lock with disposable data."""
from shutil import which
from tempfile import TemporaryDirectory

from playwright.sync_api import expect, sync_playwright

from capture import PASSWORD
from desktop import connect


def check(context, home):
    page, proc, errors = connect(context, home)
    page.set_default_timeout(12000)
    find = page.locator

    def button(name):
        return page.get_by_role("button", name=name, exact=True)

    try:
        password = find(".entry input[name=password]")
        expect(password).to_be_focused()
        restore = button("从备份创建")
        restore.scroll_into_view_if_needed()
        expect(restore).to_be_in_viewport(ratio=0.95)
        page.set_viewport_size(dict(width=1440, height=900))
        button("打开示例工作区").click()
        expect(find(".overview")).to_be_visible()
        page.keyboard.press("Control+2")
        expect(find(".page-switch select")).to_have_value("chat")
        expect(find(".messages:visible")).to_have_count(0)
        page.keyboard.press("Control+1")
        expect(find(".overview")).to_be_visible()
        page.keyboard.press("Control+k")
        field = page.get_by_label("搜索模块或客户", exact=True)
        expect(field).to_be_focused()
        page.evaluate("""()=>{
          const dispatch=window.dispatch
          window.lookups=[]
          window.dispatch=request=>{
            if(request.action==='desk.people')window.lookups.push(request.args.query)
            return dispatch(request)
          }
        }""")
        button("仅搜功能").click()
        field.fill("Vikram")
        field.press("Enter")
        expect(find(".desk-launch")).to_contain_text("没有匹配的功能")
        page.wait_for_timeout(300)
        assert page.evaluate("window.lookups") == []
        button("仅搜客户").click()
        expect(find(".desk-hit")).to_contain_text("Vikram")
        expect(find(".desk-launch [data-launch]")).to_have_count(0)
        button("仅搜功能").click()
        expect(find(".desk-hit")).to_have_count(0)
        field.fill("账号管理")
        field.press("Enter")
        expect(find(".account-card")).to_have_count(4)
        button("筛选有会话").click()
        expect(find(".account-card")).to_have_count(3)
        page.get_by_label("账号类别", exact=True).select_option("monitor")
        expect(find(".account-card")).to_have_count(0)
        button("清除账号筛选").click()
        expect(find(".account-card")).to_have_count(4)
        button("工作区设置").click()
        button("退出示例工作区").click()
        password.fill(PASSWORD)
        see = button("显示资料库密码")
        expect(find(".entry input")).to_have_count(2)
        see.click()
        expect(see).to_have_attribute("aria-pressed", "true")
        expect(password).to_have_attribute("type", "text")
        page.evaluate("window.dispatchEvent(new Event('blur'))")
        expect(password).to_have_attribute("type", "password")
        expect(see).to_have_attribute("aria-pressed", "false")
        find("input[name=confirm]").fill(PASSWORD)
        button("创建并进入").click()
        expect(find(".overview")).to_be_visible()
        find("nav [data-page=accounts]").click()
        button("筛选需关注").click()
        expect(find(".account-card")).to_have_count(0)
        button("立即锁定").click()
        expect(find(".entry input")).to_have_count(1)
        expect(password).to_have_value("")
        expect(password).to_have_attribute("type", "password")
        expect(find(".sidebar")).to_have_count(0)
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
            check(browser.new_context(offline=True, viewport=dict(width=720, height=460)), home)
        finally:
            browser.close()
    print("Workspace controls, search scope isolation and quick lock passed")
