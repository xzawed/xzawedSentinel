# 라운드82 — 설정이 기만 코드포인트를 통과시킨다 (B-129)

**대상**: `packages/core/src/config/schema.ts` 의 문자열 필드. `HostSchema` 의 `id`·
`hostname` 이 `z.string().min(1)` 뿐이라 **NUL·BiDi·zero-width 가 부팅을 통과한다** —
불변조건 9("위험한 설정은 부팅을 통과하지 않는다")의 정의역이다.

**수단**: Grok 적대 검증 1축(`read-only`, 900초). 전건 저자 재현.

**결론**: 네 축 전부 확정. Grok 이 **`hostname` 을 이론에서 실제 공격 경로로 바꿨고**,
B-129 본문이 적어 둔 테스트 계획이 **공모 오라클**임을 지목했다.

**앞선 결정**: [라운드80](2026-09-16-grok-round80-doc-code-divergence.md) 이 배치를
정했다 — 술어 하나를 공용으로 빼고 이스케이퍼 셋은 각자 남긴다. 이 라운드는 그 결정을
소비하고 남은 판단(어느 필드 · 어느 코드포인트 · 어디에 두나)을 물었다.

## 저자 실측 — 지금 무엇이 통과하나

`parseConfig` 를 직접 불러 필드 × 표본을 전수로 쟀다.

    필드                        NUL   RLO   ZWSP  ZWNJ
    hosts[].id                  통과  통과  통과  통과
    hosts[].hostname            통과  통과  통과  통과
    hosts[].user                통과  통과  통과  통과
    auth.identityFile           통과  통과  통과  통과
    argPattern                  통과  통과  통과  통과
    argv0 · arg · pathUnder     거부  통과  통과  통과    ← 와이어 정의역이 NUL 만 본다
    tunnels.remoteHost          거부  통과  통과  통과
    tunnels.hostId              거부  거부  거부  거부    ← 죽은 규칙 검사에 우연히 걸린다
    tenantId                    거부  거부  거부  거부    ← 정규식이 닫는다

`tunnels.hostId` 가 막히는 것은 **위생 검사가 아니라 우연**이다 — `hosts[].id` 에 없는
값이라 죽은 규칙으로 거부된다.

## A1 필드 전수 — 여덟을 거부한다

`id` · `hostname` · `user` · `identityFile` · `argv0` · `arg` · `pathUnder` ·
`remoteHost`. 각각이 **사람이 읽는 표면**(승인 화면 · 운영자 stderr · 감사 · 봉투)이나
**연결 문자열**(ssh2 `host`·`username`, `forwardOut` dst)로 간다.

걸지 않은 것 셋과 이유:

- `tenantId` — 정규식이 이미 닫는다(실측: 표본 전부 거부). 두 번 거는 것은 술어를 둘로
  만드는 일이다.
- `argPattern` — 정규식 **소스**다. 연결 문자열도 사람이 읽는 이름도 아니고, 인자에
  기만 코드포인트가 오면 **와이어가 먼저 거부**한다.
- `transfer.*` — C단계 전송 툴이 아직 없다. 소비처가 생기는 날 [B-40] 과 같이 본다.

## A2 코드포인트 범위 — 전면 거부가 옳다. 이건 이론이 아니다

Grok 이 이 라운드의 핵심을 여기서 냈다. 저자가 재현했다:

    domainToASCII('exam<ZWSP>ple.com')  →  'example.com'
    domainToASCII('10.0.0.11<ZWSP>')    →  '10.0.0.11'
    domainToASCII('exam<ZWNJ>ple.com')  →  ''            (ASCII+ZWNJ 는 죽는다)
    domainToASCII('نام<ZWNJ>ه.example') →  'xn--mgb4dbg8904a.example'  (CONTEXTJ 는 산다)

`hostname` 은 ssh2 에 **리터럴로** 가고 Node 가 DNS 로 푼다. 그 경로의 IDNA 매핑이
**zero-width 를 지운다.** 즉 설정의 두 값이 **같은 곳에 접속**하는데, 신뢰 저장소는
원시 문자열로 키잉한다([라운드81](2026-09-16-grok-round81-nfc-keying.md) 이 `hostId` 만
정준화했고 `hostname` 은 퓨니코드 접힘 위험 때문에 **의도적으로** 두었다).
한 호스트에 **두 개의 신뢰 슬롯**이 생기고 승인 화면과 감사는 눈에 같은 이름을 보여준다.

