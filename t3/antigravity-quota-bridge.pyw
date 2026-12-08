#!/usr/bin/env python3
"""Local quota & Antigravity Pulse status-bar service for T3 Code.

1. Serves T3 Code's documented `HttpQuotaResponse` (`version: 1`) on
   http://127.0.0.1:3426/quotas for the Usage -> Limits dialog.
2. Incrementally reads the active T3 Code conversation's Antigravity SQLite
   trajectory (TPS, session tokens, cache hit %, context window, rounds) +
   account quotas + user preferences from Antigravity Pulse, and renders a
   pixel-faithful vector replica of the `antigravity-pulse` status strip below
   `[data-chat-composer-form="true"]` via the `t3-pulse-bar` theme.
"""

from __future__ import annotations

import base64
import datetime as dt
import functools
import glob
import hashlib
import html
import json
import logging
import math
import os
import re
import shutil
import socket
import sqlite3
import struct
import subprocess
import sys
import tempfile
import threading
import time
import urllib.parse
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any

sys.dont_write_bytecode = True

HOST = "127.0.0.1"
PORT = int(os.environ.get("T3_QUOTA_PORT") or 3426)
RUNTIME_PORT = int(os.environ.get("T3_PULSE_RUNTIME_PORT") or 3427)
BRIDGE_VERSION = "5.1.0"
RELOAD_EXIT_CODE = 75
CACHE_TTL_SECONDS = 30.0
SUBPROCESS_TIMEOUT_SECONDS = 18.0
BAR_POLL_INTERVAL_SECONDS = 1.5
CREATE_NO_WINDOW = 0x08000000 if os.name == "nt" else 0

THEME_ID = "t3-pulse-bar"
THEME_NAME = "T3 Code + Pulse Bar"

SCRIPT_PATH = Path(__file__).resolve()
SCRIPT_DIR = SCRIPT_PATH.parent
PLUGIN_ROOT = SCRIPT_DIR.parent
USER_HOME = Path.home()
LOCAL_APP_DATA = Path(os.environ.get("LOCALAPPDATA") or (USER_HOME / "AppData" / "Local"))
T3_BIN_DIR = USER_HOME / ".t3" / "bin"
T3_USERDATA = USER_HOME / ".t3" / "userdata"
T3_SETTINGS_PATH = T3_USERDATA / "settings.json"
T3_STATE_DB_PATH = T3_USERDATA / "statev2.sqlite"
T3_THEMES_DIR = T3_USERDATA / "themes"
T3_THEME_FILE = T3_THEMES_DIR / f"{THEME_ID}.json"
T3_ANTIGRAVITY_ROOT = T3_USERDATA / "providers" / "antigravity"
PULSE_PREFS_PATH = LOCAL_APP_DATA / "AntigravityPulse" / "preferences.json"
NODE_RUNTIME_SCRIPT = (
    SCRIPT_DIR / "t3-pulse-runtime.mjs"
    if (SCRIPT_DIR / "t3-pulse-runtime.mjs").is_file()
    else T3_BIN_DIR / "t3-pulse-runtime.mjs"
)
QUOTA_DISK_CACHE_PATH = T3_USERDATA / "pulse-data" / "quota-cache.json"
LOG_PATH = T3_USERDATA / "logs" / "antigravity-quota-bridge.log"


def _read_plugin_version() -> str:
    for cand in (PLUGIN_ROOT / "plugin.json", PLUGIN_ROOT / "upstream" / "plugin.json"):
        if cand.is_file():
            try:
                data = json.loads(cand.read_text(encoding="utf-8-sig"))
                ver = str(data.get("version") or "").strip()
                if ver:
                    return ver
            except Exception:
                pass
    return BRIDGE_VERSION


VERSION = f"{BRIDGE_VERSION}+{_read_plugin_version()}"

UUID_RE = re.compile(r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}", re.I)
HEX_COLOR_RE = re.compile(r"^#([0-9a-f]{3}|[0-9a-f]{6})$", re.I)

GROUP_LABELS = {
    "Gemini Models": "Gemini 模型池 (Neon / Carbon / Hydrogen / Orchestrator)",
    "Claude and GPT models": "Claude & GPT 模型池 (Opus 5.5 / Sonnet 5.5)",
}

WINDOW_ORDER = {"session": 0, "weekly": 1, "monthly": 2, "other": 3}

# Exact `antigravity-pulse` palettes (`compat/theme.cjs` + `compat/inline-widget.cjs`)
PULSE_PALETTES: dict[str, dict[str, str]] = {
    "dark": {
        "background": "#1c1d1f",
        "foreground": "#e1e3e7",
        "chip": "#aaaeb6",
        "muted": "#adb2ba",
        "accent": "#85a8ff",
        "emphasis": "#dbe5ff",
        "context_accent": "#7688b2",
        "quota_accent": "#7ea5ff",
        "separator": "rgba(255, 255, 255, 0.082)",
        "track": "rgba(255, 255, 255, 0.082)",
        "ring": "#9fadc7",
        "ring_track": "#565c67",
        "success": "#8bb19b",
        "warning": "#f59e0b",
        "danger": "#e99b9b",
        "bolt": "#fbbf24",
        "divider": "rgba(225, 227, 231, 0.16)",
    },
    "light": {
        "background": "#ffffff",
        "foreground": "#202631",
        "chip": "#485261",
        "muted": "#596575",
        "accent": "#315fc4",
        "emphasis": "#284e9b",
        "context_accent": "#4e6799",
        "quota_accent": "#4678e6",
        "separator": "rgba(24, 37, 59, 0.125)",
        "track": "#dce2ec",
        "ring": "#4667a0",
        "ring_track": "#c5cedd",
        "success": "#347451",
        "warning": "#d97706",
        "danger": "#b13c3c",
        "bolt": "#d97706",
        "divider": "rgba(32, 38, 49, 0.16)",
    },
}

# Exact stock `t3-code` light & dark palettes from T3 Code 0.1.13
STOCK_LIGHT_COLORS: dict[str, str] = {
    "searchMatchBackground": "#ffde8b",
    "searchMatchForeground": "#21180a",
    "searchMatchActiveBackground": "#eea52b",
    "searchMatchActiveForeground": "#21180a",
    "canvas": "#fcfcfc",
    "chrome": "#fcfcfc",
    "toolbar": "#fcfcfc",
    "toolbarForeground": "#27272a",
    "toolbarBorder": "#e4e4e7",
    "toolbarControl": "#ffffff",
    "toolbarControlForeground": "#27272a",
    "toolbarControlHover": "#f4f4f5",
    "surface": "#ffffff",
    "surfaceRaised": "#fcfcfc",
    "surfaceOverlay": "#ffffff",
    "text": "#27272a",
    "textMuted": "#71717b",
    "border": "#e4e4e7",
    "input": "#d4d4d8",
    "focus": "#1b4ed8",
    "accent": "#1b4ed8",
    "accentForeground": "#ffffff",
    "secondary": "#fafafa",
    "secondaryForeground": "#27272a",
    "muted": "#fafafa",
    "mutedForeground": "#71717b",
    "placeholder": "#71717b",
    "secondaryLabel": "#71717b",
    "iconMuted": "#71717b",
    "error": "#fb2c36",
    "errorForeground": "#c10007",
    "errorSurface": "#fcebec",
    "warning": "#fe9a00",
    "warningForeground": "#bb4d00",
    "warningSurface": "#fcf4e8",
    "update": "#1b4ed8",
    "updateForeground": "#1b4ed8",
    "updateSurface": "#e0e6f7",
    "accentSurface": "#f4f4f5",
    "accentSurfaceForeground": "#18181b",
    "messageSurface": "#f4f4f5",
    "messageForeground": "#27272a",
    "messageAction": "#1b4ed8",
    "messageActionForeground": "#ffffff",
    "messageActionHover": "#3160db",
    "codeBackground": "#ffffff",
    "codeForeground": "#27272a",
    "sidebar": "#fafafa",
    "sidebarForeground": "#27272a",
    "sidebarMutedForeground": "#71717b",
    "sidebarControlSurface": "#f4f4f5",
    "sidebarRowHover": "#fcfcfc",
    "sidebarRowActive": "#ffffff",
    "sidebarRowSelected": "#ffffff",
    "sidebarBorder": "#e4e4e7",
    "terminalBackground": "#fcfcfc",
    "terminalForeground": "#27272a",
    "terminalCursor": "#26384e",
    "terminalSelection": "#d0d6dd",
    "terminalScrollbar": "#d6d6d6",
    "terminalScrollbarHover": "#bdbdbd",
}

