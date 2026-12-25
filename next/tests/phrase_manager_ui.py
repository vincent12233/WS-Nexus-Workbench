"""Phrase manager: edit, paste, copy between accounts, and a name that must be completed before sending."""
import shutil
from tempfile import TemporaryDirectory

from playwright.sync_api import expect, sync_playwright

from capture import PASSWORD, group_chat, workspace
from desktop import connect, shots
from device import CONTACT, SELF, account, jid, message, server
from send_live import Replies, online

NAMED = "+12025550188"


def check(context, home, mock):
    with workspace(home, create=True) as call:
        account(call)
        call("assistant.authorize", account="A", archive=True, media=True)
        call("maintenance.account", operation="bind", code="B", role="assistant", binding="测试-B", nickname="小林", scope="all", transport="device")
        call("maintenance.account", operation="bind", code="T", role="third", binding="测试-T", scope="all", transport="device")
        person = group_chat(call, account="A", name="李雷", phone=NAMED)
        call("assistant.message", threadId=person["threadId"], op="phrase", value="Helo there")

    page, proc, errors = connect(context, home, secure=True)
    page.set_default_timeout(20000)
    expect.set_options(timeout=20000)
    chat = page.locator("[data-screen=chat]")
    dialog = page.get_by_role("dialog")

    def snap(name):
        if shots:
            page.wait_for_timeout(250)
            page.screenshot(path=shots / ("phrases-" + name + ".png"))

    def click(name, root=None):
        (root or dialog).get_by_role("button", name=name, exact=True).click()

    def api(action, expect_error="", **args):
        data = page.evaluate("([action,args])=>dispatch({id:41946,action,args,session:window.sessionId})", [action, args])
        if expect_error:
            assert expect_error in data.get("error", ""), data
            return None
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
        page.evaluate("window.dispatchEvent(new Event('nexus-devices'));window.dispatchEvent(new Event('focus'))")
        chat.locator(".person").filter(has_text="李雷").click()
        draft = chat.get_by_label("回复草稿", exact=True)

        # Fix a typo in place.
        click("管理常用语", chat)
        rows = dialog.get_by_role("list", name="常用语").get_by_role("listitem")
        expect(rows).to_have_count(1)
        click("编辑")
        dialog.get_by_label("修改常用语").fill("Hello there")
        click("保存")
        expect(rows.first).to_contain_text("Hello there")

        # A preview counts repeats before anything is written.
        click("批量粘贴")
        dialog.get_by_label("每行一条").fill("您好 {客户姓名}，我是 {助理名称}。\nHello there\n\nHi {客户姓名}, please wait.\nHi {客户姓名}, please wait.")
        expect(dialog.get_by_role("list", name="粘贴预览").get_by_role("listitem")).to_have_count(4)
        expect(dialog.get_by_role("status")).to_have_text("将添加 2 条，跳过 2 条")
        assert len(api("assistant.phrases", account="A")["phrases"]) == 1
        snap("paste")
        click("添加 2 条")
        expect(rows).to_have_count(3)
        snap("list")

        # Copying needs explicit phrases, accounts and a confirmation. Third-party accounts are not offered.
        click("复制到其他助理…")
        targets = dialog.get_by_role("group", name="目标账号")
        expect(targets.get_by_role("checkbox")).to_have_count(1)
        expect(targets).to_contain_text("B · 小林")
        expect(dialog.get_by_role("button", name="确认复制 0 条到 0 个账号")).to_be_disabled()
        dialog.get_by_role("group", name="要复制的常用语").get_by_label("Hello there").check()
        targets.get_by_role("checkbox").check()
        snap("copy")
        click("确认复制 1 条到 1 个账号")
        expect(dialog.get_by_role("status")).to_contain_text("已复制到 1 个账号")
        assert [p["body"] for p in api("assistant.phrases", account="B")["phrases"]] == ["Hello there"]
        assert not api("assistant.phrases", account="T")["phrases"]

        # Removing asks once more.
        rows.filter(has_text="Hello there").get_by_role("button", name="移除").click()
        click("保留")
        expect(rows).to_have_count(3)
        rows.filter(has_text="Hello there").get_by_role("button", name="移除").click()
        click("确认移除")
        expect(rows).to_have_count(2)
        click("完成")

        # The customer has a name. This account has no nickname, so that field stays and cannot be recorded.
        draft.fill("/您好")
        draft.press("Enter")
        expect(draft).to_have_value("您好 李雷，我是 {助理名称}。")
        gap = chat.locator(".phrase-gap")
        expect(gap).to_contain_text("{助理名称} 没有可用的名称")
        snap("gap")
        click("记录回复", chat)
        expect(page.get_by_text("尚未填写").first).to_be_visible()
        page.wait_for_timeout(500)
        assert not mock.posts
        expect(draft).to_have_value("您好 李雷，我是 {助理名称}。")
        click("定位", gap)
        page.keyboard.insert_text("小美")
        expect(draft).to_have_value("您好 李雷，我是 小美。")
        expect(gap).to_have_count(0)
        draft.fill("")

        # An unlinked number has no name. The core refuses the same draft on this route too.
        chat.locator(".person").filter(has_text=CONTACT).click()
        draft.fill("/please")
        draft.press("Enter")
        expect(draft).to_have_value("Hi {客户姓名}, please wait.")
        expect(gap).to_contain_text("{客户姓名}")
        draft.press("Enter")
        expect(page.get_by_text("尚未填写").first).to_be_visible()
        page.wait_for_timeout(500)
        assert not mock.posts
        click("定位", gap)
        page.keyboard.insert_text("friend")
        draft.press("Enter")
        expect(draft).to_have_value("")
        assert [body["text"] for _, body in mock.posts] == ["Hi friend, please wait."]
        click("管理常用语", chat)
        expect(rows).to_have_count(2)
        page.set_viewport_size({"width": 390, "height": 780})
        snap("narrow")
        assert page.evaluate("document.documentElement.scrollWidth<=innerWidth")
        click("完成")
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
    print("PASS phrase manager, copying and unfilled names")
