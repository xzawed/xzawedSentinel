import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

/**
 * 저장소 위생 메타테스트 — **원시 NUL 바이트를 소스에 두지 않는다.**
 *
 * 왜 테스트로 강제하는가. `git` 은 blob 앞 8000바이트에서 NUL 을 보면 그 파일을
 * 바이너리로 판정하고 diff 를 렌더하지 않는다(`git show --numstat` 이 `-  -`). GNU grep
 * 도 `Binary file … matches` 만 찍고 매칭 줄을 숨긴다. 즉 NUL 이 한 바이트라도 들어간
 * 파일은 **적대적 디프 검토(GOVERNANCE §7)와 grep 게이트 양쪽의 사각지대**가 된다.
 *
 * 실제로 그렇게 됐다: 커밋 914b110 의 `packages/core/test/config.test.ts` 는 부팅 게이트
 * `pathUnderIssue` 를 잠그는 테스트 파일인데, 150행에 리터럴 NUL 이 들어가 그 커밋의
 * 디프가 통째로 보이지 않았다(교차검증 HID-3). 같은 파일 154행은 같은 목적을
 * `'\uD800'` 이스케이프로 쓰고 있었다 — 표기가 갈렸다는 신호가 파일 안에 이미 있었다.
 *
 * 규칙: NUL 이 필요하면 **백슬래시 + `u0000` 이스케이프로 적는다.** 런타임 문자열은
 * 동일하고 소스는 순수 ASCII 로 남는다. 이 주석이 그 이스케이프를 리터럴로 적지 않는
 * 이유는, 편집 도구가 그것을 실제 NUL 로 접는 일이 실제로 일어나기 때문이다 — 이 테스트를
 * 쓰는 첫 시도가 바로 이 줄에서 스스로 걸렸다.
 *
 * 이 검사는 텍스트 확장자만 본다 — 픽스처 바이너리(`.png` 등)를 금지하지 않는다.
 */

const HERE = path.dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = path.resolve(HERE, '../../..')

const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', 'coverage', '.vitest'])
const TEXT_EXT = new Set(['.ts', '.tsx', '.js', '.mjs', '.cjs', '.json', '.md', '.yml', '.yaml'])

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (SKIP_DIRS.has(name)) continue
    const full = path.join(dir, name)
    if (statSync(full).isDirectory()) walk(full, out)
    else if (TEXT_EXT.has(path.extname(name))) out.push(full)
  }
  return out
}

/** 원시 NUL 을 가진 파일만 남긴다. 입력이 절대 경로면 출력도 절대 경로다. */
function filesWithRawNul(files: readonly string[]): string[] {
  return files.filter((f) => readFileSync(f).includes(0))
}

describe('저장소 위생 — 원시 NUL 바이트', () => {
  const files = walk(REPO_ROOT)

  it('열거가 공허하지 않다', () => {
    // 이 전제가 깨지면 아래 검사는 항상 통과한다 — 초록으로 위장하지 않도록 고정한다.
    expect(files.length).toBeGreaterThan(20)
    expect(files.some((f) => f.endsWith('config.test.ts'))).toBe(true)
    expect(files.some((f) => f.endsWith(path.join('src', 'wire', 'assemble.ts')))).toBe(true)
  })

  it('텍스트 소스에 원시 NUL 바이트가 없다 — git·grep 이 파일을 통째로 숨긴다', () => {
    expect(filesWithRawNul(files).map((f) => path.relative(REPO_ROOT, f))).toEqual([])
  })

  it('탐지기가 실제로 문다 — NUL 을 넣은 파일은 걸린다', () => {
    // 자기 검사: 위 테스트가 "읽기가 조용히 실패해서" 초록인 경우를 배제한다.
    const dir = mkdtempSync(path.join(tmpdir(), 'sentinel-nul-'))
    const probe = path.join(dir, 'probe.ts')
    try {
      writeFileSync(probe, `export const x = 'a${String.fromCharCode(0)}b'\n`)
      expect(filesWithRawNul([probe])).toEqual([probe])
      writeFileSync(probe, "export const x = 'a\\u0000b'\n")
      expect(filesWithRawNul([probe])).toEqual([])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
