/**
 * 누가 요청했는가. 슬라이스 1 은 로컬 단일 principal 뿐이지만,
 * resolve·vet·approve·audit 이 처음부터 이것을 인자로 받는다.
 * 원격 전송 도입 시 Principal 은 전송 인증 결과에서만 만들어진다 — 툴 인자로 받지 않는다.
 */
export type Principal = {
  readonly tenantId: string
  readonly id: string
  readonly source: 'stdio-local'
}

export function localPrincipal(tenantId: string): Principal {
  return { tenantId, id: 'local', source: 'stdio-local' }
}
