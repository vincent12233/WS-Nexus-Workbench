"""Text marks, lists, links and cards in the direct chats, as on the phone. The stored and sent text keeps every mark. Offline only."""
from pathlib import Path
from shutil import which
from tempfile import TemporaryDirectory
from time import time
import sys

from playwright.sync_api import expect, sync_playwright
from capture import PASSWORD, workspace
from device import CONTACT, SELF
from device_direct import temporary_device, until
from device_history import HistoryDevice
from direct_groups import bind
from workbench_media import HELD
from workbench_modes import workbench

RICH = "*今日满减* _限今天_，原价 ~100~\n- 第一项\n- *第二项*\n> 昨天的话\n`CODE*1*` 3*4=12"


def check(context, home, runtime):
    with workspace(home, create=True) as call:
        bind(call, "A", "assistant")
        call("assistant.authorize", account="A", archive=True, media=True)
        call("desk.save", revision=0, options={"start": "chat"})
    device = HistoryDevice(runtime).profile(SELF, qr=True)
    context.grant_permissions(["clipboard-read", "clipboard-write"])
    page, process, errors = workbench(context, home, device=True)
    page.set_default_timeout(13000)
    expect.set_options(timeout=13000)
    desk = page.locator(".direct-desk")
    thread = desk.locator(".direct-thread")
    modal = page.locator("dialog[open]").last
    editor = thread.get_by_label("回复草稿", exact=True)
    bubble = lambda text: thread.locator(".message").filter(has_text=text)
    button = lambda label, area=thread: area.get_by_role("button", name=label, exact=True)
    row = desk.locator(".live-row")

    def shot(name):
        if len(sys.argv) > 1:
            page.screenshot(path=str(Path(sys.argv[1]) / (name + ".png")), animations="disabled")

    def select(text):
        editor.evaluate("""(el, text) => {
          const at = el.value.indexOf(text)
          el.focus()
          el.setSelectionRange(at, at + text.length)
        }""", text)

    try:
        page.locator("input[name=password]").fill(PASSWORD)
        button("解锁并进入", page).click()
        if page.locator(".live-focus").is_visible():
            page.locator(".live-focus").click()
        button("关联设备", desk).click()
        page.locator('[data-connect-account="A"]').click()
        button("扫码登录 WhatsApp", modal).click()
        expect(modal.get_by_alt_text("本机会话配对码")).to_be_visible()
        device.emit("online")
        expect(modal).not_to_be_visible()
        until(lambda: device.commands("sync-settings"))
        device.emit("archive-ready")
        device.private("普通 2*3*4 snake_case", key="PLAIN")
        device.private(RICH, key="RICH")
        device.private("看 https://example.com/a_b_c?x=1，还有 www.example.org。", key="LINK")
        device.private("仿冒 https://аpple.com/login 和 https://bank.com@evil.test/x", key="FAKE")
        expect(row).to_contain_text("仿冒")
        row.click()
        expect(editor).to_be_editable()

        # Marks are drawn, and text that only looks like a mark is left alone.
        rich = bubble("今日满减")
        expect(rich.locator("strong")).to_have_text(["今日满减", "第二项"])
        expect(rich.locator("em")).to_have_text("限今天")
        expect(rich.locator("s")).to_have_text("100")
        expect(rich.locator(".message-item")).to_have_count(2)
        expect(rich.locator("blockquote")).to_have_text("昨天的话")
        expect(rich.locator("code")).to_have_text("CODE*1*")
        expect(rich).to_contain_text("3*4=12")
        expect(bubble("普通")).to_contain_text("普通 2*3*4 snake_case")
        expect(bubble("普通").locator("strong,em,s")).to_have_count(0)
        shot("formatting")

        # A link shows its real destination first. Nothing is opened from the workbench.
        link = bubble("看 ").locator(".message-link")
        expect(link).to_have_text(["https://example.com/a_b_c?x=1", "www.example.org"])
        link.first.click()
        expect(modal).to_contain_text("example.com")
        expect(modal.get_by_role("alert")).to_have_count(0)
        shot("link")
        button("复制链接", modal).click()
        expect(modal).not_to_be_visible()
        assert page.evaluate("navigator.clipboard.readText()") == "https://example.com/a_b_c?x=1"
        fake = bubble("仿冒").locator(".message-link")
        expect(fake).to_have_count(1)
        fake.click()
        expect(modal).to_contain_text("xn--")
        expect(modal.get_by_role("alert")).to_contain_text("仿冒")
        page.keyboard.press("Escape")
        expect(modal).not_to_be_visible()
        assert len(context.pages) == 1

        # The keys of WhatsApp Web mark the selected words. Without a selection they keep their workbench meaning.
        editor.fill("今天 优惠 有效")
        select("优惠")
        page.keyboard.press("Control+b")
        expect(editor).to_have_value("今天 *优惠* 有效")
        page.keyboard.press("Control+i")
        expect(editor).to_have_value("今天 _*优惠*_ 有效")
        page.keyboard.press("Control+i")
        page.keyboard.press("Control+b")
        expect(editor).to_have_value("今天 优惠 有效")
        page.keyboard.press("Control+Shift+x")
        expect(editor).to_have_value("今天 ~优惠~ 有效")
        page.keyboard.press("Control+z")
        expect(editor).to_have_value("今天 优惠 有效")
        expect(editor).to_be_visible()
        editor.fill("")

        # A card says that it arrived and where to read it. It has no text to quote.
        device.private("[名片，请在手机上查看]", key="CARD", at=int(time()) + 1)
        card = bubble("名片，请在手机上查看")
        expect(card.locator(".privacy-notice")).to_have_text("名片，请在手机上查看")
        expect(button("引用回复", card)).to_have_count(0)
        expect(button("引用回复", bubble("普通"))).to_have_count(1)
        shot("card")

        # The list preview has no marks either. The phone's own text is never changed.
        device.private("*重点* _看这里_", key="LAST", at=int(time()) + 2)
        expect(row).to_contain_text("对方：重点 看这里")
        assert row.locator("small[title]").first.get_attribute("title") == "*重点* _看这里_"
        assert not device.commands("send") and not errors, errors
    except Exception:
        print(errors, page.locator("body").inner_text()[-1100:])
        shot("error")
        raise
    finally:
        context.close()
        process.stdin.close()
        process.wait(timeout=20)


if __name__ == "__main__":
    with TemporaryDirectory() as home, temporary_device(HELD) as runtime, sync_playwright() as pw:
        browser = pw.chromium.launch(executable_path=which("chromium"))
        check(browser.new_context(offline=True, viewport={"width": 1500, "height": 950}), home, runtime)
        browser.close()
    print("PASS text marks, lists, quotes and links are drawn without changing the text, links only show and copy their real address, cards arrive without content")
