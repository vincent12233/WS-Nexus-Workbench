"""Exercise one shared customer and two identities in the direct Windows inbox."""
from shutil import which
from tempfile import TemporaryDirectory
from playwright.sync_api import expect, sync_playwright
from capture import PASSWORD, workspace
from device_history import seed_private
from direct_groups import bind
from workbench_modes import workbench


def check(context, home):
    with workspace(home, create=True) as call:
        first = seed_private(call)
        bind(call, "B", "assistant")
        call("assistant.authorize", account="B", archive=True)
        second = call("workspace.start", customerId=first["customerId"], account="B")
        for account, row in [("A", first), ("B", second)]:
            call("workspace.record", threadId=row["threadId"], outgoing=False, text="incoming-" + account)
            call("workspace.draft", threadId=row["threadId"], text="draft-" + account)
        call("desk.save", revision=0, options={"start": "chat"})
    page, process, errors = workbench(context, home)
    page.set_default_timeout(15000)
    chat = page.locator('[data-screen="chat"]')
    center = chat.locator(".chat-center")
    try:
        page.locator("input[name=password]").fill(PASSWORD)
        page.get_by_role("button", name="解锁并进入").click()
        expect(chat).to_be_visible(timeout=15000)
        if chat.locator(".live-focus").is_visible():
            chat.locator(".live-focus").click()
        for account in "AB" * 50:
            chat.get_by_title("测试联系人 · 助理 " + account, exact=True).click()
            expect(center.locator(".live-route")).to_contain_text("助理 " + account)
            expect(center.locator(".message")).to_contain_text("incoming-" + account)
            expect(center.get_by_label("回复草稿", exact=True)).to_have_value("draft-" + account)
            expect(center.get_by_label("外发译文")).to_have_count(0)
        assert not errors, errors
    except Exception:
        print(chat.inner_text()[-900:])
        raise
    finally:
        page.close()
        process.stdin.close()
        process.wait(timeout=15)


if __name__ == "__main__":
    with TemporaryDirectory() as home, sync_playwright() as pw:
        browser = pw.chromium.launch(executable_path=which("chromium"))
        check(browser.new_context(viewport=dict(width=1540,height=950)), home)
        browser.close()
    print("PASS 100 changes of assistant account with independent drafts and messages")
