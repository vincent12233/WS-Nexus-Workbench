"""Seat controls with an isolated fake linked device and an encrypted desktop workspace."""
from playwright.sync_api import expect

from capture import PASSWORD, workspace
from desktop import connect
from seat_online import FIRST, SECOND, SELF, VIP


def check(context, home, fixture):
    with workspace(home, create=True) as call:
        for code, role, transport in (("S", "support", "waha"), ("V", "vip", "device")):
            call("maintenance.account", operation="bind", code=code, role=role,
                 binding="测试设备-" + code, scope="all", transport=transport)

    page, process, errors = connect(context, home)
    page.set_default_timeout(30000)
    expect.set_options(timeout=30000)
    dialog = page.locator("dialog[open]").last
    chat = page.locator(".chat-seats")
    draft = chat.get_by_role("textbox", name="回复草稿", exact=True)
    status = chat.locator(".seat-status")
    messages = chat.locator(".messages")
    method = dialog.get_by_label("接入方式")
    consent = dialog.get_by_label("我允许检查")
    phone = dialog.get_by_label("本人登录号码")

    def button(name):
        return page.get_by_role("button", name=name, exact=True)

    def login(number, pair):
        fixture.profile(number, qr=pair)
        page.keyboard.press("Alt+2" if pair else "Alt+3")
        button("连接账号").click()
        if pair:
            expect(method).to_have_value("waha")
            dialog.get_by_label("访问密钥").fill("unused")
            consent.check()
            method.select_option("device")
        expect(method).to_have_value("device")
        button("手动设置（可选）").click()
        expect(dialog.get_by_label("指定联系人号码")).to_have_count(0)
        expect(dialog.get_by_label("本机端口")).to_have_count(0)
        expect(consent).not_to_be_checked()
        consent.check()
        expect(button("核对身份")).to_be_disabled()
        phone.fill(number)
        expect(consent).not_to_be_checked()
        consent.check()
        button("核对身份").click()
        if pair:
            expect(button("显示配对码")).to_be_disabled()
            dialog.get_by_label("我确认这是自己的本机会话").check()
            button("显示配对码").click()
            expect(dialog.get_by_alt_text("本机会话配对码")).to_be_visible()
            fixture.emit("online")
        expect(dialog).to_contain_text(number)
        all_rooms = dialog.get_by_label("自动接收全部群聊")
        expect(all_rooms).to_be_checked()
        # Manual mode still supports intentionally selecting only one room.
        all_rooms.uncheck()
        expect(dialog).to_contain_text("逐群选择是否接收附件")
        expect(dialog).to_contain_text("手动补收仅含文字")
        expect(dialog).not_to_contain_text("未归档")
        expect(dialog.get_by_role("checkbox", name="归档")).to_have_count(0)
        expect(dialog.get_by_label("允许逐条发送")).not_to_be_checked()
        dialog.get_by_label("我确认这是").check()
        dialog.get_by_label("允许逐条发送").check()
        expect(dialog.get_by_label("我确认这是")).not_to_be_checked()
        expect(button("读取群目录")).to_be_disabled()
        assert not fixture.commands("groups-refresh")
        dialog.get_by_label("我确认这是").check()
        button("读取群目录").click()
        button("在线群目录").click()
        choices = dialog.locator(".seat-choices button")
        expect(choices).to_have_count(2)
        expect(choices.filter(has_text=SECOND)).to_have_count(1)
        choices.filter(has_text=FIRST).click()
        expect(dialog).not_to_contain_text("未归档")
        expect(dialog).to_contain_text("已在手机上归档的群也会接收")
        expect(dialog).to_contain_text("点击「停止接收」")
        expect(button("确认接收")).to_be_disabled()
        assert not fixture.watch()
        dialog.get_by_role("checkbox").check()
        button("确认接收").click()
        expect(status).to_contain_text(FIRST)

    try:
        page.locator("input[name=password]").fill(PASSWORD)
        button("解锁并进入").click()
        page.locator(".page-switch select").select_option("chat")
        page.locator(".live-focus").click()
        # Also exercise UI compatibility with older status snapshots. Only the
        # rendered connection flags change, never a bridge request or a grant.
        page.evaluate("""() => {
            const dispatch = window.dispatch
            window.dispatch = async request => {
                const response = await dispatch(request)
                if (request.action === 'desk.version') {
                    for (const row of response.result?.connections?.peers?.rows || []) {
                        if (['support', 'vip'].includes(row.role))
                            Object.assign(row, {archiveWaiting:true, archiveLimited:true, canRetryArchive:true})
                    }
                }
                return response
            }
        }""")
        login(SELF, True)
        fixture.emit("archive-wait")
        fixture.incoming(FIRST, "客服群来信", archived=True)
        expect(messages).to_contain_text("客服群来信")
        assert list(fixture.watch()) == [FIRST]
        draft.fill("客服群回复")
        expect(status).to_contain_text("接收中")
        expect(status.get_by_role("button", name="从手机补收")).to_be_enabled()
        expect(button("在线发送")).to_be_enabled()
        fixture.emit("reconnecting")
        expect(status).to_contain_text("正在重连")
        expect(button("在线发送")).to_be_disabled()
        draft.press("Enter")
        expect(draft).to_have_value("客服群回复")
        assert not fixture.commands("group-send")
        fixture.emit("online")
        expect(status).to_contain_text("接收中")
        expect(draft).to_have_value("客服群回复")
        expect(button("在线发送")).to_be_enabled()
        assert not fixture.commands("group-send")
        draft.press("Enter")
        expect(dialog).not_to_be_visible()
        expect(messages.locator(".message.outgoing")).to_contain_text("客服群回复")
        sent, = fixture.commands("group-send")
        assert sent["jid"] == FIRST and sent["text"] == "客服群回复"

        login(VIP, False)
        fixture.emit("archive-wait")
        fixture.incoming(FIRST, "VIP 群来信", archived=True)
        expect(messages).to_contain_text("VIP 群来信")
        expect(messages).not_to_contain_text("客服群来信")
        assert not fixture.commands("group-send")
        draft.fill("VIP 群回复")
        expect(status).to_contain_text("接收中")
        expect(status.get_by_role("button", name="从手机补收")).to_be_enabled()
        expect(button("在线发送")).to_be_enabled()
        button("在线发送").evaluate("button=>{button.click(); button.click()}")
        expect(messages.locator(".message.outgoing")).to_contain_text("VIP 群回复")
        expect(dialog).not_to_be_visible()
        vip_sent, = fixture.commands("group-send")
        assert vip_sent["jid"] == FIRST and vip_sent["text"] == "VIP 群回复"

        button("查看在线连接").click()
        row = page.locator(".device-row").filter(has_text="VIP V")
        expect(row).to_be_visible()
        expect(row).not_to_contain_text("归档")
        expect(row).not_to_contain_text("重试历史")
        row.get_by_role("button", name="停止连接").click()
        expect(row).to_have_count(0)
        page.locator(".account-card").filter(has_text="测试设备-V").get_by_role("button", name="连接群聊").click()
        expect(phone).to_have_value(VIP)
        expect(phone).not_to_be_editable()
        button("清除本机配对").click()
        button("取消操作").click()
        button("清除本机配对").click()
        button("确认清除本机配对").click()
        button("手动设置（可选）").click()
        expect(phone).to_have_value(VIP)
        expect(button("清除本机配对")).to_have_count(0)
        dialog.get_by_text("高级选项", exact=True).click()
        button("使用本机 WAHA").click()
        expect(dialog.get_by_label("会话名称")).to_have_value("default")
        expect(dialog.get_by_label("访问密钥")).to_have_value("")
        assert not errors, errors
    finally:
        page.close()
        process.stdin.close()
        process.wait(timeout=20)
