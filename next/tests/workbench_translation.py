"""One unlocked chat, a disposable encrypted workspace and a loopback model double."""
from tempfile import TemporaryDirectory
from time import monotonic, sleep

from capture import group_chat, workspace
from model import service

RPC = "workbench.translation"


def check(server, home):
    with workspace(home, create=True) as call:
        phone = "+12025550187"
        chat = group_chat(call, account="A", name="翻译测试", phone=phone)
        tid = chat["threadId"]
        incoming = "Can you confirm the amount of 1,200 please?"
        draft = "确认 1,200"
        call("workspace.record", threadId=tid, outgoing=False, text=incoming)
        call("workspace.draft", threadId=tid, text=draft)
        page = call("workspace.thread", threadId=tid)
        identity = dict(account="A", phone=phone, threadId=tid, customerId=chat["id"], generation=page["generation"])
        other = call("workspace.start", customerId=chat["id"], account="B")["threadId"]
        second = dict(identity, account="B", threadId=other)
        opts = dict(port=server.server_port, model="local-demo:1", confirm=True)
        row = dict(messageId=page["messages"][0]["id"], expectedText=incoming, targetLanguage="中文")
        compose = dict(messageId=0, expectedText=draft, targetLanguage="英语")

        def rpc(op, **kwargs):
            return call(RPC, **dict(identity, op=op, **kwargs))

        def poll(job):
            until = monotonic() + 5
            while monotonic() < until:
                result = rpc("poll", jobId=job["jobId"])
                if result["state"] != "running":
                    assert result["sourceRevision"] == job["sourceRevision"]
                    return result
                sleep(0.02)
            raise AssertionError("Translation failed to complete")

        def auth(enabled=True, mode="双向"):
            call("assistant.authorize", account="A", archive=True, model=enabled, mode=mode)

        assert not rpc("state")["allowed"]
        auth()
        assert rpc("state")["language"] == "英语"
        rpc("translate", **row, expect_error="开启")
        rpc("enable", **dict(opts, confirm=False), expect_error="确认")
        rpc("enable", **dict(opts, model="demo:cloud"), expect_error="本机")
        rpc("enable", **opts, provider="OpenAI", expect_error="本机")
        rpc("enable", **opts, generation=99, expect_error="变化")
        assert rpc("enable", **opts)["enabled"]
        rpc("translate", **dict(row, expectedText="Wrong"), expect_error="原文")
        rpc("translate", **row, role="third", expect_error="助理")
        rpc("translate", **row, phone="+12025550189", expect_error="变化")
        assert not server.posts
        server.wait.clear()
        job = rpc("translate", **row)
        assert server.started.wait(3)
        assert rpc("poll", jobId=job["jobId"])["state"] == "running"
        assert call("workspace.thread", threadId=tid)["draft"] == draft
        call("assistant.authorize", account="B", archive=True, model=True)
        call(RPC, op="enable", **second, **opts)
        call(RPC, op="poll", **second, jobId=job["jobId"], expect_error="任务")
        server.wait.set()
        assert poll(job)["text"] == server.answer
        assert server.posts[-1]["messages"][1]["content"] == incoming
        assert phone not in str(server.posts)
        job = rpc("translate", **compose)
        call("workspace.draft", threadId=tid, expectedDraft=draft, text="改稿")
        stale = poll(job)
        assert stale["state"] == "failed" and not stale["text"]
        job = rpc("translate", **row)
        rpc("cancel", jobId=job["jobId"])
        rpc("poll", jobId=job["jobId"], expect_error="任务")
        job = rpc("translate", **row)
        auth(False)
        auth()
        rpc("poll", jobId=job["jobId"], expect_error="授权")
        assert not rpc("state")["enabled"]
        auth(mode="只发")
        rpc("enable", **opts)
        rpc("translate", **row, expect_error="已关闭")
        compose["expectedText"] = "改稿"
        rpc("enable", **opts, timeoutSeconds=1)
        server.wait.clear()
        try:
            late = poll(rpc("translate", **compose))
            assert late["state"] == "failed" and "超时" in late["issue"]
        finally:
            server.wait.set()
        server.answer = 302
        assert poll(rpc("translate", **compose))["state"] == "failed"
        assert not server.gets
        server.answer = "Changed draft"
        assert poll(rpc("translate", **compose))["text"] == server.answer
        assert call("workspace.thread", threadId=tid)["draft"] == "改稿"
        assert not rpc("disable")["enabled"]
        rpc("enable", **opts)
        server.started.clear()
        server.wait.clear()
        rpc("translate", **compose)
        assert server.started.wait(3)
        call("session.lock")
        server.wait.set()
    with workspace(home) as call:
        assert not call(RPC, op="state", **identity)["enabled"]


if __name__ == "__main__":
    with TemporaryDirectory() as root, service() as fake:
        check(fake, root)
    print("workbench translation passed")
