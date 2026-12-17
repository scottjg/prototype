from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
import sys, webbrowser, json, copilot

site = Path(__file__).resolve().parent / "site"
subscription = "--subscription" in sys.argv


class Handler(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kw):
        super().__init__(*args, directory=str(site), **kw)

    def json_response(self, status, value):
        body = json.dumps(value).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def error_json(self, status, message):
        self.json_response(status, {"error": message})

    def log_request(self, code="-", size="-"):
        if self.command != "POST":
            super().log_request(code, size)

    def local(self):
        port = self.server.server_port
        return self.headers.get("Host") in (f"127.0.0.1:{port}", f"localhost:{port}")

    def do_GET(self):
        if not self.local():
            return self.error_json(403, "Local access only.")
        if self.path == "/api/status":
            return self.json_response(200, copilot.status(subscription))
        super().do_GET()

    def do_POST(self):
        if not self.local() or self.headers.get("Content-Type") != "application/json":
            return self.error_json(403, "Local JSON requests only.")
        bridge = self.path.startswith("/bridge/")
        if bridge:
            if self.headers.get("Origin"):
                return self.error_json(403, "Internal only.")
        elif (
            self.headers.get("Origin") != "http://" + self.headers["Host"]
            or self.headers.get("X-Bench") != "1"
        ):
            return self.error_json(403, "Use the local Claude CAD page.")
        try:
            size = int(self.headers.get("Content-Length", 0))
            limit = (
                24 * 1024 * 1024
                if self.path == "/api/chat"
                else 2500000
                if self.path.startswith("/api/result/")
                else 65536
            )
            if size < 1 or size > limit:
                raise ValueError()
            data = json.loads(self.rfile.read(size))
            if not isinstance(data, dict):
                raise ValueError()
        except (ValueError, RecursionError):
            return self.error_json(400, "Invalid request.")
        if bridge:
            return self.json_response(200, copilot.call(self.path[8:], data))
        if self.path == "/api/chat":
            return copilot.chat(self, data, subscription)
        if self.path.startswith("/api/result/"):
            return self.json_response(200, {"ok": copilot.respond(self.path[12:], data)})
        self.error_json(404, "Unknown endpoint.")

    def end_headers(self):
        self.send_header("Cross-Origin-Opener-Policy", "same-origin")
        self.send_header("Cross-Origin-Embedder-Policy", "require-corp")
        self.send_header("Cross-Origin-Resource-Policy", "same-origin")
        self.send_header("Cache-Control", "no-cache")
        super().end_headers()

    def guess_type(self, path):
        if path.endswith((".js", ".mjs")):
            return "text/javascript"
        if path.endswith(".gz"):
            return "application/octet-stream"
        if path.endswith(".wasm"):
            return "application/wasm"
        return super().guess_type(path)

    def list_directory(self, path):
        self.send_error(404)


port = int(sys.argv[sys.argv.index("--port") + 1]) if "--port" in sys.argv else 6092
with ThreadingHTTPServer(("127.0.0.1", port), Handler) as httpd:
    url = f"http://127.0.0.1:{port}/"
    print(url, flush=True)
    if "--open" in sys.argv:
        webbrowser.open(url)
    httpd.serve_forever()
