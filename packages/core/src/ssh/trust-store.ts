import fs from 'node:fs'
import path from 'node:path'
import { z } from 'zod'
import { trustLock, type AuditLock } from '../audit/lock.js'
import { canonicalHostId, isValidTenantId } from '../config/schema.js'
import { SentinelError } from '../errors.js'
import { replaceFile } from '../replace-file.js'
import { sameKeyBlob } from './key-blob.js'

export type TrustEntry = {
  readonly hostId: string
  readonly hostname: string
  readonly port: number
  readonly keyType: string
  readonly keyBlobBase64: string
  readonly addedAt: string
  readonly addedBy: string
}

export interface HostKeyStore {
  get(tenantId: string, hostId: string, hostname: string, port: number): TrustEntry | undefined
  /**
   * 등록하거나 바꾼다. `from` 을 주면 **사람이 본 것과 저장된 것이 같을 때만** 쓴다 — 화면을 보는 동안 다른 키가
   * 등록됐으면 쓰지 않고 `false` 다. 그 사람은 지금 지우는 키를 본 적이 없다(불변조건 2 · B-198).
   */
  put(tenantId: string, entry: TrustEntry, from?: { readonly seen: TrustEntry | undefined }): boolean
  list(tenantId: string): readonly TrustEntry[]
}

/**
 * 엔트리 키는 `(hostId, hostname, port)` 다. **포트가 다르면 별개 신뢰**다 —
 * 같은 이름·같은 호스트명이라도 다른 포트는 다른 sshd 일 수 있다.
 *
 * ⚠ **접합하지 않는다 (라운드63 F1).** 초판은 NUL 로 이어 붙이며 *"`hostId` 와
 * `hostname` 둘 다 NUL 을 가질 수 없으므로 접합 모호성이 없다"* 고 적었는데,
 * **그 전제를 집행하는 곳이 없었다** — `HostSchema` 의 `id`·`hostname` 은
 * `z.string().min(1)` 뿐이었다. 실측으로 겹쳤다:
 *
 *     put(hostId:'a',      hostname:'b\0c', 22)   ← 등록
 *     get(hostId:'a\0b',   hostname:'c',    22)   ← **남의 신뢰를 탄다**
 *
 * 불변조건 2 는 "미등록 = 하드 실패" 인데, 그 자리는 **미등록이 등록으로 보이는** 곳이다.
 *
 * `JSON.stringify` 는 각 조각을 따옴표로 감싸고 제어문자를 이스케이프하므로 **무손실**이다 —
 * 주석이 주장하는 성질이 이제 **주석이 있는 자리에서** 참이다. 스키마의 제어문자 거부는
 * 그것과 **별개**로 존재한다(위험한 설정은 부팅을 통과하지 않는다 — 불변조건 9).
 */
function keyOf(e: Pick<TrustEntry, 'hostId' | 'hostname' | 'port'>): string {
  return JSON.stringify([canonicalHostId(e.hostId), e.hostname, e.port])
}

/**
 * **B-27 — 소비 측 이중 방어. 그러나 "중화" 가 아니라 "거부" 다.**
 *
 * 계획 스니펫은 `path.basename(t)` 로 조각을 고정하고 결과가 디렉터리 안인지 봤다.
 * 탈출은 막힌다 — 그런데 **거부되지도 않는다.** 라운드29 실측:
 *
 *     '../evil'               → evil.json    (허용)
 *     'foo/../../etc/passwd'  → passwd.json  (허용)
 *     ''                      → .json        (허용)
 *
 * 즉 `../evil` 과 `evil` 이 **같은 신뢰 저장소를 공유**한다. 테넌트 격리가 파일명
 * 층에서 무너지는데, B-27 이 명세한 테스트("상태 디렉터리를 벗어나지 못한다")는
 * 이 상태에서도 통과한다 — **오라클이 틀린 자리**였다.
 *
 * 그래서 이중 방어를 **스키마와 같은 술어**로 한다. 더 느슨한 두 번째 술어는 첫 번째를
 * 보증하지 못한다 — `policy/rules.ts` 가 부팅 게이트와 매칭에 같은 함수를 쓰게 한 것과
 * 같은 이유다. 정의는 `config/schema.ts` 하나뿐이고 여기서 부른다.
 */
function assertTenantId(t: string): void {
  if (!isValidTenantId(t)) {
    throw new SentinelError(
      'CONFIG_INVALID',
      `tenantId 가 상태 파일명 규칙에 맞지 않는다: ${JSON.stringify(t)}`,
    )
  }
}

/** 지금 저장된 것들을 지워도 되는가. 새 키와 같은 것이거나 사람이 본 것이어야 한다. */
const mayReplace = (
  stored: readonly TrustEntry[],
  next: TrustEntry,
  from: { readonly seen: TrustEntry | undefined } | undefined,
): boolean =>
  from === undefined ||
  stored.every((e) => [next, from.seen].some((k) => k !== undefined && sameKeyBlob(e.keyBlobBase64, k.keyBlobBase64)))

