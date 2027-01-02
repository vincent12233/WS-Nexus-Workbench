"""Forward a file and a text to two groups of one seat. Each group keeps its own approval and review. Synthetic devices only."""
from base64 import b64encode
import json
from pathlib import Path
from shutil import which
import subprocess
import sys
from time import time
from unittest.mock import patch

from playwright.sync_api import expect, sync_playwright

import desktop
from capture import PASSWORD
from device import grant
from direct_groups import FAKE, Fixture, bind
from seat_online import FIRST, SECOND, SELF, TITLE, draft, wait, watch
from workbench_media_core import run_fixture

THIRD = "12345603@g.us"
shots = Path(sys.argv[1]) if len(sys.argv) > 1 else None


class ThreeGroups(Fixture):
    def profile(self, *args, **options):
        super().profile(*args, **options)
        path = self.runtime / "profile"
        data = json.loads(path.read_text())
        data["groups"].append(dict(id=THIRD, title=TITLE))
        path.write_text(json.dumps(data))
        return self


def verify(call, runtime):
    """Leave one own file in the first group and let the window restore the connection."""
    bind(call, "S", "support")
    device = ThreeGroups(runtime).profile(SELF)
    access = dict(grant(call, "S"), role="support", transport="device")
    ticket = call("device.probe", **access, me=SELF, scope="rooms", consent=True, manage=True)["ticket"]
    wait(lambda: call("device.poll", ticket=ticket), lambda r: r["phase"] == "ready")
    seat = dict(account="S", role="support", ticket=ticket)
    call("device.start", **seat, scope="rooms", background=True, confirm=True, send=True, sendFiles=True)
    wait(lambda: call("device.poll", **seat), lambda r: r["catalogReady"])
    room, _, _ = (watch(call, seat, jid) for jid in (FIRST, SECOND, THIRD))
    row = call("device.poll", **seat)
    room |= dict(generation=row["generation"], approval=row["approval"], title=TITLE, expectedSender=SELF)
    call("seat.enableText", **room, sendFiles=True, confirm=True)
    content = draft(call, room, "本周价目")
    file = dict(filename="价目.txt", data=b64encode(b"price").decode(), caption="本周价目")
    sending = dict(content, file=file, operation=call("seat.prepare", **content, file=file)["operation"], confirm=True)
    call("seat.send", **sending)
    assert wait(lambda: call("seat.poll", **sending), lambda r: r["phase"] != "sending")["phase"] == "sent"
    call("device.autoResume", ticket=ticket, generation=row["generation"], account="S", role="support", enabled=True, confirm=True)


def ui(home, binary, env):
    device = ThreeGroups(binary.parent / "Device").profile(SELF)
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
        bubble = lambda text: thread.locator(".message").filter(has_text=text)
        choice = lambda jid: modal.locator(".chat-results button").filter(has_text=jid)
        button = lambda name, area=page: area.get_by_role("button", name=name, exact=True)
        sent = lambda: device.commands("group-send")

        def shot(name):
            if shots:
                page.screenshot(path=shots / (name + ".png"), animations="disabled")

        def send(jid, title, label):
            confirm = page.get_by_role("dialog", name=title)
            expect(confirm).to_contain_text(jid)
            confirm.get_by_role("checkbox").check()
            button(label).click()
            expect(confirm).to_have_count(0, timeout=15000)
            assert sent()[-1]["jid"] == jid

        def handle(jid):
            """Approve this group, then send its file and its text."""
            button("开启本群回复").click()
            button("允许本次连接回复此群", modal).click()
            expect(editor).to_have_value("本周价目")
            button("开启附件发送").click()
            button("允许发送附件").click()
            expect(thread).to_contain_text("说明 4 / 1024")
            editor.press("Enter")
            send(jid, "发送群附件", "确认发送附件")
            expect(editor).to_have_value("周日休息")
            editor.press("Enter")
            send(jid, "在线发送一条群消息", "确认发送这一条")
            expect(editor).to_have_value("")

        try:
            page.locator("input[name=password]").fill(PASSWORD)
            page.evaluate("Object.defineProperty(navigator,'onLine',{value:true})")
            button("解锁并进入").click()
            button("查看客服消息").click()
            expect(button("切换到客服 S")).to_be_visible(timeout=15000)
            device.incoming(FIRST, "周日休息", id="U1", at=int(time()) + 1)
            page.locator(".unified-list .live-row").filter(has_text="周日休息").click()
            bubble("周日休息").hover()
            button("转发", bubble("周日休息")).click()
            button("再选几条一起转发", modal).click()
            bubble("价目.txt").get_by_label("选择消息", exact=True).check()
            button("转发", thread.locator(".chat-selection")).click()
            button("转发给多个群", modal).click()
            choice(SECOND).click()
            choice(THIRD).click()
            expect(modal.locator(".chat-results [aria-pressed=true]")).to_have_count(2)
            shot("group-targets-choose")
            count = len(sent())
            button("写入 2 个会话的草稿", modal).click()
            expect(modal).to_have_count(0)
            assert len(sent()) == count

            handle(SECOND)
            expect(queue).to_contain_text("还有 1 个会话待核对")
            shot("group-targets-next")
            queue.get_by_role("button", name="打开「").click()
            handle(THIRD)
            expect(queue).to_have_count(0)
            assert [(r["jid"], r["text"], bool(r.get("file"))) for r in sent()[count:]] == [
                (SECOND, "本周价目", True), (SECOND, "周日休息", False), (THIRD, "本周价目", True), (THIRD, "周日休息", False)]
            assert not device.commands("group-read") and not errors, errors
        except Exception:
            print(page.locator("body").inner_text()[-1100:], errors)
            shot("group-targets-error")
            raise
        finally:
            context.close()
            process.stdin.close()
            process.wait(timeout=15)
            browser.close()


if __name__ == "__main__":
    run_fixture(verify, FAKE, after=ui)
    print("PASS group forwarding to several groups: own approval, file and text in order, review every time, no automatic switch")
