"""Forward between two groups of one seat. Synthetic devices, same-name groups and disposable data."""
from base64 import b64decode, b64encode
from pathlib import Path
from shutil import which
import subprocess
import sys
from time import time
from unittest.mock import patch

from playwright.sync_api import expect, sync_playwright

import desktop
from capture import PASSWORD
from direct_groups import FAKE, Fixture, bind, open_seat
from seat_online import FIRST, SECOND, SELF, TITLE, VIP, draft, review, wait, watch
from workbench_group_changes import change
from workbench_media_core import run_fixture

keys = {}
shots = Path(sys.argv[1]) if len(sys.argv) > 1 else None


def verify(call, runtime):
    rooms = {}
    for code, role, phone in [("S", "support", SELF), ("V", "vip", VIP)]:
        bind(call, code, role)
        device = Fixture(runtime)
        seat = open_seat(call, device, code, role, phone, send=True, send_files=True)
        room, other = watch(call, seat, FIRST), watch(call, seat, SECOND)
        row = call("device.poll", **seat)
        identity = dict(generation=row["generation"], approval=row["approval"], title=TITLE, expectedSender=phone)
        rooms[role] = device, dict(room, **identity), dict(other, **identity), seat
    device, room, other, seat = rooms["support"]
    vip, vip_room, vip_other, _ = rooms["vip"]

    def page(target):
        return call("assistant.room", **target)

    def shown(text, target=room):
        return next(m for m in wait(lambda: page(target), lambda p: any(m["text"] == text for m in p["messages"]))["messages"]
                    if m["text"] == text)

    def to(target):
        return {k: target[k] for k in ("id", "jid", "title")}

    def payload(message, source=room, target=other):
        return dict({k: source[k] for k in ("role", "account", "ticket", "generation", "approval", "expectedSender", "id", "jid", "title")},
                    messageId=message["id"], expectedText=message["text"], expectedName=message["filename"], target=to(target))

    def reject(proof, *changes):
        for patch_ in changes:
            call("workbench.forward", **(proof | patch_), reject=True)

    now = int(time())
    for key, text in [("M1", "周六十点开门"), ("M2", "稍后撤回"), ("M3", "[限时消息未保存]"), ("M4", "旧说法")]:
        device.incoming(FIRST, text, id=key, at=now)
    vip.incoming(FIRST, "贵宾消息", id="V1", at=now)
    message, recalled, limited, edited = map(shown, ["周六十点开门", "稍后撤回", "[限时消息未保存]", "旧说法"])
    assert message["canForward"] and not limited["canForward"]

    # Receiving is enough to copy a draft. Every identity must still match this connection and both groups.
    proof = payload(message)
    reject(proof, {"role": "vip"}, {"role": "third"}, {"account": "V"}, {"ticket": "stale"}, {"ticket": vip_room["ticket"]},
           {"generation": 999}, {"approval": -1}, {"expectedSender": VIP}, {"id": other["id"]}, {"jid": SECOND}, {"title": "错群"},
           {"messageId": 0}, {"messageId": 99999}, {"expectedText": "改过"}, {"expectedName": "a.txt"}, {"confirm": True},
           {"text": "注入"}, {"target": None}, {"target": to(room)}, {"target": to(vip_room)}, {"target": to(vip_other)},
           {"target": to(other) | {"jid": FIRST}}, {"target": to(other) | {"title": "错群"}}, {"target": to(other) | {"id": 99999}})
    reject(payload(limited), {})
    reject(payload(shown("贵宾消息", vip_room)), {})
    assert not any(page(r)["draft"] for r in (room, other, vip_room, vip_other))

    assert call("workbench.forward", **proof) == {"id": other["id"], "filename": ""}
    assert page(other)["draft"] == "周六十点开门" and not page(room)["draft"] and not page(other)["messages"]
    # An existing draft is never replaced, and the copy grants nothing.
    reject(payload(edited), {})
    assert page(other)["draft"] == "周六十点开门"
    assert not call("device.poll", **seat)["textRooms"] and not device.commands("group-send")
    call("seat.prepare", **other, expectedDraft="周六十点开门", through=0, reject=True)
    call("seat.enableText", **other, confirm=True)
    call("assistant.room", **other, op="draft", text="", expectedDraft="周六十点开门")

    # Recalled words cannot come back, and an edited message needs a fresh choice.
    change(device, FIRST, "M2", "revoke")
    change(device, FIRST, "M4", "edit", body="新说法")
    fresh = shown("新说法")
    gone = next(m for m in page(room)["messages"] if m["id"] == recalled["id"])
    assert gone["change"] == "revoke" and not gone["canForward"]
    reject(payload(recalled), {}, {"expectedText": gone["text"]})
    reject(payload(edited), {})

    # An unconfirmed send keeps its group closed until it has been checked.
    item = draft(call, other, "interrupt")
    sending = review(call, item)
    call("seat.send", **sending)
    assert wait(lambda: call("seat.poll", **sending), lambda r: r["phase"] != "sending")["phase"] == "unknown"
    call("assistant.room", **other, op="draft", text="", expectedDraft="interrupt")
    reject(payload(fresh), {})
    call("assistant.room", **other, op="draft", text="interrupt", expectedDraft="")
    call("seat.resolve", **review(call, item), verified="failed")
    call("assistant.room", **other, op="draft", text="", expectedDraft="interrupt")
    call("workbench.forward", **payload(fresh))
    assert page(other)["draft"] == "新说法"
    call("assistant.room", **other, op="draft", text="", expectedDraft="新说法")

    # A file leaves its caption in the draft. Its bytes stay with the original until the target group allows files.
    call("seat.enableText", **room, sendFiles=True, confirm=True)
    unread = sorted(m["id"] for m in page(room)["messages"] if m["unread"])
    call("assistant.room", **room, op="read", visible=unread, last=unread[-1])
    for name, caption in [("价目.txt", "本周价目"), ("空白.txt", "")]:
        content = draft(call, room, caption)
        file = dict(filename=name, data=b64encode(name.encode()).decode(), caption=caption)
        prepared = call("seat.prepare", **content, file=file)
        sent = dict(content, file=file, operation=prepared["operation"], confirm=True)
        call("seat.send", **sent)
        assert wait(lambda: call("seat.poll", **sent), lambda r: r["phase"] != "sending")["phase"] == "sent"
        own = next(m for m in page(room)["messages"] if m["filename"] == name)
        assert call("workbench.forward", **payload(own)) == {"id": other["id"], "filename": name}
        assert page(other)["draft"] == caption
        call("assistant.room", **other, op="draft", text="", expectedDraft=caption)
    keys.update({r["file"]["name"]: r["id"] for r in device.commands("group-send") if r.get("file")})
    sends = len(device.commands("group-send"))

    # Leaving either group, or reconnecting, ends the old proof.
    call("seat.unwatch", **other)
    reject(payload(fresh), {})
    assert watch(call, seat, SECOND, other["id"])["id"] == other["id"]
    stale = payload(fresh)
    device.emit("online")
    row = wait(lambda: call("device.poll", ticket=seat["ticket"]), lambda r: r["approval"] != room["approval"] and r["catalogReady"])
    reject(stale, {})
    call("workbench.forward", **(stale | {"approval": row["approval"]}))
    assert page(other)["draft"] == "新说法" and len(device.commands("group-send")) == sends
    call("assistant.room", **vip_room)
    current = dict(ticket=seat["ticket"], generation=row["generation"], account="S", role="support")
    call("device.autoResume", **current, enabled=True, confirm=True)
    # Leave an empty target for the window check.
    renewed = dict(other, approval=row["approval"])
    call("seat.enableText", **renewed, confirm=True)
    call("assistant.room", **renewed, op="draft", text="", expectedDraft="新说法")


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
        strip = thread.locator(".chat-draft-attachment")
        rows = page.locator(".unified-list .live-row")
        bubble = lambda text: thread.locator(".message").filter(has_text=text)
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
            device.incoming(SECOND, "二群消息", id="U0")
            device.incoming(FIRST, "周日休息", id="U1")
            source = rows.filter(has_text="周日休息")
            home_row = page.locator(f'.unified-list .live-row[data-key="{source.get_attribute("data-key")}"]')
            source.click()
            expect(bubble("周日休息")).to_be_visible()

            # Both groups have the same name, so the picker shows their platform ids.
            bubble("周日休息").hover()
            button("转发", bubble("周日休息")).click()
            expect(modal).to_contain_text("转发消息")
            expect(modal.locator(".as-preview")).to_have_text("周日休息")
            choice = modal.locator(".chat-results button")
            expect(choice).to_have_count(1)
            expect(choice).to_contain_text(SECOND)
            shot("group-forward")
            modal.get_by_label("查找目标群").fill("不存在的群")
            expect(modal).to_contain_text("没有可转发的群")
            modal.get_by_label("查找目标群").fill(SECOND)
            choice.click()
            expect(modal).to_have_count(0)
            expect(bubble("二群消息")).to_be_visible()
            expect(editor).to_have_count(0)
            button("开启本群回复").click()
            button("允许本次连接回复此群", modal).click()
            expect(editor).to_have_value("周日休息")
            # Names and previews are alike, so tell the rows apart by their keys.
            away = page.locator('.unified-list .live-row[aria-current="true"]')
            away = page.locator(f'.unified-list .live-row[data-key="{away.get_attribute("data-key")}"]')
            count = len(sent())
            editor.press("Enter")
            send("在线发送一条群消息", "确认发送这一条")
            assert len(sent()) == count + 1 and sent()[-1]["jid"] == SECOND and sent()[-1]["text"] == "周日休息"

            # A file waits for this group's own attachment approval. Its caption cannot leave alone.
            def forward(name):
                home_row.click()
                own = thread.locator(".message.outgoing").filter(has_text=name)
                expect(own).to_be_visible()
                own.hover()
                button("转发", own).click()
                expect(modal).to_contain_text(name)
                choice.click()
                expect(bubble("二群消息")).to_be_visible()

            forward("价目.txt")
            expect(editor).to_have_value("本周价目")
            expect(strip).to_contain_text("价目.txt")
            expect(strip).to_contain_text("转发的附件尚未加入")
            shot("group-forward-waiting")
            count = len(sent())
            editor.press("Enter")
            access = page.get_by_role("dialog", name="开启本群附件发送")
            expect(access).to_contain_text(SECOND)
            button("取消", access).click()
            button("取消转发附件").click()
            expect(strip).to_have_count(0)
            expect(editor).to_have_value("本周价目")
            editor.fill("")
            # The original is recalled before this group allows files, so nothing is left to attach.
            forward("空白.txt")
            expect(strip).to_contain_text("空白.txt")
            change(device, FIRST, keys["空白.txt"], "revoke", "我", outgoing=True)
            home_row.click()
            # Wait for the recall itself. A missing file could also be a page that is still loading.
            expect(thread.locator(".message.outgoing .revoked-note")).to_have_count(1)
            expect(thread.locator(".message.outgoing").filter(has_text="空白.txt")).to_have_count(0)
            away.click()
            expect(strip).to_contain_text("空白.txt")
            button("开启附件发送").click()
            button("允许发送附件").click()
            expect(access).to_have_count(0)
            expect(strip).to_have_count(0)
            expect(page.locator(".notice")).to_contain_text("转发的附件未加入")
            expect(editor).to_have_value("")
            # With the approval in place the file joins the draft at once.
            forward("价目.txt")
            expect(strip).to_contain_text("说明 4 / 1024")
            assert len(sent()) == count
            editor.press("Enter")
            send("发送群附件", "确认发送附件")
            assert len(sent()) == count + 1 and sent()[-1]["jid"] == SECOND and sent()[-1]["text"] == "本周价目"
            assert sent()[-1]["file"]["name"] == "价目.txt"
            assert b64decode(sent()[-1]["file"]["data"]) == "价目.txt".encode()
            expect(strip).to_have_count(0)
            expect(editor).to_have_value("")
            assert not device.commands("group-read") and not errors, errors
        except Exception:
            print(page.locator("body").inner_text()[-1100:], errors)
            shot("group-forward-error")
            raise
        finally:
            context.close()
            process.stdin.close()
            process.wait(timeout=15)
            browser.close()


if __name__ == "__main__":
    run_fixture(verify, FAKE, after=ui)
    print("PASS group forwarding: one connection, empty target drafts, no recalled or limited content, separate file approval, reviewed sends")
