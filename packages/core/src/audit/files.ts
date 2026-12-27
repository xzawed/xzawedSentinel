import path from 'node:path'

/** 감사 파일의 자리. 쓰는 쪽 · 권한 점검 · 전송의 천장이 같은 식을 쓴다 — 사본이면 하나가 옮겨 갈 때 빈 자리를 지킨다. */
export const auditDirOf = (stateDir: string): string => path.join(stateDir, 'audit')

/** `chain` 은 첫 조각이다. 회전하지 않은 설치에는 그것뿐이다. */
export type AuditFiles = { readonly chain: string; readonly anchor: string; readonly lock: string }

/** `n` 번째 조각. 둘째부터 붙는 `+` 는 `tenantId` 가 쓸 수 없는 글자다 — 다른 테넌트의 파일과 겹치지 않는다. */
export const auditSegmentOf = (dir: string, tenantId: string, n: number): string =>
  path.join(dir, n === 1 ? `${tenantId}.jsonl` : `${tenantId}+${String(n)}.jsonl`)

/** 디렉터리의 이름들 가운데 이 테넌트의 조각 번호, 차례대로. */
export const auditSegmentsIn = (names: readonly string[], tenantId: string): number[] =>
  names
    .flatMap((f) => {
      if (f === `${tenantId}.jsonl`) return [1]
      const n = f.startsWith(`${tenantId}+`) ? /^([1-9]\d*)\.jsonl$/u.exec(f.slice(tenantId.length + 1)) : null
      return n === null || n[1] === '1' ? [] : [Number(n[1])]
    })
    .sort((a, b) => a - b)

export const auditFilesOf = (dir: string, tenantId: string): AuditFiles => ({
  chain: auditSegmentOf(dir, tenantId, 1),
  anchor: path.join(dir, `${tenantId}.anchor.json`),
  lock: path.join(dir, `${tenantId}.lock`),
})
