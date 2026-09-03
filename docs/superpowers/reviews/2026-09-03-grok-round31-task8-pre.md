# 라운드31 — Task 8 사전 검증 (SSH exec 어댑터 + 출력 수집기)

> **껍데기를 위임 전에 만든다**(`/grok-round` §2). 본문은 응답 회수 · 직접 재현 뒤에 채운다.

## 대상

계획의 **Task 8 절 — 270~900행(631행)**. 미착수이므로 스니펫이 곧 다음에 타이핑될 코드다.

사전 필수 셋(7·9·11)에 Task 8 은 없다. 그래도 붙이는 이유는 셋이다 —
① 이 태스크가 **원격 실행 경로를 처음 여는 자리**이고(불변조건 1·8),
② 라운드29가 사전에서 `NO` 를 냈던 전례가 바로 앞 태스크이며,
③ 미해결 백로그 셋(B-1 · B-45 · B-23)이 전부 여기 걸려 있다.

산출 예정물: `packages/core/src/ssh/collect.ts` · `ssh/exec.ts` · `test/collect.test.ts`.

## 수단

`grok_build_delegate` · `sandbox: read-only` · 공격 축 다섯.
**축을 넷 이상으로 벌리면 죽는다** — 라운드30에서 900초 타임아웃으로 실측했다. 상한을 건다.

## 저자가 먼저 실측한 것 (재보고 금지)

- `npm run check` 초록 · 15 파일 · 745 passed + 1 skipped
- **`vetRecordOf` 호출이 틀렸다.** 스니펫은 `vetRecordOf(vetted)` 인데 실제 시그니처는
  `vetRecordOf(op: Operation, host: ResolvedHost)` 2인자다(`vet.ts:136`).
  `tsc` 가 즉시 물지만, 진짜 문제는 주석이 그것을 "런타임 토큰 확인" 이라고만 적어
  **호스트 결합 검사가 목적이라는 사실을 놓치고 있다**는 점이다 —
  `.claude/rules/wire-and-vet.md` 가 P2-01 로 못 박은 자리다.
- 예정 테스트는 **14건**인데 계획 Step 4 는 `8 tests PASS` 라고 적는다.
- `ssh2` 는 아직 의존이 아니다(`packages/core` 는 `zod` 하나).
- `maxOutputBytes` 는 호스트별 필드이고 기본 102,400 · 범위 1,024~10,485,760 이다.

---

## 발견 — 전건 직접 재현 (계획 스니펫을 전사해 node 로, v24.14.1)

### R31-01 | `Cap` 이 ssh2 패킷 뷰를 복사 없이 붙잡는다 | HIGH | conf 82

ssh2 의 `bufferSlice` 는 **공유 ArrayBuffer 위의 뷰**를 만든다(실물 확인):

```js
function bufferSlice(buf, start, end) {
  if (end === undefined) end = buf.length;
  return new FastBuffer(buf.buffer, buf.byteOffset + start, end - start);
}
```

계획의 `Cap.push` 는 그 뷰를 `parts` 에 그대로 넣는다. 실측:

```
뷰가 슬랩을 공유하는가          true
수집 직후 내용                "hello"
⚠ 슬랩을 덮은 뒤 내용          "XXXXX"
  parts[0] 이 원본 뷰와 같은 참조  true
대조군(복사 보관) 덮은 뒤 내용     "hello"
```

**감사와 봉투가 원격이 보낸 적 없는 바이트를 보고한다** — 불변조건 8의 출력 쪽이다.
`Buffer.concat` 시점에 복사하는 것으로는 늦다. 계획의 페이크는 청크마다
`Buffer.from(s,'utf8')` 로 새로 할당해서 이 결함을 **구조적으로 못 본다.**

### R31-02 | `ch.close()` 가 던지면 Promise 가 영구 대기 | HIGH | conf 90

```
close() 정상일 때        finished
⚠ close() 가 던질 때     던졌다: close-boom   ← grace 타이머가 안 걸린다
```

