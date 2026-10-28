# 라운드98 — 1-C 결정 문안 사후: 착지한 문장이 결정한 것만 말하는가 (1축)

- **날짜**: 2026-10-29
- **축**: 단 하나 — **"커밋 `d4ec808` 이 착지시킨 결정 문안(불변조건 1·8 의 새 문장 · GOVERNANCE §2-2 ·
  스펙 §4-2·§5-1·§6-2·§9-19·§10-2 · 결정 메모 · B-153~159)이 소유자가 고른 것만 말하는가 — 과장 ·
  다른 문서·코드와의 모순 · 그리고 §2-2 가 「막는 것」으로 적은 임시 이름 + `posix-rename` 이 실제로 버티는가"**
- **대상**: `git show d4ec808` (7 파일)
- **수단**: `grok_build_delegate` · `sandbox: read-only` · 라운드96·97 세션 `99f4349c-dfb0-431a-ad75-eab5024f9c1a`
  을 이어서
- **기준선**: 브랜치 `1c-owner-decisions` = `d4ec808` · `npm run check` EXIT=0 (41 files · 1674 passed · 6 skipped)
- **왜 붙이는가**: 헌법 문안이고, §2-2 의 「막는 것」 한 줄은 **Grok 이 검증하지 않은 저자 실측**이다.

## 판정

> `VERDICT: text matches decisions = NO; rename remedy holds = NO; must-fix = R98-1 R98-2 R98-3`

**첫 위임은 900초 타임아웃에 죽었다** — 축은 하나였지만 (a)~(d) 넷과 실 sshd 실측을 같이 줬다. [B-86]
처방대로 같은 세션을 이어 "명령 없이 보고만" 을 요구했고 1턴에 회수했다. **결정이 틀린 것이 아니라 착지
문장이 결정보다 넓었다** — 셋 다 그 꼴이다. 셋 다 호스트에서 재현했다(`r98-repro.mjs`, 실 sshd).

## 결과

### R98-1 · 「막는 것」이 미리 깔린 링크를 `realpath` 에 맡겼다 — 하드 링크는 못 본다 · HIGH · conf 91

- **위치**: `GOVERNANCE.md` §2-2 「막는 것」 첫 줄 · 메모 · 스펙 §6-2 의 "업로드 덮어쓰기는 …"(덮어쓰기에만 rename).
- **주장 대 사실**: 심볼릭 링크는 `realpath` 가 푼다. **하드 링크는 안이라고 답한다.** 그리고 문장은 "덮어쓰기"
  에만 rename 을 걸어, `realpath` 가 이미 받아 준 이름을 빌더가 `w` 로 열 여지를 남겼다.
- **재현**:

      realpath hl1 -> /home/tester/jail/hl1
      [w] write hl1 -> WROTE ; out/s1 = PWNED-HARDLINK
      [tmp+rename] wx tmp -> WROTE ; rename -> RENAMED ; out/s2 = SECRET-s2 ; hl2 = NEW-VIA-RENAME ; s2 links = 1

  **처방은 버텼다** — rename 은 이름을 바꾸지 inode 에 쓰지 않는다. 틀린 것은 문장이었다.
- **수정**: 「막는 것」을 둘로 — 심볼릭 링크는 `realpath`, 대상 이름의 링크(심볼릭·하드)는 rename. 스펙 §6-2 ·
  메모가 **모든 업로드**(새 파일 포함)를 임시 이름 + rename 으로 적는다.

### R98-2 · `wx` 뒤 rename 전에 임시 이름을 바꾸면 rename 은 성공하고 승인된 바이트는 사라진다 · HIGH · conf 93

- **위치**: `GOVERNANCE.md` §2-2 「못 막는 것」(중간 디렉터리 하나만 적었다).
- **주장 대 사실**: "마지막 조각은 닫힌다" 는 **대상** 이름에 대해서만 참이다. 임시 이름이 **두 번째 마지막
  조각**이다. Grok 실측: 미리 깔린 임시 이름(링크 · 끊어진 링크 · fifo · 디렉터리)은 전부 `code=4` 로 닫혔다
  (fifo 는 멈추지 않았다) — 구멍은 `wx` **뒤의** 틈이다.
- **재현**:

      [symlink]  wx=WROTE rename=RENAMED -> target is symlink, content=SECRET-s3, approved bytes anywhere? no
      [hardlink] wx=WROTE rename=RENAMED -> target is file, content=SECRET-s3, approved bytes anywhere? no

  밖의 바이트는 이 호출에서 바뀌지 않았다. 그러나 **호출은 성공을 돌려주고** 승인된 경로는 밖의 inode 를
  가리킨다 — fail-open 이다.