STOCK_DARK_COLORS: dict[str, str] = {
    "searchMatchBackground": "#8c6c1f",
    "searchMatchForeground": "#f5f5f5",
    "searchMatchActiveBackground": "#eea52b",
    "searchMatchActiveForeground": "#21180a",
    "canvas": "#0a0a0a",
    "chrome": "#0a0a0a",
    "toolbar": "#0a0a0a",
    "toolbarForeground": "#f5f5f5",
    "toolbarBorder": "#191919",
    "toolbarControl": "#111111",
    "toolbarControlForeground": "#f5f5f5",
    "toolbarControlHover": "#141414",
    "surface": "#111111",
    "surfaceRaised": "#111111",
    "surfaceOverlay": "#111111",
    "text": "#f5f5f5",
    "textMuted": "#818181",
    "border": "#191919",
    "input": "#1e1e1e",
    "focus": "#346bf1",
    "accent": "#346bf1",
    "accentForeground": "#ffffff",
    "secondary": "#111111",
    "secondaryForeground": "#f5f5f5",
    "muted": "#111111",
    "mutedForeground": "#818181",
    "placeholder": "#818181",
    "secondaryLabel": "#818181",
    "iconMuted": "#818181",
    "error": "#fb414a",
    "errorForeground": "#ff6467",
    "errorSurface": "#301214",
    "warning": "#fe9a00",
    "warningForeground": "#ffb900",
    "warningSurface": "#312108",
    "update": "#346bf1",
    "updateForeground": "#51a2ff",
    "updateSurface": "#121b34",
    "accentSurface": "#141414",
    "accentSurfaceForeground": "#f5f5f5",
    "messageSurface": "#141414",
    "messageForeground": "#f5f5f5",
    "messageAction": "#346bf1",
    "messageActionForeground": "#ffffff",
    "messageActionHover": "#3061d9",
    "codeBackground": "#111111",
    "codeForeground": "#f5f5f5",
    "sidebar": "#000000",
    "sidebarForeground": "#f1f3f7",
    "sidebarMutedForeground": "#a3a3a3",
    "sidebarControlSurface": "#0a0a0a",
    "sidebarRowHover": "#131313",
    "sidebarRowActive": "#1a1b1b",
    "sidebarRowSelected": "#111111",
    "sidebarBorder": "#141414",
    "terminalBackground": "#0a0a0a",
    "terminalForeground": "#f5f5f5",
    "terminalCursor": "#b4cbff",
    "terminalSelection": "#343a47",
    "terminalScrollbar": "#222222",
    "terminalScrollbarHover": "#363636",
}


def setup_logging() -> None:
    try:
        LOG_PATH.parent.mkdir(parents=True, exist_ok=True)
        logging.basicConfig(
            filename=str(LOG_PATH),
            level=logging.INFO,
            format="%(asctime)s [%(levelname)s] %(message)s",
            encoding="utf-8",
        )
    except Exception:
        logging.basicConfig(level=logging.INFO)


# ---------------------------------------------------------------------------
# Sub-pixel Font Advance Width Measurement (Segoe UI + Microsoft YaHei @ 11px)
# ---------------------------------------------------------------------------

def _load_win_fonts() -> tuple[Any, Any]:
    try:
        from PIL import ImageFont

        win_fonts = Path(os.environ.get("WINDIR") or r"C:\Windows") / "Fonts"
        reg_path = win_fonts / "segoeui.ttf"
        bold_path = win_fonts / "seguisb.ttf"
        if reg_path.is_file() and bold_path.is_file():
            return (
                ImageFont.truetype(str(reg_path), 110),
                ImageFont.truetype(str(bold_path), 110),
            )
    except Exception:
        pass
    return (None, None)


_FONT_REG, _FONT_SEMIBOLD = _load_win_fonts()

_FALLBACK_CHAR_WIDTHS: dict[str, float] = {
    " ": 2.95,
    ".": 2.35,
    "·": 2.60,
    "/": 4.10,
    "%": 8.95,
    "—": 11.0,
    "-": 4.50,
    "t": 3.70,
    "o": 6.30,
    "k": 5.35,
    "s": 4.65,
    "h": 6.15,
    "W": 10.1,
    "C": 6.85,
    "x": 5.15,
    "K": 6.45,
    "M": 9.65,
    "B": 6.35,
    "T": 5.95,
}


def _is_cjk(ch: str) -> bool:
    cp = ord(ch)
    return (
        0x2E80 <= cp <= 0x9FFF
        or 0xF900 <= cp <= 0xFAFF
        or 0xFE30 <= cp <= 0xFE4F
        or 0xFF00 <= cp <= 0xFFEF
    )


@functools.lru_cache(maxsize=512)
def measure_text_px(text: str, bold: bool = False) -> float:
    if not text:
        return 0.0
    font = _FONT_SEMIBOLD if bold else _FONT_REG
    total = 0.0
    latin_buf: list[str] = []

    def flush_latin() -> None:
        nonlocal total
        if not latin_buf:
            return
        chunk = "".join(latin_buf)
        latin_buf.clear()
        if font is not None:
            try:
                total += float(font.getlength(chunk)) / 10.0
                return
            except Exception:
                pass
        for c in chunk:
            if c.isdigit():
                total += 6.05 if bold else 5.90
            else:
                w = _FALLBACK_CHAR_WIDTHS.get(c, 5.85)
                total += w * (1.03 if bold else 1.0)

    for ch in text:
        if _is_cjk(ch):
            flush_latin()
            total += 11.15 if bold else 11.0
        else:
            latin_buf.append(ch)
    flush_latin()
    return total


# ---------------------------------------------------------------------------
# Minimal Protobuf wire decoder for Antigravity `gen_metadata`
# ---------------------------------------------------------------------------

def pb_fields(buf: bytes, keep_tags: set[int] | None = None) -> dict[int, list[Any]]:
    off = 0
    n = len(buf)
    out: dict[int, list[Any]] = {}
    while off < n:
        tag = 0
        shift = 0
        while True:
            if off >= n:
                return out
            b = buf[off]
            off += 1
            tag |= (b & 0x7F) << shift
            if not (b & 0x80):
                break
            shift += 7
        fnum = tag >> 3
        wire = tag & 7
        if fnum == 0:
            break
        if wire == 0:
            val = 0
            shift = 0
            while True:
                if off >= n:
                    return out
                b = buf[off]
                off += 1
                val |= (b & 0x7F) << shift
                if not (b & 0x80):
                    break
                shift += 7
            if keep_tags is None or fnum in keep_tags:
                out.setdefault(fnum, []).append(val)
        elif wire == 1:
            if off + 8 > n:
                break
            if keep_tags is None or fnum in keep_tags:
                out.setdefault(fnum, []).append(struct.unpack("<d", buf[off : off + 8])[0])
            off += 8
        elif wire == 5:
            if off + 4 > n:
                break
            if keep_tags is None or fnum in keep_tags:
                out.setdefault(fnum, []).append(struct.unpack("<f", buf[off : off + 4])[0])
            off += 4
        elif wire == 2:
            ln = 0
            shift = 0
            while True:
                if off >= n:
                    return out
                b = buf[off]
                off += 1
                ln |= (b & 0x7F) << shift
                if not (b & 0x80):
                    break
                shift += 7
            if off + ln > n:
                break
            if keep_tags is None or fnum in keep_tags:
                out.setdefault(fnum, []).append(buf[off : off + ln])
            off += ln
        else:
            break
    return out


def pb_int(msg: dict[int, list[Any]], key: int) -> int:
    vals = msg.get(key)
    if not vals:
        return 0
    v = vals[0]
    return int(v) if isinstance(v, int) else 0


def pb_str(msg: dict[int, list[Any]], key: int) -> str:
    vals = msg.get(key)
    if not vals or not isinstance(vals[0], (bytes, bytearray)):
        return ""
    try:
        return vals[0].decode("utf-8", errors="replace").strip()
    except Exception:
        return ""


def pb_duration_sec(msg: dict[int, list[Any]], key: int) -> float | None:
    vals = msg.get(key)
    if not vals or not isinstance(vals[0], (bytes, bytearray)):
        return None
    sub = pb_fields(vals[0], {1, 2})
    secs = pb_int(sub, 1)
    nanos = pb_int(sub, 2)
    total = secs + nanos / 1e9
    return total if total >= 0 else None


def decode_gen_row(blob: bytes) -> dict[str, Any] | None:
    root = pb_fields(blob, {1})
    chat_bytes = root.get(1, [None])[0]
    if not isinstance(chat_bytes, (bytes, bytearray)):
        return None
    chat = pb_fields(chat_bytes, {4, 9, 11, 12, 19, 21})

    model_display = pb_str(chat, 21) or pb_str(chat, 19)
    model_slug = pb_str(chat, 19)
    ttft_sec = pb_duration_sec(chat, 11)
    stream_sec = pb_duration_sec(chat, 12)

    max_ctx = 0
    csm_bytes = chat.get(9, [None])[0]
    if isinstance(csm_bytes, (bytes, bytearray)):
        csm = pb_fields(csm_bytes, {10})
        cwm_bytes = csm.get(10, [None])[0]
        if isinstance(cwm_bytes, (bytes, bytearray)):
            cwm = pb_fields(cwm_bytes, {1, 4})
            max_ctx = pb_int(cwm, 4)

    usage_bytes = chat.get(4, [None])[0]
    if not isinstance(usage_bytes, (bytes, bytearray)):
        return None
    u = pb_fields(usage_bytes, {2, 3, 4, 5, 7, 9, 10, 11, 12})

    uncached_in = pb_int(u, 2)
    cache_write = pb_int(u, 4)
    cache_read = pb_int(u, 5)
    thinking_out = pb_int(u, 9)
    response_out = pb_int(u, 10)
    output_tokens = max(pb_int(u, 3), thinking_out + response_out)
    total_in = uncached_in + cache_read + cache_write

    if total_in + output_tokens <= 0:
        return None

    dedupe_id = pb_str(u, 11) or pb_str(u, 12) or pb_str(u, 7)
    return {
        "dedupeId": dedupe_id,
        "model": model_display,
        "modelSlug": model_slug,
        "uncachedIn": uncached_in,
        "cacheRead": cache_read,
        "cacheWrite": cache_write,
        "totalIn": total_in,
        "output": output_tokens,
        "thinking": min(output_tokens, thinking_out),
        "ttftSec": ttft_sec,
        "streamSec": stream_sec,
        "maxContext": max_ctx,
    }


