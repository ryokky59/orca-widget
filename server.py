#!/usr/bin/env python3
"""Orca の稼働状況と Grok Bot の返答待ちを JSON で返す小さな HTTP サーバー。

Tailscale の IP にだけ bind するので、tailnet 内の端末（iPhone 等）からしか見えない。
GET /status  -> 要約 JSON
GET /healthz -> "ok"
"""
import json
import os
import subprocess
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

ORCA = os.environ.get("ORCA_BIN", "/Applications/Orca.app/Contents/Resources/bin/orca")
GROK_BOT = Path.home() / "Library/Application Support/Grok Bot"


def tailscale_ip():
    """この Mac の Tailscale IPv4（100.64.0.0/10 の範囲）。つながっていなければ None。

    Tailscale のコマンドは App Store 版だと launchd から呼べないので、ifconfig から探す。
    """
    try:
        out = subprocess.run(["/sbin/ifconfig"], capture_output=True, text=True, timeout=10).stdout
    except Exception:
        return None
    for line in out.splitlines():
        parts = line.split()
        if len(parts) >= 2 and parts[0] == "inet":
            octets = parts[1].split(".")
            if len(octets) == 4 and octets[0] == "100" and 64 <= int(octets[1]) <= 127:
                return parts[1]
    return None


# 環境変数 BIND_HOST があればそれ、なければ Tailscale の IP を自動で使う
HOST = os.environ.get("BIND_HOST") or None
PORT = int(os.environ.get("PORT", "8765"))
CACHE_SECONDS = 10
DONE_WINDOW_MS = 3 * 60 * 60 * 1000  # 完了はこの時間内に終わったものだけ数える・表示する

ATTENTION = {"waiting", "blocked", "needs-input", "error"}
_lock = threading.Lock()
_cache = {"at": 0.0, "body": None}


def run_json(*args):
    out = subprocess.run([ORCA, *args, "--json"], capture_output=True, text=True, timeout=30)
    data = json.loads(out.stdout)
    if not data.get("ok"):
        raise RuntimeError(data.get("error") or out.stderr.strip() or "orca error")
    return data["result"]


def shorten(text, n=60):
    if not text:
        return None
    text = " ".join(str(text).split())
    return text if len(text) <= n else text[: n - 1] + "…"


def provider_usage(rl, now_ms):
    """1 サービスぶんの使用上限。status が "ok" のときだけ枠（session / weekly / monthly など）が入る。"""
    rl = rl or {}
    if rl.get("status") != "ok":
        signed_out = "not signed in" in (rl.get("error") or "").lower()
        return {"status": "signed-out" if signed_out else rl.get("status") or "unavailable"}

    def window(w):
        if not w or w.get("usedPercent") is None:
            return None
        return {"usedPercent": round(w["usedPercent"]), "resetsAt": w.get("resetsAt")}

    session, monthly = rl.get("session"), rl.get("monthly")
    # Codex の Go プランは 30 日枠しかないが、Orca はそれを 5 時間枠（session）に入れて返す。
    # リセットが枠の長さより先なら 5 時間枠ではありえないので、これも月枠とみなす
    if session and not monthly:
        length_ms = (session.get("windowMinutes") or 300) * 60000
        too_far = (session.get("resetsAt") or 0) - now_ms > length_ms + 5 * 60000
        if too_far or (rl.get("provider") == "codex" and rl.get("planType") == "go"):
            session, monthly = None, session

    return {"status": "ok", "session": window(session), "weekly": window(rl.get("weekly")),
            "monthly": window(monthly), "fableWeekly": window(rl.get("fableWeekly")),
            "updatedAt": rl.get("updatedAt")}


def all_usages(now_ms):
    """Claude / Codex / Grok の使用上限。Orca から取れなければ None。"""
    try:
        limits = run_json("account", "list").get("rateLimits") or {}
    except Exception:
        return None
    return {name: provider_usage(limits.get(name), now_ms) for name in ("claude", "codex", "grok")}


def grok_pending(snapshot):
    """Grok Bot 1.16.1 の保存済み一覧。返答待ちの Bot にだけチャットを開く ID を付ける。"""
    if snapshot.get("schemaVersion") != 4:
        raise ValueError("unknown roster schema")
    rows = snapshot["value"]["rows"]
    if not isinstance(rows, list):
        raise ValueError("invalid roster")
    pending = []
    seen = set()
    for row in rows:
        if row.get("isHiddenFromSidebar") or row.get("isRemovedFromSidebar"):
            continue
        wait = row["awaitingUserResponse"]
        if wait is None or row["id"] in seen:
            continue
        since = wait["since"]
        if type(since) is not int or since <= 0:
            raise ValueError("invalid wait time")
        seen.add(row["id"])
        pending.append({
            "source": "grokbot", "repo": "Grok Bot", "agentId": row["id"],
            "title": shorten(row.get("name") or "Grok Bot", 40),
            "state": "waiting", "attention": True, "since": since, "updatedAt": since,
        })
    return pending


def grok_status():
    if not GROK_BOT.is_dir():
        return None, []
    try:
        desktop = json.loads((GROK_BOT / "desktop-status.json").read_text(encoding="utf-8"))
        if desktop["signedIn"] is not True or desktop["pid"] <= 0:
            return {"status": "offline"}, []
        os.kill(desktop["pid"], 0)  # シグナルを送らずにプロセスの存在を確認
        # ファイル名は不透明。先頭のキーだけを調べ、一覧の本文だけを読む。
        rosters = []
        for path in (GROK_BOT / "sand-client-persistence").glob("*.kblob"):
            with path.open("rb") as src:
                header = src.readline(1024)
                if header.endswith(b'.roster.last-roster"\n'):
                    key = json.loads(header)
                    if key.startswith("sand.client.slice.account."):
                        rosters.append(path)
        # アカウントが特定できなければ別アカウントの情報を混ぜない。
        if len(rosters) != 1:
            return {"status": "unavailable"}, []
        with rosters[0].open("rb") as src:
            src.readline(1024)
            agents = grok_pending(json.load(src))
            updated = int(os.fstat(src.fileno()).st_mtime * 1000)
        return {"status": "ok", "updatedAt": updated, "attention": len(agents)}, agents
    except (FileNotFoundError, ProcessLookupError):
        return {"status": "offline"}, []
    except (OSError, ValueError, TypeError, KeyError, AttributeError, OverflowError):
        return {"status": "unavailable"}, []


