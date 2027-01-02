"""Desktop UI + actual .NET pipe and SQLCipher. Uses disposable data only."""
import os
import shutil
import subprocess
import sys
import tempfile
from datetime import datetime, time
from pathlib import Path
from time import sleep

from roster_ui import group_chat_ui
from playwright.sync_api import Page, expect, sync_playwright

root = Path(__file__).resolve().parents[1]
html = (root / "ui/dist/WS-Nexus.html").read_text(encoding="utf-8")
bridge = root / "Bridge/bin/Release/net10.0/Nexus.Bridge.dll"
shots = Path(sys.argv[1]) if len(sys.argv) > 1 and not sys.argv[1].startswith("-") else None
if shots:
    shots.mkdir(parents=True, exist_ok=True)

def more_action(scope, label, name="更多操作"):
    """Choose an occasional action from the only matching menu in a row or page."""
    page = scope if isinstance(scope, Page) else scope.page
    expect(page.locator(".ant-dropdown:visible")).to_have_count(0)
    scope.get_by_role("button", name=name, exact=name != "更多操作").click()
    # A new menu is laid out at full size, collapses and then slides open, all still invisible.
    # A script can press the item before the collapse and release behind it. A person cannot.
    page.locator(".ant-dropdown:not([class*=ant-slide]):visible").get_by_role("menuitem", name=label, exact=True).click()


def account_action(page, accounts, code, label):
    more_action(accounts, label, "更多操作 · " + (code or "监控号"))


pages = []


def pause(seconds=.05):
    """Wait without stalling an open page.

    Its requests are answered on this thread, only while Playwright runs. During a plain
    sleep they stay unanswered, so the page could never do what the test is waiting for.
    """
    page = next((p for p in reversed(pages) if not p.is_closed()), None)
    if page:
        page.wait_for_timeout(seconds*1000)
    else:
        sleep(seconds)


def connect(context, tmp, secure=False, *, test_command=None):
    page = context.new_page()
    pages.append(page)
    if secure:
        # Windows serves the embedded document on this synthetic secure origin.
        # Without an icon of its own, this opening page's late favicon request can meet the CSP of the real document.
        page.route("https://ws-nexus.invalid/", lambda route: route.fulfill(
            body='<html><link rel="icon" href="data:,"></html>', content_type="text/html"))
        page.goto("https://ws-nexus.invalid/")
    page.set_default_timeout(6000)
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.on("request", lambda r: errors.append(r.url[:80]))
    page.on("console", lambda m: errors.append(m.text) if m.type in ("warning","error") else None)
    env = {**os.environ, "HOME": tmp, "XDG_DATA_HOME": tmp}
    process = subprocess.Popen(test_command or ["dotnet", str(bridge)], stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                               env=env, cwd=tmp, encoding="utf8")
    def dispatch(request):
        print(request, file=process.stdin, flush=True)
        return process.stdout.readline()
    # Like the host, send one JSON string per request across the pipe, even for 10,000 rows.
    page.expose_function("bridgeLine", dispatch)
    page.evaluate("""() => {
      window.dispatch = request => window.bridgeLine(JSON.stringify(request)).then(JSON.parse)
      let reply
      window.chrome ??= {}
      window.chrome.webview = {
        addEventListener: (name, receive) => {reply=receive},
        postMessage: request => window.dispatch(request).then(data => reply({data}))
      }
    }""")
    page.set_content(html)
    return page, process, errors

def reject_stale_quote(page, editor, **change):
    """Simulate a changed original after selection but before send preparation."""
    draft = editor.input_value()
    page.evaluate("""change => {
        const dispatch = window.dispatch
        window.dispatch = async request => {
            const reply = await dispatch(request)
            if (['send.prepare','seat.prepare'].includes(request.action)) {
                window.dispatch = dispatch
                if (reply.result?.quote) Object.assign(reply.result.quote, change)
            }
            return reply
        }
    }""", change)
    editor.press("Enter")
    notice = page.get_by_text("引用原文已变化，未发送。请重新选择引用。", exact=True)
    expect(notice).to_be_visible(timeout=6000)
    expect(editor).to_be_editable()
    expect(editor).to_have_value(draft)
    notice.click()


