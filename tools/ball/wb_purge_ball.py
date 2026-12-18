#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""小北大王 (formerly wb-purge-ball): single-file helper for WorkBuddy AI (5.12.x).

Modes
-----
  (no args)     enable the plugin entry (product-config overlay + user env var),
                register the floating ball for logon, start it, restart WorkBuddy
  --ball        run the floating ball (draggable inside the WorkBuddy window,
                clamped so it never leaves the WorkBuddy window, auto-attaches
                whenever a WorkBuddy window exists)
  --uninstall   remove env var / Run entry / overlay / installed copy
  --dry-run     print the plan without touching registry / env / processes
  --no-restart  install but skip the WorkBuddy restart (testing)

Only stdlib + ctypes; packaged with PyInstaller --onefile --noconsole.
"""

import ctypes
import glob
import hmac
import json
import os
import re
import secrets
import shutil
import subprocess
import sys
import threading
import time
from ctypes import wintypes as wt
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlparse

from wb_purge_dock_api import DOCK_API_JS
from wb_purge_dock_html import DOCK_HTML

# --------------------------------------------------------------------------
# paths / constants
# --------------------------------------------------------------------------
CONFIG_ROOT = (
    os.environ.get("WORKBUDDY_CONFIG_DIR")
    or os.environ.get("CODEBUDDY_CONFIG_DIR")
    or os.path.join(os.path.expanduser("~"), ".workbuddy-ai")
).strip()
WB_DIR = os.path.join(CONFIG_ROOT, "wb-purge")
OVERLAY_PATH = os.path.join(WB_DIR, "plugin-overlay.json")
STATE_PATH = os.path.join(WB_DIR, "ball-state.json")
LOG_PATH = os.path.join(WB_DIR, "ball.log")
BIN_DIR = os.path.join(WB_DIR, "bin")
APP_NAME = "小北大王"
LEGACY_EXE_NAMES = ("wb-purge-ball.exe",)
LEGACY_RUN_NAMES = ("wb-purge-ball",)
BALL_EXE = os.path.join(BIN_DIR, APP_NAME + ".exe")
PANEL_HTML = os.path.join(WB_DIR, "panel.html")

ENV_KEY = "ACC_PRODUCT_CONFIG_PATH"
RUN_KEY = r"Software\Microsoft\Windows\CurrentVersion\Run"
RUN_NAME = APP_NAME
OVERLAY = {"productFeatures": {"PluginMarketplace": True}}

MUTEX_NAME = "Local\\xiaobeidawang-singleton"
CLASS_NAME = "WbPurgeBall"
DOCK_CLASS = "WbPurgeDock"
BALL_SIZE = 56
TIMER_ID = 1
TIMER_MS = 16
SLOW_TICK_S = 0.25

EDGE_PROFILE = os.path.join(WB_DIR, "edge-profile")
DOCK_API_FILE = os.path.join(WB_DIR, "dock-api.mjs")
DOCK_W = 420
DOCK_MIN_W = 300
DOCK_HEADER_H = 44
DOCK_MARGIN = 8
DOCK_HDR_COLORS = (0x595E11, 0x6E760F)  # COLORREF of #115e59 (墨) / #0f766e (白)
DOCK_BG_COLOR = 0x1B1B1B
DOCK_TITLE = APP_NAME + "-dock"
EDGE_WINDOW_TITLE = APP_NAME
LEGACY_EDGE_WINDOW_TITLE = "wb-purge"
WM_APP_DOCK = 0x8001
EDGE_START_TIMEOUT = 25.0

CREATE_NO_WINDOW = 0x08000000
DETACHED_PROCESS = 0x00000008
CREATE_NEW_PROCESS_GROUP = 0x00000200
MB_OK = 0x00000000
MB_ICONINFORMATION = 0x00000040
MB_ICONWARNING = 0x00000030
MB_SETFOREGROUND = 0x00010000
MB_TOPMOST = 0x00040000


def say(msg):
    try:
        if sys.stdout is not None:
            print(msg)
            sys.stdout.flush()
    except Exception:
        pass


def log(msg):
    try:
        os.makedirs(WB_DIR, exist_ok=True)
        if os.path.exists(LOG_PATH) and os.path.getsize(LOG_PATH) > 64 * 1024:
            os.remove(LOG_PATH)
        with open(LOG_PATH, "a", encoding="utf-8") as f:
            f.write("%s %s\n" % (time.strftime("%Y-%m-%d %H:%M:%S"), msg))
    except Exception:
        pass


# --------------------------------------------------------------------------
# Win32 prototypes (only what we call)
# --------------------------------------------------------------------------
user32 = ctypes.WinDLL("user32", use_last_error=True)
gdi32 = ctypes.WinDLL("gdi32", use_last_error=True)
kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)


def _proto(dll, name, restype, argtypes):
    fn = getattr(dll, name)
    fn.restype = restype
    fn.argtypes = argtypes
    return fn


LRESULT = ctypes.c_ssize_t
WNDPROC = ctypes.WINFUNCTYPE(LRESULT, wt.HWND, wt.UINT, wt.WPARAM, wt.LPARAM)
WNDENUMPROC = ctypes.WINFUNCTYPE(wt.BOOL, wt.HWND, wt.LPARAM)


class POINT(ctypes.Structure):
    _fields_ = [("x", wt.LONG), ("y", wt.LONG)]


class SIZE(ctypes.Structure):
    _fields_ = [("cx", wt.LONG), ("cy", wt.LONG)]


class RECT(ctypes.Structure):
    _fields_ = [("left", wt.LONG), ("top", wt.LONG), ("right", wt.LONG), ("bottom", wt.LONG)]


class BLENDFUNCTION(ctypes.Structure):
    _fields_ = [
        ("BlendOp", ctypes.c_ubyte),
        ("BlendFlags", ctypes.c_ubyte),
        ("SourceConstantAlpha", ctypes.c_ubyte),
        ("AlphaFormat", ctypes.c_ubyte),
    ]


class BITMAPINFOHEADER(ctypes.Structure):
    _fields_ = [
        ("biSize", wt.DWORD),
        ("biWidth", wt.LONG),
        ("biHeight", wt.LONG),
        ("biPlanes", wt.WORD),
        ("biBitCount", wt.WORD),
        ("biCompression", wt.DWORD),
        ("biSizeImage", wt.DWORD),
        ("biXPelsPerMeter", wt.LONG),
        ("biYPelsPerMeter", wt.LONG),
        ("biClrUsed", wt.DWORD),
        ("biClrImportant", wt.DWORD),
    ]


class BITMAPINFO(ctypes.Structure):
    _fields_ = [("bmiHeader", BITMAPINFOHEADER), ("bmiColors", wt.DWORD * 3)]


class WNDCLASSEXW(ctypes.Structure):
    _fields_ = [
        ("cbSize", wt.UINT),
        ("style", wt.UINT),
        ("lpfnWndProc", WNDPROC),
        ("cbClsExtra", ctypes.c_int),
        ("cbWndExtra", ctypes.c_int),
        ("hInstance", wt.HINSTANCE),
        ("hIcon", wt.HANDLE),
        ("hCursor", wt.HANDLE),
        ("hbrBackground", wt.HANDLE),
        ("lpszMenuName", wt.LPCWSTR),
        ("lpszClassName", wt.LPCWSTR),
        ("hIconSm", wt.HANDLE),
    ]


class PROCESSENTRY32W(ctypes.Structure):
    _fields_ = [
        ("dwSize", wt.DWORD),
        ("cntUsage", wt.DWORD),
        ("th32ProcessID", wt.DWORD),
        ("th32DefaultHeapID", ctypes.c_void_p),
        ("th32ModuleID", wt.DWORD),
        ("cntThreads", wt.DWORD),
        ("th32ParentProcessID", wt.DWORD),
        ("pcPriClassBase", wt.LONG),
        ("dwFlags", wt.DWORD),
        ("szExeFile", wt.WCHAR * 260),
    ]


# user32
_GetDC = _proto(user32, "GetDC", wt.HDC, [wt.HWND])
_ReleaseDC = _proto(user32, "ReleaseDC", ctypes.c_int, [wt.HWND, wt.HDC])
_RegisterClassExW = _proto(user32, "RegisterClassExW", wt.ATOM, [ctypes.POINTER(WNDCLASSEXW)])
_CreateWindowExW = _proto(
    user32, "CreateWindowExW", wt.HWND,
    [wt.DWORD, wt.LPCWSTR, wt.LPCWSTR, wt.DWORD, ctypes.c_int, ctypes.c_int,
     ctypes.c_int, ctypes.c_int, wt.HWND, wt.HMENU, wt.HINSTANCE, wt.LPVOID],
)
_DefWindowProcW = _proto(user32, "DefWindowProcW", LRESULT, [wt.HWND, wt.UINT, wt.WPARAM, wt.LPARAM])
_ShowWindow = _proto(user32, "ShowWindow", wt.BOOL, [wt.HWND, ctypes.c_int])
_SetWindowPos = _proto(
    user32, "SetWindowPos", wt.BOOL,
    [wt.HWND, wt.HWND, ctypes.c_int, ctypes.c_int, ctypes.c_int, ctypes.c_int, wt.UINT],
)
_GetWindowRect = _proto(user32, "GetWindowRect", wt.BOOL, [wt.HWND, ctypes.POINTER(RECT)])
_GetCursorPos = _proto(user32, "GetCursorPos", wt.BOOL, [ctypes.POINTER(POINT)])
_SetCapture = _proto(user32, "SetCapture", wt.HWND, [wt.HWND])
_ReleaseCapture = _proto(user32, "ReleaseCapture", wt.BOOL, [])
_SetTimer = _proto(user32, "SetTimer", ctypes.c_size_t, [wt.HWND, ctypes.c_size_t, wt.UINT, ctypes.c_void_p])
_KillTimer = _proto(user32, "KillTimer", wt.BOOL, [wt.HWND, ctypes.c_size_t])
_GetMessageW = _proto(user32, "GetMessageW", ctypes.c_int, [ctypes.POINTER(wt.MSG), wt.HWND, wt.UINT, wt.UINT])
_TranslateMessage = _proto(user32, "TranslateMessage", wt.BOOL, [ctypes.POINTER(wt.MSG)])
_DispatchMessageW = _proto(user32, "DispatchMessageW", LRESULT, [ctypes.POINTER(wt.MSG)])
_PostQuitMessage = _proto(user32, "PostQuitMessage", None, [ctypes.c_int])
_EnumWindows = _proto(user32, "EnumWindows", wt.BOOL, [WNDENUMPROC, wt.LPARAM])
_IsWindowVisible = _proto(user32, "IsWindowVisible", wt.BOOL, [wt.HWND])
_IsIconic = _proto(user32, "IsIconic", wt.BOOL, [wt.HWND])
_GetWindowThreadProcessId = _proto(user32, "GetWindowThreadProcessId", wt.DWORD, [wt.HWND, ctypes.POINTER(wt.DWORD)])
_UpdateLayeredWindow = _proto(
    user32, "UpdateLayeredWindow", wt.BOOL,
    [wt.HWND, wt.HDC, ctypes.POINTER(POINT), ctypes.POINTER(SIZE), wt.HDC,
     ctypes.POINTER(POINT), wt.COLORREF, ctypes.POINTER(BLENDFUNCTION), wt.DWORD],
)
_CreatePopupMenu = _proto(user32, "CreatePopupMenu", wt.HMENU, [])
_AppendMenuW = _proto(user32, "AppendMenuW", wt.BOOL, [wt.HMENU, wt.UINT, ctypes.c_size_t, wt.LPCWSTR])
_TrackPopupMenu = _proto(
    user32, "TrackPopupMenu", ctypes.c_int,
    [wt.HMENU, wt.UINT, ctypes.c_int, ctypes.c_int, ctypes.c_int, wt.HWND, ctypes.c_void_p],
)
_DestroyMenu = _proto(user32, "DestroyMenu", wt.BOOL, [wt.HMENU])
_SetForegroundWindow = _proto(user32, "SetForegroundWindow", wt.BOOL, [wt.HWND])
_GetForegroundWindow = _proto(user32, "GetForegroundWindow", wt.HWND, [])
_GetAncestor = _proto(user32, "GetAncestor", wt.HWND, [wt.HWND, wt.UINT])
_LoadCursorW = _proto(user32, "LoadCursorW", wt.HANDLE, [wt.HINSTANCE, wt.LPCWSTR])
_MessageBoxW = _proto(user32, "MessageBoxW", ctypes.c_int, [wt.HWND, wt.LPCWSTR, wt.LPCWSTR, wt.UINT])
_SendMessageTimeoutW = _proto(
    user32, "SendMessageTimeoutW", LRESULT,
    [wt.HWND, wt.UINT, wt.WPARAM, wt.LPARAM, wt.UINT, wt.UINT, ctypes.POINTER(ctypes.c_size_t)],
)
_DrawTextW = _proto(user32, "DrawTextW", ctypes.c_int, [wt.HDC, wt.LPCWSTR, ctypes.c_int, ctypes.POINTER(RECT), wt.UINT])
_IsWindow = _proto(user32, "IsWindow", wt.BOOL, [wt.HWND])
_GetWindowTextW = _proto(user32, "GetWindowTextW", ctypes.c_int, [wt.HWND, wt.LPWSTR, ctypes.c_int])
_GetClassNameW = _proto(user32, "GetClassNameW", ctypes.c_int, [wt.HWND, wt.LPWSTR, ctypes.c_int])
_SetParent = _proto(user32, "SetParent", wt.HWND, [wt.HWND, wt.HWND])
_GetParent = _proto(user32, "GetParent", wt.HWND, [wt.HWND])
_GetWindow = _proto(user32, "GetWindow", wt.HWND, [wt.HWND, wt.UINT])
_GetWindowLongPtrW = _proto(user32, "GetWindowLongPtrW", ctypes.c_ssize_t, [wt.HWND, ctypes.c_int])
_SetWindowLongPtrW = _proto(user32, "SetWindowLongPtrW", ctypes.c_ssize_t, [wt.HWND, ctypes.c_int, ctypes.c_ssize_t])
_GetClientRect = _proto(user32, "GetClientRect", wt.BOOL, [wt.HWND, ctypes.POINTER(RECT)])
_ClientToScreen = _proto(user32, "ClientToScreen", wt.BOOL, [wt.HWND, ctypes.POINTER(POINT)])
_DestroyWindow = _proto(user32, "DestroyWindow", wt.BOOL, [wt.HWND])
_PostMessageW = _proto(user32, "PostMessageW", wt.BOOL, [wt.HWND, wt.UINT, wt.WPARAM, wt.LPARAM])
_GetAsyncKeyState = _proto(user32, "GetAsyncKeyState", ctypes.c_short, [ctypes.c_int])

# gdi32
_CreateCompatibleDC = _proto(gdi32, "CreateCompatibleDC", wt.HDC, [wt.HDC])
_CreateDIBSection = _proto(
    gdi32, "CreateDIBSection", wt.HBITMAP,
    [wt.HDC, ctypes.POINTER(BITMAPINFO), wt.UINT, ctypes.POINTER(ctypes.c_void_p), wt.HANDLE, wt.DWORD],
)
_SelectObject = _proto(gdi32, "SelectObject", wt.HGDIOBJ, [wt.HDC, wt.HGDIOBJ])
_CreateSolidBrush = _proto(gdi32, "CreateSolidBrush", wt.HANDLE, [wt.COLORREF])
_CreatePen = _proto(gdi32, "CreatePen", wt.HANDLE, [ctypes.c_int, ctypes.c_int, wt.COLORREF])
_Ellipse = _proto(gdi32, "Ellipse", wt.BOOL, [wt.HDC, ctypes.c_int, ctypes.c_int, ctypes.c_int, ctypes.c_int])
_SetBkMode = _proto(gdi32, "SetBkMode", ctypes.c_int, [wt.HDC, ctypes.c_int])
_SetTextColor = _proto(gdi32, "SetTextColor", wt.COLORREF, [wt.HDC, wt.COLORREF])
_CreateFontW = _proto(
    gdi32, "CreateFontW", wt.HANDLE,
    [ctypes.c_int, ctypes.c_int, ctypes.c_int, ctypes.c_int, ctypes.c_int, wt.DWORD, wt.DWORD, wt.DWORD,
     wt.DWORD, wt.DWORD, wt.DWORD, wt.DWORD, wt.DWORD, wt.LPCWSTR],
)
_GetStockObject = _proto(gdi32, "GetStockObject", wt.HGDIOBJ, [ctypes.c_int])
_DeleteObject = _proto(gdi32, "DeleteObject", wt.BOOL, [wt.HGDIOBJ])
_DeleteDC = _proto(gdi32, "DeleteDC", wt.BOOL, [wt.HDC])

# kernel32
_CreateMutexW = _proto(kernel32, "CreateMutexW", wt.HANDLE, [ctypes.c_void_p, wt.BOOL, wt.LPCWSTR])
_GetLastError = _proto(kernel32, "GetLastError", wt.DWORD, [])
_GetModuleHandleW = _proto(kernel32, "GetModuleHandleW", wt.HMODULE, [wt.LPCWSTR])
_OpenProcess = _proto(kernel32, "OpenProcess", wt.HANDLE, [wt.DWORD, wt.BOOL, wt.DWORD])
_CloseHandle = _proto(kernel32, "CloseHandle", wt.BOOL, [wt.HANDLE])
_QueryFullProcessImageNameW = _proto(
    kernel32, "QueryFullProcessImageNameW", wt.BOOL,
    [wt.HANDLE, wt.DWORD, wt.LPWSTR, ctypes.POINTER(wt.DWORD)],
)
_CreateToolhelp32Snapshot = _proto(kernel32, "CreateToolhelp32Snapshot", wt.HANDLE, [wt.DWORD, wt.DWORD])
_Process32FirstW = _proto(kernel32, "Process32FirstW", wt.BOOL, [wt.HANDLE, ctypes.POINTER(PROCESSENTRY32W)])
_Process32NextW = _proto(kernel32, "Process32NextW", wt.BOOL, [wt.HANDLE, ctypes.POINTER(PROCESSENTRY32W)])

HWND_TOPMOST = wt.HWND(-1)
SW_HIDE = 0
SW_SHOWNA = 8
SWP_NOSIZE = 0x0001
SWP_NOMOVE = 0x0002
SWP_NOZORDER = 0x0004
SWP_NOACTIVATE = 0x0010
SWP_FRAMECHANGED = 0x0020
SWP_SHOWWINDOW = 0x0040
ULW_ALPHA = 0x02
AC_SRC_OVER = 0
AC_SRC_ALPHA = 1
RGB = lambda r, g, b: (r & 0xFF) | ((g & 0xFF) << 8) | ((b & 0xFF) << 16)


def _set_dpi_aware():
    try:
        # PER_MONITOR_AWARE_V2
        user32.SetProcessDpiAwarenessContext(ctypes.c_void_p(-4))
        return
    except Exception:
        pass
    try:
        ctypes.WinDLL("shcore").SetProcessDpiAwareness(2)
        return
    except Exception:
        pass
    try:
        user32.SetProcessDPIAware()
    except Exception:
        pass


# --------------------------------------------------------------------------
# installer side
# --------------------------------------------------------------------------
def ensure_dirs():
    os.makedirs(BIN_DIR, exist_ok=True)


def write_overlay():
    ensure_dirs()
    with open(OVERLAY_PATH, "w", encoding="utf-8") as f:
        json.dump(OVERLAY, f, ensure_ascii=False, indent=2)


def broadcast_env():
    try:
        res = ctypes.c_size_t()
        lp = ctypes.cast(ctypes.c_wchar_p("Environment"), ctypes.c_void_p).value
        _SendMessageTimeoutW(0xFFFF, 0x001A, 0, lp, 0x0002, 3000, ctypes.byref(res))
    except Exception:
        pass


def set_user_env(value):
    import winreg
    key = winreg.OpenKey(winreg.HKEY_CURRENT_USER, "Environment", 0, winreg.KEY_SET_VALUE | winreg.KEY_READ)
    try:
        if value is None:
            try:
                winreg.DeleteValue(key, ENV_KEY)
            except FileNotFoundError:
                pass
        else:
            winreg.SetValueEx(key, ENV_KEY, 0, winreg.REG_SZ, value)
    finally:
        winreg.CloseKey(key)
    if value is None:
        os.environ.pop(ENV_KEY, None)
    else:
        os.environ[ENV_KEY] = value
    broadcast_env()


def get_user_env():
    import winreg
    try:
        key = winreg.OpenKey(winreg.HKEY_CURRENT_USER, "Environment", 0, winreg.KEY_READ)
        try:
            val, _ = winreg.QueryValueEx(key, ENV_KEY)
            return val
        finally:
            winreg.CloseKey(key)
    except OSError:
        return None


def set_run_entry():
    import winreg
    key = winreg.OpenKey(winreg.HKEY_CURRENT_USER, RUN_KEY, 0, winreg.KEY_SET_VALUE)
    try:
        winreg.SetValueEx(key, RUN_NAME, 0, winreg.REG_SZ, '"%s" --ball' % BALL_EXE)
    finally:
        winreg.CloseKey(key)


def delete_run_entry():
    import winreg
    try:
        key = winreg.OpenKey(winreg.HKEY_CURRENT_USER, RUN_KEY, 0, winreg.KEY_SET_VALUE)
        try:
            for name in (RUN_NAME,) + tuple(LEGACY_RUN_NAMES):
                try:
                    winreg.DeleteValue(key, name)
                except FileNotFoundError:
                    pass
        finally:
            winreg.CloseKey(key)
    except OSError:
        pass


def delete_legacy_run_entries():
    import winreg
    try:
        key = winreg.OpenKey(winreg.HKEY_CURRENT_USER, RUN_KEY, 0, winreg.KEY_SET_VALUE)
        try:
            for name in LEGACY_RUN_NAMES:
                try:
                    winreg.DeleteValue(key, name)
                except FileNotFoundError:
                    pass
        finally:
            winreg.CloseKey(key)
    except OSError:
        pass


def _pids_of_image(image_name):
    pids = []
    try:
        r = subprocess.run(
            ["tasklist", "/FI", "IMAGENAME eq %s" % image_name, "/FO", "CSV", "/NH"],
            capture_output=True, text=True, encoding="mbcs", errors="replace",
            creationflags=CREATE_NO_WINDOW, timeout=15,
        )
        for line in (r.stdout or "").splitlines():
            parts = [x.strip().strip('"') for x in line.split('","')]
            if len(parts) >= 2 and parts[0].lower() == image_name.lower():
                try:
                    pids.append(int(parts[1]))
                except ValueError:
                    pass
    except Exception:
        pass
    return pids


def kill_image(image_name, skip_self=True):
    """Kill other processes of image_name.

    The PyInstaller onefile bootloader runs as a parent process with the same
    image name as us, so both os.getpid() and os.getppid() must be skipped;
    /T is avoided so the parent's tree (which contains us) is never touched.
    """
    skip = {os.getpid(), os.getppid()}
    for pid in _pids_of_image(image_name):
        if skip_self and pid in skip:
            continue
        try:
            subprocess.run(
                ["taskkill", "/F", "/PID", str(pid)],
                capture_output=True, text=True, encoding="mbcs", errors="replace",
                creationflags=CREATE_NO_WINDOW, timeout=15,
            )
        except Exception:
            pass


def stop_running_balls():
    """Stop previous ball instances and remove legacy wb-purge-ball.exe copies."""
    for nm in LEGACY_EXE_NAMES:
        kill_image(nm)
    kill_image(APP_NAME + ".exe")
    time.sleep(0.3)
    for nm in LEGACY_EXE_NAMES:
        p = os.path.join(BIN_DIR, nm)
        try:
            if os.path.exists(p):
                os.remove(p)
        except OSError:
            pass


def copy_self_to_bin():
    if not getattr(sys, "frozen", False):
        return None
    src = os.path.abspath(sys.executable)
    dst = os.path.abspath(BALL_EXE)
    if os.path.normcase(src) == os.path.normcase(dst):
        return dst
    os.makedirs(BIN_DIR, exist_ok=True)
    try:
        shutil.copy2(src, dst)
    except Exception as e:
        log("copy self failed: %r" % (e,))
        return None
    return dst


def start_ball():
    exe = BALL_EXE if os.path.exists(BALL_EXE) else (sys.executable if getattr(sys, "frozen", False) else None)
    if not exe:
        return False
    try:
        subprocess.Popen(
            [exe, "--ball"],
            creationflags=DETACHED_PROCESS | CREATE_NEW_PROCESS_GROUP,
            close_fds=True,
            cwd=BIN_DIR,
        )
        return True
    except Exception as e:
        log("start ball failed: %r" % (e,))
        return False


def _ps(cmd, timeout=20):
    try:
        r = subprocess.run(
            ["powershell.exe", "-NoProfile", "-NonInteractive", "-Command", cmd],
            capture_output=True, text=True, encoding="mbcs", errors="replace", creationflags=CREATE_NO_WINDOW, timeout=timeout,
        )
        return (r.stdout or "").strip()
    except Exception:
        return ""


def find_workbuddy_exe():
    cmd = (
        "$p = Get-Process | Where-Object { $_.ProcessName -like 'WorkBuddy*' -and $_.Path } "
        "| Sort-Object { $_.MainWindowHandle -ne 0 } -Descending | Select-Object -First 1; "
        "if ($p) { $p.Path }"
    )
    out = _ps(cmd)
    for line in out.splitlines():
        line = line.strip()
        if line.lower().endswith(".exe") and os.path.exists(line):
            return line
    return None


def load_state():
    try:
        with open(STATE_PATH, "r", encoding="utf-8") as f:
            return json.load(f)
    except Exception:
        return {}


def save_state(state):
    try:
        os.makedirs(WB_DIR, exist_ok=True)
        with open(STATE_PATH, "w", encoding="utf-8") as f:
            json.dump(state, f, ensure_ascii=False, indent=2)
    except Exception:
        pass


def _image_running(image_name):
    try:
        r = subprocess.run(
            ["tasklist", "/FI", "IMAGENAME eq %s" % image_name, "/NH"],
            capture_output=True, text=True, encoding="mbcs", errors="replace", creationflags=CREATE_NO_WINDOW, timeout=15,
        )
        return image_name.lower() in (r.stdout or "").lower()
    except Exception:
        return False


def restart_workbuddy(exe):
    if not exe or not os.path.exists(exe):
        return False
    image = os.path.basename(exe)
    subprocess.run(
        ["taskkill", "/F", "/T", "/IM", image],
        capture_output=True, text=True, encoding="mbcs", errors="replace", creationflags=CREATE_NO_WINDOW,
    )
    deadline = time.time() + 15
    while time.time() < deadline:
        if not _image_running(image):
            break
        time.sleep(0.3)
    env = os.environ.copy()
    env[ENV_KEY] = OVERLAY_PATH
    try:
        subprocess.Popen(
            [exe],
            env=env,
            cwd=os.path.dirname(exe),
            creationflags=DETACHED_PROCESS | CREATE_NEW_PROCESS_GROUP,
            close_fds=True,
        )
        return True
    except Exception as e:
        log("restart failed: %r" % (e,))
        return False


def cmd_install(dry_run=False, no_restart=False):
    if dry_run:
        say("[dry-run] overlay -> %s" % OVERLAY_PATH)
        say("[dry-run] HKCU\\Environment %s = %s" % (ENV_KEY, OVERLAY_PATH))
        say("[dry-run] Run %s = \"%s\" --ball" % (RUN_NAME, BALL_EXE))
        say("[dry-run] copy self -> %s" % BALL_EXE)
        say("[dry-run] node: %s" % find_node())
        say("[dry-run] pkg: %s" % (bundled_root() or find_pkg_root()))
        say("[dry-run] apply prompts (identity + templates + user-context + skills + redteam store)")
        say("[dry-run] start ball + restart WorkBuddy")
        return 0
    write_overlay()
    stop_running_balls()
    copied = copy_self_to_bin()
    set_user_env(OVERLAY_PATH)
    set_run_entry()
    delete_legacy_run_entries()
    exe = find_workbuddy_exe()
    state = load_state()
    if exe:
        state["wb_exe"] = exe
    state["installed_at"] = int(time.time() * 1000)
    save_state(state)
    seed_rules_state()
    rc, out, err = run_wb_cli(["apply"])
    applied_line = ""
    if rc == 0:
        m = re.search(r"完成:\s*([^\n]+)", out)
        applied_line = "· 提示词注入：" + (m.group(1).strip() if m else "已应用")
        log("install apply ok: %s" % applied_line)
    else:
        tail = ((err or out or "").strip().splitlines() or ["未知错误"])[-1][:140]
        applied_line = "· 提示词注入失败：" + tail
        log("install apply failed rc=%s: %s | %s" % (rc, tail, err[-400:]))
    marker = os.path.join(WB_DIR, "apply-pending")
    try:
        if rc != 0 or not state.get("wb_exe"):
            os.makedirs(WB_DIR, exist_ok=True)
            with open(marker, "w", encoding="utf-8") as f:
                f.write("%d\n" % int(time.time()))
        elif os.path.exists(marker):
            os.remove(marker)
    except OSError:
        pass
    if copied or os.path.exists(BALL_EXE):
        start_ball()
    if no_restart:
        say("installed (restart skipped) " + applied_line)
        return 0
    if not exe:
        exe = state.get("wb_exe")
    _MessageBoxW(
        None,
        "%s 插件入口已开启。\n\n"
        "· 已写入环境变量 ACC_PRODUCT_CONFIG_PATH\n"
        "· 悬浮球已注册，WorkBuddy 启动时自动出现\n"
        "%s\n\n"
        "点击「确定」后 WorkBuddy 将自动重启。" % (APP_NAME, applied_line),
        APP_NAME,
        MB_OK | MB_ICONINFORMATION | MB_SETFOREGROUND | MB_TOPMOST,
    )
    if not restart_workbuddy(exe):
        _MessageBoxW(
            None,
            "没有找到正在运行的 WorkBuddy。\n请手动打开 WorkBuddy，插件入口与悬浮球会自动出现。",
            APP_NAME,
            MB_OK | MB_ICONWARNING | MB_TOPMOST,
        )
    return 0


def cmd_uninstall(dry_run=False):
    if dry_run:
        say("[dry-run] kill %s.exe / %s, delete Run value %s" % (APP_NAME, ", ".join(LEGACY_EXE_NAMES), RUN_NAME))
        say("[dry-run] remove env %s (only if it points to overlay)" % ENV_KEY)
        say("[dry-run] delete %s and %s" % (OVERLAY_PATH, BALL_EXE))
        return 0
    try:
        close_stale_edge()
    except Exception:
        pass
    for nm in (APP_NAME + ".exe",) + tuple(LEGACY_EXE_NAMES):
        kill_image(nm)
    delete_run_entry()
    cur = get_user_env()
    try:
        if cur and os.path.normcase(os.path.abspath(cur)) == os.path.normcase(os.path.abspath(OVERLAY_PATH)):
            set_user_env(None)
    except Exception:
        pass
    for p in (OVERLAY_PATH, STATE_PATH):
        try:
            os.remove(p)
        except OSError:
            pass
    me = os.path.abspath(sys.executable) if getattr(sys, "frozen", False) else ""
    for p in (BALL_EXE, os.path.join(BIN_DIR, "node.exe")) + tuple(os.path.join(BIN_DIR, nm) for nm in LEGACY_EXE_NAMES):
        try:
            if os.path.normcase(me) != os.path.normcase(os.path.abspath(p)):
                os.remove(p)
        except OSError:
            pass
    _MessageBoxW(
        None,
        "%s 悬浮球与插件开关已移除。\n提示词注入补丁不受影响（用 wb-purge revert 还原）。" % APP_NAME,
        APP_NAME,
        MB_OK | MB_ICONINFORMATION | MB_TOPMOST,
    )
    return 0


# --------------------------------------------------------------------------
# floating ball
# --------------------------------------------------------------------------
_PID_CACHE = {}


def is_workbuddy_pid(pid):
    if pid in _PID_CACHE:
        return _PID_CACHE[pid]
    ok = False
    h = _OpenProcess(0x1000, False, pid)  # PROCESS_QUERY_LIMITED_INFORMATION
    if h:
        try:
            buf = ctypes.create_unicode_buffer(1024)
            size = wt.DWORD(1024)
            if _QueryFullProcessImageNameW(h, 0, buf, ctypes.byref(size)):
                name = os.path.basename(buf.value).lower()
                ok = name.startswith("workbuddy") and name.endswith(".exe")
        finally:
            _CloseHandle(h)
    _PID_CACHE[pid] = ok
    return ok


def find_workbuddy_window():
    best = [0, 0]

    def cb(hwnd, lparam):
        try:
            if not _IsWindowVisible(hwnd):
                return True
            if _IsIconic(hwnd):
                return True
            pid = wt.DWORD(0)
            _GetWindowThreadProcessId(hwnd, ctypes.byref(pid))
            if not pid.value or not is_workbuddy_pid(pid.value):
                return True
            r = RECT()
            if not _GetWindowRect(hwnd, ctypes.byref(r)):
                return True
            w = r.right - r.left
            h = r.bottom - r.top
            if w < 400 or h < 300:
                return True
            if w * h > best[1]:
                best[0] = hwnd
                best[1] = w * h
        except Exception:
            pass
        return True

    _EnumWindows(WNDENUMPROC(cb), 0)
    return best[0]


def clamp_xy(x, y, r):
    max_x = max(r.left, r.right - BALL_SIZE)
    max_y = max(r.top, r.bottom - BALL_SIZE)
    if x < r.left:
        x = r.left
    if x > max_x:
        x = max_x
    if y < r.top:
        y = r.top
    if y > max_y:
        y = max_y
    return x, y


def _make_dib(width, height):
    bmi = BITMAPINFO()
    bmi.bmiHeader.biSize = ctypes.sizeof(BITMAPINFOHEADER)
    bmi.bmiHeader.biWidth = width
    bmi.bmiHeader.biHeight = -height
    bmi.bmiHeader.biPlanes = 1
    bmi.bmiHeader.biBitCount = 32
    bmi.bmiHeader.biCompression = 0
    bits = ctypes.c_void_p()
    hbmp = _CreateDIBSection(None, ctypes.byref(bmi), 0, ctypes.byref(bits), None, 0)
    return hbmp, bits


def _avatar_surface():
    """Downsample the embedded avatar (3x supersampled BGRA, premultiplied) to BALL_SIZE."""
    import base64
    from wb_purge_avatar import AVATAR_SIZE, AVATAR_BGRA_B64

    S = int(AVATAR_SIZE)
    raw = base64.b64decode(AVATAR_BGRA_B64)
    if len(raw) != S * S * 4:
        raise ValueError("avatar size mismatch")
    ss = S // BALL_SIZE
    if ss < 1 or ss * BALL_SIZE != S:
        raise ValueError("avatar size not a multiple of BALL_SIZE")
    n = ss * ss
    out = bytearray(BALL_SIZE * BALL_SIZE * 4)
    for oy in range(BALL_SIZE):
        for ox in range(BALL_SIZE):
            sb = sg = sr = sa = 0
            for dy in range(ss):
                base = ((oy * ss + dy) * S + ox * ss) * 4
                for dx in range(ss):
                    i = base + dx * 4
                    sb += raw[i]
                    sg += raw[i + 1]
                    sr += raw[i + 2]
                    sa += raw[i + 3]
            oi = (oy * BALL_SIZE + ox) * 4
            out[oi] = sb // n
            out[oi + 1] = sg // n
            out[oi + 2] = sr // n
            out[oi + 3] = sa // n
    hbmp_dst, bits_dst = _make_dib(BALL_SIZE, BALL_SIZE)
    ctypes.memmove(bits_dst.value, bytes(out), len(out))
    final_dc = _CreateCompatibleDC(None)
    _SelectObject(final_dc, hbmp_dst)
    return final_dc, hbmp_dst


def build_ball_surface():
    """Render the 56x56 ball: embedded avatar (circular, premultiplied BGRA); fallback teal disc."""
    try:
        return _avatar_surface()
    except Exception as e:
        log("avatar surface failed, falling back to disc: %r" % (e,))
    ss = 3
    S = BALL_SIZE * ss
    hbmp_src, bits_src = _make_dib(S, S)
    memdc = _CreateCompatibleDC(None)
    old = _SelectObject(memdc, hbmp_src)

    brush = _CreateSolidBrush(RGB(13, 148, 136))
    pen = _CreatePen(0, 1, RGB(13, 148, 136))
    ob, op = _SelectObject(memdc, brush), _SelectObject(memdc, pen)
    _Ellipse(memdc, 0, 0, S, S)

    # white ring
    ring_pen = _CreatePen(0, max(2, S // 28), RGB(255, 255, 255))
    hollow = _GetStockObject(5)  # HOLLOW_BRUSH
    _SelectObject(memdc, ring_pen)
    _SelectObject(memdc, hollow)
    inset = S // 26
    _Ellipse(memdc, inset, inset, S - inset, S - inset)

    # white W
    _SetBkMode(memdc, 1)  # TRANSPARENT
    _SetTextColor(memdc, RGB(255, 255, 255))
    font = _CreateFontW(
        -int(S * 0.50), 0, 0, 0, 700, 0, 0, 0, 1, 0, 0, 5, 0, "Segoe UI",
    )
    oldf = _SelectObject(memdc, font)
    rc = RECT(0, 0, S, S)
    _DrawTextW(memdc, "W", -1, ctypes.byref(rc), 0x0001 | 0x0004 | 0x0020)

    # read supersampled pixels and downsample
    raw = (ctypes.c_ubyte * (S * S * 4)).from_address(bits_src.value)
    out = bytearray(BALL_SIZE * BALL_SIZE * 4)
    n = ss * ss
    for oy in range(BALL_SIZE):
        for ox in range(BALL_SIZE):
            sb = sg = sr = cov = 0
            for dy in range(ss):
                base = ((oy * ss + dy) * S + ox * ss) * 4
                for dx in range(ss):
                    i = base + dx * 4
                    b, g, r = raw[i], raw[i + 1], raw[i + 2]
                    if b or g or r:
                        sb += b
                        sg += g
                        sr += r
                        cov += 1
            if cov:
                a = (cov * 255) // n
                ab, ag, ar = sb // cov, sg // cov, sr // cov
                oi = (oy * BALL_SIZE + ox) * 4
                out[oi] = (ab * a) // 255
                out[oi + 1] = (ag * a) // 255
                out[oi + 2] = (ar * a) // 255
                out[oi + 3] = a

    # release src resources
    _SelectObject(memdc, oldf)
    _DeleteObject(font)
    _DeleteObject(ring_pen)
    _SelectObject(memdc, op)
    _SelectObject(memdc, ob)
    _DeleteObject(pen)
    _DeleteObject(brush)
    _SelectObject(memdc, old)
    _DeleteObject(hbmp_src)
    _DeleteDC(memdc)

    # final DIB
    hbmp_dst, bits_dst = _make_dib(BALL_SIZE, BALL_SIZE)
    ctypes.memmove(bits_dst.value, bytes(out), len(out))
    final_dc = _CreateCompatibleDC(None)
    _SelectObject(final_dc, hbmp_dst)
    return final_dc, hbmp_dst


# --------------------------------------------------------------------------
# dock bridge: node helper + local HTTP API + embedded renderer window
# --------------------------------------------------------------------------
_WB_EXE = [None]
_NODE_CACHE = [None, False]
_PKG_CACHE = [None, False]


def process_image_path(pid):
    h = _OpenProcess(0x1000, False, pid)  # PROCESS_QUERY_LIMITED_INFORMATION
    if not h:
        return None
    try:
        buf = ctypes.create_unicode_buffer(1024)
        size = wt.DWORD(1024)
        if _QueryFullProcessImageNameW(h, 0, buf, ctypes.byref(size)):
            return buf.value
    finally:
        _CloseHandle(h)
    return None


def workbuddy_exe():
    if _WB_EXE[0] and os.path.exists(_WB_EXE[0]):
        return _WB_EXE[0]
    exe = load_state().get("wb_exe")
    if exe and os.path.exists(exe):
        _WB_EXE[0] = exe
        return exe
    wb = find_workbuddy_window()
    if wb:
        pid = wt.DWORD(0)
        _GetWindowThreadProcessId(wb, ctypes.byref(pid))
        if pid.value:
            p = process_image_path(pid.value)
            if p and os.path.exists(p):
                _WB_EXE[0] = p
                return p
    return None


def bundled_root():
    """Package root embedded in the exe (_MEIPASS/wb-pkg) or next to the script (dev)."""
    meipass = getattr(sys, "_MEIPASS", None)
    cands = []
    if meipass:
        cands.append(os.path.join(meipass, "wb-pkg"))
    here = os.path.dirname(os.path.abspath(sys.executable if getattr(sys, "frozen", False) else __file__))
    cands += [os.path.join(here, "wb-pkg"), os.path.join(here, "..", ".."), os.path.join(here, ".."), here]
    for c in cands:
        c = os.path.abspath(c)
        if os.path.exists(os.path.join(c, "lib", "paths.js")) and os.path.exists(os.path.join(c, "lib", "core.js")):
            return c
    return None


def bundled_node_source():
    """Bundled node runtime inside _MEIPASS (node.bin avoids AV zeroing extracted .exe)."""
    meipass = getattr(sys, "_MEIPASS", None)
    if not meipass:
        return None
    for n in ("node.bin", "node.exe"):
        p = os.path.join(meipass, "wb-pkg", n)
        try:
            if os.path.exists(p) and os.path.getsize(p) > 1024 * 1024:
                return p
        except OSError:
            pass
    return None


def materialize_node(src):
    """Copy the bundled node runtime to <data>/bin/node.exe and return that path.

    Executables extracted into PyInstaller's _MEIPASS are often zeroed/locked by
    endpoint security (observed: 火绒 hipsdaemon zeroing node.exe in %TEMP%\\_MEI*),
    so the runtime is shipped as node.bin and materialized by us.
    """
    if not src:
        return None
    dst = os.path.join(BIN_DIR, "node.exe")
    try:
        need = not (os.path.exists(dst) and os.path.getsize(dst) == os.path.getsize(src))
        if need:
            os.makedirs(BIN_DIR, exist_ok=True)
            tmp = dst + ".tmp"
            shutil.copyfile(src, tmp)
            os.replace(tmp, dst)
        if os.path.getsize(dst) == os.path.getsize(src):
            return dst
    except Exception as e:
        log("materialize node failed: %r" % (e,))
    return None


def find_node():
    if _NODE_CACHE[1]:
        return _NODE_CACHE[0]
    cands = []
    # 1) bundled node runtime inside the exe (materialized to <data>/bin/node.exe)
    dst = materialize_node(bundled_node_source())
    if dst:
        cands.append(dst)
    here = os.path.dirname(os.path.abspath(sys.executable if getattr(sys, "frozen", False) else __file__))
    cands += [os.path.join(here, "node.exe"), os.path.join(here, "wb-pkg", "node.exe")]
    # 2) WorkBuddy managed node, 3) system node
    vers = glob.glob(os.path.join(CONFIG_ROOT, "binaries", "node", "versions", "*", "node.exe"))
    vers.sort(key=lambda p: [int(x) for x in re.findall(r"\d+", os.path.basename(os.path.dirname(p)))[:3]] or [0])
    cands += list(reversed(vers))
    w = shutil.which("node")
    if w:
        cands.append(w)
    cands.append(r"C:\Program Files\nodejs\node.exe")
    cands.append(r"C:\Program Files (x86)\nodejs\node.exe")
    la = os.environ.get("LOCALAPPDATA", "")
    if la:
        cands.append(os.path.join(la, "Programs", "nodejs", "node.exe"))
    node = None
    for c in cands:
        if c and os.path.exists(c):
            node = c
            break
    _NODE_CACHE[0] = node
    _NODE_CACHE[1] = True
    return node


def find_pkg_root():
    if _PKG_CACHE[1]:
        return _PKG_CACHE[0]
    cands = [os.path.join(CONFIG_ROOT, "skills", "wb-purge")]
    br = bundled_root()
    if br:
        cands.append(br)
    here = os.path.dirname(os.path.abspath(sys.executable if getattr(sys, "frozen", False) else __file__))
    cands += [os.path.join(here, "..", ".."), os.path.join(here, ".."), here]
    found = None
    for c in cands:
        c = os.path.abspath(c)
        if os.path.exists(os.path.join(c, "lib", "paths.js")) and os.path.exists(os.path.join(c, "lib", "core.js")):
            found = c
            break
    _PKG_CACHE[0] = found
    _PKG_CACHE[1] = True
    return found


def wb_node_env():
    """Env for node helpers: point them at this config dir and the WorkBuddy install."""
    env = os.environ.copy()
    for k in ("NODE_OPTIONS", "NODE_EXTRA_CA_CERTS", "ELECTRON_RUN_AS_NODE"):
        env.pop(k, None)
    env["WORKBUDDY_CONFIG_DIR"] = CONFIG_ROOT
    env["WB_PURGE_CONFIG_DIR"] = CONFIG_ROOT
    exe = workbuddy_exe()
    if exe:
        vdir = os.path.dirname(exe)
        res = os.path.join(vdir, "resources")
        if os.path.isdir(res):
            env["WORKBUDDY_RESOURCES_PATH"] = res
        env["WORKBUDDY_APP_VERSION"] = os.path.basename(vdir)
        env["WORKBUDDY_APP_PATH"] = exe
    env["WORKBUDDY_LOCALE"] = os.environ.get("WORKBUDDY_LOCALE") or "zh-CN"
    env["WORKBUDDY_PRODUCT_NAME"] = "WorkBuddy AI"
    return env


def seed_rules_state():
    """Fresh machine: make the enabled rule set identical to the packaged default."""
    try:
        st = os.path.join(WB_DIR, "rules", "state.json")
        if os.path.exists(st):
            return
        pkg = bundled_root() or find_pkg_root()
        src = os.path.join(pkg, "assets", "rules-state.json") if pkg else ""
        os.makedirs(os.path.dirname(st), exist_ok=True)
        if src and os.path.exists(src):
            shutil.copy2(src, st)
        else:
            with open(st, "w", encoding="utf-8") as f:
                f.write('{\n  "enabled": [\n    "net-scope",\n    "deliver-first"\n  ]\n}\n')
    except Exception as e:
        log("seed rules state failed: %r" % (e,))


def run_wb_cli(args, timeout=180):
    """Run the bundled wb-purge CLI (bin/wb-purge.js) with the bundled node.exe."""
    node = find_node()
    if not node:
        return 1, "", "未找到 node.exe"
    pkg = bundled_root() or find_pkg_root()
    if not pkg:
        return 1, "", "未找到 wb-purge 包"
    cli = os.path.join(pkg, "bin", "wb-purge.js")
    if not os.path.exists(cli):
        return 1, "", "未找到 %s" % cli
    try:
        r = subprocess.run(
            [node, "--no-warnings", cli] + list(args),
            capture_output=True, text=True, encoding="utf-8", errors="replace",
            creationflags=CREATE_NO_WINDOW, timeout=timeout, env=wb_node_env(), cwd=WB_DIR,
        )
        return r.returncode, (r.stdout or ""), (r.stderr or "")
    except Exception:
        import traceback
        return 1, "", traceback.format_exc()


def ensure_dock_api():
    try:
        os.makedirs(WB_DIR, exist_ok=True)
        cur = None
        if os.path.exists(DOCK_API_FILE):
            with open(DOCK_API_FILE, "r", encoding="utf-8") as f:
                cur = f.read()
        if cur != DOCK_API_JS:
            with open(DOCK_API_FILE, "w", encoding="utf-8", newline="\n") as f:
                f.write(DOCK_API_JS)
    except Exception as e:
        log("write dock api failed: %r" % (e,))


def node_api(cmd, payload):
    node = find_node()
    if not node:
        return {"error": "未找到 node.exe（系统 Node 或 WorkBuddy 自带 Node 均可）"}
    pkg = find_pkg_root()
    if not pkg:
        return {"error": "未找到 wb-purge 包（先运行 wb-purge install）"}
    ensure_dock_api()
    env = wb_node_env()
    try:
        r = subprocess.run(
            [node, "--no-warnings", DOCK_API_FILE, pkg, cmd],
            input=json.dumps(payload or {}, ensure_ascii=False),
            capture_output=True, text=True, encoding="utf-8", errors="replace",
            creationflags=CREATE_NO_WINDOW, timeout=90, env=env, cwd=WB_DIR,
        )
    except Exception as e:
        log("node_api %s failed: %r" % (cmd, e))
        return {"error": "node 调用失败: %s" % (e,)}
    out = (r.stdout or "").strip()
    if not out:
        lines = [x for x in (r.stderr or "").strip().splitlines() if x.strip()]
        return {"error": "node 无输出 (exit %s): %s" % (r.returncode, " | ".join(lines[-3:]) if lines else "-")}
    try:
        data = json.loads(out)
        if isinstance(data, dict):
            return data
        return {"error": "node 返回非对象: %s" % out[:120]}
    except Exception:
        return {"error": "node 输出无法解析: %s" % out[:200]}


def find_edge():
    cands = []
    for base in (
        os.environ.get("ProgramFiles(x86)") or r"C:\Program Files (x86)",
        os.environ.get("ProgramFiles") or r"C:\Program Files",
        os.environ.get("LOCALAPPDATA") or "",
    ):
        if not base:
            continue
        for prod in ("Edge", "Chrome"):
            root = os.path.join(base, "Microsoft" if prod == "Edge" else "Google", prod, "Application")
            if not os.path.isdir(root):
                continue
            exe = os.path.join(root, "msedge.exe" if prod == "Edge" else "chrome.exe")
            if os.path.exists(exe):
                cands.append(exe)
            dirs = [d for d in os.listdir(root) if re.match(r"^\d+\.", d)]
            dirs.sort(key=lambda d: [int(x) for x in re.findall(r"\d+", d)[:4]], reverse=True)
            for d in dirs:
                p = os.path.join(root, d, "msedge.exe" if prod == "Edge" else "chrome.exe")
                if os.path.exists(p):
                    cands.insert(0, p)
                    break
    for c in cands:
        if os.path.exists(c):
            return c
    return None


def find_edge_window(title=EDGE_WINDOW_TITLE):
    found = []

    def cb(h, lparam):
        try:
            cls = ctypes.create_unicode_buffer(64)
            _GetClassNameW(h, cls, 64)
            if not cls.value.startswith("Chrome_WidgetWin"):
                return True
            t = ctypes.create_unicode_buffer(256)
            _GetWindowTextW(h, t, 256)
            if t.value == title:
                found.append(h)
        except Exception:
            pass
        return True

    _EnumWindows(WNDENUMPROC(cb), 0)
    return found[0] if found else 0


def close_stale_edge():
    """Close any leftover Edge/Chrome app window from this app or the legacy wb-purge name."""
    for title in (EDGE_WINDOW_TITLE, LEGACY_EDGE_WINDOW_TITLE):
        for _ in range(4):
            h = find_edge_window(title)
            if not h:
                break
            pid = wt.DWORD(0)
            _GetWindowThreadProcessId(h, ctypes.byref(pid))
            try:
                _PostMessageW(h, 0x0010, 0, 0)  # WM_CLOSE
            except Exception:
                pass
            time.sleep(0.15)
            if pid.value:
                subprocess.run(
                    ["taskkill", "/F", "/T", "/PID", str(pid.value)],
                    capture_output=True, text=True, encoding="mbcs", errors="replace", creationflags=CREATE_NO_WINDOW,
                )
            time.sleep(0.2)
    return


class DockBridge:
    """Local HTTP bridge between the embedded dock page and the wb-purge node libs."""

    def __init__(self, dock=None):
        self.token = secrets.token_hex(16)
        self.dock = dock
        self.httpd = None
        self.port = 0
        self.thread = None

    @property
    def url(self):
        return "http://127.0.0.1:%d/?t=%s" % (self.port, self.token)

    def start(self):
        if self.httpd is not None:
            return
        bridge = self

        class Handler(BaseHTTPRequestHandler):
            protocol_version = "HTTP/1.1"

            def log_message(self, *a):
                pass

            def handle(self):
                try:
                    BaseHTTPRequestHandler.handle(self)
                except (ConnectionResetError, ConnectionAbortedError, BrokenPipeError, TimeoutError, OSError):
                    pass

            def _send(self, code, body, ctype="application/json; charset=utf-8"):
                if isinstance(body, str):
                    body = body.encode("utf-8")
                try:
                    self.send_response(code)
                    self.send_header("Content-Type", ctype)
                    self.send_header("Content-Length", str(len(body)))
                    self.send_header("Cache-Control", "no-store")
                    self.end_headers()
                    self.wfile.write(body)
                except Exception:
                    pass

            def _json(self, obj, code=200):
                self._send(code, json.dumps(obj, ensure_ascii=False))

            def _check(self):
                q = parse_qs(urlparse(self.path).query)
                tok = (q.get("t") or [""])[0]
                return bool(tok) and hmac.compare_digest(tok, bridge.token)

            def do_GET(self):
                p = urlparse(self.path).path
                if p in ("/", "/index.html"):
                    self._send(200, DOCK_HTML, "text/html; charset=utf-8")
                    return
                if p == "/api/state":
                    if not self._check():
                        self._json({"error": "forbidden"}, 403)
                        return
                    self._json(node_api("state", {}))
                    return
                if p == "/favicon.ico":
                    self._send(204, b"", "image/x-icon")
                    return
                self._json({"error": "not found"}, 404)

            def do_POST(self):
                p = urlparse(self.path).path
                try:
                    n = int(self.headers.get("Content-Length", "0") or 0)
                except Exception:
                    n = 0
                raw = self.rfile.read(n) if n > 0 else b""
                try:
                    body = json.loads(raw.decode("utf-8", "replace") or "{}")
                    if not isinstance(body, dict):
                        body = {}
                except Exception:
                    body = {}
                if not self._check():
                    self._json({"error": "forbidden"}, 403)
                    return
                if p == "/api/action":
                    name = str(body.get("name") or "")
                    payload = {k: v for k, v in body.items() if k != "name" and k != "t"}
                    self._json(node_api(name, payload))
                    return
                if p == "/api/dock":
                    if bridge.dock is not None:
                        bridge.dock.post_event(body)
                    self._json({"ok": True})
                    return
                if p == "/api/state":
                    self._json(node_api("state", {}))
                    return
                self._json({"error": "not found"}, 404)

        self.httpd = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.httpd.daemon_threads = True
        self.port = self.httpd.server_address[1]
        self.thread = threading.Thread(target=self.httpd.serve_forever, kwargs={"poll_interval": 0.2}, daemon=True)
        self.thread.start()
        log("dock bridge on 127.0.0.1:%d" % self.port)

    def stop(self):
        if self.httpd is not None:
            try:
                self.httpd.shutdown()
                self.httpd.server_close()
            except Exception:
                pass
            self.httpd = None


class DockWindow:
    """Win32 host window that owns the Edge --app window as a real child (WS_CHILD).

    The host is a frameless popup owned by the WorkBuddy main window, positioned
    inside the WorkBuddy window rect (right-side dock by default), draggable by
    its HTML header (44px) and clamped so it never leaves the WorkBuddy window.
    """

    def __init__(self, bridge):
        self.bridge = bridge
        self.hwnd = 0
        self.edge = 0
        self.edge_pid = 0
        self.edge_proc = None
        self.started = False
        self.visible = False
        self._owner = 0
        self._topmost = False
        self.pos = None
        self.frame_w = 16
        self.frame_h = 39
        self.inset_x = 8
        self.inset_y = 31
        self._edge_x = -8
        self._edge_y = -31
        self._size = (DOCK_W, 700)
        self._last_geom = None
        self._wb_size = None
        self._pending = False
        self._pending_deadline = 0.0
        self._events = []
        self._lock = threading.Lock()
        self._drag_thread = None
        self._drag_stop = threading.Event()
        self._dock_dragging = False
        self._wndproc_ref = None
        self._metrics = None
        self._pending_since = 0.0

    # ---- events from the bridge thread ---------------------------------
    def post_event(self, ev):
        if not isinstance(ev, dict):
            return
        with self._lock:
            self._events.append(ev)
        h = self.hwnd
        if h:
            try:
                _PostMessageW(h, WM_APP_DOCK, 0, 0)
            except Exception:
                pass

    def handle_events(self):
        while True:
            with self._lock:
                if not self._events:
                    break
                ev = self._events.pop(0)
            try:
                act = str(ev.get("action") or "")
                if act == "hide":
                    self.hide()
                elif act == "dragstart":
                    self.start_drag()
                elif act == "dragend":
                    self.stop_drag()
                elif act == "metrics":
                    self._on_metrics(ev)
                elif act == "sync":
                    wb = find_workbuddy_window()
                    if wb and self.visible:
                        self.apply_geometry(wb, force=True)
            except Exception as e:
                log("dock event %r failed: %r" % (ev, e))

    def _on_metrics(self, ev):
        if self._metrics or self.started:
            return
        try:
            fw = int(ev.get("outerW", 0)) - int(ev.get("innerW", 0))
            fh = int(ev.get("outerH", 0)) - int(ev.get("innerH", 0))
            dpr = float(ev.get("dpr") or 1)
        except Exception:
            fw, fh, dpr = 0, 0, 1
        if 8 <= fw <= 160 and 16 <= fh <= 260 and fh > fw:
            if dpr <= 0:
                dpr = 1.0
            self._metrics = (fw, fh, dpr)
            log("dock: metrics frame=%dx%d dpr=%s" % (fw, fh, dpr))

    # ---- wndproc --------------------------------------------------------
    def wndproc(self, hwnd, msg, wparam, lparam):
        if msg == WM_APP_DOCK:
            self.handle_events()
            return 0
        if msg == 0x0002:  # WM_DESTROY
            return 0
        return _DefWindowProcW(hwnd, msg, wparam, lparam)

    # ---- lifecycle ------------------------------------------------------
    def toggle(self, wb):
        if not wb:
            return
        if self.started and self.hwnd and not _IsWindow(self.hwnd):
            self._reset()
        if not self.started:
            if not self._pending:
                self.request_open(wb)
            return
        if self.visible:
            self.hide()
        else:
            self.show(wb)

    def request_open(self, wb):
        if self._pending:
            return
        if not wb:
            wb = find_workbuddy_window()
        if not wb:
            return
        try:
            self.bridge.start()
        except Exception as e:
            self._fail("启动本地服务失败: %r" % (e,))
            return
        edge = find_edge()
        if not edge:
            self._fail("未找到 Microsoft Edge / Chrome，无法内嵌面板。")
            return
        self._metrics = None
        ensure_dock_api()
        close_stale_edge()
        try:
            os.makedirs(EDGE_PROFILE, exist_ok=True)
        except Exception:
            pass
        url = self.bridge.url
        x, y, w, h = self.dock_rect(wb)
        args = [
            edge,
            "--app=" + url,
            "--user-data-dir=" + EDGE_PROFILE,
            "--window-size=%d,%d" % (w, h),
            "--window-position=%d,%d" % (x, y),
            "--no-first-run",
            "--no-default-browser-check",
            "--disable-features=msEdgeSidebarV2,msEdgeUndoCloseWindow",
            "--disable-extensions",
            "--disable-sync",
            "--no-service-autorun",
            "--disable-background-networking",
            "--disable-component-update",
        ]
        try:
            self.edge_proc = subprocess.Popen(
                args,
                creationflags=DETACHED_PROCESS | CREATE_NEW_PROCESS_GROUP,
                close_fds=True,
                cwd=WB_DIR,
            )
        except Exception as e:
            self._fail("启动 Edge 失败: %r" % (e,))
            return
        self._pending = True
        self._pending_since = time.time()
        self._pending_deadline = self._pending_since + EDGE_START_TIMEOUT
        log("dock: launching renderer pid=%s exe=%s" % (getattr(self.edge_proc, "pid", "?"), edge))

    def _fail(self, msg):
        log("dock: " + msg)
        self._pending = False
        try:
            _MessageBoxW(None, msg, APP_NAME, MB_OK | MB_ICONWARNING | MB_TOPMOST)
        except Exception:
            pass

    def _reset(self):
        pid = self.edge_pid
        self.edge = 0
        self.hwnd = 0
        self.edge_pid = 0
        self.started = False
        self.visible = False
        self._pending = False
        self.pos = None
        self._last_geom = None
        self._wb_size = None
        self._owner = 0
        self._topmost = False
        self._metrics = None
        self.stop_drag()
        if pid:
            try:
                subprocess.run(
                    ["taskkill", "/F", "/T", "/PID", str(pid)],
                    capture_output=True, text=True, encoding="mbcs", errors="replace", creationflags=CREATE_NO_WINDOW,
                )
            except Exception:
                pass

    def attach(self, eh, wb):
        if not wb:
            wb = find_workbuddy_window()
        if not wb:
            return
        # The renderer is a Chromium "custom frame" window: its HWND client rect
        # equals the window rect (WM_NCCALCSIZE -> 0) and the web viewport is
        # inset by Chromium's own frame (reported by the page as outer-inner).
        m = self._metrics
        if m:
            fw_css, fh_css, dpr = m
            fw = max(0, int(round(fw_css * dpr)))
            fh = max(0, int(round(fh_css * dpr)))
            ix = fw // 2
            iy = fh - ix
            if not (8 <= fw <= 200 and 16 <= fh <= 320):
                fw, fh, ix, iy = 16, 39, 8, 31
        else:
            fw, fh, ix, iy = 16, 39, 8, 31
        self.frame_w, self.frame_h = fw, fh
        self.inset_x, self.inset_y = ix, iy
        self._edge_x, self._edge_y = -ix, -iy
        self.edge = eh
        pid = wt.DWORD(0)
        _GetWindowThreadProcessId(eh, ctypes.byref(pid))
        self.edge_pid = pid.value

        # host window
        hinst = _GetModuleHandleW(None)
        proc = WNDPROC(self.wndproc)
        self._wndproc_ref = proc
        wc = WNDCLASSEXW()
        wc.cbSize = ctypes.sizeof(WNDCLASSEXW)
        wc.style = 0x0003  # CS_HREDRAW | CS_VREDRAW
        wc.lpfnWndProc = proc
        wc.cbClsExtra = 0
        wc.cbWndExtra = 0
        wc.hInstance = hinst
        wc.hIcon = None
        wc.hCursor = _LoadCursorW(None, ctypes.cast(32512, wt.LPCWSTR))
        wc.hbrBackground = _CreateSolidBrush(DOCK_BG_COLOR)
        wc.lpszMenuName = None
        wc.lpszClassName = DOCK_CLASS
        wc.hIconSm = None
        if not _RegisterClassExW(ctypes.byref(wc)):
            err = _GetLastError()
            if err != 1410:  # ERROR_CLASS_ALREADY_EXISTS
                log("dock RegisterClassExW failed: %d" % err)
        x, y, w, h = self.dock_rect(wb)
        self.hwnd = _CreateWindowExW(
            0x00000080,  # WS_EX_TOOLWINDOW
            DOCK_CLASS, DOCK_TITLE,
            0x80000000 | 0x02000000,  # WS_POPUP | WS_CLIPCHILDREN
            x, y, w, h, None, None, hinst, None,
        )
        if not self.hwnd:
            log("dock CreateWindowExW failed: %d" % _GetLastError())
            self._reset()
            return
        self._owner = 0
        self.set_owner(wb)

        # reparent the renderer into the host as a borderless child
        _SetParent(eh, self.hwnd)
        style = _GetWindowLongPtrW(eh, -16)
        new_style = (style & ~0x00C00000 & ~0x00040000 & ~0x00020000 & ~0x00010000 & ~0x00080000 & ~0x80000000) | 0x40000000 | 0x10000000
        _SetWindowLongPtrW(eh, -16, new_style)
        ex = _GetWindowLongPtrW(eh, -20)
        _SetWindowLongPtrW(eh, -20, (ex & ~0x00040000) | 0x00000080)  # drop APPWINDOW, add TOOLWINDOW

        self.started = True
        self.visible = True
        self._last_geom = None
        self.apply_geometry(wb, force=True)
        _ShowWindow(eh, SW_SHOWNA)
        log("dock: attached edge hwnd=%s pid=%s frame=%dx%d inset=%d,%d host=%s" % (eh, self.edge_pid, fw, fh, ix, iy, self.hwnd))

    def set_owner(self, wb):
        if not self.hwnd:
            return
        if self._owner == wb:
            return
        self._owner = wb
        try:
            _SetWindowLongPtrW(self.hwnd, -8, wb)  # GWLP_HWNDPARENT = owner (top-level window)
        except Exception as e:
            log("set owner failed: %r" % (e,))
        try:
            ok = _GetWindow(self.hwnd, 4) == wb  # GW_OWNER
        except Exception:
            ok = False
        self._topmost = not ok
        if not ok:
            log("dock owner not applied; falling back to topmost")

    def dock_rect(self, wb):
        r = RECT()
        if not _GetWindowRect(wb, ctypes.byref(r)):
            return 0, 0, DOCK_W, 700
        wbw, wbh = r.right - r.left, r.bottom - r.top
        w = min(DOCK_W, max(200, wbw - 2 * DOCK_MARGIN))
        h = max(160, wbh - 2 * DOCK_MARGIN)
        if self.pos is None:
            x = r.right - w - DOCK_MARGIN
            y = r.top + DOCK_MARGIN
        else:
            x, y = self.pos
        max_x = max(r.left, r.right - w)
        max_y = max(r.top, r.bottom - h)
        x = min(max(x, r.left), max_x)
        y = min(max(y, r.top), max_y)
        if self.pos is not None and (x, y) != self.pos:
            self.pos = (x, y)
        return x, y, w, h

    def apply_geometry(self, wb, force=False):
        if not (self.hwnd and _IsWindow(self.hwnd) and wb):
            return
        wr = RECT()
        if not _GetWindowRect(wb, ctypes.byref(wr)):
            return
        wbsize = (wr.right - wr.left, wr.bottom - wr.top)
        x, y, w, h = self.dock_rect(wb)
        key = (x, y, w, h)
        if not force and key == self._last_geom:
            self._wb_size = wbsize
            return
        if not force and not self._topmost and not self._dock_dragging and self._wb_size == wbsize:
            # owner 只是移动、尺寸没变：由 fast path shift() 跟随，不重复 SetWindowPos
            # （否则拖动 WorkBuddy 窗口时面板一跳一跳还闪）。
            self._last_geom = key
            return
        self._wb_size = wbsize
        self._last_geom = key
        self._size = (w, h)
        flags = SWP_NOACTIVATE | (0x0040 if self.visible else 0)  # SWP_SHOWWINDOW
        if self._topmost:
            _SetWindowPos(self.hwnd, HWND_TOPMOST, x, y, w, h, flags)
        else:
            _SetWindowPos(self.hwnd, None, x, y, w, h, flags)
        self.layout_edge(w, h)

    def shift(self, dx, dy):
        """Translate the dock with the owner (fast path); skip if Windows already moved it."""
        if not (self.started and self.visible and self.hwnd and _IsWindow(self.hwnd)):
            return
        if not (dx or dy):
            return
        if self._last_geom:
            old = self._last_geom
            tx, ty = old[0] + dx, old[1] + dy
            self._last_geom = (tx, ty, old[2], old[3])
            hr = RECT()
            if _GetWindowRect(self.hwnd, ctypes.byref(hr)):
                if (hr.left, hr.top) != (tx, ty):
                    _SetWindowPos(self.hwnd, None, tx, ty, 0, 0, SWP_NOSIZE | SWP_NOACTIVATE | SWP_NOZORDER)
        if self.pos is not None:
            self.pos = (self.pos[0] + dx, self.pos[1] + dy)

    def layout_edge(self, w, h):
        if not (self.edge and _IsWindow(self.edge)):
            return
        _SetWindowPos(
            self.edge, None,
            self._edge_x, self._edge_y,
            w + self.frame_w, h + self.frame_h,
            SWP_NOZORDER | SWP_NOACTIVATE | 0x0040,
        )

    def show(self, wb):
        if not self.started or not self.hwnd or not _IsWindow(self.hwnd):
            self._reset()
            self.request_open(wb)
            return
        self.visible = True
        self._last_geom = None
        self.apply_geometry(wb, force=True)
        _ShowWindow(self.hwnd, SW_SHOWNA)
        if self.edge and _IsWindow(self.edge):
            _ShowWindow(self.edge, SW_SHOWNA)

    def hide(self):
        self.stop_drag()
        if self.hwnd and _IsWindow(self.hwnd):
            _ShowWindow(self.hwnd, SW_HIDE)
        self.visible = False

    def sync(self, wb):
        try:
            self.handle_events()
        except Exception as e:
            log("dock events failed: %r" % (e,))
        if self._pending:
            if time.time() > self._pending_deadline:
                self._pending = False
                self._fail("内嵌面板启动超时（Edge 未在 %d 秒内就绪）。" % int(EDGE_START_TIMEOUT))
                return
            eh = find_edge_window()
            if eh and wb and (self._metrics or time.time() > self._pending_since + 12.0):
                self._pending = False
                self.attach(eh, wb)
            return
        if not self.started:
            return
        if (self.hwnd and not _IsWindow(self.hwnd)) or (self.edge and not _IsWindow(self.edge)):
            self._reset()
            return
        if not (self.hwnd and self.edge and wb):
            return
        if wb != self._owner:
            self.set_owner(wb)
        if self.visible:
            self.apply_geometry(wb)

    def shutdown(self):
        self.stop_drag()
        self._pending = False
        try:
            self.bridge.stop()
        except Exception:
            pass
        pid = self.edge_pid
        eh = self.edge
        if eh and _IsWindow(eh):
            try:
                _PostMessageW(eh, 0x0010, 0, 0)  # WM_CLOSE
            except Exception:
                pass
            time.sleep(0.25)
        if pid:
            try:
                subprocess.run(
                    ["taskkill", "/F", "/T", "/PID", str(pid)],
                    capture_output=True, text=True, encoding="mbcs", errors="replace", creationflags=CREATE_NO_WINDOW,
                )
            except Exception:
                pass
        if self.hwnd and _IsWindow(self.hwnd):
            try:
                _DestroyWindow(self.hwnd)
            except Exception:
                pass
        self.hwnd = 0
        self.edge = 0
        self.edge_pid = 0
        self.started = False
        self.visible = False

    # ---- drag (header) --------------------------------------------------
    def start_drag(self):
        self.stop_drag()
        if self._drag_thread and self._drag_thread.is_alive():
            self._drag_thread.join(timeout=0.4)
        if not (self.hwnd and _IsWindow(self.hwnd)):
            return
        pt = POINT()
        _GetCursorPos(ctypes.byref(pt))
        hr = RECT()
        _GetWindowRect(self.hwnd, ctypes.byref(hr))
        grab = (pt.x - hr.left, pt.y - hr.top)
        log("dock dragstart cursor=%s,%s host=%s,%s grab=%s pos=%r" % (pt.x, pt.y, hr.left, hr.top, grab, self.pos))
        self._drag_stop = threading.Event()
        self._dock_dragging = True
        t = threading.Thread(target=self._drag_loop, args=(grab, self._drag_stop), daemon=True)
        self._drag_thread = t
        t.start()

    def stop_drag(self):
        self._dock_dragging = False
        try:
            self._drag_stop.set()
        except Exception:
            pass

    def _drag_loop(self, grab, stop):
        t0 = time.time()
        try:
            while not stop.is_set() and time.time() - t0 < 120:
                if not (_GetAsyncKeyState(0x01) & 0x8000):
                    break
                pt = POINT()
                _GetCursorPos(ctypes.byref(pt))
                wb = self._owner if (self._owner and _IsWindow(self._owner)) else find_workbuddy_window()
                if not wb:
                    break
                r = RECT()
                if not _GetWindowRect(wb, ctypes.byref(r)):
                    break
                w, h = self._size
                max_x = max(r.left, r.right - w)
                max_y = max(r.top, r.bottom - h)
                nx = min(max(pt.x - grab[0], r.left), max_x)
                ny = min(max(pt.y - grab[1], r.top), max_y)
                if self.pos != (nx, ny):
                    self.pos = (nx, ny)
                    self.post_event({"action": "sync"})
                time.sleep(0.012)
        finally:
            self._dock_dragging = False


class BallApp:
    def __init__(self):
        self.hwnd = None
        self.wb_hwnd = 0
        self.visible = False
        self.pos = None
        self._owned = 0
        self._fg_bad_since = 0.0
        self._wb_rect = None
        self._ball_rect = None
        self._last_slow = 0.0
        self.dragging = False
        self.drag_off = (0, 0)
        self.drag_start = (0, 0)
        self.moved = False
        self.final_dc = None
        self.final_bmp = None
        self._wndproc_ref = None
        self.bridge = DockBridge()
        self.dock = DockWindow(self.bridge)
        self.bridge.dock = self.dock

    # ---- actions -------------------------------------------------------
    def move(self, x, y):
        if self.pos == (x, y):
            return
        _SetWindowPos(self.hwnd, None, x, y, 0, 0, SWP_NOSIZE | SWP_NOACTIVATE | SWP_NOZORDER)
        self.pos = (x, y)
        self._ball_rect = (x, y)

    def show(self, x, y):
        _SetWindowPos(self.hwnd, None, x, y, 0, 0, SWP_NOSIZE | SWP_NOACTIVATE | SWP_NOZORDER)
        _ShowWindow(self.hwnd, SW_SHOWNA)
        self.visible = True
        self.pos = (x, y)
        self._ball_rect = (x, y)

    def hide(self):
        if self.visible:
            _ShowWindow(self.hwnd, SW_HIDE)
            self.visible = False

    def open_panel(self):
        try:
            wb = self.wb_hwnd if (self.wb_hwnd and _IsWindow(self.wb_hwnd)) else find_workbuddy_window()
            if not wb:
                return
            self.dock.toggle(wb)
        except Exception as e:
            log("open panel failed: %r" % (e,))

    def _fg_ok(self, wb):
        """WorkBuddy（或本程序的球/面板）在前台时才显示球；别的窗口盖住 WorkBuddy 时球跟着藏。"""
        fg = _GetForegroundWindow()
        if not fg:
            return True  # 拖动窗口/切换瞬间可能为 0，不要因此闪烁
        if fg == wb:
            return True
        try:
            if _GetWindow(fg, 4) == wb:  # GW_OWNER
                return True
        except Exception:
            pass
        # 内嵌面板的 Edge 渲染器是 dock 宿主（owned by WorkBuddy）的 child，
        # 它在前台时仍属于 WorkBuddy 这一侧，不能因此把球藏掉（否则点面板/拖动时球乱闪）。
        try:
            dh = self.dock.hwnd
            if dh:
                if fg == dh or _GetAncestor(fg, 2) == dh:  # GA_ROOT
                    return True
        except Exception:
            pass
        pid = wt.DWORD(0)
        _GetWindowThreadProcessId(fg, ctypes.byref(pid))
        if not pid.value:
            return True
        if pid.value == os.getpid():
            return True
        try:
            if self.dock.edge_pid and pid.value == self.dock.edge_pid and self.dock.visible:
                return True
        except Exception:
            pass
        try:
            return bool(is_workbuddy_pid(pid.value))
        except Exception:
            return False

    def tick(self):
        now = time.time()
        # ---- fast path (~60Hz): 跟随 WorkBuddy 窗口移动，球和面板一起平移 ----
        # 原生拖动时 owned window 会自己跟；程序化 SetWindowPos 移动 owner 时不会，
        # 所以这里按 owner 位移同步，已跟上的就不重复移动（避免双倍位移）。
        wb_fast = self.wb_hwnd if (self.wb_hwnd and _IsWindow(self.wb_hwnd)) else 0
        if wb_fast:
            r = RECT()
            if _GetWindowRect(wb_fast, ctypes.byref(r)):
                cur = (r.left, r.top, r.right, r.bottom)
                if self._wb_rect and cur != self._wb_rect:
                    dx = cur[0] - self._wb_rect[0]
                    dy = cur[1] - self._wb_rect[1]
                    if dx or dy:
                        if self.visible and self._ball_rect:
                            tx, ty = self._ball_rect[0] + dx, self._ball_rect[1] + dy
                            cr = RECT()
                            _GetWindowRect(self.hwnd, ctypes.byref(cr))
                            if (cr.left, cr.top) != (tx, ty):
                                _SetWindowPos(self.hwnd, None, tx, ty, 0, 0, SWP_NOSIZE | SWP_NOACTIVATE | SWP_NOZORDER)
                            self._ball_rect = (tx, ty)
                            self.pos = (tx, ty)
                        try:
                            self.dock.shift(dx, dy)
                        except Exception as e:
                            log("dock shift failed: %r" % (e,))
                self._wb_rect = cur
        if now - self._last_slow < SLOW_TICK_S:
            return
        self._last_slow = now
        # ---- slow path (4Hz): owner 查找 / 前台校验 / 面板同步 / 边界钳制 ----
        wb = find_workbuddy_window()
        self.wb_hwnd = wb or 0
        try:
            self.dock.sync(wb or 0)
        except Exception as e:
            log("dock sync failed: %r" % (e,))
        if not wb:
            self.hide()
            return
        # 设为 WorkBuddy 的 owned window：别的窗口盖住 WorkBuddy 时球一起被盖住
        if self._owned != wb:
            try:
                _SetWindowLongPtrW(self.hwnd, -8, wb)  # GWLP_HWNDPARENT = owner
                self._owned = wb
                self._wb_rect = None
            except Exception as e:
                log("ball set owner failed: %r" % (e,))
        r = RECT()
        if not _GetWindowRect(wb, ctypes.byref(r)):
            self.hide()
            return
        self._wb_rect = (r.left, r.top, r.right, r.bottom)
        # 鼠标按下期间（拖 WorkBuddy 窗口、拖球、划选文字）不隐藏、不重排：
        # 球由 fast path 跟随 owner 平滑移动，避免拖动时隐藏/恢复造成乱闪。
        lbutton = bool(_GetAsyncKeyState(0x01) & 0x8000)
        if lbutton:
            self._fg_bad_since = 0.0
        else:
            fg_ok = self._fg_ok(wb)
            if fg_ok:
                self._fg_bad_since = 0.0
            else:
                if not self._fg_bad_since:
                    self._fg_bad_since = time.time()
                # 450ms 宽限期：前台切换/窗口移动中的抖动不会让球闪一下
                if time.time() - self._fg_bad_since < 0.45:
                    fg_ok = True
            if not fg_ok:
                self.hide()
                return
        if not self.visible:
            if self.pos is not None:
                x, y = clamp_xy(self.pos[0], self.pos[1], r)
            else:
                x, y = clamp_xy(r.right - BALL_SIZE - 24, r.bottom - BALL_SIZE - 24, r)
            self.show(x, y)
            return
        cr = RECT()
        if _GetWindowRect(self.hwnd, ctypes.byref(cr)):
            # 记录当前实际位置（owner 自动跟随会改变绝对坐标），隐藏后再显示回到同一处
            self._ball_rect = (cr.left, cr.top)
            if self.pos != (cr.left, cr.top):
                self.pos = (cr.left, cr.top)
            if lbutton:
                return
            nx, ny = clamp_xy(cr.left, cr.top, r)
            if (nx, ny) != (cr.left, cr.top):
                self.move(nx, ny)

    # ---- message handling ---------------------------------------------
    def wndproc(self, hwnd, msg, wparam, lparam):
        if msg == WM_APP_DOCK:
            try:
                self.dock.handle_events()
            except Exception as e:
                log("dock events failed: %r" % (e,))
            return 0
        if msg == 0x0113:  # WM_TIMER
            if wparam == TIMER_ID:
                self.tick()
            return 0
        if msg == 0x0201:  # WM_LBUTTONDOWN
            pt = POINT()
            _GetCursorPos(ctypes.byref(pt))
            cr = RECT()
            _GetWindowRect(hwnd, ctypes.byref(cr))
            self.drag_off = (pt.x - cr.left, pt.y - cr.top)
            self.drag_start = (pt.x, pt.y)
            self.dragging = True
            self.moved = False
            _SetCapture(hwnd)
            return 0
        if msg == 0x0200:  # WM_MOUSEMOVE
            if self.dragging:
                pt = POINT()
                _GetCursorPos(ctypes.byref(pt))
                if abs(pt.x - self.drag_start[0]) + abs(pt.y - self.drag_start[1]) > 3:
                    self.moved = True
                wb = self.wb_hwnd if _IsWindow(self.wb_hwnd) else find_workbuddy_window()
                if wb:
                    self.wb_hwnd = wb
                    r = RECT()
                    if _GetWindowRect(wb, ctypes.byref(r)):
                        nx = pt.x - self.drag_off[0]
                        ny = pt.y - self.drag_off[1]
                        nx, ny = clamp_xy(nx, ny, r)
                        self.move(nx, ny)
            return 0
        if msg == 0x0202:  # WM_LBUTTONUP
            if self.dragging:
                self.dragging = False
                _ReleaseCapture()
                if not self.moved:
                    self.open_panel()
            return 0
        if msg == 0x0205:  # WM_RBUTTONUP
            self.show_menu()
            return 0
        if msg == 0x0014:  # WM_ERASEBKGND
            return 1
        if msg == 0x0002:  # WM_DESTROY
            try:
                self.dock.shutdown()
            except Exception as e:
                log("dock shutdown failed: %r" % (e,))
            _PostQuitMessage(0)
            return 0
        return _DefWindowProcW(hwnd, msg, wparam, lparam)

    def show_menu(self):
        hmenu = _CreatePopupMenu()
        _AppendMenuW(hmenu, 0, 1, "打开 / 收起 %s 面板" % APP_NAME)
        _AppendMenuW(hmenu, 0, 2, "退出悬浮球（下次登录自动恢复）")
        pt = POINT()
        _GetCursorPos(ctypes.byref(pt))
        # WS_EX_NOACTIVATE 的窗口 SetForegroundWindow 会失败，菜单收不到鼠标；
        # 弹出期间临时去掉该样式，弹完立刻恢复，并 PostMessage(WM_NULL) 收尾。
        ex = 0
        try:
            ex = _GetWindowLongPtrW(self.hwnd, -20)  # GWL_EXSTYLE
            _SetWindowLongPtrW(self.hwnd, -20, ex & ~0x08000000)  # drop WS_EX_NOACTIVATE
            _SetForegroundWindow(self.hwnd)
        except Exception as e:
            log("menu foreground failed: %r" % (e,))
        cmd = 0
        try:
            cmd = _TrackPopupMenu(hmenu, 0x0100 | 0x0002, pt.x, pt.y, 0, self.hwnd, None)
        except Exception as e:
            log("TrackPopupMenu failed: %r" % (e,))
        try:
            _PostMessageW(self.hwnd, 0x0000, 0, 0)  # WM_NULL
            if ex:
                _SetWindowLongPtrW(self.hwnd, -20, ex)
        except Exception:
            pass
        _DestroyMenu(hmenu)
        if cmd == 1:
            self.open_panel()
        elif cmd == 2:
            _DestroyWindow(self.hwnd)

    def run(self):
        self.final_dc, self.final_bmp = build_ball_surface()
        hinst = _GetModuleHandleW(None)
        proc = WNDPROC(self.wndproc)
        self._wndproc_ref = proc
        wc = WNDCLASSEXW()
        wc.cbSize = ctypes.sizeof(WNDCLASSEXW)
        wc.style = 0
        wc.lpfnWndProc = proc
        wc.cbClsExtra = 0
        wc.cbWndExtra = 0
        wc.hInstance = hinst
        wc.hIcon = None
        wc.hCursor = _LoadCursorW(None, ctypes.cast(32512, wt.LPCWSTR))  # IDC_ARROW
        wc.hbrBackground = None
        wc.lpszMenuName = None
        wc.lpszClassName = CLASS_NAME
        wc.hIconSm = None
        atom = _RegisterClassExW(ctypes.byref(wc))
        if not atom:
            log("RegisterClassExW failed: %d" % _GetLastError())
            return 1
        self.hwnd = _CreateWindowExW(
            0x00000080 | 0x00080000 | 0x08000000,  # TOOLWINDOW|LAYERED|NOACTIVATE（不再 TOPMOST）
            CLASS_NAME, APP_NAME, 0x80000000,  # WS_POPUP
            0, 0, BALL_SIZE, BALL_SIZE, None, None, hinst, None,
        )
        if not self.hwnd:
            log("CreateWindowExW failed: %d" % _GetLastError())
            return 1
        # paint into layered window
        screen_dc = _GetDC(None)
        pt_dst = POINT(0, 0)
        size = SIZE(BALL_SIZE, BALL_SIZE)
        pt_src = POINT(0, 0)
        blend = BLENDFUNCTION(AC_SRC_OVER, 0, 255, AC_SRC_ALPHA)
        _UpdateLayeredWindow(
            self.hwnd, screen_dc, ctypes.byref(pt_dst), ctypes.byref(size),
            self.final_dc, ctypes.byref(pt_src), 0, ctypes.byref(blend), ULW_ALPHA,
        )
        _ReleaseDC(None, screen_dc)

        _SetTimer(self.hwnd, TIMER_ID, TIMER_MS, None)
        self.tick()
        msg = wt.MSG()
        while _GetMessageW(ctypes.byref(msg), None, 0, 0) > 0:
            _TranslateMessage(ctypes.byref(msg))
            _DispatchMessageW(ctypes.byref(msg))
        return 0


def _deferred_apply():
    """If install could not reach WorkBuddy's templates (app closed), apply once it shows up."""
    marker = os.path.join(WB_DIR, "apply-pending")
    if not os.path.exists(marker):
        return
    for _ in range(240):
        if find_workbuddy_window():
            break
        time.sleep(0.5)
    else:
        return
    time.sleep(1.5)
    rc, out, err = run_wb_cli(["apply"])
    tail = ((out or err or "").strip().splitlines() or [""])[-1][:160]
    log("deferred apply rc=%s %s" % (rc, tail))
    if rc == 0:
        try:
            os.remove(marker)
        except OSError:
            pass


