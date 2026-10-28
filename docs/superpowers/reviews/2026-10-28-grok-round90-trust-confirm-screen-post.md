# 라운드90 — 호스트키 확인 화면이 저장되는 것과 같은가 (N3 사후 · 1축)

- **날짜**: 2026-10-28
- **축**: 단 하나 — **"`trust add` 의 모든 경로에서, 사람이 `y` 를 누를 때 화면에 있는 것이
  저장소에 들어가는 것과 같은가 — 그리고 화면이 사람을 잘못 이끌 수 있는 입력이 있는가"**
- **대상**: 커밋 a8bc3c3 · 6e42443 — `packages/mcp-server/src/trust-cli.ts`(200행) ·
  `packages/mcp-server/test/trust-cli.test.ts`(302행) · 연관 `packages/core/src/ssh/harvest.ts`(142행) ·
  `trust-store.ts`(255행) · `packages/mcp-server/src/cli.ts`(107행)
- **수단**: `grok_build_delegate` · `sandbox: read-only`
- **기준선**: `npm run check` 초록 (40 files · 1644 passed · 3 skipped · exit 0)
- **왜 필수인가**: 불변조건 2 의 유일한 복구 경로이고, 승인 화면은 사람이 읽는 표면이라
  **화면 ≠ 실제가 최대 위험**이다(`CLAUDE.md` 1-B · [B-110]).
- **세션**: `bc3bc26c-54f7-4738-90f8-8e8089b657c7` — 첫 위임이 **900초에 죽었고**, 같은 세션을
  이어 "더 실행하지 말고 보고만" 으로 회수했다(`/grok-round` 재시도 정책 · 시간 축).
- **저자의 독립 판독(위임 중, Grok 에게 주지 않음)**: "와이어 키 타입이 화면에 날것으로
  찍힌다" 를 의심했으나 **반증됐다** — `parseKeyType` 이 `^[A-Za-z0-9._@-]{1,64}$` 밖이면 빈
  문자열을 주고 수확기는 그때 수확하지 않는다(`key-blob.ts:14-32` · `harvest.ts:44-52`).
  지문 ↔ blob 결합은 `harvest.test.ts:37-38`·`:62` 가 잠근다. Grok 도 같은 두 점을 확인했다.

## 판정

> `VERDICT: the confirmation screen matches the stored record — YES`

연결된 모든 경로에서 `store.put` 이 쓰는 hostId · hostname · port · 키 타입 · 지문은 화면에
있던 것이다. 다만 **그것이 화면의 성질이 아니라 이웃 코드의 성질**인 자리가 셋 있었다(T1 ·
T3 · T4) — 그리고 시험이 그 셋을 못 봤다.

## 결과 — 전건 직접 재현함 (§5)

재현은 `dist` 의 `trustCommand` 를 직접 불러 **`readLine` 이 불리는 순간의 화면**과 저장
레코드를 나란히 찍었다(스크래치패드 `probe-r90.mjs`).

### T1 · 화면의 제시된 지문은 수확 결과의 필드다 · LOW · 재현됨

    [T1-lying-fingerprint-field] exit=0
        | "web1 (10.0.0.11:22) 가 제시한 호스트 키:"
        | "  ssh-ed25519  SHA256:LIE-NOT-THE-BLOB"
        saved=[{…"fp":"SHA256:YBfw2fGuF0bDjookCXduuliPcl5MlPLohvOk4gPV7R0"}]

수확기는 둘을 같은 Buffer 에서 만든다 — 그러므로 실사용에서는 갈리지 않는다. 그러나 그것은
`harvest.ts` 의 성질이지 **화면의 성질이 아니다.** 픽스처가 가짜 지문 문자열
(`'SHA256:AAAAlaterAAAA'`)이라 "화면이 blob 의 해시를 찍는다" 는 mutant 가 오히려 3건을 깼다 —
시험이 **필드를 찍으라고 강제**하고 있었다(Grok).

