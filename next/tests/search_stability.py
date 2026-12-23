"""Search keeps focus and geometry while applying only the latest response."""
from shutil import which
from tempfile import TemporaryDirectory

from playwright.sync_api import expect, sync_playwright

from capture import PASSWORD, workspace
from desktop import connect


def hold(page, action, term):
    page.evaluate("""([action,term])=>{
        const dispatch=window.dispatch
        window.dispatch=async request=>{
            const response=await dispatch(request)
            if(request.action===action&&(request.args.query??request.args.search??null)===term){
                window.dispatch=dispatch
                await new Promise(resolve=>{
                    window.finishSearch=resolve
                    document.body.dataset.searchHeld='true'
                })
            }
            return response
        }
    }""", [action, term])


def release(page):
    page.evaluate("""async ()=>{
        delete document.body.dataset.searchHeld
        window.finishSearch()
        await new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done)))
    }""")


def check(ctx, home, call):
    for i in range(12):
        call("customers.save", name=f"客户{i:02}", phone=f"+120255501{i:02}")
    for i in range(3):
        call("maintenance.exclude", phone=f"+120255502{i:02}")
    page, process, errors = connect(ctx, home)
    page.set_default_timeout(12000)
    expect.set_options(timeout=10000)

    def click(label, target=page):
        target.get_by_role("button", name=label, exact=True).click()

    def held():
        expect(page.locator("body")).to_have_attribute("data-search-held", "true")

    def position(field):
        return field.evaluate("el=>{const {x,y,width}=el.getBoundingClientRect();return [x,y,width]}")

    def watch_frames(field):
        field.evaluate("""el=>{
            const frames=new Set()
            let id
            function sample(){
                const {x,y,width,height}=el.getBoundingClientRect()
                frames.add([x,y,width,height,el===document.activeElement].join(','))
                id=requestAnimationFrame(sample)
            }
            sample()
            window.stopSampling=()=>{
                cancelAnimationFrame(id)
                return [...frames]
            }
        }""")

    def verify_frames():
        frames = page.evaluate("() => window.stopSampling()")
        assert len(frames) == 1 and frames[0].endswith(",true"), frames

    try:
        page.locator("input[name=password]").fill(PASSWORD)
        click("解锁并进入")
        click("搜索")
        field = page.get_by_label("搜索模块或客户", exact=True)
        hits = page.locator(".desk-hits")
        expect(field).to_be_focused()
        page.evaluate("document.fonts.ready")
        page.evaluate("async()=>Promise.all(document.getAnimations().filter(a=>a.effect?.target?.matches('dialog')).map(a=>a.finished))")
        origin = position(field)
        watch_frames(field)
        # Ask Chromium to compose before committing, as a Chinese input method does.
        page.evaluate("""()=>{
            const dispatch=window.dispatch
            window.lookups=[]
            window.dispatch=request=>{
                if(request.action==='desk.people')window.lookups.push(request.args.query)
                return dispatch(request)
            }
        }""")
        keyboard = ctx.new_cdp_session(page)
        keyboard.send("Input.imeSetComposition", {"text": "kehu", "selectionStart": 4, "selectionEnd": 4})
        expect(field).to_have_value("kehu")
        page.wait_for_timeout(300)
        assert page.evaluate("window.lookups") == [], page.evaluate("window.lookups")
        assert position(field) == origin
        keyboard.send("Input.insertText", {"text": "客户00"})
        expect(field).to_have_value("客户00")
        expect(hits).to_contain_text("客户00")
        assert position(field) == origin, (origin, position(field))
        assert page.evaluate("window.lookups") == ["客户00"]
        hold(page, "desk.people", "客户0")
        field.fill("客户0")
        held()
        expect(hits).to_contain_text("客户00")
        expect(hits).to_have_attribute("inert", "")
        expect(field).to_be_focused()
        assert position(field) == origin
        field.fill("客户01")
        expect(hits).to_contain_text("客户01")
        release(page)
        expect(hits).not_to_contain_text("客户00")
        expect(field).to_be_focused()
        assert position(field) == origin
        field.fill("无匹配号码")
        expect(hits).to_contain_text("没有匹配")
        assert position(field) == origin
        click("清空搜索")
        expect(field).to_be_focused()
        assert position(field) == origin
        verify_frames()
        for width in (520, 780, 1050):
            page.set_viewport_size({"width": width, "height": 680})
            page.evaluate("()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done)))")
            watch_frames(field)
            field.fill("客户")
            expect(hits).to_contain_text("客户00")
            field.fill("无匹配号码")
            expect(hits).to_contain_text("没有匹配")
            # Holding the button must not blur the input between down and click.
            page.get_by_role("button", name="清空搜索", exact=True).hover()
            page.mouse.down()
            try:
                assert field.evaluate("el=>el===document.activeElement"), width
            finally:
                page.mouse.up()
            expect(field).to_have_value("")
            expect(field).to_be_focused()
            verify_frames()
        page.set_viewport_size({"width": 1400, "height": 900})
        page.locator("[data-launch=accounts]").click()
        accounts = page.locator("[data-screen=accounts]")
        # A write in another window causes a refresh during ongoing composition.
        local = accounts.get_by_label("编号、名称或号码尾数", exact=True)
        local.focus()
        origin = position(local)
        watch_frames(local)
        keyboard.send("Input.imeSetComposition", {"text": "zhuli", "selectionStart": 5, "selectionEnd": 5})
        expect(local).to_have_value("zhuli")
        hold(page, "maintenance.accounts", None)
        call("customers.save", name="外部更新", phone="+12025550899")
        page.evaluate("window.dispatchEvent(new Event('focus'))")
        held()
        assert local.count() == 1, "Account refresh removed the search field"
        expect(local).to_be_focused()
        assert position(local) == origin
        release(page)
        expect(local).to_have_value("zhuli")
        expect(local).to_be_focused()
        keyboard.send("Input.insertText", {"text": "助理"})
        expect(local).to_have_value("助理")
        verify_frames()
        click("排除范围", accounts)
        search = accounts.get_by_label("查询被排除的号码")
        rows = accounts.locator(".module-table tbody tr")
        expect(rows).to_have_count(3)
        hold(page, "maintenance.excluded", "202")
        search.fill("202")
        held()
        expect(rows).to_have_count(3)
        expect(accounts.locator(".module-table")).to_have_attribute("inert", "")
        search.fill("201")
        expect(rows).to_have_count(1)
        release(page)
        expect(rows).to_have_count(1)
        expect(search).to_be_focused()
        click("更多模块")
        page.locator("[data-launch=business]").click()
        picker = page.get_by_label("指定客户", exact=True)
        picker.click()
        choices = page.locator(".picker-results:visible")
        expect(choices.locator(".row").first).to_be_visible()
        hold(page, "desk.people", "客户0")
        picker.fill("客户0")
        held()
        expect(choices).to_have_attribute("inert", "")
        picker.fill("客户03")
        expect(choices.locator(".row")).to_have_count(1)
        release(page)
        expect(choices).to_contain_text("客户03")
        expect(picker).to_be_focused()
        choices.locator(".row").click()
        expect(picker).to_have_value("客户03 +12025550103")
        assert not errors, errors
    finally:
        page.close()
        process.stdin.close()
        process.wait(timeout=15)


if __name__ == "__main__":
    with TemporaryDirectory() as home, workspace(home, create=True) as call, sync_playwright() as pw:
        browser = pw.chromium.launch(executable_path=which("chromium"))
        check(browser.new_context(offline=True, viewport={"width": 1400, "height": 900}), home, call)
        browser.close()
    print("PASS stable search, picker and exclusion list under delayed and stale responses")
