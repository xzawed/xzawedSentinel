import { execFileSync, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { SentinelError } from '../src/errors.js'
import { parseKeyType, sha256Fingerprint } from '../src/ssh/key-blob.js'
import { hostKeyErrorOf, makeHostVerifier } from '../src/ssh/host-verifier.js'
import {
  createFileTrustStore,
  createMemoryTrustStore,
  type HostKeyStore,
  type TrustEntry,
} from '../src/ssh/trust-store.js'
import { sameHostId, type HostConfig } from '../src/config/schema.js'

/**
 * **불변조건 2 — 호스트키 미등록/불일치 = 하드 실패. 자동 TOFU 없음.**
 *
 * ssh2 는 `hostVerifier` 를 지정하지 않으면 호스트 키를 **무조건 수락**한다. 레퍼런스
 * 프로젝트는 지정은 했으나 모든 분기가 `return true` 였다("TODO: Implement proper
 * fingerprint comparison"). 여기가 그 대응이다.
 *
 * 그리고 verifier 는 **절대 던지지 않는다.** ssh2 안에서 throw 하면 원인을 알 수 없는
 * 프로토콜 에러가 되어 `outcome()` 매핑이 통째로 죽는다 — 운영자는 "연결 실패" 만 본다.
 * 반환은 false, 이유는 `outcome()` 으로 낸다.
 *
 * 라운드29(사전 검증)가 계획 스니펫에서 연 것들을 아래가 잠근다. 전부 실측으로 재현했다:
 *
 *     R29-01  형상 오류 엔트리 → Buffer.from(undefined,'base64') 가 TypeError 로 탈출
 *     R29-02  메모리 저장소가 호출자 객체를 그대로 보관 → 등록 후 변조로 verify true
 *     R29-03  host 를 verify 마다 라이브로 읽음 → 생성 후 host 치환으로 남의 키 통과
 *     R29-04  read() 가 JSON 문법만 검사 → `[1,2,3]` 이 조용히 unknown 으로 오진
 *     신규     `../evil` 이 거부되지 않고 `evil.json` 으로 **중화**된다 → 두 테넌트가 한 파일
 */

/** SSH 와이어 포맷: uint32 길이 + 바이트. 첫 항목이 알고리즘 이름이다(RFC 4253 §6.6). */
function blobOf(algo: string, body = 'BODY'): Buffer {
  const name = Buffer.from(algo, 'utf8')
  const len = Buffer.alloc(4)
  len.writeUInt32BE(name.length, 0)
  return Buffer.concat([len, name, Buffer.from(body, 'utf8')])
}

/** 길이 필드가 본문과 어긋나는 blob 을 만든다. */
function blobWithLen(len: number, bodyLen: number): Buffer {
  const b = Buffer.alloc(4 + bodyLen)
  b.writeUInt32BE(len, 0)
  return b
}

const host = (over: Partial<HostConfig> = {}): HostConfig =>
  ({
    id: 'web1',
    hostname: '10.0.0.11',
    port: 22,
    user: 'deploy',
    auth: { kind: 'agent' },
    ...over,
  }) as HostConfig

const entry = (over: Partial<TrustEntry> = {}): TrustEntry => ({
  hostId: 'web1',
  hostname: '10.0.0.11',
  port: 22,
  keyType: 'ssh-ed25519',
  keyBlobBase64: blobOf('ssh-ed25519').toString('base64'),
  addedAt: '2026-09-03T00:00:00.000Z',
  addedBy: 'op',
  ...over,
})

/** `ssh-keygen` 이 만든 공개키와 `ssh-keygen -E sha256 -lf` 가 낸 지문(OpenSSH 9.7p1). 우리 구현으로 만든 값이 아니다. */
const REAL_KEYS = [
  [
    'ssh-ed25519',
    'AAAAC3NzaC1lZDI1NTE5AAAAIC75QtUeoDIoiMbU3XWqcu7KFbpeCwTkRDza1PUhMIGw',
    'SHA256:3a/sDLhAhv5yIY6R5WMH1ygk+QLkpzcgo/N+k174Q94',
  ],
  [
    'ssh-rsa',
    'AAAAB3NzaC1yc2EAAAADAQABAAABAQCu5KUL7wHi+c21p7w0Tgxsgr/wc9XAvqgc4ne8emm55XmErqT0QXYa2iZrl2OcvW9fccVOr/c/8yfYiq0gXYxaZVN9iu+QK5yIyqMPhLaV2kpr7+XsfX+FduG5P78hy2Jfwn2MwIBjT/tbXc4qp5bAaE4vsD8A5XHsocZbpiPlTIx/7a0mZC4AofVwx9UcAAaR8SsLksVshTlxfOI7iWQrwtaKw/FP0RGiZj/gOChqYPKQ76yIHXfEiMvi+g+am0UVNG113IjOwrDi22ZvbdV2xNBfMPeEZeQOiki3QTHX6KWW0674JGKN1Z1xN824VniYp4pCnD5gWrNwyiC4ozlD',
    'SHA256:WR68sZNQiKmhuXKmnm5J9+XMlP0xRG09SI5hlvj0IbA',
  ],
] as const

describe('parseKeyType — 절대 던지지 않는다', () => {
  it('정상 blob 에서 알고리즘 이름을 읽는다', () => {
    expect(parseKeyType(blobOf('ssh-ed25519'))).toBe('ssh-ed25519')
    expect(parseKeyType(blobOf('ecdsa-sha2-nistp256'))).toBe('ecdsa-sha2-nistp256')
    expect(parseKeyType(blobOf('a'.repeat(64)))).toBe('a'.repeat(64))
  })

  it.each([
    ['4바이트 미만', Buffer.alloc(2)],
    ['빈 buffer', Buffer.alloc(0)],
    ['길이가 거짓 (9999)', blobWithLen(9999, 10)],
    ['길이가 64 초과', blobWithLen(65, 65)],
    ['길이 0', blobWithLen(0, 10)],
    ['적힌 길이보다 짧게 온 이름', blobOf('ssh-rsa').subarray(0, 4 + 6)],
    ['글자는 맞지만 65자인 이름', blobOf('a'.repeat(65))],
  ])('%s 는 빈 문자열이다 (던지지 않는다)', (_label, blob) => {
    expect(() => parseKeyType(blob)).not.toThrow()
    expect(parseKeyType(blob)).toBe('')
  })

  /**
   * **R29 신규 — 타입 이름의 정의역.**
   *
   * 계획 스니펫은 길이만 봤다. 그래서 NUL·개행이 들어간 이름이 그대로 나오고,
   * 그 문자열은 `outcome()` 을 타고 운영자 메시지·감사로 간다 — 라운드28(R28-02)이
   * 메시지 경로에서 막 닫은 클래스를 이 함수가 다시 연다.
   *
   * RFC 4250 §4.6.1 은 알고리즘 이름을 US-ASCII 인쇄 가능 문자로 제한하고 실제
   * 이름은 `[A-Za-z0-9._@-]` 뿐이다(`ssh-ed25519-cert-v01@openssh.com` 이 최장 32자).
   * 정의역 밖이면 **빈 문자열** — 즉 malformed 로 떨어진다.
   */
  it.each([
    ['NUL 포함', 'ssh\u0000rsa'],
    ['개행 포함', 'ssh\nrsa'],
    ['ESC 포함', 'ssh\u001brsa'],
    ['공백 포함', 'ssh rsa'],
    ['비ASCII', 'ssh-한글'],
    ['BiDi RLO', `ssh${String.fromCodePoint(0x202e)}rsa`],
    // ⚠ 라운드30 M4. 초판 목록에 **CR 이 없었다** — `KEY_TYPE` 에 `\r` 를 끼워 넣는
    // mutant 가 737 을 전부 초록으로 두고 살아남았다(실측). 목록이 손으로 만들어졌기
    // 때문이다. C0 전체를 기계로 훑는 아래 검사가 그 손목록을 대체한다.
    ['CR 포함', `ssh${String.fromCharCode(13)}rsa`],
    ['DEL 포함', `ssh${String.fromCharCode(0x7f)}rsa`],
  ])('%s 인 타입 이름은 빈 문자열이다', (_label, algo) => {
    expect(parseKeyType(blobOf(algo))).toBe('')
  })

  it('C0 · DEL · C1 전 구간을 기계로 훑는다 — 손목록을 믿지 않는다', () => {
    // 위 `it.each` 는 손으로 고른 표본이고, 라운드30이 그 표본의 구멍(CR)을 실제로 뚫었다.
    // 손목록에 CR 이 빠져 있었고, KEY_TYPE 에 CR 을 허용하는 mutant 가 737 을 전부
    // 초록으로 두고 살아남았다(실측).
    // 여기서는 **정의역 밖 전체**를 센다. 하나라도 통과하면 그것이 다음 mutant 다.
    const leaked: string[] = []
    for (let n = 0; n <= 0x9f; n++) {
      if (n >= 0x20 && n <= 0x7e) continue // 인쇄 가능 ASCII 는 KEY_TYPE 이 따로 판정한다
      if (parseKeyType(blobOf(`ssh${String.fromCharCode(n)}rsa`)) !== '') {
        leaked.push(`U+${n.toString(16).padStart(4, '0')}`)
      }
    }
    expect(leaked).toEqual([])
  })

  it('정상 이름은 통과한다 (오탐 가드)', () => {
    for (const ok of ['ssh-rsa', 'ssh-ed25519', 'ecdsa-sha2-nistp521', 'ssh-ed25519-cert-v01@openssh.com', 'rsa-sha2-512']) {
      expect(parseKeyType(blobOf(ok))).toBe(ok)
    }
  })
})

describe('sha256Fingerprint — OpenSSH 표기', () => {
  it('SHA256: 접두 + 패딩 없는 base64 다', () => {
    const fp = sha256Fingerprint(blobOf('ssh-ed25519'))
    expect(fp.startsWith('SHA256:')).toBe(true)
    expect(fp).not.toMatch(/=/)
    expect(fp.length).toBe('SHA256:'.length + 43) // 32바이트 → base64 43자(패딩 제외)
  })

  it('바이트가 다르면 지문이 다르다', () => {
    expect(sha256Fingerprint(blobOf('ssh-rsa'))).not.toBe(sha256Fingerprint(blobOf('ssh-ed25519')))
  })

  // 오라클 공모 방지: 우리 구현끼리 비교하면 둘 다 틀려도 초록이다.
  it.each(REAL_KEYS)('실제 %s 키에 ssh-keygen 과 같은 지문을 낸다 (외부 대조)', (type, base64, fingerprint) => {
    const blob = Buffer.from(base64, 'base64')
    expect(parseKeyType(blob)).toBe(type)
    expect(sha256Fingerprint(blob)).toBe(fingerprint)
  })

  it('빈 입력의 알려진 해시와 같다', () => {
    // 빈 입력의 SHA-256 은 e3b0c442… 이고 그 base64 는 아래와 같다.
    expect(sha256Fingerprint(Buffer.alloc(0))).toBe('SHA256:47DEQpj8HBSa+/TImW+5JCeuQeRkm5NMpJWZG3hSuFU')
  })
})

describe('makeHostVerifier — 판정', () => {
  it('등록된 키와 바이트가 같으면 통과한다', () => {
    const store = createMemoryTrustStore()
    store.put('local', entry())
    const v = makeHostVerifier(store, 'local', host())
    expect(v.verify(blobOf('ssh-ed25519'))).toBe(true)
    expect(v.outcome()?.kind).toBe('ok')
  })

  it('미등록은 하드 실패다 — 자동 TOFU 없음', () => {
    const store = createMemoryTrustStore()
    const v = makeHostVerifier(store, 'local', host())
    expect(v.verify(blobOf('ssh-ed25519'))).toBe(false)
    // 거부한 키를 저장소에 적으면 다음 연결이 통과한다 — 한 번 거부하는 척하는 TOFU 다(B-201).
    expect(store.list('local'), '거부한 키를 등록했다').toEqual([])
    expect(makeHostVerifier(store, 'local', host()).verify(blobOf('ssh-ed25519'))).toBe(false)
    const o = v.outcome()
    expect(o?.kind).toBe('unknown')
    if (o?.kind === 'unknown') {
      expect(o.keyType).toBe('ssh-ed25519')
      expect(o.fingerprint.startsWith('SHA256:')).toBe(true)
    }
  })

  it('키가 바뀌면 하드 실패다 — 자동 갱신 없음', () => {
    const store = createMemoryTrustStore()
    store.put('local', entry())
    const v = makeHostVerifier(store, 'local', host())
    expect(v.verify(blobOf('ssh-rsa', 'ROTATED'))).toBe(false)
    const o = v.outcome()
    expect(o?.kind).toBe('mismatch')
    if (o?.kind === 'mismatch') {
      expect(o.knownFingerprint).toBe(sha256Fingerprint(blobOf('ssh-ed25519')))
      expect(o.fingerprint).not.toBe(o.knownFingerprint)
    }
  })

  /** 알고리즘이 바뀌었으면 서버 교체일 수 있다. 조사하는 사람이 지문과 함께 보는 값이다(B-138). */
  it('불일치의 오류는 두 지문과 제시된 키의 종류를 싣는다', () => {
    const store = createMemoryTrustStore()
    store.put('local', entry())
    const v = makeHostVerifier(store, 'local', host())
    v.verify(blobOf('ssh-rsa'))
    expect(hostKeyErrorOf(v.outcome(), '')).toMatchObject({
      code: 'HOST_KEY_MISMATCH',
      detail: {
        known: sha256Fingerprint(blobOf('ssh-ed25519')),
        offered: sha256Fingerprint(blobOf('ssh-rsa')),
        keyType: 'ssh-rsa',
      },
    })
  })

  it('같은 바이트인데 저장된 keyType 이 거짓이어도 통과한다 (판정은 바이트다)', () => {
    // 지문 문자열이 아니라 blob 바이트 동치가 판정이라는 것을 못 박는다.
    const store = createMemoryTrustStore()
    store.put('local', entry({ keyType: '거짓말' }))
    expect(makeHostVerifier(store, 'local', host()).verify(blobOf('ssh-ed25519'))).toBe(true)
  })

  /**
   * **라운드30 M1 — 길이가 같고 바이트가 다른 키.**
   *
   * 위 mismatch 테스트는 `ssh-rsa`+`ROTATED`(18B)를 `ssh-ed25519`+`BODY`(19B)에 대고 쟀다.
   * **길이가 달라서** `knownBlob.equals(key)` 를 `knownBlob.length === key.length` 로
   * 바꾸는 mutant 가 그 테스트를 통과한다. 실제 ed25519 호스트키는 길이가 고정이라
   * 회전된 키는 **항상 같은 길이**다 — 즉 그 mutant 는 현실의 키 회전을 통째로 놓친다.
   */
  it('길이가 같고 바이트가 다른 키를 mismatch 로 잡는다', () => {
    const store = createMemoryTrustStore()
    store.put('local', entry()) // ssh-ed25519 + 'BODY'
    const rotated = blobOf('ssh-ed25519', 'XXXX') // 같은 알고리즘 · 같은 길이 · 다른 바이트
    expect(rotated.length).toBe(blobOf('ssh-ed25519').length) // 전제
    expect(rotated.equals(blobOf('ssh-ed25519'))).toBe(false) // 전제
    const v = makeHostVerifier(store, 'local', host())
    expect(v.verify(rotated)).toBe(false)
    expect(v.outcome()?.kind).toBe('mismatch')
  })

  /**
   * **라운드30 M2 — hostname 만 다른 경우.**
   *
   * 기존 테스트는 `hostId` 와 `hostname` 을 **항상 함께** 바꿨다. 그래서 `keyOf` 에서
   * `hostname` 을 빼는 mutant 가 737 을 전부 초록으로 두고 살아남았다(실측).
   * 같은 id·같은 포트인데 호스트명이 바뀐 것은 **DNS 가 다른 기계를 가리키게 된 것**이고,
   * 그때 옛 키가 통과하면 그것이 정확히 MITM 이다.
   */
  it('hostId·port 가 같아도 hostname 이 다르면 별개 신뢰다', () => {
    const store = createMemoryTrustStore()
    store.put('local', entry()) // (web1, 10.0.0.11, 22)
    const v = makeHostVerifier(store, 'local', host({ hostname: '10.0.0.99' }))
    expect(v.verify(blobOf('ssh-ed25519'))).toBe(false)
    expect(v.outcome()?.kind).toBe('unknown')
  })

  it('hostname 이 같아도 hostId 가 다르면 별개 신뢰다 (반대 방향)', () => {
    const store = createMemoryTrustStore()
    store.put('local', entry())
    const v = makeHostVerifier(store, 'local', host({ id: 'web2' }))
    expect(v.verify(blobOf('ssh-ed25519'))).toBe(false)
    expect(v.outcome()?.kind).toBe('unknown')
  })

  it('포트가 다르면 별개 신뢰다', () => {
    const store = createMemoryTrustStore()
    store.put('local', entry())
    const v = makeHostVerifier(store, 'local', host({ port: 2222 }))
    expect(v.verify(blobOf('ssh-ed25519'))).toBe(false)
    expect(v.outcome()?.kind).toBe('unknown')
  })

  it('다른 테넌트의 신뢰는 보이지 않는다', () => {
    const store = createMemoryTrustStore()
    store.put('other', entry())
    const v = makeHostVerifier(store, 'local', host())
    expect(v.verify(blobOf('ssh-ed25519'))).toBe(false)
    expect(v.outcome()?.kind).toBe('unknown')
  })

  it('형태가 깨진 키는 malformed 이고 던지지 않는다', () => {
    const v = makeHostVerifier(createMemoryTrustStore(), 'local', host())
    expect(() => v.verify(Buffer.alloc(0))).not.toThrow()
    expect(v.verify(Buffer.alloc(0))).toBe(false)
    expect(v.outcome()?.kind).toBe('malformed')
  })

  it('판정 전에는 outcome 이 없다', () => {
    expect(makeHostVerifier(createMemoryTrustStore(), 'local', host()).outcome()).toBeUndefined()
  })
})

/**
 * **R29-01 · P2-05 — verifier 는 무슨 일이 있어도 던지지 않는다.**
 *
 * 계획 스니펫은 `store.get()` **만** try 로 감쌌다. 그래서 저장소가 배열을 돌려주긴 하는데
 * 엔트리 형상이 깨져 있으면 `Buffer.from(undefined,'base64')` 가 TypeError 로 탈출했다(실측).
 * 보증의 자리는 함수 전체다.
 *
 * 그리고 `store-unavailable` 을 `unknown` 과 **구별**한다 — 운영자에게 하는 말이 다르다.
 * "등록하라"(`trust add`)와 "저장소를 고쳐라"는 다른 조치이고, 전자를 시키면 손상된 파일
 * 위에 덮어써 **남아 있던 키까지 잃는다.**
 */
describe('makeHostVerifier — never-throw 보증', () => {
  const throwingStore = (): HostKeyStore => ({
    get: () => {
      throw new SentinelError('TRUST_STORE_UNREADABLE', '신뢰 저장소를 읽을 수 없다')
    },
    put: () => true,
    list: () => [],
  })

  it('저장소가 던지면 store-unavailable 이고 false 다 (미등록과 구별)', () => {
    const v = makeHostVerifier(throwingStore(), 'local', host())
    expect(() => v.verify(blobOf('ssh-ed25519'))).not.toThrow()
    expect(v.verify(blobOf('ssh-ed25519'))).toBe(false)
    expect(v.outcome()?.kind).toBe('store-unavailable')
  })

  /**
   * **한 겹 더 감싸지 않는다 (라운드79 A3 · M6 이 여기서 살아남았다).**
   *
   * 저장소는 진단 원문을 `detail.why` 에 담아 던진다. 받는 쪽이 `String(e)` 를
   * 쓰면 `SentinelError: <문안>` 이 되어 **원문이 문안 뒤에 숨고** 운영자 줄은
   * 64 코드포인트에서 잘린다 — 진단이 잘리는 자리가 앞당겨진다.
   *
   * ⚠ 다른 테스트는 결말을 **직접 주입**하므로 이 경로를 지나지 않는다. 변이
   * 실측에서 `whyOf` 를 `String(e)` 로 되돌려도 **전부 초록이었다.**
   */
  it('저장소가 실은 why 는 한 겹 더 감싸지 않고 그대로 온다', () => {
    const withWhy = (): HostKeyStore => ({
      get: () => {
        throw new SentinelError('TRUST_STORE_UNREADABLE', '신뢰 저장소를 읽을 수 없다', {
          why: 'EACCES: permission denied, open /state/local.json',
        })
      },
      put: () => true,
      list: () => [],
    })
    const v = makeHostVerifier(withWhy(), 'local', host())
    v.verify(blobOf('ssh-ed25519'))
    const o = v.outcome()
    expect(o?.kind).toBe('store-unavailable')
    const detail = o?.kind === 'store-unavailable' ? o.detail : ''
    expect(detail).toBe('EACCES: permission denied, open /state/local.json')
    expect(detail, 'SentinelError 로 한 겹 더 감쌌다').not.toContain('SentinelError')
  })

  it.each([
    ['keyBlobBase64 누락', undefined],
    ['keyBlobBase64 가 숫자', 42],
    ['keyBlobBase64 가 객체', {}],
    ['keyBlobBase64 가 null', null],
  ])('형상이 깨진 엔트리(%s)에도 던지지 않는다', (_label, bad) => {
    const store: HostKeyStore = {
      get: () => ({ ...entry(), keyBlobBase64: bad }) as unknown as TrustEntry,
      put: () => true,
      list: () => [],
    }
    const v = makeHostVerifier(store, 'local', host())
    expect(() => v.verify(blobOf('ssh-ed25519'))).not.toThrow()
    expect(v.verify(blobOf('ssh-ed25519'))).toBe(false)
    // 통과가 아니면 무엇이든 좋은 것이 아니다 — 미등록으로 오진하면 안 된다.
    expect(v.outcome()?.kind).toBe('store-unavailable')
  })

  it('저장소가 SentinelError 가 아닌 것을 던져도 삼킨다', () => {
    const store: HostKeyStore = {
      get: () => {
        throw new RangeError('예상 못 한 것')
      },
      put: () => true,
      list: () => [],
    }
    const v = makeHostVerifier(store, 'local', host())
    expect(() => v.verify(blobOf('ssh-ed25519'))).not.toThrow()
    expect(v.outcome()?.kind).toBe('store-unavailable')
  })
})

/**
 * **R29-03 — 라운드28이 닫은 클래스를 Task 7 이 다시 열지 않는다.**
 *
 * `createPolicyEngine` 이 epoch 은 스냅샷하고 `autoAllow` 는 라이브로 읽어 공표값과
 * 집행값이 갈렸던 것과 **같은 모양**이다. 여기서는 `tenantId` 는 원시값이라 스냅샷되는데
 * `host.id`/`hostname`/`port` 는 verify 마다 원본을 읽었다 — 생성 후 host 를 바꾸면
 * **남의 호스트 키가 통과한다**(실측: false → true).
 */
describe('makeHostVerifier — 생성 시 스냅샷 · 반환값 동결', () => {
  const twoHostStore = (): HostKeyStore => {
    const s = createMemoryTrustStore()
    s.put('local', entry())
    s.put(
      'local',
      entry({
        hostId: 'web2',
        hostname: '10.0.0.99',
        keyBlobBase64: blobOf('ssh-rsa', 'OTHER').toString('base64'),
      }),
    )
    return s
  }

  it('생성 뒤 host 를 바꿔도 다른 호스트의 키가 통과하지 않는다', () => {
    const h = host()
    const v = makeHostVerifier(twoHostStore(), 'local', h)
    const otherKey = blobOf('ssh-rsa', 'OTHER')
    expect(v.verify(otherKey)).toBe(false)
    ;(h as { id: string }).id = 'web2'
    ;(h as { hostname: string }).hostname = '10.0.0.99'
    expect(v.verify(otherKey)).toBe(false) // 초판은 여기서 true 였다
  })

  it('verifier 객체가 동결돼 verify 를 갈아끼울 수 없다', () => {
    const v = makeHostVerifier(createMemoryTrustStore(), 'local', host())
    expect(Object.isFrozen(v)).toBe(true)
    expect(() => {
      ;(v as { verify: unknown }).verify = () => true
    }).toThrow(TypeError)
  })

  it('outcome 이 동결돼 판정을 사후에 바꿀 수 없다', () => {
    const v = makeHostVerifier(createMemoryTrustStore(), 'local', host())
    v.verify(blobOf('ssh-ed25519'))
    const o = v.outcome()
    expect(Object.isFrozen(o)).toBe(true)
    expect(() => {
      ;(o as { kind: string }).kind = 'ok'
    }).toThrow(TypeError)
    expect(v.outcome()?.kind).toBe('unknown')
  })
})

/**
 * **R29-02 — 저장소가 호출자 객체를 그대로 들고 있으면 안 된다.**
 *
 * `put` 이 인자를 그대로 Map 에 넣으면, 호출자가 자기 객체의 `keyBlobBase64` 를 바꾸는
 * 것만으로 이미 등록된 신뢰가 다른 키를 가리킨다(실측: verify(공격자키) false → true).
 * `readonly` 는 타입 마찰일 뿐 런타임에 아무것도 막지 않는다 — 라운드28과 같은 문장이다.
 */
describe('createMemoryTrustStore — 사본을 보관한다', () => {
  it('put 뒤 호출자가 자기 객체를 바꿔도 판정이 바뀌지 않는다', () => {
    const store = createMemoryTrustStore()
    const mine = { ...entry() }
    store.put('local', mine)
    const v = makeHostVerifier(store, 'local', host())
    const evil = blobOf('ssh-rsa', 'ATTACKER')
    expect(v.verify(evil)).toBe(false)
    ;(mine as { keyBlobBase64: string }).keyBlobBase64 = evil.toString('base64')
    expect(v.verify(evil)).toBe(false) // 초판은 여기서 true 였다
    expect(v.verify(blobOf('ssh-ed25519'))).toBe(true)
  })

  it('get·list 가 동결된 값을 준다', () => {
    const store = createMemoryTrustStore()
    store.put('local', entry())
    const got = store.get('local', 'web1', '10.0.0.11', 22)
    expect(Object.isFrozen(got)).toBe(true)
    expect(Object.isFrozen(store.list('local')[0])).toBe(true)
    expect(() => {
      ;(got as unknown as { keyBlobBase64: string }).keyBlobBase64 = 'x'
    }).toThrow(TypeError)
  })

  it('같은 (hostId, hostname, port) 를 다시 put 하면 교체된다', () => {
    const store = createMemoryTrustStore()
    store.put('local', entry())
    store.put('local', entry({ keyBlobBase64: blobOf('ssh-rsa', 'NEW').toString('base64') }))
    expect(store.list('local')).toHaveLength(1)
    expect(makeHostVerifier(store, 'local', host()).verify(blobOf('ssh-rsa', 'NEW'))).toBe(true)
  })
})

describe('createFileTrustStore', () => {
  let dir: string
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sentinel-trust-'))
  })
  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true })
  })
  const target = (): string => path.join(dir, 'local.json')

  /**
   * 유효한 엔트리에 **`JSON.parse` 의 own `__proto__` 만** 더한 것(라운드88 Z1). zod 4.4.3 의
   * strict 는 이 키를 건너뛰어 저장소가 그대로 읽혔다 — "모르는 키 = 손상" 이 의존 버전에 따라
   * 갈렸다. 아래 손상 표가 이것을 거부하는지 보고, 여기서는 그 거부가 **그 키 하나 때문**인지 본다.
   */
  const VALID_ENTRY =
    '{"hostId":"web1","hostname":"10.0.0.11","port":22,"keyType":"x","keyBlobBase64":"AA","addedAt":"a","addedBy":"b"}'
  const PROTO_ENTRY = VALID_ENTRY.replace(/^\{/, '{"__proto__":{"x":1},')

  it('통제군: __proto__ 를 뺀 같은 엔트리는 그대로 읽힌다 (라운드88 Z1)', () => {
    expect(Object.prototype.hasOwnProperty.call(JSON.parse(PROTO_ENTRY), '__proto__'), '전제: own 키').toBe(
      true,
    )
    fs.writeFileSync(target(), `[${VALID_ENTRY}]`)
    expect(createFileTrustStore(dir).get('local', 'web1', '10.0.0.11', 22)?.keyBlobBase64).toBe('AA')
  })

  it('put 한 것을 get 으로 되찾는다', () => {
    const store = createFileTrustStore(dir)
    store.put('local', entry())
    expect(store.get('local', 'web1', '10.0.0.11', 22)?.keyType).toBe('ssh-ed25519')
    expect(makeHostVerifier(store, 'local', host()).verify(blobOf('ssh-ed25519'))).toBe(true)
  })

  it('없는 테넌트는 빈 목록이다 (ENOENT 만 빈 목록)', () => {
    expect(createFileTrustStore(dir).list('local')).toEqual([])
  })

  /**
   * **B-4 — 원자 쓰기.** 제자리 `writeFileSync` 는 쓰는 도중 죽으면 파일이 잘린 채 남아
   * **등록된 키가 통째로 사라진다.** tmp + rename 이면 기존 파일이 온전하다.
   */
  it('쓰는 중 죽어도 기존 파일이 온전하다', () => {
    const store = createFileTrustStore(dir)
    store.put('local', entry())
    const before = fs.readFileSync(target(), 'utf8')

    // **실패 주입.** tmp 경로에 디렉터리를 미리 만들어 두면 `writeFileSync` 가 EISDIR 로
    // 죽는다 — 플랫폼 무관하고, 쓰기가 시작되기 전에 죽는 것이 아니라 **쓰는 중 죽는
    // 것과 같은 자리**(tmp 단계)에서 죽는다.
    //
    // ⚠ 초판의 주입(순환 참조로 `JSON.stringify` 를 죽이기)은 **작동하지 않았다** —
    // `frozenCopy` 가 7개 필드만 복사해서 순환을 떼어내 버린다. 방어가 주입을 무력화한
    // 경우이므로, 주입이 실제로 물었는지 아래에서 확인한다.
    const tmp = `${target()}.${process.pid}.tmp`
    fs.mkdirSync(tmp)

    expect(() => store.put('local', entry({ keyType: 'ssh-rsa' }))).toThrow()
    // 기존 파일은 한 바이트도 바뀌지 않았다 — 원자 교체의 요점이다.
    expect(fs.readFileSync(target(), 'utf8')).toBe(before)
    expect(store.get('local', 'web1', '10.0.0.11', 22)?.keyType).toBe('ssh-ed25519')

    fs.rmdirSync(tmp)
    // 주입을 치우면 다시 쓸 수 있다(이 테스트의 전제 — 주입이 실제로 물었다는 증거).
    expect(() => store.put('local', entry({ keyType: 'ssh-rsa' }))).not.toThrow()
    expect(store.get('local', 'web1', '10.0.0.11', 22)?.keyType).toBe('ssh-rsa')
  })

  it('성공한 쓰기는 tmp 를 남기지 않는다', () => {
    const store = createFileTrustStore(dir)
    store.put('local', entry())
    store.put('local', entry({ hostId: 'web2' }))
    expect(fs.readdirSync(dir).filter((f) => f.includes('.tmp'))).toEqual([])
  })

  /**
   * **R29-04 — `JSON.parse` 는 문법만 본다.**
   *
   * 실측: `{}`·`null`·`true` 는 `find` 가 없어 TypeError(비-SentinelError)로 나갔고,
   * **`[1,2,3]` 은 조용히 `undefined` → `unknown`** 으로 오진됐다. 오진이 위험한 이유는
   * 운영자가 `trust add` 를 하게 되고 그것이 손상된 파일을 덮어써 **남은 키까지 지우기**
   * 때문이다. 손상은 손상이라고 말해야 한다.
   */
  it.each([
    ['배열이 아닌 객체', '{}'],
    ['null', 'null'],
    ['true', 'true'],
    ['문자열', '"hi"'],
    ['숫자 배열', '[1,2,3]'],
    ['엔트리에 keyBlobBase64 없음', '[{"hostId":"web1","hostname":"10.0.0.11","port":22}]'],
    ['keyBlobBase64 가 숫자', '[{"hostId":"web1","hostname":"10.0.0.11","port":22,"keyType":"x","keyBlobBase64":1,"addedAt":"a","addedBy":"b"}]'],
    ['port 가 문자열', '[{"hostId":"web1","hostname":"10.0.0.11","port":"22","keyType":"x","keyBlobBase64":"AA","addedAt":"a","addedBy":"b"}]'],
    // 라운드88 Z1 — `JSON.parse` 의 own `__proto__`. 나머지는 유효한 엔트리다(아래 통제군 시험).
    ['엔트리에 자기 소유 __proto__', `[${PROTO_ENTRY}]`],
    ['빈 파일', ''],
    ['JSON 문법 오류', '{'],
  ])('손상된 저장소(%s)는 SentinelError 로 거부한다 — 미등록으로 오진하지 않는다', (_label, body) => {
    fs.writeFileSync(target(), body)
    const store = createFileTrustStore(dir)
    let code: string | undefined
    try {
      store.get('local', 'web1', '10.0.0.11', 22)
      expect.unreachable('거부되지 않았다')
    } catch (e) {
      expect(e).toBeInstanceOf(SentinelError)
      code = (e as SentinelError).code
    }
    // **미등록과 다른 코드여야 한다** (B-130 F2) — 문안만 다르면 자동화가 못 가른다.
    expect(code).toBe('TRUST_STORE_UNREADABLE')
    // 그리고 verifier 를 통해 보면 미등록이 아니라 저장소 문제로 보여야 한다.
    const v = makeHostVerifier(store, 'local', host())
    expect(v.verify(blobOf('ssh-ed25519'))).toBe(false)
    expect(v.outcome()?.kind).toBe('store-unavailable')
  })

  /**
   * **B-27 신규 — 중화가 아니라 거부다.**
   *
   * 계획 스니펫은 `path.basename(t)` 로 조각을 고정하고 결과가 디렉터리 안인지 봤다.
   * 탈출은 막힌다 — 그러나 **거부되지도 않는다.** 실측:
   *
   *     '../evil'              → evil.json    (허용)
   *     'foo/../../etc/passwd' → passwd.json  (허용)
   *     ''                     → .json        (허용)
   *
   * 즉 `../evil` 과 `evil` 이 **같은 신뢰 저장소를 공유**한다. B-27 이 명세한 테스트
   * ("상태 디렉터리를 벗어나지 못한다")는 이 상태에서도 통과한다 — 오라클이 틀렸다.
   *
   * 이중 방어는 **스키마와 같은 술어**여야 한다. 다른(더 느슨한) 술어를 쓰면 두 번째
   * 검사가 첫 번째를 보증하지 못한다.
   */
  it.each([
    '../evil',
    'foo/../../etc/passwd',
    'a/b',
    'a\\b',
    '..',
    '.',
    '',
    '.hidden',
    '-lead',
    'has space',
    'C:\\evil',
    'Team_A',
  ])('상태 디렉터리 밖을 노리는 tenantId %s 를 거부한다', (bad) => {
    const store = createFileTrustStore(dir)
    expect(() => store.put(bad, entry())).toThrow(SentinelError)
    expect(() => store.list(bad)).toThrow(SentinelError)
    expect(() => store.get(bad, 'web1', '10.0.0.11', 22)).toThrow(SentinelError)
  })

  it('거부는 파일을 하나도 만들지 않는다', () => {
    const store = createFileTrustStore(dir)
    for (const bad of ['../evil', 'foo/../../etc/passwd', '']) {
      try {
        store.put(bad, entry())
      } catch {
        /* 기대된 거부 */
      }
    }
    expect(fs.readdirSync(dir)).toEqual([])
  })

  it('정상 tenantId 는 받는다 (오탐 가드)', () => {
    const store = createFileTrustStore(dir)
    for (const ok of ['local', 'team-a', 'a', 'x.1_2']) {
      expect(() => store.put(ok, entry())).not.toThrow()
    }
    expect(fs.readdirSync(dir).filter((f) => f.endsWith('.json')).sort()).toEqual(['a.json', 'local.json', 'team-a.json', 'x.1_2.json'])
  })

  it.skipIf(process.platform === 'win32')('상태 파일 모드가 0600 이다', () => {
    const store = createFileTrustStore(dir)
    store.put('local', entry())
    expect(fs.statSync(target()).mode & 0o777).toBe(0o600)
  })

  it('저장한 엔트리도 동결돼 나온다', () => {
    const store = createFileTrustStore(dir)
    store.put('local', entry())
    expect(Object.isFrozen(store.get('local', 'web1', '10.0.0.11', 22))).toBe(true)
  })

  /**
   * **라운드30 M3 — 읽을 수 없는 파일은 "없는 파일" 이 아니다.**
   *
   * `read()` 는 **ENOENT 만** 빈 배열이어야 한다. 그런데 손상 테스트는 전부 파일에
   * *내용*을 써서 `readFileSync` 는 성공하고 `JSON.parse`/zod 가 잡는 경로만 밟았다 —
   * `readFileSync` 자체가 실패하는 경우(EISDIR·EACCES)를 아무도 안 봤다.
   *
   * 그 구분이 왜 중요한가: 읽기 실패를 빈 배열로 삼으면 **미등록으로 보이고**,
   * 운영자가 `trust add` 를 하면 그 쓰기가 원래 파일을 덮어써 **남은 키를 지운다.**
   */
  it('읽을 수 없는 파일은 미등록이 아니라 저장소 오류다', () => {
    // 대상 경로를 디렉터리로 만든다 — readFileSync 가 EISDIR 로 죽는다(플랫폼 무관).
    fs.mkdirSync(target())
    const store = createFileTrustStore(dir)
    try {
      store.get('local', 'web1', '10.0.0.11', 22)
      expect.unreachable('거부되지 않았다')
    } catch (e) {
      expect(e).toBeInstanceOf(SentinelError)
      expect((e as SentinelError).code).toBe('TRUST_STORE_UNREADABLE')
    }
    const v = makeHostVerifier(store, 'local', host())
    expect(v.verify(blobOf('ssh-ed25519'))).toBe(false)
    expect(v.outcome()?.kind).toBe('store-unavailable') // unknown 이면 안 된다
    fs.rmdirSync(target())
  })

  /**
   * **라운드30 M5 — 파일 저장소의 테넌트 격리.**
   *
   * 교차 테넌트 계약은 **메모리 저장소로만** 검증되고 있었다. 그래서 파일 저장소의
   * `read(t)` 를 `read('local')` 로 고정하는 mutant 가 그 계약을 통과했다.
   * 두 구현이 갈리면 유닛(메모리)이 초록인 채 운영(파일)이 다르게 동작한다 — C1 이다.
   */
  it('한 테넌트에 등록한 것이 다른 테넌트에게 보이지 않는다', () => {
    const store = createFileTrustStore(dir)
    store.put('local', entry())
    expect(store.get('team-a', 'web1', '10.0.0.11', 22)).toBeUndefined()
    expect(store.list('team-a')).toEqual([])
    expect(makeHostVerifier(store, 'team-a', host()).verify(blobOf('ssh-ed25519'))).toBe(false)
    // 그리고 파일이 실제로 테넌트별로 갈려 있어야 한다.
    store.put('team-a', entry({ keyBlobBase64: blobOf('ssh-rsa', 'TEAMA').toString('base64') }))
    expect(fs.readdirSync(dir).filter((f) => f.endsWith('.json')).sort()).toEqual(['local.json', 'team-a.json'])
    expect(makeHostVerifier(store, 'local', host()).verify(blobOf('ssh-ed25519'))).toBe(true)
    expect(makeHostVerifier(store, 'team-a', host()).verify(blobOf('ssh-rsa', 'TEAMA'))).toBe(true)
  })
})

