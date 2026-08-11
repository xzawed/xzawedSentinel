import { z } from 'zod'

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
    defaultTimeoutMs: z.number().int().min(1_000).max(1_800_000).default(120_000),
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
    tenantId: z.string().min(1).default('local'),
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
        if (!('argPattern' in a)) continue
        try {
          new RegExp(a.argPattern, 'u')
        } catch (e) {
          ctx.addIssue({
            code: 'custom',
            message: `argPattern 을 컴파일할 수 없다: ${String(e)}`,
            path: ['policy', 'autoAllow', ri, 'args', ai],
          })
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