/** 신뢰 엔트리는 사본으로만 오간다 — 호출자가 들고 있는 객체가 저장소 내용이 되면 안 된다. */
function frozenCopy(e: TrustEntry): TrustEntry {
  return Object.freeze({
    hostId: e.hostId,
    hostname: e.hostname,
    port: e.port,
    keyType: e.keyType,
    keyBlobBase64: e.keyBlobBase64,
    addedAt: e.addedAt,
    addedBy: e.addedBy,
  })
}

/**
 * **R29-02 — `put` 이 호출자 객체를 그대로 보관하면 안 된다.**
 *
 * 초판은 인자를 그대로 Map 에 넣었다. 그러면 호출자가 자기 객체의 `keyBlobBase64` 를
 * 바꾸는 것만으로 등록된 신뢰가 다른 키를 가리킨다 — 실측에서 공격자 키의 `verify` 가
 * false 에서 **true 로 뒤집혔다.** `readonly` 는 타입 마찰일 뿐 런타임에 아무것도 막지
 * 않는다(라운드28과 같은 문장이다).
 */
export function createMemoryTrustStore(): HostKeyStore {
  const byTenant = new Map<string, Map<string, TrustEntry>>()
  const tenant = (t: string): Map<string, TrustEntry> => {
    assertTenantId(t)
    let m = byTenant.get(t)
    if (m === undefined) {
      m = new Map()
      byTenant.set(t, m)
    }
    return m
  }
  // 타입을 먼저 붙이고 얼린다 — `Object.freeze({…})` 를 바로 return 하면 문맥 타입이
  // 끊겨 인자가 암묵 any 가 된다(engine.ts 와 같은 자리, 실측 TS7006).
  const store: HostKeyStore = {
    get: (t, hostId, hostname, port) => tenant(t).get(keyOf({ hostId, hostname, port })),
    put: (t, e, from) => {
      const m = tenant(t)
      const old = m.get(keyOf(e))
      if (!mayReplace(old === undefined ? [] : [old], e, from)) return false
      m.set(keyOf(e), frozenCopy(e))
      return true
    },
    list: (t) => [...tenant(t).values()],
  }
  return Object.freeze(store)
}

/**
 * 저장 형상. **`JSON.parse` 는 문법만 본다** — 라운드29 실측에서 `{}`·`null`·`true` 는
 * 비-`SentinelError` TypeError 로 탈출했고 **`[1,2,3]` 은 조용히 `unknown` 으로 오진**됐다.
 *
 * 오진이 위험한 이유는 운영자가 그 말을 듣고 `trust add` 를 하기 때문이다 — 그 쓰기가
 * 손상된 파일을 덮어써 **남아 있던 키까지 지운다.** 손상은 손상이라고 말해야 한다.
 *
 * `.strict()` 로 둔다. 모르는 필드가 있으면 그것은 이 코드가 이해하지 못하는 형상이고,
 * 신뢰 저장소에서 "이해하지 못했지만 계속한다" 는 선택지가 아니다.
 */
const TrustEntrySchema = z
  .object({
    hostId: z.string().min(1),
    hostname: z.string().min(1),
    port: z.number().int().min(1).max(65535),
    keyType: z.string(),
    keyBlobBase64: z.string(),
    addedAt: z.string(),
    addedBy: z.string(),
  })
  .strict()

const TrustFileSchema = z.array(TrustEntrySchema)

/** 신뢰 파일의 자리. 전송의 천장도 이것을 부른다. */
export const trustFileOf = (dir: string, tenantId: string): string => path.join(dir, `${tenantId}.json`)