describe('신뢰 저장소 두 구현이 같은 계약을 지킨다', () => {
  let dir: string
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sentinel-trust-c-'))
  })
  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true })
  })

  it('메모리·파일 구현이 같은 판정을 낸다', () => {
    // 두 구현이 갈리면 유닛(메모리)이 초록인 채 운영(파일)이 다르게 동작한다 —
    // 이 저장소가 C1 이라 부르는 "해석기가 둘" 클래스다.
    const cases: [string, (s: HostKeyStore) => unknown][] = [
      ['등록 후 조회', (s) => (s.put('local', entry()), s.get('local', 'web1', '10.0.0.11', 22)?.keyType)],
      ['미등록 조회', (s) => s.get('local', 'nope', 'h', 22)],
      ['다른 테넌트', (s) => (s.put('other', entry()), s.get('local', 'web1', '10.0.0.11', 22))],
      ['교체', (s) => (s.put('local', entry()), s.put('local', entry({ keyType: 'ssh-rsa' })), s.list('local').length)],
    ]
    for (const [label, run] of cases) {
      const mem = run(createMemoryTrustStore())
      const file = run(createFileTrustStore(fs.mkdtempSync(path.join(dir, 'x'))))
      expect(mem, label).toEqual(file)
    }
  })

  it('두 구현 모두 잘못된 tenantId 를 거부한다', () => {
    for (const make of [() => createMemoryTrustStore(), () => createFileTrustStore(dir)]) {
      expect(() => make().put('../evil', entry())).toThrow(SentinelError)
    }
  })
})