# ---------------------------------------------------------------------------
# Antigravity Quota Reader (`agy usage --json`)
# ---------------------------------------------------------------------------

def find_agy_binary(custom_path: str = "") -> str | None:
    candidates = []
    if custom_path.strip():
        candidates.append(os.path.expanduser(custom_path.strip()))
    candidates.extend(
        [
            str(LOCAL_APP_DATA / "agy" / "bin" / "agy.exe"),
            str(USER_HOME / ".gemini" / "bin" / "agy.exe"),
        ]
    )
    which_agy = shutil.which("agy")
    if which_agy:
        candidates.append(which_agy)
    for path in candidates:
        if path and os.path.isfile(path):
            return path
    return None


def discover_antigravity_instances() -> list[dict[str, str]]:
    instances: list[dict[str, str]] = []
    seen_dirs: set[str] = set()

    if T3_SETTINGS_PATH.is_file():
        try:
            settings = json.loads(T3_SETTINGS_PATH.read_text(encoding="utf-8"))
            provider_instances = settings.get("providerInstances") or {}
            if isinstance(provider_instances, dict):
                for instance_id, cfg in provider_instances.items():
                    if not isinstance(cfg, dict) or cfg.get("driver") != "antigravity":
                        continue
                    if cfg.get("enabled") is False:
                        continue
                    digest = hashlib.sha256(instance_id.encode("utf-8")).hexdigest()
                    acp_dir = T3_ANTIGRAVITY_ROOT / digest / "antigravity-acp"
                    if (acp_dir / "antigravity-oauth-token").is_file():
                        norm = os.path.normcase(str(acp_dir))
                        seen_dirs.add(norm)
                        inner_cfg = cfg.get("config") if isinstance(cfg.get("config"), dict) else {}
                        instances.append(
                            {
                                "instanceId": instance_id,
                                "acpDir": str(acp_dir),
                                "binaryPath": str(inner_cfg.get("binaryPath") or ""),
                            }
                        )
        except Exception as exc:
            logging.warning("Failed to parse settings.json: %s", exc)

    if not instances and T3_ANTIGRAVITY_ROOT.is_dir():
        for token_file in sorted(
            glob.glob(str(T3_ANTIGRAVITY_ROOT / "*" / "antigravity-acp" / "antigravity-oauth-token"))
        ):
            acp_dir_str = os.path.dirname(token_file)
            norm = os.path.normcase(acp_dir_str)
            if norm not in seen_dirs:
                seen_dirs.add(norm)
                instances.append(
                    {
                        "instanceId": "antigravity",
                        "acpDir": acp_dir_str,
                        "binaryPath": "",
                    }
                )

    return instances


def read_profile_email(acp_dir: str) -> str:
    token_path = os.path.join(acp_dir, "antigravity-oauth-token")
    try:
        with open(token_path, "r", encoding="utf-8") as f:
            data = json.load(f)
        email = data.get("id_token_email")
        return email.strip() if isinstance(email, str) else ""
    except Exception:
        return ""


def normalize_reset_iso(raw: Any, now_utc: dt.datetime) -> str | None:
    if not isinstance(raw, str) or not raw.strip():
        return None
    text = raw.strip()
    if text.endswith("Z"):
        text = text[:-1] + "+00:00"
    try:
        parsed = dt.datetime.fromisoformat(text)
    except ValueError:
        return None
    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=dt.timezone.utc)
    parsed_utc = parsed.astimezone(dt.timezone.utc)
    if parsed_utc <= now_utc or parsed_utc.year >= 2100:
        return None
    return parsed_utc.strftime("%Y-%m-%dT%H:%M:%S.%f")[:-3] + "Z"


def map_bucket_to_window(bucket: dict[str, Any], index: int, now_utc: dt.datetime) -> dict[str, Any] | None:
    rem = bucket.get("remaining_fraction")
    if not isinstance(rem, (int, float)):
        return None
    used_percent = round(max(0.0, min(100.0, (1.0 - float(rem)) * 100.0)), 2)

    raw_window = str(bucket.get("window") or "").strip().lower()
    raw_name = str(bucket.get("name") or "").strip()
    bucket_id = str(bucket.get("id") or f"window-{index}").strip() or f"window-{index}"

    if raw_window in ("5h", "session") or "five hour" in raw_name.lower():
        kind = "session"
        label = "5 小时限额"
    elif raw_window == "weekly" or "weekly" in raw_name.lower():
        kind = "weekly"
        label = "每周限额 (7 天)"
    elif raw_window == "monthly" or "monthly" in raw_name.lower():
        kind = "monthly"
        label = raw_name or "每月限额"
    else:
        kind = "other"
        label = raw_name or bucket_id

    window_obj: dict[str, Any] = {
        "id": bucket_id,
        "kind": kind,
        "label": label,
        "usedPercent": used_percent,
    }
    resets_at = normalize_reset_iso(bucket.get("reset_time"), now_utc)
    if resets_at is not None:
        window_obj["resetsAt"] = resets_at
    return window_obj


def probe_instance_quota(instance: dict[str, str]) -> list[dict[str, Any]]:
    agy_bin = find_agy_binary(instance.get("binaryPath", ""))
    if not agy_bin:
        raise RuntimeError("Could not find agy executable.")

    acp_dir = instance["acpDir"]
    instance_id = instance["instanceId"]
    email = read_profile_email(acp_dir)

    tmp_root = tempfile.mkdtemp(prefix="t3_agy_quota_")
    try:
        for rel in ("antigravity-cli", os.path.join(".gemini", "antigravity-cli")):
            target_dir = os.path.join(tmp_root, rel)
            os.makedirs(target_dir, exist_ok=True)
            for fn in ("settings.json", "antigravity-oauth-token", "jetski_state.pbtxt", "installation_id"):
                src = os.path.join(acp_dir, fn)
                if os.path.isfile(src):
                    shutil.copy2(src, os.path.join(target_dir, fn))

        env = {
            k: v
            for k, v in os.environ.items()
            if not k.upper().startswith(("ANTIGRAVITY_", "AGY_", "GEMINI_HOME"))
        }
        env["GEMINI_HOME"] = tmp_root
        env["USERPROFILE"] = tmp_root
        env["AGY_ACP_FORCE_FILE_STORAGE"] = "1"
        env["AGY_CLI_DISABLE_AUTO_UPDATE"] = "true"

        proc = subprocess.run(
            [agy_bin, "usage", "--json"],
            env=env,
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=SUBPROCESS_TIMEOUT_SECONDS,
            creationflags=CREATE_NO_WINDOW,
        )
        if proc.returncode != 0:
            raise RuntimeError(f"agy usage exited with {proc.returncode}: {proc.stderr.strip()[:200]}")

        payload = json.loads(proc.stdout)
        groups = (((payload.get("command") or {}).get("data") or {}).get("groups")) or []
        now_utc = dt.datetime.now(dt.timezone.utc)
        accounts: list[dict[str, Any]] = []

        for g_idx, group in enumerate(groups):
            if not isinstance(group, dict):
                continue
            raw_group_name = str(group.get("name") or f"Group {g_idx + 1}").strip()
            base_label = GROUP_LABELS.get(raw_group_name, raw_group_name)
            account_label = f"{base_label} · {email}" if email else base_label
            slug = "".join(ch if ch.isalnum() else "-" for ch in raw_group_name.lower()).strip("-") or f"group-{g_idx}"

            windows: list[dict[str, Any]] = []
            for b_idx, bucket in enumerate(group.get("buckets") or []):
                if isinstance(bucket, dict):
                    mapped = map_bucket_to_window(bucket, b_idx, now_utc)
                    if mapped is not None:
                        windows.append(mapped)

            windows.sort(key=lambda w: WINDOW_ORDER.get(w["kind"], 99))
            if windows:
                accounts.append(
                    {
                        "id": f"{instance_id}-{slug}",
                        "label": account_label,
                        "providerInstanceId": instance_id,
                        "windows": windows,
                    }
                )

        return accounts
    finally:
        shutil.rmtree(tmp_root, ignore_errors=True)


