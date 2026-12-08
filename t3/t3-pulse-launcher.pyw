#!/usr/bin/env python3
"""Permanent thin supervisor installed at ~/.t3/bin/antigravity-quota-bridge.pyw.

Keeps its working directory in ~/.t3/bin (never inside the plugin directory so
Windows atomic file updates stay completely lock-free) and supervises
~/.t3/plugins/t3-antigravity-pulse/t3/antigravity-quota-bridge.pyw.

When the plugin self-updates and signals reload (exit code 75), this supervisor
immediately respawns the updated bridge and Node runtime without requiring a
T3 Code restart.
"""

from __future__ import annotations

import os
from pathlib import Path
import subprocess
import sys
import time
import urllib.request

sys.dont_write_bytecode = True

RELOAD_EXIT_CODE = 75
CREATE_NO_WINDOW = 0x08000000 if os.name == "nt" else 0
USER_HOME = Path.home()
BIN_DIR = USER_HOME / ".t3" / "bin"
PLUGIN_DIR = Path(
    os.environ.get("T3_PULSE_PLUGIN_DIR")
    or (USER_HOME / ".t3" / "plugins" / "t3-antigravity-pulse")
)
BRIDGE_SCRIPT = PLUGIN_DIR / "t3" / "antigravity-quota-bridge.pyw"
LOCK_FILE = BIN_DIR / ".t3-pulse-launcher.lock"
BRIDGE_PORT = int(os.environ.get("T3_QUOTA_PORT") or 3426)


def trigger_reload() -> bool:
    try:
        req = urllib.request.Request(
            f"http://127.0.0.1:{BRIDGE_PORT}/reload",
            data=b"{}",
            headers={"Content-Type": "application/json"},
            method="POST",
        )
        opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
        with opener.open(req, timeout=2.0) as resp:
            return resp.status == 200
    except Exception:
        return False


def acquire_singleton():
    BIN_DIR.mkdir(parents=True, exist_ok=True)
    fd = os.open(LOCK_FILE, os.O_CREAT | os.O_RDWR, 0o600)
    try:
        if os.fstat(fd).st_size == 0:
            os.write(fd, b"0")
        os.lseek(fd, 0, os.SEEK_SET)
        if os.name == "nt":
            import msvcrt
            msvcrt.locking(fd, msvcrt.LK_NBLCK, 1)
        else:
            import fcntl
            fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        return fd
    except OSError:
        os.close(fd)
        return None


def main() -> int:
    force_restart = "--force-restart" in sys.argv
    lock_fd = acquire_singleton()
    if lock_fd is None:
        if force_restart:
            trigger_reload()
        return 0

    try:
        os.chdir(BIN_DIR)
        env = os.environ.copy()
        env["PYTHONDONTWRITEBYTECODE"] = "1"
        env["T3_PULSE_PLUGIN_DIR"] = str(PLUGIN_DIR)

        while True:
            if not BRIDGE_SCRIPT.is_file():
                time.sleep(3.0)
                continue
            proc = subprocess.Popen(
                [sys.executable, "-B", str(BRIDGE_SCRIPT), "--supervised"],
                cwd=str(BIN_DIR),
                env=env,
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
                creationflags=CREATE_NO_WINDOW,
            )
            rc = proc.wait()
            if rc == RELOAD_EXIT_CODE:
                time.sleep(0.35)
                continue
            if rc == 0:
                # Normal clean exit (e.g., another instance holds port); wait before retry
                time.sleep(2.5)
                continue
            time.sleep(2.0)
    except KeyboardInterrupt:
        return 0
    finally:
        try:
            os.lseek(lock_fd, 0, os.SEEK_SET)
            if os.name == "nt":
                import msvcrt
                msvcrt.locking(lock_fd, msvcrt.LK_UNLCK, 1)
            else:
                import fcntl
                fcntl.flock(lock_fd, fcntl.LOCK_UN)
        except OSError:
            pass
        os.close(lock_fd)


if __name__ == "__main__":
    raise SystemExit(main())