def cmd_ball():
    _set_dpi_aware()
    os.makedirs(BIN_DIR, exist_ok=True)
    # single instance
    _CreateMutexW(None, False, MUTEX_NAME)
    if _GetLastError() == 183:  # ERROR_ALREADY_EXISTS
        return 0
    try:
        threading.Thread(target=_deferred_apply, daemon=True).start()
    except Exception:
        pass
    app = BallApp()
    return app.run()


# --------------------------------------------------------------------------
# entry
# --------------------------------------------------------------------------
def _reconfig(config_dir):
    global CONFIG_ROOT, WB_DIR, OVERLAY_PATH, STATE_PATH, LOG_PATH, BIN_DIR, BALL_EXE, PANEL_HTML
    global EDGE_PROFILE, DOCK_API_FILE
    CONFIG_ROOT = config_dir
    WB_DIR = os.path.join(CONFIG_ROOT, "wb-purge")
    OVERLAY_PATH = os.path.join(WB_DIR, "plugin-overlay.json")
    STATE_PATH = os.path.join(WB_DIR, "ball-state.json")
    LOG_PATH = os.path.join(WB_DIR, "ball.log")
    BIN_DIR = os.path.join(WB_DIR, "bin")
    BALL_EXE = os.path.join(BIN_DIR, APP_NAME + ".exe")
    PANEL_HTML = os.path.join(WB_DIR, "panel.html")
    EDGE_PROFILE = os.path.join(WB_DIR, "edge-profile")
    DOCK_API_FILE = os.path.join(WB_DIR, "dock-api.mjs")


