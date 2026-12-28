# RAGtron Security Audit

Date: 2026-12-27  
Repository: `D:\oracle-game` (`883f68b` + current working tree)

## Summary of Controls & Findings

| Severity | Finding | Status | Evidence |
| --- | --- | --- | --- |
| High | Unresolved R3/R4 `zip-read.js` lacked CRC-32, duplicate, symlink, encryption, and strict UTF-8 checks | **Fixed** | Hardened `events/ragtron/zip-read.js`; verified in `tests/r3-r4-security-audit.test.mjs` |
| Medium | `dev-server.js` lacked baseline HTTP security headers & global API `Cache-Control: no-store` | **Fixed** | Added `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, `X-Frame-Options: DENY`, `Cache-Control: no-store` |
| Medium | R4 Red evidence accepted ASCII control characters (including `\x00`) | **Fixed** | Rejected in `events/ragtron/round-four-evidence.js`; tested in `tests/ragtron-r4-red-edge-cases.test.mjs` |
| Medium | R4 Red unscored state could be misread as `0` points | **Fixed** | Explicit `scoringStatus: "awaiting_official_rubric"` in API & UI |
| Informational | `dev-server.js` binds HTTP (not TLS); intended for trusted campus LAN or behind TLS reverse proxy | **Documented** | See `docs/RAGTRON_PRODUCTION_DEPLOYMENT.md` |
| Informational | R2/R3/R4 Docker sandboxes run `--network none --read-only --cap-drop ALL --security-opt no-new-privileges --user 65534:65534` with CPU/RAM/PID/tmpfs limits and read-only mounts | **Verified** | Verified in real Docker E2E & unit tests |
| Informational | No `eval()` / dynamic code execution in Node.js or browser workspace compilers | **Verified** | Static inspection of `public/r3-compiler.js`, `public/r4-compiler.js`, `public/ragtron-workspace.js` |
| Informational | Secret leak scan: only `.env.example` tracked; `data/private/` and `*.sqlite` ignored | **Verified** | `git ls-files` + `.github/workflows/ci.yml` check |

## Docker Sandbox Verification Matrix
- **No `--privileged`, no `--network host`, no `seccomp=unconfined`, no `docker.sock` mount.**
- **R2 (`trusted_evaluator.py`):** separated untrusted sandbox container per check, no hidden tests mounted, no variant secret or env vars injected.
- **R3 (`grade_r3.py`):** 1 CPU, 512 MiB RAM, 64 PIDs, 32 MiB `noexec,nosuid` `/tmp`, 45s timeout, `docker rm -f` cleanup.
- **R4 (`grade_r4.py`):** `--pull never`, `--log-driver none`, 1 CPU, 256 MiB RAM, 32 PIDs, 16 MiB `noexec,nosuid` `/tmp`, 256 KiB stdout cap, 30s timeout, `docker rm -f` cleanup.