### T2 · 설정의 id · hostname 이 원문으로 찍힌다 · LOW · 일부 재현 · 일부 반박

    [T2-ipv6]            | "v6 (2001:db8::1:22) 가 제시한 호스트 키:"      saved h="2001:db8::1" p=22
    [T2-label-like-id]   | "  등록된 키  ssh-ed25519  SHA256:AAA (10.0.0.11:22) 가 제시한 호스트 키:"
    [T2-paren-hostname]  | "web1 (10.0.0.11) 등록된 키:22) 가 제시한 호스트 키:"

**IPv6 는 반영했다** — 포트가 주소의 마지막 마디로 읽혀 스펙 §6-4 의 `hostname:port` 가
화면에서 성립하지 않는다. **이름표 모양 id 와 괄호 든 hostname 은 반박했다**(아래).
제어문자 · BiDi · zero-width · U+2028/2029 는 설정 게이트가 이미 `CONFIG_INVALID` 로 막는다(Grok 확인).

### T3 · 저장소 `keyType` 의 개행이 「제시된 키」 줄을 심는다 · LOW · 재현됨

    [T3-stored-keytype-newline] --replace
        | "  등록된 키  ssh-ed25519"
        | "  제시된 키  ssh-ed25519  SHA256:FAKE  SHA256:YBfw…"     ← 진짜 등록된 지문이 여기로 밀렸다
        | "  제시된 키  ssh-ed25519  SHA256:PsUU…"

`TrustEntrySchema` 의 `keyType` 은 `z.string()` 이다. 상태 디렉터리 쓰기는 위협 모델 밖이다
([B-131]) — **그래서 이것은 공격 경로가 아니라 표시 원칙의 문제**로 다뤘다. 거절 화면은 이미
"등록된 키의 지문은 저장된 blob 에서 유도한다" 를 따랐는데, 타입만 필드를 찍고 있었다.

### T4 · 화면 또는 레코드를 바꾸는 mutant 셋이 초록이다 · MEDIUM · 재현됨

    T4a  --replace 머리줄에서만 hostname:port 를 지운다     SURVIVED  18 passed
    T4b  put 의 keyType 을 'not-shown' 으로                 SURVIVED  18 passed
    T4c  put 의 hostId 를 설정 id 가 아니라 argv 로          SURVIVED  18 passed

T4c 는 기존 NFD 시험이 `store.get` 으로 찾기 때문이다 — 정준 동치로 찾으니 argv 표기로 저장돼도
찾아진다.

## 반영 — TDD

    RED    trust-cli 4 failed | 21 passed (25)
           T1 첫 등록 · T1 --replace   'SHA256:LIE-NOT-THE-BLOB' 가 화면에 있다
           T3                          키 줄이 셋이다(가짜 「제시된 키」)
           T2                          'v6 (2001:db8::1:22)' — 대괄호 없음
    구현   keyLineOf(blob) — 타입은 parseKeyType · 지문은 sha256Fingerprint
           hostPortOf — isIPv6 면 [주소]:포트
           모든 화면(첫 등록 · 이미 등록 · 거절 · 교체 · 등록했다 · trust list)이 둘을 부른다
    GREEN  trust-cli 25 passed · 전체 1651 passed | 3 skipped · exit 0

기록 오라클(저장된 레코드의 식별 필드가 전부 확인 화면에 있다 — 첫 등록 · `--replace`)과
NFD 바이트 시험은 **지금 코드에서 초록**이고, 그것들의 RED 는 T4 mutant 다(아래).
픽스처는 SSH 와이어 모양 blob 으로 바꿨다 — 지문은 그 blob 의 해시다.

### mutation — 커밋 00a4bd2 위 · 원본을 메모리에서 되쓰고 바이트 대조 (`restored=true`)

    라운드90
      T1a 첫 등록 줄이 수확 결과의 필드를 찍는다          KILLED  1 failed
      T1b 「제시된 키」 줄이 필드를 찍는다                 KILLED  1 failed
      T3  「등록된 키」 줄이 저장소 keyType 을 찍는다       KILLED  1 failed
      T2  IPv6 를 감싸지 않는다                           KILLED  1 failed
      T4a --replace 머리줄에서만 hostname:port 를 지운다   KILLED  1 failed   (수정 전 SURVIVED)
      T4b put 의 keyType 을 'not-shown' 으로              KILLED  2 failed   (수정 전 SURVIVED)
      T4c put 의 hostId 를 argv 로                        KILLED  1 failed   (수정 전 SURVIVED)
    라운드89 N3 — 표시 헬퍼가 바뀌어 새 코드에 맞춰 다시 썼다
      E1  첫 등록의 키 줄을 지운다                         KILLED  4 failed
      M1  --replace 화면을 제시된 키 하나로                KILLED  2 failed
      M2  이름표는 두고 두 값을 맞바꾼다                   KILLED  3 failed
      M3  등록된 쪽 키 타입을 지운다                       KILLED  2 failed
      M5  거절 화면만 풀어 값을 맞바꾼다                   KILLED  1 failed