def check(context, tmp, first):
    page, process, errors = connect(context, tmp)
    find = page.locator
    def click(name):
        page.get_by_role("button", name=name, exact=True).click()
    def tab(index):
        find(".page-switch select").select_option(index=index)
    def snap(name):
        if shots:
            page.mouse.move(1,1)
            page.evaluate("document.fonts.ready")
            page.wait_for_timeout(200)
            page.screenshot(path=shots / (name + ".png"))
    try:
        expect(find(".entry input[name=password]")).to_be_visible()
        if first:
            snap("entry")
            click("打开示例工作区")
            expect(find(".inbox .review")).to_have_count(3)
            # The sample places its conversations, and today's enrichment, on the previous day before 09:32.
            enriched = "1" if datetime.now().time() >= time(9,32) else "0"
            expect(find(".metrics strong")).to_have_text(["7",enriched,"36"])
            for palette in ("indigo","berry"):
                for mode in ("light","dark"):
                    for i, view in enumerate(("home","chat","phone")):
                        tab(i)
                        if i==1:
                            if palette=="indigo" and mode=="light":
                                find(".live-focus").click()
                            find(".chat-private .person").first.click()
                            expect(find(".messages")).to_contain_text("Mumbai")
                        if i==2:
                            expect(find(".flag")).to_have_count(6)
                        snap(f"{palette}-{mode}-{view}")
                    find(".bar button[aria-label*=色]").click()
                find(".palette").click()
            tab(0)
            page.get_by_label("趋势时段").select_option("7")
            expect(find(".chart-hits button")).to_have_count(7)
            find(".inbox .review").first.click()
            find(".source-link").click()
            expect(find(".evidence")).to_be_focused()
            click("确认更新")
            expect(find(".details dl")).to_contain_text("孟买")
            click("撤销核对")
            expect(find(".details dl")).to_contain_text("新德里")
            click("工作区设置")
            click("退出示例工作区")
            find("input[name=confirm]").fill("synth-ABCD1234")
        else:
            find("input[name=password]").fill("wrong-pass")
            click("解锁并进入")
            expect(find("[role=alert]")).to_be_visible()
        find("input[name=password]").fill("synth-ABCD1234")
        click("创建并进入" if first else "解锁并进入")
        expect(find(".demo-label")).to_have_text("本机加密")
        if first:
            expect(find(".metrics strong")).to_have_text(["0","0","0"])
            snap("empty")
            group_chat_ui(page, "林女士", "0980001234", account="B", channel="体验群", city="广州")
            expect(find(".identity h2")).to_have_text("林女士")
            expect(find(".sender")).to_have_text("助理 B")
            click("记录来信")
            find(".compose textarea").fill("我现在住在上海。")
            click("保存来信")
            click("标记资料")
            page.get_by_label("建议值").fill("上海")
            click("加入核对")
            click("确认更新")
            expect(find(".details dl")).to_contain_text("上海")
            find(".compose textarea").fill("保留这份草稿")
            tab(2)
            click("批量导入")
            expect(find(".source textarea")).to_have_value("")
            find(".source textarea").fill("多开手机1\n001   0980001234   助理\n002   0980001234   助理")
            expect(find(".flag")).to_have_text(["新增","重复"])
            find(".preview footer button").click()
            expect(find(".ledger tbody tr")).to_have_count(1)
            tab(0)
            expect(find(".metrics strong").first).to_have_text("1")
            find(".palette").click()
            click("工作区设置")
            click("锁定工作区")
            expect(find(".entry input[name=password]")).to_be_visible()
        else:
            expect(find(".shell.berry")).to_be_visible()
            tab(1)
            find(".live-focus").click()
            find(".chat-private .person").first.click()
            expect(find(".compose textarea")).to_have_value("保留这份草稿")
            expect(find(".details dl")).to_contain_text("上海")
            click("查看主档")
            expect(find(".crm-person")).to_contain_text("林女士")
            expect(find(".crm-person")).to_contain_text("0980001234")
            click("会话")
            page.get_by_label("所属会话", exact=True).select_option("A")
            click("打开本地会话")
            expect(find(".sender")).to_have_text("助理 A")
            expect(find(".compose textarea")).to_have_value("")
            find(".compose textarea").fill("助理 A 的草稿")
            find(".person").filter(has_text="助理 B").click()
            expect(find(".compose textarea")).to_have_value("保留这份草稿")
            expect(find(".messages")).to_contain_text("我现在住在上海。")
            tab(2)
            find(".registry .subnav").get_by_role("button", name="全部号码").click()
            expect(find(".ledger tbody")).to_contain_text("0980001234")
            click("撤销导入")
            click("确认撤销")
            expect(find(".registry .subnav span")).to_have_text("0")
            tab(1)
            expect(find(".messages")).to_have_count(0)
            find(".chat-private .person").filter(has_text="助理 B").click()
            expect(find(".details dl")).to_contain_text("上海")
        assert not errors, errors
        assert (Path(tmp) / "WSNexus-Next/workspace.db").exists()
    except Exception:
        snap("failure")
        print("Errors", errors)
        print(page.locator("body").inner_text()[-400:])
        raise
    finally:
        page.close()
        process.stdin.close()
        process.wait(timeout=10)

if sys.platform == "win32":
    # Refuse stale Windows builds that would ignore XDG_DATA_HOME. No workspace
    # command may be sent to the pipe until the test-only launcher identifies itself.
    with tempfile.TemporaryDirectory() as tmp:
        probe = subprocess.run(
            ["dotnet", str(bridge), "--check-test-home"], input="", capture_output=True,
            env={**os.environ, "HOME": tmp, "XDG_DATA_HOME": tmp}, cwd=tmp, encoding="utf8", timeout=15)
        if probe.returncode or probe.stdout.strip() != "WSNexus isolated Windows Bridge/1":
            raise SystemExit("Build the isolated Windows test Bridge before running desktop tests.")
elif not sys.platform.startswith("linux"):
    raise SystemExit("Use the platform-specific checks on this system.")
if __name__ == "__main__":
    with tempfile.TemporaryDirectory() as tmp, sync_playwright() as playwright:
        browser = playwright.chromium.launch(executable_path=shutil.which("chromium"))
        context = browser.new_context(offline=True, color_scheme="light", viewport={"width":1440,"height":900})
        check(context,tmp,True)
        check(context,tmp,False)
        browser.close()
        print("Desktop UI, independent registry, encrypted restart and draft retention passed")
