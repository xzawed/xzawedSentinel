/**
 * 세그먼트로서의 `..` 만 본다. `a..b` 나 `foo..bar` 는 평범한 파일명이다.
 *
 * `/g` 를 붙이지 않는다 — `lastIndex` 를 들고 다니면 같은 정규식의 두 번째 호출이
 * 달라져 **같은 인자가 호출 순서에 따라 통과했다 막혔다** 한다.
 *
 * 이 함수가 `allowlist.ts` 가 아니라 여기 있는 이유: **부팅 게이트(`config/schema.ts`)와
 * 매칭(`allowlist.ts`)이 같은 정의를 써야** 하기 때문이다. 부팅이 "이 규칙은 영원히
 * 매칭되지 않는다" 고 판정하는 근거와 매칭이 실제로 거부하는 근거가 갈리면, 한쪽만
 * 고쳐졌을 때 죽은 규칙이 조용히 살아나거나 산 규칙이 조용히 죽는다.
 * `rules.ts` 는 아무것도 import 하지 않는 잎 모듈이라 순환이 생기지 않는다.
 */
const DOT_DOT_SEGMENT = /(^|\/)\.\.(\/|$)/

export function hasDotDotSegment(s: string): boolean {
  return DOT_DOT_SEGMENT.test(s)
}

/**
 * 위험 `argv0` — **argv0 검사가 의미를 잃는 이름들.**
 *
 * 이 설계의 auto-allow 는 "argv0 이 정확히 이것이고 인자가 정확히 이 모양" 을 본다.
 * 그런데 어떤 프로그램은 **자기 인자를 다시 프로그램으로 실행한다.** 그런 argv0 에
 * `anyOne` 하나만 붙어도 allowlist 는 임의 실행 허가증이 된다:
 *
 *     {argv0:'awk', args:[{anyOne:true},{pathUnder:'/var/log'}]}
 *     → awk 'BEGIN{system("id")}' /var/log/syslog     ← 무승인 통과 (실측)
 *
 * 두 곳이 쓴다. 어느 쪽도 실행을 막지 않는다 — 정당한 용법이 있다(`timeout 5 df -h`).
 *
 *   - **부팅 경고**(스펙 §6-2) — auto-allow 의 경계는 정확 소비(`anyRest` 부재)이고, 경고는 운영자가 규칙을 다시 보게 한다.
 *   - **세션 창**(불변조건 4) — 이 이름은 창을 타지도 열지도 못하고 매번 묻는다(`pipeline.ts` 의 `rideable`).
 *
 * **이름의 목록이라 완전할 수 없다** — 이름을 바꾼 사본, 안에서 셸을 부르는 스크립트, 여기 없는 실행기는 못 가린다.
 * 그래서 창을 여는 것은 여전히 그 호스트의 명령을 맡기는 일이다. 이름은 소문자로 적는다(`isRiskyArgv0` 가 그렇게 본다).
 *
 * 목록이 불완전하면 두 장치가 조용히 꺼진다. Grok 사전 검증(T5-02)이 초판에서
 * `awk`·`setsid`·`systemd-run` 이 빠진 것을 잡았다 — 셋 다 `anyOne` 하나로 임의 실행이
 * 되고, `nohup`·`nice` 는 목록에 있는데 같은 클래스인 `setsid`·`ionice` 는 없었다.
 */
const PROGRAMS: readonly string[] = Object.freeze([
  // 셸 — 인자가 곧 스크립트다
  'sh', 'bash', 'dash', 'ash', 'zsh', 'ksh', 'fish', 'csh', 'tcsh', 'mksh', 'rbash',
  // 실행 래퍼 — 뒤따르는 argv 를 그대로 exec 한다
  'env', 'xargs', 'timeout', 'nice', 'ionice', 'chrt', 'stdbuf', 'nohup', 'setsid', 'unshare',
  'time', 'chroot', 'flock', 'watch', 'parallel', 'script', 'taskset', 'prlimit', 'setarch', 'setpriv', 'runcon',
  'strace', 'ltrace', 'gdb', 'entr', 'run-parts', 'start-stop-daemon', 'sshpass',
  'tmux', 'screen',
  // 동적 로더 — `ld-linux-x86-64.so.2 /bin/sh …`. 접두로 걸린다
  'ld',
  // 권한·세션 전환
  'sudo', 'su', 'su-exec', 'gosu', 'doas', 'systemd-run', 'runuser', 'pkexec',
  // 다목적 바이너리 — 서브커맨드가 곧 다른 프로그램이다
  'busybox', 'toybox', 'find',
  // 인터프리터 — 한 줄 인자로 임의 코드
  'python', 'python3', 'pypy', 'ipython', 'perl', 'ruby', 'node', 'nodejs', 'php', 'lua',
  'awk', 'gawk', 'mawk', 'nawk', 'sed', 'm4', 'luajit', 'tclsh', 'expect', 'pwsh', 'deno', 'bun', 'rscript',
  'vi', 'vim', 'ex', 'nvim', 'emacs',
  // 컨테이너·원격 — 실행 위치를 바꾼다
  'docker', 'podman', 'nerdctl', 'kubectl', 'nsenter', 'ssh', 'scp', 'rsync',
  // 서브프로세스를 여는 플래그가 있는 흔한 도구
  // git -c core.pager=… · tar --to-command=… · zip -TT · make 는 규칙 하나로 임의 실행이 된다
  'git', 'tar', 'zip', 'make', 'npm', 'npx', 'yarn', 'pnpm', 'uv',
])

