"""Run the desktop scenarios against a built UI and Release Bridge, one isolated profile at a time."""
import os
import subprocess
import sys
import time
from pathlib import Path


def main():
    folder = Path(__file__).resolve().parent
    separate = {"trial", "upgrade", "windows_package", "regression", "roster_ui"}
    if not os.environ.get("PREVIOUS_BRIDGE"):
        print("未指定 PREVIOUS_BRIDGE，v7 升级兼容检查单独运行。", flush=True)
        separate.add("v7_compatibility")
    if os.name != "nt":
        print("windows_archive_upgrade 需要 Windows 隔离测试环境，请在 Windows 上单独运行。", flush=True)
        separate.add("windows_archive_upgrade")
    cases = [f for f in sorted(folder.glob("*.py")) if f.stem not in separate]
    # REGRESSION_SHARD=2/4 runs every fourth case, starting from the second.
    shard, shards = map(int, os.environ.get("REGRESSION_SHARD", "1/1").split("/"))
    if not 1 <= shard <= shards:
        sys.exit("REGRESSION_SHARD 应为 1/4 这样的分片。")
    cases = cases[shard-1::shards]
    shots = sys.argv[1:]
    failed = []
    for index, case in enumerate(cases, 1):
        start = time.monotonic()
        print(f"\n[{index}/{len(cases)}] {case.stem}", flush=True)
        result = subprocess.run([sys.executable, "-u", str(case), *shots])
        if result.returncode:
            failed.append(case.stem)
        print(f"{case.stem}: {'FAIL' if result.returncode else 'PASS'} ({time.monotonic()-start:.1f}s)", flush=True)
    print(f"{len(cases)-len(failed)}/{len(cases)} passed")
    if failed:
        sys.exit("Failed: " + ", ".join(failed))


if __name__ == "__main__":
    main()
