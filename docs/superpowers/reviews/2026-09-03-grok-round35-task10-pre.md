# 라운드35 — Task 10 사전 검증 (출력 봉투 + taint 세션)

> **껍데기를 위임 전에 만든다**(`/grok-round` §2). 본문은 응답 회수 · 직접 재현 뒤에 채운다.

## 대상

계획의 **Task 10 절 — 312~566행(255행)**. 미착수이므로 스니펫이 곧 다음에 타이핑될 코드다.

사전 필수 셋(7·9·11)에 Task 10 은 없다. 그래도 붙이는 이유는 **지금까지 사전 라운드가
매번 `NO` 를 냈기 때문**이다(29 · 31 · 33). 그리고 이 태스크는 스펙이 "조사한 13개 구현 중
0개가 하는 일" 이라고 적은 자리 — 참고할 선례가 없다는 뜻이다.

산출 예정물: `packages/core/src/output/envelope.ts` · `taint/session.ts` ·
`packages/core/test/envelope.test.ts`.

## 수단

`grok_build_delegate` · `read-only` · **공격 축 셋**. 넷 이상은 라운드30에서 타임아웃을 실측했다.

## 저자가 먼저 실측한 것 (재보고 금지)

- `npm run check` 초록 · 18 파일 · 862 passed + 2 skipped
- **`'INTERNAL'` 이 `SentinelErrorCode` 유니온에 없다**(실측: `grep -c INTERNAL errors.ts` → 0).
  계획이 이미 "착수 시 먼저 할 것" 으로 적었고, `error-codes.test.ts` 표에도 한 줄이 필요하다.
- 스니펫이 `SentinelError` 를 import 하지 않는다 — 계획이 경고한 클래스이고 `tsc` 가 문다.
- **여는 태그가 속성값을 이스케이프 없이 보간한다.** `host="${opts.hostId}"` 이고
  `HostSchema` 의 `id` 는 `z.string().min(1)` 뿐이라 **문자 제한이 없다**(실측) —
  따옴표가 든 `id` 로 속성을 위조할 수 있다. 이것은 내가 찾았으니 재보고하지 마라.
