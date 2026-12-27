import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { parseConfig } from '../src/config/load.js'
import { createPolicyEngine } from '../src/policy/engine.js'
import { createFileInventory } from '../src/inventory/file-inventory.js'
import { localPrincipal } from '../src/principal.js'
import { isRiskyArgv0 } from '../src/policy/rules.js'
import type { AllowRule } from '../src/config/schema.js'

/**
 * **`examples/` 는 운영자가 그대로 베끼는 것이다** — 썩으면 베낀 사람이 깨진다.
 *
 * 실측으로 잡은 자리 둘(2026-09-10):
 *
 *   ① 초판 프리셋에 `$comment` 키를 넣었는데 스키마가 `.strict()` 라 **부팅 거부**였다.
 *      한 번도 안 돌려 봤다면 복사한 운영자 전원이 `[CONFIG_INVALID]` 를 봤다.
 *   ② 초판 테스트는 **규칙 집합을 잠그지 않았다.** 라운드47 Grok 이 잡았고 재현했다 —
 *      `systemctl start` 와 `nc` 규칙을 프리셋에 **추가해도 25건 전부 초록**이었다.
 *      "이 명령들이 막힌다" 만 세면 *새 규칙으로 열린 것*은 아무도 안 본다.
 *
 * 그래서 이 파일은 셋을 못 박는다:
 *   1. 예시가 스키마를 통과한다 (부팅 가능)
 *   2. **규칙 집합이 정확히 이것뿐이다** — 추가·확장이 전부 빨강 (②의 답)
 *   3. 의도한 것은 통과하고 의도하지 않은 것은 막힌다 (오탐 가드 포함)
 */

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '../../..')
const PRESET = path.join(ROOT, 'examples/monitoring.config.json')

const cfg = parseConfig(JSON.parse(readFileSync(PRESET, 'utf8')), 'posix')
const engine = createPolicyEngine(cfg)
const principal = localPrincipal(cfg.tenantId)
const host = createFileInventory(cfg).resolve(principal, 'web1')

const decide = (argv: readonly string[]): string =>
  engine.evaluate(principal, host, { kind: 'exec', argv }).kind

/** 규칙 하나를 사람이 읽을 수 있는 서명으로. 잠금 목록의 실패 메시지가 읽혀야 한다. */
const signature = (r: AllowRule): string => {
  const args = r.args.map((a) => {
    if ('arg' in a) return a.arg
    if ('argPattern' in a) return `/${a.argPattern}/`
    if ('pathUnder' in a) return `under:${a.pathUnder}`
    return '<any>'
  })
  return [r.argv0, ...args].join(' ')
}

describe('examples/monitoring.config.json — 운영자가 베끼는 것', () => {
  it('스키마를 통과한다 — 이 예시로 부팅할 수 있다', () => {
    expect(cfg.hosts.length).toBeGreaterThan(0)
    expect(cfg.policy.autoAllow.length).toBeGreaterThan(0)
  })

  /**
   * **이것이 이 파일의 본론이다.**
   *
   * 규칙을 하나 더 넣거나 `arg` 를 `anyOne` 으로 넓히면 여기서 죽는다. 프리셋을 **넓히는
   * 것은 결정**이므로 diff 에 드러나야 한다 — 이 목록을 같이 고치는 것이 그 드러남이다.
   */
  it('auto-allow 규칙 집합이 정확히 이것뿐이다', () => {
    expect(cfg.policy.autoAllow.map(signature)).toEqual([
      'uptime',
      'uname -a',
      'df -h',
      'free -m',
      'vmstat 1 5',
      'systemctl is-active /[a-zA-Z0-9][a-zA-Z0-9._@-]{0,63}/',
    ])
  })

  it('프리셋에 위험 argv0 가 없다', () => {
    // 있으면 부팅이 경고를 낸다. 예시가 경고를 유발하면 운영자가 경고를 정상으로 배운다.
    const risky = cfg.policy.autoAllow.map((r) => r.argv0).filter((a) => isRiskyArgv0(a))
    expect(risky, `예시가 위험 argv0 를 auto-allow 한다: ${risky.join(', ')}`).toEqual([])
  })

  it.each([
    ['uptime'],
    ['uname', '-a'],
    ['df', '-h'],
    ['free', '-m'],
    ['vmstat', '1', '5'],
    ['systemctl', 'is-active', 'nginx'],
    ['systemctl', 'is-active', 'nginx.service'],
    ['systemctl', 'is-active', 'getty@tty1.service'],
  ])('관찰 명령이 무승인으로 통과한다: %s', (...argv) => {
    expect(decide(argv)).toBe('allow')
  })

  /**
   * 오탐 가드. 각 항목이 무엇을 지키는지 적는다 — 규칙을 넓힐 때 무엇을 깨는지 보이게.
   */
  it.each([
    [['df'], '인자 개수 정확 일치 — 규칙보다 적으면 안 된다'],
    [['df', '-h', '/'], '인자 개수 정확 일치 — 규칙보다 많으면 안 된다'],
    [['systemctl', 'restart', 'nginx'], '제어 동사는 관찰 프리셋에 없다'],
    [['systemctl', 'start', 'nginx'], '제어 동사는 관찰 프리셋에 없다'],
    [['systemctl', 'status', 'nginx'], 'status 는 ExecStart·환경을 노출해 기본에서 뺐다'],
    [['systemctl', 'is-active', '--all'], '유닛 이름은 - 로 시작할 수 없다 (라운드47 P1-01)'],
    [['systemctl', 'is-active', '--user'], '유닛 이름은 - 로 시작할 수 없다'],
    [['systemctl', 'is-active', 'nginx;rm -rf /'], 'argPattern 이 유닛 문자만 받는다'],
    [['systemctl', 'is-active', '../../etc/shadow'], 'argPattern 이 경로 문자를 안 받는다'],
    [['journalctl', '-u', 'nginx', '-n', '50'], '로그는 기본에서 뺐다 — 가이드의 옵트인'],
    [['ss', '-tuln'], '포트 지도는 기본에서 뺐다 — 가이드의 옵트인'],
    [['nc', '10.0.0.1', '22'], '프리셋에 없는 argv0'],
    [['rm', '-rf', '/'], '프리셋에 없는 argv0'],
    [['cat', '/etc/shadow'], '프리셋에 없는 argv0'],
  ])('의도하지 않은 것은 통과하지 않는다: %s', (argv) => {
    expect(decide(argv)).toBe('needs-approval')
  })

  it('셸 스크립트는 프리셋과 무관하게 에스컬레이션이다', () => {
    expect(engine.evaluate(principal, host, { kind: 'shell', script: 'df -h' }).kind)
      .toBe('needs-approval')
  })

  it('`cwd`·`env` 를 달면 프리셋으로 통과하지 않는다 (불변조건 5)', () => {
    expect(decide(['df', '-h']), '대조군').toBe('allow')
    expect(engine.evaluate(principal, host, { kind: 'exec', argv: ['df', '-h'], cwd: '/srv' }).kind)
      .toBe('needs-approval')
    expect(
      engine.evaluate(principal, host, { kind: 'exec', argv: ['df', '-h'], env: { A: 'b' } }).kind,
    ).toBe('needs-approval')
  })
})
