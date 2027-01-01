"""Run the Windows direct guard with two synthetic Baileys seats and same-name groups."""
from base64 import b64decode, b64encode
from pathlib import Path
import re
from shutil import which
import subprocess
import sys
from unittest.mock import patch
from playwright.sync_api import expect, sync_playwright
import desktop

from capture import PASSWORD
from workbench_media_core import run_fixture
from device import solid_png
from device_direct import until
from direct_groups import FAKE, Fixture, bind, open_seat
from seat_online import FIRST, SECOND, SELF, TITLE, VIP, draft, review, wait, watch


shots = Path(sys.argv[1]) if len(sys.argv) > 1 else None


def outcome(call, proof):
    return wait(lambda: call("seat.poll", **proof), lambda r: r["phase"] != "sending")["phase"]


def media(call, device, room, other, attachment):
    """Quotes follow the text grant. Attachments need their own approval for this group."""
    target = dict(kind="room", role=room["role"], account=room["account"], generation=room["generation"])
    device.incoming(FIRST, "请问多少钱？", id="ASKED")
    page = wait(lambda: call("assistant.room", **room), lambda p: p["messages"][-1]["text"] == "请问多少钱？")
    asked = page["messages"][-1]
    call("assistant.room", **room, op="read", visible=[asked["id"]], last=asked["id"])
    assert asked["canQuote"]
    start = len(device.commands("group-send"))
    content = draft(call, room, "价目如下")
    proof = dict(content, quoteId=asked["id"])
    quoted = call("seat.prepare", **proof)
    assert quoted["quote"]["text"] == "请问多少钱？" and not quoted["quote"]["outgoing"]
    send = dict(proof, operation=quoted["operation"], confirm=True)
    call("seat.send", **(send | {"quoteId": 0}), reject=True)
    send["operation"] = call("seat.prepare", **proof)["operation"]
    call("seat.send", **send)
    assert outcome(call, send) == "sent"
    sent = device.commands("group-send")[start:]
    assert len(sent) == 1 and sent[0]["quote"] == dict(
        id="ASKED", outgoing=False, sender="+12025550133", text="请问多少钱？"), sent
    assert not any(r.get("files") for r in device.commands("watch-groups")[-1]["groups"])
    # Bubbles show this computer's copy of the original, in this group only.
    device.incoming(FIRST, "价目看到了", id="REPLY", replyTo="ASKED")
    device.incoming(FIRST, "回复未知消息", id="REPLY2", replyTo="NOT-HERE")
    page = wait(lambda: call("assistant.room", **room), lambda p: p["unread"] == 2)
    shown = {m["text"]: m["reply"] for m in page["messages"]}
    original = dict(id=asked["id"], outgoing=False, sender="+12025550133", text="请问多少钱？", filename="")
    assert shown["价目如下"] == shown["价目看到了"] == original, shown
    assert shown["回复未知消息"] == {} and shown["请问多少钱？"] is None
    ids = sorted(m["id"] for m in page["messages"] if m["unread"])
    call("assistant.room", **room, op="read", visible=ids, last=ids[-1])

    # Opening attachments replaces any prepared text approval and stays in this group.
    content = draft(call, room, "附件说明")
    earlier = review(call, content)
    call("seat.enableText", **room, sendFiles=True, reject=True)
    granted = call("seat.enableText", **room, sendFiles=True, confirm=True)
    assert granted["textRooms"] == granted["fileRooms"] == [room["id"]] and not granted["sendFiles"]
    call("seat.send", **earlier, reject=True)
    call("seat.enableText", **room, sendFiles=True, confirm=True, reject=True)
    call("seat.enableText", **room, confirm=True, reject=True)
    until(lambda: any(r["files"] for r in device.commands("watch-groups")[-1]["groups"]))
    watches = device.commands("watch-groups")[-1]
    assert [r["jid"] for r in watches["groups"] if r["files"]] == [FIRST] and not watches["sendFiles"]
    caps = call("workbench.capabilities", **target, target=room["id"])
    assert caps["canSendFiles"] and caps["canQuote"]
    assert not call("workbench.capabilities", **target, target=other["id"])["canSendFiles"]
    call("seat.prepare", **(content | dict(id=other["id"], jid=SECOND)), file=attachment, reject=True)
    call("seat.prepare", **content, file=attachment, quoteId=asked["id"], reject=True)
    item = dict(content, file=dict(attachment, caption="附件说明"))
    preview = call("seat.prepare", **item)
    assert preview["filename"] == "价目.txt" and preview["text"] == "附件说明"
    proof = dict(item, operation=preview["operation"], confirm=True)
    call("seat.send", **(proof | {"file": dict(attachment, data=b64encode(b"other").decode())}), reject=True)
    proof["operation"] = call("seat.prepare", **item)["operation"]
    call("seat.send", **proof)
    call("seat.send", **proof, reject=True)
    assert outcome(call, proof) == "sent"
    sent = device.commands("group-send")[-1]
    assert sent["jid"] == FIRST and sent["file"]["name"] == "价目.txt" and sent["text"] == "附件说明"
    assert len(device.commands("group-send")) == start + 2
    assert not call("assistant.room", **room)["draft"]


