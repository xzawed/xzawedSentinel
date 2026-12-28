import { isIPv6 } from 'node:net'
import {
  forMessage,
  parseKeyType,
  sameHostId,
  sameKeyBlob,
  sha256Fingerprint,
  type HarvestedKey,
  type HostKeyStore,
  type SentinelConfig,
} from '@sentinel-ssh/core'

/**
 * 저장소는 blob 만 갖는다 — 지문은 **표시용**이라 필요할 때 만든다.
 * 해시 정의를 여기 복제하지 않는다(`sha256Fingerprint` 가 유일한 자리다).
 */
const fingerprintOf = (blobBase64: string): string =>
  sha256Fingerprint(Buffer.from(blobBase64, 'base64'))

/**
 * **화면의 키 한 줄은 blob 에서 그린다 — 옆에 적힌 필드가 아니다 (라운드90 T1·T3).**
 *
 * 타입은 `parseKeyType`, 지문은 `sha256Fingerprint` 로 **저장되는(된) 바이트**에서 만든다.
 * 수확 결과의 `fingerprint` 나 저장소 항목의 `keyType` 을 찍으면 화면이 바이트가 아니라
 * 그 설명을 보인다 — 필드 하나가 틀리면 사람이 대조한 지문과 저장된 키가 갈리고, 저장소
 * `keyType` 의 개행 하나로 「제시된 키」 줄을 하나 더 심을 수 있었다(실측). 정의역 밖
 * blob 이면 `parseKeyType` 이 빈 문자열을 주고(던지지 않는다) 그렇다고 적는다.
 */
const keyLineOf = (blobBase64: string): string => {
  const type = parseKeyType(Buffer.from(blobBase64, 'base64'))
  return `${type === '' ? '(타입 불명)' : type}  ${fingerprintOf(blobBase64)}`
}

/**
 * `hostname:port`. **IPv6 는 대괄호로 감싼다 (라운드90 T2)** — 안 감싸면 `2001:db8::1:22`
 * 의 포트가 주소의 마지막 마디로 읽히고, 스펙 §6-4 가 요구하는 표시가 성립하지 않는다.
 * 판정은 부분 문자열이 아니라 `isIPv6` 다 — 호스트 이름에 부분 일치를 쓰지 않는다(C1 가드).
 */
const hostPortOf = (hostname: string, port: number): string =>
  isIPv6(hostname) ? `[${hostname}]:${String(port)}` : `${hostname}:${String(port)}`

/**
 * 등록된 키와 제시된 키를 **나란히** 보인다. 거절 화면과 교체 확인 화면이 **같은 것**을
 * 보여야 하므로 한 자리에서 그린다 — 한쪽만 고쳐지면 두 화면이 갈린다.
 */
const showBoth = (
  io: TrustIo,
  known: { readonly keyBlobBase64: string },
  key: HarvestedKey,
): void => {
  io.stderr(`  등록된 키  ${keyLineOf(known.keyBlobBase64)}\n`)
  io.stderr(`  제시된 키  ${keyLineOf(key.keyBlobBase64)}\n`)
}

/**
 * CLI 가 만지는 바깥 세계. **전부 주입**이라 테스트가 TTY·입력·출력을 다 흔들 수 있다
 * (`cli.ts` 의 `BootIo` 와 같은 규율).
 */
export type TrustIo = {
  /** stdin 이 진짜 터미널인가. 파이프면 false 다. */
  isTty: () => boolean
  readLine: () => Promise<string>
  stderr: (s: string) => void
  /**
   * **부르지 않는다.** 불변조건 10 때문에 존재하는 자리이고, 테스트가 "아무도 stdout 에
   * 쓰지 않았다" 를 단언하기 위해 받는다.
   */
  stdout: (s: string) => void
}

export type TrustDeps = {
  readonly config: SentinelConfig
  readonly store: HostKeyStore
  /** 호스트가 제시한 키를 받아 온다. 연결은 실패하는 것이 정상이다(`harvestHostKey`). */
  readonly harvest: (host: { hostname: string; port: number; username: string }) => Promise<HarvestedKey>
  readonly now: () => Date
  readonly addedBy: string
}

