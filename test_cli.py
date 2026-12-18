"""浏览器 CLI 自测：起本地页面，验证 open / fill / click / text / wait 一串流程与紧凑输出。"""
import http.server
import json
import os
import subprocess
import sys
import threading

HERE = os.path.dirname(os.path.abspath(__file__))
PAGE = """<!doctype html><meta charset="utf-8"><title>CLI 自测页</title>
<body><h1>自测</h1>
<input id="name"><button id="go" onclick="document.getElementById('out').textContent='hello '+document.getElementById('name').value">提交</button>
<div id="out"></div></body>"""


class Handler(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        body = PAGE.encode("utf-8")
        self.send_response(200)
        self.send_header("content-type", "text/html; charset=utf-8")
        self.send_header("content-length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *args):
        pass


def run(*args, timeout=60):
    r = subprocess.run([sys.executable, os.path.join(HERE, "browser_cdp.py"), *args],
                       capture_output=True, text=True, encoding="utf-8", timeout=timeout)
    try:
        return r.returncode, json.loads(r.stdout.strip().splitlines()[-1])
    except Exception:
        return r.returncode, {"raw": r.stdout, "err": r.stderr}


def main():
    server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    port = server.server_address[1]
    owner = "cli-selftest"
    checks = []

    code, out = run("open", f"http://127.0.0.1:{port}/", "--owner", owner, "--new")
    checks.append(("open", code == 0 and out.get("ok") is True and out.get("title") == "CLI 自测页", out))

    code, out = run("fill", "#name", "张三", "--owner", owner)
    checks.append(("fill", code == 0 and out.get("value") == "张三", out))

    code, out = run("click", "#go", "--owner", owner)
    checks.append(("click", code == 0 and out.get("tag") == "BUTTON", out))

    code, out = run("wait", "#out", "--timeout", "5", "--owner", owner)
    checks.append(("wait", code == 0 and out.get("found") is True, out))

    code, out = run("text", "--max-chars", "200", "--owner", owner)
    checks.append(("text", code == 0 and "hello 张三" in (out.get("text") or ""), out))

    code, out = run("click", "#does-not-exist", "--owner", owner)
    checks.append(("click-missing", code != 0 and out.get("error") == "NOT_FOUND", out))

    run("close", "--owner", owner)
    server.shutdown()

    ok = all(c[1] for c in checks)
    for name, passed, out in checks:
        print(("PASS " if passed else "FAIL ") + name + " " + json.dumps(out, ensure_ascii=False)[:200])
    print("RESULT", "PASS" if ok else "FAIL", f"{sum(1 for c in checks if c[1])}/{len(checks)}")
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(main())
