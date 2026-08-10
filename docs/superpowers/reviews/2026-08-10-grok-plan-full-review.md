# 적대 검증 — Grok 라운드 4 (A단계 계획 전문 · Tasks 5–13)

> 대상: `docs/superpowers/plans/2026-08-10-sentinel-ssh-phase-a.md` (Tasks 1–13 + 완료 게이트)  
> 입력: 라운드3 `…-grok-governance-plan-review.md`, 스펙 `…-slice1-design.md`, `GOVERNANCE.md`  
> 범위: **Tasks 5–13이 주 전장.** Tasks 1–4·이미 굳힌 결정(denylist 부재, 단일 설정 소스, 감사-in-A, key-only)은 새 태스크가 모순할 때만.  
> 원칙: 계획이 허용하는 실패 → 왜 허용되는지 → 최소 수정. 코드 주장은 계획 인용·추적 가능.

---

## 1. 라운드3 수정 착지 검증

| # | 라운드3 요구 | 계획/GOVERNANCE 현재 | 판정 |
|---|---|---|---|
| 1 | NFC 정규화 후 호스트 id 중복 거부 (Task 3 `superRefine`) | `key = h.id.normalize('NFC')` + 테스트 `café`/`café` | **LANDED** |
| 2 | `epochOf` = sha256 hex **전체** | `digest('hex')` 전체, 주석 “잘라 쓰지 않는다” | **LANDED** |
| 3 | Task 2에서 SFTP 제거, Intent 2-변형 | `exec` \| `shell` only. upload/download는 C | **LANDED** |
| 4 | Interfaces의 `operationHash` 제거 | Task 2 Interfaces에 없음 | **LANDED** |
| 5 | `eval` 오라클을 조립 접두만 검사 | `prefix = text.slice(0, indexOf("'x'"))` + `not.toMatch(/\beval\b/)` | **LANDED** |
| 6a | `posixQuote("a'b'c")` | Task 1 테스트 있음 | **LANDED** |
| 6b | 단독 `'` / 연속 `''` | Task 1 테스트 있음 | **LANDED** |
| 6c | 공백 포함 argv (`printf`/`a b`) | Task 1 `quoteArgv` 테스트 있음 | **LANDED** |
| 6d | NUL 전파 (`quoteArgv`) | Task 1 있음 | **LANDED** |
| 6e | env 값 `'` 인용 | Task 2 `MSG: "it's"` | **LANDED** |
| 6f | `timeoutMs` hash 불변 | Task 2 전용 it | **LANDED** |
| 6g | password auth 거부 | Task 3 테스트 있음 | **LANDED** |
| 6h | 중첩 미지 키 (`hosts[0].extra`) | Task 3 테스트 있음 | **LANDED** |
| 7 | §8 보안 불변조건 3개 추가 | 8 와이어 단일 진실 · 9 설정 fail-closed · 10 stdout 청정 | **LANDED** |
| 8 | 계획을 적대 대상에 포함 | GOVERNANCE §7-1 “계획 완성 시” | **LANDED** |
| 9 | 수동 검증 증거 템플릿 | §6-2 표 형식 + 빈칸=미완료 | **LANDED** |
| 10 | 게이밍 저항 지표 | §11 필수 코퍼스·미해결 치명·스펙 선행·allowlist 위험도 | **LANDED** |
| 11 | 리스크 R10–R15 | 공급망·실키·SDK 핀·관측·인시던트·4역 겸직 | **LANDED** |
| 12 | A단계 NeedsApproval≡DENY 문서화 | 계획 상단 “명시적 정책 절단” 절 | **LANDED** |

**라운드3 권고 중 이번 입력에 없는 것 (착지 범위 밖이나 잔존):**

| 항목 | 상태 |
|---|---|
| A0/A1/A2 착륙 분할 | **미착지** — 여전히 Tasks 1–13 일괄 |
| 태스크 DoD 기계화(RED 아티팩트, `not.toHaveBeenCalled` 템플릿 전역) | **PARTIAL** — Task 11 거부 경로에 부정 단언은 생겼으나 DoD/게이트 문구는 그대로 |
| Critical 반박 = 사용자/Grok 재확인 | GOVERNANCE §7-4 문구 약함 잔존 (이번 Job 범위 밖) |

**총평 Job 1:** 라운드3가 명시한 코드·테스트·GOVERNANCE 수정 항목은 **전부 LANDED**. 잘못된 수정(WRONG-FIX) 없음. 남는 것은 “A 덩어리 축소” 같은 구조 권고뿐이다.

---

## 2. Task 5~13 코드 결함 (치명 / 중대 / 경미)

### 잘 된 것 (짧게)

