import { createHash } from 'node:crypto'
import path from 'node:path'
import { SentinelError } from '../errors.js'
import { ConfigSchema, type SentinelConfig } from './schema.js'

/** 설정 소스는 단 하나다. 폴백 체인을 추가하지 말 것 (스펙 §6-1). */
export function configPath(env: NodeJS.ProcessEnv, home: string): string {
  const explicit = env['SENTINEL_SSH_CONFIG']
  if (explicit !== undefined && explicit !== '') return explicit
  return path.join(home, '.sentinel-ssh', 'config.json')
}

export function parseConfig(raw: unknown): SentinelConfig {
  const r = ConfigSchema.safeParse(raw)
  if (!r.success) {
    throw new SentinelError('CONFIG_INVALID', '설정 검증 실패', {
      issues: r.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`),
    })
  }
  return r.data
}

/**
 * `argPattern` 을 쓰는 **규칙** 수. B-6 이 약속한 부팅 경고의 입력이다.
 *
 * 부팅 게이트가 중첩 수량자를 거부한 뒤에도 **교대 중복 잔여**가 남는다 —
 * `(a|aa)+` 는 중첩이 없어 통과하지만 실측상 지수다(인자 40바이트에서 20초 초과).
 * 그래서 "정규식 규칙이 몇 개인가" 는 여전히 운영자가 알아야 할 위험도 입력이다(스펙 §11).
 *
 * 패턴 개수가 아니라 **규칙 개수**를 센다 — 운영자가 설정 파일에서 보는 단위가 규칙이다.
 *
 * `checkStatePermissions` 와 같은 형태의 **순수 판정 함수**다. `console.error` 배선은
 * 서버·CLI 몫으로 남는다(Task 12). 순수해야 부팅 없이 테스트할 수 있다.
 * Task 5 가 `riskyArgv0Warnings` 를 만들 때 그 옆으로 옮겨도 된다.
 */
export function argPatternRuleCount(cfg: SentinelConfig): number {
  return cfg.policy.autoAllow.filter((r) => r.args.some((a) => 'argPattern' in a)).length
}

/** 키 순서에 무관한 안정 직렬화. epoch 계산의 입력이다. */
export function canonicalJson(v: unknown): string {
  if (v === null || typeof v !== 'object') return JSON.stringify(v) ?? 'null'
  if (Array.isArray(v)) return `[${v.map(canonicalJson).join(',')}]`
  const entries = Object.entries(v as Record<string, unknown>)
    .filter(([, val]) => val !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
  return `{${entries.map(([k, val]) => `${JSON.stringify(k)}:${canonicalJson(val)}`).join(',')}}`
}

/** 스펙 §6-5 대로 sha256 hex 전체다. 잘라 쓰지 않는다 — 한쪽만 자르면 비교가 어긋난다. */
export function epochOf(v: unknown): string {
  return createHash('sha256').update(canonicalJson(v), 'utf8').digest('hex')
}
