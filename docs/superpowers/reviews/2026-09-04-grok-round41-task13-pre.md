# 라운드41 — Task 13 사전 적대 검증 (계획 스니펫)

**대상** `docs/superpowers/plans/2026-08-10-sentinel-ssh-phase-a.md` **383~522행** (140줄).
미착수 태스크이므로 **스니펫이 곧 다음에 타이핑될 코드**다.

**수단** Grok(`grok_build_delegate`, `read-only`, 기본 모델) — 1회에 붙었다. 세 라운드 연속.

**왜 이 태스크가 특별한가** — 지금까지의 1042개 유닛 테스트는 **인용기를 인용기의 모델로**
검증했다. 실셸 왕복은 그 오라클 공모를 닫는 유일한 경로다(`.claude/rules/tdd-evidence.md`).
**그래서 이 라운드의 판정자는 Grok 도 나도 아니고 실제 셸이다.**

**판정** — `VERDICT: can Task 13 be typed from these snippets as-is — NO because T1 oracle and harness contract are wrong`

전건을 직접 재현했다. **8건 중 일곱은 확인, 하나는 반박.**

---

## 위임 전에 내가 먼저 실측한 것 — 환경 축

| 항목 | 실측 |
|---|---|
| Docker | **Desktop 29.7.2**, linux/x86_64. 돈다 |
| busybox ash | **1.37.0** (alpine:3). `CLAUDE.md` 가 "호스트에 없다" 고 적은 축이 **열렸다** |
| dash | debian·alpine 둘 다 닿는다 |
| **Git Bash 경로 변환** | `/bin/ash` 가 `C:/Program Files/Git/usr/bin/ash` 로 바뀌어 `docker run` 이 죽는다. **`MSYS_NO_PATHCONV=1` 이 필수**다 |
| `tsconfig.test.json` | `packages/*/test/**` 만 덮는다 — `test/integration`·`test/docker` 는 **타입체크 밖**(B-22 확인) |
| `engines.node` | `>=20` 인데 vite 8.2.1 은 `^20.19.0 \|\| >=22.12.0` 을 요구한다(B-56 확인) |
| `.gitignore` | 키 규칙이 **없다**(B-25 확인). Dockerfile 은 `test_key.pub` 를 COPY 하는데 생성 절차가 없다(B-71) |
| `.dockerignore` | 이미 있고 `packages/` 를 **의도적으로** 제외한다 — 스스로 이유를 적어 뒀다. **B-20 은 이미 무효**로 보인다 |

---

## Grok 의 8건 — 전건 재현

### R41-01 · T1 의 NUL-split 오라클이 빈 인자 결함을 가린다 · CRITICAL · **확인**

실제 셸 셋에서 쟀다:

```
dash/bash/ash 원시 바이트        "a\0b\0c\0"
  split 결과 (4조각)            ["a","b","c",""]
  ⇒ 마지막이 빈 조각인가          true
['a','','b'] 의 split          ["a","","b",""]
  ⇒ filter(Boolean) 을 쓰면     ["a","b"]
  ⇒ 빈 인자를 통째로 떨구는 인용기가 통과하는가   true
```

`printf '%s\0'` 은 **구분자가 아니라 종결자**를 찍는다. 꼬리 빈 조각이 항상 하나 생기고,
코퍼스의 `""` 항목은 그 인공물과 구별되지 않는다. `filter(Boolean)` 로 치우면
**빈 인자를 통째로 떨구는 인용기가 통과한다**(실측 `true`).

### R41-02 · 계획 코퍼스는 판별력이 거의 없다 · HIGH · **확인, 그리고 정량화했다**

`posixQuote` 의 변환은 **하나**다 — 전부 홑따옴표로 감싸고 `'` 를 `'\''` 로. 그러면
"메타문자만 골라 감싸는" 판본이나 "겹따옴표를 쓰는" 판본이 진짜 경쟁 가설이다.
겹따옴표 인용기를 만들어 36항목 코퍼스를 세 셸에 돌렸다:

```
코퍼스 총 항목                     36
올바른 인용기가 왕복 실패한 항목        없다 (0)          ← 오탐 가드
틀린 인용기를 잡아내는 항목 수         5
  잡아내는 것 : "$(id)" "`id`" "$HOME" "${IFS}" "$((1+1))"
  그중 계획 코퍼스에 있는 것          "$(id)" "`id`"
계획 코퍼스 중 판별력 0 인 항목        17/19
```