/**
 * 배포본 변종이 없는 이름 — 정확히 이것일 때만 의심한다. 접두로도 보면 `test-db.sh` · `sg_scan` 이 걸린다.
 *
 * 대부분은 로그인 셸의 내장이고, 인용해도 내장으로 풀린다. `printf` 부터 `unset` 까지는 실행기로 안 보이지만 bash 가
 * 변수 이름 자리의 배열 첨자를 계산하며 그 안의 명령을 돌린다 — `'printf' '-v' 'a[$(id)]' 'x'`(bash 5.2.26 실측, dash 는
 * 거절한다). 마지막 줄은 zsh 의 것이고 재지 않고 넣었다.
 */
const EXACT_ONLY: readonly string[] = Object.freeze([
  'command', 'builtin', 'exec', 'eval', '.', 'source', 'trap', 'compgen', 'jobs', 'mapfile', 'readarray',
  'printf', 'test', '[', 'let', 'read', 'declare', 'typeset', 'unset',
  'sg',
  'emulate', 'noglob', 'nocorrect',
])

/**
 * **동결한다.** `readonly` 는 타입 마찰일 뿐이라 `RISKY_ARGV0.length = 0` 한 줄로 위험 argv0 경고 전체가 꺼졌다
 * (라운드28 실측: `isRiskyArgv0('bash')` true → false). 비우면 부팅 경고와 세션 창의 예외가 같이 꺼진다.
 */
export const RISKY_ARGV0: readonly string[] = Object.freeze([...PROGRAMS, ...EXACT_ONLY])

/**
 * 정규식 매칭 **입력**의 상한. 넘으면 auto-allow 하지 않는다 — **거부가 아니라
 * 승인 에스컬레이션**이다(스펙 §6-2 · B-34). 4096 을 넘는 인자를 실행할 수 없다는
 * 뜻이 아니라, 사람이 한 번 보고 승인해야 한다는 뜻이다.
 *
 * ⚠ **이 상수는 ReDoS 통제가 아니다.** 초판 주석은 "정규식 매칭 입력을 유계로 만들어
 * ReDoS 를 구조적으로 제한한다" 였는데 실측이 그것을 무너뜨렸다(B-6 재판정):
 *
 *     (a+)+$   인자 31바이트 → 7,921 ms · 32바이트 → 15,040 ms
 *
 * **폭발 지점이 31바이트다.** 4096 은 그보다 132배 위라 도달하지 않는 지점을 자르고
 * 있었다. ReDoS 통제는 `config/schema.ts` 의 `nestedQuantifierIssue` 부팅 거부다.
 */
export const MAX_AUTO_ALLOW_ARG_BYTES = 4096

/** csh 계열 로그인 셸은 따옴표 속 줄바꿈에서 명령을 끊는다. 서버는 원격의 셸을 모르므로 사람이 보게 한다(B-192). */
export const hasNewline = (s: string): boolean => s.includes('\n')

/**
 * `argv0` 이 위험 목록에 걸리는가 — 경고와 세션 창이 같이 쓰는 **의심의 눈**이다.
 *
 * 정확 일치만 보면 운영자가 `/bin/bash` 나 `python3.12` 로 적는 순간 경고가 사라진다.
 * 그런데 **매칭은 정상 동작하므로 규칙은 그대로 발동한다** — 가장 위험한 형태에서
 * 경고만 조용해지는 셈이다(T5-02).
 *
 * **이 정규화를 매칭에 쓰지 않는다.** `matchAllowRule` 은 여전히 `argv0` 을 경로 포함
 * 정확 일치로 다룬다(`/bin/systemctl` ≠ `systemctl`) — 매칭 의미를 바꾸면 auto-allow
 * 범위가 넓어진다. 여기서 넓히는 것은 **의심하는 범위**뿐이다. 대소문자를 접는 것도 그래서다 — 안 가리는 파일시스템에서는
 * `/bin/SH` 가 셸이다.
 */
export function isRiskyArgv0(argv0: string): boolean {
  const base = argv0.slice(argv0.lastIndexOf('/') + 1).toLowerCase()
  if (RISKY_ARGV0.includes(base)) return true

  /**
   * **선행 알파벳 접두**로 한 번 더 본다.
   *
   * 초판은 "끝의 버전 숫자만" 떼어 재검사했다(`base.replace(/\d+(?:\.\d+)*$/,'')`).
   * 그래서 숫자 뒤에 무엇이든 붙으면 전부 침묵했다 — 라운드20 이 실제 배포본 이름
   * 14종으로 실측했다:
   *
   *     python3.13t (free-threaded) · python3.12d (debug) · python3.8m (pymalloc)
   *     php8.2-cgi · gawk-5.3.0 · bash-static · pypy3.10 · lua5.4 · ipython3
   *
   * 알파벳이 아닌 문자(숫자 · `.` · `-`)가 나오는 순간 자르면 위 전부가 걸린다.
   *
   * **오탐이 늘지 않는 이유**: 이름 전체가 알파벳이면 접두 = 원본이므로 새로 걸리는
   * 것이 없다. `envsubst` · `sshd` · `findmnt` · `zipinfo` · `makeinfo` 는 전부
   * 알파벳뿐이라 접두가 자기 자신이고 목록에 없다(실측 확인). 새로 걸리는 것은
   * **숫자나 구분자로 이어지는 이름**뿐이며, 그것이 정확히 배포본 변종의 형태다.
   */
  const alphaPrefix = /^[a-z]+/.exec(base)?.[0]
  return alphaPrefix !== undefined && alphaPrefix !== base && PROGRAMS.includes(alphaPrefix)
}
