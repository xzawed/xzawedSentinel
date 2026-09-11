# 라운드51 — T2 착지분 사후 검증 (B-21 · B-100)

- **대상**: `test/integration/cwd-cdpath.test.ts` · `test/integration/shell-function-hijack.test.ts` · `test/docker/Dockerfile.sshd` · 스펙 §9-17 정정
- **수단**: `grok_build_delegate` · `sandbox: read-only` · `grok-4.6` · 세션 `01a08de6`
- **시점**: 구현 후. **제품 코드는 바뀌지 않았다**(테스트·픽스처·문서만)
- **묻는 것**: 새 테스트가 공허한가 · **공유 픽스처 변경이 다른 테스트를 약화시켰는가**

**결론부터**: 판정은 `FIX-FIRST` 였고 **옳았다.** 라운드50에서 내가 한 문서 정정이
**과잉 교정**이었다 — alpine 한 상자의 실측을 `ssh host 'cmd'` 일반 법칙으로 올렸다.
**초판 문장이 더 정확했다.** 되돌렸다.

## 사후 실측 (Claude, 호스트)

    cwd-cdpath              9 passed (3셸 × 3팔)
    shell-function-hijack   4 passed
    npm run test:integration 89 passed (추가 전 76)
    npm run check            1,202 passed

mutant 3종은 **적용 여부를 먼저 확인하고** 판정했다(`tdd-evidence.md`):

    CDPATH_GUARD='' 만        3 fail (와이어 단언) · exec 팔은 **초록 유지**
    normalizeCwd identity 만  3 fail (와이어 단언) · exec 팔은 **초록 유지**
    둘 다                     6 fail · 제품 exec 팔이 실제 '/tmp/elsewhere/proj\nDECOY\n' 로 죽는다

## 발견

### R51-A4 · **내 문서 정정이 과잉 교정이었다** · HIGH · conf 88 — **재현됨 · 되돌렸다**

라운드50에서 나는 §9-17 의 도달 경로를 이렇게 고쳤다:

> `~/.bashrc` 는 **이 호출 모드에서 소싱되지 않는다**. `ssh host 'cmd'` 는 비대화형·비로그인이다.

**틀렸다.** 소싱 여부는 호출 모드가 아니라 **bash 빌드 옵션**(`SSH_SOURCE_BASHRC`)이 정한다.
Grok 의 재현 명령을 그대로 돌렸다:

    ubuntu 24.04 · bash 5.2.21 (glibc) · SSH_CLIENT 설정 → BASHRC_HIT · RAN flags=hBc
    ubuntu 24.04 · bash 5.2.21         · SSH_CLIENT 없음 → (없음)
    alpine 3.24  · bash 5.3.9  (musl)  · SSH_CLIENT 설정 → (없음) · RAN flags=hmtBc

실 sshd 는 **항상 `SSH_CLIENT` 를 설정**하므로 Debian 계열에서는 `~/.bashrc` 가 **실제
도달 경로**다. 우리 하네스가 alpine 이라 그 축을 못 보는 것이지 경로가 없는 것이 아니다.

즉 **초판의 "배포판에 따라 `~/.bashrc`" 가 옳았고 내가 그것을 지웠다.** 그리고 그 방향이
나쁘다 — 한계를 실제보다 **작아 보이게** 만드는 정정이다.

덧붙여 Grok 이 잡은 정밀도 하나: Debian 기본 `~/.bashrc` 는 skel 5~9행에 비대화형이면
`return` 하는 가드가 있어 **그 아래 정의된 `cd()` 는 실행되지 않는다.** 가드 **위**에
놓인 것만 도달한다. 직접 확인했다(`/etc/skel/.bashrc:5-9` 의 `case $- in … esac`).

조치: 스펙 §9-17 을 **빌드별로 한정**해 다시 적었고, 같은 과잉 일반화를 담고 있던
**테스트 이름·주석과 Dockerfile 주석도** 함께 고쳤다. 첫 팔은 이제 "스펙이 과장했다" 의
증거가 아니라 **이 픽스처의 특성화**로 읽힌다 — 다른 상자에서 빨간 것이 정상이다.

> **이것이 사후 라운드의 존재 이유다.** 라운드50은 설계를 공격해 두 항목을 버리게 했고,
> 라운드51은 **그 라운드가 만든 문서 결함**을 잡았다. 한 번의 적대 검증으로는 부족했다.

### R51-A1 · 공유 픽스처 변경의 폭발 반경 — **다른 테스트는 안 다쳤다** · LOW · conf 93 — **수용**

가장 걱정한 축이다. `PermitUserEnvironment yes` 는 **공유** 이미지에 들어간다.

Grok 이 ssh2 로 직접 재서 답했다 — 파일이 없으면 세션 env 는
`HOME LOGNAME MAIL PATH PWD SHELL SHLVL SSH_* USER _` 뿐이고 `CDPATH`·`BASH_ENV`·
`LD_PRELOAD`·`LANG` 전부 `UNSET` 이다. `rm` 한 다음 세션도 동일 — **세션 간 누수 없음**.

