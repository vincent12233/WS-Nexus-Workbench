"""Phrase search in an unmatched private chat. The list must never submit through the loopback sender."""
import shutil
from tempfile import TemporaryDirectory

from playwright.sync_api import expect, sync_playwright

from capture import PASSWORD, group_chat, workspace
from desktop import connect
from device import CONTACT, account, jid, message, server
from send_live import Replies, online


def check(context, home, mock):
    with workspace(home, create=True) as call:
        account(call)
        call("assistant.authorize", account="A", archive=True, media=True)
        # Phrases belong to the assistant account, not to a customer.
        person = group_chat(call, account="A", name="其他客户", phone="+12025550188")
        for text in ["Hello there", "Minimum deposit is 5000"]:
            call("assistant.message", threadId=person["threadId"], op="phrase", value=text)

    page, proc, errors = connect(context, home, secure=True)
    page.set_default_timeout(20000)
    expect.set_options(timeout=20000)
    chat = page.locator("[data-screen=chat]")

    def api(action, **args):
        data = page.evaluate("([action,args])=>dispatch({id:41945,action,args,session:window.sessionId})", [action, args])
        assert "error" not in data, data
        return data["result"]

    try:
        page.evaluate("""() => {
            const original = window.dispatch
            window.dispatch = async req => {
              const response = await original(req)
              if (response.result?.session) window.sessionId = response.result.session
              return response
            }
        }""")
        page.locator("input[name=password]").fill(PASSWORD)
        page.get_by_role("button", name="解锁并进入", exact=True).click()
        page.locator(".page-switch select").select_option("chat")
        page.locator(".live-focus").click()
        ticket = online(api, mock)
        assert api("assistant.pending", account="A", phone=CONTACT)["total"] == 1
        page.evaluate("window.dispatchEvent(new Event('nexus-devices'));window.dispatchEvent(new Event('focus'))")
        chat.locator(".person").filter(has_text=CONTACT).click()
        draft = chat.get_by_label("回复草稿", exact=True)
        options = chat.get_by_role("listbox", name="匹配的常用语").get_by_role("option")
        draft.fill("/deposit")
        expect(options).to_have_text(["Minimum deposit is 5000"])
        draft.press("Enter")
        expect(draft).to_have_value("Minimum deposit is 5000")
        expect(options).to_have_count(0)
        draft.fill("/none")
        expect(chat.locator(".reply-picker")).to_contain_text("没有匹配的常用语")
        draft.press("Enter")
        page.wait_for_timeout(500)
        assert not mock.posts
        draft.fill("/hello")
        draft.press("Tab")
        expect(draft).to_have_value("Hello there")
        draft.press("Enter")
        expect(draft).to_have_value("")
        assert [body["text"] for _, body in mock.posts] == ["Hello there"]
        api("device.stop", ticket=ticket)
        assert not errors, errors
    finally:
        page.close()
        proc.stdin.close()
        proc.wait(timeout=15)


if __name__ == "__main__":
    with sync_playwright() as pw, TemporaryDirectory() as home, server() as mock:
        browser = pw.chromium.launch(executable_path=shutil.which("chromium"))
        mock.RequestHandlerClass = Replies
        mock.posts, mock.code, mock.delay = [], 200, False
        mock.messages[jid(CONTACT)] = [message(CONTACT, "ask", "Hi")]
        check(browser.new_context(offline=True, viewport={"width": 1366, "height": 824}), home, mock)
        browser.close()
    print("PASS phrase search in an unmatched chat")
