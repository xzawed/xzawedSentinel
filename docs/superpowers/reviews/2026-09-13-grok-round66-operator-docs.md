# 라운드66 — 운영자 문서의 주장 ↔ 코드 (B-125 사후)

- **대상**: `docs/operator-guide.md` §6·§6-1 · `examples/tunnel.config.json`
- **수단**: `grok_build_delegate` · `sandbox: read-only` · `effort: high` · 세션 `01a09917`
- **시점**: B-125 착지 직후. **운영자가 그대로 베끼는 표면**이라 사후 검증이 필수다
- **묻는 것**: 새로 쓴 문장 중 **코드와 다른 것**이 있는가

**판정: `DOCS-WRONG`.** 거짓 하나와 부정확 셋. **전부 방금 내가 쓴 문장이다** —
그리고 그중 하나는 **내가 직접 내린 범위 결정을 내가 일반화해서** 생긴 것이다.

## FALSE · `APPROVAL_UNAVAILABLE` 구별이 exec 에도 있는 것처럼 적었다

내가 쓴 문장:

> 클라이언트가 그 기능을 지원하지 않으면 … `APPROVAL_UNAVAILABLE` — 사람이 거부한 것
> (`APPROVAL_DENIED`)과 **코드가 다르다.**

**exec·shell 에서는 둘 다 `APPROVAL_DENIED` 다.** `elicit.ts:111-112` 가 실패를
`{kind:'decline'}` 으로 접고 `pipeline.ts:475-476` 이 non-accept 를 전부 `APPROVAL_DENIED`
로 만든다. 구별은 **터널만** 한다(`tunnel-elicit.ts:99`).

⚠ **그 범위를 정한 것이 나다.** Task 8 에서 `tunnel-elicit.ts:22-23` 에 이렇게 적었다:
*"`ApprovalAnswer` 자체는 넓히지 않는다 — exec 은 이 구별을 아직 안 쓰고…"*
그리고 며칠 뒤 가이드에 **일반 규칙처럼** 썼다. 이 세션이 네 번째로 만난 형태다 —
**문서가 코드보다 더 많이 주장한다.** 이번엔 코드 주석이 아니라 운영자 문서였다.

## IMPRECISE 셋

| 내가 쓴 것 | 실제 | 근거 |
|---|---|---|
| "`tunnels` 절이 없으면 **기능이 꺼진다**" | **툴은 그대로 등록된다.** 꺼지는 것은 open 이고 모델은 `ssh_tunnel_open` 을 계속 본다 | `register.ts:12` 가 `ALL_TOOLS` 를 고정 · `resolve.ts:56-57` |
| "포트는 **stderr 로만** 나온다" | MCP 반환에 없는 것은 맞다. 그러나 **`tunnel.bound` 감사 레코드가 싣는다** — 상태 파일을 읽는 사람은 본다 | `chain.ts:150-155` |
| "RFC 4254 로 구별된다" (열 때로 읽힌다) | 판정은 맞다. 그러나 **`open` 때가 아니다** — listen 은 성공하고, 로컬이 **실제로 붙을 때** `forwardOut` 실패가 stderr 로 간다 | `open.ts:177-183` · `286-295` |

세 번째가 운영자에게 가장 아프다: `psql` 이 즉시 끊기는데 `open` 은 초록이었으면
**어디를 봐야 하는지**를 문서가 안 알려 준 셈이다.

## CONFIRMED — Grok 이 실측으로 참이라고 한 것

- `maxConcurrent: 0` → `CONFIG_INVALID`(하한 1) · `8`·`5000` 은 범위 안 · 예제가 부팅한다
- **미등재는 묻지 않는다** — `resolve` 가 `createTunnelApprover` 보다 앞이고
  배선 테스트가 `askedCount === 0` 을 건다
- **셋 다 매칭한다.** `remoteHost`·`remotePort` 는 `===`, `hostId` 만 NFC(`sameHostId`) —
  즉 **"정규화하지 않는다" 는 `remoteHost` 에 대한 말**이고 문서가 그렇게 읽힌다
- `ssh_exec_shell` 은 항상 승인(`allowlist.ts:145-146`) · grant 탑승은 `sourceKind==='exec'` 뿐
- 6-1 표의 나머지 전부: 터널 툴 등록됨 · `trust add`/`list` 만 · `trust remove` 없음 ·
  SFTP 없음 · 풀 없음(연결마다 `connect`)

## 반영

넷 다 문장을 고쳤다. 코드 변경은 **0줄** — 틀린 것은 문서였다.

⚠ **`operator-guide.test.ts` 는 이 넷을 못 잡는다.** 그 게이트는 *"있는 툴을 없다고
말하지 않는다"* 하나만 센다. 오류 **코드**·감사 필드·타이밍 같은 주장은 기계가 유도할
자리가 없어서, 이번처럼 **사후 라운드가 유일한 그물**이다. 그 한계를 여기 적어 둔다.

    VERDICT: DOCS-WRONG — exec maps missing elicitation to APPROVAL_DENIED
    → 반영 후: 넷 다 수정. 코드는 옳았다.
