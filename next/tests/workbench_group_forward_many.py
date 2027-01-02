"""Forward several group messages to another group of the same seat, one reviewed message each. Synthetic devices only."""
from pathlib import Path
from shutil import which
import subprocess
import sys
from time import time
from unittest.mock import patch

from playwright.sync_api import expect, sync_playwright

import desktop
from base64 import b64encode
from capture import PASSWORD
from direct_groups import FAKE, Fixture, bind, open_seat
from seat_online import FIRST, SECOND, SELF, TITLE, draft, wait, watch
from workbench_media_core import run_fixture

shots = Path(sys.argv[1]) if len(sys.argv) > 1 else None


def verify(call, runtime):
    """Leave one own file in the first group and let the window restore the connection."""
    bind(call, "S", "support")
    device = Fixture(runtime)
    seat = open_seat(call, device, "S", "support", SELF, send=True, send_files=True)
    room, _ = watch(call, seat, FIRST), watch(call, seat, SECOND)
    row = call("device.poll", **seat)
    room |= dict(generation=row["generation"], approval=row["approval"], title=TITLE, expectedSender=SELF)
    call("seat.enableText", **room, sendFiles=True, confirm=True)
    content = draft(call, room, "本周价目")
    file = dict(filename="价目.txt", data=b64encode(b"price").decode(), caption="本周价目")
    sending = dict(content, file=file, operation=call("seat.prepare", **content, file=file)["operation"], confirm=True)
    call("seat.send", **sending)
    assert wait(lambda: call("seat.poll", **sending), lambda r: r["phase"] != "sending")["phase"] == "sent"
    call("device.autoResume", ticket=seat["ticket"], generation=row["generation"], account="S", role="support",
         enabled=True, confirm=True)


def ui(home, binary, env):
    device = Fixture(binary.parent / "Device").profile(SELF)
    command = ["dotnet", str(binary), "--workbench-fixture"]
    script = subprocess.check_output([*command, "script"], env=env, cwd=home, text=True)
    with sync_playwright() as pw:
        browser = pw.chromium.launch(executable_path=which("chromium"))
        context = browser.new_context(offline=True, viewport={"width": 1440, "height": 900})
        html = desktop.html.replace("<head>", "<head><script>" + script + "</script>", 1)
        with patch.object(desktop, "html", html):
            page, process, errors = desktop.connect(context, home, secure=True, test_command=[*command, "pipe"])
        page.set_default_timeout(20000)
        expect.set_options(timeout=12000)
        thread = page.locator(".direct-thread")
        modal = page.locator("dialog[open]").last
        editor = thread.get_by_label("回复草稿", exact=True)
        queue = thread.locator(".forward-queue")
        bar = thread.locator(".chat-selection")
        rows = page.locator(".unified-list .live-row")
        bubble = lambda text: thread.locator(".message").filter(has_text=text)
        pick = lambda text: bubble(text).get_by_label("选择消息", exact=True)
        button = lambda name, area=page: area.get_by_role("button", name=name, exact=True)
        sent = lambda: device.commands("group-send")

        def shot(name):
            if shots:
                page.screenshot(path=shots / (name + ".png"), animations="disabled")

        def send(title, label):
            confirm = page.get_by_role("dialog", name=title)
            expect(confirm).to_contain_text(SECOND)
            confirm.get_by_role("checkbox").check()
            button(label).click()
            expect(confirm).to_have_count(0, timeout=15000)

        try:
            page.locator("input[name=password]").fill(PASSWORD)
            page.evaluate("Object.defineProperty(navigator,'onLine',{value:true})")
            button("解锁并进入").click()
            button("查看客服消息").click()
            expect(button("切换到客服 S")).to_be_visible(timeout=15000)
            now = int(time())
            device.incoming(SECOND, "二群消息", id="U0", at=now)
            device.incoming(FIRST, "周日休息", id="U1", at=now)
            device.incoming(FIRST, "[限时消息未保存]", id="U2", at=now + 1)
            device.incoming(FIRST, "周一恢复", id="U3", at=now + 2)
            device.incoming(FIRST, "interrupt", id="U4", at=now + 3)
            device.incoming(FIRST, "最后一条", id="U5", at=now + 4)
            rows.filter(has_text="最后一条").click()
            expect(bubble("周一恢复")).to_be_visible()

            bubble("周一恢复").hover()
            button("转发", bubble("周一恢复")).click()
            button("再选几条一起转发", modal).click()
            expect(bar).to_contain_text("已选 1 条")
            expect(bubble("限时消息").get_by_role("checkbox")).to_have_count(0)
            pick("周日休息").check()
            for text in "价目.txt", "interrupt", "最后一条":
                pick(text).check()
            expect(bar).to_contain_text("已选 5 条")
            shot("group-many-select")
            button("转发", bar).click()
            items = modal.locator(".forward-list>div")
            expect(items).to_have_count(5)
            for index, text in enumerate(["价目.txt", "周日休息", "周一恢复", "interrupt", "最后一条"]):
                expect(items.nth(index)).to_contain_text(text)
            shot("group-many-choose")
            modal.locator(".chat-results button").click()
            expect(modal).to_have_count(0)
            expect(bubble("二群消息")).to_be_visible()
            button("开启本群回复").click()
            button("允许本次连接回复此群", modal).click()
            expect(editor).to_have_value("本周价目")
            expect(queue).to_contain_text("还有 4 条待转发")
            shot("group-many-first")

            # The file still waits for this group's own approval, and nothing overtakes it.
            button("开启附件发送").click()
            button("允许发送附件").click()
            expect(thread).to_contain_text("说明 4 / 1024")
            count = len(sent())
            editor.press("Enter")
            send("发送群附件", "确认发送附件")
            assert len(sent()) == count + 1 and sent()[-1]["file"]["name"] == "价目.txt"
            expect(editor).to_have_value("周日休息")
            expect(queue).to_contain_text("还有 3 条待转发")
            editor.press("Enter")
            send("在线发送一条群消息", "确认发送这一条")
            expect(editor).to_have_value("周一恢复")
            editor.press("Enter")
            send("在线发送一条群消息", "确认发送这一条")
            expect(editor).to_have_value("interrupt")
            assert [(r["jid"], r["text"]) for r in sent()[count:]] == \
                [(SECOND, "本周价目"), (SECOND, "周日休息"), (SECOND, "周一恢复")]

            # An unconfirmed send keeps its draft, and the next message stays where it is.
            editor.press("Enter")
            confirm = page.get_by_role("dialog", name="在线发送一条群消息")
            confirm.get_by_role("checkbox").check()
            button("确认发送这一条").click()
            expect(modal).to_contain_text("请先在手机核对")
            page.keyboard.press("Escape")
            expect(modal).to_have_count(0)
            page.wait_for_timeout(500)
            expect(queue).to_contain_text("还有 1 条待转发")
            expect(button("放入下一条", queue)).to_have_count(0)
            expect(editor).to_have_value("interrupt")
            shot("group-many-unknown")
            assert len(sent()) == count + 4
            assert not device.commands("group-read") and not errors, errors
        except Exception:
            print(page.locator("body").inner_text()[-1100:], errors)
            shot("group-many-error")
            raise
        finally:
            context.close()
            process.stdin.close()
            process.wait(timeout=15)
            browser.close()


if __name__ == "__main__":
    run_fixture(verify, FAKE, after=ui)
    print("PASS group forwarding of several: one message each, conversation order, file approval first, review every time, stop after an unconfirmed send")
