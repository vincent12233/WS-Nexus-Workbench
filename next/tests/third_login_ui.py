"""Grant, receive and reply as a third-party account with an offline browser and a fake phone."""
from shutil import which
from tempfile import TemporaryDirectory

from playwright.sync_api import expect, sync_playwright

from capture import PASSWORD, workspace
from desktop import connect
from device import CONTACT, OTHER, SELF
from device_archive import click
from device_direct import temporary_device, until
from device_history import HistoryDevice
from direct_groups import bind
from visible_receipts import SCRIPT


def check(context, home, runtime, automatic=False):
    with workspace(home, create=True) as call:
        bind(call, "A", "assistant")
        call("assistant.authorize", account="A", archive=True)
        bind(call, "T", "third")
        call("customers.save", name="已匹配客户", phone=OTHER)

    device = HistoryDevice(runtime).profile(SELF)
    page, process, errors = connect(context, home)
    page.set_default_timeout(18000)
    expect.set_options(timeout=18000)
    setup = page.get_by_role("dialog", name="接收三方私聊 · T")
    grant = page.get_by_role("dialog", name="三方私聊授权")
    account = page.locator("[data-screen=accounts] .account-card").filter(has_text="测试设备-T")
    chat = page.locator(".chat-private")
    editor = chat.locator(".compose").get_by_label("回复草稿", exact=True)
    messages = chat.locator(".messages")

    def reply(index, phone, text):
        editor.press("Enter")
        def outgoing():
            commands = device.commands("send")
            if len(commands) > index:
                return commands[index]
            page.wait_for_timeout(50)
        command = until(outgoing)
        assert command["phone"] == phone and command["text"] == text, command
        device.private(text, phone=phone, key=command["id"], outgoing=True, ack=3)
        device.emit("private-sent", id=command["id"])
        expect(editor).to_have_value("")
        expect(messages.get_by_text(text, exact=True)).to_have_count(1)
        assert len(device.commands("send")) == index + 1

    try:
        page.locator("input[name=password]").fill(PASSWORD)
        click("解锁并进入", page)
        # Visit the board before the first third-party grant, caching local-only mode.
        page.locator(".page-switch select").select_option("chat")
        page.locator(".live-mode").get_by_text("四栏总览", exact=True).click()
        third = page.locator('.live-column[data-role="third"]')
        expect(third).to_be_visible()
        click("更多模块", page)
        page.locator("[data-launch=accounts]").click()
        click("设备登录", account)
        click("检查三方授权", setup)
        expect(grant.get_by_label("授权账号")).to_have_value("T")
        expect(grant.get_by_label("允许 AI 分析")).to_have_count(0)
        grant.get_by_label("允许保存三方私聊记录").check()
        click("保存设置", grant)
        click("手动设置（可选）", setup)
        setup.get_by_label("本人登录号码").fill(SELF)
        # Account management and the inbox should open the same full-range
        # picker. Nothing is read until the user confirms the scope.
        assert setup.get_by_label("接收范围").input_value() == "all"
        assert not device.commands("sync-settings")
        page.evaluate("""() => {
            const dispatch = window.dispatch
            window.historyGrants = []
            window.dispatch = request => {
                if (['device.probe', 'device.start'].includes(request.action))
                    window.historyGrants.push([request.action, request.args.requestHistory])
                return dispatch(request)
            }
        }""")
        permission = setup.get_by_label("我允许检查此会话的登录身份")
        expect(permission).not_to_be_checked()
        permission.check()
        setup.get_by_label("接收范围").select_option("single")
        expect(permission).not_to_be_checked()
        setup.get_by_label("接收范围").select_option("all")
        expect(permission).not_to_be_checked()
        permission.check()
        click("核对身份", setup)
        expect(setup.get_by_label("对照客户中心生成补档建议")).to_have_count(0)
        expect(setup.get_by_label("允许逐条发送")).not_to_be_checked()
        restore = setup.get_by_label("下次解锁自动恢复接收")
        expect(restore).to_be_checked()
        if not automatic:
            restore.uncheck()
        if automatic:
            setup.get_by_label("允许逐条发送").check()
            receipts = setup.get_by_label("本次连接自动回传私聊已读")
            expect(receipts).not_to_be_checked()
            receipts.check()
        setup.get_by_label("我确认这是三方 T 的账号").check()
        click("开始接收", setup)
        expect(setup).not_to_be_visible()
        until(lambda: device.commands("sync-settings"))
        device.emit("archive-ready")
        assert page.evaluate("window.historyGrants") == [["device.probe", True], ["device.start", True]]
        live = page.locator("[data-screen=accounts] .device-row").filter(has_text="三方 T")
        if not automatic:
            restore = live.get_by_label("下次解锁自动恢复接收")
            expect(restore).not_to_be_checked(timeout=5000)
            # The server persists the plan before the checkbox is committed.
            restore.click()
            expect(live).to_contain_text("已启用自动恢复")
            expect(restore).to_be_checked()
            restore.click()
            expect(live).not_to_contain_text("已启用自动恢复")
            expect(restore).not_to_be_checked()
        click("查看会话", live)
        expect(chat).to_be_visible()
        click("本机记录", page.locator(".live-tools"))
        expect(chat).not_to_be_visible()
        page.locator(".page-switch select").select_option("accounts")
        click("会话", account)
        expect(chat).to_be_visible()
        click("四栏总览", page.locator(".live-tools"))
        if automatic:
            page.evaluate("""() => {
                window.statusCalls = []
                const dispatch = window.dispatch
                window.dispatch = async request => {
                    const response = await dispatch(request)
                    if (['device.list','groupSync.list','desk.version'].includes(request.action))
                        window.statusCalls.push(request.action)
                    return response
                }
            }""")
            # A read on another linked device must repaint every badge without a click.
            def verify_badges(total):
                expect(page.locator(".live-total b")).to_have_text(str(total))
                expect(page.locator("nav [data-page=chat]")).to_have_attribute("aria-description", f"{total} 条未读消息")
                expect(page.locator(".live-channels [data-role=third] .live-count")).to_have_text(str(total))
            device.private("手机上已打开", key="T-PHONE")
            verify_badges(1)
            device.private("稍后来信", phone=OTHER, key="T-SECOND")
            verify_badges(2)
            device.emit("desktop-self-read", phone=CONTACT, id="T-PHONE", outgoing=False)
            verify_badges(1)
            expect(third.locator(".live-row").filter(has_text=CONTACT)).to_have_attribute("data-unread", "false")
            expect(third.locator(".live-row").filter(has_text="已匹配客户")).to_have_attribute("data-unread", "true")
            device.emit("desktop-self-read", phone=OTHER, id="T-SECOND", outgoing=False)
            expect(page.locator(".live-total b")).to_have_text("0")
            expect(page.locator(".live-channels [data-role=third] .live-count")).to_have_count(0)
            assert not device.commands("desktop-read")
            calls = page.evaluate("window.statusCalls")
            assert calls and set(calls) == {"desk.version"}, calls
        device.private("未匹配来信", key="T-NEW")
        device.private("已匹配来信", phone=OTHER, key="T-LINKED")
        expect(third.locator(".live-row")).to_have_count(2)
        expect(page.locator(".live-total b")).to_have_text("2")
        expect(page.locator('.live-column[data-role="assistant"] .live-row')).to_have_count(0)
        click("统一收件箱", page.locator(".live-tools"))
        feed = page.locator(".unified-list")
        expect(feed.get_by_label("会话来源")).to_have_value("third")
        expect(feed.locator(".live-row")).to_have_count(2)
        expect(feed).to_contain_text("未匹配来信")
        expect(feed).to_contain_text("已匹配来信")
        expect(messages).to_have_count(0)
        click("四栏总览", page.locator(".live-tools"))
        third.locator(".live-row").filter(has_text=CONTACT).click()
        expect(messages).to_contain_text("未匹配来信")
        if automatic:
            expect(page.locator(".live-total b")).to_have_text("1")
            assert until(lambda: device.commands("desktop-read"))[0]["originalId"] == "T-NEW"
            chat.locator(".person").filter(has_text="已匹配客户").click()
            expect(messages).to_contain_text("已匹配来信")
            expect(page.locator(".live-total b")).to_have_text("0")
            until(lambda: len(device.commands("desktop-read")) >= 2)
            assert [(m["phone"],m["originalId"]) for m in device.commands("desktop-read")] == [
                (CONTACT, "T-NEW"), (OTHER, "T-LINKED")]
            assert not device.commands("send") and not errors
            click("四栏总览", page.locator(".live-tools"))
            indicator = page.get_by_role("button", name="查看在线连接", exact=True)
            channel = page.get_by_role("button", name="切换到三方私聊", exact=True)
            device.emit("reconnecting")
            expect(indicator).to_contain_text("重连中")
            expect(channel).to_contain_text("重连中")
            expect(channel).to_have_attribute("data-issue", "true")
            device.emit("online")
            until(lambda: len(device.commands("sync-settings")) > 1)
            device.emit("archive-ready")
            # Reconnecting restores reception. The previous connection's read grant cannot be reused.
            expect(indicator).to_have_text("回传暂停")
            expect(channel).to_contain_text("回传暂停")
            expect(page.get_by_role("button", name="切换到助理私聊", exact=True)).not_to_contain_text("回传暂停")
            indicator.click()
            expect(live).to_contain_text("连接已更换，已读回传暂停")
            live.get_by_role("button", name="启用手动发送和手机已读同步").click()
            expect(live).to_contain_text("已开启私聊已读回传")
            page.locator(".page-switch select").select_option("chat")
            expect(indicator).to_contain_text("1 个账号已连接")
            expect(channel).to_contain_text("1 个连接")
            assert len(device.commands("desktop-read")) == 2 and not device.commands("send")
            device.emit("revoked")
            expect(channel).to_contain_text("已停止")
            expect(indicator).to_contain_text("已停止")
            expect(page.get_by_role("button", name="切换到助理私聊", exact=True)).not_to_contain_text("已停止")
            assert not errors, errors
            return
        assert not device.commands("desktop-read")
        editor.fill("pending reply")
        click("在线发送", chat)
        allow = page.get_by_role("dialog", name="开启在线回复")
        expect(allow).to_contain_text("三方 T")
        allow.get_by_label("允许本次连接逐条发送").check()
        click("开启在线回复", allow)
        expect(chat.locator(".compose")).to_contain_text("回车发送")
        assert not device.commands("send")
        reply(0, CONTACT, "pending reply")
        chat.locator(".person").filter(has_text="已匹配客户").click()
        expect(messages).to_contain_text("已匹配来信")
        expect(messages).not_to_contain_text("pending reply")
        original = messages.locator(".message").filter(has_text="已匹配来信")
        click("翻译", original)
        manual = page.get_by_role("dialog", name="翻译原文")
        expect(manual).to_contain_text("三方 T")
        manual.get_by_label("译文", exact=True).fill("Manual translation")
        expect(manual.get_by_role("button", name="选择模型与语言")).to_have_count(0)
        click("保存译文", manual)
        expect(original.locator(".translation")).to_have_text("Manual translation")
        editor.fill("linked reply")
        click("翻译草稿", chat)
        draft = page.get_by_role("dialog", name="翻译草稿")
        expect(draft).to_contain_text("三方 T")
        expect(draft.get_by_label("译文", exact=True)).to_be_visible()
        expect(draft.get_by_role("button", name="选择模型与语言")).to_have_count(0)
        click("取消", draft)
        reply(1, OTHER, "linked reply")
        click("更多模块", page)
        page.locator("[data-launch=assistant]").click()
        assistant = page.locator("[data-screen=assistant]")
        click("翻译", assistant)
        expect(assistant).to_contain_text("三方私聊仅支持在会话内手工录入译文")
        expect(assistant.get_by_role("button", name="助理授权")).to_have_count(0)
        expect(assistant.get_by_label("助手输入")).to_have_count(0)
        page.locator(".page-switch select").select_option("accounts")
        click("私聊授权", account)
        grant.get_by_label("允许保存三方私聊记录").uncheck()
        click("保存设置", grant)
        expect(grant).not_to_be_visible()
        expect(account.get_by_role("button", name="设备登录")).to_be_visible()
        assert not errors, errors
    finally:
        page.close()
        process.stdin.close()
        process.wait(timeout=15)


if __name__ == "__main__":
    with temporary_device(SCRIPT) as runtime, TemporaryDirectory() as home, sync_playwright() as playwright:
        browser = playwright.chromium.launch(executable_path=which("chromium"), args=["--no-sandbox"])
        check(browser.new_context(offline=True), home, runtime)
        with TemporaryDirectory() as additional:
            check(browser.new_context(offline=True), additional, runtime, automatic=True)
        browser.close()
    print("PASS third account grant, isolated inbox, reply authorization, pending and linked sends, revocation")
