"""Hold real search replies to exercise layout, stale clicks, account scope and unread counts."""
from shutil import which
from tempfile import TemporaryDirectory

from playwright.sync_api import expect, sync_playwright

from capture import PASSWORD, workspace
from desktop import connect
from live_inbox import seed, record


def check(home, browser):
    items = seed(home)
    page, process, errors = connect(browser.new_context(offline=True, viewport=dict(width=1440, height=900)), home)

    def hold(query):
        page.evaluate("""query=>{
            window.delayQuery = query
            delete document.documentElement.dataset.searchHeld
            window.gate = new Promise(resolve=>window.release=resolve)
        }""", query)

    def pending(field, pane, row, query):
        old = row.element_handle()
        top = field.bounding_box()["y"]
        hold(query)
        field.fill(query[:1])
        field.fill(query)
        expect(page.locator("html")).to_have_attribute("data-search-held", "yes")
        expect(field).to_be_focused()
        expect(pane).to_have_attribute("aria-busy", "true")
        assert old.evaluate("el=>el.isConnected && !!el.closest('[inert]')")
        assert field.bounding_box()["y"] == top
        # Even an Enter while the previous page is visible must await this result.
        field.press("Enter")
        expect(field).to_be_focused()

    try:
        page.locator("input[name=password]").fill(PASSWORD)
        page.get_by_role("button", name="解锁并进入", exact=True).click()
        page.locator("nav [data-page=chat]").click()
        page.locator(".live-mode").get_by_text("四栏总览", exact=True).click()
        page.evaluate("""()=>{
            const dispatch=window.dispatch
            window.dispatch=async req=>{
                const reply=await dispatch(req)
                if(window.delayQuery&&req.args?.query===window.delayQuery && (req.args.inboxPage||['assistant.rooms','assistant.room'].includes(req.action))){
                    document.documentElement.dataset.searchHeld="yes"
                    await window.gate
                }
                return reply
            }
        }""")
        with workspace(home) as call:
            unread = call("chat.unread")
            def by_account():
                state = call("chat.unread", byAccount=True)
                assert state["chatUnread"] == call("chat.unread")
                return {row["account"]: row["unread"] for row in state["accountUnread"]}
            before = by_account()
            col = page.locator(".live-column[data-role=support]")
            rows = col.locator(".live-row")
            field = col.locator("input")
            expect(rows).to_have_count(6)
            pending(field, col.locator(".live-rows"), rows.first, "孟买")
            # Clearing cancels the queued open. An old response cannot cross accounts.
            field.fill("")
            col.locator("select").select_option("S2")
            expect(rows).to_have_count(1)
            expect(rows).to_contain_text("另一账号")
            page.evaluate("release()")
            record(call, items["新德里交流 01"], "李明", "后台新消息")
            expect(page.locator(".live-channels [data-role=support] .live-count")).to_have_text(str(unread["support"]+1))
            expect(rows).to_have_count(1)
            expect(rows).to_contain_text("另一账号")
            assert call("chat.unread")["support"] == unread["support"]+1
            after = by_account()
            assert after["S"] == before.get("S", 0) + 1
            assert after.get("S2") == before.get("S2")

            page.locator(".live-focus").click()
            people = page.locator(".chat-private .people")
            rows = people.locator(".person")
            field = people.get_by_label("搜索会话")
            expect(rows).to_have_count(7)
            pending(field, people.locator(".chat-matches"), rows.first, "Riya")
            field.fill("Neha")
            expect(rows).to_have_count(1)
            expect(rows).to_contain_text("Neha")
            page.evaluate("release()")
            expect(field).to_be_focused()
            field.fill("")
            expect(rows).to_have_count(7)
            expect(field).to_be_focused()

            page.keyboard.press("Alt+2")
            seats = page.locator(".chat-seats .people")
            seats.get_by_label("当前账号").select_option("S")
            rows = seats.locator(".person")
            expect(rows).to_have_count(5)
            field = seats.get_by_label("搜索群聊")
            pending(field, seats.locator(".chat-matches"), rows.first, "周末")
            page.evaluate("release()")
            expect(page.locator(".chat-seats .chat-center h2")).to_contain_text("周末课堂")
            # A queued Enter for the old term must not open its hit while
            # the user is choosing characters for a new Chinese search.
            history = page.get_by_label("查找历史消息", exact=True)
            hold("回放")
            history.fill("回放")
            expect(page.locator("html")).to_have_attribute("data-search-held", "yes")
            history.press("Enter")
            history.select_text()
            ime = page.context.new_cdp_session(page)
            ime.send("Input.imeSetComposition", {"text": "shi", "selectionStart": 3, "selectionEnd": 3})
            expect(history).to_have_value("shi")
            page.evaluate("release()")
            expect(page.locator(".room-hit")).to_have_count(1)
            page.evaluate("()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done)))")
            expect(history).to_be_focused(timeout=1500)
            expect(history).to_have_value("shi", timeout=1500)
            ime.send("Input.insertText", {"text":"时间"})
            expect(history).to_have_value("时间")
            expect(page.locator(".room-hit")).to_have_count(0)
            assert not errors, errors
    finally:
        page.close()
        process.stdin.close()
        process.wait(timeout=15)


if __name__ == "__main__":
    expect.set_options(timeout=15000)
    with TemporaryDirectory() as home, sync_playwright() as pw:
        browser = pw.chromium.launch(executable_path=which("chromium"))
        check(home, browser)
        browser.close()
    print("PASS stable chat search, clearing, account scope, delayed keys and live unread")
