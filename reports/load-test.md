# 500-Phone Load & Chaos Simulation Report

- **Target URL**: `http://localhost:3000`
- **Duration**: 20.6s
- **Total HTTP Requests**: 2386
- **Errors (5xx / network)**: 0 (0.00%)
- **Max Concurrent DB Connections**: 6

## Latency

| Endpoint | p50 | p95 | p99 |
|---|---|---|---|
| `GET /api/state` | 276.1 ms | 388.1 ms | 415.4 ms |
| `POST /api/guess` | 294.1 ms | 526.6 ms | 567.7 ms |

## Assertions

| Check | Status | Detail |
|---|---|---|
| Phase 1: 300 initial joins | PASS | 300 joined |
| Phase 2: Part A atomic single winner (20 concurrent) | PASS | winners=1, status=matched |
| Phase 3: All 500 phones adopt new round/word | PASS | 500/500 adopted |
| Phase 4: Part B secrecy, feed & win | PASS | playerHidden=true, feedVisible=true, win=correct_and_won |
| Phase 5a: 100 late-joiner tickets <= 4 premarked | PASS | maxPremarked=4 |
| Phase 6: 50 killed clients recover identity | PASS | 50/50 recovered |
| Phase 5b: Housie finishes with 5 distinct prize winners | PASS | ended=true, winners=5, unique=5 |
| Error rate < 1% | PASS | 0.00% (0/2386) |
| /api/state p95 < 800ms | PASS | 388.1ms |
