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
 * **이것은 경고이지 차단이 아니다.** 차단하지 않는 이유는 정당한 용법이 있기 때문이다
 * (`timeout 5 df -h`). 보안 경계는 **정확 소비**(`anyRest` 부재)이고, 이 목록은
 * 운영자가 자기 규칙을 다시 보게 만드는 장치다 — 스펙 §6-2 "부팅 경고(차단이 아님)".
 *
 * 목록이 불완전하면 그 장치가 조용히 꺼진다. Grok 사전 검증(T5-02)이 초판에서
 * `awk`·`setsid`·`systemd-run` 이 빠진 것을 잡았다 — 셋 다 `anyOne` 하나로 임의 실행이
 * 되고, `nohup`·`nice` 는 목록에 있는데 같은 클래스인 `setsid`·`ionice` 는 없었다.
 */
export const RISKY_ARGV0: readonly string[] = [
  // 셸 — 인자가 곧 스크립트다
  'sh', 'bash', 'dash', 'ash', 'zsh', 'ksh', 'fish',
  // 실행 래퍼 — 뒤따르는 argv 를 그대로 exec 한다
  'env', 'xargs', 'timeout', 'nice', 'ionice', 'chrt', 'stdbuf', 'nohup', 'setsid', 'unshare',
  // 권한·세션 전환
  'sudo', 'su', 'doas', 'systemd-run',
  // 다목적 바이너리 — 서브커맨드가 곧 다른 프로그램이다
  'busybox', 'find', 'eval',
  // 인터프리터 — 한 줄 인자로 임의 코드
  'python', 'python3', 'perl', 'ruby', 'node', 'nodejs', 'php',
  'awk', 'gawk', 'mawk', 'sed',
  // 컨테이너·원격 — 실행 위치를 바꾼다
  'docker', 'podman', 'nsenter', 'ssh', 'scp', 'rsync',
  // 서브프로세스를 여는 플래그가 있는 흔한 도구
  // git -c core.pager=… · tar --to-command=… · zip -TT · make 는 규칙 하나로 임의 실행이 된다
  'git', 'tar', 'zip', 'make',
]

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

/**
 * `argv0` 이 위험 목록에 걸리는가 — **경고의 눈**이다.
 *
 * 정확 일치만 보면 운영자가 `/bin/bash` 나 `python3.12` 로 적는 순간 경고가 사라진다.
 * 그런데 **매칭은 정상 동작하므로 규칙은 그대로 발동한다** — 가장 위험한 형태에서
 * 경고만 조용해지는 셈이다(T5-02).
 *
 * **이 정규화는 경고에만 쓴다.** `matchAllowRule` 은 여전히 `argv0` 을 경로 포함
 * 정확 일치로 다룬다(`/bin/systemctl` ≠ `systemctl`) — 매칭 의미를 바꾸면 auto-allow
 * 범위가 넓어진다. 여기서 넓히는 것은 **의심하는 범위**뿐이다.
 */
export function isRiskyArgv0(argv0: string): boolean {
  const base = argv0.slice(argv0.lastIndexOf('/') + 1)
  if (RISKY_ARGV0.includes(base)) return true
  // 배포본 실제 바이너리 이름: python3.12 · php8.2 · ruby3.1 · nodejs20
  const unversioned = base.replace(/\d+(?:\.\d+)*$/, '')
  return unversioned !== base && RISKY_ARGV0.includes(unversioned)
}
