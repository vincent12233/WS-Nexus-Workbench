"""Verify the bundled worker using a disposable direct workspace on Linux.

Default: exercise the real process boundary with a tiny local Node fixture.
WS_TEST_TRANSLATION=/path/to/Translation: use the actual bundled model instead.
"""
from contextlib import contextmanager
from hashlib import sha256
import json
import os
from pathlib import Path
from shutil import which
import subprocess
from tempfile import TemporaryDirectory
from time import monotonic, sleep

from capture import PASSWORD, group_chat, workspace

ROOT = Path(__file__).resolve().parents[1]
FAKE = r"""
const assert = require('node:assert/strict')
const input = require('node:readline').createInterface({input: process.stdin})
assert.equal(process.env.NODE_OPTIONS, undefined)
input.on('line', line => {
  const req = JSON.parse(line)
  assert.deepEqual(Object.keys(req).sort(), ['id','sourceLanguage','targetLanguage','text'])
  const {id, text, sourceLanguage, targetLanguage} = req
  if (targetLanguage === '法语') return
  if (targetLanguage === '俄语') return console.log(JSON.stringify({id:'wrong',text:'stale'}))
  if (targetLanguage === '日语') return console.log(JSON.stringify({id,error:'secret-stderr:' + text}))
  console.log(JSON.stringify({id,text:[process.pid,sourceLanguage,targetLanguage,text].join('|')}))
})
"""


def fixture(runtime):
    files = ["translate.cjs", "ort-wasm-simd-threaded.mjs", "ort-wasm-simd-threaded.wasm",
             "LICENSES.txt", "model/MODEL-LICENSE.txt", "model/config.json",
             "model/tokenizer.json", "model/tokenizer_config.json",
             "model/generation_config.json", "model/special_tokens_map.json",
             "model/onnx/encoder_model_quantized.onnx", "model/onnx/decoder_model_merged_quantized.onnx"]
    lines = []
    for name in files:
        path = runtime / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(FAKE if name == "translate.cjs" else "fixture", encoding="utf-8")
        lines.append(sha256(path.read_bytes()).hexdigest().upper() + "  " + name)
    (runtime / "files.sha256").write_text("\n".join(lines) + "\n", encoding="utf-8")


@contextmanager
def direct(home, binary):
    (home / ".workbench-fixture").touch()
    (home / "WSNexus-Next/workbench.mode").write_text("WSNexus.Workbench/1 direct", encoding="ascii")
    env = {**os.environ, "HOME": str(home), "XDG_DATA_HOME": str(home),
           "NODE_OPTIONS": "--invalid-inherited-flag"}
    proc = subprocess.Popen(["dotnet", str(binary), "--workbench-fixture", "pipe"], env=env,
                            cwd=home, stdin=subprocess.PIPE, stdout=subprocess.PIPE, encoding="utf8")
    key = None

    def call(action, rejected="", **args):
        print(json.dumps(dict(id=1, session=key, action=action, args=args)), file=proc.stdin, flush=True)
        response = json.loads(proc.stdout.readline())
        if rejected:
            assert rejected in response.get("error", ""), response
            return
        assert "result" in response, response
        return response["result"]
    try:
        key = call("session.unlock", password=PASSWORD)["session"]
        yield call
    finally:
        proc.stdin.close()
        assert proc.wait(timeout=15) == 0


def wait_exit(pid):
    deadline = monotonic() + 5
    while Path("/proc", pid).exists():
        assert monotonic() < deadline, "Translation helper still running"
        sleep(.02)


