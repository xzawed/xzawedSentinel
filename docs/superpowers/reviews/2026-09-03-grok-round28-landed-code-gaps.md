# 라운드28 — 착지분(Task 1~6) 코드의 미등재 결함

> **대상** 착지한 Task 1~6 의 실물 코드 중 백로그 ID 를 받지 못한 채 살아 있던 것들.
> **수단** `grok_build_delegate` · `sandbox: read-only` · 공격 축 넷.
> **판정** `VERDICT: build Task 7 on top of this code — YES because host freeze and vet binding held`

이 라운드의 입구는 Grok 이 아니라 **잔여작업 전수 조사**(2026-09-03)였다. 여섯 소스를 훑고
완전성 비판을 붙였더니 라운드19 부록과 3축 감사에 있던 발견 넷이 **ID 없이 코드에 살아 있었다.**
이 저장소가 「발견 증발」이라 부르는 클래스다. 그것을 Grok 에게 다시 공격시킨 것이 이 라운드다.

## 저자가 먼저 실측하고 Grok 에게 재보고를 금지한 것

- `npm test` 기준선 — 13 파일 · 625 tests · EXIT 0 (vitest 4.1.10)
- **GAP-4 기각.** "소문자 드라이브(`f:\`)에서 스위트가 통째로 안 돈다" 는 보고는 **재현되지 않는다.**
  Git Bash 와 PowerShell 둘 다 `f:\` 를 `F:\` 로 정규화하고 각각 625 passed · EXIT=0 이다.
  `node -e "process.cwd()"` 가 양쪽에서 `F:\…` 를 돌려준다. 백로그 ID 를 주지 않는다.

## 발견 — 전건 직접 재현 (node v24.14.1, `dist` = HEAD 빌드)

### R28-04 | 정책 엔진이 epoch 은 고정하고 정책은 라이브로 읽는다 | HIGH | conf 95

`engine.ts` 가 `epoch = epochOf(cfg.policy)` 를 생성 시 한 번 계산하면서 `evaluate` 는
`cfg.tenantId` 와 `cfg.policy.autoAllow` 를 매번 원본에서 읽었다.

```
변조 전 판정                needs-approval
autoAllow.push 후 판정       allow
eng.epoch 이 그대로인가       true
  epoch(선언)               db6f0134fec6c27a…
  epoch(현재 정책 실제 해시)   24281af0af72597d…
```

**공표한 epoch 과 실제 집행되는 정책이 갈린다.** epoch 은 grant 무효화 키이므로, 정책이
넓어졌는데 epoch 이 그대로면 옛 승인이 새 권한에 그대로 적용된다. 불변조건 8이 와이어에
대해 막는 것과 같은 클래스를 정책에 대해 연 것이다. 이것이 이 라운드의 최대 수확이고,
**저자가 사전 조사에서 못 본 자리**다 — 조사는 `tenantId` 축만 보고 있었다.

같은 축의 나머지: `engine`·`inventory`·`principal` 반환 객체 미동결(`eng.epoch='deadbeef'`
성공, `inv.epoch` 를 덮어쓰면 공표값과 봉투의 `inventoryEpoch`(클로저)가 갈린다),
`RISKY_ARGV0` 배열 미동결(`length=0` 한 줄에 `isRiskyArgv0('bash')` 가 true → false).

### R28-01 | 인벤토리가 `hosts` 만 동결 복사하고 `tenantId` 는 라이브 | MEDIUM | conf 95

```
parseConfig 결과가 동결됐는가              false
변조 전 other.list() 길이                 0
cfg.tenantId="other" 후 list() 길이       1
  누출된 identityFile                    /home/u/.ssh/id_ed25519
  봉투 tenantId                          other
스키마 TENANT_ID 우회 — 봉투 tenantId      "../evil"
대조군 — hosts 변조 후 hostname            10.0.0.11   ← 동결 복사는 버틴다
```

마지막 두 줄이 짝을 이룬다: **같은 함수 안에서 한 필드는 지켜지고 형제 필드는 뚫린다.**
그리고 스키마가 막은 `../evil` 이 봉투를 타고 `trust/<tenantId>.json` 경로로 들어간다 —
B-27 이 소비 측 이중 방어를 붙이기로 한 바로 그 자리다.

### R28-02 | `forMessage` 가 C0 밖 13개 클래스를 통과시킨다 | MEDIUM | conf 99

`JSON.stringify` 하나에 위생을 맡겼고 테스트는 개행과 ESC 만 봤다 — **둘 다 C0 라 초록이었다.**

```
이스케이프됨   LF · CR · ESC · BEL
원문 통과      DEL · C1(NEL·CSI·OSC) · BiDi(RLO·LRO·RLI·PDI) · ZW(ZWSP·ZWJ·BOM) · LS · PS
생존 13 / 17
RLO 실제 메시지 바이트  … 22 77 65 62 31 [202e] 67 6e 70 …
```

B-39 가 이 함수를 승인 화면 위생의 **본**으로 지목했으므로 그 전제가 깨져 있었다.
마지막 게이트가 사람의 눈이라면 그 눈을 속이는 코드포인트는 제어문자와 같은 지위다.

### R28-03 | `ENV_KEY` 가 `__proto__` 를 통과시킨다 | MEDIUM | conf 95

```
env 키 "__proto__"        통과 — wire: __proto__='v' 'echo' 'x'
혼합 env 의 wire.text      SAFE='ok' __proto__='pwned' 'echo' 'x'
JSON.parse 결과에 own __proto__ 가 있는가   true
Object.assign 후 rec.polluted              true
  Object.prototype 전역 오염                false     ← 과장하지 않는다
