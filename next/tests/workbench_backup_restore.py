"""Restore two synthetic inboxes without reviving a stopped device or its send grants."""
from base64 import b64encode
from shutil import which
from tempfile import TemporaryDirectory
from time import time

from playwright.sync_api import expect, sync_playwright

from capture import group_customer, workspace
from connection_restart import per_account, starts, stoppable
from device import CONTACT, grant, poll
from device_direct import temporary_device, until
from device_history import HistoryDevice
from direct_groups import FAKE, bind
from workbench_modes import workbench
from workbench_multi import OWNERS
from workbench_review import login

DRAFT = {"A": "样品周五寄出。", "B": "报价单请查收。"}
ORDER = {"assistant": ["B", "A"]}


def file(code, kind):
    # The peer, attachment names and incoming ID are intentionally identical.
    data = f"{kind} from {code}".encode()
    return dict(filename="price.txt", data=b64encode(data).decode())


def proof(target, state):
    return dict(target, generation=state["generation"], lastId=state["lastId"],
                expectedDraft=state["draft"], expectedFile=(state["draftFile"] or {}).get("token", ""))


def restore(call, snapshot, before, after):
    plan = call("maintenance.preview", id=snapshot)
    assert (plan["before"]["draftFiles"], plan["after"]["draftFiles"]) == (before, after)
    result = call("maintenance.restore", id=snapshot, preview=plan["preview"], confirm="恢复当前工作区")
    assert result["restored"] and result["fallback"] != snapshot
    call("desk.options", expect_error="锁定")
    return result["fallback"]


def round_trip(home, runtime, devices):
    targets, previous, files = {}, {}, {}
    with workspace(home, create=True) as call:
        customer = group_customer(call, "共同联系人", CONTACT)
        scope = dict(scope="single", peer=CONTACT, media=True)
        for code, phone in OWNERS.items():
            bind(call, code, "assistant")
            call("assistant.authorize", account=code, archive=True, media=True)
            thread = call("workspace.start", account=code, customerId=customer["id"])
            target = dict(account=code, threadId=thread["threadId"], role="assistant",
                          customerId=customer["id"], phone=CONTACT, version=customer["version"])
            targets[code] = target
            device = devices[code] = HistoryDevice(runtime).profile(phone)
            previous[code] = grant(call, code)
            ticket = call("device.probe", **previous[code], **scope, me=phone, consent=True)["ticket"]
            assert poll(call, ticket)["phase"] == "ready"
            call("device.start", ticket=ticket, **scope, resume=True, background=True, send=True, confirm=True)
            until(lambda: device.commands("add"))
            assert call("send.available", account=code, peer=CONTACT)["available"]
            call("workspace.draft", **proof(target, call("workspace.thread", **target)), text=DRAFT[code])
            saved = proof(target, call("workspace.thread", **target))
            files[code] = call("workspace.attachDraft", **saved, **file(code, "draft"))["draftFile"]
            device.emit("private-media-offer", key="IN", token="IN", phone=CONTACT, outgoing=False)
            assert until(lambda: device.commands("media-fetch"))[0]["allow"]
            device.emit("private-media", phone=CONTACT, at=int(time()), outgoing=False, key="IN",
                        caption="附件 " + code, name="price.txt", data=file(code, "incoming")["data"],
                        mime="text/plain", notify=True)
            until(lambda: call("workspace.thread", **target)["messages"])
        assert files["A"]["token"] != files["B"]["token"]
        rows = call("device.list")["rows"]
        assert len(rows) == 2 and all(r["send"] and r["autoResume"] and r["media"] for r in rows)
        selected = dict(account="B", role="assistant", generation=previous["B"]["generation"])
        options = dict(start="chat", notifications=True, seatOrder=ORDER, chatInbox="assistant", directInbox=selected)
        call("desk.save", revision=0, options=options)
        assert call("desk.options", restoreInbox=True)["options"]["directInbox"] == selected
        counts = call("chat.unread", byAccount=True)
        assert {r["account"]: r["unread"] for r in counts["accountUnread"]} == {"A": 1, "B": 1}
        snapshot = call("maintenance.backup")["id"]

        # Give the replacement and rollback copy observably different contents.
        a = targets["A"]
        current = call("workspace.thread", **a)
        assert call("assistant.file", draft=True, remove=True, **proof(a, current))["removed"]
        call("workspace.draft", **proof(a, call("workspace.thread", **a)), text="备份后修改")
        call("desk.save", revision=call("desk.options")["revision"],
             options=dict(start="chat", notifications=False, seatOrder={"assistant": ["A", "B"]}))
        call("maintenance.account", operation="pause", code="B", role="assistant", revision=previous["B"]["revision"])
        assert not call("desk.alerts", inboxSignals=True)["notifications"]
        fallback = restore(call, snapshot, 1, 2)

    with workspace(home) as call:
        check_disabled(call, previous)
        assert call("desk.options")["options"]["directInbox"] == selected
        saved = call("desk.options", restoreInbox=True)["options"]
        assert saved["seatOrder"] == ORDER and saved["notifications"] and not saved.get("directInbox")
        assert call("chat.unread", byAccount=True) == counts
        alerts = call("desk.alerts", inboxSignals=True)
        assert alerts["notifications"] and alerts["inboxUnread"]["assistant"] == 2
        for code, target in targets.items():
            state = call("workspace.thread", **target)
            assert state["readOnly"] and state["draft"] == DRAFT[code] and state["draftFile"] == files[code]
            message, = state["messages"]
            assert call("assistant.file", **target, id=message["id"]) == file(code, "incoming")
            saved = proof(target, state)
            assert call("assistant.file", **saved, draft=True) == file(code, "draft")
            other = files["B" if code == "A" else "A"]
            call("assistant.file", **dict(saved, expectedFile=other["token"]), draft=True, expect_error="附件")
            call("workspace.draft", **saved, text="不可覆盖", expect_error="停用")
            call("send.prepare", **saved, expect_error="在线连接")
        assert call("maintenance.health")["integrity"]
    print("PASS restored two drafts, matching attachment bytes, notification counts and saved order", flush=True)
    return fallback, targets, previous