def check(home, binary, real):
    phone = "+12025550187"
    incoming, draft = "How are you today?", "你好，明天见！"
    with workspace(home, create=True) as seed:
        seed("maintenance.account", operation="bind", code="A", role="assistant", binding="test", scope="all")
        item = group_chat(seed, "测试", phone)
        tid = item["threadId"]
        seed("workspace.record", threadId=tid, text=incoming, outgoing=False)
        seed("workspace.draft", threadId=tid, text=draft)
        page = seed("workspace.thread", threadId=tid)
    identity = dict(account="A", threadId=tid, customerId=item["id"], phone=phone, generation=page["generation"])
    reply = dict(messageId=0, targetLanguage="英语", expectedText=draft)
    with direct(home, binary) as call:
        def rpc(op, **args):
            return call("workbench.translation", **identity, op=op, **args)

        def poll(job):
            deadline = monotonic() + job["timeoutSeconds"] + 5
            while monotonic() < deadline:
                result = rpc("poll", jobId=job["jobId"])
                if result["state"] != "running":
                    assert result["sourceRevision"] == job["sourceRevision"]
                    return result
                sleep(.05)
            raise AssertionError("Missing offline result")

        def activate(**args):
            result = rpc("enable", confirm=True, provider="builtin", **args)
            assert result["provider"] == "builtin" and result["enabled"]

        state = rpc("state")
        assert state["builtinAvailable"] and not state["allowed"] and not state["enabled"], state
        rpc("enable", provider="builtin", confirm=True, rejected="授权")
        call("assistant.authorize", account="A", archive=True, model=True, mode="双向")
        rpc("enable", provider="builtin", confirm=False, rejected="确认")
        rpc("enable", provider="builtin", confirm=True, secret="invalid", rejected="内置")
        activate()
        rpc("translate", **(reply | dict(expectedText="wrong")), rejected="原文")
        first = poll(rpc("translate", messageId=page["messages"][0]["id"],
                         targetLanguage="中文", expectedText=incoming))
        second = poll(rpc("translate", **reply))
        assert first["state"] == second["state"] == "done", (first, second)
        assert call("workspace.thread", threadId=tid)["draft"] == draft
        if real:
            print("Local runtime:", incoming, "->", first["text"], draft, "->", second["text"])
            assert any("\u4e00" <= c <= "\u9fff" for c in first["text"])
            assert any("a" <= c <= "z" for c in second["text"].lower())
            return
        pid = first["text"].split("|")[0]
        assert first["text"] == f"{pid}|自动|中文|{incoming}"
        assert second["text"] == f"{pid}|中文|英语|{draft}"
        stale = rpc("translate", **reply)
        call("workspace.draft", **identity, expectedDraft=draft, text="改稿")
        assert poll(stale)["state"] == "failed"
        call("workspace.draft", **identity, expectedDraft="改稿", text=draft)
        call("assistant.authorize", account="A", archive=True, model=False)
        wait_exit(pid)
        call("assistant.authorize", account="A", archive=True, model=True, mode="双向")
        assert not rpc("state")["enabled"]
        activate(timeoutSeconds=1)
        for language in ["法语", "俄语", "日语"]:
            bad = poll(rpc("translate", **(reply | dict(targetLanguage=language))))
            assert bad["state"] == "failed" and not bad["text"] and draft not in bad["issue"], bad
        activate()
        pid = poll(rpc("translate", **reply))["text"].split("|")[0]
        slow = rpc("translate", **(reply | dict(targetLanguage="法语")))
        rpc("cancel", jobId=slow["jobId"])
        rpc("poll", jobId=slow["jobId"], rejected="任务")
        assert poll(rpc("translate", **reply))["state"] == "done"
        pid = poll(rpc("translate", **reply))["text"].split("|")[0]
        rpc("disable")
        wait_exit(pid)
        activate()
        pid = poll(rpc("translate", **reply))["text"].split("|")[0]
        call("session.lock")
        wait_exit(pid)
    with direct(home, binary) as call:
        assert not call("workbench.translation", **identity, op="state")["enabled"]
        activate()
        pid = poll(rpc("translate", **reply))["text"].split("|")[0]
    wait_exit(pid)
    with direct(home, binary) as call:
        # The default build is in a throwaway directory. Never edit supplied runtime files.
        root = binary.parent / "Translation"
        manifest = root / "files.sha256"
        original = manifest.read_bytes()
        manifest.write_bytes(original + b"\n")
        assert not rpc("state")["builtinAvailable"]
        rpc("enable", provider="builtin", confirm=True, rejected="内置")
        manifest.write_bytes(original)
        extra = root / "unexpected.js"
        extra.write_text("unindexed")
        assert not rpc("state")["builtinAvailable"]
        extra.unlink()
        model = root / "model/config.json"
        model.write_text("changed")
        call("workbench.translation", **identity, op="enable", provider="builtin", confirm=True)
        job = call("workbench.translation", **identity, op="translate", **reply)
        assert poll(job)["state"] == "failed"


if __name__ == "__main__":
    with TemporaryDirectory() as work, TemporaryDirectory() as home:
        assets = os.environ.get("WS_TEST_TRANSLATION")
        runtime = Path(assets).resolve(strict=True) if assets else Path(work) / "Translation"
        if not assets:
            fixture(runtime)
        subprocess.run(["dotnet", "build", str(ROOT / "Checks"), "-c", "Release", "--artifacts-path", work,
                        "-p:NuGetAudit=false", "-p:TranslationRuntime=" + str(runtime),
                        "-p:TranslationTestNode=" + str(Path(which("node")).resolve(strict=True))], check=True)
        check(Path(home), Path(work) / "bin/Nexus.Checks/release/Nexus.Checks.dll", bool(assets))
    print("PASS built-in translation over an isolated desktop pipe")
