import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { parseConfig } from '../src/config/load.js'
import { SentinelError } from '../src/errors.js'
import { createFileInventory } from '../src/inventory/file-inventory.js'
import { localPrincipal } from '../src/principal.js'
import {
  CEILING_MAX_ENTRIES,
  MAX_TRANSFER_BYTES,
  MAX_TRANSFER_PATH_CHARS,
  SFTP_CHUNK_BYTES,
  TRANSFER_ABORTED_CLEANUP_MS,
  TRANSFER_CLEANUP_MS,
  TRANSFER_ID_BYTES,
  tempNameOf,
} from '../src/transfer/limits.js'
import {
  issueTicket,
  redeemTicket,
  type TicketGrant,
  type TransferTicket,
} from '../src/transfer/ticket.js'

/**
 * **일회용 표 — "기록한 뒤에만 원격을 연다" 의 런타임 증명이다 (설계 §8 · B-153).**
 *
 * 어댑터는 이 표가 없으면 연결하지 않는다. 표는 `transfer.begin` append 가 성공한 **뒤에** 한 번 발급되고
 * 어댑터가 **한 번** 바꾼다. `Vetted` 와 같은 이중 경계다 — 타입 브랜드는 마찰이고 모듈 private `WeakMap` 이
 * 증명이다. 그래서 아래는 전부 "브랜드를 흉내 낸 값이 지나가는가" 를 묻는다.
 *
 * 표 위반(없음 · 재사용 · 호스트 불일치)은 전부 `INTERNAL` 이다 — 새 코드를 만들지 않는다. 사용자 입력이
 * 아니라 **우리 쪽 불변식이 깨진 것**이기 때문이다(rename 직전 sha256 재확인 실패와 같은 지위).
 */

const inventory = createFileInventory(
  parseConfig({
    tenantId: 'local',
    hosts: [
      { id: 'web1', hostname: 'h1', user: 'u', auth: { kind: 'agent' } },
      { id: 'db1', hostname: 'h2', user: 'u', auth: { kind: 'agent' } },
    ],
    policy: { autoAllow: [] },
  }),
)
const HOST = inventory.resolve(localPrincipal('local'), 'web1')
const OTHER_HOST = inventory.resolve(localPrincipal('local'), 'db1')

const DATA = Buffer.from('release-bytes')
const GRANT: TicketGrant = {
  transferId: '0123456789abcdef0123456789abcdef',
  beginSeq: 7,
  hostId: 'web1',
  direction: 'upload',
  remotePath: '/srv/app/release.tar',
  remoteRoot: '/srv/app',
  data: DATA,
  sha256: createHash('sha256').update(DATA).digest('hex'),
}

const codeOf = (fn: () => unknown): string => {
  try {
    fn()
  } catch (e) {
    expect(e).toBeInstanceOf(SentinelError)
    return (e as SentinelError).code
  }
  throw new Error('거부되지 않았다')
}

