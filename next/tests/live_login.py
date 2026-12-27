"""Account-manager login, first private history and live intake with an offline phone."""
from shutil import which
from tempfile import TemporaryDirectory
from time import time

from playwright.sync_api import expect, sync_playwright

from device import CONTACT, OTHER
from device_archive import click, opened_device
from device_direct import temporary_device
from direct_groups import FAKE


def check(context, home, runtime):
    with opened_device(context, home, runtime) as (page, device, _):
        switch = page.locator(".page-switch select")
        connection = page.locator("[data-screen=accounts] .device-row").filter(has_text="助理 A")
        expect(connection.locator(".sync-status")).to_have_text("已连接 · 等待消息")
        switch.select_option("chat")
        page.locator(".live-mode").get_by_text("四栏总览", exact=True).click()
        column = page.locator(".live-column[data-role=assistant]")
        rows = column.locator(".live-row")
        expect(rows).to_have_count(1)
        header = page.locator(".live-channels [data-role=assistant]")
        device.emit("private-sync", result="requested")
        expect(header).to_contain_text("同步历史中")
        device.emit("private-sync", result="empty")
        expect(header).to_contain_text("历史需核对")
        expect(page.get_by_role("button", name="查看在线连接")).to_contain_text("历史需核对")
        device.emit("private-sync", result="received")
        expect(header).not_to_contain_text("历史需核对")
        # While the larger snapshot is held, a history-only batch has no
        # unread change. The column must still update from the device feed.
        page.locator(".live-board").evaluate("el=>el.setAttribute('data-hold-refresh','')")
        device.emit("private-batch", texts=[dict(phone=CONTACT, key="old", body="登录前的历史消息",
                                                  outgoing=False, at=int(time()) - 180, archived=True)])
        expect(rows.first).to_contain_text("登录前的历史消息")
        expect(page.locator(".live-total b")).to_have_text("0")
        device.private("新号码来信", phone=OTHER, key="other")
        expect(rows.first).to_contain_text("新号码来信")
        expect(rows.first).to_contain_text("待关联")
        expect(page.locator(".live-total b")).to_have_text("1")
        page.locator(".live-board").evaluate("el=>el.removeAttribute('data-hold-refresh')")

        column.locator("input").fill("没有这个人")
        click("清除筛选并显示全部", column)
        expect(rows).to_have_count(2)
        column.locator("input").fill("另一个搜索条件")
        expect(rows).to_have_count(0)
        click("会话", page.locator(".live-tools"))
        people = page.locator(".chat-private .people")
        people.get_by_label("搜索会话").fill("旧搜索")
        expect(people.locator(".person")).to_have_count(0)
        switch.select_option("accounts")
        device.private("已建档实时来信", phone=CONTACT, key="new-linked")
        expect(page.locator("nav [data-page=chat]")).to_have_attribute("aria-description", "2 条未读消息")
        click("会话", page.locator("[data-screen=accounts] .account-card").filter(has_text="测试设备-A"))
        expect(people.get_by_label("搜索会话")).to_have_value("")
        expect(people.locator(".person")).to_have_count(2)
        expect(people.locator(".person").filter(has_text="已建档实时来信")).to_be_visible()
        expect(page.locator(".chat-private .messages")).to_have_count(0)
        expect(page.locator(".live-total b")).to_have_text("2")
        click("四栏总览", page.locator(".live-tools"))
        expect(column.locator("input")).to_have_value("")
        expect(rows).to_have_count(2)
        expect(page.locator(".live-total b")).to_have_text("2")
        assert not device.commands("send") and not device.commands("desktop-read")


if __name__ == "__main__":
    with temporary_device(FAKE) as runtime, TemporaryDirectory() as home, sync_playwright() as pw:
        browser = pw.chromium.launch(executable_path=which("chromium"))
        check(browser.new_context(offline=True), home, runtime)
        browser.close()
    print("PASS login from accounts, old and new private messages, stale filters cleared")
