"""Local Claude Code adapter. Run as a script for its isolated MCP stdio transport."""

import base64
import http.client
import json
import os
import queue
import secrets
import shutil
import signal
import subprocess
import sys
import tempfile
import threading
import time
from pathlib import Path

# The browser API and Claude Code share one prompt and one set of schemas.
site = Path(__file__).resolve().parent / "site"
spec = json.loads((site / "claude-tools.json").read_text())
choices = json.loads((site / "claude-models.json").read_text())
DEFAULT_MODEL = os.getenv("BENCH_MODEL") or choices["defaultModel"]
SYSTEM = spec["system"]
TOOLS = [
    dict(name=t["name"], description=t["description"], inputSchema=t["input_schema"])
    for t in spec["tools"]
]
NAMES = {item["name"] for item in TOOLS}


def mcp(port, token):
    # The CLI runs this file on stdio. Only typed calls can cross into this tab.
    for line in sys.stdin:
        req = json.loads(line)
        if "id" not in req:
            continue
        method = req["method"]
        reply = {"jsonrpc": "2.0", "id": req["id"]}
        if method == "initialize":
            result = dict(
                protocolVersion=req["params"]["protocolVersion"],
                capabilities={"tools": {}},
                serverInfo={"name": "bench", "version": "1.0"},
            )
        elif method == "tools/list":
            result = {"tools": TOOLS}
        elif method == "ping":
            result = {}
        elif method == "tools/call":
            conn = http.client.HTTPConnection("127.0.0.1", int(port), timeout=40)
            try:
                conn.request(
                    "POST",
                    "/bridge/" + token,
                    json.dumps(req["params"]),
                    {"Content-Type": "application/json"},
                )
                result = json.loads(conn.getresponse().read())
                if "content" not in result:
                    raise ValueError()
            except Exception:
                result = {
                    "isError": True,
                    "content": [
                        {"type": "text", "text": "Preview unavailable. Stop and report the issue."}
                    ],
                }
            finally:
                conn.close()
        else:
            reply["error"] = {"code": -32601, "message": "Unknown method"}
        if "error" not in reply:
            reply["result"] = result
        print(json.dumps(reply), flush=True)


if __name__ == "__main__":
    mcp(*sys.argv[1:])
    sys.exit()


def executable():
    path = Path.home() / ".local/bin/claude"
    return shutil.which("claude") or (str(path) if path.is_file() else None)


def cli(subscription):
    binary = executable()
    if not binary:
        return [], None
    args = [binary, "--restricted"]
    if not subscription:
        return args, None
    # Use the same isolated settings and environment for auth status and -p.
    # A shell API key, custom gateway or provider override must not win over login.
    args.extend(["--setting-sources", "", "--settings", '{"forceLoginMethod":"claudeai"}'])
    env = {
        k: v
        for k, v in os.environ.items()
        if k
        in (
            "HOME",
            "USER",
            "LOGNAME",
            "PATH",
            "SHELL",
            "TMPDIR",
            "LANG",
            "LC_ALL",
            "LC_CTYPE",
            "XDG_CONFIG_HOME",
            "CLAUDE_CONFIG_DIR",
            "SYSTEMROOT",
        )
    }
    return args, env


def subscription_status(args, env):
    try:
        with tempfile.TemporaryDirectory(prefix="cad-auth-") as cwd:
            result = subprocess.run(
                [*args, "auth", "status", "--json"],
                env=env,
                cwd=cwd,
                stdin=subprocess.DEVNULL,
                stdout=subprocess.PIPE,
                stderr=subprocess.DEVNULL,
                timeout=10,
                check=True,
            )
        info = json.loads(result.stdout)
    except (OSError, subprocess.SubprocessError, ValueError):
        return None
    if (
        not isinstance(info, dict)
        or info.get("loggedIn") is not True
        or info.get("authMethod") != "claude.ai"
        or info.get("apiProvider") != "firstParty"
        or info.get("apiKeySource")
    ):
        return None
    plan = info.get("subscriptionType")
    if plan in ("pro", "max", "ultra", "team", "enterprise"):
        return plan.title()
    return None


