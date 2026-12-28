"""Live customer board, stable IDs, business updates and multi-account routing."""
from base64 import b64decode, b64encode
from datetime import date, timedelta
from shutil import which
from tempfile import TemporaryDirectory

from playwright.sync_api import expect, sync_playwright

from capture import PASSWORD, workspace
from desktop import connect, root, shots
from device import solid_png
from ledger_export import click


def seed(call):
    today = date.today()
    names = ["Rahul Sharma", "Priya Singh", "Karan Das", "David Wilson", "Alice Chen",
             "Arjun Kumar", "Maya Brown", "Robert Davis", "Neha Shah", "+919300007842"]
    portraits = sorted((root / "ui/portraits").glob("*.jpg"))
    photos = ["data:image/jpeg;base64," + b64encode(p.read_bytes()).decode() for p in portraits]
    stages = ["热聊", "已报名", "已开户", "初次联系", "热聊", "已报名", "初次联系", "已开户", "热聊", ""]
    tasks = ["发送课程直播链接", "确认报名信息", "确认资料签收", "预约电话沟通", "回访上课体验",
             "补发签到链接", "", "了解使用情况", "跟进意向课程", ""]
    call("customers.save", name="号码待核对")
    ids = []
    for i in reversed(range(10)):
        phone = f"+91930000{1234 + i * 31}" if i < 9 else names[i]
        portrait = [0, 7, 1, 6, 3, None, 4, 2, None, None][i]
        person = call("customers.save", name=names[i], phone=phone, assistant="A02" if i % 2 else "A01",
                      channel="孟买交流群 02", phase=stages[i], vip=i in (0, 4, 5),
                      checked=i == 0, photo=photos[portrait] if portrait is not None else "")
        customer = person["id"]
        ids.insert(0, customer)
        when = (today - timedelta(days=1)).isoformat()
        call("business.visit", customer=customer, stamp=f"{when} 10:{42-i:02}:00", result="确认客户偏好")
        if i == 0:
            call("business.task", customer=customer, title="后续追踪", due=(today + timedelta(days=3)).isoformat())
            call("business.task", customer=customer, title="待定日期")
        if tasks[i]:
            due = today + timedelta(days=-1 if i == 2 else int(i in (4, 5, 7, 8)))
            call("business.task", customer=customer, title=tasks[i], due=due.isoformat())
    owner = ids[0]
    group = call("groups.save", name="孟买交流群 02", externalId="synthetic-mumbai")
    call("groups.roster", groupId=group["id"], batch="本机名单", stamp=f"{today} 00:00:00",
         rows=[dict(name=names[0], phone="+919300001234")])
    threads = []
    for code in ("A", "B"):
        thread = call("workspace.start", customerId=owner, account=code)["threadId"]
        call("workspace.record", threadId=thread, text="明天有直播吗", outgoing=False)
        threads.append(thread)
    result = call("customers.list", directory=True, sort="contacted")
    row = result["rows"][0]
    assert row["id"] == owner and row["nextTitle"] == tasks[0] and row["nextDue"] == today.isoformat()
    assert row["multipleThreads"] and row["hasUnread"] and row["hasPhoto"] and "photo" not in row
    assert result["counts"]["待回复"] == 1 and result["counts"]["due"] == 8 and result["counts"]["异常"] == 1
    assert call("customers.portrait", id=owner, version=row["version"])["photo"] == photos[0]
    # A MIME label or a small compressed file alone does not establish a valid portrait.
    huge = bytearray(b64decode(solid_png()))
    huge[16:20] = (32768).to_bytes(4, "big")
    for invalid in ("data:image/jpeg;base64," + solid_png(), "data:image/png;base64,broken",
                    "data:image/png;base64," + b64encode(huge).decode(),
                    "data:image/png;base64," + b64encode(bytes(2*1024*1024+1)).decode()):
        call("customers.save", id=owner, version=row["version"], photo=invalid, expect_error="头像")
    assert call("customers.portrait", id=owner, version=row["version"])["photo"] == photos[0]
    assert not call("customers.portrait", id=owner, version=row["version"] - 1).get("photo")
    assert call("customers.list", section="待回复", directory=True)["total"] == 1
    assert call("customers.list", directory=True, q=f"#{owner}")["rows"][0]["id"] == owner
    assert call("customers.list", directory=True, sort="nextDue", asc=True)["rows"][0]["id"] == ids[2]
    return owner, threads, ids[-1]


