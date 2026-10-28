import { describe, expect, it } from 'vitest'
import {
  createMemoryTrustStore,
  parseConfig,
  sha256Fingerprint,
  type HarvestedKey,
} from '@sentinel-ssh/core'
import { trustCommand, type TrustIo } from '../src/trust-cli.js'

const RAW_CFG = {
  tenantId: 'local',
  hosts: [
    { id: 'web1', hostname: '10.0.0.11', user: 'deploy', auth: { kind: 'agent' } },
    { id: 'db1', hostname: '10.0.0.12', port: 2222, user: 'deploy', auth: { kind: 'agent' } },
  ],
  policy: { autoAllow: [{ argv0: 'df', args: [{ arg: '-h' }] }] },
}

const KEY: HarvestedKey = {
  keyType: 'ssh-ed25519',
  fingerprint: 'SHA256:AAAAlaterAAAA',
  keyBlobBase64: Buffer.from('KEY-ONE').toString('base64'),
}
const OTHER: HarvestedKey = {
  keyType: 'ssh-ed25519',
  fingerprint: 'SHA256:BBBBotherBBBB',
  keyBlobBase64: Buffer.from('KEY-TWO').toString('base64'),
}
/** 키 **타입**까지 다른 제시 — 교체 화면에서 타입이 바뀐 것이 보여야 한다. */
const RSA: HarvestedKey = {
  keyType: 'ssh-rsa',
  fingerprint: 'SHA256:CCCCrsaCCCCC',
  keyBlobBase64: Buffer.from('KEY-RSA').toString('base64'),
}

const setup = (over: { tty?: boolean; answer?: string; key?: HarvestedKey } = {}) => {
  const errs: string[] = []
  const outs: string[] = []
  /**
   * 사람이 답하는 **그 순간**의 화면. 실행이 끝난 뒤의 stderr 전체에는 등록 뒤에 찍힌
   * 줄(「등록했다: … 지문」)이 섞여, 확인 화면에 없던 지문도 있었던 것처럼 보인다.
   */
  const screens: string[] = []
  const store = createMemoryTrustStore()
  const io: TrustIo = {
    isTty: () => over.tty ?? true,
    readLine: () => {
      screens.push(errs.join(''))
      return Promise.resolve(over.answer ?? 'y')
    },
    stderr: (s) => errs.push(s),
    stdout: (s) => outs.push(s),
  }
  const run = (args: readonly string[]) =>
    trustCommand(args, io, {
      config: parseConfig(RAW_CFG),
      store,
      harvest: () => Promise.resolve(over.key ?? KEY),
      now: () => new Date(0),
      addedBy: 'op',
    })
  return { run, store, errs, outs, screens, err: () => errs.join('') }
}

