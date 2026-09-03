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
  // **동결한다.** `principal.tenantId` 는 인벤토리·정책 엔진의 격리 술어 그 자체다.
  // 만들어 놓고 나중에 바꿀 수 있으면, resolve 를 통과한 principal 로 evaluate 를
  // 다른 테넌트로 치는 창이 열린다 — `readonly` 는 런타임에 아무것도 막지 않는다.
  return Object.freeze({ tenantId, id: 'local', source: 'stdio-local' })
}