def check_portraits(page, call, owner, rows, side):
    dialogs = page.locator("dialog[open]")
    viewer = dialogs.last
    image = viewer.locator(".crm-photo img")
    first = rows.first.get_by_role("button", name="放大查看 Rahul Sharma 的头像")
    photo = call("customers.detail", id=owner)["photo"]
    first.press("Enter")
    expect(dialogs).to_have_count(1)
    expect(image).to_have_attribute("src", photo)
    expect(rows.first.get_by_role("checkbox")).not_to_be_checked()
    frame = viewer.locator(".crm-photo")
    frame.press("Space")
    expect(viewer.locator(".crm-photo.zoom")).to_have_count(1)
    assert frame.evaluate("v=>v.scrollWidth>v.clientWidth || v.scrollHeight>v.clientHeight")
    click(viewer, "适合窗口")
    page.keyboard.press("Escape")
    expect(dialogs).to_have_count(0)
    expect(first).to_be_focused()

    # Closing a pending lookup and switching customers must discard its late response.
    page.evaluate("""() => {
        const dispatch = window.dispatch
        window.dispatch = async req => {
            if (req.action !== 'customers.portrait') return dispatch(req)
            window.dispatch = dispatch
            const response = await dispatch(req)
            await new Promise(done => {
                window.releasePortrait = done
                document.body.dataset.portraitHeld = 'yes'
            })
            return response
        }
    }""")
    side.locator(".crm-big-face").click()
    expect(page.locator("body")).to_have_attribute("data-portrait-held", "yes")
    click(viewer, "关闭")
    empty = rows.filter(has_text="Arjun Kumar")
    empty.locator(".crm-face").click()
    page.evaluate("window.releasePortrait()")
    expect(viewer).to_contain_text("暂无头像")
    expect(image).to_have_count(0)
    expect(side).to_contain_text("Rahul Sharma")
    data = solid_png()
    viewer.locator('input[type=file]').set_input_files(
        dict(name="tiny.png", mimeType="image/png", buffer=b64decode(data)))
    expect(dialogs).to_have_count(0)
    expect(empty.locator(".crm-face img")).to_be_visible()
    empty.locator(".crm-name").click()
    viewer.get_by_role("button", name="放大查看 Arjun Kumar 的头像").press("Space")
    expect(dialogs).to_have_count(2)
    expect(image).to_have_attribute("src", "data:image/png;base64," + data)
    expect(viewer).to_contain_text("160 × 160 px")
    expect(viewer).to_contain_text("图片较小")
    assert image.evaluate("async img=>{await img.decode();return Math.min(img.width,img.height)>img.naturalWidth}")
    image.dblclick()
    expect(viewer.locator(".crm-photo.zoom")).to_have_count(1)
    click(viewer, "关闭")
    expect(viewer.locator(".crm-person")).to_contain_text("Arjun Kumar")
    click(viewer, "关闭")

    # A new version in another window must not silently replace the open original.
    empty.locator(".crm-face").click()
    expect(image).to_be_visible()
    previous = call("customers.list", q="Arjun Kumar")["rows"][0]
    call("customers.save", id=previous["id"], version=previous["version"], photo="")
    click(viewer, "重载")
    expect(viewer.get_by_role("alert")).to_contain_text("不可用")
    expect(image).to_have_count(0)
    expect(viewer.locator("input[type=file]")).to_have_count(0)
    click(viewer, "关闭")
    # The original removal was saved in another window. Reload the list first.
    page.evaluate("window.dispatchEvent(new Event('focus'))")
    expect(empty.locator(".crm-face img")).to_have_count(0)
    empty.locator(".crm-face").click()
    click(viewer, "恢复头像自动更新")
    click(viewer, "确认恢复")
    expect(dialogs).to_have_count(0)
    latest = call("customers.list", q="Arjun Kumar")["rows"][0]
    assert latest["version"] == previous["version"] + 2
    side.locator(".crm-big-face").click()
    expect(dialogs).to_have_count(1)
    expect(image).to_have_attribute("src", photo)
    click(viewer, "关闭")


