#!/usr/bin/env python3
"""Tiny local web server for the VM01 browser steps (127.0.0.1 only).

Serves the login page and download links. It accepts the login form POST, so Firefox
offers to save the password, then shows a welcome page. Usage: serve.py <dir> <port>
"""
import http.server
import sys
from functools import partial


class Handler(http.server.SimpleHTTPRequestHandler):
    def do_POST(self):  # login form lands here
        length = int(self.headers.get("Content-Length", 0))
        self.rfile.read(length)
        self.send_response(303)
        self.send_header("Location", "/welcome.html")
        self.end_headers()

    def log_message(self, *args):
        pass


if __name__ == "__main__":
    directory, port = sys.argv[1], int(sys.argv[2])
    http.server.ThreadingHTTPServer(("127.0.0.1", port), partial(Handler, directory=directory)).serve_forever()
