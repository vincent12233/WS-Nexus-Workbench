"""Run sustained message bursts before the five-account crash and restore checks."""
import os

from workbench_five_recovery import run


if __name__ == "__main__":
    run(int(os.environ.get("WS_WORKBENCH_SOAK_CYCLES", "20")),
        int(os.environ.get("WS_WORKBENCH_SOAK_SECONDS", "0")))
