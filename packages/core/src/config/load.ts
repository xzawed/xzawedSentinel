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
