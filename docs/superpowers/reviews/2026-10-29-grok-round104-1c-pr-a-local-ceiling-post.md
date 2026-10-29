# 라운드104 — 1-C PR A 사후: 경주와 링크 아래의 로컬 천장 (1축)

- **날짜**: 2026-10-29
- **축**: 단 하나 — **"착지한 로컬 천장(`transfer/local.ts`)이 승인 accept 에도, 미리 깔린 링크와 경주 둘 다에 닫히는가 —
  업로드의 정체 규칙 · 다운로드의 생성 뒤 스캔 · 없는 키 자리 검사 · 찾은 항목 제거 가드 · Windows 정션 · 8.3 · 대소문자"**
- **대상**: 브랜치 `1c-transfer-a` 커밋 `17eecb1` — `packages/core/src/transfer/local.ts`(776줄) · `transfer/paths.ts`(182) ·
  `transfer/win32-names.ts`(34) · 시험 `packages/core/test/transfer-local.test.ts`(1288) · `test/helpers/fake-local-fs.ts`(399) ·
  [전송 설계](../specs/2026-10-29-slice1c-transfer-design.md) §3-2 · §3-4 · §4-4 · §4-5 · 백로그 B-162
- **수단**: `grok_build_delegate` · `sandbox: read-only` · 새 세션 `44d5601f-08e8-41f4-ac29-cd0a8cc0c61b` · Windows 호스트
- **기준선**: 라운드102(설계 사전 — 로컬 경로와 천장)는 설계 문장을 공격했다. 이 라운드는 그 설계가 코드로 착지한 뒤의
  사후 라운드다. 착지 전 다섯 번의 검토(태스크 셋 · 브랜치 · 마무리 재검토)가 찾은 것은 반영됐고 남은 것은 B-162 에 있다.

## 판정

> `VERDICT: local ceiling holds = YES; must-fix = none`

**첫 위임은 900초 타임아웃** — [B-86] 처방대로 같은 세션을 이어 "보고만" 회수했다(1턴 · 새 도구 호출 없음). 라운드103 과
연속 두 번이다 — 읽을 범위를 local.ts 와 술어 둘로 좁히고 시간 예산(13분)과 "프로브 최대 넷" 을 적었는데도 프로브 실행이
시간을 먹었다. Grok 은 호스트에서 프로브 둘을 돌렸다고 보고했다(파일은 Grok 의 임시 디렉터리 · 저장소 변경 0). **아래
HELD 의 실측 값은 Grok 의 출력이고 저자가 다시 재지 않았다** — 다만 같은 성질마다 저장소 안의 시험이 따로 잠근다.

## 무너지지 않은 것 (HELD — Grok, 이 호스트 · node v22.18.0)

- **업로드 정체** — `fstat` 의 bigint `(dev, ino)` 를 `nlink === 1n` 과 설정 트리 전체 걷기 · 모든 `identityFile` 뒤에 본다.
  프로브 `lstat===fstat: true (371500472:2814749769597894)`. 시험은 `open` 을 중첩 `state/audit/archive/y` 와 바깥 키로 바꿔
  치우고 `PATH_PROTECTED` · read 0 을 단언한다.
- **하드 링크** — `hardlink-nlink: 2` · `wx-hardlink-name: ERR EEXIST`. 업로드는 읽기 전에 `TRANSFER_SOURCE_INVALID`.
- **정션** — `wx-through-junction-exists-in-cfg: true` · `wx-junction-ino-match: true` · `wx-via-junction-existing: ERR EEXIST` ·
  정션의 `lstat` 은 링크(디렉터리 아님). 생성 뒤 걷기가 그 inode 를 보고, 시험은 정체 · 종류 · 크기 `0n` 이 다 맞을 때만
  `rmdir`/`unlink` 한다(write 0).
- **8.3 짧은 이름** — 링크 수 1 · 같은 inode 라 하드 링크 판정은 못 보지만 `realpathSync.native` 가 긴 이름으로 푼다:
  `CONFIG~1.JSO` → `config.json`(`file83-ino: true nlink=1`) · `MYSENT~1` → `MySentinelConfigDir`. 접힌 경로 판정이 긴 이름을
  본다. 없는 키를 `SSH~1/id_ed25519` 로 비켜 가는 경우는 시험이 잠근다(`.native` 를 JS 로 바꾼 mutant 가 이 호스트에서 죽는다).
- **대소문자** — `CONFIG.JSON` → `config.json`, 같은 inode. 키 자리는 양쪽을 접는다(win32 · posix 시험).
- **끝 점 · 끝 공백** — `realpath` · 읽기 · `lstat` 가 전부 `ENOENT`. 모델의 조각은 점·공백으로 끝날 수 없다.
- **없는 키 자리** — 어휘 경로와 가장 가까운 조상 기준 경로를 만들기 전에 고정하고 `wx` 뒤에 `lstat` 한다 →
  `PATH_PROTECTED` · write 0 · 빈 파일만 남고 `unlink` 없음. 모호 · 비어 있지 않음 · 종류 다름 · 정체 다름은 지우지 않는다.