/** `<dir>/<tenantId>.json` 에 배열로 저장한다. 파일 모드 0600 (POSIX 한정). */
export function createFileTrustStore(dir: string, lock: AuditLock = trustLock()): HostKeyStore {
  const file = (t: string): string => {
    assertTenantId(t)
    const full = path.resolve(trustFileOf(dir, t))
    // 술어가 이미 구분자·`..`·비ASCII 를 막으므로 여기 도달하는 값은 안전한 한 조각이다.
    // 그래도 남기는 이유는 **경로 조립이 술어와 갈리는 날**을 위해서다 — 비용이 두 줄이다.
    const rel = path.relative(path.resolve(dir), full)
    if (rel === '' || rel.startsWith('..') || path.isAbsolute(rel)) {
      throw new SentinelError('CONFIG_INVALID', `tenantId 가 상태 디렉터리를 벗어난다: ${JSON.stringify(t)}`)
    }
    return full
  }

  const read = (t: string): TrustEntry[] => {
    // **파일이 없는 것**과 **읽을 수 없는 것**은 다르다(B-47 과 같은 클래스).
    // 전자만 빈 배열이다. 후자를 빈 배열로 삼으면 아래 `put` 이 기존 등록 키를 통째로
    // 덮어써 지운다 — 다음 실행이 하드 실패가 되고 운영자가 다시 등록해야 한다.
    let raw: string
    try {
      raw = fs.readFileSync(file(t), 'utf8')
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return []
      // 원문은 **문안이 아니라 `why`** 다 (B-139 부류 · 라운드79) — `open` 단계 fs
      // 오류는 경로를 싣고, 문안은 모델이 보는 마지막 표면이다.
      throw new SentinelError('TRUST_STORE_UNREADABLE', '신뢰 저장소를 읽을 수 없다', {
        why: String(e),
      })
    }
    let parsed: unknown
    try {
      parsed = JSON.parse(raw)
    } catch (e) {
      throw new SentinelError('TRUST_STORE_UNREADABLE', '신뢰 저장소가 손상됐다', {
        why: String(e),
      })
    }
    const r = TrustFileSchema.safeParse(parsed)
    if (!r.success) {
      throw new SentinelError('TRUST_STORE_UNREADABLE', '신뢰 저장소의 형상이 맞지 않는다', {
        issues: r.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`),
      })
    }
    return r.data.map(frozenCopy)
  }

  /**
   * **B-4 — tmp 파일에 쓰고 rename 으로 원자 교체한다.**
   *
   * 제자리 `writeFileSync` 는 쓰는 도중 프로세스가 죽으면 파일이 잘린 채 남아
   * **등록된 키가 통째로 사라진다.** tmp 를 **같은 디렉터리**에 두는 것이 조건이다 —
   * 다른 파일시스템이면 rename 이 원자가 아니다.
   *
   * `fsync` 를 하는 이유: rename 자체는 원자여도 데이터 블록이 아직 디스크에 없으면
   * 크래시 뒤에 **이름은 새것, 내용은 빈 것**이 남을 수 있다. 그 상태는 위 `read` 가
   * 손상으로 거부하므로 fail-closed 이긴 하나, 운영자가 재등록해야 한다. 한 번의
   * fsync 로 그 창을 없앤다.
   */
  const write = (t: string, entries: readonly TrustEntry[]): void => {
    const target = file(t)
    const tmp = `${target}.${process.pid}.tmp`
    try {
      const body = `${JSON.stringify(entries, null, 2)}\n`
      fs.writeFileSync(tmp, body, { mode: 0o600 })
      // `mode` 는 **새로 만들 때만** 적용된다. 이미 0644 로 존재하던 tmp 라면 그대로이므로
      // 명시적으로 한 번 더 조인다(B-3 이 감사 싱크에서 지적한 것과 같은 함정).
      fs.chmodSync(tmp, 0o600)
      const fd = fs.openSync(tmp, 'r+')
      try {
        fs.fsyncSync(fd)
      } finally {
        fs.closeSync(fd)
      }
      replaceFile(tmp, target)
    } catch (e) {
      try {
        fs.unlinkSync(tmp)
      } catch {
        // tmp 정리 실패는 원래 오류를 가리지 않는다.
      }
      throw e
    }
  }

  const store: HostKeyStore = {
    get: (t, hostId, hostname, port) => {
      /**
       * **조용히 고르지 않는다 (B-130 F3 · 라운드81).**
       *
       * 운영자 가이드가 상태 파일 손편집을 문서화하므로 NFC 와 NFD 가 한 파일에 공존할
       * 수 있다. 정규화하면 둘이 **같은 슬롯**이 되는데, `find` 는 **배열 앞쪽이
       * 이긴다** — 어느 키가 진짜인지 모르는 채 하나를 고르는 것은 불변조건 2 의
       * 정반대다. 던지면 verifier 가 `store-unavailable` 로 fail-closed 한다.
       *
       * ⚠ **blob 이 같으면 문제가 아니다** — 표기만 둘일 뿐 신뢰는 하나다. 거기서
       * 거부하면 멀쩡한 저장소가 죽는다.
       */
      const want = keyOf({ hostId, hostname, port })
      const hits = read(t).filter((e) => keyOf(e) === want)
      const [first] = hits
      if (first !== undefined && hits.some((e) => !sameKeyBlob(e.keyBlobBase64, first.keyBlobBase64))) {
        throw new SentinelError(
          'TRUST_STORE_UNREADABLE',
          '같은 호스트에 서로 다른 키가 등록돼 있다 — 어느 것이 진짜인지 알 수 없다',
          { why: `정준 동치인 hostId 표기가 ${String(hits.length)}건이고 키가 갈린다` },
        )
      }
      return first
    },
    /** 읽고 고쳐 쓰는 동안 잠근다 — 겹친 등록 둘이 같은 옛 목록에서 시작하면 하나가 사라진다(B-198). */
    put: (t, e, from) => {
      const lockFile = `${file(t)}.lock`
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
      const release = lock(lockFile)
      try {
        const entries = read(t)
        const key = keyOf(e)
        if (!mayReplace(entries.filter((x) => keyOf(x) === key), e, from)) return false
        write(t, [...entries.filter((x) => keyOf(x) !== key), frozenCopy(e)])
        return true
      } finally {
        release()
      }
    },
    list: (t) => read(t),
  }
  return Object.freeze(store)
}
