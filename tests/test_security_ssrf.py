"""Security, SSRF Defense-in-Depth, and Loopback Hardening Test Suite for cwv-speed-engine v2.7.0."""

from __future__ import annotations

import http.client
import io
import json
import os
import pathlib
import socket
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.request
import zipfile

import pytest

from cwv_speed_engine import __version__
from cwv_speed_engine.analyzer import PerformanceAuditor
from cwv_speed_engine.mcp_server import SERVER_VERSION, audit_target
from cwv_speed_engine.ui_server import (
    VERSION as UI_VERSION,
    create_server,
    generate_og,
    generate_pwa,
    get_mcp_config,
)
from cwv_speed_engine.url_guard import (
    SSRFBlockedError,
    SafeRedirectHandler,
    validate_url,
)


def _free_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


# ==============================================================================
# 1. URL Guard SSRF & Scheme Blocking Tests
# ==============================================================================

@pytest.mark.parametrize(
    "blocked_url",
    [
        "http://127.0.0.1:8128/health",
        "http://127.0.0.1/",
        "http://[::1]:8128/health",
        "http://[::ffff:127.0.0.1]/",
        "http://localhost:3000/",
        "http://sub.localhost/",
        "http://169.254.169.254/latest/meta-data/",
        "http://metadata.google.internal/computeMetadata/v1/",
        "http://10.0.0.1/",
        "http://172.16.0.1/",
        "http://192.168.1.1/",
        "http://0.0.0.0/",
        "http://2130706433/",
        "http://[fe80::1]/",
        "http://[fc00::1]/",
    ],
)
def test_url_guard_blocks_non_global_targets(blocked_url: str):
    with pytest.raises(SSRFBlockedError) as exc_info:
        validate_url(blocked_url, resolve_dns=True)
    assert exc_info.value.status_code in (400, 403)


@pytest.mark.parametrize(
    "bad_scheme_url",
    [
        "file:///etc/passwd",
        "ftp://example.com/file.html",
        "gopher://127.0.0.1:8128/_GET",
        "data:text/html,<h1>Hi</h1>",
        "javascript:alert(1)",
    ],
)
def test_url_guard_blocks_disallowed_schemes(bad_scheme_url: str):
    with pytest.raises(SSRFBlockedError) as exc_info:
        validate_url(bad_scheme_url, resolve_dns=False)
    assert exc_info.value.status_code == 400


def test_redirect_handler_blocks_redirect_to_loopback():
    handler = SafeRedirectHandler(max_redirects=3)
    req = urllib.request.Request("https://public.example.com/start")
    setattr(req, "_cwv_redirect_hops", 0)
    with pytest.raises(SSRFBlockedError) as exc_info:
        handler.redirect_request(req, None, 302, "Found", {}, "http://127.0.0.1:8128/health")
    assert exc_info.value.status_code == 403


def test_redirect_handler_blocks_excessive_hops():
    handler = SafeRedirectHandler(max_redirects=3)
    req = urllib.request.Request("https://93.184.216.34/hop3")
    setattr(req, "_cwv_redirect_hops", 3)
    with pytest.raises(SSRFBlockedError) as exc_info:
        handler.redirect_request(req, None, 302, "Found", {}, "https://93.184.216.34/hop4")
    assert exc_info.value.status_code == 403


def test_analyzer_blocks_file_scheme():
    with pytest.raises(SSRFBlockedError):
        PerformanceAuditor("file:///etc/passwd")


def test_mcp_audit_target_blocks_file_scheme_and_etc_passwd():
    with pytest.raises(SSRFBlockedError):
        audit_target("file:///etc/passwd")
    with pytest.raises(SSRFBlockedError):
        audit_target("/etc/passwd")
    with pytest.raises(SSRFBlockedError):
        audit_target("http://127.0.0.1:8128/health")


# ==============================================================================
# 2. Output Escaping & Version Parity Tests
# ==============================================================================

def test_version_unified_2_6_0():
    assert __version__ == "2.7.0"
    assert SERVER_VERSION == "2.7.0"
    assert UI_VERSION == "2.7.0"


def test_pwa_and_og_escape_html_injection():
    pwa = generate_pwa({
        "name": '<script>alert("xss")</script>',
        "theme_color": '"><img src=x onerror=alert(1)>',
        "strategy": "network-first",
    })
    assert "<script>alert" not in pwa["offline_html"]
    assert "&lt;script&gt;alert" in pwa["offline_html"]
    assert 'content="#047857"' in pwa["offline_html"]
    assert "Network-First" in pwa["service_worker"]

    pwa_cf = generate_pwa({"name": "Cache App", "strategy": "cache-first"})
    assert "Cache-First" in pwa_cf["service_worker"]
    assert pwa_cf["service_worker"] != pwa["service_worker"]

    og = generate_og({
        "title": '"><script>alert(1)</script>',
        "description": "Test <b>bold</b> & \"quotes\"",
        "url": 'https://example.com/"onclick="x',
        "image": 'https://example.com/a.png" onerror="x',
    })
    assert "<script>" not in og["html_snippet"]
    assert "&lt;script&gt;" in og["html_snippet"]
    assert 'onerror="x' not in og["html_snippet"]


