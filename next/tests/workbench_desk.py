"""Exercise the single embedded inbox in a fresh and an upgraded local workspace."""
from argparse import ArgumentParser
from pathlib import Path
from shutil import which
from tempfile import TemporaryDirectory

from playwright.sync_api import expect, sync_playwright
from capture import PASSWORD, group_chat, workspace
from direct_groups import bind
from workbench_modes import workbench


def run(browser, home, fresh, shots):
    conversations = [
        ("Lin Chen", ["Could you send the updated quote?"]),
        ("Olivia Reid", ["Thank you!"]),
        ("Sofia Cruz", ["¿Cuándo llegará el paquete?"]),
        ("Mia Park", ["Sounds good. See you on Friday."]),
        ("Luca Romano", ["Grazie, a domani."]),
        ("Alex Miller", ["Hi, are the samples ready?", "Could you send two blue ones?",
                         "Yes, both samples are ready.", "I can ship them this afternoon.",
                         "Great, thank you! Could you send the tracking number when you have it?"])
    ]
    with workspace(home, create=True) as call:
        if not fresh:
            bind(call, "A", "assistant")
            call("assistant.authorize", account="A", archive=True)
            for idx, (name, lines) in enumerate(conversations):
                row = group_chat(call, name, "+120255501%02d" % idx)
                for i, line in enumerate(lines):
                    call("workspace.record", threadId=row["threadId"], text=line, outgoing=i in (2, 3))
        call("desk.save", revision=0, options={"start":"chat"})
    if not fresh:
        (Path(home) / "WSNexus-Next/workbench.mode").write_text("WSNexus.Workbench/1 chrome", encoding="ascii")
    context = browser.new_context(offline=True, viewport=dict(width=1520, height=946))
    page, process, errors = workbench(context, home)
    page.set_default_timeout(15000)
    expect.set_options(timeout=15000)

    def shot(label):
        if shots:
            page.screenshot(path=str(shots / (label + ".png")), animations="disabled")

    try:
        page.locator("input[name=password]").fill(PASSWORD)
        page.get_by_role("button", name="解锁并进入").click()
        desk = page.locator('[data-screen="chat"] .direct-desk')
        expect(desk).to_be_visible()
        expect(desk.locator("iframe,webview,.chrome-workspace,.wa-shell")).to_have_count(0)
        expect(desk.get_by_role("button", name="关联设备", exact=True)).to_be_visible()
        expect(desk.get_by_role("heading", name="聊天", exact=True)).to_be_visible()
        if fresh:
            login = desk.get_by_role("button", name="登录 WhatsApp 并同步私聊")
            expect(login).to_be_enabled()
            expect(desk.get_by_role("checkbox", name="接收私聊附件")).not_to_be_checked()
            shot("login")
            desk.get_by_role("button", name="其他账号", exact=True).click()
            expect(page.get_by_role("button", name="扫码登录 WhatsApp", exact=True)).to_be_visible()
            wizard = page.get_by_role("dialog", name="添加 WhatsApp")
            expect(wizard.get_by_role("group", name="WhatsApp 账号用途")).not_to_be_visible()
            expect(wizard.get_by_role("textbox")).to_have_count(0)
            shot("add-account")
            wizard.get_by_role("checkbox", name="接收私聊附件").check()
            wizard.locator("summary").first.click()
            wizard.get_by_role("button", name="客服群聊", exact=True).click()
            expect(wizard.get_by_role("checkbox")).to_have_count(0)
            expect(wizard).to_contain_text("全部群聊")
            wizard.get_by_role("button", name="普通助理", exact=True).click()
            expect(wizard.get_by_role("checkbox", name="接收私聊附件")).not_to_be_checked()
            page.keyboard.press("Escape")
            expect(page.locator("dialog[open]")).to_have_count(0)
            for role, label, purpose in (("三方", "私聊", "独立私聊"), ("客服", "群聊", "自动接收全部群"),
                                         ("VIP", "群聊", "自动接收全部群")):
                desk.get_by_role("button", name="查看" + role + "消息", exact=True).click()
                expect(desk.get_by_role("heading", name="登录" + role + "账号")).to_be_visible()
                desk.get_by_role("button", name="登录 WhatsApp 并同步" + label).click()
                expect(wizard.locator("summary")).to_contain_text(purpose)
                wizard.locator("summary").click()
                expect(wizard.locator(".wa-roles [aria-pressed=true]")).to_contain_text(role)
                page.keyboard.press("Escape")
                expect(wizard).to_have_count(0)
        else:
            rows = desk.locator(".unified-list .live-row")
            expect(rows).to_have_count(len(conversations))
            search = desk.get_by_label("搜索全部会话")
            search.fill("Luca")
            expect(rows).to_have_count(1)
            expect(rows).to_contain_text("Grazie")
            search.fill("")
            expect(rows).to_have_count(len(conversations))
            desk.get_by_title("Alex Miller · 助理 A", exact=True).click()
            expect(desk.locator(".direct-thread .message")).to_have_count(5)
            expect(desk.locator(".details")).not_to_be_visible()
            desk.get_by_label("回复草稿", exact=True).fill("Of course. I'll send it here.")
            shot("chat")
            desk.get_by_role("button", name="客户资料", exact=True).click()
            expect(desk.locator(".details")).to_contain_text("Alex Miller")
            shot("profile")
            desk.get_by_role("button", name="关闭资料", exact=True).click()
            expect(desk.locator(".details")).not_to_be_visible()
            page.set_viewport_size(dict(width=1030, height=740))
            expect(desk.get_by_label("回复草稿", exact=True)).to_have_value("Of course. I'll send it here.")
            shot("chat-small")
        assert page.evaluate("window.testWebCalls") == []
        assert len(context.pages) == 1 and not errors, errors
    except Exception:
        print(errors, page.locator("body").inner_text()[-900:])
        shot("desk-error")
        raise
    finally:
        context.close()
        process.stdin.close()
        process.wait(timeout=15)


if __name__ == "__main__":
    parser = ArgumentParser()
    parser.add_argument("shots", type=Path, nargs="?")
    args = parser.parse_args()
    if args.shots:
        args.shots.mkdir(parents=True, exist_ok=True)
    with sync_playwright() as pw:
        browser = pw.chromium.launch(executable_path=which("chromium"))
        for fresh in (True, False):
            with TemporaryDirectory() as home:
                run(browser, home, fresh, args.shots)
        browser.close()
    print("PASS single embedded desk, clean setup, old Chrome preferences, history, filtering and profile")
