# Adversarial Review — TEMPLATE

> 복사해 `YYYY-MM-DD-<slug>.md`로 저장. 비밀(API 키, 토큰, 비밀번호) 금지.

```yaml
---
date: YYYY-MM-DD
reviewer: grok
target: pr|branch|local|baseline
ref: ""          # e.g. PR #27, feat/foo, main@sha
slice_or_topic: ""
spec: ""         # path to design doc if any
claude_self_verify: unknown|pass|fail|partial
build: not_run|pass|fail
unit_tests: not_run|pass|fail   # e.g. 255/255
e2e: not_run|pass|fail|skip
verdict: approve|approve-with-nits|request-changes
---
```

## Summary

(2–5문장: 무엇을 봤는지, 지배적 위험, 머지 권고 한 줄)

## Threat / trust notes

- Trust boundary touched: (auth, plugins, untrusted mail text, path sandbox, HTML/JS, secrets logging, …)
- Assumed attacker: (none / local user / network client / malicious mail subject / malicious plugin …)

## Issues

### Issue 1 — Severity: critical|high|medium|low|nit

- **Area:** security|correctness|reliability|contract|docs|tests|ops
- **File:** path:line (or n/a)
- **Repro:** steps or “static analysis only”
- **Why Claude’s pass may have missed it:** (shared checklist blind spot, out-of-slice, etc.)
- **Expected:** …
- **Suggestion for Claude:** …
- **Learning tag:** e.g. `untrusted-html`, `fail-soft-asymmetry`, `doc-drift`

(이슈 없으면 “None.”)

## Contract & docs drift

- CLAUDE.md / README / BACKLOG / PROGRESS 불일치:
- 테스트 수·슬라이스 상태 주장 vs 실측:

## What was deliberately not checked

(시간/범위 한계 — 정직하게)

## Learning extract (copy into LEARNING_LOG.md)

```
- date: YYYY-MM-DD | tag: <learning-tag> | severity: <s> | one-line pattern | anti-pattern to search next time
```