- Task 5: 인자 개수 정확 소비, `cwd`/`env` 필드 존재 시 스킵, `anyRest` 부재, `..` 전역 가드 위치, 바이트 기준 4096 — 스펙 §6-2와 정합.
- Task 6: 정책은 `needs-approval`만 내고 A DENY는 파이프라인 — 절단 경계가 코드에 반영됨. WeakMap + JSON 왕복 상실 테스트 방향 옳음.
- Task 7: verifier 절대 throw 금지, blob 바이트 비교, 포트별 엔트리, 미등록/불일치 하드 실패 — 레퍼런스 `return true` 병 대응.
- Task 8: 읽는 시점 Cap, `bytesRaw*` 유지, exit≠0 정상 결과 — 스펙 truncate 위치 메모와 일치.
- Task 9: begin 실패 = 실행 금지 시드가 Task 11 테스트에 고정. 체인 변조·삭제 탐지.
- Task 10: 닫는 마커 nonce + 본문 충돌 재시도 — 스펙 §7-3.
- Task 11: `exec` 부정 단언(거부·begin 실패·abort), `auditIncomplete`, 봉투 바이트=잘린 뒤.
- Task 12: PolicyMeta 폐쇄 유니온, extract의 eopt 스프레드 패턴 의도 옳음.

---

### 치명 (Critical)

#### C-R4-1. `argPattern` 그룹 탈출 → 앵커 무력화 (Task 5)

**실패 사례**

```json
{ "argv0": "echo", "args": [{ "argPattern": "x)|(.*)|(?:y" }] }
```

계획 코드:

```ts
const re = new RegExp(`^(?:${rule.argPattern})$`, 'u')
return re.test(arg)
```

조립 결과 정규식: `^(?:x)|(.*)|(?:y)$`  
두 번째 대안 `(.*)`가 **임의의 인자 전체**에 매칭된다. `matchAllowRule`은 길이·`..`만 통과하면 무승인.

**왜 계획이 허용하는가:** 스키마는 `argPattern`을 `string().min(1).max(200)`만 검사하고 **컴파일·안전 검증이 없다.** 테스트는 `[a-z]+`, 사용자 앵커 중복, 단순 `|`만 본다. 그룹 탈출 픽스처 없음.

**최소 수정**

1. 부팅 시(또는 `parseConfig` superRefine) `new RegExp('^(?:'+p+')$','u')` 컴파일 시도 + **메타문자로 그룹을 닫는지** 금지, 또는  
2. **정규식 리터럴을 쓰지 말고** `RegExp` 생성 전 사용자 패턴을 `escape`하지 않는 대신 **전체 일치 API만**: 예) 패턴을 `^(?:…)$`로 감싼 뒤 `re = new RegExp(pattern,'u')` 하고 `re.exec(arg)`에서 `match[0].length === arg.length` **그리고** `match.index === 0`을 요구해도 그룹 탈출 대안은 남는다 → **근본 수정은 사용자 패턴의 `)` / `|` 균형 검증 또는 RE2/선형 엔진, 또는 슬라이스1에서 `argPattern`을 문자클래스 부분집합으로 제한.**  
3. 필수 테스트: `x)|(.*` 가 **어떤 인자에도 auto-allow 되지 않음**(규칙 로드 거부 또는 매칭 실패).

> 운영자가 allowlist에 넣는 문자열이 곧 보안 경계다(스펙 §6-2). 이 탈출은 라운드2 `..` 결함과 같은 클래스다.

#### C-R4-2. 잘못된 `argPattern` → 요청 경로에서 `RegExp` throw (Task 5 → 11)

**실패 사례:** `argPattern: "(unclosed"` 또는 `u` 플래그 하 불법 이스케이프.  
`matchArgRule`이 `new RegExp(...)`에서 **SyntaxError**. `isAutoAllowed`/`evaluate`/`runPipeline` 어디에도 try/catch 없음 → MCP 툴 500, 감사 `security`도 없을 수 있음.

**왜 허용:** 컴파일이 매칭 시점. 설정 검증 실패=프로세스 종료(스펙 §6-1) 원칙과 모순.

**최소 수정:** `parseConfig`/`createPolicyEngine` 생성 시 전 규칙 프리컴파일. 실패 → `CONFIG_INVALID`. 매칭은 캐시된 `RegExp`만.

#### C-R4-3. T1 오라클 `printf '%s\0'` JS 문자열 해석 (Task 13)

스펙·계획 주석:

```text
argv = ['printf', '%s\0', ...corpus]
```

JS에서 `'%s\0'`는 **NUL 바이트**를 품는다. Task 1/2 `posixQuote`/`assemble`은 NUL → `UNQUOTABLE_ARG`.  
의도가 “printf가 해석하는 백슬래시-제로 두 글자”라면 소스에 **`'%s\\0'`** 여야 한다.

**실패 사례:** 구현자가 스펙 리터럴을 그대로 쓰면 T1이 **assemble 단계에서 전부 거절**되거나, 반대로 “테스트만 통과시키려고” 인용기를 우회하는 어댑터 경로를 만든다.