def check_disabled(call, previous):
    accounts = {r["code"]: r for r in call("maintenance.accounts")["rows"]}
    for code in OWNERS:
        row = accounts[code]
        assert not row["enabled"] and row["scope"] == "none" and not row["phoneTail"]
        for access in (previous[code], grant(call, code)):
            call("device.resume", **access, expect_error="授权已变化")
        assert not call("send.available", account=code, peer=CONTACT)["available"]
    assert not call("device.list")["rows"]


def restored_inbox(context, home):
    page, process, errors = workbench(context, home, device=True)
    page.set_default_timeout(12000)
    expect.set_options(timeout=9000)
    desk = page.locator(".direct-desk")
    try:
        page.evaluate("""() => {
            const dispatch = window.dispatch
            window.previews = {}
            window.dispatch = req => {
                if (req.action === 'assistant.file' && req.args.draft && !req.args.remove)
                    window.previews[req.args.account] = req
                return dispatch(req)
            }
            window.denied = async (code, patch) => {
                const q = window.previews[code]
                const answer = await dispatch({...q, id:900001, args:{...q.args, ...patch}})
                return !!answer.error && !answer.result
            }
        }""")
        login(page)
        # Exercise the online recovery trigger with all external requests blocked.
        page.route("**/*", lambda route: route.abort())
        context.set_offline(False)
        expect(desk.locator(".direct-online")).to_have_count(0)
        expect(desk.get_by_label("收件箱账号", exact=True)).to_have_value("")
        desk.get_by_role("button", name="消息设置", exact=True).click()
        expect(page.get_by_role("switch", name="桌面通知")).to_be_checked()
        page.keyboard.press("Escape")
        page.evaluate("""window.dispatchEvent(new CustomEvent('nexus-activate',
                         {detail:{unreadRole:'assistant'}}))""")
        expect(desk.get_by_role("button", name="未读", exact=True)).to_have_attribute("aria-pressed", "true")
        expect(desk.locator(".live-row[data-unread=true]")).to_have_count(2)
        expect(desk.locator(".direct-thread")).to_have_count(0)
        for code in OWNERS:
            desk.get_by_title("共同联系人 · 助理 " + code, exact=True).click()
            thread = desk.locator(".direct-thread")
            draft = thread.get_by_label("回复草稿", exact=True)
            expect(draft).to_have_value(DRAFT[code])
            expect(draft).not_to_be_editable()
            expect(thread.get_by_label("移除草稿附件", exact=True)).to_have_count(0)
            expect(thread.get_by_role("button", name="在线发送", exact=True)).to_have_count(0)
            thread.get_by_label("预览草稿附件", exact=True).click()
            expect(page.locator("dialog[open] pre")).to_have_text("draft from " + code)
            expect(page.locator("dialog[open]").get_by_role("button", name="导出本机附件")).to_have_count(0)
            page.keyboard.press("Escape")
        # Exercise the actual direct-mode guard using the successful preview
        # as the baseline. Mutations and cross-account requests stay blocked.
        page.evaluate("""async () => {
            const b = window.previews.B.args
            for (const patch of [{account:'B'}, {threadId:b.threadId}, {expectedFile:b.expectedFile},
                                 {generation:-1}, {customerId:-1}, {phone:'+12025550999'}, {remove:true}])
                if (!await window.denied('A', patch)) throw Error('Accepted ' + Object.keys(patch)[0])

            // A revoked account has no binding. Even a request with its new
            // generation and a previously valid file token must now fail.
            const {session} = window.previews.A
            const rpc = async (action, args) => {
                const reply = await window.dispatch({id:900002,session,action,args})
                if (reply.error) throw Error(reply.error)
                return reply.result
            }
            const {revision} = (await rpc('maintenance.accounts',{})).rows.find(r => r.code==='A')
            const {generation} = await rpc('maintenance.account',
                {code:'A',role:'assistant',operation:'revoke',revision,confirm:true})
            if (!await window.denied('A', {generation})) throw Error('Revoked binding accepted')
        }""")
        expect(desk.locator(".direct-online")).to_have_count(0)
        assert not errors and not page.evaluate("window.testWebCalls")
    except Exception:
        print(page.locator("body").inner_text()[-900:], errors)
        raise
    finally:
        page.close()
        process.stdin.close()
        process.wait(timeout=20)