**ZWNJ·ZWJ 도 거부한다.** 페르시아·인도계 IDN 에서 합법이지만, 예외를 만들면 술어가
둘로 갈리고(C1 클래스) ASCII+ZWNJ 는 어차피 `EINVAL` 로 죽는 **죽은 통과**가 된다.
비용은 "CONTEXTJ IDN 은 punycode 로 적으라" 하나이고, 오탐 가드가 punycode 를 잠근다.

⚠ **`domainToASCII(h) !== ''` 로 게이트하면 안 된다** — 그것은 ZWSP 공격을 **통과시킨다**
(매핑이 성공하므로). Grok 이 이 함정을 짚었다.

⚠ **거부지 스트립이 아니다.** 지우면 두 이름이 **합쳐지고** 파일과 로드된 설정이
갈린다. 불변조건 9 는 부분 로드를 금지한다.

## A3 배치 — leaf 모듈. C1 가드는 안 걸린다

`packages/core/src/text/deceptive.ts`. **아무것도 import 하지 않는다** — 설정 게이트가
쓰므로 무엇이든 끌어오면 `schema → inventory → load → schema` 순환에 얹힌다.

`resolver-singleton.test.ts` 의 C1 가드는 `normalize('NF…')` 만 본다(라운드81 이 확인).
위생 술어는 정규화를 하지 않으므로 걸리지 않는다 — 재현했다.

`display.ts` 는 mcp-server 라 `@sentinel-ssh/core` 를 거쳐야 한다. `hasDeceptive` 와
`deceptiveMatcher` 둘을 부팅 술어 무리(`isValidTenantId` 옆)에 올렸다.

## A4 오라클 공모 — B-129 본문이 함정이었다

Grok 이 지목했다. B-129 가 적어 둔 테스트는 **"NUL hostname → `CONFIG_INVALID` · 평범한
호스트는 통과"** 였다. 그것만 걸면 `wireEncodableIssue`(NUL·surrogate 전용)를 한 필드에
부르는 mutant 가 **초록으로 산다** — 그리고 ZWSP 는 그대로 DNS 매핑을 탄다.

버그를 정상으로 잠근 기존 오라클은 **없었다**(재현: `host-key.test.ts` 의 NUL 테스트는
신뢰 저장소 대상이지 `parseConfig` 가 아니다). 이 저장소가 여섯 번 겪은 형태가 이번에는
아니었다.

그래서 테스트는 **술어를 import 하지 않고 코드포인트 리터럴 여덟 개**를 쓰고, 필드
여덟과 곱해 전수로 건다. 그리고 IDNA 매핑 자체를 **특성화**로 박았다 — 그 단언이
깨지면 Node 의 매핑이 바뀐 것이고, 그때 거부의 **근거**를 다시 봐야 한다.

## 저자가 겪은 것 — 술어가 평범한 글자를 물었다

첫 구현은 소스를 **문자열**로 적었다(`'[\\p{Cc}…]'`). 편집 도구가 백슬래시를 한 겹
삼켜 정규식이 `[p{Cc}…]` 가 됐고, 문자 `p` 를 물었다. 실측: **정상 설정 261건이
거부됐다** — `user: 'deploy'` 와 `argv0: 'uptime'` 에 `p` 가 있었다.

오탐 가드가 그것을 잡았다. **거부 테스트만 있었다면 초록이었을 것이다** — 잘못된 술어는
"전부 거부" 쪽으로 틀렸기 때문이다. 구현은 정규식 **리터럴**로 바꿨고 `DECEPTIVE_SOURCE`
는 그 리터럴의 `.source` 다.

## 무너지지 않은 것

- 세 이스케이퍼의 **표기 계약** — 봉투는 여전히 `&#x…;`, `forAuditDetail` 은 감싸지
  않은 백슬래시-u, `forMessage`·`forApprovalDisplay` 는 JSON 으로 감싼다. 합치지 않았다.
- `wire/quote.ts` 의 와이어 정의역 — 별개 술어이고 그대로다. 설정 게이트가 그것을
  대체하지 않는다(둘은 다른 질문에 답한다).