**최소 수정:** 계획 Task 13 코퍼스에 명시:

```ts
const PRINTF_FMT = '%s\\0' // 4 chars: % s \ 0 — NUL 바이트 아님
argv = ['printf', PRINTF_FMT, ...corpus]
```

assemble 거부 케이스는 **별도** `expect(() => assemble(...NUL...)).toThrow`.

---

### 중대 (Major)

#### M-R4-1. `collectChannel`: timeout/abort 후 `close` 미발생 시 Promise 영구 대기 (Task 8)

```ts
const timer = setTimeout(() => {
  timedOut = true
  ch.close()
}, opts.timeoutMs)
// finish 는 오직 'close' | 'end'
ch.on('close', finish)
ch.on('end', finish)
```

**실패 사례:** 실제 채널이 `close()` 호출 후에도 `close`/`end`를 안 내는 상태(이미 destroy, ssh2 버그, 네트워크 반쯤 죽음). `timedOut=true`만 세우고 **resolve 없음** → 파이프라인·MCP 호출 hang. 클라이언트 idle(30분)까지 점유.

테스트 페이크는 `close`가 곧바로 `end`를 emit하도록 조작해 **항상 GREEN**.

**최소 수정:** `ch.close()` 후 짧은 grace(예: 1s) 타이머로 `finish()` 강제. 또는 `Promise.race`에 hard deadline. 테스트: `close` no-op 페이크로 hang 없음을 단언.

#### M-R4-2. `close`가 `exit`보다 먼저 오면 exitCode 유실 (Task 8)

ssh2 관례는 `exit` → `close`이나, 스트림 premature close 시 `close`만 올 수 있다. `finish`는 exit 필드를 기다리지 않고 즉시 resolve → `exitCode: null`이 정상 종료와 신호 종료를 섞어 표시.

**최소 수정:** `close` 시 이미 exit를 못 받았으면 microtask/0ms 뒤 한 번 더 보거나, ssh2 문서 기준으로 `exit` 필수 대기 타임박스. 테스트: `end` only 경로.

#### M-R4-3. `Cap.push`가 string chunk를 가정하지 않음 (Task 8)

```ts
push(chunk: Buffer): void {
  this.total += chunk.length
  const slice = chunk.length <= room ? chunk : chunk.subarray(0, room)
```

encoding이 켜지면 ssh2는 string을 낸다. `subarray` 없음 → throw. 바이트 상한 의미도 깨짐(문자 길이).

**최소 수정:** 진입 시 `const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk))`.

#### M-R4-4. `intent.timeoutMs` 전 구간 미배선 (Task 2 생산 → 8/11 소비 없음)

`Intent`에 `timeoutMs`가 있고 extract도 옮기지만, `createSsh2Adapter`/`collectChannel`은 **`host.config.defaultTimeoutMs`만** 사용. 툴 인자 `timeoutMs: 5000`은 조용히 무시.

스펙 F3/`structuredContent`·Intent 정의와 불일치. “검사한 값”에 timeout이 없고 실행 한도만 호스트 기본.

**최소 수정:** pipeline이 `timeoutMs = intent.timeoutMs ?? host.config.defaultTimeoutMs`를 adapter에 전달. Interfaces에 `exec(..., opts: { timeoutMs })` 추가. 테스트: intent 1s vs host 120s.

#### M-R4-5. execute 직전 epoch 재확인 부재 (스펙 §5-1, Task 6/11)

스펙: 핫리로드 없어도 **필드와 검사를 지금 넣는다.**  
`VetRecord`에 `policyEpoch`/`inventoryEpoch`를 넣지만 `createSsh2Adapter.exec`·`runPipeline` 어디에서도 비교하지 않음.

**최소 수정:** execute 직전:

```ts
if (rec.policyEpoch !== deps.policy.epoch || rec.inventoryEpoch !== host.inventoryEpoch)
  throw new SentinelError('EPOCH_MISMATCH', ...)
```

단위 테스트: vet 후 epoch 바꿔 실행 거부.

#### M-R4-6. taint `source`가 파일이 아니라 명령 wire (Task 11 vs 스펙 §7-2)

계획:

```ts
deps.taint.next(`${host.config.id}:${op.wire.text}`)
// 예: web1:'cat' '/var/log/nginx/access.log'
```

스펙 흐름 B:

```text
source:"web1:/var/log/nginx/access.log"
```

승인 프롬프트 UX(“이 로그를 읽은 뒤 제안”)가 **명령 문자열 노이즈**로 바뀌고, 동일 파일 다른 옵션이 다른 source로 쌓임. §1-1·§7-2 의도 훼손(보안 우회는 아니나 제품 핵심 축).

