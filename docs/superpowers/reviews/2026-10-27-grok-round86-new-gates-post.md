# 라운드86 — 라운드85 가 만든 게이트 셋의 사후 검증 (1축)

- **날짜**: 2026-10-27
- **축**: 단 하나 — **"새 게이트 셋을 전부 초록으로 두는 mutant 가 있는가 · 정당한 입력을 막는가"**
- **대상**: `eslint.config.js` 의 `gitIgnoredGlobs` · `repo-hygiene.test.ts` 의 B-57 블록 ·
  `doc-integrity.test.ts` 6절 툴 집합 동치와 7절 리뷰 파일명 규약
- **수단**: `grok_build_delegate` · `sandbox: read-only` · 세션 `936aafd3-df90-4eaa-bc8b-3aff1b84aed3`
- **기준선**: `npm run check` 1642 passed · 3 skipped · exit 0 (커밋 575874a)

## 판정

> `VERDICT: the new gates are NOT SOUND — G1, G2, G3, G4, T1`

⚠ **첫 위임은 900초 타임아웃으로 죽었다.** 같은 세션을 `resume` 해 "더 읽지도 재지도 말고
지금 보고하라 · 항목당 90 words" 로 요구하니 **1턴에 회수됐다**. 이것이 같은 날 소유자가
정한 [B-86] 재시도 정책의 「시간」 칸이 됐다.

## 결과 — 전건 호스트에서 재현함 (§5)

재현 탐침: 임시 디렉터리 + `new ESLint({ overrideConfigFile: true, overrideConfig: [{ ignores }, { files: ['**/*.ts'] }] }).isPathIgnored(…)`.

### G1 · `[!]` 는 글자가 아니라 부정 클래스다 · HIGH · 재현됨 → 고쳤다

    [!]gen/**    !gen/y.ts true · agen/y.ts true · ]gen/y.ts true     ← 아무 한 글자
    \!gen/**     !gen/y.ts true · agen/y.ts false · ]gen/y.ts false   ← 글자 그대로

저자의 보강 커밋(85fc91d)이 맨 앞 `!` 를 막으려고 `[!]` 로 감쌌는데, 그것이 **추적되는
닮은꼴을 가리는** 새 거짓 초록을 만들었다. 저자의 첫 탐침은 `!gen/y.ts` 의 **양성만**
보고 닮은꼴을 안 봤다. 처리: `!` 는 역슬래시로 적는다. 픽스처에 추적되는 `agen/z.ts`.

### G2 · 리뷰 규약 정규식이 뒤의 `roundN` 을 집는다 · HIGH · 재현됨 → 고쳤다

    2026-10-28-grok-round88-vs-round12-recheck.md   욕심쟁이 12 · 게으름 88
    2026-10-28-grok-round88-round85-followup.md     욕심쟁이 85 · 게으름 88

처리: `(?:[a-z0-9]+-)*?`. 자기 검사에 `…-round77-vs-round12-recheck.md` 를 넣었다.

### G3 · 패턴 앞뒤 공백이 잘린다 · MED · 재현됨 → 고쳤다

    ' keep.ts'     keep.ts true (추적 파일을 가림) · ' keep.ts' false
    '[ ]keep.ts'   keep.ts false · ' keep.ts' true

처리: 패턴 앞뒤 공백을 `[ ]` 로. 픽스처에 앞 공백 파일(전 플랫폼) · 꼬리 공백 파일(POSIX).

### G4 · `**` → `*` 변이가 산다 · MED · **저자 반박 — 동등 변이**

주장(변이가 산다)은 맞지만 결함이 아니다 — 이 ESLint 에서 `nest/*` 는 디렉터리 `nest/a` 와
맞으므로 그 아래까지 가린다:

    nest/*     nest/x.ts true · nest/a/b.ts true
    nest/**    nest/x.ts true · nest/a/b.ts true

두 단계 단언을 더해도 죽지 않는다. 관측상 구별되지 않는 변이는 시험으로 잡을 대상이 아니다.

### T1 · 툴 이름 정규식이 겹따옴표와 숫자 마디를 놓친다 · MED · 재현됨 → 고쳤다

    name: "ssh_exec"                → []                 (선언이 안 읽힌다)
    `ssh_exec_v2` `ssh_list_hosts2` → ssh_exec_v · ssh_list_hosts

처리: 마디 `[a-z][a-z0-9]*` · 선언은 `(['"])…\1`. 자기 검사에 두 줄.

## 반영 — TDD

    RED    3 failed | 73 passed   — T1 · G2 · G3(같은 시험의 G1 단언은 G3 뒤)
    GREEN  76 passed (repo-hygiene + doc-integrity)

## 무너지지 않은 것 (Grok 확인)

- `[#]` · `[*]` · `[?]` · `[(]` 는 글자 그대로다. `{` 는 감싸서 중괄호 전개가 안 된다.
- 같은 날 파일이 여럿이어도 라운드가 다르면 통과한다(85~87 이 2026-10-27).
- `…-multiagent-5axis.md`(하한 이전) · `…-opus-round88-…` 형태 둘 다 규약 정규식과 맞는다.
- 대문자 슬러그는 잠근 집합 `[a-z0-9]` 밖이다 — 의도다. `b146` 같은 숫자 섞인 슬러그는 맞는다.
- 하한 이후 제목은 전부 파일명 번호와 같다 · `ssh_exec_shell` 은 `ssh_exec` 로 읽히지 않는다.
- 위 판정은 순수 JS 라 Windows 에서도 그대로 보인다 — N5c(리눅스 전용)는 재론하지 않았다.

## 저자 반박

- **G4** — 위. 동등 변이.