그리고 각 스위트는 `startSshd` 로 **새 컨테이너**를 띄우고, 새 이미지의 홈에는
`.bashrc`·`.profile`·`.ssh/environment` 가 없다. T1 의 `'$HOME'` 은 인용된 argv 바이트라
원격 `HOME` 이 달라져도 왕복이 안 바뀌고, T2 의 `cwd` 는 절대경로라 CDPATH 정의역 밖이다.
`cli-smoke` 는 sshd 를 아예 안 띄운다.

**다만 내 주석이 빠뜨린 것이 있었다**: PUE 는 `authorized_keys` 의 `environment=` 접두도
함께 켠다. 하네스는 접두 없는 순수 pubkey 한 줄만 넣으므로 지금은 그 경로를 타지 않지만,
**픽스처가 기본 OpenSSH 와 달라졌다는 사실**은 적어 두어야 한다. Dockerfile 주석에 넣었다.

### R51-A2 · 오라클 팔의 와이어가 주장대로다 — **공허하지 않다** · MEDIUM · conf 92 — **수용**

가장 중요한 확인이었다. 오라클 팔이 `kind:'shell'` 인데, `assemble` 이 shell 경로에도
가드를 끼워 넣는다면 **스위트 전체가 공허**해진다. Grok 이 실제 와이어를 덤프했다:

    오라클 shell (cwd 없음)   cd -- 'proj' && cat marker              ← 두 가드 **모두 없음**
    제품 exec (cwd:'proj')    CDPATH= cd -- './proj' && 'cat' 'marker'
    하이재킹 exec             CDPATH= cd -- '/tmp/target' && 'cat' 'marker'

`cdPrefixShell` 은 `cwd === undefined` 면 빈 문자열을 낸다(`assemble.ts:129-130`).
**오라클은 의도대로 두 가드를 모두 벗는다.**

남은 구멍 둘을 지적했고 수용했다: ① 하이재킹 첫 팔은 음성 단언뿐이라 같은 경로의
양성 대조가 없다 — A4 의 재프레이밍으로 성격을 바꿔 해소했다. ② 넷째 팔은
`cdPrefixExec` 를 타지 않아 제품 와이어가 아니라 POSIX 조회를 특성화한다 — 파일이
이미 그렇게 적고 있다.

### R51-A3 · 스위트 간 간섭 — **현재 코드에서 거짓 초록 경로 없음** · LOW · conf 90 — **수용**

`vitest.config.ts:15` 가 `fileParallelism: false` 이고 `it.concurrent` 가 없다. 각
`startSshd` 는 새 `-P` 컨테이너이고 `afterAll` 이 `docker rm -f` 한다.
Grok 이 **거짓 초록을 만드는 인터리빙을 못 찾았다**고 명시했다.

잠복 하나는 수용했다: 하이재킹 셋째 팔의 정리가 단언 **뒤**에 있어, 그 단언이 던지면
정리가 안 돈다. 지금은 각 팔이 시작할 때도 지우므로 거짓 초록은 안 나지만
(빠뜨린 팔이 생기면 **거짓 빨강** 쪽이다) **다음 사람이 테스트를 추가할 때 깨진다.**
`afterEach(() => plantEnv(undefined))` 로 정리 소유권을 옮겼다.

## 무너지지 않은 것

- **오라클 팔이 진짜로 두 가드를 벗는다** — 공격의 주 표적이었고 와이어 덤프로 확인됐다.
- PUE 가 파일 없는 테스트의 세션 env 를 **바꾸지 않는다**(env 덤프로 확인).
- 컨테이너·포트가 스위트 간에 재사용되지 않는다.
- `packages/core/src/wire/assemble.ts` 는 **변경 없음** — 이 작업은 제품 코드를 안 건드렸다.
- 라운드50 의 `command cd` 판단(무한 후퇴라 채택 안 함)은 공격받지 않았다.

## 반영

| ID | 조치 |
|---|---|
| R51-A4 | 스펙 §9-17 을 **빌드별 한정**으로 재정정. 테스트 이름·주석 · Dockerfile 주석 동반 수정 |
| R51-A1 | Dockerfile 주석에 `authorized_keys environment=` 함의 추가 |
| R51-A2 | 수용 — 조치 불요(A4 재프레이밍으로 ① 해소) |
| R51-A3 | `afterEach` 로 심기 정리 소유권 이동 |

## 판정

    LAND VERDICT: FIX-FIRST — §9-17 이 alpine 의 bash 시작 동작을 `ssh host 'cmd'` 일반
    법칙으로 적었다

**고쳤다.** 재검증: `cwd-cdpath` 9 · `shell-function-hijack` 4 · `npm run check` 1,202 초록.
