"""Searches and group switches must keep the layout stable and reject delayed replies."""
from shutil import which
from tempfile import TemporaryDirectory

from playwright.sync_api import expect, sync_playwright

from capture import PASSWORD, workspace
from desktop import connect


def check(home, context, width):
    with workspace(home, create=True) as call:
        call("groups.save", name="空群", externalId="no-members")
        ids = {}
        for i, name in enumerate(["东区", "西区"]):
            group = call("groups.save", name=name, externalId=f"district-{i}")["id"]
            ids[name] = group
            call("groups.roster", groupId=group, batch="名册", rows=[
                dict(phone=f"+12025550{i}0{j}", name=name+member)
                for j, member in enumerate(["小张", "小王"]+[f"会员{n}" for n in range(8)])])
    page, proc, errors = connect(context, home)
    panel = page.locator(".grp:visible")
    directory = panel.get_by_label("群名、标识或渠道")
    member = panel.get_by_label("搜索成员姓名或号码")
    rows = panel.locator(".grp-roster tbody tr")
    main = panel.locator(".grp-main")
    side = panel.locator(".grp-side")

    def positions():
        return [el.bounding_box() for el in [main, directory, member]]

    def stable(before, field):
        expect(field).to_be_focused()
        expect(member).to_be_visible(timeout=1500)
        assert positions() == before, (before, positions())
        if field is member:
            assert panel.evaluate("""el => {
                const t=el.querySelector('.grp-roster'), s=el.querySelector('.grp-side')
                return t===window.table && s===window.profile && t.scrollTop===window.topRow &&
                    t.inert && !!s.closest('[inert]') && !el.querySelector('.grp-placeholder-list')
            }""")
            expect(rows).to_have_count(10)
            expect(main.get_by_role("button", name="导出筛选结果")).to_be_disabled()
            return
        expect(rows).to_have_count(0)
        expect(side).to_have_count(0)
        expect(main).not_to_contain_text("小张")
        expect(main).not_to_contain_text("小王")
        expect(main).not_to_contain_text("暂无符合条件")

    def release(which):
        page.evaluate("""key => new Promise(done => {
            window.releases[key]()
            requestAnimationFrame(()=>requestAnimationFrame(done))
        })""", which)

    def switch_groups():
        links = panel.locator(".grp-links button")
        east = links.filter(has_text="东区")
        west = links.filter(has_text="西区")
        empty = links.filter(has_text="空群")
        directory.fill("")
        expect(links).to_have_count(3)
        east.click()
        expect(rows.first).to_contain_text("东区")
        page.evaluate("""west => {
            const dispatch=window.dispatch
            window.dispatch=async req=>{
                const reply=await dispatch(req)
                const key=req.action==='groups.directory'?'switching':
                    req.action==='groups.list'?'roster':''
                if(key&&req.args.groupId===west&&!window.releases[key]){
                    document.documentElement.dataset[key]='held'
                    await new Promise(resolve=>window.releases[key]=resolve)
                }
                return reply
            }
        }""", ids["西区"])

        def geometry():
            # The narrow layout has an overlay and a horizontal group strip.
            # Measure the strip itself, not the scroll needed to reach a button.
            return [panel.locator(s).bounding_box() for s in (
                ".grp-menu", ".grp-links", ".grp-main", ".grp-title", ".grp-facts",
                ".grp-main .module-tabs", ".grp-filters", ".grp-roster thead", ".grp-side-title")]

        west.focus()
        before = geometry()
        button = west.bounding_box()
        west.press("Enter")
        for key in ["switching", "roster"]:
            expect(page.locator("html")).to_have_attribute("data-"+key, "held")
            expect(west).to_be_focused()
            expect(west).to_have_attribute("aria-current", "true")
            expect(panel.locator(".grp-list-title small")).to_have_text("3")
            expect(panel.locator(".grp-placeholder-links")).to_have_count(0)
            expect(main.locator(".grp-heading")).to_contain_text("西区")
            expect(main).not_to_contain_text("东区")
            expect(rows).to_have_count(0)
            expect(side).to_have_count(0)
            expect(main.get_by_role("button", name="导出筛选结果")).to_be_disabled()
            if key == "switching":
                expect(main.get_by_role("button", name="补查资料")).to_have_count(0)
            assert west.bounding_box() == button
            assert geometry() == before, (width, key, before, geometry())
            release(key)
        expect(rows.first).to_contain_text("西区")
        assert geometry() == before, (width, before, geometry())
        empty.click()
        expect(main).to_contain_text("暂无符合条件的成员名册")
        expect(side).to_have_count(0)
        assert geometry() == before, (width, before, geometry())
        east.click()
        expect(rows.first).to_contain_text("东区")
        assert geometry() == before, (width, before, geometry())
        if width < 1160:
            expect(side).to_be_hidden()
            rows.first.locator(".grp-member").click()
        expect(side).to_be_visible()
        panel.get_by_role("button", name="关闭成员详情").click()
        expect(side).to_have_count(0)
        closed = positions()
        west.click()
        expect(rows.first).to_contain_text("西区")
        expect(panel.locator(".grp-side-title")).to_have_count(0)
        assert positions() == closed
        rows.first.locator(".grp-member").click()
        expect(side).to_be_visible()
        expect(side).to_contain_text("西区")

    try:
        page.locator("input[name=password]").fill(PASSWORD)
        page.get_by_role("button", name="解锁并进入").click()
        page.locator("nav [data-page=groups]").click()
        expect(rows).to_have_count(10)
        expect(side).to_be_visible()
        page.set_viewport_size(dict(width=width,height=920))
        page.evaluate("document.fonts.ready")
        page.evaluate("""() => {
            const dispatch=window.dispatch
            window.releases={}
            window.dispatch=async req=>{
                const reply=await dispatch(req)
                const key=req.action==='groups.directory'&&req.args.query==='西区'?'directory':
                    req.action==='groups.list'&&req.args.query==='小张'?'member':''
                if(key&&!window.releases[key]) {
                    document.documentElement.dataset[key]='held'
                    await new Promise(resolve=>window.releases[key]=resolve)
                }
                return reply
            }
        }""")
        original = positions()
        directory.fill("西区")
        expect(page.locator("html")).to_have_attribute("data-directory", "held")
        stable(original, directory)
        expect(panel.locator(".grp-links button")).to_have_count(0)
        directory.fill("东区")
        expect(rows).to_have_count(10)
        release("directory")
        expect(panel.locator(".grp-heading")).to_contain_text("东区")
        expect(directory).to_be_focused()
        expect(side).to_have_count(1)
        original = positions()
        panel.evaluate("""el => {
            window.table=el.querySelector('.grp-roster')
            window.profile=el.querySelector('.grp-side')
            window.table.scrollTop=48
            window.topRow=window.table.scrollTop
        }""")
        member.fill("小张")
        expect(page.locator("html")).to_have_attribute("data-member", "held")
        stable(original, member)
        member.fill("小王")
        expect(rows).to_have_count(1)
        release("member")
        expect(rows).to_contain_text("东区小王")
        expect(side).to_contain_text("东区小王")
        assert not side.evaluate("el=>!!el.closest('[inert]')")
        assert not rows.first.evaluate("el=>!!el.closest('[inert]')")
        expect(member).to_be_focused()
        member.fill("不存在")
        expect(main).to_contain_text("暂无符合条件")
        assert positions() == original
        expect(member).to_be_focused()
        member.fill("")
        expect(rows).to_have_count(10)
        assert positions() == original
        directory.fill("没有这个群")
        expect(main).to_contain_text("没有匹配的群组")
        expect(directory).to_be_focused()
        assert positions() == original, (width, positions(), original)
        switch_groups()
        assert not errors, errors
    finally:
        page.close()
        proc.stdin.close()
        proc.wait(timeout=15)


if __name__ == "__main__":
    expect.set_options(timeout=12000)
    with sync_playwright() as pw:
        browser = pw.chromium.launch(executable_path=which("chromium"))
        for width in (520, 780, 1050, 1600):
            with TemporaryDirectory() as home:
                context = browser.new_context(offline=True, viewport=dict(width=1600, height=1000))
                check(home, context, width)
                context.close()
                print("stable layout", width)
        browser.close()
    print("PASS directory and member search focus, stable geometry and out-of-order replies")