**최소 수정 (A 최소):**  
- `exec` + 읽기성 argv0(`cat`/`tail`/`head`/…)이면 마지막 path 인자로 `hostId:path`  
- 그 외·shell은 `hostId:wireHash` 또는 `hostId:cmd:<short hash>`  
스펙 한 줄을 “슬라이스1은 wire 기반 source, 경로 추출은 이후”로 고치든가, 계획 쪽을 스펙에 맞춤.

#### M-R4-7. 봉투 본문 UTF-8 경계 절단 (Task 8 Cap + Task 11 `toString('utf8')`)

Cap이 바이트 `subarray`로 자르면 멀티바이트 문자 중간에서 끊김 → 교체 문자/잘못된 텍스트가 봉투·감사 `bytesReturned`와 어긋날 수 있음(바이트 수는 맞음).

**최소 수정:** `toString` 전 `Buffer`를 UTF-8 경계로 후퇴 절단 유틸, 또는 문서에 “바이트 절단으로 본문 디코드는 best-effort”를 §9에 명시.

#### M-R4-8. 봉투 nonce 고갈 시 bare `Error` (Task 10)

```ts
throw new Error(`봉투 nonce 를 ${MAX_NONCE_TRIES}회 시도했으나 본문과 충돌한다`)
```

다른 실패는 `SentinelError` + code. 파이프라인/MCP 매핑·감사 `securityEvent(e.code)`가 깨짐. 원격은 **이미 실행된 뒤** taint 단계에서 던지면 begin만 있고 end 없음 + 호출자 예외.

**최소 수정:** `SentinelError('…' /* 새 코드 또는 INTERNAL */)` + pipeline에서 execute 이후 예외 시 `auditIncomplete`/end best-effort 정리. 테스트: 고정 nonce 소스 8회 충돌.

#### M-R4-9. 파일 감사 싱크 read-all + append = O(n²) · 동시성 시 체인 분기 (Task 9)

```ts
const rows = read(tenantId)  // 전체 읽기
const rec = build(..., prev?.hash ?? GENESIS, ...)
fs.appendFileSync(..., `${JSON.stringify(rec)}\n`, { mode: 0o600 })
```

- 매 이벤트 전체 스캔 → 로그 커지면 begin 지연 → 실행 전 병목.  
- 프로세스 2개가 동시에 같은 prevHash로 append → 검증 시 둘 중 하나 분기(탐지는 되나 **정상 이중 기록도 broken**으로 보일 수 있음).  
- `mode`는 **파일 신규 생성 시에만** 적용(Node). 기존 0644 파일에 append해도 0600으로 안 바뀜.

A단계 stdio 단일 프로세스면 경합 확률은 낮음. 그래도 불변조건 “감사 실패=거부” 옆에서 성능 실패=거부 증폭.

**최소 수정:** 메모리에 tail hash/seq 캐시; 파일은 append-only + 시작 시 한 번 verify. 생성 직후 `fs.chmod(0o600)`. 동시성은 파일 락 또는 “단일 writer” 문서화.

#### M-R4-10. `createFileTrustStore` read-modify-write 경합 (Task 7)

`put`이 전체 JSON 읽기→필터→쓰기. 동시 `ssh_approve_host_key` 두 번이면 한 엔트리 유실.

**최소 수정:** 원자적 write(tmp+rename) + 락, 또는 A에서 “신뢰 저장소 갱신은 직렬” 명시.

#### M-R4-11. `vet` + `createSsh2Adapter` 동시 export 시 파이프라인 우회 (Task 6/8/11)

`vet()`는 WeakMap에 임의 `VetRecord`를 심을 수 있다. adapter는 `vetRecordOf` 멤버십만 본다.  
`index.ts`: adapter 구현 export, brand 생성자 비export — **`vet` 함수 자체 export 여부가 모호**. 파이프라인이 쓰려면 export 필요.

핸들러 DI(Task 12)는 막지만, **같은 프로세스의 다른 모듈/테스트 헬퍼/실수 배선**이 `vet(evil,{decision:'allow'})` + `adapter.exec`로 정책·approve·audit.begin을 건너뛸 수 있다(audit은 adapter 밖).

**최소 수정:**  
- `createSsh2Adapter`를 `mcp-server`만 쓰게 두고 core public API에서 제거하거나,  
- adapter.exec가 `AuditSink` 증명/일회 토큰을 요구하거나,  
- `vet`를 package private(서브path 비export) + pipeline 동일 패키지 내부 링크.

T4 메타테스트 범위에 “handler 밖 조합”까지는 못 막음 — export 표면 축소가 본진.

#### M-R4-12. PolicyEngine이 `principal`/`host` 무시 (Task 6) — 멀티테넌시 씨앗 공허

```ts
evaluate(_principal, _host, intent): Decision
```