- `canonicalHostId`(라운드81) — 이 라운드는 정규화를 건드리지 않았다.
- 비ASCII 설정 — 한글·그리스·이모지·IDN·punycode 전부 통과한다.

## 반영 — TDD

RED 를 눈으로 확인했다(60건 실패 = 필드 8 × 표본 8 − 이미 거부되던 4).
mutant 6종 사멸:

    M1  술어를 항상 false 로                      죽음
    M2  집합에서 \p{Cf} 제거                      죽음 (RLO·ZWSP·ZWNJ 팔)
    M3  id 에서 refine 제거                       죽음 (필드 전수라 한 칸만 빼도 죽는다)
    M4  matcher 가 공유 객체를 반환                **처음엔 살아남았다** → 아래
    M5  봉투가 집합을 복제                        죽음 (정의 단일성 가드)
    M6  한 필드만 거는 구현                       M3 과 같은 자리

⚠ **M4 가 라운드의 두 번째 소득이다.** `deceptiveMatcher()` 가 모듈 상수를 돌려주게
바꿔도 **308건이 전부 초록**이었다. 오늘의 소비처가 `.replace()` 만 쓰고 그것이
`lastIndex` 를 리셋하기 때문이다 — 즉 **증상이 없는 계약 위반**이다. 누군가 `.test()` 를
쓰는 순간 호출 순서로 답이 바뀐다. `deceptive.test.ts` 가 그 계약을 잠갔고 mutant 는
이제 죽는다.

## 기계 게이트 — 정의 단일성

`resolver-singleton.test.ts` 에 추가했다. **정규식 리터럴 안의** `\p{Cc}`/`\p{Cf}` 가
술어 모듈 밖에 있으면 빨강이다.

주석이 집합을 **인용**하는 것은 정상이고(`display.ts` 가 라운드28 의 근거를 적는다)
막으면 그 주석을 쓸 수 없다 — `doc-integrity` 가 행번호 앵커에서 백틱을 벗기는 것과
같은 자리다. 탐지기 자기 검사가 정의와 인용을 실제로 가르는지 본다.

## 곁가지 — 저장소 자신이 같은 결함을 갖고 있었다

`deceptive.test.ts` 를 쓰면서 편집 도구가 `\u0000` 을 **실제 NUL** 로 썼고 git 이 그
파일을 **바이너리로** 봤다. 그래서 저장소 전체를 훑었더니 **여섯 파일**에 보이지 않는
포맷 문자가 살아 있었다 — `register.ts` 주석의 U+202E, `inventory.test.ts` 픽스처의
U+200B·U+FEFF, 리뷰 셋, 그리고 이 라운드가 그날 만든 `deceptive.ts`.

`repo-hygiene` 의 제어문자 게이트가 **바이트 집합**이라 `Cc` 만 보고 `Cf` 는
멀티바이트라 안 잡혔다. **정의가 갈린 것이 아니라 범위가 갈렸다** — 같은 위협을
설정([B-129])과 승인 화면([B-39])에서는 막으면서 자기 소스에서는 못 봤다.

셋은 원래 이스케이프로 쓰려던 것이 문자가 된 것이라 고치면 **의미가 복원**된다 —
라운드63 의 `` `\p{Cc}\p{Cf}  ` `` 는 마지막 둘이 안 보인다. → [B-145]

## 등재

- [B-129] → `DONE`. 라운드80 이 배치를, 이 라운드가 범위와 구현을 냈다.
- [B-145] 신규 `DONE` — 저장소 소스의 보이지 않는 포맷 문자와 그 게이트.
- 새 게이트(정의 단일성)는 같은 항목에 들어간다 — **그 항목이 요구한 성질**이다
  ("정의를 세 군데로 갈라놓지 말 것").

## 판정

Grok 의 마지막 줄: `판정: 거부 필드 id,hostname,user,identityFile,argv0,arg,pathUnder,
remoteHost | 코드포인트 [\p{Cc}\p{Cf}\u2028\u2029] (ZWNJ/ZWJ 포함, IDN은 punycode) |
술어 위치 packages/core/src/text/deceptive.ts | 이 위에 구현해도 YES`.

전부 채택했다. 저자가 더한 것은 M4 계약 테스트와 정의 단일성 가드 둘이다.
