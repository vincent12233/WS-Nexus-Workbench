"""Four direct accounts edit only their own profile and visibility after a fresh preview."""
import json
from tempfile import TemporaryDirectory
from shutil import which

from playwright.sync_api import sync_playwright, expect

from capture import PASSWORD, workspace
from desktop import shots
from device_direct import temporary_device, until
from device_history import HistoryDevice
from direct_groups import Fixture, bind
from quick_pairing import SCRIPT
from seat_online import FIRST
from workbench_modes import workbench

ROLES = ["assistant", "third", "support", "vip"]
ROLE_NAMES = {"A": "助理私聊", "T": "三方私聊", "S": "客服群聊", "V": "VIP 群聊"}
HELPER = SCRIPT.replace("assert.equal(q.connectionId,connectionId)", """
    assert.equal(q.connectionId,connectionId)
    if(q.action==='desktop-self'){
        assert(!q.phone && !q.jid && !q.id)
        if(q.cancel)continue
        const selfFile=path('self-state')
        const self={name:'User-'+phone.slice(-2),about:'About-'+phone.slice(-2),profile:'contacts',status:'none'}
        if(existsSync(selfFile))Object.assign(self,JSON.parse(readFileSync(selfFile)))
        const about=existsSync(path('no-about')) || q.field==='name' ? undefined : self.about
        const privacy={last:'none',profile:self.profile,status:self.status,online:'all',groupadd:'contacts',readreceipts:'all'}
        emit('desktop-self',{request:q.request,phone,name:self.name,about,data:'',privacy})
        continue
    }
    if(q.action==='desktop-self-edit'){
        assert(!q.phone && !q.jid && !q.id)
        const selfFile=path('self-state')
        if(q.cancel)continue
        const readSelf=()=>{const s={name:'User-'+phone.slice(-2),about:'About-'+phone.slice(-2),profile:'contacts',status:'none'};
            if(existsSync(selfFile))Object.assign(s,JSON.parse(readFileSync(selfFile)));return s;}
        if(existsSync(path('hold-edit'))){
            writeFileSync(path('held-edit'),JSON.stringify({request:q.request,field:q.field,
                before:q.before,value:q.value}))
            while(!existsSync(path('release-edit')))await new Promise(resolve=>setTimeout(resolve,20))
        }
        const state=readSelf()
        if(existsSync(path('edit-uncertain'))){
            emit('desktop-self-edit',{request:q.request,phone,field:q.field,before:q.before,value:q.value,
                result:'uncertain',reason:'timeout'})
            continue
        }
        if(existsSync(path('edit-stale'))){
            emit('desktop-self-edit',{request:q.request,phone,field:q.field,before:q.before,value:q.value,
                result:'stale',current:state[q.field]})
            continue
        }
        if(state[q.field]!==q.before){
            emit('desktop-self-edit',{request:q.request,phone,field:q.field,before:q.before,value:q.value,
                result:'stale',current:state[q.field]})
            continue
        }
        if(!existsSync(path('edit-keep-old'))){
            state[q.field]=q.value
            writeFileSync(selfFile,JSON.stringify(state))
        }
        if(existsSync(path('lose-after-write')))writeFileSync(path('no-about'),'1')
        emit('desktop-self-edit',{request:q.request,phone,field:q.field,before:q.before,value:q.value,
            result:'accepted'})
        continue
    }""", 1)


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

    def choose(c):
        select.select_option(index='ATSV'.index(c))

    def state_file(c):
        return devices[c].run / "self-state"

    def state(c):
        file = state_file(c)
        base = {"name": "User-" + phones[c][-2:], "about": "About-" + phones[c][-2:]}
        if file.exists():
            base.update(json.loads(file.read_text(encoding="utf-8")))
        return base

    def set_state(c, **fields):
        file = state_file(c)
        data = json.loads(file.read_text(encoding="utf-8")) if file.exists() else {}
        data.update(fields)
        file.write_text(json.dumps(data), encoding="utf-8")

    def edits(c):
        return devices[c].commands("desktop-self-edit")

    def preview(c, field, value, old):
        label = "新的 WhatsApp 名称" if field == "name" else "新的 WhatsApp 简介"
        button = "预览名称修改" if field == "name" else "预览简介修改"
        panel.get_by_role("button", name="修改名称" if field=="name" else "修改简介", exact=True).click()
        panel.get_by_label(label).fill(value)
        before = len(edits(c))
        panel.get_by_role("button", name=button, exact=True).click()
        box = panel.get_by_role("group", name="修改预览")
        expect(box).to_be_visible()
        expect(box).to_contain_text(old)
        expect(box).to_contain_text(value)
        expect(box).to_contain_text(phones[c])
        expect(box).to_contain_text(ROLE_NAMES[c] + " · " + c + " · " + phones[c])
        assert len(edits(c)) == before, "preview must not update the profile"
        return box, before

    def check_command(c, field, before, value, count):
        rows = edits(c)
        assert len(rows) == count, (c, len(rows), count)
        row = rows[-1]
        assert row["action"] == "desktop-self-edit"
        assert row["field"] == field and row["before"] == before and row["value"] == value
        assert "phone" not in row and "jid" not in row and "id" not in row
        assert row["connectionId"]

    try:
        page.evaluate("""() => {
          const dispatch = window.dispatch
          window.dispatch=async req=>{
            let r=await dispatch(req)
            if(req.action==='workbench.self'||req.action==='workbench.selfEdit')
              window.lastSelf={action:req.action,request:req.args,error:r.error,result:r.result}
            if(req.action==='workbench.selfEdit'){
              window.selfEditCalls=window.selfEditCalls||[]
              window.selfEditCalls.push({args:req.args,error:r.error,result:r.result})
            }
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
        assert not any(dev.commands("desktop-self") for dev in devices.values())
        rows = page.evaluate("async()=> (await window.audit({action:'device.list',args:{}})).result.rows")
        a = next(x for x in rows if x["account"] == "A")
        identity = dict(account="A", role="assistant", connection=a["ticket"],
                        generation=a["generation"], approval=a["approval"])
        for change in [dict(account="V"), dict(role="third"), dict(generation=-9), dict(approval=-1),
                       dict(phone=phones["V"]), dict(jid="123@s.whatsapp.net")]:
            args = identity | dict(op="preview", field="name", value="X", request="") | change
            assert page.evaluate("args=>window.audit({action:'workbench.selfEdit',args})", args).get("error")
        assert page.evaluate("args=>window.audit({action:'workbench.selfEdit',args})",
                             identity | dict(op="commit", field="name", value="X", request="",
                                             token="0" * 32)).get("error")
        for extra in [{}, {"value":None}, {"value":"\n"}, {"value":"\ufeff"}, {"value":"💬"*140}]:
            assert page.evaluate("args=>window.audit({action:'workbench.selfEdit',args})",
                                 identity | dict(op="preview", field="about") | extra).get("error")
        assert not any(dev.commands("desktop-self") for dev in devices.values())

        desk.get_by_role("button", name="账号资料与设置").click()
        choose("A")
        expect(panel.locator("h3")).to_have_text("User-10")
        expect(panel.get_by_label("修改名称",exact=True)).to_be_visible()
        box,before = preview("A","name","林晓 · 客户服务","User-10")
        token=page.evaluate("window.selfEditCalls.at(-1).result.token")
        if shots:
            page.screenshot(path=shots/"account-preview.png",animations="disabled")
        page.set_viewport_size(dict(width=390,height=720))
        expect(box.get_by_role("button",name="确认提交")).to_be_in_viewport()
        assert panel.evaluate("el=>el.scrollWidth<=el.clientWidth+1")
        if shots:
            page.screenshot(path=shots/"account-compact.png",animations="disabled")
        box.get_by_role("button",name="取消修改").click()
        page.wait_for_function("window.selfEditCalls.some(x=>x.result?.cancelled)")
        assert page.evaluate("args=>window.audit({action:'workbench.selfEdit',args})",
                             identity | dict(op="commit", confirm=True, token=token)).get("error")
        assert len(edits("A"))==before
        page.set_viewport_size(dict(width=1500,height=950))

        # All four roles edit both fields. A preview only reads; confirm updates.
        current = {c: {"name": "User-" + phones[c][-2:], "about": "About-" + phones[c][-2:]} for c in "ATSV"}
        for c in "ATSV":
            choose(c)
            expect(panel.locator("h3")).to_have_text(current[c]["name"])
            for field in ("name", "about"):
                old = current[c][field]
                value = ("名称 " if field == "name" else "简介 ") + c + " ✅"
                box, before = preview(c, field, value, old)
                box.get_by_role("button", name="确认提交", exact=True).click()
                expect(panel.get_by_text("已更新，并已重新读取核对。")).to_be_visible()
                if field == "name":
                    expect(panel.locator("h3")).to_have_text(value)
                else:
                    expect(panel.locator(".own-about")).to_contain_text(value)
                check_command(c, field, old, value, before + 1)
                current[c][field] = value
                page.wait_for_timeout(150)
                assert len(edits(c)) == before + 1, "a confirmed edit must not retry"
                assert panel.get_by_role("group", name="修改预览").count() == 0

        # A long emoji about must survive the helper and the post-write read.
        choose("A")
        for new in ("💬"*139, "", "在线接待 · 9:00–18:00"):
            box, before=preview("A","about",new,current["A"]["about"])
            if not new:
                expect(box).to_contain_text("清空简介")
            box.get_by_role("button",name="确认提交",exact=True).click()
            expect(panel.get_by_text("已更新，并已重新读取核对。")).to_be_visible()
            expect(panel.locator(".own-about")).to_contain_text(new or "未填写")
            check_command("A","about",current["A"]["about"],new,before+1)
            current["A"]["about"]=new
        if shots:
            page.screenshot(path=shots/"account-result.png",animations="disabled")
        # No response is not an empty profile, even when the user intends to clear it.
        no_about=devices["A"].run/"no-about"
        lose=devices["A"].run/"lose-after-write"
        box,before=preview("A","about","",current["A"]["about"])
        no_about.write_text("1")
        box.get_by_role("button",name="确认提交").click()
        expect(panel.get_by_role("alert")).to_contain_text("本次未提交")
        assert len(edits("A"))==before
        panel.get_by_role("button",name="刷新核对").click()
        expect(panel.locator(".own-about")).to_contain_text("设备未提供")
        expect(panel.get_by_label("修改简介",exact=True)).to_have_count(0)
        no_about.unlink()
        panel.get_by_role("button",name="刷新本人资料").click()
        box,before=preview("A","about","",current["A"]["about"])
        lose.write_text("1")
        box.get_by_role("button",name="确认提交").click()
        expect(panel.get_by_role("alert")).to_contain_text("尚未确认")
        assert len(edits("A"))==before+1 and state("A")["about"]==""
        no_about.unlink()
        lose.unlink()
        panel.get_by_role("button",name="刷新核对").click()
        expect(panel.locator(".own-about")).to_contain_text("未填写")
        assert len(edits("A"))==before+1

        # A phone-side change between preview and confirm must stop the edit.
        choose("A")
        old = current["A"]["name"]
        box, before = preview("A", "name", "Stale-A", old)
        set_state("A", name="Phone-Changed-A")
        box.get_by_role("button", name="确认提交", exact=True).click()
        expect(panel.get_by_text("账号或资料已变化，本次未提交。请刷新后重新预览并确认。")).to_be_visible()
        expect(panel.locator("h3")).to_have_text("Phone-Changed-A")
        assert len(edits("A")) == before
        assert panel.get_by_label("修改名称", exact=True).is_disabled()
        panel.get_by_role("button", name="刷新本人资料").click()
        expect(panel.get_by_label("修改名称", exact=True)).to_be_enabled()
        current["A"]["name"] = "Phone-Changed-A"

        # A resolved SDK call is not success until the post-submit read matches.
        choose("T")
        (devices["T"].run / "edit-keep-old").write_text("1")
        old = current["T"]["name"]
        box, before = preview("T", "name", "Unconfirmed-T", old)
        box.get_by_role("button", name="确认提交", exact=True).click()
        expect(panel.get_by_text("已提交，但重新读取尚未确认到新值。请刷新并核对当前资料，不会自动重试。")).to_be_visible()
        expect(panel.locator("h3")).to_have_text(old)
        check_command("T", "name", old, "Unconfirmed-T", before + 1)
        assert panel.get_by_label("修改名称", exact=True).is_disabled()
        page.wait_for_timeout(250)
        assert len(edits("T")) == before + 1
        (devices["T"].run / "edit-keep-old").unlink()
        panel.get_by_role("button", name="刷新本人资料").click()
        expect(panel.get_by_label("修改名称", exact=True)).to_be_enabled()
        box, before = preview("T", "name", "Recovered-T", old)
        box.get_by_role("button", name="确认提交", exact=True).click()
        expect(panel.locator("h3")).to_have_text("Recovered-T")
        check_command("T", "name", old, "Recovered-T", before + 1)
        current["T"]["name"] = "Recovered-T"

        # An uncertain helper result never triggers another edit.
        choose("S")
        (devices["S"].run / "edit-uncertain").write_text("1")
        old = current["S"]["about"]
        box, before = preview("S", "about", "Unknown-S", old)
        box.get_by_role("button", name="确认提交", exact=True).click()
        expect(panel.get_by_text("提交结果不明或超时。请刷新并核对当前资料，不会自动重试。")).to_be_visible()
        check_command("S", "about", old, "Unknown-S", before + 1)
        page.wait_for_timeout(300)
        assert len(edits("S")) == before + 1
        expect(panel.locator(".own-about")).to_contain_text(old)
        (devices["S"].run / "edit-uncertain").unlink()
        panel.get_by_role("button", name="刷新本人资料").click()
        expect(panel.get_by_label("修改简介", exact=True)).to_be_enabled()
        box, before = preview("S", "about", "Known-S", old)
        box.get_by_role("button", name="确认提交", exact=True).click()
        expect(panel.locator(".own-about")).to_contain_text("Known-S")
        current["S"]["about"] = "Known-S"

        # Double click while the helper holds the reply: exactly one update.
        choose("V")
        (devices["V"].run / "hold-edit").write_text("1")
        old = current["V"]["name"]
        box, before = preview("V", "name", "Double-V", old)
        box.get_by_role("button", name="确认提交", exact=True).evaluate("""b => {
            const click = () => b.dispatchEvent(new MouseEvent('click', {bubbles:true,cancelable:true}))
            click(); click()
        }""")
        until(lambda: (devices["V"].run / "held-edit").exists())
        assert len(edits("V")) == before + 1
        (devices["V"].run / "release-edit").write_text("1")
        expect(panel.locator("h3")).to_have_text("Double-V")
        check_command("V", "name", old, "Double-V", before + 1)
        for name in ("hold-edit", "release-edit", "held-edit"):
            file = devices["V"].run / name
            if file.exists():
                file.unlink()
        current["V"]["name"] = "Double-V"

        # Switching accounts while a commit is held must not show its late reply.
        choose("T")
        old = current["T"]["name"]
        (devices["T"].run / "hold-edit").write_text("1")
        box, before = preview("T", "name", "Late-T", old)
        box.get_by_role("button", name="确认提交", exact=True).click()
        until(lambda: (devices["T"].run / "held-edit").exists())
        assert len(edits("T")) == before + 1
        choose("S")
        expect(panel.locator("h3")).to_have_text(current["S"]["name"])
        expect(panel).not_to_contain_text("Late-T")
        (devices["T"].run / "release-edit").write_text("1")
        until(lambda: "Late-T" in state("T")["name"])
        page.wait_for_timeout(250)
        assert len(edits("T")) == before + 1
        choose("T")
        expect(panel.locator("h3")).to_have_text("Late-T")
        for name in ("hold-edit", "release-edit", "held-edit"):
            file = devices["T"].run / name
            if file.exists():
                file.unlink()
        current["T"]["name"] = "Late-T"

        # Privacy is per account. Verify the localised scope and the actual device command.
        def audience_preview(c, field, old, new):
            title = "头像可见范围" if field == "profile" else "简介可见范围"
            labels = {"none": "无人", "contacts": "我的联系人", "all": "所有人"}
            panel.get_by_role("button", name="修改" + title, exact=True).click()
            control = panel.get_by_label("新的" + title)
            expect(control).to_have_value(old)
            control.select_option(new)
            count = len(edits(c))
            panel.get_by_role("button", name="预览" + title + "修改").click()
            box = panel.get_by_role("group", name="修改预览")
            expect(box).to_contain_text(phones[c])
            expect(box.locator("dd").first).to_have_text(labels[old])
            expect(box.locator("dd").last).to_have_text(labels[new])
            assert len(edits(c)) == count
            return box, count

        for c, field, old, new in [('A','profile','contacts','all'), ('T','status','none','contacts'),
                                    ('S','profile','contacts','none'), ('V','status','none','all')]:
            choose(c)
            expect(panel.locator("h3")).to_have_text(current[c]["name"])
            before_visibility = state(c)
            box, count = audience_preview(c, field, old, new)
            if c == 'A':
                expect(box).to_contain_text('所有人都将可以看到你的头像')
                if shots:
                    page.screenshot(path=shots/"privacy-preview.png", animations="disabled")
                page.set_viewport_size(dict(width=390, height=720))
                box.scroll_into_view_if_needed()
                assert panel.evaluate("el=>el.scrollWidth<=el.clientWidth+1")
                page.set_viewport_size(dict(width=1500, height=950))
            box.get_by_role("button", name="确认提交").click()
            expect(panel.locator(".own-notice")).to_contain_text("可见范围已更新")
            check_command(c, field, old, new, count + 1)
            assert state(c)[field] == new
            for key in ("name", "about"):
                assert state(c)[key] == before_visibility[key]
            if c == "S" and shots:
                page.screenshot(path=shots/"privacy-result.png", animations="disabled")

        choose("A")
        box, count = audience_preview("A", "profile", "all", "none")
        set_state("A", profile="contact_blacklist")
        box.get_by_role("button", name="确认提交").click()
        expect(panel.get_by_role("alert")).to_contain_text("本次未提交")
        assert len(edits("A")) == count
        panel.get_by_role("button", name="刷新本人资料").click()
        expect(panel).to_contain_text("我的联系人（有例外）")
        expect(panel.get_by_label("修改头像可见范围")).to_have_count(0)
        for field, value in [('readreceipts','none'), ('profile','contact_blacklist'), ('status','invalid')]:
            args = identity | dict(op="preview", field=field, value=value)
            assert page.evaluate("args=>window.audit({action:'workbench.selfEdit',args})", args).get("error")
        box, count = audience_preview("A", "status", "none", "all")
        choose("T")
        expect(panel.get_by_role("group", name="修改预览")).to_have_count(0)
        assert len(edits("A")) == count

        # A disconnect removes the preview, discards late work, and needs a new preview.
        choose("V")
        old = current["V"]["about"]
        box, before = preview("V", "about", "Disconnect-V", old)
        devices["V"].emit("reconnecting")
        expect(panel.get_by_text("连接恢复后可查看个人资料。")).to_be_visible()
        assert len(edits("V")) == before
        devices["V"].emit("online")
        expect(panel.locator("h3")).to_have_text(current["V"]["name"])
        expect(panel.get_by_role("group", name="修改预览")).to_have_count(0)
        expect(panel.locator(".own-about")).to_contain_text(old)
        assert len(edits("V")) == before
        assert not errors, errors
    except Exception:
        print("Diagnostics", errors, page.evaluate("window.lastSelf"), flush=True)
        print("SelfEditCalls", page.evaluate("window.selfEditCalls"), flush=True)
        print("Devices", {c: dev.commands("desktop-self-edit") for c, dev in devices.items()}, flush=True)
        raise
    finally:
        page.close()
        process.stdin.close()
        process.wait(timeout=20)


if __name__ == "__main__":
    with temporary_device(HELPER) as runtime, TemporaryDirectory() as home, sync_playwright() as pw:
        browser = pw.chromium.launch(executable_path=which("chromium"))
        run(browser.new_context(offline=True, viewport={"width": 1500, "height": 950}), runtime, home)
        browser.close()
    print("PASS four accounts edit own profile and audiences, exceptions, preview, stale/unknown, switch and disconnect")