- **수정**: 닫지 않고 「못 막는 것」 ② 로 선언(루트 아래를 쓸 수 있는 자가 필요하다 — §2-2 가 범위 밖으로 둔
  주체). rename 의 성공을 "승인된 바이트가 그 경로에 있다" 로 기록하지 않는다(메모 착수 게이트 2 · B-154).

### R98-3 · 불변조건 8 의 새 문장이 "전송까지" 넓혔다고 적었다 · MEDIUM · conf 80

- **위치**: `GOVERNANCE.md` 불변조건 8 새 문장 · 메모 결정 표 4 · B-156.
- **주장 대 사실**: 결정 4 의 본문은 업로드뿐이다. 다운로드에는 **승인된 바이트가 없다** — 글자 그대로 읽으면
  다른 무엇을 해시하고 그것을 "승인된" 값이라 부르게 된다.
- **원인은 저자다** — 소유자에게 올린 선택지 문구가 "불변조건 8을 **전송까지** 넓히는 문장이 붙는다" 였다.
  소유자가 고른 내용(업로드 바이트를 한 번 읽어 묶는다)은 바뀌지 않는다 — **문장의 범위**만 좁힌다.
- **수정**: "업로드의 바이트까지 — 다운로드는 정의역이 아니다".

### 저자 파생 · 다운로드 쪽 하드 링크 (재현 · Grok 미보고)

R98-1 의 다운로드 쪽 짝이다. 루트 안의 하드 링크가 **밖의 바이트를 읽힌다**:

    realpath hl4 -> /home/tester/jail/hl4 ; read hl4 -> SECRET-s4
    SFTP lstat attrs keys: ["mode","uid","gid","size","atime","mtime","extended"] ; nlink on host: 2

SFTP v3 속성에 링크 수가 없어 **감지할 수단도 없다.** 「못 막는 것」 ③ 으로 선언했다 — 역시 루트 아래를
쓸 수 있는 자가 필요하다.

## 무너지지 않은 것 (Grok 재측정)

- 저자의 대상 사례 다섯 — 파일 링크는 일반 파일로 바뀌고 밖의 비밀은 그대로 · 디렉터리 대상은 `code=4` 와
  남는 임시 파일(메모가 이미 치우라고 적었다) · 표준 `SSH_FXP_RENAME` 은 있는 대상에 `code=4`.
- 모드 `600` → `644` · root 소유 `600` 은 `w` 가 `code=3 Permission denied` 인데 rename 은 `OK`(tester ·
  `644`) — 메모가 이미 모드·소유자를 잃는다고 적었다.
- 확장 키를 지우면 `Server does not support this extended request` 를 **보내기 전에** 던진다(`SFTP.js:1319`) —
  폴백 없음, fail-closed.
- 다른 문서: 스펙 §3 · §8 재시도 행 · §10-1 T3 · README 두 벌 · `SECURITY.md` · `HANDOFF.md` 는 기각된 전송
  규칙을 되풀이하지 않는다. `types.ts:4-5` 는 `realpath` 를 감사 앞에 두지 않는다. 스펙 §6-2 첫 문단은 옛
  문장으로 시작하지만 아래 항목들이 정규 루트와 양쪽 `realpath` 를 요구해, **절 전체로는** 기각된 (나) 를 짓지 않는다.
- **측정하지 못한 것**: 확장을 광고하고 잘못 구현한 서버 · 마운트를 넘는 rename(`mount -t tmpfs` →
  `permission denied`).

## 저자 사고

1. **§2-2 의 「막는 것」을 내 실측 하나로 단정했다.** 대상 링크 넷(파일 · 파일 링크 · 디렉터리 · 디렉터리
   링크)을 쟀고 **하드 링크와 임시 이름 자체는 재지 않았다** — 잰 것의 바깥을 "막는다" 로 적었다. 라운드98 을
   붙인 이유가 정확히 그 한 줄이었고, 그 한 줄이 무너졌다.
2. **소유자에게 올린 선택지 문구가 결정보다 넓었다**(R98-3). 선택지 설명은 사람이 읽는 표면이다 —
   B-110 이 승인 화면에서 겪은 "화면 ≠ 실제" 가 결정 질문에서 한 번 더 났다.
