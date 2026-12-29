"""Offline Chrome workspace, native window events and encrypted personal presets."""
from shutil import which
from tempfile import TemporaryDirectory

from playwright.sync_api import expect, sync_playwright

from capture import PASSWORD, group_customer, workspace
from desktop import connect, shots


ROLES = {"A": ("assistant", "助理"), "T": ("third", "三方"), "S": ("support", "客服"), "V": ("vip", "VIP")}

# The ordinary Bridge still owns account authorization, settings and the encrypted
# database. Simulate Windows-only features (including phrases for non-assistants).
HOST = """() => {
  const local = window.dispatch
  const pages = window.pages = new Map(), paused = new Set()
  window.placed = null
  window.events = []
  window.unwanted = []
  window.dispatch = async request => {
    if (typeof request === 'string') {
      if (request === 'nexus-web-hide') placed = null
      return {}
    }
    const {id,action,args} = request
    if (action.startsWith('send.') || ['device.probe','device.start','device.enableMessaging',
        'device.enableSend','workspace.read','assistant.waitingRead','seat.prepare','seat.send'].includes(action)
        || action==='assistant.room' && args.op==='read') unwanted.push(action)
    if (action==='chrome.history') return {id,result:args.kind
      ? {info:{title:'历史样例',account:'A',draft:'未发送的内容'},messages:[{id:1,body:'旧消息',change:'revoke',preserved:true}]}
      : {rows:[{kind:'thread',target:1,title:'历史样例',account:'A',draft:true}]}}
    if (action==='web.phrases' && args.account!=='A') return {id,result:[]}
    if (!action.startsWith('web.') || ['web.peer','web.checkOwner','web.phrases'].includes(action)) return local(request)
    events.push({action,args})
    if (!request.session || 'url' in args || 'script' in args || 'path' in args) throw Error('Unexpected window input')
    if (action==='web.saved') return {id,result:{saved:true,paused:paused.has(args.account)}}
    if (action==='web.open') {
      if (args.rect || [...pages.values()].some(p=>p.account===args.account)) throw Error('Duplicate or visible open')
      pages.set(args.view,args)
      paused.delete(args.account)
      setTimeout(()=>dispatchEvent(new CustomEvent('nexus-wa-status',{detail:{view:args.view,state:'ready'}})),0)
      return {id,result:{ok:true}}
    }
    if(action==='web.extension'){
      if(args.operation!=='status'&&!args.confirm)throw Error('Missing extension consent')
      return {id,result:{registered:args.operation==='enable',folder:'ChromeExtension'}}
    }
    const page=pages.get(args.view)
    if (action==='web.close') {
      if (args.manual && page) paused.add(page.account)
      if (placed===args.view) placed=null
      pages.delete(args.view)
      return {id,result:{ok:true}}
    }
    if (!page || args.account!==page.account || args.generation!==page.generation) return {id,error:'Expired window'}
    if (action==='web.number') return {id,result:{phone:''}}
    if (action!=='web.place') throw Error('Unexpected native operation '+action)
    placed = args.view
    return {id,result:{placed:true}}
  }
}"""


