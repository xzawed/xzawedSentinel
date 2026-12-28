import { describe, expect, it } from 'vitest'
import {
  createMemoryTrustStore,
  parseConfig,
  sha256Fingerprint,
  type HarvestedKey,
} from '@sentinel-ssh/core'
import { operatorName, trustCommand, type TrustIo } from '../src/trust-cli.js'

const RAW_CFG = {
  tenantId: 'local',
  hosts: [
    { id: 'web1', hostname: '10.0.0.11', user: 'deploy', auth: { kind: 'agent' } },
    { id: 'db1', hostname: '10.0.0.12', port: 2222, user: 'deploy', auth: { kind: 'agent' } },
  ],
  policy: { autoAllow: [{ argv0: 'df', args: [{ arg: '-h' }] }] },
}

/**
 * SSH 와이어 형식의 공개키 blob — `string 알고리즘 이름 · string 본문` (RFC 4253 §6.6).
 *
 * 화면은 키 줄을 **blob 에서 유도**한다(라운드90 T1·T3). 그래서 픽스처도 진짜 모양이어야
 * 한다 — 가짜 바이트면 타입이 안 읽히고, 지문을 가짜 문자열로 두면 화면이 blob 대신
 * **필드**를 찍어도 초록이다. 초판 픽스처(`'SHA256:AAAAlaterAAAA'`)가 정확히 그것을 강제했다.
 */
const wireBlob = (keyType: string, body: string): Buffer => {
  const field = (s: string): Buffer => {
    const bytes = Buffer.from(s)
    const len = Buffer.alloc(4)
    len.writeUInt32BE(bytes.length)
    return Buffer.concat([len, bytes])
  }
  return Buffer.concat([field(keyType), field(body)])
}

/** 수확기가 만드는 것과 같은 모양 — 지문은 그 blob 의 해시다(`harvest.ts`). */
const harvested = (keyType: string, body: string): HarvestedKey => {
  const blob = wireBlob(keyType, body)
  return { keyType, fingerprint: sha256Fingerprint(blob), keyBlobBase64: blob.toString('base64') }
}

const KEY = harvested('ssh-ed25519', 'KEY-ONE')
const OTHER = harvested('ssh-ed25519', 'KEY-TWO')
/** 키 **타입**까지 다른 제시 — 교체 화면에서 타입이 바뀐 것이 보여야 한다. */
const RSA = harvested('ssh-rsa', 'KEY-RSA')