def check(page, call, owner, threads, other):
    def focus():
        page.bring_to_front()
        page.evaluate("window.dispatchEvent(new Event('focus'))")

    def customers():
        page.locator("nav [data-page=customers]").click()

    page.locator("input[name=password]").fill(PASSWORD)
    click(page, "解锁并进入")
    customers()
    board = page.locator(".crm-directory")
    tabs = board.locator(".module-tabs")
    side = board.locator(".crm-side")
    rows = board.locator(".crm-board-list tbody tr")
    dialog = page.locator("dialog[open]").last
    expect(rows).to_have_count(10)
    expect(rows.first).to_contain_text("Rahul Sharma")
    expect(rows.first).not_to_contain_text("+919300001234")
    expect(rows.nth(2)).to_contain_text("已逾期")
    expect(rows.last).to_contain_text("姓名待补充")
    expect(tabs.get_by_role("button", name="待回复")).to_contain_text("1")
    expect(side).to_contain_text("1 个群组")
    expect(side).to_contain_text("发送课程直播链接")
    expect(rows.locator(".crm-face img")).to_have_count(7)
    expect(side.locator(".crm-face img")).to_be_visible()
    expect(side.locator(".crm-dot")).to_be_visible()
    page.evaluate("document.fonts.ready")
    assert board.evaluate("""el=>[el,...el.querySelectorAll('.crm-board,.crm-board-list,.crm-side')].every(
        e=>e.scrollWidth<=e.clientWidth && e.scrollHeight<=e.clientHeight)""")
    if shots:
        page.screenshot(path=shots / "customer-board.png")
    # Crossing the drawer breakpoint must preserve the actual customer, not
    # replace the active row with the first result. A narrow drawer starts shut.
    rows.nth(1).locator('[data-field=phase]').click()
    second = rows.nth(1).locator(".crm-id-line strong").inner_text()
    expect(side.locator(".crm-side-name")).to_contain_text(second)
    page.set_viewport_size({"width": 980, "height": 700})
    expect(side).not_to_be_visible()
    page.set_viewport_size({"width": 1600, "height": 1000})
    expect(side.locator(".crm-side-name")).to_contain_text(second)
    expect(rows.nth(1)).to_have_class("crm-current")
    rows.first.locator('[data-field=phase]').click()
    expect(side).to_contain_text("Rahul Sharma")
    check_portraits(page, call, owner, rows, side)

    # Marking all threads read must not remove a customer who still needs a reply.
    for thread in threads:
        call("workspace.read", threadId=thread)
    focus()
    expect(side.locator(".crm-dot")).to_have_count(0)
    expect(tabs.get_by_role("button", name="待回复")).to_contain_text("1")
    click(side, "发消息")
    expect(dialog.get_by_role("button", name="助理 A")).to_be_visible()
    expect(dialog.get_by_role("button", name="助理 B")).to_be_visible()
    click(dialog, "关闭")
    for thread in threads:
        call("workspace.record", threadId=thread, text="已回复", outgoing=True)
    call("business.save", customer=other, kind="开户", day=date.today().isoformat(),
         title="演练开户", status="已开户")
    call("business.task", customer=owner, title="优先确认", due=(date.today() - timedelta(days=3)).isoformat())
    focus()
    expect(side.locator(".crm-next")).to_contain_text("优先确认")
    expect(tabs.get_by_role("button", name="待回复")).to_contain_text("0")
    expect(rows.last).to_contain_text("已开户")
    side.locator(".crm-next").click()
    task_rows = page.locator("[data-screen=tasks] tbody tr")
    expect(task_rows).to_have_count(1)
    expect(task_rows).to_contain_text("优先确认")
    customers()
    click(side, "跟进")
    expect(dialog).to_contain_text("新建跟进任务")
    expect(dialog.locator(".customer-picker input")).to_have_value("Rahul Sharma +919300001234")
    click(dialog, "取消")
    customers()
    click(side, "编辑")
    expect(dialog.locator("input[name=name]")).to_have_value("Rahul Sharma")
    click(dialog, "取消")
    click(dialog, "关闭")
    # Filtering with the compact drawer closed leaves no prior selection.
    # The first preview after expanding must pin its identity before a refresh.
    page.set_viewport_size({"width": 980, "height": 700})
    expect(side).not_to_be_visible()
    board.get_by_label("负责助理", exact=True).select_option("A02")
    expect(rows).to_have_count(5)
    expect(side).not_to_be_visible()
    page.set_viewport_size({"width": 1600, "height": 1000})
    expect(side).to_contain_text("Priya Singh")
    # If a peer reassigns this customer, do not retarget an open sidebar.
    selected = call("customers.list", q="Priya Singh")["rows"][0]
    call("customers.save", id=selected["id"], version=selected["version"], assistant="A01")
    focus()
    expect(rows).to_have_count(4)
    expect(side).not_to_be_visible()
    rows.first.press("Enter")
    expect(side).to_contain_text("David Wilson")
    click(board, "清除条件")
    board.get_by_label("查找客户").fill(f"C-{owner}")
    expect(rows).to_have_count(1)
    expect(rows.first).to_contain_text("Rahul Sharma")
    page.set_viewport_size({"width": 980, "height": 700})
    expect(side).not_to_be_visible()
    rows.first.locator('[data-field=phase]').click()
    expect(side).to_contain_text("Rahul Sharma")
    click(side, "关闭客户预览")
    expect(side).not_to_be_visible()
    page.set_viewport_size({"width": 1600, "height": 1000})

    # The modal deliberately holds its snapshot. Neither a linked thread nor a
    # new local chat can be opened using a profile that changed in a peer window.
    click(side, "发消息")
    expect(dialog.get_by_role("button", name="助理 A")).to_be_visible()
    old = call("customers.detail", id=owner)["row"]
    call("customers.save", id=owner, version=old["version"], name="Rahul Updated", phone="+919300008876")
    dialog.get_by_role("button", name="助理 A").click()
    expect(dialog.get_by_role("alert")).to_contain_text("资料已变动")
    dialog.get_by_label("所属会话").select_option("C")
    click(dialog, "打开本地会话")
    expect(dialog.get_by_role("alert")).to_contain_text("资料已变化")
    assert len(call("customers.detail", id=owner)["threads"]) == 2
    click(dialog, "关闭")
    focus()
    expect(side).to_contain_text("Rahul Updated")
    click(side, "发消息")
    dialog.get_by_role("button", name="助理 B").click()
    chat = page.locator(".chat-private .chat-center")
    expect(chat.locator("h2")).to_have_text("Rahul Updated")
    expect(chat.locator(".sender")).to_have_text("助理 B")

    # A verified single thread can go straight to the correct account.
    call("workspace.start", customerId=other, account="C")
    customers()
    board.get_by_label("查找客户").fill(f"C-{other}")
    expect(side).to_contain_text(f"C-{other}")
    click(side, "发消息")
    expect(chat.locator("h2")).to_have_text("+919300007842")
    expect(chat.locator(".sender")).to_have_text("助理 C")

    # Maintain the same active filter across renames, number edits and archiving.
    customers()
    board.get_by_label("查找客户").fill(f"C-{other}")
    expect(side).to_contain_text(f"C-{other}")
    click(side, "更多客户操作")
    click(dialog, "业务登记")
    ledger = page.locator("[data-screen=business]")
    picker = ledger.get_by_label("指定客户", exact=True)
    expect(picker).to_have_value("+919300007842 +919300007842")
    old = call("customers.detail", id=other)["row"]
    call("customers.save", id=other, version=old["version"], name="客户新姓名", phone="+919300008877")
    focus()
    expect(picker).to_have_value("客户新姓名 +919300008877")
    expect(ledger.locator("tbody")).to_contain_text("客户新姓名")
    changed = call("customers.detail", id=other)["row"]
    call("customers.archive", id=other, version=changed["version"], reason="演练封存")
    focus()
    expect(picker).to_have_value("")
    expect(ledger.locator(".customer-picker [role=alert]")).to_contain_text("已不可用")
    click(ledger, "清除客户")
    expect(ledger.locator(".customer-picker [role=alert]")).to_have_count(0)

    customers()
    board.get_by_label("查找客户").fill(f"C-{owner}")
    expect(side).to_contain_text("Rahul Updated")
    side.locator(".crm-big-face").click()
    expect(dialog.locator(".crm-photo img")).to_be_visible()
    page.keyboard.press("Control+l")
    expect(page.locator("input[name=password]")).to_be_visible()
    expect(page.locator(".crm-photo, .crm-face")).to_have_count(0)


if __name__ == "__main__":
    with TemporaryDirectory() as home, workspace(home, create=True) as call, sync_playwright() as pw:
        state = seed(call)
        browser = pw.chromium.launch(executable_path=which("chromium"))
        page, process, errors = connect(browser.new_context(
            offline=True, viewport={"width": 1600, "height": 1000}), home)
        expect.set_options(timeout=20000)
        page.set_default_timeout(20000)
        try:
            check(page, call, *state)
            assert not errors, errors
        except Exception:
            print(errors, page.locator("body").inner_text()[-1400:])
            raise
        finally:
            page.close()
            process.stdin.close()
            process.wait(15)
            browser.close()
    print("Customer board, business updates, portrait versions and multi-account routing passed")
