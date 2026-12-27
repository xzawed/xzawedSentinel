# 라운드113 — exec 이 끝났다고 말하는 조건 (1축 · 구현 전)

- **날짜**: 2026-12-27
- **축**: 단 하나 — **"새 결말 규칙에서, 끝나지 않은 명령을 끝났다고 말하거나 끝난 명령을 끝없이 붙드는 순서가 있는가"**
- **대상**: B-167 · B-184 · `packages/core/src/ssh/collect.ts` · `exec.ts`
- **수단**: `grok_build_delegate` · `sandbox: read-only` · 세션 `fa4ee282-f045-41a7-a38b-fb4b0fa46d67`(12턴)

## 왜

2026-12-27 감사가 찾았고 저자가 실물 sshd(dash · bash · ash)에서 재현했다. 등록부에는 없던 결함이다.

    exec >/dev/null 2>&1; sleep 3; exit 9     1.3초 · exitCode null · timedOut false     (셋 다)
    sleep 3 >/dev/null 2>&1                   dash · ash 는 1.3초 · null, bash 는 3.3초 · 0
    sleep 3; exit 9                           3.3초 · 9

sshd 는 출력 파이프를 쥔 쪽이 없어지면 EOF 를 보낸다. 수집기는 그것을 명령의 끝으로 읽고 1초만 기다렸다. B-117 이 그 1초를
넣을 때의 전제("exit-status 는 오는 중이다")가 이 명령들에서는 거짓이다.

## 판정

> `VERDICT: the rules are safe - NO`

| 발견 | 처분 |
|---|---|
| 래치가 exit 을 잡은 채 stdout 의 `end` 가 오면, 바로 끝낼 때 아직 안 읽은 stderr 가 사라진다 | **맞다.** 그 경로에 한 틱을 주는 지금 코드를 그대로 둔다. stderr 쪽을 보는 시험이 없어서 더했고, 즉시 끝내는 mutant 가 거기서 죽는다 |

다른 열 순서(이른 EOF · 나중 exit · close 만 · 자식이 파이프를 쥔 경우 · 끊김 · 취소 · 시한)는 무너지지 않았다고 답했다(읽기로 확인).