인벤토리는 tenant를 보지만 정책은 **전역 `cfg.policy` 하나**. 스펙 §5-2 “PolicyEngine 키 = tenantId”는 설정 파일 1테넌트로는 우연히 성립. 호스트별·테넌트별 정책 분기는 타입만 있고 구현 0.

**최소 수정:** A에서는 주석+스펙 “슬라이스1 정책은 프로세스 config 단일 테넌트” 명시. `evaluate`에서 `principal.tenantId !== cfg.tenantId` → deny. host 인자는 B/C에서 사용 예고.

#### M-R4-13. ReDoS: 4096 바이트 유계 ≠ 안전 (Task 5)

`(a+)+b`류 패턴 + 4096 `a`는 여전히 CPU 폭주 가능. 구조적 유계는 완화이지 제거 아님.

**최소 수정:** 매칭 타임아웃/선형 엔진, 또는 `argPattern` 문법 제한(반복 중첩 금지). 테스트: 악성 패턴+장문 인자 상한 시간.

#### M-R4-14. Task 13 T2 “어댑터 경계 캡처” 이음매 없음

`createSsh2Adapter`가 `client.exec(vetted.wire.text)`에 훅/테스트 더블 주입점이 없다. “실제로 보낸 문자열” 스냅샷은 ssh2 mock 또는 private 패치에 의존 → 계획 Step이 구현 불가에 가깝다.

**최소 수정:**

```ts
createSsh2Adapter({ ..., onExecWire?: (text: string) => void })
```

또는 `Transport` 이음매에 `execRaw(text)` 한 줄.

#### M-R4-15. Task 13 호스트키 하네스: `.pub` 파일 ≠ wire blob

`docker exec ... cat /etc/ssh/ssh_host_ed25519_key.pub` → OpenSSH **authorized_keys 한 줄** 포맷.  
신뢰 저장소·`hostVerifier`는 **SSH wire blob** 바이트 비교(Task 7). 포맷 변환 없이 넣으면 T5 등록 성공 경로가 전부 mismatch/malformed.

**최소 수정:** harness가 `ssh-keyscan -t ed25519` 또는 ssh2 handshake로 wire blob을 얻거나, `.pub` → key type+base64 payload → wire encoding 변환 유틸을 Task 7에 두고 통합이 그걸 쓴다.

#### M-R4-16. `ssh_approve_host_key` A단계 “사람 확인” 미설계 (Task 12)

local-only 툴이 “표시한 뒤 사람 확인을 거쳐 등록” — Approver/elicitation은 B. A에서 확인 UI가 없으면 (a) 인자만으로 즉시 put = 자동 TOFU에 가깝거나 (b) 툴이 사실상 미완성.

스펙: 자동 TOFU 없음, 승인 화면에 지문 필수. **즉시 put은 불변조건 2 위험.**

**최소 수정:** A: 툴이 지문·타입·hostname:port를 **반환만** 하고, `confirm: true` + 동일 fingerprint 재제출 시에만 `put` (2-step). 또는 A에서는 approve 툴을 dry-run 정보형으로 줄이고 등록은 설정 파일/수동 JSON — 스펙 변경 절차 필요.

#### M-R4-17. 커넥션 풀 전무 (스펙 §5-2·§6-5 vs Task 8)

슬라이스1 이음매에 `ConnectionPool` idle 60s. 계획은 매 `exec`마다 `new Client()` + `finally client.end()`.  
동작은 하나, 스펙 시드·T7·상수표와 불일치. 동시 이중 호출 시 연결 폭주.

**최소 수정:** A 범위에서 “풀 없음, 호출당 연결”을 스펙 §3-2/한계에 명시 **또는** Task 8b에 in-flight 맵만이라도.

---

### 경미 (Minor)

#### m-R4-1. `path.posix.normalize(arg) !== arg`가 합법 경로를 에스컬레이션 (Task 5)

거부 예: `/var//log/x`, `/var/log/./x`, 일부 trailing-dot 형태. 보안상 fail-closed 의도(주석)와 맞음. 운영 마찰만. 문서에 “정규화 불필요 형태로 쓸 것” 한 줄이면 충분.

`..` 가드와 길이 가드 순서는 둘 다 false라 **보안 차이 없음** — 문제 없음.

#### m-R4-2. `matchArgRule` 매 호출 `new RegExp` (Task 5)

성능·반복 컴파일. C-R4-2 수정(프리컴파일)에 흡수.

#### m-R4-3. `parseKeyType` len>64 (Task 7)

현재 OpenSSH 타입명 최대 ~47자대. 64는 타당. 초과 시 `''` → malformed — 안전. 주석으로 “RFC 알고리즘명 상한 가정” 정도.

#### m-R4-4. 알고리즘 협상 ≠ 저장 키 → `mismatch` (Task 7)