/** 위의 고정 벡터가 정말 그 도구의 값인지 도구에게 다시 묻는다. 없는 환경에서는 통과가 아니라 skip 이다. */
describe('ssh-keygen 대조 (있으면)', () => {
  const missing = spawnSync('ssh-keygen', ['-?'], { stdio: 'ignore' }).error !== undefined

  it.skipIf(missing).each(REAL_KEYS)('%s — ssh-keygen -lf 가 같은 지문을 낸다', (type, base64, fingerprint) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sentinel-keygen-'))
    try {
      const file = path.join(dir, 'k.pub')
      fs.writeFileSync(file, `${type} ${base64}\n`)
      const out = execFileSync('ssh-keygen', ['-E', 'sha256', '-lf', file], { encoding: 'utf8' })
      expect(out.split(' ')[1]).toBe(fingerprint)
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })
})

/**
 * **라운드63 F1 — `keyOf` 의 NUL 접합이 다른 엔드포인트와 겹친다.**
 *
 * `trust-store.ts` 의 주석은 이렇게 적었다:
 *
 * > 구분자가 NUL 인 이유: `hostId` 와 `hostname` 둘 다 NUL 을 가질 수 없으므로
 * > 접합 모호성이 없다.
 *
 * **그 전제를 집행하는 곳이 없었다** — `HostSchema` 의 `id`·`hostname` 은
 * `z.string().min(1)` 뿐이었다. 그래서 `(id:'a', hostname:'b\0c')` 로 등록한 키가
 * `(id:'a\0b', hostname:'c')` **다른 엔드포인트의 조회에 그대로 잡혔다.**
 *
 * 불변조건 2 는 "미등록/불일치 = 하드 실패" 다. 이것은 **미등록이 등록으로 보이는** 자리다.
 *
 * 주석이 주장하는 성질은 **주석이 있는 자리에서 참이어야 한다** — 그래서 키를 무손실로
 * 바꾼다. 스키마 거부는 그것과 별개로 "위험한 설정은 부팅을 통과하지 않는다"(불변조건 9)다.
 */