def check():
    devices = {}
    with temporary_device(per_account(stoppable(FAKE))) as runtime, TemporaryDirectory() as home:
        fallback, targets, previous = round_trip(home, runtime, devices)
        with sync_playwright() as pw:
            browser = pw.chromium.launch(executable_path=which("chromium"))
            try:
                restored_inbox(browser.new_context(offline=True, viewport={"width": 1500, "height": 950}), home)
            finally:
                browser.close()
        with workspace(home) as call:
            assert call("desk.options")["options"]["seatOrder"] == ORDER
            restore(call, fallback, 2, 1)
        with workspace(home) as call:
            check_disabled(call, previous)
            saved = call("desk.options")["options"]
            assert saved["seatOrder"] == {"assistant": ["A", "B"]}
            alerts = call("desk.alerts", inboxSignals=True)
            assert not alerts["notifications"] and not alerts.get("inboxUnread")
            a = call("workspace.thread", **targets["A"])
            assert a["draft"] == "备份后修改" and not a["draftFile"]
            b = call("workspace.thread", **targets["B"])
            assert b["draft"] == DRAFT["B"]
            assert call("assistant.file", **proof(targets["B"], b), draft=True) == file("B", "draft")
        for d in devices.values():
            assert starts(d) == 1 and len(d.commands("add")) == 1
            assert not any(d.commands(k) for k in ("send", "media-send", "desktop-read"))


if __name__ == "__main__":
    check()
    print("PASS isolated backup and rollback, two stopped accounts, read-only drafts, no restart or sends")
