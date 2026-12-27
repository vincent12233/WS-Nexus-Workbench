"""Delayed chat navigation and background bursts on real, disposable desktop data."""
from shutil import which
from tempfile import TemporaryDirectory

from playwright.sync_api import expect, sync_playwright

from capture import PASSWORD, workspace
from desktop import connect
from live_inbox import DAY, record, seed


def check(home, browser):
    items = seed(home)
    with workspace(home) as call:
        group = call("groups.save", name="测试群", externalId="test-burst")
        batch = [dict(name=f"会员测试 {i:02}", phone=f"0960099{i:03}") for i in range(62)]
        call("groups.roster", groupId=group["id"], batch="客户批次", stamp="2025-01-02 12:00:00", rows=batch)
        for i, person in enumerate(batch):
            call("assistant.import", account="A", phone=person["phone"], privateConfirmed=True,
                 rows=[dict(stamp=f"{DAY} 09:00", body=f"未读原文 {i}",
                            direction="来信", external=f"refresh-{i}")])
        assert len(call("workspace.snapshot", limit=60)["contacts"]) == 60
        unread = call("chat.unread")["assistant"]
        for i in range(15):
            record(call, items["新德里交流 01"], "Priya", f"列表补收 {i}")
        for i in range(70):
            key = dict(role="support", account="S", name=f"批次交流群 {i:02}")
            call("assistant.room", op="create", **key)
        context = browser.new_context(offline=True, viewport=dict(width=1366, height=768))
        page, process, errors = connect(context, home)
        try:
            page.locator("input[name=password]").fill(PASSWORD)
            page.get_by_role("button", name="解锁并进入", exact=True).click()
            page.locator("nav [data-page=chat]").click()
            page.locator(".live-mode").get_by_text("四栏总览", exact=True).click()
            assistant = page.locator(".live-column[data-role=assistant]")
            support = page.locator(".live-column[data-role=support]")
            expect(support.locator(".live-row")).to_have_count(76, timeout=12000)
            pane = support.locator(".live-rows")
            pane.evaluate("el=>el.scrollTop=el.scrollHeight")
            expect(support.locator(".live-row").last).to_be_in_viewport()
            page.evaluate("""() => {
                const measure=Element.prototype.getBoundingClientRect
                window.measures=0
                Element.prototype.getBoundingClientRect=function() {
                    if(this.matches('.live-column[data-role=support] .live-row'))window.measures++
                    return measure.call(this)
                }
            }""")
            record(call, items["核心会员 01"], "Priya", "跨频道新消息")
            expect(page.locator(".live-column[data-role=vip]")).to_contain_text("跨频道新消息", timeout=15000)
            idle = page.evaluate("measures")
            page.evaluate("measures=0")
            record(call, items["新德里交流 01"], "Priya", "同频道新消息")
            expect(support.locator(".live-row").first).to_contain_text("同频道新消息", timeout=15000)
            reorder = page.evaluate("measures")
            print("row measurements", idle, reorder, flush=True)

            # A contact outside the first 60 needs an additional snapshot.
            assistant.locator("input").fill("Riya Shah")
            expect(assistant.locator(".live-row")).to_have_count(1)
            page.evaluate("""() => {
                const dispatch=window.dispatch
                const held=new Promise(resolve=>window.releaseContact=resolve)
                window.dispatch=async req=>{
                    const reply=await dispatch(req)
                    if(req.action==='workspace.snapshot' && req.args.threadId && req.args.contactsOnly) {
                        document.documentElement.dataset.held='yes'
                        await held
                        requestAnimationFrame(()=>requestAnimationFrame(()=>{
                            document.documentElement.dataset.released='yes'
                        }))
                    }
                    return reply
                }
            }""")
            assistant.locator(".live-row").click()
            expect(page.locator("html")).to_have_attribute("data-held", "yes")
            page.keyboard.press("Alt+2")
            support_tab = page.locator(".live-channels [data-role=support]")
            expect(support_tab).to_have_attribute("aria-pressed", "true")
            expect(page.locator(".chat-seats .person").first).to_be_visible()
            page.evaluate("releaseContact()")
            expect(page.locator("html")).to_have_attribute("data-released", "yes")
            expect(page.locator(".live-channels [data-role=assistant]")).to_have_attribute("aria-pressed", "false")
            expect(support_tab).to_have_attribute("aria-pressed", "true", timeout=1000)
            assert call("chat.unread")["assistant"] == unread
            assert idle == 0 and reorder < 16, (idle, reorder)
            # A native scroll event is queued until the next frame. Simulate
            # scrolling exactly when an unrelated revision updates the room.
            page.locator(".chat-seats .person").filter(has_text="新德里交流 01").click()
            messages = page.locator(".chat-seats .messages")
            expect(messages).to_contain_text("同频道新消息")
            page.evaluate("""() => {
                const dispatch=window.dispatch
                window.dispatch=async req=>{
                    const reply=await dispatch(req)
                    if(req.action==='assistant.room' && !req.args.op && !('offset' in req.args)
                            && !document.documentElement.dataset.scrolled) {
                        const pane=document.querySelector('.chat-seats .messages')
                        pane.scrollTop=0
                        document.documentElement.dataset.scrolled='yes'
                    }
                    return reply
                }
            }""")
            record(call, items["核心会员 01"], "Priya", "其他频道收到新消息")
            expect(page.locator("html")).to_have_attribute("data-scrolled", "yes", timeout=12000)
            expect(messages).to_have_class("messages scrolled-away")
            assert messages.evaluate("el=>el.scrollTop") < 8
            assert not errors, errors
        finally:
            page.close()
            process.stdin.close()
            process.wait(timeout=10)
            context.close()


if __name__ == "__main__":
    with TemporaryDirectory() as home, sync_playwright() as pw:
        browser = pw.chromium.launch(executable_path=which("chromium"))
        check(home, browser)
        browser.close()
    print("PASS delayed selection cannot hijack another channel, bounded reflow, room scroll preserved")
