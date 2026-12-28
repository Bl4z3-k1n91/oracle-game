# RAGtron Staged Concurrency & Load Test Report

Date: 2026-12-27  
Command: `node scripts/load-test.mjs`  
Environment: Windows (`win32`), Node.js `v24.4.1`, isolated temp SQLite WAL database (`dev-server.js`).

## Scope Distinction
This load test measures **ordinary HTTP/SQLite participant traffic** (each participant performs `POST /api/room join` + `GET /ragtron-workspace.html` + `POST /api/room get` concurrently). It **excludes** CPU/memory-intensive Docker grading.

## Measured Results

| Participants | Total Requests | Errors | Wall Time | Throughput | p50 Flow | p95 Flow | p99 Flow |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 10 | 30 | 0 | 41.2 ms | 727.7 req/s | 37.45 ms | 40.18 ms | 40.18 ms |
| 25 | 75 | 0 | 69.1 ms | 1,085.4 req/s | 64.97 ms | 66.92 ms | 66.92 ms |
| 50 | 150 | 0 | 127.7 ms | 1,174.6 req/s | 122.58 ms | 124.08 ms | 126.78 ms |
| 100 | 300 | 0 | 246.8 ms | 1,215.5 req/s | 226.84 ms | 242.11 ms | 242.87 ms |

## Docker Grading Capacity Note
- **R2 (prior PR #13 33-team synchronized load sim):** bounded queue cap `330`, `2` grading slots, `~12.25 jobs/min`, `297/297` accepted, `0` 503s, `1,490s` drain.
- **R3 & R4 (sequential workers):** ~1–2s per container in local Docker Desktop 29.7.2 during `scripts/verify-r3-r4-docker.mjs`.
- **Safe recommended LAN capacity on a single organizer host:** up to **33–50 teams** cleanly without saturation; HTTP API layer itself handled **100 concurrent participants** with `0` errors and `242 ms` p95 flow latency.
