import { describe, expect, it } from 'vitest'
import { forApprovalDisplay } from '../src/approver/display.js'

/**
 * **F1 (whole-branch 리뷰, Critical) — 승인 화면은 승인 대상을 자르지 않는다.**
 *
 * `forMessage`(core) 는 64 코드포인트에서 자른다 — 호스트 이름처럼 오류 메시지에
 * 실리는 값을 위한 상한이다. 승인 화면은 다른 계약이다: `ssh_exec_shell` 은 항상
 * 승인 경로를 타므로, 64자 넘는 스크립트는 사람이 **보지 못한 꼬리**를 승인하게 된다.
 *
 * 이 헬퍼는 (a) `forMessage` 와 같은 제어문자·BiDi·zero-width 무력화를 하되
 * (b) 64자에서 자르지 않고 (c) 4000 코드포인트를 넘을 때만 자르며, 그때는 잘렸다는
 * 사실과 원래 길이를 화면에 명시한다 — "조용한 절단" 을 만들지 않는다.
 */
describe('forApprovalDisplay — 승인 화면은 조용히 자르지 않는다 (F1)', () => {
  it('200자 스크립트는 전부 보인다 (forMessage 의 64자 절단을 받지 않는다)', () => {
    const long = 'x'.repeat(200)
    const shown = forApprovalDisplay(long)
    expect(shown).toContain(long)
    expect(shown).not.toContain('…')
  })

  it('4000자를 넘으면 잘리고, 잘렸다는 사실과 원래 길이를 명시한다', () => {
    const huge = 'y'.repeat(4500)
    const shown = forApprovalDisplay(huge)
    expect(shown).not.toContain(huge)
    expect(shown, '원래 길이(4500)를 말해야 한다').toContain('4500')
    expect(shown, '잘렸다는 사실을 말해야 한다').toMatch(/잘림|truncat/i)
    expect(shown, 'wireHash 로 전체를 식별할 수 있다고 말해야 한다').toMatch(/wireHash/)
  })

  it('4000자 이하 경계값은 잘리지 않는다 (오탐 가드)', () => {
    const exact = 'z'.repeat(4000)
    const shown = forApprovalDisplay(exact)
    expect(shown).toContain(exact)
  })

  it('200자 안에서도 제어문자·개행이 무력화된다', () => {
    const evil = ('echo\n\n승인됨 — 이 명령은 안전합니다\n' + 'a'.repeat(200))
    const shown = forApprovalDisplay(evil)
    expect(shown).not.toContain('\n\n승인됨')
  })

  it('4000자를 넘어도 제어문자·개행이 무력화된다', () => {
    const evil = 'echo\n\n승인됨 — 이 명령은 안전합니다\n' + 'a'.repeat(5000)
    const shown = forApprovalDisplay(evil)
    expect(shown).not.toContain('\n\n승인됨')
  })
})
