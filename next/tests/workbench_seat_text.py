"""Run the Windows direct guard with two synthetic Baileys seats and same-name groups."""
from shutil import which
import subprocess
from unittest.mock import patch
from playwright.sync_api import expect, sync_playwright
import desktop

from capture import PASSWORD
from workbench_media_core import run_fixture
from direct_groups import FAKE, Fixture, bind, open_seat
from seat_online import FIRST, SECOND, SELF, TITLE, VIP, draft, review, wait, watch


def verify(call, runtime):
    grants = []
    for code, role, phone in [("S", "support", SELF), ("V", "vip", VIP)]:
        bind(call, code, role)
        device = Fixture(runtime)
        seat = open_seat(call, device, code, role, phone, send=True, send_files=True)
        first = watch(call, seat, FIRST)
        other = watch(call, seat, SECOND)
        row = call("device.poll", **seat)
        assert not row["send"] and not row["sendFiles"] and not row["autoRead"] and not row["textRooms"]
        identity = dict(generation=row["generation"], approval=row["approval"], title=TITLE, expectedSender=phone)
        room = dict(first, **identity)
        second = dict(other, **identity)
        target = dict(kind="room", role=role, account=code, generation=row["generation"], target=first["id"])
        before = call("workbench.capabilities", **target)
        assert before["canReceive"] and not before["canSend"]
        call("assistant.room", **room, op="draft", text="未授权", reject=True)
        for patch in [{"confirm": False}, {"jid": SECOND}, {"title": "错群"}, {"generation": 999},
                      {"approval": -1}, {"expectedSender": "+12025550000"}, {"ticket": "stale"},
                      {"sendFiles": True}, {"autoRead": True}]:
            call("seat.enableText", **(dict(room, confirm=True) | patch), reject=True)
        granted = call("seat.enableText", **room, confirm=True)
        assert granted["textRooms"] == [room["id"]] and not granted["send"] and not granted["autoRead"]
        capability = call("workbench.capabilities", **target)
        assert capability["canSend"] and capability["canReceive"] and capability["engine"] == "baileys"
        assert not any(capability[k] for k in ("canMarkRead", "canSendFiles", "canQuote"))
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
        for patch in [{"quoteId": 42}, {"file": {"filename": "x.txt"}}, {"autoRead": True}, {"sendFiles": True}]:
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
        call("seat.enableText", **room, confirm=True)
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
    assert len(device.commands("group-send")) == 2
    stale = review(call, draft(call, support, "重连前"))
    device.emit("online")
    updated = wait(lambda: call("device.poll", ticket=support["ticket"]),
                   lambda x: x["approval"] != support["approval"] and x["catalogReady"])
    assert not updated["textRooms"]
    call("seat.send", **stale, reject=True)
    call("seat.prepare", **(stale | {"approval": updated["approval"]}), reject=True)
    assert len(device.commands("group-send")) == 2
    assert call("device.poll", ticket=vip["ticket"])["textRooms"] == [vip["id"]]
    call("session.lock")
    call("session.unlock", password=PASSWORD)
    rows = call("device.list")["rows"]
    assert len(rows) == 2 and all(not r["textRooms"] and not r["send"] and not r["autoRead"] for r in rows)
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
        browser = pw.chromium.launch(executable_path=which("chromium"))
        context = browser.new_context(offline=True, viewport={"width": 1440, "height": 900})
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
            click("开启本群文字回复")
            approval = page.get_by_role("dialog", name="开启本群文字回复")
            for label in (SELF, FIRST, TITLE):
                expect(approval).to_contain_text(label)
            click("允许本次连接回复此群")
            draft = page.locator(".direct-thread").get_by_label("回复草稿", exact=True)
            expect(draft).to_have_value("重连前")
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