def orca_summary(now_ms):
    try:
        st = run_json("status")
        app_running = bool(st.get("app", {}).get("running"))
        runtime_ready = st.get("runtime", {}).get("state") == "ready"
        ps = run_json("worktree", "ps") if runtime_ready else None
    except Exception:
        app_running, runtime_ready = False, False

    if not runtime_ready:
        return {"ok": True, "generatedAt": now_ms, "appRunning": app_running,
                "runtimeReady": False, "counts": {}, "agents": [], "usage": None, "usages": None}

    counts = {"working": 0, "attention": 0, "done": 0, "idle": 0, "subagents": 0,
              "unreadDone": 0, "doneToday": 0}
    lt = time.localtime()
    midnight_ms = int(time.mktime((lt.tm_year, lt.tm_mon, lt.tm_mday, 0, 0, 0, 0, 0, -1)) * 1000)
    agents = []
    for wt in ps.get("worktrees", []):
        if wt.get("isArchived"):
            continue
        for a in wt.get("agents") or []:
            state = a.get("state") or "idle"
            subs = [s for s in (a.get("subagents") or []) if s.get("state") == "working"]
            since = a.get("stateStartedAt") or a.get("updatedAt") or 0
            unread = bool(wt.get("unread"))
            if state == "done":
                if since >= midnight_ms:
                    counts["doneToday"] += 1
                if unread:
                    counts["unreadDone"] += 1  # 終わったのにまだ見ていない
                elif now_ms - since > DONE_WINDOW_MS:
                    counts["idle"] += 1  # 見ていて古い完了は「待機」扱いにして一覧から外す
                    continue
            if state == "working":
                counts["working"] += 1
            elif state in ATTENTION:
                counts["attention"] += 1
            elif state == "done":
                counts["done"] += 1
            else:
                counts["idle"] += 1
            counts["subagents"] += len(subs)
            agents.append({
                "source": "orca",
                "repo": wt.get("repo"),
                "worktreeId": wt.get("worktreeId"),
                "paneKey": a.get("paneKey"),
                "worktree": wt.get("displayName"),
                "title": shorten(a.get("conversationName") or a.get("taskTitle") or a.get("prompt"), 40),
                "state": state,
                "attention": state in ATTENTION,
                "unread": unread,
                "agentType": a.get("agentType"),
                "tool": a.get("toolName"),
                "subagentsWorking": len(subs),
                "message": shorten(a.get("lastAssistantMessage"), 80),
                "since": a.get("stateStartedAt"),
                "updatedAt": a.get("updatedAt"),
                "automation": wt.get("automationName"),
            })

    usages = all_usages(now_ms)
    claude = (usages or {}).get("claude") or {}
    return {"ok": True, "generatedAt": now_ms, "appRunning": app_running,
            "runtimeReady": True, "counts": counts, "agents": agents,
            # usage は Claude だけを見る古い OrcaStatus.js とロック画面用
            "usage": claude if claude.get("status") == "ok" else None, "usages": usages}


def summarize():
    result = orca_summary(int(time.time() * 1000))
    bot, pending = grok_status()
    if bot is not None:
        result["grokBot"] = bot
    if pending:
        result["agents"].extend(pending)
        counts = result["counts"]
        counts["attention"] = counts.get("attention", 0) + len(pending)
    order = {"working": 1, "done": 2}
    result["agents"].sort(key=lambda a: (
        0 if a["attention"] else order.get(a["state"], 3), -(a["updatedAt"] or 0)))
    return result


def get_status():
    with _lock:
        if _cache["body"] is None or time.time() - _cache["at"] > CACHE_SECONDS:
            try:
                body = summarize()
            except Exception as e:  # noqa: BLE001
                body = {"ok": False, "generatedAt": int(time.time() * 1000), "error": str(e)}
            _cache.update(at=time.time(), body=json.dumps(body, ensure_ascii=False).encode())
        return _cache["body"]


class Handler(BaseHTTPRequestHandler):
    def do_GET(self):
        path = self.path.split("?")[0]
        if path == "/healthz":
            body, ctype = b"ok", "text/plain"
        elif path == "/status":
            body, ctype = get_status(), "application/json; charset=utf-8"
        else:
            self.send_error(404)
            return
        self.send_response(200)
        self.send_header("Content-Type", ctype)
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, fmt, *args):
        sys.stderr.write("%s %s\n" % (self.log_date_time_string(), fmt % args))


if __name__ == "__main__":
    if len(sys.argv) > 1 and sys.argv[1] == "--once":
        print(json.dumps(summarize(), ensure_ascii=False, indent=2))
        sys.exit(0)
    host = HOST or tailscale_ip()
    if not host:
        # launchd が 30 秒後に再起動するので、Tailscale がつながれば自然に起動する
        sys.stderr.write("Tailscale の IP が取れません。Tailscale を起動してログインしてください\n")
        sys.exit(1)
    sys.stderr.write(f"listening on http://{host}:{PORT}/status\n")
    ThreadingHTTPServer((host, PORT), Handler).serve_forever()
