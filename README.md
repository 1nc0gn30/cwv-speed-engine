<div align="center">

# CWV Speed Engine

<p>Core Web Vitals audit, HTML transform, speculation-rules, PWA, and cache engine over a local REST API.</p>

[![version](https://img.shields.io/badge/version-2.7.0-blue?style=flat-square)](package.json)
[![license](https://img.shields.io/badge/license-MIT-green?style=flat-square)](LICENSE)
[![python](https://img.shields.io/badge/python-3.8%2B-yellow?style=flat-square)](pyproject.toml)
[![tests](https://img.shields.io/badge/tests-pytest-lightgrey?style=flat-square)](tests/)

</div>

## Metrics

| Version | CLI subcommands | MCP tools | Default bind |
| :---: | :---: | :---: | :---: |
| `2.7.0` | `13` | `8` | `127.0.0.1:8128` |

## 30-Second Quickstart

```bash
git clone https://github.com/1nc0gn30/cwv-speed-engine.git
cd cwv-speed-engine
python3 server.py --host 127.0.0.1 --port 8128
```

Open `http://127.0.0.1:8128`. Alternative entry points from [`package.json`](package.json):

```bash
python3 -m cwv_speed_engine.cli serve --port 8128   # npm start equivalent
node bin/cwv-speed.js audit ./public/index.html --json
```

```bash
PYTHONPATH=src python3 -m pytest -q                 # python suite (npm test)
node --test tests/test_frontend_engine.mjs          # JS engine suite
```

## How It Fits Together

```mermaid
flowchart LR
    SRC["./public/index.html"] --> AUDIT["cli audit / POST /api/audit"]
    AUDIT --> FIX["cli optimize / POST /api/optimize"]
    FIX --> RULES["cli speculation / POST /api/speculation"]
    RULES --> SHIP["cli pwa + cache / POST /api/pwa + /api/cache"]
    SHIP --> UI["Speed Studio :8128"]
```

## CLI and API

| Interface | Path / Command | Use |
| :--- | :--- | :--- |
| CLI | `audit <file\|url>` | Audit HTML or URL for LCP, CLS, INP, FCP, TTFB |
| CLI | `optimize <file> --output <file>` | Add dimensions, preload, lazy-load, defer scripts |
| CLI | `diff <base> <candidate> --json` | Score and metric delta between two files |
| CLI | `check <file> --min-score 85` | Gate: non-zero exit below threshold |
| CLI | `speculation <file> --aggressiveness balanced` | Emit `speculationrules` + `103 Early Hints` |
| CLI | `budget <file> --script-budget 170 --lighthouse` | Byte budgets over 3G / 4G / 5G, `budget.json` |
| CLI | `cache --framework netlify --days 365` | Headers for Netlify, Vercel, Nginx, Cloudflare, Next.js, Apache |
| CLI | `pwa --name "App" --theme-color "#047857"` | `site.webmanifest`, `sw.js`, `offline.html` |
| CLI | `og --title "T" --desc "D"` | OpenGraph, Twitter Card, JSON-LD tags |
| CLI | `serve --host 127.0.0.1 --port 8128` | Start Studio UI + REST API on loopback |
| CLI | `mcp` / `mcp --tools` / `mcp --config claude` | stdio JSON-RPC server, tool list, client config |
| CLI | `platform` / `--status` / `--version` | Runtime diagnostics, service status, version |
| API | `GET /health`, `/api/health` | Health and version (`2.7.0`) |
| API | `GET /api/platform`, `/api/tools` | Runtime diagnostics, 8 MCP tool schemas |
| API | `GET, POST /api/mcp/config` | Client configs: claude, cursor, cline, windsurf, zed |
| API | `POST /api/audit` | URL (SSRF-guarded) or HTML audit |
| API | `POST /api/optimize`, `/api/transform` | HTML transform |
| API | `POST /api/diff`, `/api/compare` | Baseline vs. candidate diff |
| API | `POST /api/speculation` | Speculation Rules + Early Hints |
| API | `GET, POST /api/budget` | Budget and transfer simulation |
| API | `GET, POST /api/cache`, `/api/cache/export` | Cache and header export |
| API | `POST /api/pwa`, `/api/pwa/generate` | Manifest, `sw.js`, `offline.html` |
| API | `POST /api/og`, `/api/og/generate` | Metadata tags |
| API | `POST /api/export-zip` | ZIP bundle: `pwa`, `optimized_html`, `starter`, `cwv_kit` |

MCP tools (`src/cwv_speed_engine/mcp_server.py`): `cwv_audit_site`, `cwv_optimize_html`, `cwv_generate_cache_config`, `cwv_generate_pwa`, `cwv_generate_og_card`, `cwv_diff_performance`, `cwv_generate_speculation_rules`, `cwv_audit_performance_budget`.

## Notes

- Python runtime: standard library only (3.8+); `electron` is a dev-only npm entry for the desktop shell.
- URL audits allow `http(s)` only, max 3 redirect hops, 2 MiB read cap, 5 s timeout; loopback and private ranges return `403`.
- CORS allows `:8128` and `:3000` origins only; no wildcard. POST bodies capped at 1 MiB.
- `Makefile` targets: `install`, `test`, `test-unit`, `audit`, `mcp`, `serve`, `lint`, `clean`. Note: `make serve` binds port `8095`, while `npm start` / `server.py` default to `8128`.

<details>
<summary>Repository tree</summary>

```
.
├── bin/
│   ├── cwv-speed.js          # node launcher (bin: cwv, cwv-speed)
│   ├── cwv-speed-engine      # PATH executable
│   └── cwv-speed-engine-tui  # Braille TUI
├── server.py                 # stdlib server, defaults 127.0.0.1:8128
├── src/cwv_speed_engine/
│   ├── cli.py                # 13 subcommands
│   ├── ui_server.py          # REST routes + static public/
│   ├── mcp_server.py         # 8 JSON-RPC tools
│   ├── analyzer.py           # LCP/CLS/INP/FCP/TTFB audit
│   ├── transformer.py        # HTML rewrite
│   ├── diff_engine.py        # baseline vs. candidate
│   ├── speculation_engine.py # speculation rules
│   ├── budget_simulator.py   # budgets + 3G/4G/5G
│   ├── loaf_analyzer.py      # main-thread blockers
│   ├── cache_rules.py        # edge cache headers
│   ├── pwa_builder.py        # manifest + sw.js
│   ├── og_builder.py         # metadata tags
│   ├── ci_gate.py            # check gate
│   ├── url_guard.py          # SSRF guard
│   └── compat.py             # platform compat
├── public/                   # Speed Studio static UI
├── tests/                    # pytest suite + 2 .mjs node tests
├── examples/                 # sample inputs
├── electron/main.cjs         # desktop shell (package.json main)
└── docs/                     # additional docs
```

</details>

## License

MIT — see [LICENSE](LICENSE). Engineered by Neal Frazier Tech ([@1nc0gn30](https://github.com/1nc0gn30)) · [NullAI Platform](https://nullai.tech).
