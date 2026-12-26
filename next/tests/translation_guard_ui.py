"""Reply language, translation differences, phrase search and Enter safety over a loopback-only sender."""
import shutil
import sys
from pathlib import Path
from tempfile import TemporaryDirectory

from playwright.sync_api import expect, sync_playwright

from capture import PASSWORD, group_chat, workspace
from desktop import connect
from device import CONTACT, account, jid, message, server
from send_live import Replies, online

PHRASES = ["您好，请问有什么可以帮您？", "Minimum deposit is 5000", "/start 使用说明", "Please send your deposit receipt"]
DRAFT = "最低入金 5000，详情 https://a.example/x"
SENT = "Minimum deposit is 5000, see https://a.example/x"
shots = Path(sys.argv[1]) if len(sys.argv) > 1 and not sys.argv[1].startswith("-") else None


def check(context, home, mock):
    with workspace(home, create=True) as call:
        account(call)
        call("assistant.authorize", account="A", archive=True, media=True, model=True)
        person = group_chat(call, account="A", name="印地语客户", phone=CONTACT)
        for text in PHRASES:
            call("assistant.message", threadId=person["threadId"], op="phrase", value=text)
        identity = dict(threadId=person["threadId"], account="A", customerId=person["id"])

    page, proc, errors = connect(context, home, secure=True)
    page.set_default_timeout(20000)
    expect.set_options(timeout=20000)
    chat = page.locator("[data-screen=chat]")
    assistant = page.locator("[data-screen=assistant]")
    dialog = page.locator("dialog[open]").last

    def api(action, **args):
        data = page.evaluate("([action,args])=>dispatch({id:41945,action,args,session:window.sessionId})", [action, args])
        assert "error" not in data, data
        return data["result"]

    def click(label, area=page):
        area.get_by_role("button", name=label, exact=True).click()

    def snap(name):
        if shots:
            shots.mkdir(parents=True, exist_ok=True)
            page.screenshot(path=shots / f"{name}.png")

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
        click("解锁并进入")
        page.locator(".page-switch select").select_option("chat")
        page.locator(".live-focus").click()
        page.locator(".chat-private .person").first.click()
        ticket = online(api, mock)
        page.evaluate("window.dispatchEvent(new Event('nexus-devices'))")
        draft = chat.get_by_label("回复草稿", exact=True)
        picker = chat.get_by_role("listbox", name="匹配的常用语")
        options = picker.get_by_role("option")
        expect(chat.locator(".chat-connection")).to_contain_text("可发送")

        # The list opens from the shortcut row. Filtering, selection and Escape never submit.
        click("全部 4 条 /", chat)
        expect(options).to_have_count(4)
        expect(draft).to_be_focused()
        draft.press_sequentially("DEPOSIT")
        expect(options).to_have_text([PHRASES[3], PHRASES[1]])
        draft.press("ArrowDown")
        expect(options.nth(1)).to_have_attribute("aria-selected", "true")
        snap("phrase-picker")
        draft.press("Enter")
        expect(draft).to_have_value(PHRASES[1])
        expect(picker).to_have_count(0)
        draft.fill("/没有这条")
        expect(chat.locator(".reply-picker")).to_contain_text("没有匹配的常用语")
        draft.press("Enter")
        draft.press("Control+Enter")
        expect(draft).to_have_value("/没有这条")
        draft.press("Escape")
        expect(chat.locator(".reply-picker")).to_have_count(0)
        # A phrase that starts with the search key must be inserted, not reopened as a search.
        draft.fill("")
        draft.press_sequentially("/start")
        options.first.click()
        expect(draft).to_have_value(PHRASES[2])
        expect(picker).to_have_count(0)
        assert not mock.posts

        # The reply language follows the customer. Differences must be acknowledged.
        draft.fill(DRAFT)
        click("翻译草稿", chat)
        expect(dialog).to_contain_text("默认译为印地语（按客户近期来信推测，可修改）")
        guard = dialog.locator(".translation-check")
        replace = dialog.get_by_role("button", name="替换草稿", exact=True)
        field = dialog.get_by_label("译文", exact=True)
        field.fill("Minimum deposit is 50000, see https://a.example/x")
        expect(guard).to_contain_text("原文数字未在译文中找到 5000")
        expect(guard).to_contain_text("译文多出数字 50000")
        expect(replace).to_be_disabled()
        guard.get_by_role("checkbox").check()
        expect(replace).to_be_enabled()
        guard.get_by_role("checkbox").uncheck()
        snap("translation-check")
        guard.get_by_role("checkbox").check()
        field.fill("Minimum deposit is 50001, see https://a.example/x")
        expect(replace).to_be_disabled()
        field.fill(SENT)
        expect(guard).to_have_count(0)
        expect(replace).to_be_enabled()

        # The request form starts with the same language and stores the operator's choice.
        click("选择模型与语言", dialog)
        language = assistant.get_by_label("目标语言")
        expect(language).to_have_value("印地语")
        expect(assistant).to_contain_text("按客户近期来信推测，请核对")
        snap("reply-language")
        assistant.get_by_label("模型名称").fill("test-model")
        submit = assistant.get_by_role("button", name="外发预览", exact=True)
        language.fill("")
        expect(submit).to_be_disabled()
        language.fill("英语")
        submit.click()
        expect(dialog.locator(".as-preview")).to_contain_text("翻译为英语")
        click("确认保存待处理请求", dialog)
        expect(assistant.locator(".as-history")).to_contain_text("待接入")
        request = api("assistant.requests", threadId=identity["threadId"])["rows"][0]
        item = dict(threadId=identity["threadId"], id=request["id"])
        file = api("assistant.replyFile", **item, op="export")
        assert file["prompt"] == "翻译为英语\n" + DRAFT
        api("assistant.replyFile", **item, op="import", file=dict(file, answer=SENT.replace("5000", "500")))
        page.evaluate("window.dispatchEvent(new Event('focus'))")
        click("回到原会话", assistant)
        click("翻译草稿", chat)
        click("打开翻译请求", dialog)
        history = assistant.locator(".as-history")
        approve = history.get_by_role("button", name="标记已核对", exact=True)
        expect(history.locator(".translation-check")).to_contain_text("译文多出数字 500")
        expect(approve).to_be_disabled()
        history.get_by_label("核对后的译文").fill(SENT)
        expect(history.locator(".translation-check")).to_have_count(0)
        approve.click()
        history.get_by_role("button", name="用译文替换原草稿").click()
        click("回到原会话", assistant)
        expect(draft).to_have_value(SENT)
        assert not mock.posts

        # Sending stays the operator's action. The original draft is offered for the sent reply.
        draft.press("Enter")
        sent = chat.locator(".message").last
        expect(sent).to_contain_text(SENT)
        assert [body["text"] for _, body in mock.posts] == [SENT]
        expect(sent.locator(".translation")).to_have_count(0)
        click("翻译", sent)
        expect(field).to_have_value(DRAFT)
        expect(dialog).to_contain_text("已带入这条回复翻译前的原稿，请核对。")
        click("保存译文", dialog)
        expect(sent.locator(".translation")).to_have_text(DRAFT)
        snap("sent-original")
        page.set_viewport_size({"width": 390, "height": 844})
        draft.fill("/")
        expect(options).to_have_count(4)
        assert picker.evaluate("el=>el.scrollWidth<=el.clientWidth+1")
        snap("phrase-picker-narrow")
        api("device.stop", ticket=ticket)
        assert len(mock.posts) == 1 and not errors, errors
    finally:
        page.close()
        proc.stdin.close()
        proc.wait(timeout=15)


if __name__ == "__main__":
    with sync_playwright() as pw, TemporaryDirectory() as home, server() as mock:
        browser = pw.chromium.launch(executable_path=shutil.which("chromium"))
        mock.RequestHandlerClass = Replies
        mock.posts, mock.code, mock.delay = [], 200, False
        mock.messages[jid(CONTACT)] = [message(CONTACT, "ask", "मुझे निवेश के बारे में जानकारी चाहिए")]
        check(browser.new_context(offline=True, viewport={"width": 1366, "height": 824}), home, mock)
        browser.close()
    print("PASS reply language, translation differences, phrase search and Enter safety")