describe('sentinel-ssh trust add (B-89)', () => {
  it('지문·키 타입·hostname:port 를 보여주고 등록한다', async () => {
    const t = setup()
    expect(await t.run(['trust', 'add', 'web1'])).toBe(0)
    expect(t.err()).toContain('10.0.0.11:22')
    expect(t.err()).toContain('ssh-ed25519')
    expect(t.err()).toContain(KEY.fingerprint)
    const saved = t.store.get('local', 'web1', '10.0.0.11', 22)
    expect(saved?.keyBlobBase64).toBe(KEY.keyBlobBase64)
  })

  /**
   * **확인은 y 를 누르는 화면에서 성립한다 (B-148 · 라운드89).** 위 시험은 실행이 끝난
   * 뒤의 stderr 전체를 보는데, 등록 뒤 「등록했다: … 지문」 이 같은 지문을 다시 찍는다 —
   * 확인 화면에서 지문을 지운 mutant 가 이 파일의 시험 16개를 전부 초록으로 지나갔다
   * (실측). 스펙 §6-4: 표시 없이 승인 버튼만 있는 TOFU 는 통제의 착시다.
   */
  it('y 를 누르는 화면에 hostname:port · 키 타입 · 지문이 있다 — 등록 뒤 출력이 아니다', async () => {
    const t = setup()
    expect(await t.run(['trust', 'add', 'web1'])).toBe(0)
    expect(t.screens).toHaveLength(1)
    const [screen = ''] = t.screens
    expect(screen).toContain('10.0.0.11:22')
    expect(screen).toContain(KEY.keyType)
    expect(screen).toContain(KEY.fingerprint)
  })

  it('설정의 port 를 그대로 쓴다 — 22 로 박지 않는다', async () => {
    const t = setup()
    expect(await t.run(['trust', 'add', 'db1'])).toBe(0)
    expect(t.err()).toContain('10.0.0.12:2222')
    expect(t.store.get('local', 'db1', '10.0.0.12', 2222)).toBeDefined()
  })

  /**
   * **TTY 가 아니면 거부한다.** `echo y | sentinel-ssh trust add web1` 이 통하면
   * 사람의 확인이 스크립트로 대체되고, 그것은 **자동 TOFU 와 관측상 같다**
   * (불변조건 2). 확인은 사람이 지문을 **읽었다**는 증거여야 한다.
   */
  it('TTY 가 아니면 등록하지 않는다 — 파이프 입력을 막는다', async () => {
    const t = setup({ tty: false })
    expect(await t.run(['trust', 'add', 'web1'])).toBe(2)
    expect(t.store.list('local')).toEqual([])
    expect(t.err()).toContain('TTY')
  })

  it('y 가 아니면 등록하지 않는다', async () => {
    for (const answer of ['n', '', 'yes-ish', 'Y E S']) {
      const t = setup({ answer })
      expect(await t.run(['trust', 'add', 'web1'])).toBe(1)
      expect(t.store.list('local')).toEqual([])
    }
  })

  it('y 와 Y 는 받는다', async () => {
    for (const answer of ['y', 'Y', 'y\n', ' y ']) {
      const t = setup({ answer })
      expect(await t.run(['trust', 'add', 'web1'])).toBe(0)
      expect(t.store.list('local')).toHaveLength(1)
    }
  })

  it('설정에 없는 호스트는 거부한다', async () => {
    const t = setup()
    expect(await t.run(['trust', 'add', 'nope'])).toBe(2)
    expect(t.store.list('local')).toEqual([])
  })

  describe('이미 등록된 호스트', () => {
    const preload = (t: ReturnType<typeof setup>) => {
      t.store.put('local', {
        hostId: 'web1',
        hostname: '10.0.0.11',
        port: 22,
        keyType: KEY.keyType,
        keyBlobBase64: KEY.keyBlobBase64,
        addedAt: new Date(0).toISOString(),
        addedBy: 'op',
      })
    }

    it('같은 키면 아무것도 바꾸지 않고 성공한다 — 멱등', async () => {
      const t = setup()
      preload(t)
      expect(await t.run(['trust', 'add', 'web1'])).toBe(0)
      expect(t.err()).toContain('이미')
      expect(t.store.list('local')).toHaveLength(1)
    })

    /**
     * **키가 바뀌었는데 --replace 없이 덮어쓰면 그것이 곧 MITM 수용이다.**
     * 두 지문을 나란히 보여주고 명시적 플래그를 요구한다.
     */
    it('키가 다르면 --replace 없이는 거부하고 두 지문을 나란히 보여준다', async () => {
      const t = setup({ key: OTHER })
      preload(t)
      expect(await t.run(['trust', 'add', 'web1'])).toBe(2)
      // 등록된 키의 지문은 **저장된 blob 에서 유도**한다 — 저장소는 지문을 갖지 않고,
      // 해시 정의를 복제하지 않는 것이 맞다. 그래서 픽스처의 가짜 문자열이 아니라
      // 실제 유도값을 기대한다.
      expect(t.err()).toContain(sha256Fingerprint(Buffer.from(KEY.keyBlobBase64, 'base64')))
      expect(t.err()).toContain(OTHER.fingerprint)
      expect(t.err()).toContain('--replace')
      // 값만이 아니라 **어느 쪽이 어느 키인지** — 이 화면이 대조하라고 말하는 화면이다(B-148).
      const lines = t.err().split('\n')
      const registered = sha256Fingerprint(Buffer.from(KEY.keyBlobBase64, 'base64'))
      expect(lines.filter((l) => l.includes(registered))).toEqual([
        expect.stringContaining('등록된 키'),
      ])
      expect(lines.filter((l) => l.includes(OTHER.fingerprint))).toEqual([
        expect.stringContaining('제시된 키'),
      ])
      // 저장소는 그대로다.
      expect(t.store.get('local', 'web1', '10.0.0.11', 22)?.keyBlobBase64).toBe(KEY.keyBlobBase64)
    })

    /**
     * **`--replace` 의 확인 화면도 두 지문을 나란히 둔다 (B-148 · 스펙 §6-4).**
     *
     * 사람이 y 를 누르는 곳은 여기다. 위 거절 화면을 이미 봤다는 가정은 성립하지 않는다 —
     * `--replace` 를 처음부터 붙이면 그 화면은 없다. 초판은 여기서 **제시된 키 하나만**
     * 보였는데, 스펙·운영자 가이드·[B-112] 의 기각 근거 셋이 "`--replace` 가 지문 둘을 한
     * 화면에 보인다" 고 적고 있었다. 값만 있어서도 안 된다 — 어느 쪽이 받아들여질 키인지
     * 사람이 가를 수 있어야 하므로 **이름표와 값이 같은 줄**에 있는지 본다.
     */
    it('--replace 의 확인 화면은 등록된 키와 제시된 키를 각자의 이름표로 나란히 보여준다', async () => {
      const t = setup({ key: RSA })
      preload(t)
      expect(await t.run(['trust', 'add', 'web1', '--replace'])).toBe(0)
      expect(t.screens).toHaveLength(1)
      const lines = (t.screens[0] ?? '').split('\n')
      const lineOf = (s: string) => lines.filter((l) => l.includes(s))
      // 등록된 키의 지문은 저장된 blob 에서 유도한다 — 위 거절 화면 시험과 같은 이유다.
      const registered = sha256Fingerprint(Buffer.from(KEY.keyBlobBase64, 'base64'))
      expect(lineOf(registered)).toHaveLength(1)
      expect(lineOf(registered)[0]).toContain('등록된 키')
      expect(lineOf(registered)[0]).toContain(KEY.keyType)
      expect(lineOf(RSA.fingerprint)).toHaveLength(1)
      expect(lineOf(RSA.fingerprint)[0]).toContain('제시된 키')
      expect(lineOf(RSA.fingerprint)[0]).toContain(RSA.keyType)
    })

    it('--replace 와 y 가 함께 있어야 교체한다', async () => {
      const t = setup({ key: OTHER })
      preload(t)
      expect(await t.run(['trust', 'add', 'web1', '--replace'])).toBe(0)
      expect(t.store.get('local', 'web1', '10.0.0.11', 22)?.keyBlobBase64).toBe(OTHER.keyBlobBase64)
    })

    it('--replace 가 있어도 y 가 없으면 교체하지 않는다', async () => {
      const t = setup({ key: OTHER, answer: 'n' })
      preload(t)
      expect(await t.run(['trust', 'add', 'web1', '--replace'])).toBe(1)
      expect(t.store.get('local', 'web1', '10.0.0.11', 22)?.keyBlobBase64).toBe(KEY.keyBlobBase64)
    })
  })

  /** 불변조건 10 — stdout 은 전송의 것이다. CLI 도 예외가 아니다. */
  it('어떤 경로로도 stdout 에 쓰지 않는다', async () => {
    for (const args of [
      ['trust', 'add', 'web1'],
      ['trust', 'add', 'nope'],
      ['trust', 'list'],
      ['trust'],
    ]) {
      const t = setup()
      await t.run(args)
      expect(t.outs).toEqual([])
    }
  })

  it('trust list 가 등록된 것을 보여준다', async () => {
    const t = setup()
    await t.run(['trust', 'add', 'web1'])
    expect(await t.run(['trust', 'list'])).toBe(0)
    expect(t.err()).toContain('web1')
    expect(t.err()).toContain(KEY.fingerprint)
  })

  it('알 수 없는 서브커맨드는 거절한다', async () => {
    const t = setup()
    expect(await t.run(['trust', 'frobnicate'])).toBe(2)
    expect(await t.run(['trust'])).toBe(2)
  })
})