/**
 * 등록에 남기는 이름. 컨테이너를 passwd 에 없는 uid 로 돌리면 `userInfo` 가 던진다 — 이름 하나 때문에 등록이 막히지
 * 않게 uid 로 적는다(B-198). `=` 은 계정 이름에 쓰지 않는 글자라 이름과 갈린다.
 */
export const operatorName = (userInfo: () => { readonly username: string }, getuid: (() => number) | undefined): string => {
  try {
    return `cli:${userInfo().username}`
  } catch {
    return getuid === undefined ? 'cli:unknown' : `cli:uid=${String(getuid())}`
  }
}

/** `y` 만 받는다. 애매한 답은 거절이다 — 확인은 명시적이어야 한다. */
const isYes = (s: string): boolean => s.trim().toLowerCase() === 'y'

const USAGE =
  'node …/dist/cli.js trust add <hostId> [--replace] | node …/dist/cli.js trust list\n'

/**
 * **호스트키 등록 — 불변조건 2 의 유일한 복구 경로 (B-89).**
 *
 * `exec.ts` 는 미등록 호스트에 대해 `sentinel-ssh trust add <host> 로 등록하라` 고
 * 말해 왔는데 **그 명령이 없었다**(`cli.ts` 가 인자를 받으면 `exit(2)`). 하드 실패는
 * 설계대로지만, 제품이 스스로 가리키는 탈출구가 없으면 운영자는 막힌다.
 *
 * **MCP 툴이 아니라 CLI 인 이유**: 모델이 자기 자신에게 확인시키는 것은 확인이 아니다.
 * 등록은 사람이 지문을 읽고 하는 행위이고, 그래서 TTY 를 요구한다.
 */
