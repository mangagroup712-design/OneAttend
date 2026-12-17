#!/usr/bin/env python3
"""OneAttend terminal kiosk for Raspberry Pi-class devices.

Displays the attendance QR code on the left and a big FIGlet-style
(bigmono12) clock, late-cutoff countdown and attendance board on the
right, using only the Python standard library plus the vendored segno
QR encoder (see vendor/SEGNO-LICENSE).

Pairing: issue a 6-digit code from the OneAttend web admin UI and type
it here once. A scoped, revocable device token is stored in
~/.config/oneattend/terminal.json (mode 600). No Google credentials
ever touch this device.

Usage:
    python3 oneattend_tui.py [--demo] [--server URL] [--config PATH]
"""

from __future__ import annotations

import argparse
import curses
import json
import locale
import math
import os
import platform
import sys
import time
import unicodedata
import urllib.error
import urllib.request
from datetime import datetime, timedelta, timezone

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from bigmono12_digits import COLON, DIGITS  # noqa: E402

JST = timezone(timedelta(hours=9))
DEFAULT_SERVER = "https://1attend.max7.work"
WEEKDAYS_JA = ["月", "火", "水", "木", "金", "土", "日"]


# ---------------------------------------------------------------------------
# Pure rendering helpers (unit-testable without curses)
# ---------------------------------------------------------------------------

