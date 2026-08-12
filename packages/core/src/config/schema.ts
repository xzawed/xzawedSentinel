import path from 'node:path'
import { z } from 'zod'

/**
 * `pathUnder` 규칙은 **정규형 절대경로만** 받는다 (스펙 §6-2 전역 가드 1).
 *
 * 초안은 매칭 시점에 `path.posix.normalize(rule.pathUnder)` 를 불렀다. 그러면 인자에는
 * "정규화 결과가 원본과 다르면 거부" 를 적용하면서 **규칙은 조용히 정규화**하는 비대칭이
 * 생기고, 규칙 한 줄이 allowlist 를 통째로 연다. 실측:
 *
 *     "/srv/app/../.."  → normalize → "/"
 *     → /etc/shadow · /root/.ssh/id_rsa · /home/u/.aws/credentials 전부 auto-allow
 *
 * 부팅에서 잡으면 **매칭 시점에 정규화할 일이 없어져 비대칭 자체가 사라진다.**
 *
 * 다섯 조건 중 뒤 둘은 Grok 라운드15 가 A안에 더한 것이다:
 * - **끝의 `/` 금지**: `"/var/log/"` 는 정규화 항등이라 그냥은 통과하는데 `"/var/log"` 와
 *   같은 범위다. 같은 범위에 표기가 둘이면 정규형이 둘인 셈이고, 그게 없애려던 것이다.
 * - **NUL·고립 서로게이트 금지**: §4-1 이 그런 *인자*를 이미 거부하므로 그런 규칙은
 *   **영원히 매칭되지 않는다.** 조용히 죽은 규칙보다 부팅 오류가 낫다.
 */
const LONE_SURROGATE = /\p{Surrogate}/u

function pathUnderIssue(p: string): string | undefined {
  // 아래 두 검사는 mutation 으로 확인했을 때 **생존**한다 — 다른 규칙이 이미 잡기 때문이다.
  // 구멍이 아니라 중복이며, 각각 남기는 이유가 다르다.
  //
  //  - `startsWith('/')`: `ArgRuleSchema` 의 `z.string().startsWith('/')` 가 먼저 잡는다.
  //    그래도 남기는 이유는 이 함수가 **pathUnder 계약의 단일 서술**이기 때문이다 —
  //    다른 곳에서 재사용될 때 스키마 없이도 완전해야 한다.
  //  - `p === '/'`: 아래 `endsWith('/')` 가 이미 잡는다. 순서상 앞에 두는 이유는
  //    **메시지가 훨씬 유용**하기 때문이다("anyOne 을 쓰라" vs "정규형은 하나여야 한다").
  if (!p.startsWith('/')) return '절대 경로여야 한다'
  if (p === '/') {
    return '"/" 는 모든 절대 경로를 auto-allow 로 만들어 allowlist 를 무의미하게 한다 — 그것이 의도면 anyOne 을 쓰라'
  }
  if (p.endsWith('/')) return '끝에 "/" 를 붙이지 않는다 — 정규형은 하나여야 한다'
  if (path.posix.normalize(p) !== p) {
    return `정규형이 아니다: ${JSON.stringify(path.posix.normalize(p))} 로 정규화된다 — 규칙은 매칭 시점에 정규화되지 않으므로 쓴 그대로 검사된다`
  }
  if (p.includes('\0') || LONE_SURROGATE.test(p)) {
    return 'NUL 또는 고립 서로게이트를 포함한다 — 그런 인자는 §4-1 이 이미 거부하므로 이 규칙은 영원히 매칭되지 않는다'
  }
  return undefined
}

/**
 * `tenantId` 는 상태 파일명의 조각이 된다 — `trust/<tenantId>.json` ·
 * `audit/<tenantId>.jsonl` (스펙 §6-3). 제한하지 않으면 상태 파일이 의도한 디렉터리
 * 밖에 쓰인다. 실측:
 *
 *     "../evil"               → ~/.sentinel-ssh/evil.json          (trust 밖)
 *     "foo/../../etc/passwd"  → ~/.sentinel-ssh/etc/passwd.json    (두 단계 위)
 *
 * 운영자가 쓰는 값이라 외부 공격 경로는 아니지만, **설정 게이트는 이 설계가 fail-closed
 * 라고 약속한 유일한 지점**이다(불변조건 9).
 *
 * 첫 글자를 영숫자로 강제해 `..` 과 `.hidden` 을 함께 막는다. ASCII 로 좁혀 NFC/NFD
 * 파일명 충돌도 없앤다 — 슬라이스 1에 유니코드 테넌트 id 가 필요한 이유가 없다.
 * **소비 측 이중 방어는 아직 없다.** "`path.basename` + 디렉터리 포함 검사를 소비하는
 * 쪽에서도 한다" 는 계획이지 현재 상태가 아니다 — 백로그 B-27(`PLANNED`, Task 7·9)에서
 * 상태 경로를 조립하는 코드와 함께 들어간다. 오늘 구멍은 없다(위 정규식이 `..` 과
 * 구분자를 이미 막는다). 지금 기대고 있는 것은 **스키마 하나**다.
 */
