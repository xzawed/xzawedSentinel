import { describe, expect, it } from 'vitest'
import { checkStatePermissions } from '../src/config/permissions.js'

// B-12 / 스펙 §6-3 · §9-8.
// 이 함수는 **순수 판정**이다 — stat 을 부르지 않고 mode 를 받는다. 그래서 실제 파일시스템
// 없이, 그리고 이 테스트가 도는 플랫폼과 무관하게 두 플랫폼의 규칙을 모두 검사할 수 있다.
// (win32 에서만 도는 테스트를 쓰면 CI 가 리눅스일 때 조용히 안 돈다.)

describe('checkStatePermissions — POSIX', () => {
  const posix = (mode: number) =>
    checkStatePermissions('/home/u/.sentinel-ssh/config.json', {
      platform: 'linux',
      home: '/home/u',
      mode,
    })

  it('0600 은 지적하지 않는다', () => {
    expect(posix(0o100600)).toBeUndefined()
  })

  it('group read 가 서 있으면 경고한다', () => {
    expect(posix(0o100640)?.code).toBe('WORLD_READABLE')
  })

  it('other read 가 서 있으면 경고한다', () => {
    expect(posix(0o100604)?.code).toBe('WORLD_READABLE')
  })

  it('group write 만 서 있어도 경고한다', () => {
    expect(posix(0o100620)?.code).toBe('WORLD_READABLE')
  })

  it('실행 비트도 지적한다 — 상태 파일에 실행 권한이 설 이유가 없다', () => {
    expect(posix(0o100601)?.code).toBe('WORLD_READABLE')
  })

  it('경고 메시지에 실제 8진 모드를 담는다', () => {
    expect(posix(0o100644)?.message).toContain('644')
  })

  it('소유자 비트만 다른 것은 지적하지 않는다 (0400 · 0700)', () => {
    expect(posix(0o100400)).toBeUndefined()
    expect(posix(0o100700)).toBeUndefined()
  })

  it('mode 를 모르면 판정하지 않는다 — 추측해서 경고하지 않는다', () => {
    expect(
      checkStatePermissions('/home/u/.sentinel-ssh/config.json', {
        platform: 'linux',
        home: '/home/u',
      }),
    ).toBeUndefined()
  })

  it('POSIX 에서는 홈 밖이어도 mode 만 본다', () => {
    // 홈 밖 배치는 정당한 운영 선택이다(/etc 아래 등). POSIX 는 모드 비트가 진실이다.
    expect(
      checkStatePermissions('/etc/sentinel/config.json', {
        platform: 'linux',
        home: '/home/u',
        mode: 0o100600,
      }),
    ).toBeUndefined()
  })
})

describe('checkStatePermissions — win32 외 플랫폼 (3축 검증 P7)', () => {
  // 테스트가 'linux' 와 'win32' 두 값만 썼다. `platform === 'darwin'` 조기 반환을
  // 넣는 mutant 가 288개를 전부 통과했다 — macOS 에서 느슨한 mode 가 조용히 지나간다.
  // **win32 가 아닌 모든 플랫폼은 POSIX 규칙을 받아야 한다.**
  it.each(['darwin', 'freebsd', 'openbsd', 'aix', 'sunos', 'android'])(
    '%s 에서도 느슨한 mode 를 경고한다',
    (platform) => {
      expect(
        checkStatePermissions('/home/u/.sentinel-ssh/config.json', {
          platform,
          home: '/home/u',
          mode: 0o100644,
        })?.code,
      ).toBe('WORLD_READABLE')
    },
  )

  it.each(['darwin', 'freebsd'])('%s 에서 0600 은 지적하지 않는다', (platform) => {
    expect(
      checkStatePermissions('/home/u/.sentinel-ssh/config.json', {
        platform,
        home: '/home/u',
        mode: 0o100600,
      }),
    ).toBeUndefined()
  })

  it('알 수 없는 플랫폼 문자열도 POSIX 규칙을 받는다 — 조용히 건너뛰지 않는다', () => {
    expect(
      checkStatePermissions('/home/u/x.json', {
        platform: 'some-future-os',
        home: '/home/u',
        mode: 0o100666,
      })?.code,
    ).toBe('WORLD_READABLE')
  })
})

describe('checkStatePermissions — Windows', () => {
  const win = (filePath: string) =>
    checkStatePermissions(filePath, { platform: 'win32', home: 'C:\\Users\\me' })

  it('프로필 아래면 지적하지 않는다', () => {
    expect(win('C:\\Users\\me\\.sentinel-ssh\\config.json')).toBeUndefined()
  })

  it('프로필 밖이면 경고한다', () => {
    expect(win('D:\\shared\\config.json')?.code).toBe('OUTSIDE_HOME')
  })

  it('다른 사용자 프로필도 밖이다', () => {
    expect(win('C:\\Users\\other\\.sentinel-ssh\\config.json')?.code).toBe('OUTSIDE_HOME')
  })

  it('접두사만 같은 형제 디렉터리를 아래로 오인하지 않는다', () => {
    // C:\Users\me2 는 C:\Users\me 아래가 아니다. 문자열 startsWith 로 구현하면 뚫린다.
    expect(win('C:\\Users\\me2\\config.json')?.code).toBe('OUTSIDE_HOME')
  })

  it('.. 로 홈을 빠져나가는 경로를 아래로 보지 않는다', () => {
    expect(win('C:\\Users\\me\\..\\other\\config.json')?.code).toBe('OUTSIDE_HOME')
  })

  /**
   * **`..` 로 시작하는 이름은 부모가 아니다 (라운드95 B152-2).** 상대 경로의 **첫 세그먼트**가
   * `..` 일 때만 홈 밖이다 — `rel.startsWith('..')` 는 홈 아래의 `..tools` 디렉터리를 밖으로
   * 오진했다(부팅에 배선된 뒤 실제로 닿게 된 자리다).
   */
  it('.. 로 시작하는 이름(..tools · ...x)은 홈 아래다 — 부모 세그먼트만 밖이다', () => {
    expect(win('C:\\Users\\me\\..tools\\state\\local.json')).toBeUndefined()
    expect(win('C:\\Users\\me\\...x\\local.json')).toBeUndefined()
    // 오탐 가드의 반대편 — 진짜 부모는 여전히 밖이다.
    expect(win('C:\\Users\\me\\..\\me2\\local.json')?.code).toBe('OUTSIDE_HOME')
  })

  it('mode 가 있어도 Windows 에서는 무시한다 — chmod 가 무의미하다', () => {
    expect(
      checkStatePermissions('C:\\Users\\me\\.sentinel-ssh\\config.json', {
        platform: 'win32',
        home: 'C:\\Users\\me',
        mode: 0o100777,
      }),
    ).toBeUndefined()
  })

  it('경고는 ACL 을 강제하지 않는다는 사실을 알린다 (종료가 아니라 경고다)', () => {
    expect(win('D:\\shared\\config.json')?.message).toContain('ACL')
  })
})