타이머 콜백의 throw 라 Node 에서 **uncaught** 다 — 장수명 서버면 프로세스가 죽는다.

### R31-03 | connect 가 `ready`/`error` 만 듣는다 | HIGH | conf 88

ssh2 `client.js:806-820` 실물 확인:

```
sock.on('end')   → onDone(); proto.cleanup(); clearTimeout(this._readyTimeout); emit('end')
sock.on('close') → onDone(); proto.cleanup(); clearTimeout(this._readyTimeout); emit('close')
```

**둘 다 `'error'` 를 내지 않고 핸드셰이크 타임아웃까지 지운다.** 서버가 greeting 직후
끊으면 `ready` 도 `error` 도 오지 않아 Promise 가 영원히 대기하고, `destroy()` 도 안
불리며, `finally { client.end() }` 는 `await` 뒤라 도달조차 못 한다. A단계는 호출마다
새 연결을 여므로 누수가 호출 수만큼 쌓인다.

`readyTimeout` 기본값도 확인했다 — `20000`(client.js:141-144), 우리 `timeoutMs` 와 무관하다.

### 저자가 먼저 찾은 것 — `vetRecordOf` 1인자 호출

스니펫은 `vetRecordOf(vetted)` 인데 실제는 `(op, host)` 2인자다(`vet.ts:136`).
`tsc` 가 즉시 물지만 진짜 문제는 **주석이 목적을 잘못 적은 것**이다("런타임 토큰 확인").
이 호출의 요점은 **검증 기록의 호스트와 실제 접속 대상이 같은가**이고,
`wire-and-vet.md` 가 P2-01 로 "편의 오버로드가 생기면 결합 검사는 죽은 코드가 된다" 고
못 박은 자리다.

## HELD — 공격했으나 무너지지 않은 것

- `utf8BoundaryBefore` 의 `if (i === 0) return end === 0 ? 0 : 0` — **버그가 아니다.**
  두 분기 다 0 이 맞다(빈 버퍼 · 선두 없는 절단 둘 다 0 이어야 U+FFFD 가 안 생긴다).
  실측: 빈 버퍼 → 0 · `[80 80 9f]` → 0 · 한글 4에서 → 3 · 이모지 3에서 → 0
- `truncated` 는 `total > kept` 라 후퇴 뒤에도 옳다. `buffer()` 가 `kept` 를 넘거나 던지지 않는다
- `hostVerifier` 는 kex 에서 **먼저** 돌고 false 면 `doFatalError` → `error` 다.
  즉 `error` 핸들러에서 `outcome()` 은 이미 채워져 있다
- `agent: undefined` 는 ssh2 가 조용히 버린다(누수는 없다). 메시지만 나쁘다 —
  그래서 착지 코드는 `SSH_AUTH_SOCK` 부재를 **먼저** 거부한다
- 첫 청크 초과 · 빈 청크 · close+end 이중 `onEnd` · abort-before-attach

## MUTANTS (계획 코드 기준)

1. `if (i === 0) return …` 삭제 — 한글 테스트는 리드가 0xE1 이라 도달하지 않는다
2. `lead >= 0xf0 ? 4` → `3` — 계획 테스트는 3바이트 '한글' 뿐이다
3. `later(finishNow, 0)` → 즉시 `finishNow()` — close 다음 틱의 exit 을 놓친다

셋 다 착지 테스트가 잡도록 케이스를 넣었다.

## 반영

RED(모듈 없음) 확인 → 최소 구현 → GREEN. **745 → 789 passed + 1 skipped.**
mutation 12종 전부 사멸(라운드32 문서에 표). 검증 가능성을 위해 connect 구간을
`openChannel` 로 분리했다 — 계획의 "어댑터 검증은 Task 13" 은 *실제 sshd 동작*에
대해서는 맞지만, R31-03 은 **이벤트 배선 논리**이고 sshd 없이도 틀린다.

**사전이 사후를 대체하지 못한다** — 이어서 라운드32를 돌렸고 오라클 공백 다섯이 더 나왔다.