Object.create(null) 사본                    안전
```

`envPrefix` 자체는 문자열 접합이라 **오늘은 안전하다.** 위험은 소비 측이고, `Intent.env` 가
JSON 경로라 own `__proto__` 가 실제로 들어온다. Task 9·11 이 레코드로 복사하는 날 열린다.

## 저자의 프로브가 틀렸던 두 곳 — 기록해 둔다

1차 프로브에서 **내가 두 번 틀렸다.** Grok 의 보고가 아니라 내 재현이 틀렸다:

- **R28-02 의 ESC 판정이 오탐**이었다. `a\x1b[2Jb` 에서 ESC 가 이스케이프된 뒤에도 `[` 는
  메시지에 남는데, 그것을 "원문 통과" 로 셌다. 정밀 판정(그 위험 코드포인트 **자체**가
  남는가)으로 바꿔서 다시 쟀다.
- **R28-03 이 전부 거짓 음성**이었다. `assemble(intent)` 를 1인자로 불러 전부
  `SHELL_FAMILY_UNSUPPORTED` 로 죽은 것을 "키가 거부됐다" 로 읽었다. 실제 시그니처는
  `assemble(intent, shellFamily)` 다. **Grok 이 옳았고 내가 틀렸다.**

## HELD — 공격했으나 무너지지 않은 것

무엇이 검증됐는지 모르면 초록이 공허하다.

- `hosts` 복사 + `auth` 2단 동결: 원본 `hostname`·`identityFile` 변조가 인벤토리에 안 전파된다
- `resolve` 봉투 동결 · 색인이 `Map`(이름 `__proto__` ≠ 프로토타입)
- C0(`\n`·`\r`·ESC·BEL)는 `JSON.stringify` 가 이스케이프한다
- `envPrefix` 는 접합만 한다 — JSON 경로 env 가 프로토타입을 오염시키지 않는다
- `vetRecordOf` 는 비동결 host 변조를 `NOT_VETTED`/epoch 불일치로 닫는다
- `assemble` 이후 `intent.argv.push` 가 `wire`·`argvCanonical` 을 바꾸지 못한다
- `Operation` 3단 동결 · WeakMap 경계 · `pathUnder`/죽은 규칙/중첩 수량자/중복 host id 부팅 거부

## MUTANTS — 625를 전부 초록으로 두고 살아남던 것들

Grok 의 가장 값진 산출이다. 셋 다 **적용해서 초록을 눈으로 확인**했다.

| # | 대상 | 왜 안 잡혔나 |
|---|---|---|
| M1 | `vet.ts` 의 `isDataProp(w, 'argvCanonical')` | `wire`·`wire.text` getter 픽스처는 있는데 **`argvCanonical` getter 픽스처가 없었다.** 동결 검사는 getter 가 매번 동결 배열을 주면 통과한다 — 오라클 공모 그 자체 |
| M2 | `pathUnderIssue` 의 `startsWith('/')` | `ArgRuleSchema` 가 먼저 잡아 **스키마를 통해서는 관측 불가**. 함수가 module-private 라 직접 부를 수도 없었다 |
| M3 | `pathUnderIssue` 의 `p === '/'` | `endsWith('/')` 가 `/` 를 잡으므로 **거부는 유지되고 메시지만 강등**된다. 표가 `toThrow` 만 봐서 안 걸린다 |

## 반영 — TDD · mutation 사멸 확인

RED 를 눈으로 확인하고(12 실패 · 사유 전부 예상대로) 최소 구현 후 GREEN.
**625 → 662 tests · 회귀 0 · `npm run check` 초록.**

mutation 배터리 9종 전부 사멸:

```
기준선                              662 passed
M1 vet argvCanonical 검사 삭제       1 failed
M2 pathUnder startsWith 삭제         1 failed
M3 pathUnder p==='/' 삭제            1 failed
M4 인벤토리 tenantId 라이브 복귀      2 failed
M5 정책 스냅샷 → 라이브               2 failed
M6 forMessage 위생 삭제              14 failed
M7 ENV 프로토타입 거부 무력화          4 failed
M8 parseConfig 깊이동결 삭제          3 failed
M9 RISKY_ARGV0 동결 해제              1 failed
복원 후                              662 passed
```

> ⚠ **이 라운드에서 실제로 사고가 났다.** 1차 mutation 을 **커밋 전에** 돌렸고,
> `git checkout -- <file>` 이 mutant 만이 아니라 **커밋 안 된 구현까지 HEAD 로 되돌렸다.**
> 소스 넷을 다시 썼다. `tdd-evidence.md` 의 "끝나고 `git status` 가 깨끗해야 한다" 는
> **깨끗한 트리에서 시작한다**를 전제하고 있었고 그 전제가 적혀 있지 않았다.
> 규칙에 한 줄을 더한다: **mutation 은 커밋 뒤에 돌린다.**

## 백로그 등재

이번 라운드가 닫은 것 — **B-62**(동결/스냅샷 비대칭) · **B-63**(`forMessage` 위생) ·
**B-64**(`ENV_KEY` 프로토타입) · **B-65**(mutant 3종 사멸 테스트 + `pathUnderIssue` export).

잔여작업 조사가 찾은 미등재 발견에 영구 ID 를 줬다 — **B-66 ~ B-79** (14건).
B-1~B-79 결번 0 · 중복 0. GAP-4 는 위 기각 사유로 ID 를 주지 않았다.