describe('일회용 표 (설계 §8)', () => {
  it('발급한 표는 한 번만 바꿀 수 있다', () => {
    const t = issueTicket(GRANT)
    expect(redeemTicket(t, HOST)).toEqual(GRANT)
    expect(codeOf(() => redeemTicket(t, HOST))).toBe('INTERNAL')
  })

  /**
   * **진짜 표가 살아 있는 채로 위조를 시험한다.** 표가 하나도 없으면 `transferId` 문자열을 키로 쓰는
   * `Map` 도 이 시험을 통과한다 — 거기엔 찾을 항목이 애초에 없기 때문이다. 같은 `transferId` 의 진짜 표가
   * 있을 때에야 "이름이 같아도 **그 객체**가 아니면 안 된다" 가 갈린다(WeakMap 은 객체 동일성이 키다).
   */
  it('모양만 같은 표는 거부한다 — 브랜드는 마찰이고 WeakMap 이 증명이다', () => {
    const real = issueTicket(GRANT)
    const forged = Object.freeze({ transferId: GRANT.transferId }) as unknown as TransferTicket
    expect(codeOf(() => redeemTicket(forged, HOST))).toBe('INTERNAL')
    // 위조 시도가 진짜 표를 소비하지 않는다 — 실패가 남의 표를 태우는 길이 아니다.
    expect(redeemTicket(real, HOST)).toEqual(GRANT)
  })

  it('다른 호스트로 바꾸면 거부하고 표는 소비된다', () => {
    const t = issueTicket(GRANT)
    expect(codeOf(() => redeemTicket(t, OTHER_HOST))).toBe('INTERNAL')
    // 틀린 호스트를 시도한 뒤 맞는 호스트로 다시 해 보는 길은 없다.
    expect(codeOf(() => redeemTicket(t, HOST))).toBe('INTERNAL')
  })

  /**
   * 전송은 동시에 여러 개가 돈다. 표 저장소가 "지금 하나" 를 들고 있는 구현이면 위 셋은 전부 초록이고,
   * 겹치는 두 전송 중 하나가 남의 표를 쓴다.
   */
  it('표는 서로 독립이다 — 하나를 바꿔도 다른 표는 그대로 유효하다', () => {
    const other: TicketGrant = { ...GRANT, transferId: 'ffffffffffffffffffffffffffffffff', beginSeq: 8 }
    const a = issueTicket(GRANT)
    const b = issueTicket(other)
    expect(redeemTicket(b, HOST)).toEqual(other)
    expect(redeemTicket(a, HOST)).toEqual(GRANT)
  })

  it('표는 동결된 { transferId } 뿐이다 — 내용은 바꿀 때에만 나온다', () => {
    const t = issueTicket(GRANT)
    expect(Object.isFrozen(t)).toBe(true)
    expect(Object.keys(t)).toEqual(['transferId'])
    expect(t.transferId).toBe(GRANT.transferId)
  })

  type Mutable<T> = { -readonly [K in keyof T]: T[K] }

  /**
   * **호출자의 객체를 붙잡지 않는다 — 동결한 사본을 저장한다** (`vet.ts` 의 기록 · `taint/session.ts` R35-03 과 같은
   * 이유). 참조를 저장하면 발급 뒤 호출자가 `grant` 를 바꾸는 것이 교환 결과에 그대로 반영된다. `readonly` 는 타입
   * 마찰일 뿐 런타임에는 아무것도 막지 않으므로, 아래는 가변 타입으로 푼 객체를 만들어 그 약속을 **일부러 깬다.**
   */
  it('발급 뒤에 호출자가 넘긴 객체를 바꿔도 교환하는 값은 발급 때의 것이고 동결돼 있다', () => {
    const mine: Mutable<TicketGrant> = { ...GRANT }
    const t = issueTicket(mine)
    mine.remotePath = '/etc/shadow'
    mine.remoteRoot = '/'
    mine.sha256 = 'f'.repeat(64)
    mine.beginSeq = 99
    const redeemed = redeemTicket(t, HOST)
    expect(redeemed).toEqual(GRANT)
    expect(Object.isFrozen(redeemed)).toBe(true)
  })

  /**
   * 표가 값에 대해 하는 검사는 호스트 결합 하나다. 참조를 저장하면 **그 하나가 발급 뒤에 우회된다** — 감사에 web1 로
   * 기록된 전송이 db1 로 열린다.
   */
  it('발급 뒤에 호출자가 hostId 를 바꿔도 표는 다른 호스트로 열리지 않는다', () => {
    const mine: Mutable<TicketGrant> = { ...GRANT }
    const t = issueTicket(mine)
    mine.hostId = 'db1'
    expect(codeOf(() => redeemTicket(t, OTHER_HOST))).toBe('INTERNAL')
  })

  /**
   * **업로드 바이트는 복사하지 않는다 (B-156).** 승인 화면의 크기·sha256, `transfer.begin`, 어댑터가 쓰는
   * 바이트가 전부 **한 번 읽은 그 버퍼**에서 와야 한다. 어댑터는 rename 직전에 `sftp.write` 에 넘긴 조각들을 다시
   * 해시해 `sha256` 과 대조한다(설계 §3-2) — 그 대조가 불변조건 8 의 업로드 문장을 집행하는 런타임이다.
   */
  it('업로드 표는 한 번 읽은 버퍼 그대로 건너간다 — 복사하지 않는다', () => {
    const redeemed = redeemTicket(issueTicket(GRANT), HOST)
    expect(redeemed.data).toBe(DATA)
    expect(redeemed.sha256).toBe(GRANT.sha256)
  })

  it('다운로드 표는 바이트도 sha256 도 싣지 않는다', () => {
    const download: TicketGrant = {
      transferId: 'abcdefabcdefabcdefabcdefabcdefab',
      beginSeq: 3,
      hostId: 'web1',
      direction: 'download',
      remotePath: '/srv/app/log.txt',
      remoteRoot: '/srv/app',
    }
    const redeemed = redeemTicket(issueTicket(download), HOST)
    expect(redeemed).toStrictEqual(download)
    expect('data' in redeemed).toBe(false)
    expect('sha256' in redeemed).toBe(false)
  })
})

describe('tempNameOf — 설계 §10 의 임시 이름', () => {
  it('tempNameOf 는 설계 §10 의 이름이다', () => {
    expect(tempNameOf('0'.repeat(32))).toBe(`.sentinel-${'0'.repeat(32)}.tmp`)
  })
})

/**
 * 상수는 **설정이 아니다**(설계 §10). 값을 바꾸는 diff 는 이 시험도 건드려야 하므로 리뷰에 보인다.
 */
describe('전송 상수 — 설계 §10', () => {
  it('값이 설계 그대로다', () => {
    expect(MAX_TRANSFER_BYTES).toBe(67_108_864) // 64 MiB
    expect(CEILING_MAX_ENTRIES).toBe(4_096)
    expect(MAX_TRANSFER_PATH_CHARS).toBe(1_024)
    expect(TRANSFER_ID_BYTES).toBe(16)
    expect(SFTP_CHUNK_BYTES).toBe(260_096)
    expect(TRANSFER_CLEANUP_MS).toBe(5_000)
    expect(TRANSFER_ABORTED_CLEANUP_MS).toBe(1_000)
  })
})