def render_clock(hour: int, minute: int, second: int, show_seconds: bool = True) -> list[str]:
    """Render HH:MM[:SS] in bigmono12 glyphs with a narrow custom colon."""
    def pair(value: int) -> list[str]:
        tens, ones = DIGITS[str(value // 10)], DIGITS[str(value % 10)]
        return [f"{tens[r]} {ones[r]}" for r in range(12)]

    parts = [pair(hour), list(COLON), pair(minute)]
    if show_seconds:
        parts += [list(COLON), pair(second)]
    return [" ".join(part[r] for part in parts) for r in range(12)]


def qr_matrix(payload: str) -> list[list[int]]:
    """Encode payload as a QR module matrix (1 = dark), quiet zone excluded."""
    try:
        from vendor.segno_encoder import encode
    except ImportError:  # single-file copy: fall back to installed segno
        import segno  # type: ignore

        qr = segno.make(payload, error="m", boost_error=False, micro=False)
        return [list(row) for row in qr.matrix]
    code = encode(payload, error="m", boost_error=False, micro=False)
    return [list(row) for row in code.matrix]


def qr_lines_double(matrix: list[list[int]], quiet: int = 4) -> list[str]:
    """Each module = 2 cols x 1 row ('██' / '  '). Needs a white background."""
    n = len(matrix)
    total = n + quiet * 2
    lines = []
    for y in range(total):
        row = []
        for x in range(total):
            dark = quiet <= x < quiet + n and quiet <= y < quiet + n and matrix[y - quiet][x - quiet]
            row.append("██" if dark else "  ")
        lines.append("".join(row))
    return lines


def qr_half_cells(matrix: list[list[int]], quiet: int = 4) -> list[list[tuple[int, int]]]:
    """Each cell = (top, bottom) module pair for half-block rendering."""
    n = len(matrix)
    total = n + quiet * 2
    if total % 2:
        total += 1

    def dark(x: int, y: int) -> int:
        if quiet <= x < quiet + n and quiet <= y < quiet + n:
            return 1 if matrix[y - quiet][x - quiet] else 0
        return 0

    return [
        [(dark(x, y), dark(x, y + 1)) for x in range(total)]
        for y in range(0, total, 2)
    ]


def progress_bar(fraction: float, width: int = 28) -> str:
    fraction = max(0.0, min(1.0, fraction))
    filled = round(fraction * width)
    return "█" * filled + "░" * (width - filled)


def format_remaining(ms: int) -> str:
    if ms <= 0:
        return "遅刻判定時刻を過ぎています"
    total_sec = ms // 1000
    minutes, seconds = divmod(total_sec, 60)
    if minutes >= 60:
        hours, minutes = divmod(minutes, 60)
        return f"遅刻判定まで あと {hours} 時間 {minutes} 分"
    return f"遅刻判定まで あと {minutes} 分 {seconds:02d} 秒"


def display_width(text: str) -> int:
    return sum(2 if unicodedata.east_asian_width(ch) in "WF" else 1 for ch in text)


def clip_width(text: str, width: int) -> str:
    out = []
    used = 0
    for ch in text:
        w = 2 if unicodedata.east_asian_width(ch) in "WF" else 1
        if used + w > width:
            break
        out.append(ch)
        used += w
    return "".join(out)


# ---------------------------------------------------------------------------
# Config + API client
# ---------------------------------------------------------------------------

def default_config_path() -> str:
    base = os.environ.get("XDG_CONFIG_HOME") or os.path.expanduser("~/.config")
    return os.path.join(base, "oneattend", "terminal.json")


def load_config(path: str) -> dict:
    try:
        with open(path, encoding="utf-8") as fh:
            data = json.load(fh)
        return data if isinstance(data, dict) else {}
    except (OSError, ValueError):
        return {}


def save_config(path: str, config: dict) -> None:
    os.makedirs(os.path.dirname(path), exist_ok=True)
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    try:
        os.write(fd, (json.dumps(config, ensure_ascii=False, indent=2) + "\n").encode())
    finally:
        os.close(fd)
    os.chmod(path, 0o600)


class ApiError(Exception):
    def __init__(self, status: int, error: str):
        super().__init__(f"{status} {error}")
        self.status = status
        self.error = error


class ApiClient:
    def __init__(self, server_url: str, device_token: str | None = None):
        self.server_url = server_url.rstrip("/")
        self.device_token = device_token
        self.server_offset_ms = 0

    def now_ms(self) -> int:
        return int(time.time() * 1000) + self.server_offset_ms

    def request(self, method: str, path: str, body: dict | None = None) -> dict:
        url = self.server_url + path
        data = json.dumps(body).encode() if body is not None else None
        req = urllib.request.Request(url, data=data, method=method)
        req.add_header("Content-Type", "application/json")
        req.add_header("User-Agent", "OneAttend-Terminal/1.0")
        if self.device_token:
            req.add_header("Authorization", f"Bearer {self.device_token}")
        try:
            with urllib.request.urlopen(req, timeout=10) as res:
                payload = json.loads(res.read().decode("utf-8"))
        except urllib.error.HTTPError as err:
            try:
                payload = json.loads(err.read().decode("utf-8"))
                error = str(payload.get("error", "http_error"))
            except Exception:
                error = "http_error"
            raise ApiError(err.code, error) from None
        except (urllib.error.URLError, TimeoutError, OSError) as err:
            raise ApiError(0, f"network: {err}") from None
        if isinstance(payload, dict) and isinstance(payload.get("serverNowMs"), (int, float)):
            self.server_offset_ms = int(payload["serverNowMs"]) - int(time.time() * 1000)
        return payload

    def pair(self, code: str, device_name: str) -> dict:
        return self.request(
            "POST", "/api/terminal/pair", {"code": code, "deviceName": device_name}
        )

    def pair_status(self) -> dict:
        return self.request("GET", "/api/terminal/pair/status")

    def groups(self) -> dict:
        return self.request("GET", "/api/terminal/groups")

    def start_session(self, group_id: str, title: str, late_after_ms: int) -> dict:
        return self.request(
            "POST",
            "/api/terminal/sessions/start",
            {"groupId": group_id, "title": title, "lateAfterMs": late_after_ms},
        )

    def current(self, group_id: str) -> dict:
        return self.request(
            "GET", f"/api/terminal/sessions/current?groupId={group_id}"
        )

    def close_session(self, group_id: str, session_id: str) -> dict:
        return self.request(
            "POST",
            "/api/terminal/sessions/close",
            {"groupId": group_id, "sessionId": session_id},
        )


# ---------------------------------------------------------------------------
# Curses UI
# ---------------------------------------------------------------------------

# Color pairs
C_TEXT, C_CLOCK, C_MUTED, C_ACCENT, C_QR_DARK, C_QR_LIGHT, C_ERROR, C_SELECTED = range(1, 9)


def init_colors() -> bool:
    if not curses.has_colors():
        return False
    curses.start_color()
    try:
        curses.use_default_colors()
        bg = -1
    except curses.error:
        bg = curses.COLOR_BLACK
    curses.init_pair(C_TEXT, curses.COLOR_WHITE, bg)
    curses.init_pair(C_CLOCK, curses.COLOR_CYAN, bg)
    curses.init_pair(C_MUTED, curses.COLOR_WHITE, bg)
    curses.init_pair(C_ACCENT, curses.COLOR_GREEN, bg)
    curses.init_pair(C_QR_DARK, curses.COLOR_BLACK, curses.COLOR_WHITE)
    curses.init_pair(C_QR_LIGHT, curses.COLOR_WHITE, curses.COLOR_WHITE)
    curses.init_pair(C_ERROR, curses.COLOR_RED, bg)
    curses.init_pair(C_SELECTED, curses.COLOR_BLACK, curses.COLOR_CYAN)
    return True


def addstr(win, y: int, x: int, text: str, attr: int = 0, max_width: int | None = None) -> None:
    height, width = win.getmaxyx()
    if y < 0 or y >= height or x >= width:
        return
    if x < 0:
        text = clip_width(text, display_width(text) + x)[-x:] if False else text
        x = 0
    avail = width - x - 1
    if max_width is not None:
        avail = min(avail, max_width)
    if avail <= 0:
        return
    # windows-curses truncates wide-character strings drawn while an
    # attribute is active; draw plain first, then apply attr with chgat.
    clipped = clip_width(text, avail)
    try:
        win.addstr(y, x, clipped)
        if attr:
            win.chgat(y, x, display_width(clipped), attr)
    except curses.error:
        pass


def addstr_center(win, y: int, x: int, width: int, text: str, attr: int = 0) -> None:
    text = clip_width(text, width)
    start = x + max(0, (width - display_width(text)) // 2)
    addstr(win, y, start, text, attr, max_width=width)



# Startup logo (FIGlet bigmono12, same style as the clock; smmono12 fallback)
LOGO_BIG = (
    '  ░████░                         ▒██▒                                                  ██',
    '  ██████                         ▓██▓      ██        ██                                ██',
    ' ▒██  ██▒                        ████      ██        ██                                ██',
    ' ██▒  ▒██  ██░████    ░████▒     ████    ███████   ███████    ░████▒   ██░████    ▒███░██',
    ' ██    ██  ███████▓  ░██████▒   ▒█▓▓█▒   ███████   ███████   ░██████▒  ███████▓  ▒███████',
    ' ██    ██  ███  ▒██  ██▒  ▒██   ▓█▒▒█▓     ██        ██      ██▒  ▒██  ███  ▒██  ███  ███',
    ' ██    ██  ██    ██  ████████   ██  ██     ██        ██      ████████  ██    ██  ██░  ░██',
    ' ██    ██  ██    ██  ████████   ██████     ██        ██      ████████  ██    ██  ██    ██',
    ' ██▒  ▒██  ██    ██  ██        ░██████░    ██        ██      ██        ██    ██  ██░  ░██',
    ' ▒██  ██▒  ██    ██  ███░  ▒█  ▒██  ██▒    ██░       ██░     ███░  ▒█  ██    ██  ███  ███',
    '  ██████   ██    ██  ░███████  ███  ███    █████     █████   ░███████  ██    ██  ▒███████',
    '  ░████░   ██    ██   ░█████▒  ██▒  ▒██    ░████     ░████    ░█████▒  ██    ██   ▒███░██',
)
LOGO_SMALL = (
    ' ▗▄▖             ▄                         ▗▖',
    ' █▀█            ▐█▌  ▐▌   ▐▌               ▐▌',
    '▐▌ ▐▌▐▙██▖ ▟█▙  ▐█▌ ▐███ ▐███  ▟█▙ ▐▙██▖ ▟█▟▌',
    '▐▌ ▐▌▐▛ ▐▌▐▙▄▟▌ █ █  ▐▌   ▐▌  ▐▙▄▟▌▐▛ ▐▌▐▛ ▜▌',
    '▐▌ ▐▌▐▌ ▐▌▐▛▀▀▘ ███  ▐▌   ▐▌  ▐▛▀▀▘▐▌ ▐▌▐▌ ▐▌',
    ' █▄█ ▐▌ ▐▌▝█▄▄▌▗█ █▖ ▐▙▄  ▐▙▄ ▝█▄▄▌▐▌ ▐▌▝█▄█▌',
    ' ▝▀▘ ▝▘ ▝▘ ▝▀▀ ▝▘ ▝▘  ▀▀   ▀▀  ▝▀▀ ▝▘ ▝▘ ▝▀▝▘',
)


def splash_screen(win) -> None:
    win.clear()
    height, width = win.getmaxyx()
    logo = LOGO_BIG if width >= 93 and height >= 16 else LOGO_SMALL
    top = max(0, (height - len(logo)) // 2 - 1)
    for i, line in enumerate(logo):
        addstr_center(win, top + i, 0, width, line,
                      curses.color_pair(C_CLOCK) | curses.A_BOLD)
    addstr_center(win, top + len(logo) + 1, 0, width, "ターミナル端末",
                  curses.color_pair(C_MUTED))
    win.refresh()
    win.timeout(1400)
    win.getch()
    win.timeout(-1)


def waiting_approval_screen(win, client: ApiClient) -> bool:
    """Pulsing logo while waiting for browser approval. True if approved."""
    win.timeout(100)
    start = time.monotonic()
    last_poll = 0.0
    try:
        while True:
            now = time.monotonic()
            if now - last_poll >= 2.0:
                last_poll = now
                try:
                    status = str(client.pair_status().get("status", ""))
                except ApiError as err:
                    if err.status == 401:
                        return False
                    status = "pending"
                if status == "approved":
                    return True
                if status not in ("pending", ""):
                    return False
            # Breathing brightness: dim -> normal -> bold, sine cycle ~2.8s.
            level = (math.sin((now - start) * 2.2) + 1) / 2
            if level < 0.33:
                attr = curses.color_pair(C_CLOCK) | curses.A_DIM
            elif level < 0.72:
                attr = curses.color_pair(C_CLOCK)
            else:
                attr = curses.color_pair(C_CLOCK) | curses.A_BOLD
            win.erase()
            height, width = win.getmaxyx()
            logo = LOGO_BIG if width >= 93 and height >= 16 else LOGO_SMALL
            top = max(0, (height - len(logo)) // 2 - 2)
            for i, line in enumerate(logo):
                addstr_center(win, top + i, 0, width, line, attr)
            dots = "." * (1 + int(now - start) % 3)
            addstr_center(win, top + len(logo) + 1, 0, width,
                          f"ブラウザで承認してください{dots}",
                          curses.color_pair(C_MUTED))
            addstr_center(win, top + len(logo) + 2, 0, width,
                          "管理画面「開発者ツール」タブの承認ボタン / q: 中止",
                          curses.color_pair(C_MUTED) | curses.A_DIM)
            win.refresh()
            key = win.getch()
            if key in (ord("q"), 27):
                return False
    finally:
        win.timeout(-1)


def diag_screen(win) -> None:
    """Draw Japanese text several ways to find one that is not truncated."""
    win.clear()
    height, width = win.getmaxyx()
    test = "グループを選択してください（↑↓ / Enter）"
    lines = [
        f"size={width}x{height} locale={locale.setlocale(locale.LC_ALL)}",
        f"encoding={locale.getpreferredencoding(False)} addwstr={hasattr(win, 'addwstr')}",
        "A whole: " + test,
    ]
    for i, line in enumerate(lines):
        try:
            win.addstr(1 + i * 2, 2, line)
        except curses.error:
            pass
    padded = "".join(ch + (" " if unicodedata.east_asian_width(ch) in "WF" else "") for ch in test)
    try:
        win.addstr(7, 2, "B padded: " + padded)
    except curses.error:
        pass
    if hasattr(win, "addwstr"):
        try:
            win.addwstr(9, 2, "C addwstr: " + test)
        except Exception:
            pass
    col = 2
    try:
        win.addstr(11, col, "D perchar: ")
    except curses.error:
        pass
    col += 11
    for ch in test:
        try:
            win.addstr(11, col, ch)
        except curses.error:
            pass
        col += 2 if unicodedata.east_asian_width(ch) in "WF" else 1
    try:
        win.addstr(13, 2, "E bytes utf8: ".encode() + test.encode("utf-8"))
    except Exception:
        pass
    addstr_center(win, 15, 0, width, "F center: " + test)
    start = (width - display_width(test)) // 2
    try:
        win.addstr(17, start, "G rawcenter: " + test)
        win.addstr(19, 2, f"start={start} dispw={display_width(test)} len={len(test)}")
    except curses.error:
        pass
    addstr_center(win, 21, 0, width, "OneAttend ターミナル")
    addstr_center(win, 23, 0, width, "q: 終了")
    addstr_center(win, 25, 0, width, "H pair: " + test, curses.color_pair(C_TEXT))
    addstr_center(win, 27, 0, width, "I bold: " + test, curses.A_BOLD)
    addstr_center(win, 29, 0, width, "J pair+bold: " + test,
                  curses.color_pair(C_CLOCK) | curses.A_BOLD)
    addstr_center(win, 31, 0, width, "K selected: " + test,
                  curses.color_pair(C_SELECTED))
    addstr_center(win, 33, 0, width, "L dim: " + test,
                  curses.color_pair(C_MUTED) | curses.A_DIM)
    win.refresh()
    win.timeout(-1)
    win.getch()


def text_input(win, title: str, prompt: str, initial: str = "", hint: str = "") -> str | None:
    """Simple single-line input. Returns None on Esc."""
    curses.curs_set(1)
    value = initial
    try:
        while True:
            win.clear()  # clear() forces full redraw; erase() leaves wide-char tails clipped on windows-curses
            height, width = win.getmaxyx()
            addstr_center(win, max(1, height // 2 - 4), 0, width, title,
                          curses.color_pair(C_CLOCK) | curses.A_BOLD)
            addstr_center(win, height // 2 - 2, 0, width, prompt,
                          curses.color_pair(C_TEXT))
            box_w = min(width - 8, 60)
            box_x = (width - box_w) // 2
            addstr(win, height // 2, box_x, "┌" + "─" * (box_w - 2) + "┐",
                   curses.color_pair(C_MUTED))
            addstr(win, height // 2 + 1, box_x, "│", curses.color_pair(C_MUTED))
            addstr(win, height // 2 + 1, box_x + box_w - 1, "│",
                   curses.color_pair(C_MUTED))
            addstr(win, height // 2 + 1, box_x + 2, value, curses.color_pair(C_TEXT),
                   max_width=box_w - 4)
            addstr(win, height // 2 + 2, box_x, "└" + "─" * (box_w - 2) + "┘",
                   curses.color_pair(C_MUTED))
            if hint:
                addstr_center(win, height // 2 + 4, 0, width, hint,
                              curses.color_pair(C_MUTED) | curses.A_DIM)
            win.move(height // 2 + 1, box_x + 2 + min(display_width(value), box_w - 4))
            win.refresh()
            key = win.get_wch()
            if key in ("\n", "\r", curses.KEY_ENTER):
                return value.strip()
            if key == "\x1b":
                return None
            if key in ("\x7f", "\b", curses.KEY_BACKSPACE):
                value = value[:-1]
            elif isinstance(key, str) and key.isprintable() and display_width(value) < 120:
                value += key
    finally:
        curses.curs_set(0)


def message_screen(win, title: str, lines: list[str]) -> None:
    win.clear()  # clear() forces full redraw; erase() leaves wide-char tails clipped on windows-curses
    height, width = win.getmaxyx()
    addstr_center(win, max(1, height // 2 - len(lines) // 2 - 2), 0, width, title,
                  curses.color_pair(C_CLOCK) | curses.A_BOLD)
    for i, line in enumerate(lines):
        addstr_center(win, height // 2 - len(lines) // 2 + i, 0, width, line,
                      curses.color_pair(C_TEXT))
    addstr_center(win, height - 2, 0, width, "何かキーを押してください",
                  curses.color_pair(C_MUTED) | curses.A_DIM)
    win.refresh()
    win.getch()


def select_group(win, groups: list[dict], preselect_id: str | None) -> dict | None:
    index = 0
    for i, group in enumerate(groups):
        if group.get("groupId") == preselect_id:
            index = i
            break
    win.timeout(-1)
    while True:
        win.clear()  # clear() forces full redraw; erase() leaves wide-char tails clipped on windows-curses
        height, width = win.getmaxyx()
        addstr_center(win, 2, 0, width, "OneAttend ターミナル",
                      curses.color_pair(C_CLOCK) | curses.A_BOLD)
        addstr_center(win, 4, 0, width, "グループを選択してください（↑↓ / Enter）",
                      curses.color_pair(C_TEXT))
        top = 6
        for i, group in enumerate(groups):
            y = top + i * 2
            if y >= height - 3:
                break
            marker = "▶" if i == index else " "
            active = "  [受付中]" if group.get("hasActiveSession") else ""
            line = f"{marker} {group.get('name', '')}（{group.get('memberCount', 0)}名）{active}"
            attr = curses.color_pair(C_SELECTED) if i == index else curses.color_pair(C_TEXT)
            addstr_center(win, y, 0, width, f"  {line}  ", attr)
        addstr_center(win, height - 2, 0, width, "q: 終了",
                      curses.color_pair(C_MUTED) | curses.A_DIM)
        win.refresh()
        key = win.getch()
        if key in (curses.KEY_UP, ord("k")):
            index = (index - 1) % len(groups)
        elif key in (curses.KEY_DOWN, ord("j")):
            index = (index + 1) % len(groups)
        elif key in (10, 13, curses.KEY_ENTER):
            return groups[index]
        elif key in (ord("q"), 27):
            return None


def start_form(win, group: dict, now_ms: int) -> tuple[str, int] | None:
    """Returns (title, late_after_ms) or None to go back."""
    now = datetime.fromtimestamp(now_ms / 1000, tz=JST)
    default_title = f"出席受付 ({now.month}/{now.day})"
    late_default = now + timedelta(minutes=15)
    title = text_input(
        win, str(group.get("name", "")), "活動名（Enterで確定、Escで戻る）",
        default_title,
    )
    if title is None:
        return None
    late_text = text_input(
        win, str(group.get("name", "")),
        "遅刻判定時刻 HH:MM（空欄で判定なし）",
        late_default.strftime("%H:%M"),
        hint="例: 16:30",
    )
    if late_text is None:
        return None
    late_after_ms = 0
    if late_text:
        try:
            hour, minute = (int(part) for part in late_text.split(":", 1))
            if not (0 <= hour <= 23 and 0 <= minute <= 59):
                raise ValueError
            late_dt = now.replace(hour=hour, minute=minute, second=0, microsecond=0)
            late_after_ms = int(late_dt.timestamp() * 1000)
        except ValueError:
            message_screen(win, "入力エラー", ["時刻は HH:MM 形式で入力してください。"])
            return start_form(win, group, now_ms)
    return (title or default_title, late_after_ms)


def draw_qr(win, payload: str, top: int, left: int, double: bool) -> tuple[int, int]:
    """Draw QR with white card. Returns (width_cols, height_rows) used."""
    matrix = qr_matrix(payload)
    if double:
        lines = qr_lines_double(matrix)
        width = display_width(lines[0]) + 4
        # white card padding
        for i in range(len(lines) + 2):
            addstr(win, top + i, left, " " * width, curses.color_pair(C_QR_LIGHT))
        for i, line in enumerate(lines):
            addstr(win, top + 1 + i, left + 2, line, curses.color_pair(C_QR_DARK))
        return width, len(lines) + 2
    cells = qr_half_cells(matrix)
    width = len(cells[0]) + 4
    for i in range(len(cells) + 2):
        addstr(win, top + i, left, " " * width, curses.color_pair(C_QR_LIGHT))
    for i, row in enumerate(cells):
        for j, (top_dark, bottom_dark) in enumerate(row):
            if top_dark and bottom_dark:
                ch, pair = "█", C_QR_DARK
            elif top_dark:
                ch, pair = "▀", C_QR_DARK
            elif bottom_dark:
                ch, pair = "▄", C_QR_DARK
            else:
                ch, pair = " ", C_QR_LIGHT
            addstr(win, top + 1 + i, left + 2 + j, ch, curses.color_pair(pair))
    return width, len(cells) + 2


def draw_kiosk(win, data: dict, now_ms: int, status_line: str = "") -> bool:
    """Draw the kiosk screen. Returns False if the terminal is too small."""
    height, width = win.getmaxyx()
    session = data.get("session") or {}
    summary = data.get("summary") or {}
    group = data.get("group") or {}
    payload = str(session.get("qrPayload", ""))

    # Layout choice: double-width QR needs ~94 cols + right panel.
    double = width >= 150 and height >= 49
    qr_cols = 94 if double else 49
    right_x = qr_cols + 3
    right_w = width - right_x - 1
    if right_w < 46 or height < 30:
        win.erase()
        addstr_center(win, height // 2 - 1, 0, width, "画面が小さすぎます",
                      curses.color_pair(C_ERROR) | curses.A_BOLD)
        addstr_center(win, height // 2 + 1, 0, width,
                      f"現在 {width}列 x {height}行 / 推奨 170列 x 48行（最低 100列 x 30行）",
                      curses.color_pair(C_TEXT))
        win.refresh()
        return False

    win.erase()
    now = datetime.fromtimestamp(now_ms / 1000, tz=JST)

    # Left: group / session title + QR
    title_line = f"{group.get('name', '')}  {session.get('title', '')}".strip()
    addstr_center(win, 1, 0, qr_cols, title_line,
                  curses.color_pair(C_TEXT) | curses.A_BOLD)
    qr_rows = 47 if double else 25
    qr_top = max(3, (height - qr_rows) // 2)
    if payload:
        try:
            draw_qr(win, payload, qr_top, 1, double)
        except Exception:
            addstr_center(win, height // 2, 0, qr_cols, "QR生成エラー",
                          curses.color_pair(C_ERROR))
    addstr_center(win, min(height - 2, qr_top + qr_rows + 1), 0, qr_cols,
                  "スマホでQRを読み取って出席", curses.color_pair(C_MUTED))

    # Right: date, big clock, late cutoff, attendance board
    y = 2
    date_line = f"{now.year}年{now.month}月{now.day}日（{WEEKDAYS_JA[now.weekday()]}）"
    addstr_center(win, y, right_x, right_w, date_line, curses.color_pair(C_MUTED))
    y += 2
    show_seconds = right_w >= 73
    for line in render_clock(now.hour, now.minute, now.second, show_seconds):
        addstr_center(win, y, right_x, right_w, line,
                      curses.color_pair(C_CLOCK) | curses.A_BOLD)
        y += 1
    y += 1
    addstr_center(win, y, right_x, right_w, "─" * min(right_w - 4, 60),
                  curses.color_pair(C_ACCENT) | curses.A_DIM)
    y += 2

    late_after_ms = int(session.get("lateAfterMs") or 0)
    if late_after_ms > 0:
        late_dt = datetime.fromtimestamp(late_after_ms / 1000, tz=JST)
        addstr_center(win, y, right_x, right_w,
                      f"遅刻判定時刻 {late_dt:%H:%M}", curses.color_pair(C_TEXT))
        y += 1
        remaining = late_after_ms - now_ms
        attr = curses.color_pair(C_CLOCK) if remaining > 0 else curses.color_pair(C_ERROR)
        addstr_center(win, y, right_x, right_w, format_remaining(remaining), attr)
        y += 1
        created_ms = int(session.get("createdAtMs") or 0)
        if created_ms and late_after_ms > created_ms:
            fraction = (now_ms - created_ms) / (late_after_ms - created_ms)
            addstr_center(win, y, right_x, right_w, progress_bar(fraction),
                          curses.color_pair(C_ACCENT))
            y += 1
    else:
        addstr_center(win, y, right_x, right_w, "遅刻判定なし", curses.color_pair(C_MUTED))
        y += 1
    y += 1

    present = int(summary.get("present") or 0)
    late = int(summary.get("late") or 0)
    not_yet = int(summary.get("notYet") or 0)
    total = int(summary.get("totalMembers") or 0)
    addstr_center(
        win, y, right_x, right_w,
        f"出席 {present} / {total}    遅刻 {late}    未着 {not_yet}",
        curses.color_pair(C_TEXT) | curses.A_BOLD,
    )
    y += 2
    for record in (summary.get("recent") or [])[:5]:
        if y >= height - 3:
            break
        scanned = int(record.get("scannedAtMs") or 0)
        time_text = (
            datetime.fromtimestamp(scanned / 1000, tz=JST).strftime("%H:%M")
            if scanned else "--:--"
        )
        status_ja = {"present": "出席", "late": "遅刻", "excused": "公欠"}.get(
            str(record.get("status", "")), str(record.get("status", ""))
        )
        addstr_center(win, y, right_x, right_w,
                      f"{time_text}  {record.get('memberName', '')}  {status_ja}",
                      curses.color_pair(C_MUTED))
        y += 1

    footer = status_line or "q: 受付終了   g: グループ選択   Ctrl-C: 終了"
    addstr_center(win, height - 1, 0, width, footer,
                  curses.color_pair(C_MUTED) | curses.A_DIM)
    win.refresh()
    return True


def demo_data(now_ms: int) -> dict:
    token = f"DEMO{int(now_ms // 30000) % 10000:04d}"
    late_after = now_ms + 14 * 60 * 1000 + 28 * 1000
    return {
        "group": {"groupId": "grp_demo", "name": "コンピュータ部", "memberCount": 24},
        "session": {
            "sessionId": "sess_demo",
            "title": "出席受付 (デモ)",
            "lateAfterMs": late_after,
            "createdAtMs": now_ms - 60 * 1000,
            "qrPayload": f"clubqr://v1?g=grp_demo&s=sess_demo&t={token}",
        },
        "summary": {
            "present": 18, "late": 2, "excused": 0, "totalMembers": 24, "notYet": 4,
            "recent": [
                {"memberName": "田中", "status": "present", "scannedAtMs": now_ms - 60_000},
                {"memberName": "佐藤", "status": "present", "scannedAtMs": now_ms - 120_000},
                {"memberName": "鈴木", "status": "late", "scannedAtMs": now_ms - 180_000},
            ],
        },
    }


def kiosk_loop(win, client: ApiClient | None, group: dict, demo: bool = False) -> str:
    """Returns 'groups' (back to selection), 'closed', 'reauth' or 'quit'."""
    data: dict = {}
    status_line = ""
    last_poll = 0.0
    win.timeout(200)
    while True:
        now_mono = time.monotonic()
        if demo:
            data = demo_data(int(time.time() * 1000))
            now_ms = int(time.time() * 1000)
        else:
            assert client is not None
            if now_mono - last_poll >= 2.0 or not data:
                last_poll = now_mono
                try:
                    data = client.current(str(group.get("groupId", "")))
                    status_line = ""
                    if not data.get("session"):
                        return "closed"
                except ApiError as err:
                    if err.status == 401:
                        return "reauth"
                    status_line = f"接続エラー（再試行中）: {err.error}"
            now_ms = client.now_ms()
        draw_kiosk(win, data, now_ms, status_line)
        key = win.getch()
        if key in (ord("g"),):
            return "groups"
        if key in (ord("q"),):
            if demo:
                return "quit"
            session = data.get("session") or {}
            win.timeout(-1)
            message = "受付を終了しますか？ [y] 終了  [n] 戻る"
            height, width = win.getmaxyx()
            addstr_center(win, height - 3, 0, width, message,
                          curses.color_pair(C_ERROR) | curses.A_BOLD)
            win.refresh()
            answer = win.getch()
            win.timeout(200)
            if answer in (ord("y"), ord("Y")):
                assert client is not None
                try:
                    client.close_session(
                        str(group.get("groupId", "")), str(session.get("sessionId", ""))
                    )
                except ApiError as err:
                    status_line = f"終了に失敗: {err.error}"
                    continue
                return "closed"


def pair_flow(win, client: ApiClient, config: dict, config_path: str) -> bool:
    device_name = str(config.get("deviceName") or platform.node() or "ターミナル端末")
    while True:
        code = text_input(
            win, "OneAttend ターミナル",
            "ペアリングコード（6桁）を入力してください",
            hint=f"Web管理画面でコードを発行してください / サーバー: {client.server_url} / Esc: 終了",
        )
        if code is None:
            return False
        if not (len(code) == 6 and code.isdigit()):
            message_screen(win, "入力エラー", ["6桁の数字を入力してください。"])
            continue
        try:
            result = client.pair(code, device_name)
        except ApiError as err:
            if err.error == "terminal_not_configured":
                message_screen(win, "未設定", [
                    "サーバー側のターミナルAPIが未設定です。",
                    "管理者にサービスアカウント設定を依頼してください。",
                ])
            elif err.status == 429:
                message_screen(win, "試行回数超過", ["しばらく待ってから再試行してください。"])
            elif err.status == 0:
                message_screen(win, "接続エラー", [f"サーバーに接続できません: {err.error}"])
            else:
                message_screen(win, "ペアリング失敗", [
                    "コードが無効か、期限切れです。",
                    "Web管理画面で新しいコードを発行してください。",
                ])
            continue
        client.device_token = str(result.get("deviceToken", ""))
        config["deviceToken"] = client.device_token
        config["deviceName"] = device_name
        config["serverUrl"] = client.server_url
        save_config(config_path, config)
        if waiting_approval_screen(win, client):
            return True
        client.device_token = None
        config.pop("deviceToken", None)
        save_config(config_path, config)
        message_screen(win, "承認されませんでした", [
            "ブラウザで承認されなかったため、操作できません。",
            "もう一度ペアリングコードを発行してください。",
        ])
        continue


def app(win, args: argparse.Namespace) -> int:
    init_colors()
    curses.curs_set(0)
    if args.diag:
        diag_screen(win)
        return 0
    splash_screen(win)
    if args.demo:
        kiosk_loop(win, None, {"groupId": "grp_demo"}, demo=True)
        return 0

    config_path = args.config or default_config_path()
    config = load_config(config_path)
    server_url = args.server or str(config.get("serverUrl") or DEFAULT_SERVER)
    client = ApiClient(server_url, config.get("deviceToken") or None)

    while True:
        if not client.device_token:
            if not pair_flow(win, client, config, config_path):
                return 0
        else:
            # Existing token may still be waiting for browser approval.
            try:
                status = str(client.pair_status().get("status", "approved"))
            except ApiError as err:
                status = "revoked" if err.status == 401 else "approved"
            if status == "pending":
                if not waiting_approval_screen(win, client):
                    client.device_token = None
                    config.pop("deviceToken", None)
                    save_config(config_path, config)
                    continue
            elif status != "approved":
                client.device_token = None
                config.pop("deviceToken", None)
                save_config(config_path, config)
                continue
        try:
            groups_data = client.groups()
        except ApiError as err:
            if err.status == 401:
                client.device_token = None
                config.pop("deviceToken", None)
                save_config(config_path, config)
                message_screen(win, "再ペアリングが必要です", [
                    "端末トークンが無効か、失効しています。",
                ])
                continue
            message_screen(win, "接続エラー", [
                f"グループ一覧を取得できません: {err.error}",
                "ネットワークを確認して再起動してください。",
            ])
            return 1
        groups = groups_data.get("groups") or []
        if not groups:
            message_screen(win, "グループなし", [
                "所有グループがありません。",
                "Web画面でグループを作成してください。",
            ])
            return 1

        # Auto-resume: last group with an active session goes straight to kiosk.
        last_group_id = config.get("lastGroupId")
        resumed = next(
            (g for g in groups if g.get("groupId") == last_group_id and g.get("hasActiveSession")),
            None,
        )
        if resumed is not None:
            result = kiosk_loop(win, client, resumed)
            if result in ("reauth", "closed"):
                client.device_token = None
                config.pop("deviceToken", None)
                save_config(config_path, config)
            continue

        group = select_group(win, groups, last_group_id)
        if group is None:
            return 0
        config["lastGroupId"] = group.get("groupId")
        save_config(config_path, config)

        if not group.get("hasActiveSession"):
            form = start_form(win, group, client.now_ms())
            if form is None:
                continue
            title, late_after_ms = form
            try:
                client.start_session(str(group.get("groupId", "")), title, late_after_ms)
            except ApiError as err:
                if err.status == 401:
                    client.device_token = None
                    config.pop("deviceToken", None)
                    save_config(config_path, config)
                    continue
                message_screen(win, "開始エラー", [f"セッションを開始できません: {err.error}"])
                continue
        result = kiosk_loop(win, client, group)
        if result in ("reauth", "closed"):
            # Closing a reception revokes the device token server-side.
            client.device_token = None
            config.pop("deviceToken", None)
            save_config(config_path, config)
            if result == "closed":
                message_screen(win, "受付終了", [
                    "端末トークンは失効しました。",
                    "次回はペアリングとブラウザ承認が必要です。",
                ])
        # 'groups' loops back to group selection with fresh state.


def main() -> int:
    parser = argparse.ArgumentParser(description="OneAttend terminal kiosk")
    parser.add_argument("--demo", action="store_true", help="dummy data, no server")
    parser.add_argument("--diag", action="store_true", help="Japanese rendering diagnostic")
    parser.add_argument("--server", default=None, help=f"server URL (default {DEFAULT_SERVER})")
    parser.add_argument("--config", default=None, help="config file path")
    args = parser.parse_args()
    # Required for wide (Japanese) characters: without a locale, curses
    # truncates strings containing wide characters.
    try:
        locale.setlocale(locale.LC_ALL, "")
    except locale.Error:
        pass
    if not sys.stdin.isatty():
        # curl ... | python3 - : stdin is the script; take keys from tty.
        for tty_path in ("/dev/tty", "CONIN$"):
            try:
                tty = os.open(tty_path, os.O_RDONLY)
                os.dup2(tty, 0)
                break
            except OSError:
                continue
    try:
        return curses.wrapper(app, args)
    except KeyboardInterrupt:
        return 0


if __name__ == "__main__":
    raise SystemExit(main())
