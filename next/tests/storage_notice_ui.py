"""The window says when saving waits for the workspace file, and hands out the private run log."""
import shutil
from tempfile import TemporaryDirectory

from playwright.sync_api import expect, sync_playwright

from capture import PASSWORD, workspace
from desktop import connect, shots

BUSY = "资料库正被其他程序占用，新内容暂未保存。程序正在重试，无需重新连接。"


def main():
    with TemporaryDirectory() as home, sync_playwright() as pw:
        with workspace(home, create=True):
            pass
        browser = pw.chromium.launch(executable_path=shutil.which("chromium"))
        page, process, errors = connect(browser.new_context(offline=True, viewport=dict(width=1440, height=900)), home)
        try:
            page.evaluate("""() => {
                const dispatch=window.dispatch
                window.notice=''
                window.dispatch=async request=>{
                    const reply=await dispatch(request)
                    if(request.action==='desk.version'&&reply.result)reply.result.storage=window.notice
                    return reply
                }
            }""")
            page.locator("input[name=password]").fill(PASSWORD)
            page.get_by_role("button", name="解锁并进入", exact=True).click()
            expect(page.locator(".shell")).to_be_visible()
            alert = page.get_by_role("status", name="本机存储状态")
            expect(alert).to_have_count(0)
            page.evaluate("text=>{window.notice=text}", BUSY)
            expect(alert).to_have_text(BUSY)
            for width in (1440, 390):
                page.set_viewport_size(dict(width=width, height=844))
                expect(alert).to_be_visible()
                # Playwright also calls an element visible when another one covers it.
                assert alert.evaluate("""e=>{
                    const r=e.getBoundingClientRect(),hit=document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)
                    const bar=document.querySelector('.bar').getBoundingClientRect()
                    return e.contains(hit)&&r.top>=bar.bottom-1&&r.bottom<innerHeight/3
                }"""), width
                assert page.evaluate("document.documentElement.scrollWidth<=innerWidth"), width
                if shots:
                    page.screenshot(path=shots / f"storage-{width}.png")
            page.set_viewport_size(dict(width=1440, height=900))
            page.evaluate("window.notice=''")
            expect(alert).to_have_count(0)

            page.get_by_role("button", name="更多模块", exact=True).click()
            page.locator("[data-launch=accounts]").click()
            page.get_by_role("button", name="日志与诊断", exact=True).click()
            with page.expect_download() as download:
                page.get_by_role("button", name="导出运行日志", exact=True).click()
            assert download.value.suggested_filename == "WS-Nexus-运行日志.txt"
            text = open(download.value.path(), encoding="utf8").read()
            assert "app.open version=" in text and home not in text, text
            page.get_by_role("button", name="生成售后报告", exact=True).click()
            expect(page.get_by_text("售后报告预览", exact=True)).to_be_visible()
            with page.expect_download() as report:
                page.get_by_role("button", name="保存报告", exact=True).click()
            assert report.value.suggested_filename == "WS-Nexus-售后诊断.txt"
            text = open(report.value.path(), encoding="utf-8-sig").read()
            assert "主资料库" in text and "WS Nexus" in text and home not in text, text
            assert not errors, errors
        finally:
            process.stdin.close()
            process.wait(timeout=10)
            browser.close()
    print("PASS storage notice appears and clears; the run log can be exported")


if __name__ == "__main__":
    main()