class QuotaCache:
    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._refresh_lock = threading.Lock()
        self._accounts: list[dict[str, Any]] | None = None
        self._updated_at: float = 0.0
        self._load_disk_cache()

    def _load_disk_cache(self) -> None:
        try:
            if QUOTA_DISK_CACHE_PATH.is_file():
                raw = json.loads(QUOTA_DISK_CACHE_PATH.read_text(encoding="utf-8"))
                accs = raw.get("accounts")
                if isinstance(accs, list) and accs:
                    self._accounts = accs
                    # Mark slightly stale so it serves immediately at 0ms and refreshes in background
                    self._updated_at = time.monotonic() - (CACHE_TTL_SECONDS - 3.0)
        except Exception as exc:
            logging.debug("Quota disk cache load skipped: %s", exc)

    def _save_disk_cache(self, accounts: list[dict[str, Any]]) -> None:
        try:
            QUOTA_DISK_CACHE_PATH.parent.mkdir(parents=True, exist_ok=True)
            payload = {
                "version": 1,
                "savedAt": dt.datetime.now(dt.timezone.utc).isoformat(),
                "accounts": accounts,
            }
            tmp = QUOTA_DISK_CACHE_PATH.with_suffix(".tmp")
            tmp.write_text(json.dumps(payload, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
            os.replace(str(tmp), str(QUOTA_DISK_CACHE_PATH))
        except Exception as exc:
            logging.debug("Quota disk cache write failed: %s", exc)

    def refresh_sync(self) -> list[dict[str, Any]]:
        with self._refresh_lock:
            with self._lock:
                if self._accounts is not None and (time.monotonic() - self._updated_at) < CACHE_TTL_SECONDS:
                    return self._accounts

            instances = discover_antigravity_instances()
            collected: list[dict[str, Any]] = []
            errors: list[str] = []
            for inst in instances:
                try:
                    collected.extend(probe_instance_quota(inst))
                except Exception as exc:
                    errors.append(str(exc))
                    logging.warning("Quota probe failed for %s: %s", inst.get("instanceId"), exc)

            with self._lock:
                if collected or not errors:
                    self._accounts = collected
                    self._updated_at = time.monotonic()
                    if collected:
                        self._save_disk_cache(collected)
                    return collected
                if self._accounts is not None:
                    return self._accounts
            raise RuntimeError("; ".join(errors) if errors else "No Antigravity quota data.")

    def get_accounts(self, max_age: float = CACHE_TTL_SECONDS, force: bool = False) -> list[dict[str, Any]]:
        if force:
            with self._lock:
                self._updated_at = 0.0
            return self.refresh_sync()
        with self._lock:
            if self._accounts is not None and (time.monotonic() - self._updated_at) < max_age:
                return self._accounts
        return self.refresh_sync()

    def get_pulse_groups(self, force: bool = False) -> list[dict[str, Any]]:
        accounts = self.get_accounts(force=force)
        groups: list[dict[str, Any]] = []
        for acc in accounts:
            acc_id = str(acc.get("id") or "group")
            is_claude = any(k in acc_id.lower() for k in ("claude", "gpt", "3p"))
            fam = "claude" if is_claude else "gemini"
            disp = "Claude and GPT models" if is_claude else "Gemini Models"
            buckets: list[dict[str, Any]] = []
            for w in acc.get("windows") or []:
                kind = w.get("kind")
                if kind not in ("session", "weekly"):
                    continue
                win_tag = "5h" if kind == "session" else "weekly"
                used = float(w.get("usedPercent") or 0.0)
                rem = max(0.0, min(1.0, (100.0 - used) / 100.0))
                b_obj: dict[str, Any] = {
                    "bucketId": f"{fam}-{win_tag}",
                    "window": win_tag,
                    "remainingFraction": round(rem, 4),
                }
                if w.get("resetsAt"):
                    b_obj["resetTime"] = w["resetsAt"]
                buckets.append(b_obj)
            if buckets:
                groups.append({"displayName": disp, "buckets": buckets})
        return groups

    def peek_accounts(self) -> list[dict[str, Any]]:
        with self._lock:
            return list(self._accounts or [])


CACHE = QuotaCache()


# ---------------------------------------------------------------------------
# Antigravity Pulse Formatting & Preferences Sync
# ---------------------------------------------------------------------------

def pulse_compact(n: int | float | None) -> str:
    """Exact replica of `compact(n)` in `antigravity-pulse/compat/inline-widget.cjs`."""
    if not isinstance(n, (int, float)) or not math.isfinite(n) or n < 0:
        return "—"
    val = float(n)
    tiers = (
        (1e12, "T", 0.0, ""),
        (1e9, "B", 1e12, "T"),
        (1e6, "M", 1e9, "B"),
        (1e3, "K", 1e6, "M"),
    )
    for base, suffix, next_base, next_suffix in tiers:
        if val >= base:
            scaled = val / base
            rounded = round(scaled, 1)
            if next_base and rounded * base >= next_base:
                return f"1{next_suffix}"
            text = f"{rounded:.1f}"
            if text.endswith(".0"):
                text = text[:-2]
            return f"{text}{suffix}"
    return str(int(round(val)))


def clean_hex_color(value: Any) -> str | None:
    if not isinstance(value, str):
        return None
    m = HEX_COLOR_RE.match(value.strip())
    if not m:
        return None
    h = m.group(1).lower()
    if len(h) == 3:
        h = "".join(c + c for c in h)
    return f"#{h}"


class PulsePreferencesReader:
    def __init__(self) -> None:
        self._sig: tuple[int, int] = (-1, -1)
        self._prefs: dict[str, Any] = self._defaults()

    @staticmethod
    def _defaults() -> dict[str, Any]:
        return {
            "language": "zh-CN",
            "speedStyle": "minimal",
            "quotaDisplay": "both",
            "barOrder": ["speed", "cache", "quota", "context"],
            "barHidden": [],
            "contextChipMode": "rounds",
            "cacheChipMode": "both",
            "cacheHitTone": "accent",
            "cacheHitTiers": False,
            "barVisualStyle": "pill",
            "quotaFetch": True,
            "barColors": {},
        }

    def get(self) -> dict[str, Any]:
        try:
            st = PULSE_PREFS_PATH.stat()
            sig = (st.st_mtime_ns, st.st_size)
        except OSError:
            return self._prefs

        if sig == self._sig:
            return self._prefs

        prefs = self._defaults()
        try:
            raw = json.loads(PULSE_PREFS_PATH.read_text(encoding="utf-8-sig"))
            if isinstance(raw, dict):
                if raw.get("language") in ("en", "zh-CN", "zh-TW"):
                    prefs["language"] = raw["language"]
                if raw.get("speedStyle") in ("minimal", "bolt"):
                    prefs["speedStyle"] = raw["speedStyle"]
                if raw.get("quotaDisplay") in ("both", "auto", "compact", "weekly"):
                    prefs["quotaDisplay"] = raw["quotaDisplay"]
                if raw.get("barVisualStyle") in ("pill", "classic"):
                    prefs["barVisualStyle"] = raw["barVisualStyle"]
                if isinstance(raw.get("quotaFetch"), bool):
                    prefs["quotaFetch"] = raw["quotaFetch"]

                order = raw.get("barOrder")
                valid_cards = {"speed", "cache", "quota", "context"}
                if (
                    isinstance(order, list)
                    and len(order) == 4
                    and set(order) == valid_cards
                ):
                    prefs["barOrder"] = list(order)

                hidden = raw.get("barHidden")
                if (
                    isinstance(hidden, list)
                    and len(hidden) < 4
                    and all(k in valid_cards for k in hidden)
                ):
                    prefs["barHidden"] = list(hidden)

                if raw.get("contextChipMode") in ("rounds", "label", "compact"):
                    prefs["contextChipMode"] = raw["contextChipMode"]

                if raw.get("cacheChipMode") in ("both", "tokens", "hit"):
                    prefs["cacheChipMode"] = raw["cacheChipMode"]
                elif raw.get("inlineCacheHit") is False:
                    prefs["cacheChipMode"] = "tokens"

                if raw.get("cacheHitTone") in ("accent", "semantic"):
                    prefs["cacheHitTone"] = raw["cacheHitTone"]
                if isinstance(raw.get("cacheHitTiers"), bool):
                    prefs["cacheHitTiers"] = raw["cacheHitTiers"]

                bc = raw.get("barColors")
                if isinstance(bc, dict):
                    cleaned_bc = {}
                    for k, v in bc.items():
                        c = clean_hex_color(v)
                        if c:
                            cleaned_bc[k] = c
                    prefs["barColors"] = cleaned_bc
        except Exception as exc:
            logging.debug("Pulse preferences parse error: %s", exc)

        self._sig = sig
        self._prefs = prefs
        return prefs


PULSE_PREFS = PulsePreferencesReader()


# ---------------------------------------------------------------------------
# Incremental Live Conversation Metrics
# ---------------------------------------------------------------------------

class ConversationTrajectoryState:
    def __init__(self, db_path: str) -> None:
        self.db_path = db_path
        self.last_rowid = 0
        self.seen_ids: set[str] = set()
        self.records: list[dict[str, Any]] = []
        self.max_context: int = 0
        self.user_rounds: int = 0
        self.file_sig: tuple[int, int, int, int] = (0, 0, 0, 0)

    def current_sig(self) -> tuple[int, int, int, int]:
        try:
            s1 = os.stat(self.db_path)
            m1, sz1 = s1.st_mtime_ns, s1.st_size
        except OSError:
            m1, sz1 = 0, 0
        try:
            s2 = os.stat(self.db_path + "-wal")
            m2, sz2 = s2.st_mtime_ns, s2.st_size
        except OSError:
            m2, sz2 = 0, 0
        return (m1, sz1, m2, sz2)

    def sync(self) -> dict[str, Any] | None:
        sig = self.current_sig()
        if sig == self.file_sig and (self.records or self.user_rounds > 0):
            return self.summarize()
        if sig[0] == 0:
            return None

        conn = sqlite3.connect(f"file:{self.db_path}?mode=ro", uri=True, timeout=0.2)
        try:
            conn.execute("PRAGMA busy_timeout = 120")
            cur = conn.cursor()

            try:
                cur.execute("SELECT COUNT(*) FROM steps WHERE step_type = 14")
                self.user_rounds = int(cur.fetchone()[0] or 0)
            except Exception:
                pass

            cur.execute("SELECT MAX(rowid) FROM gen_metadata")
            max_row = cur.fetchone()[0] or 0
            if max_row < self.last_rowid:
                self.last_rowid = 0
                self.seen_ids.clear()
                self.records.clear()
                self.max_context = 0

            cur.execute(
                "SELECT rowid, idx, data FROM gen_metadata WHERE rowid > ? ORDER BY rowid ASC",
                (self.last_rowid,),
            )
            for rowid, idx, blob in cur.fetchall():
                self.last_rowid = rowid
                if not isinstance(blob, (bytes, bytearray)):
                    continue
                rec = decode_gen_row(bytes(blob))
                if rec is None:
                    continue
                if rec["maxContext"] > 0:
                    self.max_context = rec["maxContext"]
                key = rec["dedupeId"] or f"row:{idx}:{rowid}"
                if key in self.seen_ids:
                    continue
                self.seen_ids.add(key)
                self.records.append(rec)
            self.file_sig = sig
        finally:
            conn.close()

        return self.summarize()

    @staticmethod
    def _is_qualified_speed(rec: dict[str, Any]) -> bool:
        """Matches `antigravity-pulse` decode TPS qualification (>= 1s, >= 30 tok, non-burst)."""
        out = rec.get("output") or 0
        sec = rec.get("streamSec")
        if out < 30 or not isinstance(sec, (int, float)) or sec < 1.0:
            return False
        rate = out / sec
        return 0.0 < rate <= 600.0

    def summarize(self) -> dict[str, Any] | None:
        if not self.records:
            if self.user_rounds > 0:
                return {
                    "provider": "antigravity",
                    "model": "Antigravity",
                    "modelSlug": "",
                    "requests": 0,
                    "rounds": self.user_rounds,
                    "stripTps": None,
                    "avgTps": None,
                    "totalTokens": None,
                    "hitRate": None,
                    "ctxUsed": 0,
                    "ctxMax": self.max_context,
                }
            return None

        last = self.records[-1]
        total_in = sum(r["totalIn"] for r in self.records)
        total_read = sum(r["cacheRead"] for r in self.records)
        total_out = sum(r["output"] for r in self.records)
        total_tokens = total_in + total_out

        qualified = [r for r in self.records if self._is_qualified_speed(r)]
        if qualified:
            avg_tps: float | None = sum(r["output"] for r in qualified) / sum(
                r["streamSec"] for r in qualified
            )
        else:
            fallback = [
                r
                for r in self.records
                if r["output"] > 0
                and isinstance(r["streamSec"], (int, float))
                and r["streamSec"] >= 0.15
                and (r["output"] / r["streamSec"]) <= 600.0
            ]
            avg_tps = (
                sum(r["output"] for r in fallback) / sum(r["streamSec"] for r in fallback)
                if fallback
                else None
            )

        strip_tps = (
            last["output"] / last["streamSec"]
            if self._is_qualified_speed(last)
            else avg_tps
        )
        hit_rate = (total_read / total_in) if total_in > 0 else None
        ctx_used = last["totalIn"] + last["output"]
        ctx_max = last["maxContext"] or self.max_context

        return {
            "provider": "antigravity",
            "model": last["model"] or "Antigravity",
            "modelSlug": last["modelSlug"],
            "requests": len(self.records),
            "rounds": self.user_rounds,
            "stripTps": strip_tps,
            "avgTps": avg_tps,
            "totalTokens": total_tokens,
            "hitRate": hit_rate,
            "ctxUsed": ctx_used,
            "ctxMax": ctx_max,
        }


# ---------------------------------------------------------------------------
# Pixel-Faithful `antigravity-pulse` v1.0.22 SVG Fallback Strip Renderer
# ---------------------------------------------------------------------------


def _choose_quota_account(
    quotas: list[dict[str, Any]], model_hint: str
) -> dict[str, Any] | None:
    if not quotas:
        return None
    low = model_hint.lower()
    want_3p = any(
        k in low
        for k in ("claude", "sonnet", "opus", "haiku", "anthropic", "gpt", "openai")
    )
    target = "claude" if want_3p else "gemini"
    for acc in quotas:
        aid = f"{acc.get('id', '')} {acc.get('label', '')}".lower()
        if target in aid:
            return acc
    return quotas[0]


def _quota_ring_view(
    account: dict[str, Any] | None, mode: str
) -> dict[str, Any]:
    """Port of `quotaRingView(group, mode)` from `antigravity-pulse/compat/i18n.cjs`."""
    five_rem: float | None = None
    week_rem: float | None = None
    has_five = False
    has_week = False

    if account:
        for w in account.get("windows") or []:
            kind = w.get("kind")
            used = w.get("usedPercent")
            rem = (
                max(0.0, min(1.0, (100.0 - float(used)) / 100.0))
                if isinstance(used, (int, float))
                else None
            )
            if kind == "session":
                has_five = True
                five_rem = rem
            elif kind == "weekly":
                has_week = True
                week_rem = rem

    nums = [v for v in (five_rem, week_rem) if v is not None]
    min_val = min(nums) if nums else None

    show: str | None = None
    if mode == "compact":
        show = "5h" if has_five else ("weekly" if has_week else None)
    elif mode == "weekly":
        show = "weekly" if has_week else ("5h" if has_five else None)
    elif mode == "auto":
        if min_val is not None and min_val <= 0.25:
            show = "5h" if five_rem == min_val else "weekly"
        else:
            show = "5h" if has_five else ("weekly" if has_week else None)
    else:  # "both"
        if has_five and five_rem is not None and (not has_week or week_rem is None or five_rem <= week_rem):
            show = "5h"
        elif week_rem is not None:
            show = "weekly"
        else:
            show = "5h" if has_five else ("weekly" if has_week else None)

    arc_val = five_rem if show == "5h" else (week_rem if show == "weekly" else None)
    if arc_val is None:
        level = "unknown"
    elif arc_val <= 0.10:
        level = "danger"
    elif arc_val <= 0.25:
        level = "warn"
    else:
        level = "ok"

    return {
        "hasFive": has_five,
        "hasWeek": has_week,
        "five": five_rem,
        "week": week_rem,
        "show": show,
        "arcValue": arc_val,
        "level": level,
    }


def _render_tspan_runs(
    x: float, y: float, runs: list[tuple[str, str, bool, float]]
) -> tuple[str, float]:
    """Builds a single `<text>` element from `(text, color, bold, dx)` runs and returns `(xml, width)`."""
    tspans: list[str] = []
    width = 0.0
    for idx, (txt, color, bold, dx) in enumerate(runs):
        if not txt:
            continue
        attrs: list[str] = []
        if idx > 0 and dx > 0:
            attrs.append(f'dx="{dx:.1f}"')
            width += dx
        attrs.append(f'fill="{color}"')
        if bold:
            attrs.append('font-weight="600"')
        tspans.append(f"<tspan {' '.join(attrs)}>{html.escape(txt)}</tspan>")
        width += measure_text_px(txt, bold=bold)
    if not tspans:
        return "", 0.0
    xml = (
        f'<text x="{x:.1f}" y="{y:.1f}" '
        f'style="font-variant-numeric:tabular-nums">{"".join(tspans)}</text>'
    )
    return xml, width


def render_pulse_svg(
    scheme: str,
    snapshot: dict[str, Any],
    prefs: dict[str, Any],
) -> str:
    pal = PULSE_PALETTES[scheme]
    bc: dict[str, str] = prefs.get("barColors") or {}
    lang: str = prefs.get("language") or "zh-CN"
    week_short = "Wk" if lang == "en" else "周"
    ctx_short = "Ctx" if lang == "en" else ("內容" if lang == "zh-TW" else "上下文")

    m = snapshot.get("metrics") or {}
    thread = snapshot.get("thread") or {}
    quotas = snapshot.get("quotas") or []
    is_running = bool(thread.get("isRunning"))

    rounds = int(m.get("rounds") or thread.get("turnsCount") or 0)
    model_hint = f"{m.get('modelSlug') or ''} {m.get('model') or ''} {thread.get('model') or ''}"

    hidden_set = set(prefs.get("barHidden") or [])
    if prefs.get("quotaFetch") is False:
        hidden_set.add("quota")
    order = [c for c in (prefs.get("barOrder") or ["speed", "cache", "quota", "context"]) if c not in hidden_set]
    if not order:
        order = ["speed", "cache", "quota", "context"]

    pill_style = (prefs.get("barVisualStyle") or "pill") == "pill"
    svg_nodes: list[str] = []

    cursor_x = 6.0
    chip_gap = 16.0 if pill_style else 15.0
    text_y = 15.8

    for chip_idx, card in enumerate(order):
        if chip_idx > 0:
            if pill_style:
                div_x = cursor_x + chip_gap / 2.0
                svg_nodes.append(
                    f'<line x1="{div_x:.1f}" y1="7.0" x2="{div_x:.1f}" y2="17.0" '
                    f'stroke="{pal["divider"]}" stroke-width="1"/>'
                )
            cursor_x += chip_gap

        if card == "speed":
            speed_color = bc.get("speed") or pal["chip"]
            if prefs.get("speedStyle") == "bolt":
                bolt_fill = pal["bolt"]
                svg_nodes.append(
                    f'<g transform="translate({cursor_x:.1f}, 7.0)">'
                    f'<path d="M9.5 0.3 4.2 5.4h3.5L6.5 9.7 11.8 4.6H8.3Z" '
                    f'fill="{bolt_fill}" stroke="none"/>'
                    f"</g>"
                )
                cursor_x += 13.5 + 3.8
            else:
                svg_nodes.append(
                    f'<g transform="translate({cursor_x:.1f}, 7.0)">'
                    f'<path d="M1 5h3l2-4 3 8 2-4h4" fill="none" stroke="{speed_color}" '
                    f'stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/>'
                    f"</g>"
                )
                cursor_x += 15.5 + 3.8

            strip_tps = m.get("stripTps")
            tps_str = f"{strip_tps:.1f}" if isinstance(strip_tps, (int, float)) and strip_tps > 0 else "—"
            runs = [
                (tps_str, speed_color, True, 0.0),
                ("tok/s", speed_color, False, 3.2),
            ]
            t_xml, t_w = _render_tspan_runs(cursor_x, text_y, runs)
            svg_nodes.append(t_xml)
            cursor_x += t_w

        elif card == "cache":
            tok_color = bc.get("token") or pal["chip"]
            # Exact cylinder icon from `inline-widget.cjs` line 159 (`13x13` from `16x16`)
            svg_nodes.append(
                f'<g transform="translate({cursor_x:.1f}, 5.5) scale(0.8125)" fill="none" '
                f'stroke="{tok_color}" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round">'
                f'<ellipse cx="8" cy="4" rx="5" ry="2"/>'
                f'<path d="M3 4v8c0 2 10 2 10 0V4M3 8c0 2 10 2 10 0"/>'
                f"</g>"
            )
            cursor_x += 13.0 + 3.8

            total_tok = m.get("totalTokens")
            hit_rate = m.get("hitRate")
            has_hit = isinstance(hit_rate, (int, float)) and math.isfinite(hit_rate)
            hit_str = f"{hit_rate * 100.0:.1f}%" if has_hit else "—"

            base_hit_color = bc.get("cacheHit") or (
                pal["success"] if prefs.get("cacheHitTone") == "semantic" else pal["accent"]
            )
            if prefs.get("cacheHitTiers") and has_hit:
                if hit_rate >= 0.90:
                    hit_color = bc.get("cacheHitHigh") or base_hit_color
                elif hit_rate >= 0.80:
                    hit_color = bc.get("cacheHitMid") or base_hit_color
                elif hit_rate >= 0.70:
                    hit_color = bc.get("cacheHitLow") or pal["muted"]
                else:
                    hit_color = bc.get("cacheHitCold") or pal["muted"]
            else:
                hit_color = base_hit_color

            cache_mode = prefs.get("cacheChipMode") or "both"
            runs = []
            if cache_mode == "hit":
                runs.append((hit_str, hit_color if has_hit else pal["muted"], True, 0.0))
            else:
                tok_str = f"{pulse_compact(total_tok)} tok"
                runs.append((tok_str, tok_color, False, 0.0))
                if cache_mode == "both" and has_hit:
                    runs.append(("·", pal["muted"], False, 4.0))
                    runs.append((hit_str, hit_color, True, 4.0))

            t_xml, t_w = _render_tspan_runs(cursor_x, text_y, runs)
            svg_nodes.append(t_xml)
            cursor_x += t_w

        elif card == "quota":
            acc = _choose_quota_account(quotas, model_hint)
            q_mode = prefs.get("quotaDisplay") or "both"
            q_view = _quota_ring_view(acc, q_mode)
            q_text_color = bc.get("quota") or pal["chip"]

            if q_view["level"] == "danger":
                arc_color = pal["danger"]
            elif q_view["level"] == "warn":
                arc_color = pal["warning"]
            elif q_view["level"] == "unknown":
                arc_color = pal["muted"]
            else:
                arc_color = bc.get("quota") or pal["quota_accent"]

            ring_len = 2.0 * math.pi * 8.0
            arc_val = q_view["arcValue"]
            if arc_val is None:
                dash = "2 3"
                cap = "butt"
            else:
                filled = ring_len * max(0.0, min(1.0, float(arc_val)))
                dash = f"{filled:.3f} {ring_len:.3f}"
                cap = "round"

            svg_nodes.append(
                f'<g transform="translate({cursor_x:.1f}, 5.5) scale(0.65)" fill="none" stroke-width="2.6">'
                f'<circle cx="10" cy="10" r="8" stroke="{pal["track"]}"/>'
                f'<circle cx="10" cy="10" r="8" transform="rotate(-90 10 10)" '
                f'stroke="{arc_color}" stroke-dasharray="{dash}" stroke-linecap="{cap}"/>'
                f"</g>"
            )
            cursor_x += 13.0 + 3.8

            runs = []
            if q_mode == "both" and (q_view["hasFive"] or q_view["hasWeek"]):
                primary = q_view["show"] or "5h"
                if q_view["hasFive"]:
                    fv = q_view["five"]
                    if fv is not None:
                        runs.append((f"5h {round(fv * 100)}%", q_text_color, primary == "5h", 0.0))
                    else:
                        runs.append(("5h —", pal["muted"], False, 0.0))
                if q_view["hasWeek"]:
                    if runs:
                        runs.append(("·", pal["muted"], False, 3.8))
                    wv = q_view["week"]
                    dx_w = 3.8 if runs else 0.0
                    if wv is not None:
                        runs.append(
                            (f"{week_short} {round(wv * 100)}%", q_text_color, primary == "weekly", dx_w)
                        )
                    else:
                        runs.append((f"{week_short} —", pal["muted"], False, dx_w))
            elif q_view["show"]:
                chosen_w = q_view["show"]
                v = q_view["five"] if chosen_w == "5h" else q_view["week"]
                tag_str = "5h" if chosen_w == "5h" else week_short
                if q_mode != "compact":
                    runs.append((tag_str, pal["muted"], False, 0.0))
                dx_v = 3.2 if runs else 0.0
                if v is not None:
                    runs.append((f"{round(v * 100)}%", q_text_color, True, dx_v))
                else:
                    runs.append(("—", pal["muted"], False, dx_v))
            else:
                runs.append(("—", pal["muted"], False, 0.0))

            t_xml, t_w = _render_tspan_runs(cursor_x, text_y, runs)
            svg_nodes.append(t_xml)
            cursor_x += t_w

        elif card == "context":
            ctx_used = int(m.get("ctxUsed") or 0)
            ctx_max = int(m.get("ctxMax") or 0)
            has_cap = ctx_max > 0 and ctx_used > 0
            used_frac = (ctx_used / ctx_max) if has_cap else 0.0
            ctx_pct = min(100, int(round(used_frac * 100.0))) if has_cap else None

            if has_cap and used_frac >= 0.90:
                ctx_ring_color = pal["danger"]
                ctx_text_color = pal["danger"]
            elif has_cap and used_frac >= 0.75:
                ctx_ring_color = pal["warning"]
                ctx_text_color = pal["warning"]
            else:
                ctx_ring_color = bc.get("context") or pal["ring"]
                ctx_text_color = bc.get("context") or pal["chip"]

            # 12x12 donut matching `.context-ring` (`mask: radial-gradient(transparent 43%, #000 47%)`)
            cx = cursor_x + 6.0
            donut_r = 4.35
            donut_len = 2.0 * math.pi * donut_r
            donut_parts = [
                f'<circle cx="{cx:.1f}" cy="12" r="{donut_r}" fill="none" '
                f'stroke="{pal["ring_track"]}" stroke-width="3.3"/>'
            ]
            if has_cap and used_frac > 0.002:
                used_arc = donut_len * min(1.0, used_frac)
                donut_parts.append(
                    f'<circle cx="{cx:.1f}" cy="12" r="{donut_r}" '
                    f'transform="rotate(-90 {cx:.1f} 12)" fill="none" '
                    f'stroke="{ctx_ring_color}" stroke-width="3.3" '
                    f'stroke-dasharray="{used_arc:.3f} {donut_len:.3f}"/>'
                )
            svg_nodes.extend(donut_parts)
            cursor_x += 12.0 + 3.8

            ctx_mode = prefs.get("contextChipMode") or "rounds"
            rounds_suffix = f"· {rounds}T" if lang == "en" else f"· {rounds}轮"
            runs = []
            if has_cap and ctx_pct is not None:
                if ctx_mode == "label":
                    runs.append((ctx_short, ctx_text_color, False, 0.0))
                    runs.append((f"{ctx_pct}%", ctx_text_color, True, 3.5))
                elif ctx_mode == "compact":
                    runs.append((f"{ctx_pct}%", ctx_text_color, True, 0.0))
                else:  # "rounds"
                    if rounds > 0:
                        runs.append((f"{ctx_pct}%", ctx_text_color, True, 0.0))
                        runs.append((rounds_suffix, pal["muted"], False, 3.5))
                    else:
                        runs.append((ctx_short, ctx_text_color, False, 0.0))
                        runs.append((f"{ctx_pct}%", ctx_text_color, True, 3.5))
            else:
                runs.append((ctx_short, ctx_text_color, False, 0.0))
                runs.append(("—", ctx_text_color, True, 3.5))
                if ctx_mode == "rounds" and rounds > 0:
                    runs.append((rounds_suffix, pal["muted"], False, 3.5))

            t_xml, t_w = _render_tspan_runs(cursor_x, text_y, runs)
            svg_nodes.append(t_xml)
            cursor_x += t_w

    total_w = max(80, int(math.ceil(cursor_x + 4.0)))
    font_stack = "-apple-system, BlinkMacSystemFont, 'Segoe UI', 'Microsoft YaHei UI', 'Microsoft YaHei', sans-serif"
    return (
        f'<svg xmlns="http://www.w3.org/2000/svg" width="{total_w}" height="24" '
        f'viewBox="0 0 {total_w} 24">'
        f'<g font-family="{font_stack}" font-size="11">'
        f'{"".join(svg_nodes)}'
        f"</g></svg>"
    )


class StatusBarUpdater:
    def __init__(self) -> None:
        self._conv_states: dict[str, ConversationTrajectoryState] = {}
        self._last_written_css: str = ""
        self._last_state_sig: tuple[int, int, int] = (0, 0, 0)
        self._cached_active_info: dict[str, Any] | None = None

    def _stat_sig(self, p: Path) -> tuple[int, int]:
        try:
            st = p.stat()
            return (st.st_mtime_ns, st.st_size)
        except OSError:
            return (0, 0)

    def _resolve_active_thread(self) -> dict[str, Any] | None:
        if not T3_STATE_DB_PATH.is_file():
            return None
        db_m, _ = self._stat_sig(T3_STATE_DB_PATH)
        wal_m, wal_sz = self._stat_sig(Path(str(T3_STATE_DB_PATH) + "-wal"))
        sig = (db_m, wal_m, wal_sz)
        if sig == self._last_state_sig and self._cached_active_info is not None:
            return self._cached_active_info

        conn = sqlite3.connect(f"file:{T3_STATE_DB_PATH}?mode=ro", uri=True, timeout=0.2)
        try:
            conn.execute("PRAGMA busy_timeout = 120")
            cur = conn.cursor()
            cur.execute(
                "SELECT thread_id, default_provider, provider_instance_id, updated_at, payload_json "
                "FROM orchestration_v2_projection_threads "
                "WHERE deleted_at IS NULL AND archived_at IS NULL"
            )
            best_score = ""
            best_thread: dict[str, Any] | None = None
            for tid, def_prov, inst_id, upd_at, pj in cur.fetchall():
                visited = ""
                model_name = ""
                if isinstance(pj, str):
                    try:
                        d = json.loads(pj)
                        visited = str(d.get("lastVisitedAt") or "")
                        ms = d.get("modelSelection")
                        if isinstance(ms, dict):
                            model_name = str(ms.get("model") or "")
                    except Exception:
                        pass
                score = max(visited, str(upd_at or ""))
                if score > best_score:
                    best_score = score
                    best_thread = {
                        "threadId": tid,
                        "provider": str(inst_id or def_prov or ""),
                        "model": model_name,
                    }

            if best_thread is None:
                return None

            tid = best_thread["threadId"]
            cur.execute(
                "SELECT provider_turn_id, started_at, completed_at, payload_json "
                "FROM orchestration_v2_projection_provider_turns "
                "WHERE thread_id = ? ORDER BY ordinal ASC",
                (tid,),
            )
            turns = cur.fetchall()
            best_thread["turnsCount"] = len(turns)
            best_thread["isRunning"] = bool(turns and turns[-1][2] is None)
            agy_conv_id = ""
            for p_turn_id, _, _, _ in reversed(turns):
                unquoted = urllib.parse.unquote(str(p_turn_id or ""))
                if "antigravity:" in unquoted:
                    tail = unquoted.split("antigravity:", 1)[1]
                    m = UUID_RE.search(tail)
                    if m:
                        agy_conv_id = m.group(0).lower()
                        break
            best_thread["agyConvId"] = agy_conv_id
            best_thread["rawTurns"] = turns[-24:]
            self._last_state_sig = sig
            self._cached_active_info = best_thread
            return best_thread
        finally:
            conn.close()

    def _find_agy_db(self, conv_id: str) -> str | None:
        if not conv_id or not T3_ANTIGRAVITY_ROOT.is_dir():
            return None
        matches = glob.glob(str(T3_ANTIGRAVITY_ROOT / "*" / "antigravity-acp" / "conversations" / f"{conv_id}.db"))
        return matches[0] if matches else None

    def _fallback_turn_metrics(self, thread_info: dict[str, Any]) -> dict[str, Any] | None:
        turns = thread_info.get("rawTurns") or []
        total_in = 0
        total_cached = 0
        total_out = 0
        strip_tps = None
        measured = 0
        for _, started_at, completed_at, pj in turns:
            if not isinstance(pj, str):
                continue
            try:
                d = json.loads(pj)
            except Exception:
                continue
            tu = d.get("turnTokenUsage")
            if not isinstance(tu, dict) or tu.get("usageStatus") != "complete":
                continue
            inp = int(tu.get("inputTokens") or 0)
            cached = int(tu.get("cachedInputTokens") or 0)
            out = int(tu.get("outputTokens") or 0)
            if inp + out <= 0:
                continue
            measured += 1
            total_in += inp
            total_cached += min(inp, cached)
            total_out += out
            if started_at and completed_at and out >= 20:
                try:
                    t0 = dt.datetime.fromisoformat(str(started_at).replace("Z", "+00:00"))
                    t1 = dt.datetime.fromisoformat(str(completed_at).replace("Z", "+00:00"))
                    dur = (t1 - t0).total_seconds()
                    if dur >= 0.5:
                        strip_tps = out / dur
                except Exception:
                    pass
        if measured == 0:
            return None
        return {
            "provider": thread_info.get("provider") or "provider",
            "model": thread_info.get("model") or thread_info.get("provider") or "Model",
            "modelSlug": thread_info.get("model") or "",
            "requests": measured,
            "rounds": int(thread_info.get("turnsCount") or measured),
            "stripTps": strip_tps,
            "avgTps": strip_tps,
            "totalTokens": total_in + total_out,
            "hitRate": (total_cached / total_in) if total_in > 0 else None,
            "ctxUsed": 0,
            "ctxMax": 0,
        }

    def collect_current_metrics(self) -> dict[str, Any]:
        quotas = CACHE.peek_accounts()
        if not quotas:
            try:
                quotas = CACHE.get_accounts()
            except Exception:
                quotas = []
        else:
            threading.Thread(target=_quiet_quota_refresh, daemon=True).start()

        thread_info = None
        try:
            thread_info = self._resolve_active_thread()
        except Exception as exc:
            logging.debug("Active thread read error: %s", exc)

        metrics = None
        if thread_info:
            agy_id = thread_info.get("agyConvId") or ""
            if agy_id:
                db_path = self._find_agy_db(agy_id)
                if db_path:
                    st = self._conv_states.get(db_path)
                    if st is None:
                        st = ConversationTrajectoryState(db_path)
                        self._conv_states[db_path] = st
                    try:
                        metrics = st.sync()
                    except Exception as exc:
                        logging.debug("Trajectory sync failed: %s", exc)
            if metrics is None:
                metrics = self._fallback_turn_metrics(thread_info)

        return {"metrics": metrics, "quotas": quotas, "thread": thread_info}

    def build_css(self, snapshot: dict[str, Any], prefs: dict[str, Any]) -> tuple[str, dict[str, int]]:
        light_svg = render_pulse_svg("light", snapshot, prefs)
        dark_svg = render_pulse_svg("dark", snapshot, prefs)

        light_b64 = base64.b64encode(light_svg.encode("utf-8")).decode("ascii")
        dark_b64 = base64.b64encode(dark_svg.encode("utf-8")).decode("ascii")

        light_sep = PULSE_PALETTES["light"]["separator"]
        dark_sep = PULSE_PALETTES["dark"]["separator"]

        # Static fallback selector hides itself automatically once the live
        # interactive `<div data-ag-pulse-bar="true">` Shadow DOM widget mounts
        # anywhere in the window (inline, footer, or topbar).
        sel = ':root:not(:has([data-ag-pulse-bar])) [data-chat-composer-form="true"]::after'
        css = (
            f"{sel} {{\n"
            '  content: "";\n'
            "  display: block;\n"
            "  box-sizing: content-box;\n"
            "  width: 100%;\n"
            "  height: 24px;\n"
            "  margin-top: 5px;\n"
            "  padding-top: 3px;\n"
            "  background-origin: content-box;\n"
            "  background-repeat: no-repeat;\n"
            "  background-position: center center;\n"
            "  background-size: contain;\n"
            "  pointer-events: none;\n"
            "  user-select: none;\n"
            "}\n"
            f':root:not(.dark):not(:has([data-ag-pulse-bar])) [data-chat-composer-form="true"]::after {{\n'
            f"  border-top: 1px solid {light_sep};\n"
            f'  background-image: url("data:image/svg+xml;base64,{light_b64}");\n'
            "}\n"
            f':root.dark:not(:has([data-ag-pulse-bar])) [data-chat-composer-form="true"]::after {{\n'
            f"  border-top: 1px solid {dark_sep};\n"
            f'  background-image: url("data:image/svg+xml;base64,{dark_b64}");\n'
            "}\n"
        )
        # Safety invariant: T3 Code's CSS sanitizer strips any property containing a backslash `\`
        assert "\\" not in css
        return css, {"cssChars": len(css), "lightSvgBytes": len(light_svg), "darkSvgBytes": len(dark_svg)}

    def sync_once(self) -> dict[str, Any]:
        snapshot = self.collect_current_metrics()
        prefs = PULSE_PREFS.get()
        css, sizes = self.build_css(snapshot, prefs)
        if css != self._last_written_css or not T3_THEME_FILE.is_file():
            T3_THEMES_DIR.mkdir(parents=True, exist_ok=True)
            theme_doc = {
                "version": 1,
                "name": THEME_NAME,
                "appearance": "light",
                "colors": STOCK_LIGHT_COLORS,
                "variants": {"dark": STOCK_DARK_COLORS},
                "css": css,
            }
            tmp_path = T3_THEMES_DIR / f".{THEME_ID}.tmp"
            tmp_path.write_text(json.dumps(theme_doc, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
            os.replace(str(tmp_path), str(T3_THEME_FILE))
            self._last_written_css = css
        return {
            "version": VERSION,
            "sizes": sizes,
            "preferences": prefs,
            "metrics": snapshot.get("metrics"),
        }


UPDATER = StatusBarUpdater()


def _quiet_quota_refresh() -> None:
    try:
        CACHE.get_accounts(max_age=60.0)
    except Exception:
        pass


def background_bar_loop() -> None:
    while True:
        try:
            UPDATER.sync_once()
        except Exception as exc:
            logging.warning("StatusBarUpdater iteration failed: %s", exc)
        time.sleep(BAR_POLL_INTERVAL_SECONDS)


# ---------------------------------------------------------------------------
# HTTP Server
# ---------------------------------------------------------------------------

class QuotaHandler(BaseHTTPRequestHandler):
    def log_message(self, fmt: str, *args: Any) -> None:
        return

    def _send_json(self, status: int, body: dict[str, Any]) -> None:
        raw = json.dumps(body, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(raw)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(raw)

    def do_POST(self) -> None:
        if self.headers.get("Origin"):
            self._send_json(403, {"error": "Cross-origin requests are not allowed."})
            return

        path = self.path.split("?", 1)[0].rstrip("/") or "/"
        if path == "/reload":
            self._send_json(200, {"ok": True, "reloading": True, "version": VERSION})
            request_clean_reload("http-reload")
            return

        self._send_json(404, {"error": "Not found"})

    def do_GET(self) -> None:
        if self.headers.get("Origin"):
            self._send_json(403, {"error": "Cross-origin requests are not allowed."})
            return

        path = self.path.split("?", 1)[0].rstrip("/") or "/"
        if path == "/health":
            self._send_json(200, {"ok": True, "version": VERSION, "pluginVersion": _read_plugin_version(), "pluginRoot": str(PLUGIN_ROOT)})
            return

        if path == "/status-bar":
            try:
                info = UPDATER.sync_once()
                self._send_json(200, {"ok": True, **info})
            except Exception as exc:
                self._send_json(500, {"error": str(exc)})
            return

        if path == "/quotas-pulse":
            try:
                force = "force=1" in (self.path.split("?", 1)[1] if "?" in self.path else "")
                groups = CACHE.get_pulse_groups(force=force)
                self._send_json(200, {"groups": groups})
            except Exception as exc:
                logging.error("Error serving /quotas-pulse: %s", exc)
                self._send_json(503, {"error": str(exc), "groups": []})
            return

        if path in ("/", "/quotas"):
            try:
                accounts = CACHE.get_accounts()
                self._send_json(200, {"version": 1, "accounts": accounts})
            except Exception as exc:
                logging.error("Error serving /quotas: %s", exc)
                self._send_json(503, {"error": str(exc)})
            return

        self._send_json(404, {"error": "Not found"})


def already_running_latest() -> bool:
    try:
        import urllib.request

        with urllib.request.urlopen(f"http://{HOST}:{PORT}/health", timeout=0.6) as resp:
            data = json.loads(resp.read().decode("utf-8"))
            return data.get("version") == VERSION
    except Exception:
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
            sock.settimeout(0.4)
            return sock.connect_ex((HOST, PORT)) == 0


def _find_node_binary() -> str | None:
    candidates = [
        r"C:\Program Files\nodejs\node.exe",
        shutil.which("node") or "",
    ]
    for p in candidates:
        if p and os.path.isfile(p):
            return p
    return None


_NODE_PROC: subprocess.Popen[Any] | None = None
_SERVER_REF: ThreadingHTTPServer | None = None
_STOP_EVENT = threading.Event()
_RELOAD_REQUESTED = False


def _self_file_stamp() -> str:
    watched = [SCRIPT_PATH, PLUGIN_ROOT / "plugin.json"]
    parts = []
    for p in watched:
        try:
            st = p.stat()
            parts.append(f"{st.st_mtime_ns}:{st.st_size}")
        except OSError:
            parts.append("missing")
    return "|".join(parts)


_BOOT_SELF_STAMP = _self_file_stamp()


def _terminate_node_child() -> None:
    global _NODE_PROC
    proc = _NODE_PROC
    if proc is not None and proc.poll() is None:
        try:
            proc.terminate()
            proc.wait(timeout=3.0)
        except Exception:
            try:
                proc.kill()
            except Exception:
                pass


def request_clean_reload(reason: str) -> None:
    global _RELOAD_REQUESTED
    if _RELOAD_REQUESTED:
        return
    _RELOAD_REQUESTED = True
    _STOP_EVENT.set()
    logging.info("Reload requested (%s); shutting down for clean restart", reason)

    def _shutdown() -> None:
        time.sleep(0.15)
        _terminate_node_child()
        srv = _SERVER_REF
        if srv is not None:
            try:
                srv.shutdown()
            except Exception:
                pass

    threading.Thread(target=_shutdown, daemon=True).start()


def watch_self_updates() -> None:
    while not _STOP_EVENT.wait(15.0):
        if _self_file_stamp() != _BOOT_SELF_STAMP:
            request_clean_reload("disk-update")
            return


def supervise_node_runtime() -> None:
    global _NODE_PROC
    node_bin = _find_node_binary()
    if not node_bin or not NODE_RUNTIME_SCRIPT.is_file():
        logging.warning("Node runtime or script missing (%s, %s)", node_bin, NODE_RUNTIME_SCRIPT)
        return
    T3_BIN_DIR.mkdir(parents=True, exist_ok=True)
    while not _STOP_EVENT.is_set():
        try:
            with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
                s.settimeout(0.5)
                alive = s.connect_ex((HOST, RUNTIME_PORT)) == 0
            if not alive and not _STOP_EVENT.is_set() and (_NODE_PROC is None or _NODE_PROC.poll() is not None):
                env = os.environ.copy()
                env["PYTHONDONTWRITEBYTECODE"] = "1"
                _NODE_PROC = subprocess.Popen(
                    [node_bin, str(NODE_RUNTIME_SCRIPT)],
                    cwd=str(T3_BIN_DIR),
                    env=env,
                    stdout=subprocess.DEVNULL,
                    stderr=subprocess.DEVNULL,
                    creationflags=CREATE_NO_WINDOW,
                )
                logging.info("Spawned interactive Pulse runtime PID=%s", _NODE_PROC.pid)
        except Exception as exc:
            logging.warning("Runtime supervisor error: %s", exc)
        _STOP_EVENT.wait(3.0)


def main() -> int:
    global _SERVER_REF
    setup_logging()
    supervised = "--supervised" in sys.argv
    if "--force-restart" not in sys.argv and not supervised and already_running_latest():
        logging.info("Antigravity quota/pulse bridge %s already running on %s:%d", VERSION, HOST, PORT)
        return 0

    server = None
    for _ in range(20):
        try:
            server = ThreadingHTTPServer((HOST, PORT), QuotaHandler)
            break
        except OSError:
            time.sleep(0.3)
    if server is None:
        logging.error("Could not bind %s:%d", HOST, PORT)
        return 1

    _SERVER_REF = server
    logging.info("Started Antigravity quota & pulse bar bridge %s on http://%s:%d", VERSION, HOST, PORT)
    threading.Thread(target=_quiet_quota_refresh, daemon=True).start()
    threading.Thread(target=background_bar_loop, daemon=True).start()
    threading.Thread(target=supervise_node_runtime, daemon=True).start()
    if supervised:
        threading.Thread(target=watch_self_updates, daemon=True).start()
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        _STOP_EVENT.set()
        _terminate_node_child()
        server.server_close()
    return RELOAD_EXIT_CODE if _RELOAD_REQUESTED else 0


if __name__ == "__main__":
    raise SystemExit(main())