/**
 * **B-130 F3 — 등록 경로의 호스트 조회도 같은 술어를 쓴다 (라운드81 A3).**
 *
 * 저장소 키잉만 고치면 **여기가 남는다**: 설정이 NFD 이고 운영자가 NFC 로 타이핑하면
 * `h.id === hostId` 가 거짓이라 "설정에 없는 호스트다" 로 막힌다. 저장소는 이제 둘을
 * 같게 보는데 등록 경로만 다르게 보면 **등록이 불가능한 호스트**가 생긴다.
 *
 * ⚠ 여기서도 정규화를 복사하지 않는다 — `sameHostId` 를 **호출**한다(C1 가드).
 */
describe('B-130 F3 — trust add 의 호스트 조회 (라운드81)', () => {
  const NFC_ID = 'caf\u00e9'
  const NFD_ID = 'cafe\u0301'

  const setupNfd = () => {
    const errs: string[] = []
    const store = createMemoryTrustStore()
    const io: TrustIo = {
      isTty: () => true,
      readLine: () => Promise.resolve('y'),
      stderr: (s) => errs.push(s),
      stdout: () => undefined,
    }
    const run = (args: readonly string[]) =>
      trustCommand(args, io, {
        config: parseConfig({
          ...RAW_CFG,
          hosts: [{ id: NFD_ID, hostname: '10.0.0.11', user: 'deploy', auth: { kind: 'agent' } }],
        }),
        store,
        harvest: () => Promise.resolve(KEY),
        now: () => new Date(0),
        addedBy: 'op',
      })
    return { run, store, err: () => errs.join('') }
  }

  it('전제: 두 표기는 바이트가 다르다', () => {
    expect(NFC_ID).not.toBe(NFD_ID)
  })

  it('설정이 NFD 인데 argv 가 NFC 여도 등록된다', async () => {
    const t = setupNfd()
    expect(await t.run(['trust', 'add', NFC_ID]), t.err()).toBe(0)
    expect(t.store.get('local', NFD_ID, '10.0.0.11', 22)).toBeDefined()
  })

  it('오탐 가드: 정준 동치가 아닌 id 는 여전히 거부된다', async () => {
    const t = setupNfd()
    expect(await t.run(['trust', 'add', 'cafe'])).toBe(2)
    expect(t.store.list('local')).toEqual([])
  })
})
