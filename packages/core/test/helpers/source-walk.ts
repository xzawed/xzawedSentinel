import { readdirSync, statSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

/**
 * **구조 가드가 같이 쓰는 파일 열거.** `resolver-singleton.test.ts`(C1)와
 * `structure-gates.test.ts`(T4)가 부른다 — 둘에 사본을 두면 한쪽만 범위를 넓히는 날
 * 다른 쪽이 조용히 좁은 채로 남는다. [B-41] 이 정확히 그 꼴이었다(초판은 `packages/core`
 * 만 봤다).
 *
 * **범위 = 워크스페이스 전체다.** 패키지 이름은 손목록이 아니라 디렉터리에서 유도한다 —
 * 새 패키지가 생기면 자동으로 범위에 들어온다.
 */

const HERE = path.dirname(fileURLToPath(import.meta.url))

/** `packages/` — 이 파일은 `packages/core/test/helpers/` 에 산다. */
export const PACKAGES = path.resolve(HERE, '../../..')

/** 워크스페이스의 패키지 이름 전부. */
export const PACKAGE_NAMES = readdirSync(PACKAGES).filter((n) =>
  statSync(path.join(PACKAGES, n)).isDirectory(),
)

/**
 * **tsc 가 컴파일하는 확장자 전부** — `.ts` 만 보면 `.mts`·`.cts`·`.tsx` 파일 하나로 모든 구조 가드가
 * 눈먼다(라운드99 G4 실측: `include: ["src"]` 의 tsconfig 는 넷을 다 컴파일하는데 초판 열거는 `.ts` 만 셌다).
 */
export const TS_SOURCE = /\.(?:ts|tsx|mts|cts)$/

export function tsFilesUnder(dir: string): string[] {
  const out: string[] = []
  for (const entry of readdirSync(dir)) {
    const full = path.join(dir, entry)
    if (statSync(full).isDirectory()) out.push(...tsFilesUnder(full))
    else if (TS_SOURCE.test(entry)) out.push(full)
  }
  return out
}

/**
 * 패키지마다 `src`(또는 `test`) 아래 `.ts` 전부를 `<pkg>/<sub>/<...>` 상대경로로 준다.
 * 디렉터리가 없으면 그 패키지는 건너뛴다 — 패키지마다 둘 다 있으리라 가정하지 않는다.
 *
 * `exclude` 는 **금지 패턴을 문자열로 들고 있는 가드 파일 자신**을 빼는 자리다.
 */
export function collect(sub: 'src' | 'test', exclude: readonly string[] = []): { rel: string; full: string }[] {
  const skip = new Set(exclude.map((f) => path.resolve(f)))
  const out: { rel: string; full: string }[] = []
  for (const pkg of PACKAGE_NAMES) {
    const root = path.join(PACKAGES, pkg, sub)
    let isDir = false
    try {
      isDir = statSync(root).isDirectory()
    } catch {
      isDir = false
    }
    if (!isDir) continue
    for (const full of tsFilesUnder(root)) {
      if (skip.has(path.resolve(full))) continue
      out.push({ rel: [pkg, sub, path.relative(root, full).split(path.sep).join('/')].join('/'), full })
    }
  }
  return out
}

/**
 * 주석을 지운다 — 정규식 가드용. 소스는 금지 패턴을 **주석으로 설명**하고, 주석까지 훑으면
 * 그 설명이 위반으로 잡혀 **문서를 잡는 가드는 결국 지워진다.**
 *
 * 문자열 리터럴 안의 `//` 는 구분하지 않는다 — 린트 수준의 마찰이지 파서가 아니다. 파서가
 * 필요한 가드는 `structure-gates.test.ts` 처럼 TypeScript AST 를 쓴다.
 */
export function stripComments(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/\/\/[^\n]*/g, ' ')
}