**계획이 나열한 19개 중 17개가 이 mutant 에 대해 아무것도 하지 않는다.**
`--`·`-rf`·`*`·`~`·`a; reboot`·`a | b`·3000자 — 겹따옴표로 감싸도 `printf %s` 왕복은 그대로
성립한다. 반면 계획에 **없는** `$HOME`·`${IFS}`·`$((1+1))` 는 잡는다.

이것이 이 라운드에서 가장 값진 발견이다. 코퍼스가 커 보인다고 판별력이 있는 게 아니다.

### R41-03 · T1b 가 C2 를 재현하지 못한다 · HIGH · **반박**

Grok 은 `cdPrefixShell` 의 `&&` 가 최상위 `||` 에 결합하는 버그를 지목했다.
**착지한 코드는 `&&` 를 쓰지 않는다:**

```
조립된 wire   "CDPATH= cd -- '/no/such/dir' || exit $?\necho LEAK"
```

`|| exit $?` 뒤에 **개행**이 있어 문장이 끊긴다. Grok 이 제시한 정확한 구성을 포함해
여섯 개를 세 셸에 돌렸다:

```
"echo SAFE || echo LEAK"    안 샘 (전 셸 무출력)
"echo A && echo B"          안 샘
"echo X; echo Y"            안 샘
") ; echo LEAK"             안 샘
"true"                      안 샘
"echo LEAK &"               안 샘
[오탐 가드] cwd=/tmp        "/tmp\nSAFE\n"   ← 성공 경로는 정상 실행된다
```

**재현되지 않았다.** Grok 은 계획의 *주석*에 적힌 C2 서술을 읽고 코드에 그 버그가 있다고
가정했는데, 코드는 이미 고쳐져 있다. **저자 반박.**
다만 T1b 자체는 여전히 필요하다 — 위 여섯 개가 바로 그 회귀 가드다.

### R41-04 · `passwd` sed 가 조용하고 dash 경로가 틀렸다 · HIGH · **확인**

```
dash   /usr/bin/dash
bash   /bin/bash
ash    /bin/ash
sh     /bin/sh
```

alpine 의 dash 는 **`/usr/bin/dash`** 다. 계획의 `adduser -D -s /bin/dash tester` 는
**존재하지 않는 셸**을 지정하고, 그 뒤의 `sed 's#/bin/dash#/bin/<shell>#'` 는 그 틀린
경로를 기준으로 치환한다. `sed` 가 아무것도 못 맞춰도 **조용히 성공**하므로,
테스트는 자기가 어느 셸을 시험했는지 모른 채 초록이 된다.

### R41-05 · NUL 항목이 벡터 전체를 죽인다 · HIGH · **확인**

```
NUL 을 섞은 argv    거부 (UNQUOTABLE_ARG) — **벡터 전체가 죽는다**
  ⇒ 그 실행에서 셸이 도는가   아니다. 0개 셸
```

계획 코퍼스의 마지막 항목 `"\0 은 별도 — assemble 이 거부하는지"` 를 `printf` argv 에
펼치면 `assemble` 이 **벡터 전체**를 거부한다. T1 이 통째로 안 돈다.

### R41-06 · T2 가 어댑터 입구를 기록한다 · HIGH · **확인 (구조적)**

데코레이터는 어댑터 **바깥**이라 그 안을 볼 수 없다. 착지한 어댑터는
`vetted.wire.text` 를 `openChannel` → `client.exec(wireText, …)` 로 그대로 넘기지만,
**어댑터가 안에서 다시 조립하는 mutant 를 이 스냅샷은 잡지 못한다.** 그것은 이미 유닛
테스트가 보는 것과 같은 값을 한 번 더 보는 것이다.

### R41-07 · T5 가 부작용을 지목하지 않고 회전이 재시작을 빠뜨렸다 · HIGH · **확인**

```
② 파일 회전, 재시작 없음    OK        ← 실행이 성공했다
   ⇒ 파일 기준 키가 바뀌었나  true
```

`rm -f /etc/ssh/ssh_host_* && ssh-keygen -A` 만으로는 **sshd 가 옛 키를 계속 들고 있다.**
계획은 두 곳에서 서로 다르게 적었다(`ssh-keygen -A -f` vs `… && docker restart`).
재시작이 필수다.

### R41-08 · 하네스 계약이 T5 를 표현하지 못한다 · HIGH · **확인, 그리고 내가 하나 더 찾았다**

Grok 의 지적(회전·추가 포트·throw 시 컨테이너 누수·준비 대기 부재)은 전부 맞다.
**재현하다가 그 위에 하나를 더 찾았다** — 이것이 이 라운드에서 두 번째로 값진 것이다:

```
③ 재시작 후 포트    32793 **바뀌었다**   (최초 32792)
④ 옛 포트로 실행    SSH_CONNECT_FAILED: connect ECONNREFUSED 127.0.0.1:32792
```

**`docker restart` 는 `-P` 로 게시한 포트를 재할당한다.** 계획의 T5 를 그대로 쓰면
"호스트키가 바뀌었다" 를 시험하려던 것이 **"연결이 안 된다" 를 시험하는 것**으로 조용히
바뀐다. 코드가 `HOST_KEY_MISMATCH` 가 아니라 `SSH_CONNECT_FAILED` 로 나오는데, 단언이
느슨하면 **엉뚱한 이유로 초록**이 된다. 라운드38·40에서 두 번 겪은 그 클래스가
하네스 층에서 세 번째로 나왔다.

포트를 제대로 추적하면 제품은 **정확하다**:

```
⑤ 새 포트로 (미등록 포트)              HOST_KEY_UNKNOWN   ← 자동 TOFU 없음
⑥ 새 포트 + 옛 키 등록 = 진짜 불일치     HOST_KEY_MISMATCH  ← 기대값 그대로
```

부수적으로: `docker logs` 는 sshd 출력을 **stderr 로** 낸다. stdout 만 읽는 준비 대기는
영원히 기다린다(실측 — 첫 시도가 그렇게 죽었다).

---

## 전 구간 스모크 — 성립한다

착지한 어댑터로 실제 sshd 에 붙여 왕복시켰다:

```
sshd 준비까지        167ms
exitCode            0
stdout 바이트        "a'b'c\0$(id)\0\0"
  ⇒ 왕복 복원         ["a'b'c","$(id)",""]
  ⇒ 원본과 같은가      true      ← 빈 문자열까지 바이트 동일
```

**Task 13 의 전제가 확인됐다.** 인용기가 실제 셸에서 왕복한다.

---

## 반영 방침

계획은 미착수이므로 `.claude/rules/doc-discipline.md` 대로 **스니펫을 고친 코드로 교체**한다.

1. **T1 오라클** — `Buffer` 로 split 하고 꼬리 빈 조각을 **정확히 하나** 벗긴 뒤
   `Buffer.compare` 로 대조한다. `filter(Boolean)` 금지. `""` 는 별도 케이스로 둔다.
2. **코퍼스** — 판별력으로 고른다. `$HOME`·`${IFS}`·`$((1+1))`·`#`·`>`·`?`·`{a,b}` 추가.
   그리고 **틀린 인용기가 죽는지**를 같은 파일에서 확인한다(오라클이 공허하지 않다는 증명).
3. **NUL** — `printf` 벡터에서 빼고 `expect(() => assemble(...)).toThrow` 로 분리한다.
4. **셸 신원** — `command -v` 로 해석하고, **`echo $0` 왕복으로 실제로 그 셸인지 확인**한
   뒤에만 테스트를 돈다. sed 가 조용히 실패하면 하네스가 던진다.
5. **T2** — `ClientLike` 이음매에 페이크를 끼워 **`client.exec` 가 받은 인자**를 본다.
   어댑터 바깥의 데코레이터로는 어댑터를 시험할 수 없다.
6. **T5** — 원격 카나리(`touch`)로 **실행되지 않았음**을 증명하고, 회전은
   `ssh-keygen -A` + **재시작** + **포트 재획득** + **blob 재독**을 함께 한다.
7. **하네스** — `{ id, host, port, hostKeyBlob, shell, rotateKeys(), stop() }`.
   `docker run` 직후부터 `try/finally`, 준비 대기는 **stderr 도 읽고**,
   Docker 가 없으면 **스킵**한다. `MSYS_NO_PATHCONV=1` 을 모든 docker 호출에 건다.
8. **B-22** — `tsconfig.test.json` 이 `test/**` 를 덮게 한다. 안 그러면 이 태스크의
   코드가 통째로 타입체크 밖이다.

## 저자 반박 (재현되지 않아 반영하지 않음)

- **R41-03 의 C2** — `cdPrefixShell` 은 `&&` 가 아니라 `|| exit $?` + 개행을 쓴다.
  Grok 이 지목한 구성을 포함해 여섯 개를 세 셸에 돌려 **하나도 새지 않았다.**
  오탐 가드(`cwd=/tmp` → `/tmp\nSAFE`)도 통과했다. 계획의 *주석*이 낡은 것이지 코드가
  틀린 것이 아니다.
