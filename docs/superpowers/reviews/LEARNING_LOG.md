# Grok Learning Log — Sentinel adversarial patterns

> Append-only. 한 줄 패턴 위주. 비밀 금지.  
> 용도: 다음 적대 검증 세션의 검색 휴리스틱 + (선택) 평가/파인튜닝 후보 시드.  
> 베이스 모델 자동 학습을 보장하지 않는다 — **프로젝트 로컬 학습 루프**다.

형식:

```text
- YYYY-MM-DD | tag | severity | pattern | look_for
```

---

## Seed patterns (from Claude-era adversarial finds already in-repo)

이 저장소 역사에서 **이미 실측·수정된** 결함 패턴. Grok 2차 검증 시 회귀 여부를 우선 본다.

- 2026-07-12 | untrusted-html | critical | ApexCharts tooltip title used innerHTML with attacker-controlled mail labels | search: innerHTML, tooltip, dangerousHTML, chart label formatters on /report
- 2026-07-12 | path-sandbox-reparse | high | lexical Path.GetFullPath prefix check bypassed by junction/symlink under Root | search: reparse, junction, symlink, GetFullPath-only containment
- 2026-07-12 | schema-bool-default | medium | GUI always emitted false for untouched bool, overriding server default (files.report recursive) | search: bool? three-state, omit-when-unset, SchemaForm.ToJson
- 2026-07-12 | fail-soft-asymmetry | medium | settings Load fail-soft but Save threw → async void crash | search: Save without try/catch when Load is fail-soft
- 2026-07-12 | parse-never-throw | medium | ReportView top-level GetInt32 threw on fractional discriminator | search: GetInt32/GetInt64 on untrusted JSON discriminators; prefer TryGet*
- 2026-07-12 | slack-fence-breakout | high | untrusted subject can close ``` and inject mrkdwn pings/links | search: SlackNotifier, backticks, allowed_mentions absence, HTML entity order
- 2026-07-12 | secret-in-url-logging | high | Bot/webhook token in URL path logged by default HttpClient logging | search: RemoveAllLoggers on Telegram/Discord/Slack typed clients
- 2026-07-12 | auth-opt-in-policy | medium | [Authorize] alone breaks opt-in open dashboard | search: config-aware DefaultPolicy, DashboardAuthHandler
- 2026-07-12 | plugin-type-identity | high | plugin-bundled Abstractions.dll breaks ICapability type identity | search: PluginLoadContext returns null for Sentinel.Abstractions
- 2026-07-12 | schedule-host-fault | high | one schedule exception can StopHost via BackgroundService | search: per-schedule try/catch, ScheduleBuilder fail-soft
- 2026-07-12 | toctou-enum | medium | mid-scan vanished directory threw despite IgnoreInaccessible on files | search: DirectoryNotFound/Unauthorized on recursive enum roots
- 2026-07-12 | doc-drift | low | PROGRESS/BACKLOG claims lag merged main | search: test counts, branch status, residual vs fixed

## Grok-authored findings

(아래부터 실제 Grok 리뷰 후 append)

<!-- example
- 2026-07-13 | example-tag | medium | short pattern | where to look next time
-->