def verify(call, runtime):
    grants = []
    for code, role, phone in [("S", "support", SELF), ("V", "vip", VIP)]:
        bind(call, code, role)
        device = Fixture(runtime)
        seat = open_seat(call, device, code, role, phone, send=True, send_files=True)
        first = watch(call, seat, FIRST)
        other = watch(call, seat, SECOND)
        row = call("device.poll", **seat)
        assert not row["send"] and not row["sendFiles"] and not row["autoRead"]
        assert not row["textRooms"] and not row["fileRooms"]
        identity = dict(generation=row["generation"], approval=row["approval"], title=TITLE, expectedSender=phone)
        room = dict(first, **identity)
        second = dict(other, **identity)
        target = dict(kind="room", role=role, account=code, generation=row["generation"], target=first["id"])
        before = call("workbench.capabilities", **target)
        assert before["canReceive"] and not before["canSend"]
        call("assistant.room", **room, op="draft", text="未授权", reject=True)
        for patch in [{"confirm": False}, {"jid": SECOND}, {"title": "错群"}, {"generation": 999},
                      {"approval": -1}, {"expectedSender": "+12025550000"}, {"ticket": "stale"},
                      {"quoteId": 1}, {"file": {"filename": "x.txt"}}, {"autoRead": True}]:
            call("seat.enableText", **(dict(room, confirm=True) | patch), reject=True)
        granted = call("seat.enableText", **room, confirm=True)
        assert granted["textRooms"] == [room["id"]] and not granted["send"] and not granted["autoRead"]
        capability = call("workbench.capabilities", **target)
        assert capability["canSend"] and capability["canReceive"] and capability["engine"] == "baileys"
        assert capability["canQuote"] and not any(capability[k] for k in ("canMarkRead", "canSendFiles"))
        for patch in [{"target": other["id"]}, {"jid": SECOND}, {"generation": -1}]:
            assert not call("workbench.capabilities", **(target | patch))["canSend"]
        call("assistant.room", **second, op="draft", text="未授权", reject=True)
        call("assistant.room", **room, op="record", text="不允许本地伪造", outgoing=True, reject=True)
        call("assistant.room", **room, op="read", last=1, reject=True)
        # Later messages and other rooms must survive reading an earlier page.
        device.incoming(SECOND, "前一条", fresh=True)
        device.incoming(SECOND, "后一条", fresh=True)
        page = wait(lambda: call("assistant.room", **second), lambda p: p["unread"] == 2)
        ids = sorted(m["id"] for m in page["messages"] if m["unread"])
        mark = dict(second, op="read", visible=ids, last=ids[-1])
        for patch in (dict(visible=ids[1:]), dict(generation=-1), dict(id=room["id"]),
                      dict(visible=[]), dict(readTicket=seat["ticket"])):
            call("assistant.room", **(mark | patch), reject=True)
        assert call("assistant.room", **second)["unread"] == 2
        call("assistant.room", **(mark | dict(last=ids[0], visible=ids[:1])))
        assert call("assistant.room", **second)["unread"] == 1
        call("assistant.room", **(mark | dict(visible=ids[1:])))
        assert not call("assistant.room", **second)["unread"] and not device.commands("group-read")
        content = draft(call, room, "请查收 " + code)
        old=call("workbench.preferences")
        prepared=review(call,content)
        rule=call("workbench.preferences",revision=old["revision"],field="block",enabled=True,confirm=True)
        call("seat.send", **prepared, reject=True)
        call("seat.prepare", **content, reject=True)
        assert not device.commands("group-send")
        call("workbench.preferences",revision=old["revision"],field="sync",enabled=True,confirm=True,reject=True)
        call("workbench.preferences",revision=rule["revision"],field="block",enabled=False,confirm=True)
        attachment = {"filename": "价目.txt", "data": b64encode(b"synthetic price").decode()}
        for patch in [{"quoteId": 42}, {"file": attachment}, {"autoRead": True}, {"sendFiles": True},
                      {"filename": "x.txt"}, {"data": "eA=="}]:
            call("seat.prepare", **(content | patch), reject=True)
        proof = review(call, content)
        assert not device.commands("group-send")
        call("seat.send", **(proof | second), reject=True)
        call("seat.send", **(proof | {"confirm": False}), reject=True)
        call("seat.send", **(review(call, content) | {"expectedDraft": "篡改"}), reject=True)
        assert not device.commands("group-send")
        proof = review(call, content)
        call("seat.send", **proof)
        call("seat.send", **proof, reject=True)
        result = wait(lambda: call("seat.poll", **proof), lambda r: r["phase"] != "sending")
        assert result["phase"] == "sent", result
        sent, = device.commands("group-send")
        assert sent["jid"] == FIRST and sent["text"] == content["expectedDraft"] and not sent.get("file")
        assert not call("assistant.room", **room)["draft"] and not device.commands("group-read")
        media(call, device, room, second, attachment)
        # Stopping and resuming the same JID must invalidate a pending lookup,
        # even if the helper has already replied with a valid snapshot.
        lookup = call("workbench.groupInfo", **room)
        assert lookup["request"]
        call("seat.unwatch", **room)
        call("workbench.groupInfo", **room, **lookup, reject=True)
        call("seat.enableText", **room, confirm=True, reject=True)
        assert watch(call, seat, FIRST, first["id"])["id"] == first["id"]
        call("workbench.groupInfo", **room, **lookup, reject=True)
        call("workbench.groupInfo", **lookup, cancel=True)
        assert not call("workbench.capabilities", **target)["canSend"]
        assert not device.commands("watch-groups")[-1]["sendFiles"]
        call("seat.enableText", **room, confirm=True)
        # A later text grant never inherits the earlier attachment approval.
        assert not call("device.poll", ticket=seat["ticket"])["fileRooms"]
        call("seat.prepare", **content, file=attachment, reject=True)
        grants.append((room, device))

    support, device = grants[0]
    vip, _ = grants[1]
    item = draft(call, support, "interrupt")
    proof = review(call, item)
    call("seat.send", **(proof | {"ticket": vip["ticket"]}), reject=True)
    call("seat.send", **proof)
    assert wait(lambda: call("seat.poll", **proof), lambda r: r["phase"] != "sending")["phase"] == "unknown"
    call("seat.send", **review(call, item), reject=True)
    call("seat.resolve", **review(call, item), verified="failed")
    assert len(device.commands("group-send")) == 4
    stale = review(call, draft(call, support, "重连前"))
    device.emit("online")
    updated = wait(lambda: call("device.poll", ticket=support["ticket"]),
                   lambda x: x["approval"] != support["approval"] and x["catalogReady"])
    assert not updated["textRooms"]
    call("seat.send", **stale, reject=True)
    call("seat.prepare", **(stale | {"approval": updated["approval"]}), reject=True)
    assert len(device.commands("group-send")) == 4
    assert call("device.poll", ticket=vip["ticket"])["textRooms"] == [vip["id"]]
    call("session.lock")
    call("session.unlock", password=PASSWORD)
    rows = call("device.list")["rows"]
    assert len(rows) == 2 and all(not r["textRooms"] and not r["fileRooms"] and not r["send"] and not r["autoRead"] for r in rows)
    unlocked = next(r for r in rows if r["role"] == "vip")
    renewed = dict(vip, ticket=unlocked["ticket"], approval=unlocked["approval"])
    call("seat.prepare", **renewed, reject=True)
    call("seat.enableText", **renewed, confirm=True)
    after_lock = review(call, draft(call, renewed, "解锁后再次授权"))
    call("seat.send", **after_lock)
    assert wait(lambda: call("seat.poll", **after_lock), lambda r: r["phase"] != "sending")["phase"] == "sent"
    current = next(r for r in rows if r["role"] == "support")
    call("device.autoResume", **{k: current[k] for k in ("account", "role", "generation", "ticket")},
         enabled=True, confirm=True)


