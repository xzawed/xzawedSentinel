# 라운드91 — 운영자 가이드 §1~§3 의 주장이 코드에서 참인가 (1축)

- **날짜**: 2026-10-28
- **축**: 단 하나 — **"`docs/operator-guide.md` 1-183행(§1 설치 · §2 설정 · §3 호스트키 등록)의
  사실 주장이 지금 코드에서 참인가"**
- **대상**: `docs/operator-guide.md` 1-183행 ↔ `packages/core/src/config/*` · `policy/*` ·
  `ssh/trust-store.ts` · `packages/mcp-server/src/{cli,server,trust-cli}.ts` · `tools/list-hosts.ts`
  · `examples/monitoring.config.json` · `package.json`
- **수단**: `grok_build_delegate` · `sandbox: read-only`
- **기준선**: `main` d1b57e5 · `npm run check` 초록 (1642 passed · 3 skipped · exit 0)
- **왜 이 라운드인가**: 라운드89 R4 — 가이드에 거짓 셋이 이미 있었고 1-C 계획이 다음 운영자
  문장을 거기 더한다. [B-59] 의 첫 조각이다. 가이드가 328행이라 900초를 피하려고 **두 라운드로
  나눈다** — §4~§7 은 라운드92.
- **세션**: `90e5215c-fea5-4566-9824-b41b6365d8c0` — 첫 위임이 **900초에 죽었고**(절반으로 잘랐는데도),
  같은 세션을 이어 "더 실행하지 말고 보고만" 으로 회수했다. 이미 알려진 셋(192 · 302 · 322)은
  재보고 금지로 줬다.

## 판정

> `VERDICT: 5 false statements in lines 1-183`

재현해 보니 **넷이 참이고 하나는 반박했다**(G-3). 그리고 G-1 은 가이드 한 줄이 아니었다 — 같은
숫자가 **여덟 자리에 복사**돼 있었고, 그 숫자는 **제품 매처가 돌리지 않는 정규식**의 것이었다.

## 결과 — 전건 직접 재현함 (§5)

### G-1 · 59 · 「`(a|aa)+` 는 인자 40바이트에서 20초를 넘는다」 · MED · 재현됨

제품 매처는 `compilePattern` 이 `^(?:p)$` + `u` 로 감싼 식이다(`allowlist.ts:37-40`, B-32).
호스트(Windows · Node v22.18.0)에서 같은 형태로 쟀다 — 비매칭 최악 입력 `a…aX`:

    (a|aa)+   ^(?:…)$   24B 7.2ms · 36B 206.8ms · 40B 1,047.7ms · 44B 7,100.3ms
    (a|aa)+$  끝 앵커만  24B 19.9ms · 30B 20.8ms · 36B 354.8ms        (Grok: 40B ≈ 40초)

**지수라는 성질은 참**이다(바이트마다 약 1.6배). 거짓인 것은 숫자다 — 원 측정은 `(a|aa)+$`
(끝 앵커만)였다(`schema.ts:163-164` 가 그 형태를 적는다). B-32 가 매처를 `^(?:p)$` 로 바꾼 뒤에도
숫자는 그대로 복사돼 다녔다:

    docs/operator-guide.md:59 · 스펙 slice1 §6-2(705) · §9-14(1023) · .claude/rules/wire-and-vet.md:89
    packages/core/src/config/load.ts:62 · schema.ts:164 · schema.ts:373 · policy/allowlist.ts:34
    packages/core/test/config.test.ts:266

그리고 그중 둘은 **닫힌 [B-6] 을 열린 것으로** 적는다 — `schema.ts:166`(「B-6 은 닫히지 않고
잔여로 남는다」) · `wire-and-vet.md:89`(「B-6 `DONE-PARTIAL`」). B-6 은 2026-10-27 소유자 결정으로
닫혔다(부팅 경고 유지). 5-c 게이트가 이 둘을 못 본 이유: 하나는 소스 주석이고 하나는 어휘가 없다.

### G-2 · 67 · 「`(foo|foobar)+` — 교대가 겹친다 — 매칭에서 폭발한다」 · MED · 재현됨

    (foo|foobar)+       42B match 0.0ms · 121B no 0.0ms · 66B no 0.0ms
    ([a-z0-9]|[0-9])+   30B no 74,622.5ms · 34B no 82,750.7ms       (같은 ^(?:…)$ 형태)