def status(subscription):
    args, env = cli(subscription)
    info = {"available": bool(args), "defaultModel": DEFAULT_MODEL}
    if subscription and args:
        plan = subscription_status(args, env)
        info.update(available=bool(plan), subscription=plan)
    return info


sessions = {}
capacity = threading.BoundedSemaphore(2)


def call(token, params):
    job = sessions.get(token)
    name = params.get("name")
    if not job or name not in NAMES:
        return {}
    key = secrets.token_hex(16)
    answer = queue.Queue(maxsize=1)
    job["pending"][key] = answer
    job["events"].put(dict(type="tool", name=name, args=params.get("arguments", {}), id=key))
    try:
        return answer.get(timeout=32)
    except queue.Empty:
        return {
            "isError": True,
            "content": [{"type": "text", "text": "Browser timed out. Stop this task."}],
        }
    finally:
        job["pending"].pop(key, None)


def respond(token, data):
    job = sessions.get(token)
    if not job:
        return False
    if data.get("stop") is True:
        job["stop"].set()
        return True
    answer = job["pending"].get(data.get("id"))
    if not answer:
        return False
    try:
        answer.put_nowait({"content": data["content"], "isError": bool(data.get("error"))})
        return True
    except queue.Full:
        return False


def pump(process, events):
    # Don't send raw CLI events, system info, credentials or internal thinking to the page.
    writing = {}
    try:
        for line in process.stdout:
            try:
                msg = json.loads(line)
            except ValueError:
                continue
            if msg.get("type") == "stream_event":
                event = msg["event"]
                delta = event.get("delta", {})
                index = event.get("index")
                if event.get("type") == "content_block_start":
                    block = event.get("content_block", {})
                    name = block.get("name", "").removeprefix("mcp__bench__")
                    if block.get("type") == "tool_use" and name in NAMES:
                        writing[index] = dict(
                            type="tool_input", id=block.get("id") or str(index), name=name
                        )
                        events.put(writing[index])
                if event.get("type") == "content_block_stop":
                    writing.pop(index, None)
                if index in writing and delta.get("type") == "input_json_delta":
                    events.put(dict(writing[index], chunk=delta.get("partial_json", "")))
                if delta.get("type") == "text_delta":
                    events.put(dict(type="text", text=delta["text"]))
            if msg.get("type") == "result":
                text = msg.get("result") or ""
                if msg.get("is_error"):
                    events.put(
                        dict(
                            type="error",
                            text=text[:450]
                            or "Claude stopped. Check your Claude Code login and limits.",
                        )
                    )
                else:
                    events.put(dict(type="done", text=text))
                return
    finally:
        events.put(
            dict(
                type="error",
                text="Claude Code exited. Check sign-in and update Claude Code if needed.",
            )
        )