def ui(home, binary, env):
    device = Fixture(binary.parent / "Device").profile(SELF)
    command = ["dotnet", str(binary), "--workbench-fixture"]
    script = subprocess.check_output([*command, "script"], env=env, cwd=home, text=True)
    with sync_playwright() as pw:
        browser = pw.chromium.launch(executable_path=which("chromium"),
                                     args=["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream"])
        context = browser.new_context(offline=True, permissions=["microphone"], viewport={"width": 1440, "height": 900})
        html = desktop.html.replace("<head>", "<head><script>" + script + "</script>", 1)
        with patch.object(desktop, "html", html):
            page, process, errors = desktop.connect(context, home, secure=True, test_command=[*command, "pipe"])
        page.set_default_timeout(20000)
        expect.set_options(timeout=12000)
        def click(name):
            page.get_by_role("button", name=name, exact=True).click()
        try:
            page.locator("input[name=password]").fill(PASSWORD)
            # The browser is offline, but the mock device is available.
            # Signal connectivity without enabling any network routes.
            page.evaluate("Object.defineProperty(navigator,'onLine',{value:true})")
            click("解锁并进入")
            click("查看客服消息")
            expect(page.get_by_role("button", name="切换到客服 S")).to_be_visible(timeout=15000)
            device.incoming(FIRST, "群里提问")
            # The draft is the conversation preview even when new messages arrive.
            page.locator(".unified-list .live-row[data-unread=true]").filter(has_text="重连前").click()
            expect(page.locator(".direct-thread")).to_contain_text("群里提问")
            click("开启本群回复")
            approval = page.get_by_role("dialog", name="开启本群回复")
            for label in (SELF, FIRST, TITLE):
                expect(approval).to_contain_text(label)
            click("允许本次连接回复此群")
            draft = page.locator(".direct-thread").get_by_label("回复草稿", exact=True)
            expect(draft).to_have_value("重连前")
            page.get_by_role("button", name="插入表情", exact=True).click()
            page.get_by_role("group", name="选择表情").get_by_role("button", name="👍", exact=True).click()
            expect(draft).to_have_value("重连前👍")
            page.keyboard.press("Escape")
            draft.fill("确认后发出")
            draft.press("Enter")
            confirm = page.get_by_role("dialog", name="在线发送一条群消息")
            expect(confirm.get_by_label("群消息内容")).to_have_value("确认后发出")
            for label in (SELF, FIRST, TITLE):
                expect(confirm).to_contain_text(label)
            expect(confirm.get_by_role("button", name="确认发送这一条")).to_be_disabled()
            assert not device.commands("group-send")
            confirm.get_by_role("checkbox").check()
            click("确认发送这一条")
            expect(confirm).to_have_count(0, timeout=15000)
            expect(draft).to_have_value("")
            expect(page.locator(".direct-thread .message.outgoing").filter(has_text="确认后发出")).to_have_count(1)
            sent, = device.commands("group-send")
            assert sent["text"] == "确认后发出" and sent["jid"] == FIRST
            thread = page.locator(".direct-thread")
            asked = thread.locator(".message:not(.outgoing)").filter(has_text="群里提问")
            sender = asked.locator(".live-author")
            expect(sender).to_have_text("+12025550133")
            expect(asked.locator("time")).to_have_text(re.compile(r"^\d\d:\d\d$"))

            # Quote a member, as on the phone, before any attachment grant.
            asked.hover()
            asked.get_by_role("button", name="引用回复").click()
            expect(thread.locator(".chat-quote")).to_contain_text("群里提问")
            draft.fill("引用后回复")
            draft.press("Enter")
            expect(confirm.get_by_label("引用原消息")).to_contain_text("群里提问")
            confirm.get_by_role("checkbox").check()
            click("确认发送这一条")
            expect(confirm).to_have_count(0, timeout=15000)
            expect(thread.locator(".chat-quote")).to_have_count(0)
            assert device.commands("group-send")[-1]["quote"]["text"] == "群里提问"
            replied = thread.locator(".message.outgoing").filter(has_text="引用后回复")
            expect(replied.locator(".reply-quote")).to_contain_text("+12025550133")
            replied.locator(".reply-quote").click()
            expect(asked).to_be_in_viewport()
            # The result is shown clear of the composer.
            notice = page.locator(".notice")
            if notice.count():
                assert notice.bounding_box()["y"] < 60

            # Attachments ask once for this group. The text below becomes the caption.
            click("添加群附件")
            access = page.get_by_role("dialog", name="开启本群附件发送")
            for label in (SELF, FIRST, TITLE):
                expect(access).to_contain_text(label)
            click("允许发送附件")
            expect(access).to_have_count(0)
            image = b64decode(solid_png())
            thread.get_by_label("选择群图片").set_input_files(dict(name="价目.png", mimeType="image/png", buffer=image))
            expect(thread.locator(".chat-draft-attachment")).to_contain_text("价目.png")
            draft.fill("本周价目")
            expect(thread.locator(".chat-draft-attachment")).to_contain_text("说明 4 / 1024")
            if shots:
                page.screenshot(path=shots / "group-attachment.png")
            count = len(device.commands("group-send"))
            draft.press("Enter")
            files = page.get_by_role("dialog", name="发送群附件")
            expect(files.get_by_label("群附件说明")).to_have_value("本周价目")
            expect(files.get_by_alt_text("价目.png")).to_be_visible()
            assert len(device.commands("group-send")) == count
            files.get_by_role("checkbox").check()
            click("确认发送附件")
            expect(files).to_have_count(0, timeout=15000)
            expect(draft).to_have_value("")
            expect(thread.locator(".chat-draft-attachment")).to_have_count(0)
            sent = device.commands("group-send")[-1]
            assert sent["file"]["name"] == "价目.png" and sent["text"] == "本周价目" and sent["jid"] == FIRST
            # The picture is already in the bubble, without another click.
            photo = thread.locator(".message.outgoing").filter(has_text="本周价目")
            expect(photo.get_by_alt_text("价目.png")).to_be_visible()
            pane = thread.locator(".messages")
            page.wait_for_function("e => e.scrollHeight-e.scrollTop-e.clientHeight < 5", arg=pane.element_handle())
            if shots:
                page.screenshot(path=shots / "group-thread.png")
                page.evaluate("document.querySelector('.shell').classList.add('dark')")
                page.screenshot(path=shots / "group-dark.png", animations="disabled")
            # A bar can leave the composer and a taller one arrive before the next frame.
            # Nobody scrolled, so the latest message stays in view.
            top, clamped, gap = pane.evaluate("""async pane => {
                const {style} = pane.closest('.direct-thread').querySelector('.compose')
                const settle = () => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)))
                await settle()
                // Scroll anchoring usually hides this. It has no anchor right after a page refresh.
                pane.style.overflowAnchor = 'none'
                style.paddingBottom = '48px'
                await settle()
                const top = pane.scrollTop
                style.paddingBottom = ''
                const clamped = pane.scrollTop
                style.paddingBottom = '72px'
                await settle()
                const gap = pane.scrollHeight-pane.scrollTop-pane.clientHeight
                style.paddingBottom = pane.style.overflowAnchor = ''
                await settle()
                return [top, clamped, gap]
            }""")
            assert clamped < top and gap < 5, (top, clamped, gap)
            # A voice note uses the same attachment grant and review.
            click("录制语音")
            expect(thread.get_by_role("group", name="录音")).to_contain_text("录音中")
            page.wait_for_timeout(700)
            click("完成录音")
            expect(thread.locator(".chat-draft-attachment")).to_contain_text(".ogg")
            assert len(device.commands("group-send")) == count + 1
            draft.press("Enter")
            expect(files.locator("audio")).to_be_visible()
            files.get_by_role("checkbox").check()
            click("确认发送附件")
            expect(files).to_have_count(0, timeout=15000)
            sent = device.commands("group-send")[-1]
            assert (sent["jid"], sent["text"]) == (FIRST, "") and sent["file"]["kind"] == "audio"
            assert sent["file"]["mime"] == "audio/ogg; codecs=opus"
            assert b64decode(sent["file"]["data"])[28:36] == b"OpusHead"
            expect(thread.locator(".message.outgoing").last.locator("audio")).to_be_visible()
            assert not device.commands("group-read") and not errors, errors
        except Exception:
            print(page.locator("body").inner_text()[-950:], errors)
            raise
        finally:
            context.close()
            process.stdin.close()
            process.wait(timeout=15)
            browser.close()


if __name__ == "__main__":
    run_fixture(verify, FAKE, after=ui)
    print("PASS direct support/VIP per-group grants, preview, isolation, duplicate guard and revocation")