`foo|foobar` 는 접두가 겹칠 뿐 **분해가 하나뿐**이다 — `bar` 로 시작하는 반복이 없으니 되감기가
선형이다. 가이드의 「위험」 예시가 위험하지 않았다. 폭발하는 것은 **같은 문자열을 여러 방식으로
쪼갤 수 있는** 교대다 — 문자 클래스가 겹치는 `([a-z0-9]|[0-9])+` 는 30바이트에서 75초였다.
운영자가 실제로 쓸 법한 모양이라 그것으로 바꾼다.

### G-5 · 117-119 · `sentinel-ssh trust add web1` 이 설치 뒤 그대로 안 돈다 · MED · 재현됨

    command -v sentinel-ssh                         → not on PATH
    ls node_modules/.bin | grep sentinel            → sentinel-ssh · .cmd · .ps1   (워크스페이스 로컬 bin)
    node packages/mcp-server/dist/cli.js trust list → 등록된 호스트 키가 없다.   exit 0

§1 의 설치 절차(clone · `npm install` · `typecheck`)는 전역 bin 을 만들지 않는다. §4 는 이미
`node …/dist/cli.js` 를 쓴다. ⚠ **고칠 때 `npx sentinel-ssh` 를 권하지 않는다** — 저장소 밖에서
치면 npx 가 레지스트리에서 **같은 이름의 남의 패키지를 받아 실행**할 수 있다(저자 판단 —
공급망 문을 문서가 여는 셈이다). 명시 경로(`node packages/mcp-server/dist/cli.js …`)로 쓴다.

### G-4 · 174-175 · 「셋 중 하나라도 다르면 등록된 적 없는 대상이다」 · LOW · 재현됨(코드)

`keyOf` 는 `[canonicalHostId(hostId), hostname, port]` 다(`trust-store.ts:41-43`) — hostId 는
**NFC 정준 동치**로 비교된다. Grok 의 메모리 저장소 탐침: NFC `café` 로 넣고 NFD 로 찾으면 히트,
hostname·port 가 다르면 미스. 운영자에게 주는 조언(id 를 바꾸면 파일도 바꿔라)은 그대로 참이고,
"다르다" 의 뜻만 좁힌다.

### G-3 · 156-157 · `/work/my.json` → `/work/state/local.json` · 반박

Grok: Windows 에서 `/work/my.json` 은 현재 드라이브 기준 `D:\work\state\local.json` 으로 풀린다.
**거짓이 아니다** — 바로 위 줄이 규칙(`dirname(설정경로)/state`)을 적고, 예시는 POSIX 표기다.
루트 상대 경로를 현재 드라이브로 푸는 것은 Windows 의 경로 해석이지 이 제품의 동작이 아니다.

## 무너지지 않은 것 (Grok 확인 · 저자가 앞서 잰 것과 겹치는 것은 ✓)

- 14 `--ignore-scripts`(`.npmrc:20`도 강제) · 15·18-19 `typecheck` 가 `tsc -b` 로 `dist` 를 만든다 ✓
- 25 기본 경로 · `SENTINEL_SSH_CONFIG`(빈 값이면 기본 경로 — `load.ts:7-10`)
- 27-29 예제 설정을 시험이 실제로 파싱·판정한다(`example-config.test.ts`)
- 33-34 `.strict()` — `$comment` 는 `CONFIG_INVALID` `Unrecognized key: "$comment"` ✓
- 36-43 인자 개수까지 정확 일치 · 45 `argv0` 는 경로 없는 정확 일치(`/bin/df`·`DF` 는 승인 필요)
- 51-54 인자 규칙 넷의 뜻 · 58 `(a+)+` 거부 · `(a|aa)+` 통과 ✓
- 65-66 · 75-76(`https?://.*` 가 `http://evil.example/x` 에 매칭) · 81-83 프리셋에 셋이 없다 ·
  봉투는 표시이지 비밀 제거가 아니다(`envelope.ts:115-121`)
- 91-107 유닛 패턴이 `--all`·`--user` 를 막고 `{1,3}` 가 999 까지
- 114 · 118-119 · 122 · 124-126(파이프 입력 exit 2) · 131-132 · 134-136(수확기는 개인키·에이전트를
  안 받고 연결은 반드시 실패) · 152-153 · 155 · 160-172(필드 일곱이 `.strict()` 스키마와 같다) ·
  179-182(`trust: ok` 는 hostId 집합만 — `server.ts:660-663`) ✓

