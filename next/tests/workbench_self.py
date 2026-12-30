"""Four isolated direct devices. A profile belongs to the selected foreground account."""
from shutil import which
from tempfile import TemporaryDirectory

from playwright.sync_api import sync_playwright, expect

from capture import PASSWORD, workspace
from desktop import shots
from device import solid_png
from device_direct import temporary_device, until
from device_history import HistoryDevice
from direct_groups import Fixture, bind
from quick_pairing import SCRIPT
from seat_online import FIRST
from workbench_modes import workbench

ACT = "desktop-self"
HELPER = SCRIPT.replace("assert.equal(q.connectionId,connectionId)", """
    assert.equal(q.connectionId,connectionId)
    if(q.action==='desktop-self'){
        assert(!q.phone && !q.jid && !q.id)
        continue
    }""", 1)
ROLES = ["assistant", "third", "support", "vip"]


def run(context, runtime, home):
    with workspace(home, create=True) as call:
        for role, code in zip(ROLES, 'ATSV'):
            bind(call, code, role)
            if role in ROLES[:2]:
                call("assistant.authorize", role=role, account=code, archive=True)
        call("desk.save", revision=0, options={"start": "chat"})
    page, process, errors = workbench(context, home, device=True)
    desk = page.locator(".direct-desk")
    modal = page.locator("dialog[open]").last
    panel = page.get_by_role("dialog", name="账号资料与设置")
    select = panel.get_by_label("查看账号资料")
    devices = {}
    phones = {c: "+1202555021" + str(i) for i, c in enumerate('ATSV')}
    page.set_default_timeout(12000)
    expect.set_options(timeout=12000)

    def last_request(c, n=1):
        def ready():
            requests = [q for q in devices[c].commands(ACT) if not q.get("cancel")]
            return len(requests) >= n and requests[-1]["request"]
        # Playwright services the in-process bridge on its own event loop.
        def poll():
            page.wait_for_timeout(60)
            return ready()
        return until(poll)

    def answer(c, request, name, owner=None):
        devices[c].emit(ACT, request=request, phone=owner or phones[c], name=name, about="Available", data=solid_png(),
                        privacy=dict(last="contacts", online="match_last_seen", profile="contact_blacklist",
                                     unknown="secret", readreceipts="all", groupadd="new-value"))

    def choose(c):
        select.select_option(index='ATSV'.index(c))

    try:
        page.evaluate("""() => {
          const dispatch = window.dispatch
          window.dispatch=async req=>{
            let r=await dispatch(req)
            if(req.action==='workbench.self')window.lastSelf={request:req.args,error:r.error}
            if(req.action==='session.unlock')window.auth=r.result.session
            return r
          }
          window.audit=req=>dispatch({...req,session:window.auth,id:++window.i})
          window.i=941000
        }""")
        page.locator("input[name=password]").fill(PASSWORD)
        page.get_by_role("button", name="解锁并进入").click()
        for role, code in zip(ROLES, 'ATSV'):
            dev = devices[code] = (HistoryDevice if role in ROLES[:2] else Fixture)(runtime).profile(phones[code], qr=True)
            desk.get_by_role("button", name="关联设备", exact=True).click()
            page.locator('[data-connect-account="'+code+'"]').click()
            modal.get_by_role("button", name="扫码登录 WhatsApp", exact=True).click()
            expect(modal.get_by_alt_text("本机会话配对码")).to_be_visible()
            dev.emit("online")
            expect(modal).to_have_count(0)
            if role in ROLES[:2]:
                until(lambda: dev.commands("sync-settings"))
                dev.emit("archive-ready")
            else:
                until(lambda: dev.watch().get(FIRST))
        expect(desk.locator(".direct-online")).to_have_text("在线 4 / 4")
        assert not any(dev.commands(ACT) for dev in devices.values())
        current = page.evaluate("async()=> (await window.audit({action:'device.list',args:{}})).result.rows")
        a = next(x for x in current if x["account"] == "A")
        identity = dict(account="A", role="assistant", connection=a["ticket"], generation=a["generation"], approval=a["approval"])
        for change in [dict(account="V"), dict(role="third"), dict(generation=-9), dict(approval=-1),
                       dict(phone=phones['V']), dict(jid="123@s.whatsapp.net")]:
            assert page.evaluate("args=>window.audit({action:'workbench.self',args})", identity | change).get("error")
        assert not devices["A"].commands(ACT)
        desk.get_by_role("button", name="账号资料与设置").click()
        v = last_request("V")
        choose("A")
        old = last_request("A")
        assert any(q.get("cancel") and q["request"] == v for q in devices["V"].commands(ACT))
        answer("V", v, "Stale")
        answer("A", old, "Wrong", owner=phones["V"])
        expect(panel.get_by_role("alert")).to_be_visible()
        expect(panel).not_to_contain_text("Wrong")
        panel.get_by_role("button", name="刷新本人资料").click()
        answer("A", last_request("A", 2), "Lin")
        expect(panel.locator("h3")).to_have_text("Lin")
        expect(panel.get_by_alt_text("我的 WhatsApp 头像")).to_be_visible()
        expect(panel).to_contain_text("同最后上线时间")
        expect(panel).to_contain_text("我的联系人（有例外）")
        expect(panel).to_contain_text("未提供")
        expect(panel).not_to_contain_text("secret")
        if shots:
            page.screenshot(path=str(shots / "self-panel.png"), animations="disabled")
        resume = panel.get_by_role("switch", name="A 自动恢复接收")
        original = resume.is_checked()
        resume.click()
        expect(resume).to_be_checked(checked=not original)
        for c in "TSV":
            choose(c)
            token = last_request(c, 2 if c == "V" else 1)
            expect(panel).not_to_contain_text("Lin")
            expect(panel.locator("img")).to_have_count(0)
            answer(c, token, "User "+c)
            expect(panel.locator("h3")).to_have_text("User "+c)
            expect(panel).to_contain_text(phones[c])
        page.set_viewport_size({"width":390,"height":720})
        assert panel.evaluate("d=>d.scrollWidth<=d.clientWidth+1")
        page.keyboard.press("Escape")
        page.set_viewport_size({"width":1500,"height":950})
        seat = desk.get_by_role("button", name="切换到VIP V", exact=True)
        seat.click(button="right")
        late = last_request("V", 3)
        page.keyboard.press("Escape")
        page.wait_for_function("() => window.lastSelf?.request.cancel")
        until(lambda:any(q.get("cancel") and q["request"] == late for q in devices["V"].commands(ACT)))
        answer("V", late, "Do not show")
        seat.press("Shift+F10")
        answer("V", last_request("V", 4), "Current")
        expect(panel.locator("h3")).to_have_text("Current")
        panel.get_by_role("button", name="消息设置", exact=False).click()
        expect(page.get_by_role("dialog", name="消息设置")).to_be_visible()
        page.keyboard.press("Escape")
        seat.click(button="right")
        locked = last_request("V", 5)
        page.evaluate("window.dispatchEvent(new Event('nexus-lock'))")
        expect(panel).to_have_count(0)
        page.wait_for_function("() => window.lastSelf?.request.cancel")
        answer("V", locked, "Hidden")
        expect(desk).not_to_contain_text("Hidden")
        assert all(not dev.commands(x) for dev in devices.values() for x in ("send","group-send","desktop-read","group-read"))
        assert not errors, errors
    except Exception:
        print("Diagnostics",errors,page.evaluate("window.lastSelf"),panel.all_inner_texts(),flush=True)
        raise
    finally:
        page.close()
        process.stdin.close()
        process.wait(timeout=20)


if __name__ == "__main__":
    with temporary_device(HELPER) as runtime, TemporaryDirectory() as home, sync_playwright() as pw:
        browser = pw.chromium.launch(executable_path=which("chromium"))
        run(browser.new_context(offline=True, viewport={"width":1500,"height":950}), runtime, home)
        browser.close()
    print("PASS private and group accounts, scoped privacy, own photo, stale/forged replies, local resume, narrow layout")
