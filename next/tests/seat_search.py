"""Online seat and unlinked local group searches with deliberately late replies."""
from shutil import which
from tempfile import TemporaryDirectory

from playwright.sync_api import expect, sync_playwright

from capture import PASSWORD, workspace
from desktop import connect
from seat_online import FIRST, SECOND, SELF, Server


def check(home, server, context):
    server.page_size = 50
    server.groups["support"].extend(dict(id=f"1934130{i}@g.us", subject=f"在线班 {i}") for i in range(10))
    with workspace(home, create=True) as call:
        call("maintenance.account", role="support", code="S", operation="bind",
             binding="测试客服", transport="waha", scope="all")
        for i in range(12):
            call("assistant.room", role="support", account="S", op="create", name=f"本地班 {i:02}")
    page, process, errors = connect(context, home)
    dialog = page.locator("dialog[open]").last

    def click(name):
        page.get_by_role("button", name=name, exact=True).click()

    def search(label, held, final):
        field = dialog.get_by_label(label)
        pane = dialog.locator(".seat-choices")
        rows = pane.locator("button")
        expect(rows).to_have_count(12)
        field.focus()
        pane.evaluate("el=>{el.scrollTop=120; window.savedPane=el}")
        # Finish the modal entrance before measuring its resting position.
        dialog.evaluate("async el=>{await document.fonts.ready; await Promise.all(el.getAnimations().map(a=>a.finished))}")
        top = field.bounding_box()["y"]
        page.evaluate("""query=>{
            window.delayQuery=query
            delete document.documentElement.dataset.searchHeld
            window.gate=new Promise(resolve=>window.release=resolve)
        }""", held)
        field.fill(held)
        expect(page.locator("html")).to_have_attribute("data-search-held", "yes")
        expect(pane).to_have_attribute("aria-busy", "true")
        assert pane.evaluate("el=>el===window.savedPane && el.inert && el.scrollTop===120")
        expect(rows).to_have_count(12)
        field.fill(final)
        expect(rows).to_have_count(1)
        page.evaluate("release()")
        expect(rows).to_contain_text(final)
        expect(field).to_be_focused()
        assert pane.evaluate("el=>el===window.savedPane && !el.inert")
        assert field.bounding_box()["y"] == top
        rows.click()

    try:
        page.locator("input[name=password]").fill(PASSWORD)
        click("解锁并进入")
        page.locator("nav [data-page=chat]").click()
        page.locator(".live-focus").click()
        page.keyboard.press("Alt+2")
        click("连接账号")
        dialog.get_by_label("本机端口").fill(str(server.port))
        dialog.get_by_label("会话名称").fill("support")
        dialog.get_by_label("访问密钥").fill("test")
        dialog.get_by_label("我允许检查").check()
        click("核对身份")
        expect(dialog).to_contain_text(SELF)
        dialog.get_by_label("我确认这是").check()
        click("读取群目录")
        click("在线群目录")
        page.evaluate("""()=>{
            const dispatch=window.dispatch
            window.dispatch=async req=>{
                const reply=await dispatch(req)
                if(window.delayQuery && req.args?.query===window.delayQuery &&
                    ['seat.directory','assistant.rooms'].includes(req.action)){
                    document.documentElement.dataset.searchHeld='yes'
                    await window.gate
                }
                return reply
            }
        }""")
        search("搜索在线群名或群编号", SECOND, FIRST)
        click("关联已有会话")
        search("查找未关联的本地群", "本地班 01", "本地班 03")
        expect(dialog).to_contain_text("本地班 03")
        expect(dialog).to_contain_text(FIRST)
        assert not errors and not server.posts
    finally:
        page.close()
        process.stdin.close()
        process.wait(timeout=15)


if __name__ == "__main__":
    expect.set_options(timeout=15000)
    with sync_playwright() as pw, TemporaryDirectory() as home, Server() as server:
        browser = pw.chromium.launch(executable_path=which("chromium"))
        check(home, server, browser.new_context(offline=True, viewport=dict(width=1280, height=800)))
        browser.close()
    print("PASS online and local seat searches preserve pane, focus, scroll and selection")