def chat(handler, data, subscription=False):
    model = data.get("model", DEFAULT_MODEL)
    effort = data.get("effort", choices["defaultEffort"])
    if not isinstance(model, str) or (model != DEFAULT_MODEL and model not in choices["models"]):
        return handler.error_json(400, "Choose a supported Claude model.")
    if not isinstance(effort, str) or effort not in choices["efforts"]:
        return handler.error_json(400, "Choose a supported effort level.")
    prompt = data.get("prompt", "")
    history = data.get("history", [])
    if (
        not isinstance(prompt, str)
        or not prompt.strip()
        or len(prompt) > 4000
        or not isinstance(history, list)
    ):
        return handler.error_json(400, "Enter a request up to 4000 characters.")
    docs = []
    try:
        attachments = data.get("documents", [data["document"]] if data.get("document") else [])
        if not isinstance(attachments, list):
            raise ValueError()
        total = 0
        for attachment in attachments:
            encoded = attachment["source"]["data"]
            raw = base64.b64decode(encoded, validate=True)
            total += len(raw)
            if total > 16 * 1024 * 1024 or not raw.startswith(b"%PDF-"):
                raise ValueError()
            doc = {
                "type": "document",
                "source": {"type": "base64", "media_type": "application/pdf", "data": encoded},
            }
            title = attachment.get("title")
            if isinstance(title, str) and title:
                doc["title"] = title[:255]
            docs.append(doc)
    except (AttributeError, KeyError, TypeError, ValueError):
        return handler.error_json(400, "Attach valid PDFs totaling up to 16 MiB.")
    command, env = cli(subscription)
    if not command:
        return handler.error_json(503, "Install Claude Code and sign in, then restart Claude CAD.")
    if not capacity.acquire(False):
        return handler.error_json(429, "Another design is running. Try again shortly.")
    key = secrets.token_hex(24)
    token = secrets.token_hex(24)
    events = queue.Queue()
    job = dict(events=events, pending={}, stop=threading.Event())
    sessions[key] = sessions[token] = job
    process = None
    try:
        if subscription and not subscription_status(command, env):
            return handler.error_json(
                503,
                "Could not verify your Claude subscription. Run claude auth login and retry. No prompt was sent.",
            )
        handler.send_response(200)
        handler.send_header("Content-Type", "application/x-ndjson; charset=utf-8")
        handler.end_headers()

        def send(item):
            handler.wfile.write((json.dumps(item) + "\n").encode())
            handler.wfile.flush()

        send(dict(type="start", session=key))
        config = {
            "mcpServers": {
                "bench": {
                    "command": sys.executable,
                    "args": [
                        "-I",
                        str(Path(__file__).resolve()),
                        str(handler.server.server_port),
                        token,
                    ],
                }
            }
        }
        args = [
            *command,
            "-p",
            "--no-chrome",
            "--no-session-persistence",
            "--disable-slash-commands",
            "--strict-mcp-config",
            "--tools",
            "",
            "--mcp-config",
            json.dumps(config),
            "--permission-mode",
            "dontAsk",
            "--allowedTools",
            "mcp__bench",
            "--system-prompt",
            SYSTEM,
            "--model",
            model,
            "--effort",
            effort,
            "--output-format",
            "stream-json",
            "--include-partial-messages",
            "--verbose",
        ]
        if docs:
            args.extend(["--input-format", "stream-json"])
        with tempfile.TemporaryDirectory(prefix="bench-") as cwd:
            process = subprocess.Popen(
                args,
                cwd=cwd,
                env=env,
                stdin=subprocess.PIPE,
                stdout=subprocess.PIPE,
                stderr=subprocess.DEVNULL,
                start_new_session=True,
                text=True,
                encoding="utf8",
            )
            message = (
                "Previous conversation (context only): "
                + json.dumps(history[-10:])
                + "\nCurrent request: "
                + prompt
            )
            if docs:
                blocks = [*docs, {"type": "text", "text": message}]
                message = (
                    json.dumps({"type": "user", "message": {"role": "user", "content": blocks}})
                    + "\n"
                )
            process.stdin.write(message)
            process.stdin.close()
            threading.Thread(target=pump, args=(process, events), daemon=True).start()
            deadline = time.monotonic() + 300
            while not job["stop"].is_set():
                if time.monotonic() > deadline:
                    send(dict(type="error", text="Claude took too long. Try a smaller change."))
                    break
                try:
                    item = events.get(timeout=1)
                except queue.Empty:
                    item = {"type": "ping"}
                send(item)
                if item["type"] in ("done", "error"):
                    break
    except (BrokenPipeError, ConnectionResetError):
        pass
    finally:
        for pending in list(job["pending"].values()):
            if pending.empty():
                try:
                    pending.put_nowait({})
                except queue.Full:
                    pass
        sessions.pop(token, None)
        sessions.pop(key, None)
        if process:
            try:
                process.wait(timeout=0.4)
            except subprocess.TimeoutExpired:
                try:
                    os.killpg(process.pid, signal.SIGTERM)
                    process.wait(timeout=2)
                except subprocess.TimeoutExpired:
                    os.killpg(process.pid, signal.SIGKILL)
                    process.wait()
                except ProcessLookupError:
                    pass
        capacity.release()
