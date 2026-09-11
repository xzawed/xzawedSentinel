# 라운드54 — 1-T Task 1·2 착지분 사후 검증

- **대상**: `packages/core/src/approve/grant.ts`(판별 유니온) · `packages/core/src/config/schema.ts`(`tunnels`)
- **수단**: `grok_build_delegate` · `sandbox: read-only` · `grok-4.6` · 세션 `01a09059`
- **시점**: 구현 **후**. 보안 경계를 건드렸으므로 필수(`CLAUDE.md` 일하는 방식 3)
- **묻는 것**: 판별 유니온이 런타임에 실제로 격리하는가 · 새 설정 표면이 무엇을 덜 막는가

**결론부터**: 판정은 `FIX-FIRST` 였고 옳았다. **착지한 게이트 1 이 공허했다** —
`find` 가 터널이면 무조건 `undefined` 를 주는 mutant 아래에서 15건이 전부 초록이었다.
그리고 내가 착수 전에 스스로 찾은 죽은 규칙 구멍은 **고치려던 방식으로는 절반만** 닫혔다.

## 착수 전 실측 (Claude)

Grok 프롬프트에 넣어 재유도를 막은 것들이다.

    grant 격리 (dist 빌드로 직접 확인)
      exec 민트 → 터널 조회      undefined
      다른 포트 / 다른 remoteHost undefined
      같은 튜플                   찾음

    cfg.tunnels 소비자           src 전체에 0 (슬라이스 중간이라 예상대로)
    example-config               27 passed
    npm run check 1,217 · integration 89

**그리고 내가 직접 구멍 하나를 찾았다**: `allowOpen` 에 `hosts[]` 에 없는 `hostId` 를
등재해도 **부팅이 통과했다.** 같은 파일이 `deadRuleIssue` 로 금지하는 클래스다
(B-31 · B-50 — "조용히 죽은 규칙보다 부팅 오류가 낫다").

## 발견

### R54-A4 · **착지한 게이트 1 이 공허했다** · HIGH · conf 95 — **재현됨 · 고쳤다**

Task 1 의 새 describe 다섯은 **전부 음성 단언**(`undefined`)이었다. Grok 이 지목한
mutant 를 직접 걸었다:

    find(scope) { if (scope.sourceKind === 'tunnel') return undefined; … }
    → 15건 전부 초록

즉 그 게이트는 **"터널 조회가 실패한다"** 만 증명했을 뿐, **정당한 터널 grant 가 실제로
동작한다**는 것은 한 번도 증명하지 않았다. 터널 grant 가 아예 작동하지 않는 구현도
통과한다 — **초록이 무엇의 초록인지 모르는 상태**다.

내가 dist 로 양성 경로를 **손으로는** 확인했는데(위 실측), **테스트가 그것을 잠그지
않았다.** 손으로 본 것은 다음 사람에게 남지 않는다.

처리: 양성 단언 셋을 추가했다 — 같은 튜플로 찾힌다 · 터널 grant 도 만료된다 ·
불완전 grant 도 **자기 모양으로는 찾힌다**(그래야 아래 음성이 "민트조차 안 됐다" 와
구별된다). 같은 mutant 를 다시 거니 **3건이 죽는다.**

### R54-A2 · 죽은 규칙 검사는 hostId 하나로 끝나지 않는다 · HIGH · conf 94 — **수용 · 고쳤다**

내가 계획한 fix(= `hostId` 존재 검사)는 **필요하지만 부족**하다고 Grok 이 지적했고 수용한다.
`superRefine` 에 넷을 건다:

| 검사 | 근거 |
|---|---|
| `hostId` 가 `hosts[]` 에 존재 | 없으면 **영원히 매칭되지 않는 규칙** |
| **NFC 로 비교** | 호스트 중복 검사·인벤토리 조회가 NFC 다. 여기만 바이트 비교하면 **부팅은 통과하고 매칭에서 갈린다** |
| `remoteHost` 의 NUL·고립 서로게이트 거부 | `pathUnderIssue` 와 같은 이유. NUL 은 C 층에서 문자열을 잘라 **검사한 값과 `forwardOut` 에 넘긴 값이 갈린다** |
| 같은 튜플 중복 거부 | 호스트 id 중복과 같은 클래스 |

**Grok 이 `*` 를 와일드카드로 단정하지 않고 UNVERIFIED 로 남긴 것은 옳다** — 근거 없이
거부 목록을 늘리지 않는다.

### R54-A2b · **내 NFC 테스트가 공허했다** — mutant 가 살아남았다 · **자기 발견**

`normalize('NFC')` 를 바이트 비교로 바꾼 mutant(M2)가 **살아남았다.** 원인은 픽스처였다:
`hosts[].id` 를 **NFD**, `allowOpen.hostId` 를 **NFC** 로 뒀는데, 집합이 이미 NFC 로
만들어지므로 **바이트 비교로도 맞는다.** 방향이 반대였다.

⚠ **같은 파일이 이 함정을 이미 적어 두었다**(`ID_NFC`/`ID_NFD` 주석, Grok 라운드8 M2):
*"두 글자가 눈으로 구분되지 않아 둘 다 NFC 가 되어도 아무도 모른다."* 읽고도 반복했다.

처리: `hosts` = NFC, `allowOpen` = NFD 로 뒤집고 `String.fromCharCode` 로 명시했다.
전제 단언(`H_NFD.normalize('NFC') === H_NFC`)도 함께 건다. 이제 M2 가 죽는다.

### R54-A3 · 검증만 되고 집행되지 않는 설정 · MEDIUM · conf 90 — **수용 · 기계 게이트로 처리**