서버가 다른 host key 알고리즘을 내면 바이트 불일치 = mismatch. 보안 올바름. UX는 “unknown 다른 키”와 구분 어려움 — 메시지에 keyType 나란히(이미 outcome에 있음) 노출하면 됨. 스펙 T5 “다른 키 타입 협상” 테스트 한 줄 추가 권장.

#### m-R4-5. `outcome()` 다중 호출 시 last-wins (Task 7)

ssh2 재시도/다중 키 제시 시 마지막만 남음. 일반 경로 OK.

#### m-R4-6. `ch.on('end')` 이중 등록 (Task 8)

`settled` 가드로 이중 resolve 없음. **버그 아님.** end가 표준 스트림 이벤트인 점도 문제 없음.

#### m-R4-7. 이미 aborted signal + `queueMicrotask` (Task 8)

executor 동기 구간에서 리스너 등록 후 microtask → 순서 **올바름**. 테스트도 존재.

#### m-R4-8. `canonicalJson` + `detail?` + redact (Task 9)

`undefined` 필드 생략, pipeline `...(detail===undefined?{}:{detail})` — 해시 입력 일관. **올바름.**  
`security` 이벤트의 optional detail 누락 vs `detail:{}`는 다른 해시 — 호출 규약만 통일.

#### m-R4-9. `recent(n).reverse()` (Task 10)

`slice` 복사본 mutate. 원본 `refs` 불변. **버그 아님.**

#### m-R4-10. 여는 태그 위조·모델 무시 (Task 10)

nonce는 닫는 마커만 보호. 스펙 §9-11 한계와 동일. 계획 주석 충분. **신규 결함 아님.**

#### m-R4-11. `fail(): never` + `return fail(...)` (Task 11)

타입·런타임 건전. **올바름.**

#### m-R4-12. `securityEvent` best-effort (Task 11)

스펙 §8 resolve 계층과 일치. **올바름.**  
승인 await 중 abort는 await 후 `throwIfAborted` — B 시드 수용 가능. 개선: `AbortSignal`을 Approver에 전달.

#### m-R4-13. extract eopt 스프레드 (Task 12)

```ts
...(a.cwd === undefined ? {} : { cwd: a.cwd })
```

`exactOptionalPropertyTypes`에 맞음. 테스트 keys 단언 좋음. **올바름.**

#### m-R4-14. `register.ts` ↔ `tools/*` 순환 (Task 12)

ESM 호이스트로 동작하는 경우가 많으나 `ToolDef`를 `tool-types.ts`로 분리하는 편이 안전. 착수 시 순환 깨지면 **이 태스크만** 수정(계획도 인정).

#### m-R4-15. Docker `printf` / ash (Task 13)

POSIX `printf` 포맷 재사용·`\0` 팔로우는 dash/bash에서 보통 OK. busybox ash는 버전 확인 필요 — 매트릭스 자체가 그 검증. C-R4-3 수정 후 실측.

#### m-R4-16. 코퍼스 공백

NFC/NFD 파일명 인자, 거의 4096 경계, 빈 문자열 인자, `AcceptEnv` 매트릭스(스펙 10-3) — T1b/T3 보강 여지. 치명 아님.

---

## 3. 태스크 간 타입·시그니처 정합

| 생산 | 소비 | 판정 |
|---|---|---|
| T1 `posixQuote`/`SentinelError` | T2–13 | 정합 |
| T2 `Intent.timeoutMs` | T8/T11/T12 | **단절** — extract만 전달, 실행 한도 미적용 (M-R4-4) |
| T2 `Operation` always `kind:'exec'` | T6 vet, T8 adapter | 정합(의도). shell도 wire 공유 |
| T3 `ArgRule`/`AllowRule` | T5 | 정합 |
| T3 `canonicalJson`/`epochOf` full hex | T4 inv epoch, T6 policy epoch, T9 hash | 정합 (라운드3 수정 후) |
| T3 `HostConfig` | T7 verifier, T8 connect | 정합 |
| T4 `ResolvedHost` | T6/T8/T11 | 정합 |
| T5 `isAutoAllowed` | T6 engine | 정합 |
| T6 `Vetted`/`vet`/`vetRecordOf` | T8/T11 | 정합. export 표면 위험 M-R4-11 |
| T6 `Decision.denied` | engine 미생성 | 죽은 가지 — 해 없음, 파이프라인 분기는 준비됨 |
| T7 `HostKeyStore`/`makeHostVerifier` | T8/T12 approve | 정합. approve 상세 부족 M-R4-16 |
| T8 `RawResult`/`SshAdapter` | T11 | 정합. timeout 필드 없음 |
| T9 `AuditSink`/`AuditEvent` | T11 | begin/end/security 필드 정합. Grant 필드 없음(B) |
| T10 `TaintSession`/`makeEnvelope` | T11 | 시그니처 정합. source 의미 스펙 불일치 M-R4-6 |
| T11 `runPipeline`/`Approver?` | T12 | 정합. signal 전달 정합 |
| T12 `PolicyMeta` | (C T4 메타) | 방향 정합 |
| T2 `ShellFamily` vs schema `literal` | assemble | 이중 정의 잔존(라운드3). 동작 동일 |