def test_mcp_config_exposes_8_real_cwv_tools():
    cfg = get_mcp_config("claude")
    names = {t["name"] for t in cfg["available_tools"]}
    expected = {
        "cwv_audit_site",
        "cwv_optimize_html",
        "cwv_generate_cache_config",
        "cwv_generate_pwa",
        "cwv_generate_og_card",
        "cwv_diff_performance",
        "cwv_generate_speculation_rules",
        "cwv_audit_performance_budget",
    }
    assert names == expected
    assert cfg["tool_count"] == 8


# ==============================================================================
# 3. Live Hardened HTTP Server Probes
# ==============================================================================

class TestHardenedHTTPServer:
    @classmethod
    def setup_class(cls):
        cls.port = _free_port()
        cls.server = create_server("127.0.0.1", cls.port)
        cls.thread = threading.Thread(target=cls.server.serve_forever, daemon=True)
        cls.thread.start()
        time.sleep(0.08)

    @classmethod
    def teardown_class(cls):
        cls.server.shutdown()
        cls.server.server_close()

    def _raw_request(self, method: str, path: str, headers: dict | None = None, body: bytes | None = None):
        conn = http.client.HTTPConnection("127.0.0.1", self.port, timeout=5)
        try:
            try:
                conn.request(method, path, body=body, headers=headers or {})
            except (BrokenPipeError, ConnectionResetError):
                pass
            resp = conn.getresponse()
            data = resp.read()
            return resp.status, {k.lower(): v for k, v in resp.getheaders()}, data
        finally:
            conn.close()

    def test_security_headers_and_version(self):
        status, headers, body = self._raw_request("GET", "/health")
        assert status == 200
        assert headers.get("x-frame-options") == "SAMEORIGIN"
        assert headers.get("x-content-type-options") == "nosniff"
        assert headers.get("referrer-policy") == "strict-origin-when-cross-origin"
        assert "frame-ancestors 'self' http://127.0.0.1:3000" in headers.get("content-security-policy", "")
        assert headers.get("access-control-allow-origin") is None
        assert headers.get("vary") == "Origin"
        payload = json.loads(body.decode("utf-8"))
        assert payload["version"] == "2.7.0"

    def test_head_endpoints(self):
        for path in ("/", "/health", "/api/health", "/robots.txt", "/sitemap.xml"):
            status, headers, body = self._raw_request("HEAD", path)
            assert status == 200, f"HEAD {path} returned {status}"
            assert body == b""
            assert headers.get("x-frame-options") == "SAMEORIGIN"

    def test_host_dns_rebinding_blocked(self):
        for method, path in (("GET", "/health"), ("HEAD", "/health"), ("OPTIONS", "/api/audit"), ("POST", "/api/audit")):
            status, _headers, body = self._raw_request(
                method,
                path,
                headers={"Host": "evil.example.invalid", "Content-Type": "application/json"},
                body=b"{}" if method == "POST" else None,
            )
            assert status == 403, f"{method} {path} with evil Host returned {status}"

    def test_cors_blocks_evil_and_port_suffix_origins(self):
        for bad_origin in ("https://evil.example.invalid", f"http://127.0.0.1:{self.port}0", "http://127.0.0.1:81280"):
            status_p, headers_p, _ = self._raw_request(
                "POST",
                "/api/audit",
                headers={"Origin": bad_origin, "Content-Type": "application/json"},
                body=json.dumps({"html": "<h1>ok</h1>"}).encode("utf-8"),
            )
            assert status_p == 403
            assert "access-control-allow-origin" not in headers_p

            status_o, headers_o, _ = self._raw_request("OPTIONS", "/api/audit", headers={"Origin": bad_origin})
            assert status_o == 403
            assert "access-control-allow-origin" not in headers_o

            status_g, headers_g, _ = self._raw_request("GET", "/health", headers={"Origin": bad_origin})
            assert status_g == 200
            assert "access-control-allow-origin" not in headers_g
            assert headers_g.get("vary") == "Origin"

        # Allowed Studio origin (:3000) echoes exact origin
        status_ok, headers_ok, _ = self._raw_request("GET", "/health", headers={"Origin": "http://127.0.0.1:3000"})
        assert status_ok == 200
        assert headers_ok.get("access-control-allow-origin") == "http://127.0.0.1:3000"

    @pytest.mark.parametrize(
        "target_url",
        [
            "http://127.0.0.1:1/",
            "http://[::1]:8128/health",
            "http://169.254.169.254/latest/meta-data/",
            "http://10.0.0.1/",
            "http://192.168.1.1/",
            "file:///etc/passwd",
            "gopher://127.0.0.1:8128/_",
        ],
    )
    def test_post_audit_blocks_ssrf_immediately(self, target_url: str):
        t0 = time.monotonic()
        status, _headers, body = self._raw_request(
            "POST",
            "/api/audit",
            headers={"Content-Type": "application/json"},
            body=json.dumps({"url": target_url}).encode("utf-8"),
        )
        elapsed = time.monotonic() - t0
        assert status in (400, 403), f"Expected 400/403 for {target_url}, got {status}: {body}"
        assert elapsed < 1.0, f"SSRF block took too long ({elapsed:.2f}s) for {target_url}"
        data = json.loads(body.decode("utf-8"))
        assert "response_headers" not in data
        assert "score" not in data
        assert "error" in data

    def test_post_audit_blocks_self_loopback(self):
        status, _headers, body = self._raw_request(
            "POST",
            "/api/audit",
            headers={"Content-Type": "application/json"},
            body=json.dumps({"url": f"http://127.0.0.1:{self.port}/health"}).encode("utf-8"),
        )
        assert status == 403
        data = json.loads(body.decode("utf-8"))
        assert "response_headers" not in data

    def test_directory_listing_and_path_traversal_return_403_json(self):
        for bad_path in ("/assets/", "/../package.json", "/%2e%2e/package.json", "/assets/../../package.json"):
            status, headers, body = self._raw_request("GET", bad_path)
            assert status == 403, f"Expected 403 for {bad_path}, got {status}"
            assert "application/json" in headers.get("content-type", "")
            data = json.loads(body.decode("utf-8"))
            assert data["status"] == 403

    def test_body_size_cap_413_and_bad_json_400(self):
        oversized = b"x" * (1_048_576 + 1024)
        status_413, _, body_413 = self._raw_request(
            "POST",
            "/api/audit",
            headers={"Content-Type": "application/json"},
            body=oversized,
        )
        assert status_413 == 413
        assert json.loads(body_413)["status"] == 413

        for ep in ("/api/audit", "/api/pwa/generate", "/api/og/generate", "/api/speculation", "/api/budget"):
            status_bad, _, _ = self._raw_request(
                "POST", ep, headers={"Content-Type": "application/json"}, body=b"{bad-json"
            )
            assert status_bad == 400, f"Malformed JSON on {ep} returned {status_bad}"

            status_arr, _, _ = self._raw_request(
                "POST", ep, headers={"Content-Type": "application/json"}, body=b"[1,2,3]"
            )
            assert status_arr == 400, f"Non-dict JSON on {ep} returned {status_arr}"

    def test_export_zip_sanitizes_bundle_type_and_supports_cwv_kit(self):
        status_bad, headers_bad, _ = self._raw_request(
            "POST",
            "/api/export-zip",
            headers={"Content-Type": "application/json"},
            body=json.dumps({"bundle_type": "pwa;test=1"}).encode("utf-8"),
        )
        assert status_bad == 400
        assert "content-disposition" not in headers_bad

        status_ok, headers_ok, body_ok = self._raw_request(
            "POST",
            "/api/export-zip",
            headers={"Content-Type": "application/json"},
            body=json.dumps({"bundle_type": "cwv_kit", "data": {"name": "Kit App"}}).encode("utf-8"),
        )
        assert status_ok == 200
        assert headers_ok.get("content-disposition") == 'attachment; filename="cwv-speed-cwv_kit-bundle.zip"'
        with zipfile.ZipFile(io.BytesIO(body_ok), "r") as zf:
            names = set(zf.namelist())
            assert {"budget.json", "speculation-rules.html", "_headers", "site.webmanifest", "sw.js"}.issubset(names)

    def test_readme_documented_endpoints_exist(self):
        s_plat, _, b_plat = self._raw_request("GET", "/api/platform")
        assert s_plat == 200
        assert "python" in json.loads(b_plat)

        s_tools, _, b_tools = self._raw_request("GET", "/api/tools")
        assert s_tools == 200
        tools_data = json.loads(b_tools)
        assert tools_data["tool_count"] == 8

        for ep, payload in (
            ("/api/cache", {"platform": "netlify"}),
            ("/api/pwa", {"name": "Alias App", "strategy": "cache-first"}),
            ("/api/og", {"title": "Alias OG", "description": "Desc"}),
        ):
            st, _, bd = self._raw_request(
                "POST", ep, headers={"Content-Type": "application/json"}, body=json.dumps(payload).encode("utf-8")
            )
            assert st == 200, f"POST {ep} failed with {st}: {bd}"