const TENANT_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/

/**
 * 클라이언트 idle 타임아웃(30분)과 서버 실행 한도의 관계 (스펙 §6-5).
 *
 * 상한이 idle 과 **같으면 안 된다**. 서버가 먼저 타임아웃해야 제대로 된 오류를 돌려주고
 * 감사에 결말이 남는다 — 클라이언트가 먼저 포기하면 `audit.end` 없이 끊긴다.
 * 여유 60초가 그 차이다.
 */
const CLIENT_IDLE_MS = 1_800_000
const MAX_TIMEOUT_MS = CLIENT_IDLE_MS - 60_000 // 1,740,000 (29분)

export const AuthSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('agent') }).strict(),
  z.object({ kind: z.literal('key'), identityFile: z.string().min(1) }).strict(),
])

export const HostSchema = z
  .object({
    id: z.string().min(1),
    hostname: z.string().min(1),
    port: z.number().int().min(1).max(65535).default(22),
    user: z.string().min(1),
    auth: AuthSchema,
    shellFamily: z.literal('posix-sh').default('posix-sh'),
    defaultTimeoutMs: z.number().int().min(1_000).max(MAX_TIMEOUT_MS).default(120_000),
    maxOutputBytes: z.number().int().min(1_024).max(10_485_760).default(102_400),
  })
  .strict()

export const ArgRuleSchema = z.union([
  z.object({ arg: z.string() }).strict(),
  z.object({ argPattern: z.string().min(1).max(200) }).strict(),
  z.object({ pathUnder: z.string().startsWith('/') }).strict(),
  z.object({ anyOne: z.literal(true) }).strict(),
])

export const AllowRuleSchema = z
  .object({ argv0: z.string().min(1), args: z.array(ArgRuleSchema) })
  .strict()

export const TransferSchema = z
  .object({ localRoot: z.string().min(1), remoteRoots: z.array(z.string().startsWith('/')).min(1) })
  .strict()

export const ConfigSchema = z
  .object({
    tenantId: z.string().regex(TENANT_ID, 'tenantId 는 영숫자로 시작하는 1~64자 [A-Za-z0-9._-] 여야 한다 — 상태 파일명이 되기 때문이다').default('local'),
    hosts: z.array(HostSchema).min(1),
    policy: z.object({ autoAllow: z.array(AllowRuleSchema) }).strict(),
    transfer: TransferSchema.optional(),
  })
  .strict()
  .superRefine((cfg, ctx) => {
    // NFC 정규화 기준으로 중복을 본다. 정규화 없이 검사하면 "café"(U+00E9) 와
    // "café"(NFD) 가 서로 다른 id 로 통과한 뒤, resolve 의 NFC 맵에서
    // 뒤 항목이 앞을 덮어써 앞 호스트 설정이 조용히 사라진다.
    const seen = new Set<string>()
    for (const h of cfg.hosts) {
      const key = h.id.normalize('NFC')
      if (seen.has(key)) {
        ctx.addIssue({ code: 'custom', message: `호스트 id 중복(NFC 기준): ${h.id}`, path: ['hosts'] })
      }
      seen.add(key)
    }

    // argPattern 을 부팅 시점에 컴파일한다. 매칭 시점에 컴파일하면 잘못된 패턴이
    // 요청 경로에서 SyntaxError 를 던져 툴이 감사도 없이 터진다. 설정 검증 실패는
    // 프로세스 종료라는 원칙(스펙 §6-1)과도 일관되게 만든다.
    for (const [ri, rule] of cfg.policy.autoAllow.entries()) {
      for (const [ai, a] of rule.args.entries()) {
        if ('argPattern' in a) {
          try {
            new RegExp(a.argPattern, 'u')
          } catch (e) {
            ctx.addIssue({
              code: 'custom',
              message: `argPattern 을 컴파일할 수 없다: ${String(e)}`,
              path: ['policy', 'autoAllow', ri, 'args', ai],
            })
          }
          continue
        }
        if ('pathUnder' in a) {
          const issue = pathUnderIssue(a.pathUnder)
          if (issue !== undefined) {
            ctx.addIssue({
              code: 'custom',
              message: `pathUnder: ${issue}`,
              path: ['policy', 'autoAllow', ri, 'args', ai],
            })
          }
        }
      }
    }
  })

export type AuthConfig = z.infer<typeof AuthSchema>
export type HostConfig = z.infer<typeof HostSchema>
export type ArgRule = z.infer<typeof ArgRuleSchema>
export type AllowRule = z.infer<typeof AllowRuleSchema>
export type TransferConfig = z.infer<typeof TransferSchema>
export type SentinelConfig = z.infer<typeof ConfigSchema>