**File Structure ↔ 태스크**

| 경로 | 생성 태스크 | 비고 |
|---|---|---|
| 구조도 대부분 | T1–13 커버 | OK |
| `packages/core/src/index.ts` | T11 한 줄 지시 | 전문 없음 — 구현 시 export 목록 누락 위험 |
| dependency-cruiser / test:meta | A 없음 | Tech Stack·C단계 — OK |
| 커넥션 풀 파일 | 없음 | 스펙 시드 공백 M-R4-17 |
| `docs/superpowers/phase-notes/…` | 완료 게이트 | 태스크 번호 없음, 게이트만 — OK |
| `.dockerignore` | 구조도에만 | Task 미할당 — 경미 |

**이름 불일치**

- 스펙 패키지 트리 `policy/engine.ts` vs 계획 `policy/engine.ts` — OK  
- 스펙 `taint/envelope.ts` vs 계획 `output/envelope.ts` + `taint/session.ts` — 경로 분기, 동작 분리 가능. 추적만 주의.  
- 에러 코드 `APPROVAL_UNAVAILABLE` vs 스펙 문구 “Approver 부재” — 의미 정합.

---

## 4. 스펙 커버리지 공백

A단계가 **의도적으로** 미루는 것(절단 문서와 일치, 재논쟁 불필요):

| 스펙 | A 처리 |
|---|---|
| §7-2 Approver / Grant / elicitation | NeedsApproval≡DENY, B |
| `ssh_exec_shell` | 툴 없음, shell Intent는 엔진만 |
| upload/download · transfer | C |
| §10 T4 메타테스트 | C |
| §10 T7 풀 · T8 경로 | C/풀 공백 |

**침묵 낙하·미매핑 (계획에 태스크/한계 명시가 약함):**

| 스펙 요구 | 공백 |
|---|---|
| §5-1 execute 직전 epoch 재확인 | 타입만, 검사 0 (M-R4-5) |
| §5-2 ConnectionPool 슬라이스1 | 미구현·미문서 절단 (M-R4-17) |
| §6-5 Intent `timeoutMs` 실행 반영 | 미배선 (M-R4-4) |
| §7-2 taint source 경로 형태 | wire 문자열 (M-R4-6) |
| §6-4 approve 화면 필수 필드 | Task 12 서술만, 코드/테스트 없음 |
| §10-1 T1 포맷 문자열 | NUL 모호 (C-R4-3) |
| §10-1 T2 최종 바이트 캡처 방법 | 이음매 없음 (M-R4-14) |
| §10-1 T3 필수 픽스처 일부 | 유닛 T5에 `..`/4096/개수 있음. grant 재생·epoch 변경 실행은 B/공백 |
| §10-2 T5 “다른 키 타입 협상” | 통합 목록에 약함 |
| §10-3 AcceptEnv × ForceCommand 매트릭스 | Dockerfile에 없음 |
| §8 취소: 단계 사이 abort | 대부분 있음. 실행 중 cancel은 signal→close 의존(M-R4-1) |
| 부팅 시 risky argv0 경고 | Task 12 server 스텝에 있음 — 테스트 없음 |
| 설정 로드 실패 `process.exit(1)` | Task 12 서술, 단위 테스트 없음 |
| Windows 경로 경고 §6-3 | A 태스크 없음 |

**라운드3 “감사를 A에” 전략:** 유지됨(Task 9+11). 올바름.

---

## 5. A단계 착륙 가능성

**판정: 한 덩어리 13태스크로는 착륙 위험이 크다. 감사를 빼라는 뜻이 아니다.**

| 축 | 평가 |
|---|---|
| 제품 정의 (allowlist-only MCP) | 달성 가능 — Goal·절단 문서 명확 |
| TDD 밀도 | T1–11 높음. T12 approve·T13 하네스 서술 희소 |
| 치명 결함 | C-R4-1/2(정책 정규식)·C-R4-3(T1 오라클)는 **코딩 전 수정 필수** |
| 통합 의존 | Task 8 adapter가 Task 13에 RED를 미룸 — 중간 커밋이 “동작 미증명” |
| GOVERNANCE §4 “단계만으로 손 실행” | Docker+수동 노트+Grok 구현 라운드까지 포함 시 완료 비용 ≈ 중형 프로젝트 1슬라이스 |

**권고 절단선 (감사 이음매 유지):**