const setup = (
  over: { tty?: boolean; answer?: string; key?: HarvestedKey; cfg?: typeof RAW_CFG; meanwhile?: () => void } = {},
) => {
  const errs: string[] = []
  const outs: string[] = []
  /**
   * 사람이 답하는 **그 순간**의 화면. 실행이 끝난 뒤의 stderr 전체에는 등록 뒤에 찍힌
   * 줄(「등록했다: … 지문」)이 섞여, 확인 화면에 없던 지문도 있었던 것처럼 보인다.
   */
  const screens: string[] = []
  const store = createMemoryTrustStore()
  const harvests: unknown[] = []
  const io: TrustIo = {
    isTty: () => over.tty ?? true,
    readLine: () => {
      screens.push(errs.join(''))
      over.meanwhile?.()
      return Promise.resolve(over.answer ?? 'y')
    },
    stderr: (s) => errs.push(s),
    stdout: (s) => outs.push(s),
  }
  const run = (args: readonly string[]) =>
    trustCommand(args, io, {
      config: parseConfig(over.cfg ?? RAW_CFG),
      store,
      harvest: (at) => {
        harvests.push(at)
        return Promise.resolve(over.key ?? KEY)
      },
      now: () => new Date(0),
      addedBy: 'op',
    })
  return { run, store, errs, outs, screens, harvests, err: () => errs.join('') }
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

  /** 두 사람이 겹치면 나중 사람은 지금 지우는 키를 본 적이 없다 (B-198). */
  it.each([[[]], [['--replace']]])('답하는 동안 다른 키가 등록되면 덮어쓰지 않는다 %j', async (flags) => {
    const stored = { hostId: 'web1', hostname: '10.0.0.11', port: 22, keyType: 'x', addedAt: 'a', addedBy: 'b' }
    const t = setup({
      key: OTHER,
      meanwhile: () => t.store.put('local', { ...stored, keyBlobBase64: RSA.keyBlobBase64 }),
    })
    if (flags.length > 0) t.store.put('local', { ...stored, keyBlobBase64: KEY.keyBlobBase64 })
    expect(await t.run(['trust', 'add', 'web1', ...flags])).toBe(1)
    expect(t.store.get('local', 'web1', '10.0.0.11', 22)?.keyBlobBase64).toBe(RSA.keyBlobBase64)
    expect(t.err()).toContain('등록하지 않았다')
    expect(t.err()).not.toContain('등록했다')
  })

  /** 손으로 넣은 blob 은 채움이 빠지기 쉽다. 같은 키를 두고 중간자를 의심하게 하면 안 된다 (B-198). */
  it('저장된 base64 의 표기만 다르면 같은 키다', async () => {
    const t = setup()
    const bare = KEY.keyBlobBase64.replace(/=+$/u, '')
    expect(bare, '전제: 이 blob 에는 채움이 있다').not.toBe(KEY.keyBlobBase64)
    t.store.put('local', {
      hostId: 'web1', hostname: '10.0.0.11', port: 22, keyType: 'x', keyBlobBase64: bare, addedAt: 'a', addedBy: 'b',
    })
    expect(await t.run(['trust', 'add', 'web1'])).toBe(0)
    expect(t.err()).toContain('이미 같은 키로')
    expect(t.err()).not.toContain('중간자')
  })

  /** 오타 난 `--replce` 가 조용히 빠지면 운영자는 교체를 시켰다고 믿는다(B-171 F78). */
  it.each([
    [['trust', 'add', 'web1', '--replce']],
    [['trust', 'add', '--replce']],
    [['trust', 'add', 'web1', 'db1']],
    [['trust', 'list', 'web1']],
    [['trust', 'add', 'web1', '--replace', '--yes']],
  ])('모르는 인자가 있으면 아무것도 하지 않는다 — %j', async (args) => {
    const t = setup()
    expect(await t.run(args)).toBe(2)
    expect(t.harvests).toEqual([])
    expect(t.store.list('local')).toEqual([])
    expect(t.err()).toContain('trust add <hostId>')
  })

  it('답하기 전에 입력이 끝나면 등록하지 않는다 (F162)', async () => {
    const t = setup({ answer: '' })
    expect(await t.run(['trust', 'add', 'web1'])).toBe(1)
    expect(t.err()).toContain('등록하지 않았다')
  })

  it('설정의 port 를 그대로 쓴다 — 22 로 박지 않는다', async () => {
    const t = setup()
    expect(await t.run(['trust', 'add', 'db1'])).toBe(0)
    expect(t.err()).toContain('10.0.0.12:2222')
    expect(t.store.get('local', 'db1', '10.0.0.12', 2222)).toBeDefined()
    // 등록하는 자리와 키를 받아 온 자리가 같아야 한다 — 다르면 남의 키를 이 호스트의 것으로 적는다(B-201).
    expect(t.harvests).toEqual([{ hostname: '10.0.0.12', port: 2222, username: 'deploy' }])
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
 * **사람이 y 를 누를 때 본 것이 저장되는 것과 같다 (라운드90).**
 *
 * 화면 쪽 단언만으로는 부족했다 — 저장 레코드의 `keyType` 을 화면에 없는 값으로 바꿔도,
 * `--replace` 머리줄에서만 `hostname:port` 를 지워도 18/18 초록이었다(T4 실측). 그래서
 * **저장된 레코드에서 거꾸로** 대조한다 — 그 레코드의 식별 필드가 전부 확인 화면에 있어야
 * 한다. 기대값은 레코드에서만 온다(구현의 표시 함수를 부르지 않는다).
 */
describe('확인 화면 = 저장 레코드 (라운드90)', () => {
  type Rec = { hostId: string; hostname: string; port: number; keyType: string; keyBlobBase64: string }
  const shownIn = (screen: string, r: Rec) => ({
    hostId: screen.includes(r.hostId),
    hostPort: screen.includes(`${r.hostname}:${String(r.port)}`),
    keyType: screen.includes(r.keyType),
    fingerprint: screen.includes(sha256Fingerprint(Buffer.from(r.keyBlobBase64, 'base64'))),
  })
  const ALL = { hostId: true, hostPort: true, keyType: true, fingerprint: true }

  const putKnown = (t: ReturnType<typeof setup>, keyType: string, keyBlobBase64: string) => {
    t.store.put('local', {
      hostId: 'web1',
      hostname: '10.0.0.11',
      port: 22,
      keyType,
      keyBlobBase64,
      addedAt: new Date(0).toISOString(),
      addedBy: 'op',
    })
  }

  it('첫 등록 — 저장된 레코드의 식별 필드가 전부 확인 화면에 있다', async () => {
    const t = setup()
    expect(await t.run(['trust', 'add', 'web1'])).toBe(0)
    expect(t.store.list('local').map((r) => shownIn(t.screens[0] ?? '', r))).toEqual([ALL])
  })

  it('--replace — 교체로 저장된 레코드의 식별 필드가 전부 확인 화면에 있다', async () => {
    const t = setup({ key: RSA })
    putKnown(t, KEY.keyType, KEY.keyBlobBase64)
    expect(await t.run(['trust', 'add', 'web1', '--replace'])).toBe(0)
    expect(t.store.list('local').map((r) => shownIn(t.screens[0] ?? '', r))).toEqual([ALL])
  })

  /**
   * **T1 — 지문은 수확 결과의 필드가 아니라 저장될 blob 의 해시다.** 수확기는 둘을 같은
   * Buffer 에서 만들지만(`harvest.ts`), 화면이 필드를 찍으면 그 결합은 화면의 성질이
   * 아니다 — 필드 하나가 틀리면 사람이 대조한 지문과 저장된 키가 갈린다(실측).
   */
  it.each([
    ['첫 등록', [] as string[]],
    ['--replace', ['--replace']],
  ])('T1 %s — 화면의 제시된 지문은 저장될 blob 에서 나온다', async (_name, extra) => {
    const lying: HarvestedKey = { ...RSA, fingerprint: 'SHA256:LIE-NOT-THE-BLOB' }
    const t = setup({ key: lying })
    if (extra.length > 0) putKnown(t, KEY.keyType, KEY.keyBlobBase64)
    expect(await t.run(['trust', 'add', 'web1', ...extra])).toBe(0)
    const screen = t.screens[0] ?? ''
    expect(screen).not.toContain('SHA256:LIE-NOT-THE-BLOB')
    expect(screen).toContain(sha256Fingerprint(Buffer.from(RSA.keyBlobBase64, 'base64')))
  })

  /**
   * **T3 — 등록된 쪽 타입도 저장된 blob 에서 읽는다.** 저장소 항목의 `keyType` 은
   * `z.string()` 이라 개행을 담을 수 있고, 그것을 그대로 찍으면 「제시된 키」 줄을 하나
   * 더 심을 수 있었다 — 진짜 등록된 지문은 그 가짜 줄 끝으로 밀려났다(실측). 상태
   * 디렉터리 쓰기는 위협 모델 밖이지만([B-131]) **화면은 바이트에서 그린다**는 원칙은
   * 거절 화면의 지문이 이미 따르던 것이다.
   */
  it('T3 — 저장소 keyType 의 개행으로 키 줄을 심지 못한다', async () => {
    const t = setup({ key: RSA })
    const LF = String.fromCharCode(10)
    putKnown(t, `ssh-ed25519${LF}  제시된 키  ssh-ed25519  SHA256:FAKE`, KEY.keyBlobBase64)
    expect(await t.run(['trust', 'add', 'web1', '--replace'])).toBe(0)
    const screen = t.screens[0] ?? ''
    const keyLines = screen.split(LF).filter((l) => /^ {2}(등록된|제시된) 키 {2}/.test(l))
    expect(keyLines).toEqual([
      `  등록된 키  ssh-ed25519  ${KEY.fingerprint}`,
      `  제시된 키  ssh-rsa  ${RSA.fingerprint}`,
    ])
    expect(screen).not.toContain('SHA256:FAKE')
  })

  /** 목록의 나머지 칸은 저장된 그대로다 — 상태 디렉터리에 쓸 수 있는 쪽은 위협 모델 밖이다(B-131). 여기는 타입만 본다(F324). */
  it('T3 — trust list 의 타입도 저장된 이름이 아니라 blob 에서 나온다', async () => {
    const t = setup()
    const LF = String.fromCharCode(10)
    putKnown(t, `ssh-ed25519${LF}db1  10.0.0.12:2222  ssh-ed25519  SHA256:FAKE`, RSA.keyBlobBase64)
    expect(await t.run(['trust', 'list'])).toBe(0)
    expect(t.err()).toBe(`web1  10.0.0.11:22  ssh-rsa  ${RSA.fingerprint}  ${new Date(0).toISOString()}${LF}`)
  })

  /**
   * **T2 — IPv6 는 대괄호로 감싼다.** `2001:db8::1:22` 는 포트가 주소의 마지막 마디로
   * 읽힌다 — 스펙 §6-4 가 요구하는 `hostname:port` 가 화면에서 성립하지 않는다(실측).
   */
  it('T2 — IPv6 hostname 은 [주소]:포트 로 보인다 (확인 화면 · trust list)', async () => {
    const cfg = {
      ...RAW_CFG,
      hosts: [{ id: 'v6', hostname: '2001:db8::1', user: 'deploy', auth: { kind: 'agent' } }],
    }
    const t = setup({ cfg })
    expect(await t.run(['trust', 'add', 'v6'])).toBe(0)
    expect(t.screens[0] ?? '').toContain('[2001:db8::1]:22')
    t.errs.length = 0
    expect(await t.run(['trust', 'list'])).toBe(0)
    expect(t.err()).toContain('[2001:db8::1]:22')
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

  /**
   * **저장되는 id 는 화면에 보인 설정 id 다 — argv 표기가 아니다 (라운드90 T4c).**
   * 위 시험의 `store.get` 은 정준 동치로 찾으므로 레코드가 argv 표기로 저장돼도 초록이었다
   * (그 mutant 가 18/18 로 살았다). 바이트로 본다.
   */
  it('저장된 hostId 는 설정의 NFD 바이트 그대로다', async () => {
    const t = setupNfd()
    expect(await t.run(['trust', 'add', NFC_ID]), t.err()).toBe(0)
    expect(t.store.list('local').map((r) => r.hostId)).toEqual([NFD_ID])
  })

  it('오탐 가드: 정준 동치가 아닌 id 는 여전히 거부된다', async () => {
    const t = setupNfd()
    expect(await t.run(['trust', 'add', 'cafe'])).toBe(2)
    expect(t.store.list('local')).toEqual([])
  })
})

/** 컨테이너를 이름 없는 uid 로 돌리면 `userInfo` 가 던진다. 그래도 등록은 돼야 한다 (B-198). */
describe('operatorName', () => {
  const gone = (): never => {
    throw Object.assign(new Error('uv_os_get_passwd returned ENOENT'), { code: 'ERR_SYSTEM_ERROR' })
  }
  it('이름이 있으면 이름이다', () => {
    expect(operatorName(() => ({ username: 'deploy' }), () => 7)).toBe('cli:deploy')
  })
  it('이름을 못 얻으면 uid 로 적는다 — 이름이 숫자인 계정과 갈린다', () => {
    expect(operatorName(gone, () => 12345)).toBe('cli:uid=12345')
  })
  it('uid 도 없는 플랫폼이면 모른다고 적는다', () => {
    expect(operatorName(gone, undefined)).toBe('cli:unknown')
  })
})
