/*
 * Win+R / App Paths 入口：把 "chrome" 统一转到 agent-browser 的 Chrome 启动器。
 * 参数原样转发（URL、flags）；实际启动由 chrome\debug_browser.py launch 负责：
 * --user-data-dir=profiles\chrome + --remote-debugging-port=9235 + PAC/代理。
 */
#include <windows.h>
#include <stdlib.h>
#include <wchar.h>

static void append_text(wchar_t **buf, size_t *len, size_t *cap, const wchar_t *s) {
    size_t n = wcslen(s);
    if (*len + n + 1 > *cap) {
        *cap = (*len + n + 1) * 2 + 256;
        *buf = (wchar_t *)realloc(*buf, (*cap) * sizeof(wchar_t));
    }
    wmemcpy(*buf + *len, s, n);
    *len += n;
    (*buf)[*len] = L'\0';
}

static void append_wchar(wchar_t **buf, size_t *len, size_t *cap, wchar_t c) {
    wchar_t tmp[2] = { c, L'\0' };
    append_text(buf, len, cap, tmp);
}

/* 按 Windows CreateProcess 规则引用一个参数（不额外加前导空格）。 */
static void append_arg(wchar_t **buf, size_t *len, size_t *cap, const wchar_t *arg, int leading_space) {
    if (leading_space) append_wchar(buf, len, cap, L' ');
    append_wchar(buf, len, cap, L'"');
    size_t n = wcslen(arg);
    size_t backslashes = 0;
    for (size_t i = 0; i < n; ++i) {
        wchar_t c = arg[i];
        if (c == L'\\') {
            backslashes++;
        } else if (c == L'"') {
            for (size_t k = 0; k < backslashes * 2 + 1; ++k) append_wchar(buf, len, cap, L'\\');
            append_wchar(buf, len, cap, L'"');
            backslashes = 0;
        } else {
            for (size_t k = 0; k < backslashes; ++k) append_wchar(buf, len, cap, L'\\');
            backslashes = 0;
            append_wchar(buf, len, cap, c);
        }
    }
    for (size_t k = 0; k < backslashes * 2; ++k) append_wchar(buf, len, cap, L'\\');
    append_wchar(buf, len, cap, L'"');
}

int wmain(int argc, wchar_t **argv) {
    const wchar_t *pyw = L"C:\\Users\\ChangGuanDaoRen\\scoop\\apps\\python313\\current\\pythonw.exe";
    const wchar_t *helper = L"C:\\tools\\agent-browser\\chrome\\debug_browser.py";
    size_t cap = 4096, len = 0;
    wchar_t *cmd = (wchar_t *)malloc(cap * sizeof(wchar_t));
    if (!cmd) return 1;
    cmd[0] = L'\0';
    append_arg(&cmd, &len, &cap, pyw, 0);
    append_arg(&cmd, &len, &cap, helper, 1);
    append_text(&cmd, &len, &cap, L" launch");
    for (int i = 1; i < argc; ++i) append_arg(&cmd, &len, &cap, argv[i], 1);

    STARTUPINFOW si;
    PROCESS_INFORMATION pi;
    ZeroMemory(&si, sizeof(si));
    si.cb = sizeof(si);
    ZeroMemory(&pi, sizeof(pi));
    BOOL ok = CreateProcessW(NULL, cmd, NULL, NULL, FALSE, CREATE_NO_WINDOW, NULL,
                             L"C:\\tools\\agent-browser", &si, &pi);
    DWORD err = ok ? 0 : GetLastError();
    if (ok) {
        CloseHandle(pi.hThread);
        CloseHandle(pi.hProcess);
    }
    free(cmd);
    return ok ? 0 : (int)(1000 + err);
}