| 서브 | 포함 | 손에 쥐는 것 |
|---|---|---|
| **A0** | Tasks 1–6 + Task 9 인터페이스/`createMemoryAuditSink` + Task 11을 **mock adapter**로 | allowlist·vet·감사 체인 단위 증명. 원격 0 |
| **A1** | Task 7–8(실 ssh2) + Task 9 파일 싱크 + Task 10–11 실배선 + Task 12 `ssh_exec`/`list_hosts` (+ approve 2-step) | 실서버/로컬 sshd에 allowlist exec + 호스트키 + 감사 JSONL |
| **A2** | Task 13 Docker T1/T1b/T2/T5 + 수동 노트 + 구현 Grok 라운드 | 인용기·와이어·키 회귀 고정. A 완료 선언 |

**부분 결과 예시 (A1 종료 시):**  
Claude Code에 MCP 연결 → `ssh_exec df -h` 봉투 출력 → allowlist 밖 DENY·감사 security → 미등록 키 `HOST_KEY_UNKNOWN`. Docker 왕복·shell 매트릭스는 아직.

**하지 말 것:** execute 경로를 연 커밋에 audit.begin 없음 (불변조건 1·라운드3 합의).

---

## 6. 우선순위 (구현 착수 전 / 착수 후 / 무시)

### 구현 착수 전

1. **C-R4-1** `argPattern` 그룹 탈출 — 로드 시 거부 또는 안전 매칭 + 회귀 테스트.  
2. **C-R4-2** 패턴 프리컴파일 = `CONFIG_INVALID`.  
3. **C-R4-3** T1 포맷 문자열 `'%s\\0'` 명시 (NUL 바이트 금지).  
4. **M-R4-4** `timeoutMs` 파이프라인→collect 배선.  
5. **M-R4-5** execute 직전 epoch 재확인 (스펙 시드).  
6. **M-R4-1** collect timeout hard-finish (hang 금지).  
7. **M-R4-16** approve-host-key 2-step 또는 A 범위 재정의 (자동 TOFU 금지).  
8. **M-R4-14·15** T2 캡처 훅 + 호스트키 wire blob 획득 방법.  
9. A0/A1/A2 절단을 계획 상단에 한 표로 쓰거나, 일괄 유지 시 **완료 게이트를 A1/A2로 쪼개** 중간 accept 가능하게.

### 착수 후 (해당 태스크 RED 직전·직후)

1. **M-R4-2·3** close/exit 레이스, Cap Buffer 강제.  
2. **M-R4-6** taint source 정책 확정(스펙 한 줄 또는 경로 추출).  
3. **M-R4-7·8** UTF-8 절단·nonce `SentinelError` + execute-후 예외 정리.  
4. **M-R4-9·10** 감사/trust 파일 원자성·chmod.  
5. **M-R4-11** `vet`/adapter export 표면.  
6. **M-R4-12·13** tenant 가드, ReDoS 완화.  
7. **M-R4-17** 풀 없음 스펙 정합 문장.  
8. 순환 import 분리, risky-argv0·exit(1) 스모크 테스트.  
9. 구현 완료 후 GOVERNANCE대로 **코드+테스트 대상 Grok 라운드** (오라클 공모 공격).

### 무시 (현 단계)

1. Tasks 1–4 라운드3 이미 LANDED 항목 재논쟁.  
2. denylist 재도입, 다중 설정 폴백, 비밀번호 인증, 감사를 A에서 제거.  
3. `recent().reverse()` 버그설 — 아님.  
4. `fail(): never`, securityEvent best-effort, eopt extract — 건전.  
5. pathUnder 정규화 엄격 거부의 보안 방향 — 유지.  
6. 봉투 여는 태그 위조 — §9-11 한계, 표시 계층.  
7. `parseKeyType` 64 상한 — 현재 키 타입에 충분.  
8. Decision.`denied` 미사용 — B/확장용 가지.  
9. posixQuote 알고리즘·cd/env 접두 순서 — 이전 라운드 확정.

---

### 라운드 4 요약

| Job | 한 줄 |
|---|---|
| 1 라운드3 착지 | 요청 목록 **전부 LANDED**, WRONG-FIX 없음. A 분할만 미착지. |
| 2 T5–13 | **치명:** argPattern 앵커 탈출·컴파일 시점·T1 `\0` 오라클. **중대:** collect hang, timeoutMs/epoch 미배선, taint source, 감사/trust RMW, vet+adapter 우회, approve TOFU, T2/T5 하네스. |
| 3 정합 | timeoutMs·epoch·풀·index export가 주 단절. |
| 4 스펙 | 승인/전송/T4는 의도적 공백. epoch·timeout·pool·approve UX·T1 포맷이 침묵 낙하. |
| 5 착륙 | 감사 유지한 채 **A0(mock)→A1(실SSH MCP)→A2(Docker)** 로 자르라. 13 일괄 완료 선언은 비권고. |

끝.