export async function trustCommand(
  args: readonly string[],
  io: TrustIo,
  deps: TrustDeps,
): Promise<number> {
  const [, sub, ...rest] = args
  if (sub === 'list' && rest.length === 0) return listKeys(io, deps)

  const [hostId, ...more] = rest.filter((a) => a !== '--replace')
  const unknownFlag = rest.some((a) => a !== '--replace' && a.startsWith('--'))
  const replace = rest.includes('--replace')
  // 모르는 것을 버리고 나아가지 않는다 — 오타 난 플래그가 빠지면 운영자는 시킨 줄 안다(B-171 F78).
  if (sub !== 'add' || hostId === undefined || unknownFlag || more.length > 0) {
    io.stderr(USAGE)
    return 2
  }

  /**
   * **설정을 진실원으로 쓴다.** 여기서 `hostname`·`port` 를 받아 적게 하면 **제2의
   * 해석기**가 생긴다 — 운영자가 등록한 대상과 파이프라인이 접속하는 대상이 갈릴 수 있고,
   * 그것이 레퍼런스 C1 이 무너진 방식이다. id 로만 고른다.
   */
  /**
   * **`===` 가 아니라 `sameHostId` 다 (B-130 F3 · 라운드81).**
   *
   * 저장소 키잉이 NFC 정준 동치로 바뀌었으므로 여기만 원시 비교로 남으면 **등록이
   * 불가능한 호스트**가 생긴다 — 설정이 NFD 인데 운영자가 NFC 로 타이핑하면 "설정에
   * 없는 호스트다" 로 막히고, 저장소는 둘을 같다고 본다. 판정이 갈리는 자리를 하나로 둔다.
   */
  const host = deps.config.hosts.find((h) => sameHostId(h.id, hostId))
  if (host === undefined) {
    io.stderr(`설정에 없는 호스트다: ${forMessage(hostId)}\n`)
    io.stderr(`설정의 hosts[].id 중 하나를 쓰라: ${deps.config.hosts.map((h) => h.id).join(', ')}\n`)
    return 2
  }

  /**
   * **TTY 를 먼저 본다 — 연결보다 앞이다.**
   *
   * `echo y | sentinel-ssh trust add web1` 이 통하면 사람의 확인이 스크립트로 대체되고,
   * 그것은 **자동 TOFU 와 관측상 같다**(불변조건 2 가 금지하는 것). 확인은 사람이
   * 지문을 *읽었다*는 증거여야 한다.
   *
   * 연결 전에 거절하는 이유: 어차피 등록 못 할 것이면 호스트를 건드리지 않는다.
   */
  if (!io.isTty()) {
    io.stderr('호스트키 등록은 터미널에서만 된다 — stdin 이 TTY 가 아니다.\n')
    io.stderr('파이프·리다이렉트로 확인을 대신할 수 없다. 사람이 지문을 읽어야 한다.\n')
    return 2
  }

  const key = await deps.harvest({
    hostname: host.hostname,
    port: host.port,
    username: host.user,
  })

  const known = deps.store.get(deps.config.tenantId, host.id, host.hostname, host.port)

  const where = hostPortOf(host.hostname, host.port)

  if (known !== undefined && sameKeyBlob(known.keyBlobBase64, key.keyBlobBase64)) {
    io.stderr(`${host.id} (${where}) 는 이미 같은 키로 등록돼 있다.\n`)
    io.stderr(`  ${keyLineOf(key.keyBlobBase64)}\n`)
    return 0
  }

  if (known !== undefined && !replace) {
    /**
     * **키가 바뀌었다.** 이것이 MITM 과 정상 재설치가 구별되지 않는 자리이고, 그래서
     * 자동으로 갱신하지 않는다. 두 지문을 **나란히** 보여준다 — 운영자가 대조할
     * 대상이 화면에 둘 다 없으면 확인이 성립하지 않는다.
     */
    io.stderr(`⚠ ${host.id} (${where}) 의 키가 등록된 것과 다르다.\n`)
    showBoth(io, known, key)
    io.stderr('중간자 공격과 정상 재설치는 여기서 구별되지 않는다 — 다른 경로로 확인하라.\n')
    io.stderr('확인했다면 --replace 를 붙여 다시 실행하라.\n')
    return 2
  }

  if (known === undefined) {
    io.stderr(`${host.id} (${where}) 가 제시한 호스트 키:\n`)
    io.stderr(`  ${keyLineOf(key.keyBlobBase64)}\n`)
    io.stderr('이 지문이 맞는지 다른 경로로 확인했는가? 등록하려면 y 를 입력하라: ')
  } else {
    /**
     * **교체를 확인하는 화면에도 두 지문을 나란히 둔다 (B-148 · 스펙 §6-4).**
     *
     * 사람이 `y` 를 누르는 곳이 여기다. 위 거절 화면을 이미 봤다는 가정은 성립하지
     * 않는다 — `--replace` 를 처음부터 붙여 오면 그 화면은 없다. 초판은 여기서 제시된
     * 키 하나만 보였고, 그래서 위 주석의 "둘 다 없으면 확인이 성립하지 않는다" 가 정작
     * 확인하는 자리에서 거짓이었다. 키 **타입**이 바뀐 것도 등록된 쪽이 보여야 보인다.
     */
    io.stderr(`⚠ ${host.id} (${where}) 의 등록을 교체한다 (--replace).\n`)
    showBoth(io, known, key)
    io.stderr('제시된 키가 맞는지 다른 경로로 확인했는가? 교체하려면 y 를 입력하라: ')
  }

  const answer = await io.readLine()
  if (!isYes(answer)) {
    io.stderr('\n등록하지 않았다.\n')
    return 1
  }

  const next = {
    hostId: host.id,
    hostname: host.hostname,
    port: host.port,
    keyType: key.keyType,
    keyBlobBase64: key.keyBlobBase64,
    addedAt: deps.now().toISOString(),
    addedBy: deps.addedBy,
  }
  if (!deps.store.put(deps.config.tenantId, next, { seen: known })) {
    io.stderr(`\n등록하지 않았다 — 답하는 동안 ${host.id} 에 다른 키가 등록됐다. 다시 실행해 두 지문을 견주라.\n`)
    return 1
  }
  io.stderr(`\n등록했다: ${host.id}  ${fingerprintOf(key.keyBlobBase64)}\n`)
  return 0
}

function listKeys(io: TrustIo, deps: TrustDeps): number {
  const rows = deps.store.list(deps.config.tenantId)
  if (rows.length === 0) {
    io.stderr('등록된 호스트 키가 없다.\n')
    return 0
  }
  for (const r of rows) {
    io.stderr(`${r.hostId}  ${hostPortOf(r.hostname, r.port)}  ${keyLineOf(r.keyBlobBase64)}  ${r.addedAt}\n`)
  }
  return 0
}