- **메시지** — 고정 문장 + errno 분류뿐. 경로는 `detail.localLeft` 로만 나간다(모델 응답에는 `detail` 이 없다).
- **Windows 파일 심볼릭 링크** — 돌리지 않았다(권한 없이 `EPERM`). 이 호스트에서 만든 재분석 지점은 정션뿐이다.

## B-162 에서 닫을 수 있는 것 — 닫았다

> Grok: "Dangling `identityFile` symlink: if `lstat` succeeds and `realpath` fails with only `ENOENT` or `ENOTDIR`, refuse
> `PATH_PROTECTED` instead of treating that path as a missing key whose target may be created. Pure Node, no `readlink`."

마무리 재검토가 **같은 자리를 경주 없이** 열려 있다고 보였다 — 계획 통과 → `wx` 가 링크 과녁 자리에 만든다 → 생성 뒤
`lstat` 은 링크 자신을 본다 → `resolveAuth` 가 링크를 따라 그 파일을 읽는다. GOVERNANCE §2-2 의 "모든 identityFile … 경주에도
닫힌다" 가 그 자리에서 거짓이었다.

- **판정**: 끊어진 키 링크(이름은 링크 · `realpath` 가 `ENOENT`/`ENOTDIR`)가 하나라도 있으면 **다운로드만** 거부한다 —
  계획 단계(승인 전)와 `wx` 직전 둘 다. 업로드는 아무것도 만들지 않으므로 그대로다. `lstat` 으로 이름을 볼 수조차 없는 키도
  같은 거부다(구현자 확장 · 수용 — ENOENT/ENOTDIR 밖은 닫힌 쪽이라는 같은 원칙). → `ba763a3`
- **증거**: 고치기 전 커밋의 소스에 지금 시험을 대면 `18 failed`(이 자리 3 + 아래 win32 문자 15 — 재검토가 따로 재현).
  mutant 일곱(검사 제거 · 계획 쪽만 · 쓰기 쪽만 · 업로드까지 넓힘 · 링크 판정 뒤집기 · 과잉 · errno)이 전부 죽는다.
  리눅스 node:22 컨테이너에서도 초록이라고 구현자가 보고했다(재검토는 이 Windows 호스트에서만 다시 돌렸다). Windows 의
  정션-파일은 읽기가 통하지 않아(`ENOENT`) 그쪽 거부는 보수적이다.
- 같은 커밋이 win32 루트의 NTFS 금지 문자(`? * < > | "`)를 부팅에서 거부한다 — 마무리 구현자 실측: 부팅은 통과하고 모든
  전송이 `CONFIG_INVALID` 였다(죽은 설정 · 불변조건 9). 판정은 같은 잎 술어(`win32-names.ts`) 하나다.
- 이 수정 뒤 GOVERNANCE §2-2 · 설계 §4-5 의 문장은 쓰인 그대로 참이다 — 고치지 않았다(소유자 결정의 뜻을 바꾸지 않는다).

## 이 라운드 앞에서 고친 것 (요약 — 근거는 커밋 메시지와 B-162)

태스크 검토 셋 · 브랜치 검토 · 마무리 재검토가 찾은 것:

- **찾은 항목을 정체만으로 지웠다**(브랜치 검토 C1 · CRITICAL) — inode 번호를 0 으로 주는 마운트를 흉내 내자 다운로드 한 번이
  `state/audit/local.jsonl` 을 지웠고 "다른 이름을 고르라" 를 따른 재시도 여섯 번이 설정 트리를 통째로 지웠다 → 정체 · 종류 ·
  크기 0 · 모호하지 않음이 다 맞을 때만 지운다(`e1d743e`).
- **없는 키 자리의 경주**(I1) — 실 fs 로 재현됐다 → `wx` 뒤 키 자리를 `lstat` 한다.
- **`.native` 가 모델의 8.3 별칭을 막는 유일한 장치인데 고정되지 않았다**(I2) → win32 시험.
- POSIX 에서 FIFO 를 올리면 서버가 멈췄다(Task 3 검토) → 열기 전 `lstat` · POSIX 읽기 열기 `O_NONBLOCK`.
- macOS 에서 없는 키를 대소문자로 심을 수 있었다 → 키 자리는 모든 플랫폼에서 접는다.
- 고립 서로게이트(로컬 조각 · 루트) · win32 에서 영원히 안 풀리는 루트 조각 · 장치 이름 행 · posix 동치표 · 업로드 버퍼가 공유 풀의
  조각이던 것 · `identityFile` errno.

## 남은 것

[B-162] 의 나머지 줄 — macOS NFC/NFD · `(dev, ino)` 고유성 전제 · 대소문자를 가르는 NTFS 디렉터리의 루트 접기 · 긴 원격 루트 ·
로컬 존재 오라클 · `toLowerCase` 의 한계 · 두 번에 나눠 말하는 부팅 · 조상을 다시 쓸 수 있는 자의 은폐 · `identityFile` 의 `..`
어휘 접기. 소유는 전송 계획의 문서·착지 정리 태스크다 — 거기서 소유자 질문이 되거나 선언된다.

## 저자 실수

- **타임아웃을 두 번 연속 냈다**(라운드103 · 104). 범위를 줄였지만 Grok 이 프로브를 실행하는 데 시간을 다 썼다. 다음 사후
  라운드는 처음부터 "프로브 둘 · 보고 먼저" 로 적는다.