`tunnels` 절은 스키마를 통과하는데 **읽는 코드가 없다**(실측: 소비자 0). 슬라이스 중간이라
정상이지만, 이 저장소에서 **스키마 통과는 운영 계약**이다 — 운영자가 절을 써 넣고
**게이트되었다고 믿을 수 있다.** `transfer.remoteRoots`(B-40)가 같은 자리에 있다.

Grok 의 제안은 "소비자가 착지하기 전까지 `tunnels` 를 `CONFIG_INVALID` 로 거절" 이었다.
**더 싼 쪽을 골랐다** — 임시 거절은 나중에 되돌려야 하지만, **커플링을 기계가 집행**하면
영구적이다:

> `forwardOut` 이 `src` 에 생기면 **같은 스위트에서 `allowOpen` 을 읽는 코드도 있어야 한다.**

⚠ **초판 가드가 공허했다 — 프로브로 내가 잡았다.** `allowOpen` 을 `src` 전체에서 찾았는데
`config/schema.ts` 가 그 필드를 **정의**하므로 항상 참이었다. `forwardOut` 을 심어도
초록이었다 — **그것이 바로 이 가드가 막으려던 상태다.** 정의 파일을 제외하도록 좁혔고,
다시 프로브하니 의도한 메시지로 빨개진다.

### R54-A1 · 유니온은 런타임에 새지 않는다 · LOW · conf 93 — **수용**

Grok 이 확인했다: 완전 튜플에 대한 **확대 매칭 없음**, exec↔터널 **충돌 없음**.
`canonicalJson` 이 중화하는 것은 **키 순서**와 **`undefined` 키**이고, 중화하지 **않는**
것은 추가 키 · `'5432'` vs `5432` · NFC/NFD `remoteHost` · 상속 프로퍼티다 —
전부 **miss 방향**(우회가 아니라 못 찾음)이다.

**Task 4 에 대한 경고로 받는다**: mint 와 find 가 서로 다른 리터럴로 조립되면 방금 준
창을 못 찾는다. 동결 튜플 **하나**에서 양쪽을 만든다.

### R54-A5 · 게이트 2 를 틀리게 쓰는 법 · HIGH · conf 96 — **수용 · 계획에 반영**

Task 4 를 이렇게 쓰면 **형태는 맞아 보이는데 피벗이 통과한다**:

- allowOpen · 툴 인자 · 기대값을 **전부 같은 리터럴**(`'127.0.0.1'`, 5432)로 두면,
  구현이 **요청 dst 를 그대로** 넣어도 초록이다.
- `forwardOut` 의 **4번째만** 보면 `args[3] === 5432`(설정 포트)라 항상 초록 — 라운드53이
  이미 잡은 이웃이다.
- `toHaveBeenCalled()` · `expect.any(String)` 도 같다.
- `Client.prototype.forwardOut` 만 스파이하고 구현이 `openssh_forwardOutStreamLocal` 을
  쓰면 **스파이는 0회인데 피벗은 산다.**

**최소로 위조 불가한 단언**: 설정과 요청을 **다른 센티널**로 둔다(설정 `'FROZEN-DST'`/5432 ·
요청 `'10.0.0.5'`/9999) 그리고 `calls[0][2] === frozen.remoteHost` **그리고**
`!== requested` 를 **둘 다** 본다. 계획 Task 4 에 그대로 적었다.

## 무너지지 않은 것

- 판별 유니온 + `sourceKind` 리터럴 유지 → exec/터널 HMAC 이 dist 에서 갈린다.
- `TunnelAllowSchema.strict()` 가 `bindAddress`·결측 `remoteHost`·문자열 포트를 거부한다.
- `tunnels` 부재 = `undefined` 가 잠겨 있다.
- 파이프라인은 아직 exec scope 만 민트한다.
- **Grok 이 이번엔 저장소에 쓰지 않았다**(`filesChanged: []`) — 라운드51·52의 사고 없음.

## 이 라운드에서 내가 만든 사고 셋

전부 **소스에 제어문자**를 넣었고 `repo-hygiene` 이 전부 잡았다. 원인은 하나다 —
**셸 heredoc·python 을 거쳐 소스를 쓰면 백슬래시가 한 겹 먹힌다**:

    schema.ts              키 구분자에 원시 NUL       → JSON.stringify 로 대체
    resolver-singleton.ts  정규식에 원시 BS(0x08) 2개 → 바이트 단위로 이스케이프 복원

계획 전역 제약이 **문서**에 대해 적어 둔 규칙("파이썬으로 쓰지 마라")이 **소스에도**
적용된다. 이후 `Edit`/`Write` 로 전환했고 그때부터 재발하지 않았다.

## 반영

| ID | 조치 |
|---|---|
| R54-A4 | 게이트 1 에 **양성 단언 3건** 추가 — mutant 가 이제 3건을 죽인다 |
| R54-A2 | `superRefine` 에 죽은 규칙 4검사. mutant 4종 중 3종 즉시 사멸 |
| R54-A2b | NFC 픽스처 방향 수정 → 남은 1종도 사멸 |
| R54-A3 | 터널 커플링 **구조 가드** 신설(+ 프로브로 공허성 제거) |
| R54-A5 | 계획 Task 4 에 **발산 센티널** 단언을 명시 |

## 판정

    LAND VERDICT: FIX-FIRST — 게이트 1 이 `find(tunnel)≡undefined` mutant 아래 초록이고,
    부팅이 죽은 allowOpen(NUL · NFC 저장 형태)을 받는다

**둘 다 고쳤다.** `npm run check` 1,227 passed.
