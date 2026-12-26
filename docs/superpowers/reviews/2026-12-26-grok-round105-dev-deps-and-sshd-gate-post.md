# 라운드105 — 개발 의존 상향과 sshd 이미지 검사 완화가 관문을 조용히 초록으로 만드는가 (1축 · 구현 후)

- **날짜**: 2026-12-26
- **축**: 단 하나 — **"이 변경 뒤에, 전에는 빨갛던 것이 초록이 되는 자리가 있는가"**
- **대상**: PR #125 의 커밋 둘
  - `package-lock.json` — vite 8.3.4 → 8.3.7 · cross-spawn 7.0.6 → 7.1.2 · typescript-eslint 8.67.0 → 8.75.0
  - `test/docker/Dockerfile.sshd` — 실효값 검사 `grep -qx` → `grep -qix`
- **수단**: `grok_build_delegate` · `sandbox: read-only` · 세션 `ee8220bc-a7dd-449c-a395-3dc3a48cddbd`
  · 옛 lockfile 과 새 lockfile 로 각각 설치한 두 트리를 나란히 대조
- **왜 보는가**: 런타임 의존은 그대로지만 린트는 불변조건 10(stdout 청정)과 부동 프로미스의 집행자이고,
  Dockerfile 검사는 터널 왕복 시험의 전제를 지킨다. **집행자가 바뀌면 초록의 뜻이 바뀐다.**

## 판정

> `VERDICT: safe to merge — YES`

LOW 하나. 이 저장소에는 닿지 않는다.

## R1 · 숫자 enum 단언에 `no-unnecessary-type-assertion` 이 더는 울지 않는다 · LOW · conf 88 — **재현됨**

typescript-eslint 8.72.2 의 #13104 가 "숫자 → enum 단언" 의 오탐을 고치면서 **반대 방향**(`c as number`,
정말로 불필요한 단언)까지 함께 면제했다. 같은 파일을 두 트리에서 린트했다(호스트 · Windows):

    5행  export const n = c as number            (c: 숫자 enum)
    6행  export const v = values[+str as Color]
    8행  export const k = m as number            (m: number)
    10행 later()                                 (부동 프로미스)

    old  5 · 6 · 8 no-unnecessary-type-assertion · 10 no-floating-promises
    new          8 no-unnecessary-type-assertion · 10 no-floating-promises

**조치 없음.** 군더더기를 짚는 규칙이지 안전 규칙이 아니고, 저장소에 `enum` 선언이 하나도 없다(`git grep`).
고칠 자리는 상류다. 할 일이 없으므로 백로그에 올리지 않는다.

## 무너지지 않은 것

Grok 이 두 트리에서 확인한 것(첫 줄은 실행, 나머지는 소스 대조):

- `no-floating-promises` · `no-misused-promises` · `no-explicit-any` · `no-unsafe-return` · `no-unsafe-assignment` ·
  `no-unsafe-member-access` 는 같은 나쁜 입력에 같은 등급으로 운다.
- 프리셋의 규칙 목록과 등급이 같다. `inferSingleRun.js` 는 바이트까지 같다.
- `no-misused-promises` 의 새 `flagUnions` 는 기본이 `none` 이라 옛 동작 그대로다.
- minimatch 11 은 `allowDefaultProject` 경로에서만 쓰이고 이 설정은 그것을 쓰지 않는다.

Grok 이 「실행 안 함」으로 남겨 저자가 잰 것:

- **`CI=true` 린트** — 위 탐침의 결과가 `CI` 미설정과 같다(두 트리 모두).
- **저장소 전체 린트** — 두 트리 모두 114개 파일 · 메시지 0 · 파일 목록 해시 동일. **조용히 빠진 파일이 없다.**
- **`grep -qix`** — `AllowTcpForwarding no` · `… yes extra` · `#AllowTcpForwarding yes` 를 전부 거부한다.
- **Dockerfile mutant** — `yes` 를 고쳐 쓰지 않고 덧붙이기만 한 죽은 설정은 alpine 3.24(OpenSSH 10.3)와
  3.25(10.6) 양쪽에서 빌드를 멈춘다. 옳은 설정은 양쪽에서 통과한다.

반박한 항목은 없다.
