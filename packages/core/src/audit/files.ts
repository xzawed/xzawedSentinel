import path from 'node:path'

/** 감사 파일의 자리. 쓰는 쪽 · 권한 점검 · 전송의 천장이 같은 식을 쓴다 — 사본이면 하나가 옮겨 갈 때 빈 자리를 지킨다. */
export const auditDirOf = (stateDir: string): string => path.join(stateDir, 'audit')

export type AuditFiles = { readonly chain: string; readonly anchor: string; readonly lock: string }

export const auditFilesOf = (dir: string, tenantId: string): AuditFiles => ({
  chain: path.join(dir, `${tenantId}.jsonl`),
  anchor: path.join(dir, `${tenantId}.anchor.json`),
  lock: path.join(dir, `${tenantId}.lock`),
})
