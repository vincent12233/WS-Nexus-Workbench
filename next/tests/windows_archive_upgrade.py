"""Upgrade a disposable v15/v16 workspace with two isolated Windows test Bridges."""
import os
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory
from time import monotonic, sleep
from unittest.mock import patch

import capture
from direct_groups import bind


def isolated(path, home):
    marker = subprocess.check_output(
        ["dotnet", str(path), "--check-test-home"], text=True, cwd=home,
        env={**os.environ, "HOME": home, "XDG_DATA_HOME": home},
        stdin=subprocess.DEVNULL, timeout=15)
    if marker.strip() != "WSNexus isolated Windows Bridge/1":
        raise SystemExit("Windows test Bridge with disposable HOME required")


def check(home, previous):
    isolated(previous, home)
    isolated(capture.bridge, home)
    with patch.object(capture, "bridge", previous), capture.workspace(home, create=True) as call:
        version_before = call("maintenance.upgradeReport")["当前版本"]
        assert version_before in (15, 16)
        bind(call, "A", "assistant")
        call("assistant.authorize", account="A", archive=True)
        customer = capture.group_customer(call, "升级验证", "+12025550112")
        thread = call("workspace.start", account="A", customerId=customer["id"])["threadId"]
        call("workspace.draft", account="A", threadId=thread, customerId=customer["id"], text="昨晚的草稿")
        backup = call("maintenance.backup")["id"]

    with capture.workspace(home) as call:
        assert call("maintenance.upgradeReport")["当前版本"] == 18
        args = dict(role="assistant", account="A", inboxPage=True, draftPreview=True)
        row, = call("workspace.snapshot", **args, phoneArchive="active")["contacts"]
        assert row["threadId"] == thread and row["draftPreview"] == "昨晚的草稿"
        assert not call("workspace.snapshot", **args, phoneArchive="archived")["contacts"]
        assert call("maintenance.preview", id=backup)["version"] == version_before
        for version, item in [(version_before, backup), (18, call("maintenance.backup")["id"])]:
            deadline = monotonic() + 25
            result = call("maintenance.verifyBackup", id=item)
            while "ticket" in result:
                assert monotonic() < deadline
                sleep(.08)
                result = call("maintenance.verifyBackup", ticket=result["ticket"])
            assert result["version"] == version and result["digest"]
        assert call("maintenance.health")["integrity"]
        assert not call("device.list")["rows"]


if __name__ == "__main__":
    if os.name != "nt":
        raise SystemExit("Requires isolated Windows test Bridges")
    with TemporaryDirectory() as home:
        check(home, Path(os.environ["PREVIOUS_BRIDGE"]).resolve(strict=True))
    print("PASS previous workspace to v18, preserved draft, previous and current encrypted backups, no device started")