**UNVERIFIED(Grok)**: 6(레지스트리 조회 안 함 — `private: true` 는 확인) · 87-89(명령 본문 실행 안 함) ·
144-149 · 177(`ssh-keyscan` 실행 안 함).

## 반영

    가이드     59 지수의 성질 + §9-14 포인터 · 67 예시를 ([a-z0-9]|[0-9])+ 로(부팅 게이트 통과 확인)
               117-119·125 node packages/mcp-server/dist/cli.js … + npx 경고 · 174-175 NFC 한 줄
    스펙       §9-14 를 유일한 실측 자리로(형태 · Node · 날짜) · §6-2 는 포인터
    주석       load.ts · schema.ts 둘 · allowlist.ts · server.ts · config.test.ts · boot.test.ts ·
               .claude/rules/wire-and-vet.md — 숫자 대신 성질과 포인터, 닫힌 B-6 을 닫힌 것으로
    백로그     [B-150] ReDoS 실측 사본 · [B-151] 절차·설명 · [B-6] 서사에 포인터

같은 PR 이 라운드89 G1·G2 의 게이트도 넓혔다([B-149]) — 그 RED 를 여기서 봤다:

    5-c(대상 유도 · `아직` · 목록 항목 단위)   operator-guide.md:322 B-104 · slice1:128 B-112(오탐) ·
                                              slice1:776 B-27 · slice1:1040 B-89 · 1b:226 B-83
    6절(가이드 툴 집합 동치)                   missing ssh_tunnel_close · ssh_tunnel_list

스펙의 셋은 착지한 사실로 고쳤고(§6-3 은 배치도 · 소문자 `tenantId` · 버려진 `path.basename` 까지 —
게이트가 문 한 줄 옆이 통째로 낡아 있었다), 오탐 하나는 문장을 고쳤다(「남은 항목」 → 「지우지 않고
둔 항목」).

### 게이트 mutation — 원본을 메모리에서 되쓰고 바이트 대조 (`restored=true`)

    커밋 e9b895d 위
      G1 5-c 대상을 초판 두 문서로 되돌린다          KILLED  (대상 유도 자기 검사)
      G2 어휘에서 `아직` 을 뺀다                    KILLED
      G3 목록 항목을 자르지 않는다                   KILLED  2 — 실제 문서(1-T 의 B-114 오탐) + 자기 검사
      G4 계획을 시점 기록에서 뺀다                   KILLED
      G5 툴 집합 대상에서 가이드를 뺀다              SURVIVED 35/35  ← 손목록에 더하기만 했다
      G6 리뷰를 시점 기록에서 뺀다                   KILLED
      G7 백로그를 대상에서 안 뺀다                   KILLED  2
    커밋 0b58028 위 — G5 를 보고 대상을 **유도**로 바꾼 뒤
      G5a 대상을 손목록 [EN, KO] 로 되돌린다         KILLED  (닻과 대조가 같은 변수다)
      G5b 유도가 docs/ 전체를 뺀다                   KILLED
      G5c 툴 여섯보다 많이 적은 문서만 센다           KILLED
      G1  5-c 대상 손목록                            KILLED  2 (툴 표면 유도도 그 대상에서 온다)

**G5 가 이 반영분의 값이다.** 가이드를 손목록에 **더하는** 것은 범위 밖이 썩는 구조를 한 칸 옮길
뿐이었다 — 지금 맞는 문서를 목록에서 지우면 아무것도 울지 않는다. 운영자 표면을 "툴 이름을 하나라도
적은 살아 있는 문서" 로 유도하고, 닻(세 표면이 들어 있다)과 대조를 **한 시험의 같은 변수**로 묶었다 —
나누면 `it.each` 인자만 되돌린 mutant 가 닻을 지나간다(저자가 첫 유도판에서 그렇게 썼다가 고쳤다).

## 저자 판단

- **숫자는 한 자리에만 둔다.** 전역 규칙 — 같은 사실을 여러 곳에 복사하지 않는다. 이번 사고가
  정확히 그 모양이다(B-32 가 매처를 바꿨고 여덟 사본 중 아무것도 따라오지 않았다). 실측은 스펙
  §9-14 에 **측정한 형태 · Node 버전 · 기계**와 함께 하나만 남기고, 나머지는 성질("지수다")만
  말하며 그곳을 가리킨다. 시간 값은 기계가 검증할 수 없는 숫자라 사본을 늘릴 이유가 더욱 없다.