def check(context, home):
    with workspace(home, create=True) as call:
        for code, (role, name) in [*ROLES.items(), ("", ("monitor", "监控"))]:
            call("maintenance.account", operation="bind", role=role, code=code, nickname=name+"样例",
                 binding="合成-"+name, scope="all", transport="device")
        group_customer(call, "已关联客户", "+12025550123")
        call("desk.save", revision=0, options={"legacyWeb": True, "start": "chat"})
    context.add_init_script("""
        Object.defineProperty(window,'nexusWhatsAppWeb',{value:true})
        Object.defineProperty(window,'nexusChromeChat',{value:true})
    """)
    page, process, errors = connect(context, home, secure=True)
    page.set_default_timeout(15000)
    expect.set_options(timeout=15000)
    ui = page.locator(".cwl")
    editor = page.locator(".cwl-editor")
    account = page.locator(".cwx-account")

    def click(label, scope=ui):
        scope.get_by_role("button", name=label, exact=True).click()

    def enter():
        page.locator("input[name=password]").fill(PASSWORD)
        click("解锁并进入", page)
        expect(account).to_have_count(4)
        expect(page.locator(".unified-list,.wa-switch,iframe")).to_have_count(0)

    def selected(code):
        page.wait_for_function("c => pages.get(placed)?.account===c", arg=code)
        expect(page.locator(".cwx-center")).to_be_visible()

    def choose(code):
        click("打开"+ROLES[code][1]+" "+code)
        selected(code)

    def hidden():
        page.wait_for_function("placed===null")

    try:
        page.evaluate(HOST)
        enter()
        page.wait_for_function("pages.size===4")
        assert page.evaluate("[...pages.values()].every(p=>p.background)")
        assert set(page.evaluate("[...pages.values()].map(p=>p.account)")) == set(ROLES)
        assert not page.evaluate("events.some(e=>e.action==='web.place')")
        if shots:
            page.screenshot(path=shots/"chrome-welcome.png")
        search = page.locator(".cwx-find input")
        search.fill("三方样例")
        expect(account).to_have_count(1)
        expect(account).to_contain_text("三方样例")
        hidden()
        search.clear()
        for code in ("T", "S", "V", "A"):
            choose(code)
        assert page.evaluate("events.filter(e=>e.action==='web.open').length") == 4
        view = page.evaluate("placed")
        context_update = """([view,phone])=>dispatchEvent(new CustomEvent('nexus-chrome-context',{detail:{view,phone}}))"""
        customer = ui.locator('[data-widget="customer"]')
        page.evaluate(context_update, [view, "+12025550123"])
        expect(customer).to_contain_text("已关联客户")
        page.evaluate(context_update, [view, "昵称"])
        expect(customer).not_to_contain_text("已关联客户")
        page.evaluate(context_update, [view, "+12025550123"])
        expect(customer).to_contain_text("已关联客户")
        choose("T")
        page.evaluate(context_update, [view, "+12025550123"])
        expect(ui.get_by_label("客户国际号码")).to_have_value("")
        expect(customer).not_to_contain_text("已关联客户")
        choose("A")
        click("采集中心", ui.locator(".cwl-lead"))
        capture = page.get_by_role("dialog", name="采集中心")
        expect(capture).to_be_visible()
        hidden()
        click("关闭", capture)
        selected("A")
        click("客户联动")
        extension=page.get_by_role("dialog",name="Chrome 客户联动")
        click("注册本机通信",extension)
        click("关闭本机通信",extension)
        expect(extension).to_contain_text("尚未注册")
        click("关闭",extension)
        selected("A")
        click("本地历史")
        dialog = page.get_by_role("dialog", name="本地历史 · 只读")
        expect(dialog).to_be_visible()
        hidden()
        dialog.get_by_text("历史样例", exact=True).click()
        expect(dialog).to_contain_text("未发送的内容")
        expect(dialog).to_contain_text("消息已撤回 · 以下为本机保留的原始记录")
        expect(dialog).to_contain_text("旧消息")
        click("关闭", dialog)
        selected("A")

        # Positioning is a host command, never a new login or a browser URL.
        for label, mode in (("纯聊天", "pure"), ("浮窗", "float"), ("双屏", "second"), ("分屏", "split")):
            click(label)
            page.wait_for_function("""mode => events.filter(e=>e.action==='web.place').at(-1).args.mode===mode &&
                pages.get(placed)?.account==='A'""", arg=mode)
        page.set_viewport_size({"width": 980, "height": 640})
        toggle = ui.get_by_role("button", name="客户工具栏")
        expect(toggle).to_have_attribute("aria-expanded", "false")
        toggle.click()
        expect(ui.locator(".cwl-right")).to_be_visible()
        hidden()
        if shots:
            page.screenshot(path=shots/"chrome-compact.png")
        toggle.click()
        selected("A")
        page.set_viewport_size({"width": 1600, "height": 960})
        page.wait_for_function("""() => events.filter(e=>e.action==='web.place').at(-1).args.rect.viewportWidth===1600""")
        assert page.evaluate("events.filter(e=>e.action==='web.open').length") == 4

        click("编辑布局")
        expect(editor).to_be_visible()
        hidden()
        click("客户资料移至左栏", editor)
        click("撤销", editor)
        right = editor.locator(".cwl-arrange").last
        right.locator("article").filter(has_text="客户资料").drag_to(editor.locator(".cwl-target").first)
        expect(editor.locator(".cwl-arrange").first).to_contain_text("客户资料")
        click("字段", editor)
        editor.get_by_label("投资年限", exact=True).uncheck()
        click("外观", editor)
        click("强调色 #007d70", editor)
        click("预设", editor)
        editor.get_by_label("新布局名称").fill("助理个人布局")
        click("复制当前布局", editor)
        if shots:
            page.screenshot(path=shots/"chrome-layout.png")
        click("保存布局", editor)
        expect(editor).to_have_count(0)
        selected("A")
        left_card = ui.locator('.cwl-left [data-widget="customer"]')
        expect(left_card).to_be_visible()
        choose("T")
        expect(left_card).to_have_count(0)
        choose("A")
        expect(left_card).to_be_visible()
        page.locator(".page-switch select").select_option("home")
        hidden()
        assert page.evaluate("pages.size") == 4
        previous = page.evaluate("events.length")
        page.locator(".page-switch select").select_option("chat")
        expect(account).to_have_count(4)
        hidden()
        assert not page.evaluate("i=>events.slice(i).some(e=>e.action==='web.place')", previous)
        choose("V")
        click("账号设置 V")
        options = page.get_by_role("dialog", name="账号设置 · V")
        hidden()
        click("关闭当前网页", options)
        page.wait_for_function("pages.size===3")
        hidden()
        click("立即锁定", page)
        expect(page.locator("input[name=password]")).to_be_visible()
        page.wait_for_function("pages.size===0")
        enter()
        page.wait_for_function("pages.size===3")
        assert set(page.evaluate("[...pages.values()].map(p=>p.account)")) == {"A","T","S"}
        hidden()
        choose("V")
        assert page.evaluate("pages.get(placed).background") is False
        click("添加账号",ui.locator(".cwx-list"))
        add=page.get_by_role("dialog",name="添加 WhatsApp 账号")
        add.get_by_label("账号用途").select_option("support")
        add.get_by_label("账号名称").fill("另一个客服")
        expect(add.locator("input[type=tel]")).to_have_count(0)
        click("去扫码",add)
        expect(account).to_have_count(5)
        new_label = ui.locator('.cwx-account[aria-label^="打开客服 WA"]').get_attribute('aria-label')
        selected(new_label.split()[-1])
        expect(ui.get_by_text("另一个客服",exact=True).first).to_be_visible()
        assert page.evaluate("unwanted") == []
        assert not errors, errors
    finally:
        page.close()
        process.stdin.close()
        process.wait(timeout=15)

    with workspace(home) as call:
        roles = call("desk.options")["options"]["chromeLayouts"]["roles"]
        assert set(roles) == {"assistant"}
        saved = roles["assistant"]["current"]
        assert saved["left"] == ["customer"] and "years" not in saved["fields"] and saved["accent"] == "#007d70"
        assert roles["assistant"]["presets"] == [{"name":"助理个人布局","layout":saved}]


if __name__ == "__main__":
    with TemporaryDirectory() as home, sync_playwright() as playwright:
        browser = playwright.chromium.launch(executable_path=which("chromium"), args=["--no-sandbox"])
        check(browser.new_context(offline=True, viewport={"width": 1600, "height": 960}), home)
        browser.close()
    print("PASS Chrome account isolation, no implicit selection or receipts, read-only history and editable layouts")
