"""Record a voice note in the workbench composers with Chromium's synthetic microphone. Offline only."""
from base64 import b64decode
from pathlib import Path
from shutil import which
import sys
from tempfile import TemporaryDirectory
from time import time

from playwright.sync_api import expect, sync_playwright

from capture import PASSWORD, workspace
from device import CONTACT, OTHER, SELF, grant, poll
from device_direct import temporary_device, until
from device_history import HistoryDevice, seed_private
from workbench_media import HELD
from workbench_modes import workbench


def check(context, home, runtime, shots=None):
    with workspace(home, create=True) as call:
        seed_private(call)
        call("assistant.authorize", account="A", archive=True, media=True)
        device = HistoryDevice(runtime).profile(SELF)
        scope = dict(scope="all", includeArchived=True, media=True)
        ticket = call("device.probe", **grant(call), **scope, me=SELF, consent=True)["ticket"]
        assert poll(call, ticket)["phase"] == "ready"
        call("device.start", **scope, ticket=ticket, confirm=True, background=True, resume=True)
        call("desk.save", revision=0, options={"start": "chat", "enterSends": True})
    first = len(device.commands("sync-settings"))
    page, process, errors = workbench(context, home, device=True)
    page.set_default_timeout(13000)
    expect.set_options(timeout=13000)
    desk = page.locator(".direct-desk")
    thread = desk.locator(".direct-thread")
    modal = page.locator("dialog[open]").last
    draft = thread.get_by_label("回复草稿", exact=True)
    bar = thread.get_by_role("group", name="录音", exact=True)
    uploads = lambda: device.commands("media-send")

    def button(label, area=thread):
        return area.get_by_role("button", name=label, exact=True)

    def record():
        button("录制语音").click()
        expect(bar).to_contain_text("录音中")
        page.wait_for_timeout(900)

    def send(number, phone):
        """A voice note is always reviewed, also when Enter sends text at once."""
        draft.press("Enter")
        expect(modal).to_contain_text(phone)
        expect(modal.locator("audio")).to_be_visible()
        assert len(uploads()) == number - 1
        modal.get_by_label("我已核对发件账号、收件号码和内容").check()
        button("确认发送这一条", modal).click()
        sent = until(lambda: uploads()[number-1:])[0]
        assert (sent["phone"], sent["kind"], sent["mime"], sent["text"]) == (phone, "audio", "audio/ogg; codecs=opus", "")
        data = b64decode(sent["data"])
        assert sent["name"].endswith(".ogg") and data[:4] == b"OggS" and data[28:36] == b"OpusHead"
        # The browser itself can decode the finished clip, at its real length.
        seconds = page.evaluate("""async data => {
            const bytes = Uint8Array.from(atob(data), c => c.charCodeAt(0))
            return (await new OfflineAudioContext(1, 1, 48000).decodeAudioData(bytes.buffer)).duration
        }""", sent["data"])
        assert .5 < seconds < 5, seconds
        device.emit("private-uploaded", id=sent["id"], at=int(time()))
        expect(button("移除草稿附件")).to_have_count(0)
        expect(draft).to_be_editable()

    try:
        page.locator("input[name=password]").fill(PASSWORD)
        button("解锁并进入", page).click()
        if page.locator(".live-focus").is_visible():
            page.locator(".live-focus").click()
        until(lambda: device.commands("sync-settings")[first:])
        device.emit("archive-ready")
        device.private("发段语音说明一下", key="ASK", at=int(time())-60)
        desk.locator(".live-row").filter(has_text="发段语音说明一下").click()

        # Recording is part of sending files, so that permission comes first.
        expect(button("录制语音")).to_be_enabled()
        button("录制语音").click()
        modal.get_by_label("允许本次连接逐条发送").check()
        modal.get_by_label("允许本次连接发送附件").check()
        modal.locator(".btn.primary").click()
        expect(modal).not_to_be_visible()
        expect(bar).to_have_count(0)
        # Words and a voice note do not go together.
        draft.fill("文字")
        expect(button("录制语音")).to_have_count(0)
        draft.fill("")
        expect(button("录制语音")).to_be_enabled()

        record()
        if shots:
            page.screenshot(path=shots / "voice-recording.png", animations="disabled")
        button("丢弃录音", bar).click()
        expect(bar).to_have_count(0)
        expect(button("移除草稿附件")).to_have_count(0)
        record()
        button("完成录音", bar).click()
        expect(button("移除草稿附件")).to_be_enabled()
        expect(bar).to_have_count(0)
        assert not uploads()
        send(1, CONTACT)

        # A clip is kept while something else has to be handled first.
        expect(button("录制语音")).to_be_enabled()
        record()
        draft.fill("先打了几个字")
        button("完成录音", bar).click()
        expect(bar.locator("audio")).to_be_visible()
        expect(button("加入回复", bar)).to_be_disabled()
        draft.fill("")
        button("加入回复", bar).click()
        expect(button("移除草稿附件")).to_be_enabled()
        expect(bar).to_have_count(0)
        button("移除草稿附件").click()
        expect(button("移除草稿附件")).to_have_count(0)

        # Leaving the chat discards the recording. An unfiled number can receive one too.
        expect(button("录制语音")).to_be_enabled()
        record()
        device.private("新号码来信", phone=OTHER, key="NEW")
        desk.locator(".live-row").filter(has_text="新号码来信").click()
        expect(thread).to_contain_text("新号码来信")
        expect(bar).to_have_count(0)
        expect(button("录制语音")).to_be_enabled()
        record()
        button("完成录音", bar).click()
        expect(button("移除草稿附件")).to_be_enabled()
        send(2, OTHER)
        assert len(uploads()) == 2 and not device.commands("send")
        assert not errors, errors
    except Exception:
        print(page.locator("body").inner_text()[-900:], errors)
        raise
    finally:
        context.close()
        process.stdin.close()
        process.wait(timeout=20)


if __name__ == "__main__":
    shots = Path(sys.argv[1]) if len(sys.argv) > 1 else None
    with temporary_device(HELD) as runtime, sync_playwright() as p, TemporaryDirectory() as home:
        browser = p.chromium.launch(executable_path=which("google-chrome") or which("chromium"),
                                    args=["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream"])
        check(browser.new_context(permissions=["microphone"], viewport={"width": 1500, "height": 950}), home, runtime, shots)
        browser.close()
    print("PASS voice notes: permission, recording, discard, waiting clip, review, Opus in Ogg and unfiled numbers")
