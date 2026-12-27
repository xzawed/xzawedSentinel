import { readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

/**
 * **거부 코드 유도기 — MCP 쪽 절반 (1-T Task 8 에서 발견).**
 *
 * `packages/core/test/error-codes.test.ts` 가 같은 일을 **`core/src` 에 대해서만** 한다.
 * 그 파일의 주석은 *"새 거부 경로가 생기면 이 테스트가 즉시 빨간불이 되고 표에 한 줄을
 * 더해야 초록이 된다"* 고 적는데, **MCP 쪽에서 던지는 코드는 그 전수에 없었다** —
 * `TUNNEL_NOT_FOUND` 를 새로 던지면서 실측으로 확인했다(핸들러가 던지는데 게이트는 조용).
 *
 * 그 파일의 표를 여기로 확장할 수는 없다. **의존 방향 때문이다** — `core` 테스트가
 * `mcp-server` 를 import 하면 패키지 경계가 뒤집힌다(불변조건 7 과 같은 방향의 규율).
 * 그래서 같은 술어를 이쪽에도 세운다.
 *
 * ⚠ **손목록이 아니라 유도다.** `mcp-server/src` 를 전수로 훑어 실제로 던져지는 코드를
 * 뽑고, 아래 목록이 그것을 덮지 못하면 빨강이다. `error-codes` 표에 `NOT_VETTED` 가
 * 없어도 초록이었던 사고(`tdd-evidence.md`)가 정확히 손목록의 실패였다.
 */
const SRC_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../src')

const walkSrc = (dir: string, out: string[] = []): string[] => {
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name)
    if (statSync(full).isDirectory()) walkSrc(full, out)
    else if (full.endsWith('.ts')) out.push(full)
  }
  return out
}

/** `src` 에서 실제로 던져지는 코드. `\s` 가 줄바꿈을 먹으므로 여러 줄 형태도 잡는다. */
const thrownInSrc = (): ReadonlySet<string> => {
  const found = new Set<string>()
  for (const f of walkSrc(SRC_DIR)) {
    for (const m of readFileSync(f, 'utf8').matchAll(/new SentinelError\(\s*'([A-Z_]+)'/g)) {
      const code = m[1]
      if (code !== undefined) found.add(code)
    }
  }
  return found
}

/**
 * **무엇이 · 왜 여기서 던져지는가.** 한 줄씩 근거를 적는다 — 코드만 나열하면 다음 사람이
 * "이게 왜 MCP 층에 있나" 를 못 묻는다.
 */
const KNOWN: readonly (readonly [string, string])[] = [
  ['HOST_NOT_FOUND', '툴 인자에 host 가 없다 — 스키마 밖의 호출자를 막는다(`hostRefOf`)'],
  [
    'APPROVAL_DENIED',
    '사람이 터널 승인을 거부했거나, 연결하는 사이 승인한 시간이 끝났다. **물어볼 수 없었던 것과 구별한다**(Task 8)',
  ],
  ['ABORTED', '터널을 여는 동안 클라이언트가 취소했다 — 사람의 거부로 적지 않는다(B-168)'],
  [
    'APPROVAL_UNAVAILABLE',
    'elicitation 을 쓸 수 없었거나 grant 저장소가 없다 — 아무도 거부하지 않았다(불변조건 3)',
  ],
  [
    'TUNNEL_NOT_FOUND',
    '그 tunnelId 가 없거나 **남의 것이다**. 둘을 구별하지 않는 것이 요점이다(B-119 · 열거 오라클)',
  ],
  [
    'CONFIG_INVALID',
    '설정 파일을 읽지 못했거나(B-197), `transfer.localRoot` 가 설정 디렉터리 안이다 — 설정이 어디 있는지는 이 층만 안다',
  ],
  ['INTERNAL', '폐쇄 유니온의 런타임 절반 · 크기나 sha256 없이 업로드 승인을 물으려 했다 — 어느 쪽이든 우리 버그다'],
  [
    'AUDIT_WRITE_FAILED',
    '부팅에서 감사 체인이 깨져 있다(B-83) — 체인이 거짓이면 이후 기록도 거짓 위에 쌓인다',
  ],
]

describe('MCP 층의 거부 코드 — 유도한 집합이 목록을 넘지 않는다', () => {
  it('열거가 공허하지 않다 — 유도가 조용히 0건이 되는 것을 막는다', () => {
    // 파싱 게이트의 기본 실패 모드는 "뚫림" 이 아니라 **조용한 초록**이다.
    expect(walkSrc(SRC_DIR).length).toBeGreaterThan(5)
    expect(thrownInSrc().size).toBeGreaterThan(2)
  })

  it('유도기가 실제로 문다 — 알려진 코드를 찾는다 (자기 검사)', () => {
    expect(thrownInSrc().has('TUNNEL_NOT_FOUND')).toBe(true)
  })

  it('목록이 src 에서 던져지는 모든 코드를 덮는다', () => {
    const covered = new Set(KNOWN.map(([code]) => code))
    const uncovered = [...thrownInSrc()].filter((c) => !covered.has(c)).sort()
    expect(uncovered, '새 거부 경로가 생겼는데 근거를 안 적었다').toEqual([])
  })

  /** 반대 방향도 본다 — 사라진 코드를 목록에 남겨 두면 그것도 거짓말이다. */
  it('목록에 죽은 코드가 없다', () => {
    const thrown = thrownInSrc()
    const dead = KNOWN.map(([code]) => code).filter((c) => !thrown.has(c))
    expect(dead, 'src 에서 더 이상 던지지 않는 코드가 목록에 남아 있다').toEqual([])
  })
})
