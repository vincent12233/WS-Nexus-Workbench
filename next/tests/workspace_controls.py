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
        button("更多模块").click()
        group = page.get_by_label("模块分组", exact=True)
        group.select_option(label="最近使用")
        expect(find(".desk-launch")).to_contain_text("暂无最近使用的模块")
        expect(find("[data-launch]")).to_have_count(0)
        page.keyboard.press("Escape")
        page.keyboard.press("Control+2")
        expect(find(".page-switch select")).to_have_value("chat")
        expect(find(".messages:visible")).to_have_count(0)
        page.keyboard.press("Control+1")
        expect(find(".overview")).to_be_visible()
        # A recent item appears once, newest first. Typing still searches all modules.
        for key in ["admin", "chat", "home"]:
            find(f"nav [data-page={key}]").click()
            expect(find(".screen:visible")).to_have_attribute("data-screen", key)
        button("更多模块").click()
        group.select_option(label="最近使用")
        keys = find("[data-launch]")
        expect(keys).to_have_count(2)
        assert keys.evaluate_all("rows=>rows.map(row=>row.dataset.launch)") == ["chat", "admin"]
        field = page.get_by_label("搜索模块或客户", exact=True)
        field.fill("数据分析")
        expect(find("[data-launch=analytics]")).to_have_count(1)
        field.fill("")
        expect(keys).to_have_count(2)
        expect(find("[data-launch=chat]")).to_have_count(1)
        page.keyboard.press("Escape")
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
        button("工作区设置").click()
        prefs = page.get_by_role("dialog", name="工作区设置")
        idle = prefs.get_by_label("无操作后自动锁定")
        idle.select_option("15")
        prefs.get_by_role("button", name="保存设置").click()
        expect(find(".notice")).to_contain_text("工作区设置已保存")
        find(".notice").click()
        button("工作区设置").click()
        expect(idle).to_have_value("15")
        prefs.get_by_role("button", name="设置变更记录").click()
        logs = find("[data-screen=maintenance]")
        expect(logs.get_by_label("日志动作")).to_have_value("工作区设置")
        expect(logs.locator("tbody")).to_contain_text("自动锁定")
        remote_management(page)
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


def remote_management(page):
    """Mock only the remote transport. The desktop and workspace stay offline."""
    page.evaluate("""()=>{
      const dispatch=window.dispatch
      let paired=false
      window.webCalls=[]
      window.dispatch=request=>{
        const {id,action,args}=request
        if(!action.startsWith('webAdmin.'))return dispatch(request)
        window.webCalls.push(action)
        const state={connected:false,pending:false,error:'',origin:'',revision:0}
        let result
        switch(action){
          case 'webAdmin.openDefault':
            if(paired||Object.keys(args).length)throw Error('default launch must use the fixed native address')
            result={}
            break
          case 'webAdmin.pair':
            if(!args.confirm||args.detailed!==false||args.origin!=='https://admin.example.com'||args.code!=='A'.repeat(32))
              throw Error("invalid pairing payload")
            result={...state,pending:true}
            break
          case 'webAdmin.sync':
            paired=true
            result={state:{...state,connected:true,origin:'https://admin.example.com',revision:2},
              options:{revision:2,options:{idle:30,density:'compact'}}}
            break
          case 'webAdmin.open':
            if(!paired||Object.keys(args).length)throw Error('desktop cannot supply launch payload')
            result={}
            break
          case 'webAdmin.disconnect':
            if(!args.confirm)throw Error('disconnect requires confirmation')
            paired=false
            result=state
            break
          default:throw Error("unexpected request")
        }
        return Promise.resolve({id,result})
      }
    }""")
    route = page.locator("nav [data-page=admin]")
    route.click()
    admin = page.locator("[data-screen=admin]")
    expect(admin.get_by_role("alert")).to_have_count(0)
    pair = admin.get_by_role("button", name="配对并连接", exact=True)
    address = admin.get_by_label("服务器地址")
    code = admin.get_by_label("一次性配对码")
    consent = admin.get_by_role("checkbox", name="我信任此服务器")
    detailed = admin.get_by_role("checkbox", name="允许另行上报渠道汇总")
    expect(detailed).not_to_be_checked()
    default = "https://nexus-admin-production-25c847e2.up.railway.app"
    expect(address).to_have_value(default)
    launch = admin.get_by_role("button", name="在浏览器打开管理后台")
    launch.click()
    page.wait_for_function("() => webCalls.includes('webAdmin.openDefault')")
    code.fill("B" * 32)
    detailed.check()
    expect(pair).to_be_disabled()
    consent.check()
    address.fill("https://custom.example.org")
    expect(launch).to_have_count(0)
    expect(code).to_have_value("")
    expect(consent).not_to_be_checked()
    expect(detailed).not_to_be_checked()
    code.fill("C" * 32)
    detailed.check()
    consent.check()
    admin.get_by_role("button", name="恢复默认地址").click()
    expect(address).to_have_value(default)
    expect(launch).to_be_visible()
    expect(code).to_have_value("")
    expect(consent).not_to_be_checked()
    expect(detailed).not_to_be_checked()
    address.fill("https://localhost")
    code.fill("A" * 32)
    expect(pair).to_be_disabled()
    consent.check()
    pair.click()
    expect(admin.get_by_role("alert")).to_contain_text("本机地址")
    assert page.evaluate("webCalls") == ["webAdmin.openDefault"]
    page.locator("nav [data-page=home]").click()
    route.click()
    expect(code).to_have_value("")
    address.fill("https://admin.example.com/")
    code.fill("A" * 32)
    consent.check()
    pair.click()
    page.locator("nav [data-page=home]").click()
    expect(page.locator(".shell")).to_have_attribute("data-density", "compact")
    page.get_by_role("button", name="工作区设置", exact=True).click()
    prefs = page.get_by_role("dialog", name="工作区设置")
    expect(prefs.get_by_label("无操作后自动锁定")).to_have_value("30")
    expect(prefs.get_by_label("无操作后自动锁定")).to_be_disabled()
    prefs.get_by_role("button", name="查看连接").click()
    expect(admin).to_contain_text("https://admin.example.com")
    admin.get_by_role("button", name="在浏览器打开管理后台").click()
    admin.get_by_role("button", name="断开 Web 管理").click()
    confirm = page.get_by_role("dialog", name="断开 Web 管理")
    confirm.get_by_role("button", name="确认断开").click()
    expect(code).to_have_value("")
    assert page.evaluate("webCalls") == [
        "webAdmin.openDefault", "webAdmin.pair", "webAdmin.sync", "webAdmin.open", "webAdmin.disconnect"]


if __name__ == "__main__":
    expect.set_options(timeout=12000)
    with TemporaryDirectory() as home, sync_playwright() as pw:
        browser = pw.chromium.launch(executable_path=which("chromium"))
        try:
            check(browser.new_context(offline=True, viewport=dict(width=720, height=460)), home)
        finally:
            browser.close()
    print("Workspace controls, search scope isolation and quick lock passed")