실셸 왕복도 따로 돌렸다(호스트키 경계를 건드렸으므로): `npm run test:integration` — Docker
29.9.2 · 8 files · 95 passed · exit 0(라운드88 기준선과 같은 수).

**T4 셋이 이 라운드의 값이다.** 라운드89 반영분은 "화면에 무엇이 있는가" 만 봤다 — 화면은
맞는데 **저장되는 것이 다른** mutant 는 그 단언들의 정의역 밖이었다. 대조 방향을 뒤집자
(레코드 → 화면) 셋 다 죽었다.

## 무너지지 않은 것 (Grok 확인)

- 키가 다른 등록 + `--replace` → 저장은 `web1 · 10.0.0.11 · 22 · ssh-rsa · 새 blob`. 확인 화면의
  옛 줄은 「등록된 키」 + 옛 blob 의 해시, 새 줄은 「제시된 키」 + 새 해시였다.
- 저장된 것이 없는 `--replace` 는 첫 등록과 같은 화면을 쓰고 그 키를 저장한다.
- NFC argv × NFD 설정 id → 저장된 코드포인트 `63 61 66 65 301` — 화면에 보인 그 id 다.
- `db1` 은 `10.0.0.12:2222` 를 보이고 그대로 저장했다(포트를 22 로 박지 않는다).
- 같은 blob 경로와 `--replace` 없는 불일치 경로는 `readLine` 을 부르지 않는다.
- `addedAt`·`addedBy` 는 확인 화면에 없다 — 식별이 아니라 메타데이터다.
- 와이어 키 타입은 줄을 깨지 못한다 — 개행 · ESC · 한글 · 공백 모두 `parseKeyType` 이 `""` 로
  떨어뜨리고, `ssh\ned25519` 로는 수확 자체가 안 된다(`harvested undefined`).
- hostname 의 개행 · CR · ESC · BiDi · ZWSP · U+2028/2029 는 `CONFIG_INVALID`
  (「제어문자·BiDi·zero-width 는 설정에 쓸 수 없다」).

## 저자 반박

- **T2 의 이름표 모양 id · 괄호 든 hostname.** 설정은 운영자가 쓰고, 설정을 쓸 수 있는 자는
  allowlist 도 쓸 수 있다 — 자기 확인 화면에 미끼를 심는 것은 위협이 아니다. 게이트가 막는
  것(제어문자 · BiDi · zero-width · 줄 구분자)은 **보이지 않는 위조**이고, 이것은 보이는
  문자다. 막으려면 hostname 문법을 좁혀야 하는데 그것은 호스트 지정 의미론의 변경이다.
- **T1 의 "다르면 프롬프트를 거절하라".** 화면을 blob 에서 그리면 화면 = 저장이 **구성으로**
  성립한다 — 필드와 blob 이 갈렸는지는 화면의 정확성에 더 이상 영향이 없다. 도달 경로가 없는
  거절 분기를 하나 더 두지 않았다.

## 저자 사고

1. **C1 구조 가드가 저자의 첫 구현을 물었다** — IPv6 판정을 `hostname.includes(':')` 로 썼고,
   `resolver-singleton.test.ts` 의 "호스트 이름에 부분 일치를 쓰는 곳이 없다" 가 빨갰다. 표시용이라
   조회가 아니지만 **이름을 바꿔 가드를 피하지 않았다** — 묻고 싶은 것은 "IPv6 인가" 였으므로
   `isIPv6` 가 더 정확한 술어였다.