describe('라운드63 F1 — 신뢰 저장소 키는 모호하지 않다', () => {
  const KEY_A = Buffer.from([1, 2, 3, 4])

  it('NUL 을 낀 다른 엔드포인트가 서로의 키를 타지 않는다', () => {
    const s = createMemoryTrustStore()
    s.put('local', {
      hostId: 'a',
      hostname: 'b\u0000c',
      port: 22,
      keyType: 'ssh-ed25519',
      keyBlobBase64: KEY_A.toString('base64'),
      addedAt: '2026-09-12T00:00:00.000Z',
      addedBy: 'test',
    })

    // 접합하면 둘 다 `a\0b\0c\0 22` 다 — 무손실 키라면 갈려야 한다.
    expect(
      s.get('local', 'a\u0000b', 'c', 22),
      '다른 엔드포인트가 남의 신뢰를 탔다 — 미등록이 등록으로 보인다',
    ).toBeUndefined()
    // 오탐 가드: 등록한 그 엔드포인트는 여전히 찾힌다.
    expect(s.get('local', 'a', 'b\u0000c', 22)).toBeDefined()
  })
})

/**
 * **B-130 F3 — 저장소 키잉이 설정·터널과 다른 술어를 쓴다 (라운드81).**
 *
 * `sameHostId`(설정·터널)는 NFC 정준 동치로 보는데 `keyOf` 는 **원시 바이트**였다.
 * 실측: NFD 로 등록한 `café` 를 NFC 로 조회하면 **미등록**이고, 그러면 운영자는 지문
 * 대조가 아니라 `trust add` 를 한다 — **재-TOFU 유도**이고 불변조건 2 에 닿는다.
 * `trust list` 에는 **보이는데** 조회만 안 되므로 운영자가 원인을 알기도 어렵다.
 *
 * ⚠ **정규화를 여기 복사하면 안 된다.** `resolver-singleton.test.ts` 의 C1 가드가
 * `normalize('NF…')` 를 **해석기와 설정 게이트에만** 허용한다 — 복사하면 그 가드가
 * 픽스를 거절한다. 그래서 `schema.ts` 의 술어를 **호출**한다(라운드81 A4).
 *
 * ⚠ **NFC 만이다. NFKC 는 금지**(같은 가드) — 전각·합자가 접히면 C1 이 부활한다.
 */
