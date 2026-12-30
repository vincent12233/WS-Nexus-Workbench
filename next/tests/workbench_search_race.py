"""Real inbox responses delivered out of order inside the offline direct workbench."""
from shutil import which
from tempfile import TemporaryDirectory

from playwright.sync_api import expect, sync_playwright

from capture import group_customer, workspace
from direct_groups import bind
from live_inbox import record
from search_stability import hold, release
from seat_history import room
from workbench_modes import workbench
from workbench_review import login


def seed(home):
    with workspace(home, create=True) as call:
        shared = group_customer(call, "林晨", "+12025550102")
        targets = {}
        for code, name, number in (("A", "孙悦", "+12025550103"), ("B", "程颖", "+12025550104")):
            bind(call, code, "assistant")
            call("assistant.authorize", account=code, archive=True)
            for customer in (shared, group_customer(call, name, number)):
                thread = call("workspace.start", account=code, customerId=customer["id"])["threadId"]
                call("workspace.record", threadId=thread, text=f"{code} 的来信", outgoing=False)
                if customer == shared:
                    call("workspace.draft", threadId=thread, text=f"草稿 {code}")
                    targets[code] = dict(threadId=thread, account=code, customerId=customer["id"])
        record(call, room(call, "support", "S", "售后咨询"), "小李", "需要帮助")
        call("desk.save", revision=0, options={"start": "chat"})
        return targets


def check(context, home, targets):
    page, process, errors = workbench(context, home)
    page.set_default_timeout(12000)
    desk = page.locator(".direct-desk")
    feed = desk.locator(".unified-list")
    pane = feed.locator(".live-rows")
    rows = feed.locator('.live-rows[aria-busy="false"] .live-row')
    search = feed.get_by_label("搜索全部会话", exact=True)
    account = feed.get_by_label("收件箱账号", exact=True)
    thread = desk.locator(".direct-thread")
    editor = thread.get_by_label("回复草稿", exact=True)
    a, b = "林晨 · 助理 A", "林晨 · 助理 B"

    def pending(action, query):
        hold(page, action, query)
        search.fill(query)
        expect(page.locator("body")).to_have_attribute("data-search-held", "true")
        expect(pane).to_have_attribute("aria-busy", "true")
        expect(pane).to_have_attribute("inert", "")
        search.press("Enter")
        expect(thread).to_have_count(0)

    def stable(*titles):
        expect(pane).to_have_attribute("aria-busy", "false")
        available = rows.evaluate_all("els => els.map(el => el.title)")
        assert sorted(available) == sorted(titles), available
        assert not feed.locator(".unified-error").count()
        assert not thread.count()

    def unread(state):
        return {(item["role"], item["account"]): item["unread"] for item in state["accountUnread"]}

    def release_after(*titles):
        stable(*titles)
        # Catch even a transient replacement between the two frames of release().
        pane.evaluate("""el => {
            const keys = () => JSON.stringify([...el.querySelectorAll('.live-row')].map(e => e.dataset.key))
            const before = keys()
            window.staleRow = false
            window.rowWatch = new MutationObserver(() => {
                if (keys() !== before) window.staleRow = true
            })
            window.rowWatch.observe(el, {childList:true, subtree:true, attributes:true, attributeFilter:['data-key']})
        }""")
        release(page)
        assert not page.evaluate("() => {window.rowWatch.disconnect(); return window.staleRow}")
        stable(*titles)

    try:
        login(page)
        with workspace(home) as call:
            before = call("chat.unread", byAccount=True)
            assert before["chatUnread"]["assistant"] == 4 and before["chatUnread"]["support"] == 1
            assert unread(before) == {("assistant", "A"): 2, ("assistant", "B"): 2, ("support", "S"): 1}
            stable(a, b, "孙悦 · 助理 A", "程颖 · 助理 B")
            pending("workspace.snapshot", "孙悦")
            search.fill("林")
            search.fill("林晨")
            release_after(a, b)
            expect(search).to_be_focused()
            expect(feed.get_by_title(a, exact=True)).to_contain_text("草稿 A")
            expect(feed.get_by_title(b, exact=True)).to_contain_text("草稿 B")

            # The same query exists on both accounts. Change just its scope.
            account.select_option("assistant/A")
            stable(a)
            pending("assistant.coverage", "林")
            account.select_option("assistant/B")
            release_after(b)
            expect(account).to_have_value("assistant/B")
            expect(rows).to_contain_text("草稿 B")
            pending("workspace.snapshot", "程颖")
            desk.locator('.direct-channels [data-role="support"]').click()
            release_after("售后咨询 · 客服 S")
            expect(search).to_have_value("")
            pending("assistant.rooms", "售后")
            page.keyboard.press("Alt+1")
            search.fill("5550103")
            release_after("孙悦 · 助理 A")
            expect(search).to_have_value("5550103")
            assert call("chat.unread", byAccount=True) == before
            for code, target in targets.items():
                assert call("workspace.thread", **target)["draft"] == f"草稿 {code}"
            print("PASS late private, pending-contact and room searches; unread and drafts unchanged", flush=True)

            # A search must not throw away the editor before a draft write succeeds.
            search.fill("林晨")
            stable(a, b)
            feed.get_by_title(b, exact=True).click()
            expect(editor).to_have_value("草稿 B")
            page.evaluate("""() => {
                const dispatch = window.dispatch
                window.dispatch = req => req.action === 'workspace.draft' && window.rejectWrite
                    ? Promise.resolve({id:req.id,error:'模拟写入失败'}) : dispatch(req)
                window.rejectWrite = true
            }""")
            editor.fill("仍在编辑 B")
            search.fill("孙悦")
            expect(rows).to_have_attribute("title", "孙悦 · 助理 A")
            expect(page.get_by_role("alert").filter(has_text="草稿未保存")).to_be_visible()
            expect(editor).to_have_value("仍在编辑 B")
            expect(thread).to_contain_text("B 的来信")
            assert call("workspace.thread", **targets["B"])["draft"] == "草稿 B"
            page.evaluate("window.rejectWrite = false")
            hold(page, "workspace.draft", None)
            search.fill("林")
            expect(page.locator("body")).to_have_attribute("data-search-held", "true")
            search.fill("林晨")
            expect(search).to_have_value("林晨")
            expect(editor).to_have_value("仍在编辑 B")
            release(page)
            expect(thread).to_have_count(0)
            stable(a, b)
            expect(feed.get_by_title(b, exact=True)).to_contain_text("仍在编辑 B")
            assert call("workspace.thread", **targets["B"])["draft"] == "仍在编辑 B"
            assert call("workspace.thread", **targets["A"])["draft"] == "草稿 A"
            final = call("chat.unread", byAccount=True)
            assert final["chatUnread"]["assistant"] == 3 and final["chatUnread"]["support"] == 1
            assert unread(final) == {**unread(before), ("assistant", "B"): 1}
            print("PASS rejected write kept B editable; typing during retry saved B only, with one read", flush=True)
        assert not page.evaluate("window.testWebCalls")
        assert not errors, errors
    finally:
        context.close()
        process.stdin.close()
        process.wait(timeout=20)


if __name__ == "__main__":
    with TemporaryDirectory() as home, sync_playwright() as pw:
        targets = seed(home)
        browser = pw.chromium.launch(executable_path=which("chromium"))
        try:
            check(browser.new_context(offline=True, viewport={"width": 1500, "height": 950}), home, targets)
        finally:
            browser.close()
    print("PASS direct inbox delayed replies and failed draft retention during search")
