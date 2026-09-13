# 라운드72 — 감사 **쓰기 경로** 전체 (불변조건 1 · B-132 착수 전)

- **대상**: `packages/core/src/audit/chain.ts` 의 `createFileAuditSink` —
  `probeWritable` · `append` · `writeAnchor` · `tailOf` · `readRaw`
- **수단**: `grok_build_delegate` · `sandbox: read-only` · **1축**
- **시점**: [B-132] 착수 **전**. 그 항목은 구멍 하나(앵커 쓰기)를 예측했고 **리눅스에서
  재현했다.** 고치기 전에 **형제가 더 있는지** 묻는다 — 하나씩 닫으면 라운드가 계속 는다.
- **묻는 것**: 부팅의 두 검사(`verify` · `probeWritable`)를 통과하고도 **첫 `append`
  에서 죽는** 배치가 또 있는가. 그리고 그 실패가 **어떤 상태를 남기는가.**

## 저자 사전 실측 (Docker · node:22-alpine · uid 1000)

    A 디렉터리 읽기전용 + 체인파일 존재  → 부팅 통과, append 가 **앵커**에서 EACCES
                                          남는 것: 체인 1줄 · 앵커 없음 · 다음 부팅 verify ok
    B 앵커파일만 읽기전용(유효)          → append **성공** (POSIX rename 은 대상 쓰기권한 불요)
    C 디렉터리 읽기전용 + 체인파일 없음  → probeWritable 이 **잡는다**

⚠ **이 호스트(Windows)는 디렉터리 읽기전용을 표현하지 못한다** — `chmod 0o555` 가 안 먹는다.
그래서 위 셋은 전부 Docker 로 쟀다.

<!-- 본문은 응답 회수 후 채운다 (grok-round §2: 껍데기를 위임 전에 만든다) -->