describe('B-130 F3 — hostId 키잉은 설정과 같은 술어를 쓴다', () => {
  const NFC_ID = 'caf\u00e9'
  const NFD_ID = 'cafe\u0301'
  const KEY_X = Buffer.from([9, 9, 9, 1])
  const KEY_Y = Buffer.from([9, 9, 9, 2])

  const entry = (hostId: string, blob: Buffer): TrustEntry => ({
    hostId,
    hostname: 'h.example',
    port: 22,
    keyType: 'ssh-ed25519',
    keyBlobBase64: blob.toString('base64'),
    addedAt: '2026-09-16T00:00:00.000Z',
    addedBy: 'test',
  })

  it('전제: 두 표기는 바이트가 다르고 설정은 같다고 본다', () => {
    expect(NFC_ID).not.toBe(NFD_ID)
    expect(sameHostId(NFC_ID, NFD_ID), '전제가 깨졌다 — 설정 술어가 바뀌었다').toBe(true)
  })

  /** **메모리·파일 둘 다 건다** — 한쪽만 고치는 mutant 가 살아남는다(라운드81 A4). */
  const both = (): [string, () => HostKeyStore][] => [
    ['memory', () => createMemoryTrustStore()],
    ['file', () => createFileTrustStore(fs.mkdtempSync(path.join(os.tmpdir(), 'sentinel-nfc-')))],
  ]

  for (const [kind, make] of both()) {
    it(`${kind}: NFD 로 등록한 것을 NFC 로 찾는다`, () => {
      const s = make()
      s.put('local', entry(NFD_ID, KEY_X))
      expect(
        s.get('local', NFC_ID, 'h.example', 22),
        '미등록으로 보인다 — 운영자가 trust add 를 하게 된다 (재-TOFU)',
      ).toBeDefined()
    })

    it(`${kind}: 반대 방향도 같다 (NFC 등록 → NFD 조회)`, () => {
      const s = make()
      s.put('local', entry(NFC_ID, KEY_X))
      expect(s.get('local', NFD_ID, 'h.example', 22)).toBeDefined()
    })

    /**
     * **오탐 가드 — NFKC 가 아니다.** 전각은 접히면 안 된다. 접히면 서로 다른 두
     * 호스트가 한 신뢰를 타고, 그것이 레퍼런스 C1 이 무너진 방식이다.
     */
    it(`${kind}: 전각은 접히지 않는다 (NFKC 금지)`, () => {
      const s = make()
      s.put('local', entry('\uff57\uff45\uff42\uff11', KEY_X))
      expect(s.get('local', 'web1', 'h.example', 22)).toBeUndefined()
    })
  }

  /**
   * **같은 키에 다른 blob 둘이면 조용히 고르지 않는다.**
   *
   * 파일을 손으로 고칠 수 있으므로(운영자 가이드가 그것을 문서화한다) NFC 와 NFD 가
   * 한 파일에 공존할 수 있다. 정규화하면 둘이 **같은 슬롯**이 되는데, `get` 은
   * `find` 라 **배열 앞쪽이 이긴다** — 어느 키가 진짜인지 모르는 채 하나를 고르는 것이
   * 불변조건 2 의 정반대다. 던지면 verifier 가 `store-unavailable` 로 fail-closed 한다.
   */
  it('같은 정규화 키에 blob 이 다른 둘이면 조용히 고르지 않는다', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sentinel-nfc-dup-'))
    const s = createFileTrustStore(dir)
    // 손편집을 흉내낸다 — put 두 번은 정규화 뒤 덮어쓰기라 공존을 못 만든다.
    fs.writeFileSync(
      path.join(dir, 'local.json'),
      JSON.stringify([entry(NFD_ID, KEY_X), entry(NFC_ID, KEY_Y)]),
      'utf8',
    )
    expect(() => s.get('local', NFC_ID, 'h.example', 22)).toThrow(SentinelError)
  })

  it('같은 정규화 키라도 blob 이 같으면 문제가 아니다 (오탐 가드)', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sentinel-nfc-same-'))
    const s = createFileTrustStore(dir)
    fs.writeFileSync(
      path.join(dir, 'local.json'),
      JSON.stringify([entry(NFD_ID, KEY_X), entry(NFC_ID, KEY_X)]),
      'utf8',
    )
    expect(s.get('local', NFC_ID, 'h.example', 22)).toBeDefined()
  })
})