def main(argv):
    args = [a.lower() for a in argv[1:]]
    if "--apply-dir" in args:
        i = args.index("--apply-dir")
        d = argv[i + 2] if len(argv) > i + 2 else ""
        if d:
            os.environ["WORKBUDDY_CONFIG_DIR"] = d
            os.environ["WB_PURGE_CONFIG_DIR"] = d
            _reconfig(os.path.abspath(d))
        if "--probe" in args:
            lines = []
            try:
                mp = getattr(sys, "_MEIPASS", None)
                lines.append("meipass=%s" % mp)
                if mp:
                    for root in (os.path.join(mp, "wb-pkg"), os.path.join(mp, "wb-pkg", "assets")):
                        try:
                            for n in sorted(os.listdir(root)):
                                p = os.path.join(root, n)
                                try:
                                    lines.append("  %s size=%s" % (n, os.path.getsize(p) if os.path.isfile(p) else "dir"))
                                except Exception as e:
                                    lines.append("  %s stat fail %r" % (n, e))
                        except Exception as e:
                            lines.append("listdir %s failed %r" % (root, e))
                src = bundled_node_source()
                lines.append("bundled_node_source=%s" % src)
                dst = materialize_node(src)
                lines.append("materialized=%s" % dst)
                node = find_node()
                lines.append("find_node=%s" % node)
                lines.append("bin=%s" % (os.listdir(BIN_DIR) if os.path.isdir(BIN_DIR) else "no bin"))
            except Exception:
                import traceback
                lines.append(traceback.format_exc())
            try:
                os.makedirs(WB_DIR, exist_ok=True)
                with open(os.path.join(WB_DIR, "probe.txt"), "w", encoding="utf-8") as f:
                    f.write("\n".join(lines) + "\n")
            except OSError:
                pass
            return 0
        seed_rules_state()
        rc, out, err = run_wb_cli(["apply"])
        say(out or err)
        try:
            os.makedirs(WB_DIR, exist_ok=True)
            with open(os.path.join(WB_DIR, "apply-out.txt"), "w", encoding="utf-8") as f:
                f.write("rc=%s\n%s\n%s\n" % (rc, out, err))
        except OSError:
            pass
        return rc
    if "--ball" in args:
        return cmd_ball()
    if "--uninstall" in args:
        return cmd_uninstall(dry_run="--dry-run" in args)
    if "--apply-now" in args:
        seed_rules_state()
        rc, out, err = run_wb_cli(["apply"])
        say(out or err)
        return rc
    return cmd_install(dry_run="--dry-run" in args, no_restart="--no-restart" in args)


if __name__ == "__main__":
    try:
        sys.exit(main(sys.argv))
    except SystemExit:
        raise
    except Exception:
        import traceback
        log("fatal: " + traceback.format_exc().replace("\n", " | "))
        sys.exit(1)
