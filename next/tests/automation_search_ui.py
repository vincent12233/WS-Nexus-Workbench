"""Keep batch search steady without applying actions to an outdated result set."""
from shutil import which
from tempfile import TemporaryDirectory

from playwright.sync_api import expect, sync_playwright

from desktop import connect
from retry_queue import fixture, PASSWORD


def check(context, home):
    fixture(home)
    page, proc, errors = connect(context, home)
    panel = page.locator(".automation")
    search = panel.get_by_placeholder("文件、来源、日期、摘要或失败原因")
    rows = panel.locator(".module-table tbody tr")
    totals = panel.locator(".batch-counts")
    try:
        page.locator("input[name=password]").fill(PASSWORD)
        page.get_by_role("button", name="解锁并进入").click()
        page.get_by_role("button", name="更多模块").click()
        page.locator('[data-launch="automation"]').click()
        panel.locator(".module-tabs button").filter(has_text="处理批次").click()
        expect(totals).to_contain_text("共 54 批")
        panel.get_by_label("选择批次 53", exact=True).check()
        search.focus()
        page.evaluate("document.fonts.ready")
        panel.evaluate("""el => {
            window.grid=el.querySelector('.module-table')
            grid.scrollTop=123
            window.topRow=grid.scrollTop
            const dispatch=window.dispatch
            window.dispatch=async req=>{
                const reply=await dispatch(req)
                if(req.action!=='automation.batches')return reply
                if(req.args.search==='052'&&!window.release) {
                    document.documentElement.dataset.search='held'
                    await new Promise(resolve=>window.release=resolve)
                }
                if(req.args.channel==='file'&&!window.resume) {
                    document.documentElement.dataset.source='held'
                    await new Promise(resolve=>window.resume=resolve)
                }
                if(req.args.search==='模拟失败')return {id:req.id,error:'本次查询不可用'}
                return reply
            }
        }""")
        original = search.bounding_box()
        search.fill("052")
        expect(page.locator("html")).to_have_attribute("data-search", "held")
        expect(search).to_be_focused()
        assert search.bounding_box() == original
        expect(panel).not_to_contain_text("没有符合条件的接收批次", timeout=800)
        expect(totals).to_contain_text("共 54 批")
        expect(rows).to_have_count(50)
        assert panel.evaluate("""el => grid===el.querySelector('.module-table') &&
             topRow>0 && grid.scrollTop===topRow &&
             ['.module-table','.queue-bar','.module-pager'].every(s=>el.querySelector(s)?.closest('[inert]'))""")
        search.fill("manual.json")
        expect(rows).to_have_count(1)
        page.evaluate("""()=>new Promise(done=>{
            release()
            requestAnimationFrame(()=>requestAnimationFrame(done))
        })""")
        expect(rows).to_contain_text("manual.json")
        expect(totals).to_contain_text("共 1 批")
        expect(search).to_be_focused()
        expect(panel.get_by_role("button", name="重试所选 0 项")).to_be_disabled()
        assert rows.evaluate("row=>row.closest('.module-table')===grid && !row.closest('[inert]')")
        search.fill("没有此文件")
        expect(panel).to_contain_text("没有符合条件的接收批次")
        expect(rows).to_have_count(0)
        assert panel.evaluate("el=>el.querySelector('.module-table')===grid")
        expect(search).to_be_focused()
        search.fill("")
        expect(rows).to_have_count(50)
        assert search.bounding_box() == original
        expect(search).to_be_focused()
        panel.get_by_label("批次来源").select_option("file")
        expect(page.locator("html")).to_have_attribute("data-source", "held")
        expect(rows).to_have_count(0)
        expect(panel.locator(".queue-bar")).to_have_count(0)
        page.evaluate("()=>resume()")
        expect(rows).to_contain_text("manual.json")
        search.fill("模拟失败")
        expect(panel.get_by_role("alert")).to_contain_text("本次查询不可用")
        expect(rows).to_have_count(0)
        search.fill("manual")
        expect(rows).to_contain_text("manual.json")
        expect(panel.get_by_role("alert")).to_have_count(0)
        expect(search).to_be_focused()
        assert not errors, errors
    finally:
        page.close()
        proc.stdin.close()
        proc.wait(timeout=15)


if __name__ == "__main__":
    expect.set_options(timeout=12000)
    with TemporaryDirectory() as tmp, sync_playwright() as pw:
        browser = pw.chromium.launch(executable_path=which("chromium"))
        check(browser.new_context(offline=True, viewport=dict(width=1360, height=880)), tmp)
        browser.close()
    print("PASS batch search focus, stable grid, stale controls and out-of-order responses")
