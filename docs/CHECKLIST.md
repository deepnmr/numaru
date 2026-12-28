# 체크리스트 (CHECKLIST)

이 문서는 `scripts/checklist/items.mjs` 에서 만든다(`node scripts/checklist/run.mjs --write-doc`). 손으로 고치지 않는다. 이번 판의 상태는 밑돌 0.1.2에서 실행한 항목별 증거를 기준으로 한다. 이전 판 결과는 통과 수에 넣지 않는다.

- 항목 하나를 다시 확인: `node scripts/checklist/run.mjs <번호>` (전체: `--all`)
- 증거: `$NUMARU_EVIDENCE_DIR/<번호>.txt` (정하지 않으면 `.artifacts/evidence/`). 실행한 명령, 끝남 값, 출력 끝부분이 들어 있다.
- 실제 엔진 시험(e2e)과 실제 모델 시험(live)은 `NUMARU_ENGINE_BIN` 에 엔진 실행 파일 경로가 있어야 한다.
- 그 밖에 필요한 환경 변수: `NUMARU_ENGINE_SRC`(엔진 소스, S7), `NUMARU_ENGINE_TGZ`(엔진 묶음, 설치 시험), `NUMARU_BROWSER_DIR`(시험용 브라우저를 내려받은 폴더, 브라우저 단위·실제 엔진 시험), `NUMARU_LIVE_OPENCODEX_HOME`(실제 모델 시험), `NUMARU_OVERLAP_REFS`(겹침 검사 대조 폴더), 화면 조작의 원격 시험은 `NUMARU_SCREEN_*`. 빠지면 그 검사는 이유를 말하며 실패한다(건너뛰지 않는다).
- 통과는 그 항목의 모든 확인 명령이 0 으로 끝난 것이다. 단위 시험은 시험이 1개 이상 돌고 실패 0, 건너뜀 0 이어야 한다.

합계: 밑돌 0.1.2에서 178개 실행: 통과 177, 실패 1(Y77, 결정 유지), 확인 못 함 0. 전체 241개 중 나머지 63개는 이번 판에서 실행하지 않았다.

## A. 이름과 제품 얼굴

| 번호 | 통과 기준 | 확인 명령 | 상태 |
|---|---|---|---|
| A1 | `nmr --version` 출력이 정확히 `numaru <층 버전> (mitdol <엔진 버전>)` 한 줄이다 | `node scripts/e2e/run.mjs version-line` | PASS |
| A2 | 빈 HOME 에서 한 차례 대화한 뒤 HOME 바로 아래 새로 생긴 항목이 `.numaru` 하나뿐이다(엔진 설치 폴더 제외). 세션 파일이 `.numaru/agent/sessions` 아래에 1개 있다 | `node scripts/e2e/run.mjs config-dir-only` | PASS |
| A3 | numaru 의 소스·지시문·스킬·문서(NOTICE, FEATURES, OMO-KBSI-DIFF, GAPS 제외)에 다른 제품 명령을 실행하라는 문구가 0건이고, 사용자에게 보이는 실행 안내는 모두 `nmr` 로 시작한다 | `node scripts/check-names.mjs` | PASS |
| A4 | 세션을 끝낸 뒤 `nmr --session <번호>` 로 같은 세션이 열린다: 세션 번호가 같고, 세션 파일은 1개이며 두 대화의 질문과 답이 모두 들어 있다 | `node scripts/e2e/run.mjs resume-same-session` | PASS |
| A5 | JSON 출력의 `layer_status` 기록에 product.command=`nmr`, product.displayName=`numaru`, 층 상태 `mounted`(올라감)가 있다 | `node scripts/e2e/run.mjs layer-status` | PASS |
| A6 | numaru 가 등록한 도구·명령·플래그 이름 목록이 `docs/SURFACE.md` 와 한 글자도 다르지 않다 | `node scripts/e2e/run.mjs surface-matches-doc` | PASS |
| A7 | 설정 `disabled` 에 적은 기능은 도구·명령·훅이 하나도 등록되지 않고 나머지는 그대로 동작한다. 모르는 기능 이름은 진단에 나온다 | `bun test --timeout 20000 ./test/core/toggles.test.ts`<br>`node scripts/e2e/run.mjs feature-toggle` | PASS |

## B. 하위 에이전트

| 번호 | 통과 기준 | 확인 명령 | 상태 |
|---|---|---|---|
| B1 | `task` 도구로 하위 에이전트 1개를 불러 그 답 글과 답한 모델 이름을 도구 결과로 받는다 | `bun test --timeout 20000 ./test/delegate/task.test.ts`<br>`node scripts/e2e/run.mjs task-sync` | PASS |
| B2 | 한 번에 6개를 맡기면 동시에 도는 수가 설정 한도(시험값 2)를 한 번도 넘지 않고, 결과 6개가 요청 순서대로 온다 | `bun test --timeout 20000 ./test/delegate/batch.test.ts`<br>`node scripts/e2e/run.mjs task-batch-order` | PASS |
| B3 | 백그라운드로 맡기면 도구가 500ms 안에 작업 번호를 돌려주고, 끝났을 때 세션에 결과 메시지가 정확히 1번 온다 | `bun test --timeout 20000 ./test/delegate/background.test.ts`<br>`node scripts/e2e/run.mjs task-background-once` | PASS |
| B4 | `task_output` 으로 도는 중에는 상태와 지금까지의 글을, 끝난 뒤에는 최종 글을 받는다. 모르는 번호는 오류 결과다 | `bun test --timeout 20000 ./test/delegate/output.test.ts` | PASS |
| B5 | `task_cancel` 뒤 2초 안에 그 작업 상태가 cancelled 가 되고, 취소한 작업의 결과 메시지는 0번 온다 | `bun test --timeout 20000 ./test/delegate/cancel.test.ts`<br>`node scripts/e2e/run.mjs task-cancel` | PASS |
| B6 | `task_send` 로 보낸 글이 도는 하위 에이전트에 전달된다. 끝난 작업에 보내면 오류 결과다 | `bun test --timeout 20000 ./test/delegate/send.test.ts` | PASS |
| B7 | 부모에서 거부(deny)한 도구 호출을 하위 에이전트가 시도하면 거부된다 | `node scripts/e2e/run.mjs child-inherits-deny` | PASS |
| B8 | 묶음 중 하나가 실패해도 나머지 결과가 모두 오고, 실패한 것은 상태 failed 와 오류 문장 원문으로 온다 | `bun test --timeout 20000 ./test/delegate/batch.test.ts` | PASS |
| B9 | 에이전트 정의 파일(묶음 기본, 사용자, 프로젝트)을 읽는다. 같은 이름은 프로젝트 > 사용자 > 기본 순이다. 읽기 전용 에이전트는 write, edit, bash 도구를 받지 않는다. 형식이 틀린 파일은 올리지 않고 진단에 남긴다 | `bun test --timeout 20000 ./test/delegate/agents.test.ts`<br>`node scripts/e2e/run.mjs agent-readonly-tools` | PASS |
| B10 | `isolated` 로 맡기면 새 git worktree 에서 돌고, 결과에 그 경로와 브랜치가 적히며, 부모 작업 폴더의 `git status` 는 비어 있다 | `bun test --timeout 20000 ./test/delegate/worktree.test.ts`<br>`node scripts/e2e/run.mjs task-worktree` | PASS |
| B11 | 하위 에이전트는 기본으로 `task` 도구를 받지 않는다(깊이 1). 모델이 준 경로를 작업 폴더로 그대로 쓰지 않는다 | `bun test --timeout 20000 ./test/delegate/limits.test.ts` | PASS |
| B12 | 지시문의 맡기기 구역에 쓸 수 있는 에이전트와 종류가 이름과 한 줄 설명으로 나온다. 사용자가 더한 에이전트도 나온다 | `bun test --timeout 20000 ./test/delegate/prompt.test.ts` | PASS |
| B13 | 제공자별 한도(시험값 1)를 두면 같은 제공자의 작업은 한 번에 1개만 돌고 다른 제공자의 작업은 함께 돈다 | `bun test --timeout 20000 ./test/delegate/provider-limit.test.ts` | PASS |
| B14 | 작업 시간 한도(설정값)를 넘긴 작업은 취소되고 결과에 시간 초과라고 적힌다. 대기 중과 실행 중의 합이 한도(설정값)를 넘으면 새 작업을 거절한다 | `bun test --timeout 20000 ./test/delegate/limits.test.ts` | PASS |
| B15 | 작업에 이름과 키를 줄 수 있고 이름으로 조회·지시·취소한다. 끝난 작업의 결과는 세션 기록에 남아 세션을 다시 연 뒤에도 `task_output` 으로 읽는다. 다시 열 때 돌던 작업은 interrupted 로 보인다 | `bun test --timeout 20000 ./test/delegate/records.test.ts`<br>`node scripts/e2e/run.mjs task-records-after-resume` | PASS |
| B16 | `task_merge` 가 분리 작업의 결과를 패치로 적용하거나 브랜치로 합친다. 충돌하면 git 의 충돌 문장을 그대로 돌려주고 작업 폴더를 합치기 전 상태로 되돌린다 | `bun test --timeout 20000 ./test/delegate/merge.test.ts` | PASS |
| B17 | `/aside <질문>` 이 본 작업이 도는 중에도 답을 돌려준다. 그 질문과 답은 본 세션 파일에 0줄 더해지고 본 대화의 모델 문맥에 들어가지 않으며, 돌고 있던 차례는 중단되지 않는다. 곁대화는 지금 대화의 최근 글(상한 있음)을 문맥으로 받는다 | `bun test --timeout 20000 ./test/aside/aside.test.ts`<br>`node scripts/e2e/run.mjs aside-does-not-touch-main` | PASS |
| B18 | 곁대화는 도구가 하나도 없는 별도 실행이라 파일 변경과 명령 실행을 할 수 없다(파일을 만들라는 질문 뒤에도 그 파일이 없다). `/aside keep` 을 한 때만 마지막 답이 본 대화로 들어오고, `/aside close` 뒤에는 보관한 답이 0개다 | `bun test --timeout 20000 ./test/aside/keep.test.ts`<br>`node scripts/e2e/run.mjs aside-no-tools` | PASS |

## C. 모델 배정과 대체

| 번호 | 통과 기준 | 확인 명령 | 상태 |
|---|---|---|---|
| C1 | 종류(category)마다 모델 목록을 설정에 적고, 맡길 때 그 종류의 첫 모델로 하위 에이전트가 돈다 | `bun test --timeout 20000 ./test/models/routing.test.ts`<br>`node scripts/e2e/run.mjs category-model` | PASS |
| C2 | 첫 모델이 서버 오류·한도·인증·연결 오류로 실패하면 다음 모델로 다시 맡기고, 결과에 시도한 모델과 이유가 순서대로 적힌다. 모두 실패하면 오류 결과에 전체 시도 목록이 있다 | `bun test --timeout 20000 ./test/models/fallback.test.ts`<br>`node scripts/e2e/run.mjs category-fallback` | PASS |
| C3 | 결과에 요청 모델과 실제 답한 모델이 둘 다 있고 다르면 `fallback: true` 다. 엄격 모드(`strictModel`)에서는 대체 답이 실패(isError)다 | `bun test --timeout 20000 ./test/models/fallback.test.ts` | PASS |
| C4 | `nmr models apply` 가 설정의 주 세션 대체 순서를 엔진 `engine.json` 의 `fallbackModels` 에 적는다(다른 키는 그대로). 주 세션에서 대체가 일어나면 화면 알림 1번과 세션 기록 1개가 남는다 | `bun test --timeout 20000 ./test/models/apply.test.ts ./test/models/notice.test.ts`<br>`node scripts/e2e/run.mjs main-fallback-notice` | PASS |
| C5 | 설정에 등록되지 않은 모델이 있으면 진단이 파일 경로와 키를 짚어 FAIL 로 보고하고, 세션은 죽지 않는다 | `bun test --timeout 20000 ./test/models/validate.test.ts` | PASS |
| C6 | `nmr models sync` 가 `ocx export --client pi --json` 결과를 `models.json` 에 합친다: opencodex 제공자 추가·갱신, 사용자가 적은 다른 제공자는 그대로, 두 번째 실행은 파일을 바꾸지 않음, 파일 권한 0600, 임시 파일 뒤 이름 바꾸기로 쓰기 | `bun test --timeout 20000 ./test/models/sync.test.ts`<br>`node scripts/e2e/run.mjs models-sync-cli` | PASS |
| C7 | `nmr` 을 켤 때 목록이 없거나 설정한 시간보다 오래되면 자동으로 채운다. ocx 가 실패해도 `nmr` 은 켜지고 경고 한 줄을 낸다. 목록이 새것이면 ocx 를 부르지 않는다 | `bun test --timeout 20000 ./test/admin/autosync.test.ts`<br>`node scripts/e2e/run.mjs launch-autosync` | PASS |
| C8 | ocx 가 없으면 조용히 건너뛰고 진단에 안내가 나온다. ocx 출력이 형식에 안 맞으면 `models.json` 을 건드리지 않는다 | `bun test --timeout 20000 ./test/models/sync.test.ts` | PASS |
| C9 | 실제 opencodex 로 `nmr models sync` 를 하면 `nmr --list-models` 에 opencodex 모델이 1개 이상 나온다 | `node scripts/live/run.mjs models-sync-real` | 이번 판 미실행: 실제 모델·웹 별도 확인 필요 |
| C10 | 종류에 덧붙일 지시문을 설정하면 그 종류로 맡긴 하위 에이전트의 지시문에 들어간다 | `bun test --timeout 20000 ./test/delegate/category-instructions.test.ts` | PASS |
| C11 | 세션이 쓸 수 없는 모델(자격 없음, 등록 안 됨)은 부르지 않고 건너뛰며 시도 목록에 `unavailable` 이유로 적힌다. 쓸 수 있는 모델이 하나도 없으면 부르기 전에 오류 결과다 | `bun test --timeout 20000 ./test/models/available.test.ts` | PASS |
| C12 | `nmr models default <제공자/모델>` 이 기본 모델이 없을 때만 엔진 설정에 적는다. 이미 있으면 바꾸지 않고 현재 값을 알린다(`--force` 로만 바꿈) | `bun test --timeout 20000 ./test/admin/models-default.test.ts` | PASS |

## D. 계획·실행·검증과 할 일

| 번호 | 통과 기준 | 확인 명령 | 상태 |
|---|---|---|---|
| D1 | `todo` 도구로 목록 만들기, 더하기, 시작, 끝, 빼기, 보기가 된다. 목록은 세션 기록에 저장되고 세션을 다시 열면 같은 목록이 보인다 | `bun test --timeout 20000 ./test/todo/tool.test.ts`<br>`node scripts/e2e/run.mjs todo-survives-resume` | PASS |
| D2 | 화면 상태 줄에 `끝난 수/전체 수` 와 지금 하는 일이 보인다. 목록이 없으면 상태 줄이 없다 | `bun test --timeout 20000 ./test/todo/view.test.ts` | PASS |
| D3 | 할 일이 남은 채 차례가 끝나면 이어 하라는 메시지를 1번 보낸다. 사용자가 중단한 차례 뒤에는 보내지 않는다. 진전 없이 연속 3번(설정값)을 넘기지 않는다. 설정으로 끌 수 있다 | `bun test --timeout 20000 ./test/todo/continue.test.ts`<br>`node scripts/e2e/run.mjs todo-continuation` | PASS |
| D4 | 계획 파일은 `.numaru/plans/<이름>.md` 이고 목표, 단계, 검증 구역이 있어야 한다. 빠진 구역이 있으면 실행을 거절하고 빠진 구역 이름을 말한다 | `bun test --timeout 20000 ./test/flow/plan.test.ts` | PASS |
| D5 | `/plan` 이 계획 에이전트로 계획 파일을 만들게 하고, `/work <계획>` 이 단계를 할 일 목록에 올리며, `/verify <계획>` 이 읽기 전용 검토 에이전트의 기준별 판정을 장부에 적는다 | `bun test --timeout 20000 ./test/flow/commands.test.ts`<br>`node scripts/e2e/run.mjs plan-work-verify` | PASS |
| D6 | 증거 장부(`.numaru/ledger/<이름>.jsonl`)에 기준별 증거(명령, 끝남 값, 파일)를 적는다. 증거가 0개인 기준은 PASS 로 적을 수 없다(오류 결과) | `bun test --timeout 20000 ./test/flow/ledger.test.ts` | PASS |
| D7 | `/plan` 은 세 단계를 순서대로 남긴다: 탐색 에이전트의 근거 파일, 계획 파일, 검토 에이전트의 판정 1회(계획 파일 경로만 받음). 검토가 거절하면 계획 상태가 `rejected` 이고 `/work` 가 실행을 거절한다 | `bun test --timeout 20000 ./test/flow/stages.test.ts`<br>`node scripts/e2e/run.mjs plan-stages` | PASS |

## E. 목표와 긴 작업

| 번호 | 통과 기준 | 확인 명령 | 상태 |
|---|---|---|---|
| E1 | 목표를 등록·완료·막힘 처리하는 도구가 있다. 진행 중 목표는 1개뿐이다. 막힘에는 이유가 필요하다 | `bun test --timeout 20000 ./test/goal/tool.test.ts` | PASS |
| E2 | 목표가 진행 중이고 기다릴 것(도는 작업, 감시)이 없으면 차례가 끝날 때 이어 가라는 메시지를 보낸다. 기다릴 것이 있으면 보내지 않는다. 도구를 한 번도 안 쓴 차례가 연속 3번이면 멈추고 알린다 | `bun test --timeout 20000 ./test/goal/continue.test.ts`<br>`node scripts/e2e/run.mjs goal-continues` | PASS |
| E3 | 프로세스를 강제로 죽이고 `nmr --session <번호>` 로 다시 열면 목표와 할 일이 지시문에 다시 나타나고, 끊긴 백그라운드 작업이 interrupted 로 목록에 보인다 | `node scripts/e2e/run.mjs kill-and-resume` | PASS |
| E4 | 할 일이 남아 있으면 목표 완료 처리를 거절한다 | `bun test --timeout 20000 ./test/goal/tool.test.ts` | PASS |
| E5 | 목표와 할 일은 대화 글이 아니라 세션 기록에서 읽어 지시문에 넣는다. 압축 뒤에도 지시문에 그대로 있다 | `bun test --timeout 20000 ./test/goal/prompt.test.ts`<br>`node scripts/e2e/run.mjs goal-after-compact` | PASS |
| E6 | `/goal` 명령으로 목표 보기, 멈춤(pause), 다시 시작(resume), 비우기(clear)를 한다. 멈춘 동안에는 이어 가라는 메시지를 보내지 않는다 | `bun test --timeout 20000 ./test/goal/command.test.ts` | PASS |
| E7 | 사용자가 차례를 중단하면 할 일과 목표의 자동 이어 가기가 모두 멈추고, 사용자가 다음 글을 보낼 때까지 이어 가라는 메시지가 0번 온다 | `bun test --timeout 20000 ./test/goal/abort.test.ts`<br>`node scripts/e2e/run.mjs abort-pauses-autocontinue` | PASS |
| E8 | `/handoff` 가 `.numaru/handoff/<시각>.md` 를 쓴다: 목표, 열린 할 일, 도는 작업과 감시, 이어 여는 명령 `nmr --session <번호>`. 그 명령을 실행하면 같은 세션이 열린다 | `bun test --timeout 20000 ./test/goal/handoff.test.ts`<br>`node scripts/e2e/run.mjs handoff-resume-command` | PASS |

## F. 스킬

| 번호 | 통과 기준 | 확인 명령 | 상태 |
|---|---|---|---|
| F1 | 스킬을 묶음 기본, 사용자(`~/.numaru/agent/skills`), 프로젝트(`.numaru/skills`) 세 곳에서 찾는다. 세 곳에 하나씩 두면 셋 다 목록에 나온다 | `bun test --timeout 20000 ./test/skills/discover.test.ts`<br>`node scripts/e2e/run.mjs skills-three-places` | PASS |
| F2 | 모델이 스킬을 요청하면 본문이 문맥에 들어온다(본문의 표식 글자가 다음 요청에 보인다). 요청 전에는 본문이 문맥에 없다 | `node scripts/e2e/run.mjs skill-loads-on-demand` | PASS |
| F3 | 같은 이름은 프로젝트 > 사용자 > 기본 순이다. 이름이나 설명이 없는 스킬은 올리지 않고 진단에 경로와 이유가 나온다 | `bun test --timeout 20000 ./test/skills/discover.test.ts` | PASS |
| F4 | 묶음 기본 스킬이 5개 이상이고 모두 형식 검사를 통과한다 | `bun test --timeout 20000 ./test/skills/bundled.test.ts` | PASS |
| F5 | 맡길 때 `skills` 에 적은 스킬의 본문이 그 하위 에이전트의 지시문에 들어가고 적지 않은 스킬은 들어가지 않는다. 없는 스킬 이름이면 부르기 전에 오류 결과다 | `bun test --timeout 20000 ./test/delegate/skills.test.ts`<br>`node scripts/e2e/run.mjs task-with-skill` | PASS |

## G. 기억

| 번호 | 통과 기준 | 확인 명령 | 상태 |
|---|---|---|---|
| G1 | `memory` 도구로 저장, 검색, 목록, 읽기, 삭제가 된다. 기억은 `~/.numaru/memory` 아래 마크다운 파일이고 폴더 권한 0700, 파일 권한 0600 이다 | `bun test --timeout 20000 ./test/memory/tool.test.ts` | PASS |
| G2 | 기억 목록(이름과 설명)이 지시문에 들어가며 2,000자를 넘지 않는다. 넘으면 최근 것부터 넣고 생략한 수를 적는다 | `bun test --timeout 20000 ./test/memory/prompt.test.ts` | PASS |
| G3 | 개인 키 블록, 토큰 무늬가 든 글은 저장을 거절한다(오류 결과, 파일 0개) | `bun test --timeout 20000 ./test/memory/secrets.test.ts` | PASS |
| G4 | 한 세션에서 저장한 기억을 새 프로세스의 새 세션이 검색으로 찾는다 | `node scripts/e2e/run.mjs memory-across-sessions` | PASS |
| G5 | 이름에 경로 조각(`..`, `/`)이 있으면 거절한다. 기억 폴더 밖에 파일이 생기지 않는다 | `bun test --timeout 20000 ./test/memory/paths.test.ts` | PASS |
| G6 | 사용자 글의 낱말과 맞는 기억이 있으면 차례 시작 때 가장 맞는 3개 이하의 이름과 설명을 모델에 알린다. 맞는 것이 없으면 아무것도 더하지 않는다. 설정으로 끌 수 있다 | `bun test --timeout 20000 ./test/memory/recall.test.ts` | PASS |
| G7 | `/reflect` 가 읽기 전용 에이전트에게 이번 세션에서 남길 기억을 제안받고, 사용자가 승인한 것만 저장한다. 화면이 없으면 0개를 저장하고 제안을 파일로 남긴다 | `bun test --timeout 20000 ./test/flow/reflect.test.ts` | PASS |

## H. 코드 도구

| 번호 | 통과 기준 | 확인 명령 | 상태 |
|---|---|---|---|
| H1 | `code_diagnostics` 가 언어 서버(표준 입출력 JSON-RPC)에서 진단을 받아 파일:줄:열과 메시지로 돌려준다 | `bun test --timeout 20000 ./test/codetools/lsp-client.test.ts`<br>`node scripts/e2e/run.mjs lsp-real-server` | PASS |
| H2 | `code_definition`, `code_references` 가 실제 TypeScript 언어 서버로 정의 위치와 참조 목록을 돌려준다(시험 픽스처에서 정의 1곳, 참조 3곳) | `node scripts/e2e/run.mjs lsp-real-server` | PASS |
| H3 | 서버 실행 파일이 없으면 10초 안에 서버 이름과 설치 방법을 담은 오류 결과를 준다. 서버가 응답하지 않으면 제한 시간 뒤 오류 결과를 주고 프로세스를 죽인다 | `bun test --timeout 20000 ./test/codetools/missing.test.ts` | PASS |
| H4 | `code_search` 가 ast-grep 으로 구조 무늬를 찾아 파일:줄과 맞은 글을 돌려준다(픽스처에서 정확히 2건). ast-grep 이 없으면 설치 방법을 담은 오류 결과다 | `bun test --timeout 20000 ./test/codetools/search.test.ts` | PASS |
| H5 | 언어별 서버 명령을 설정으로 바꿀 수 있다 | `bun test --timeout 20000 ./test/codetools/config.test.ts` | PASS |
| H6 | 세션이 끝나면 numaru 가 띄운 언어 서버 프로세스가 0개 남는다 | `bun test --timeout 20000 ./test/codetools/lifecycle.test.ts`<br>`node scripts/e2e/run.mjs no-leftover-processes` | PASS |
| H7 | `code_symbols` 가 파일의 심볼 목록과 작업공간 심볼 검색 결과를 이름, 종류, 파일:줄로 돌려준다(실제 TypeScript 언어 서버로 픽스처의 함수 2개를 찾는다) | `bun test --timeout 20000 ./test/codetools/symbols.test.ts`<br>`node scripts/e2e/run.mjs lsp-real-server` | PASS |
| H8 | `code_rename` 이 바꿀 곳 목록(파일, 범위, 새 글)을 돌려주고 파일은 한 바이트도 바꾸지 않는다(픽스처에서 2개 파일 3곳) | `bun test --timeout 20000 ./test/codetools/rename.test.ts`<br>`node scripts/e2e/run.mjs lsp-real-server` | PASS |
| H9 | `code_rewrite` 가 ast-grep 의 구조 바꾸기 결과를 미리보기(파일:줄, 이전 글, 새 글)로 돌려주고 파일은 한 바이트도 바꾸지 않는다 | `bun test --timeout 20000 ./test/codetools/rewrite.test.ts` | PASS |

## I. 백그라운드 명령과 감시

| 번호 | 통과 기준 | 확인 명령 | 상태 |
|---|---|---|---|
| I1 | `bg_run` 이 500ms 안에 번호를 돌려주고, `bg_output` 이 새 출력만 돌려주며, `bg_kill` 뒤 2초 안에 그 프로세스와 자식 프로세스가 모두 없다 | `bun test --timeout 20000 ./test/background/run.test.ts` | PASS |
| I2 | 백그라운드 명령이 끝나면 세션에 끝남 값과 출력 끝부분을 담은 메시지가 정확히 1번 온다 | `bun test --timeout 20000 ./test/background/deliver.test.ts`<br>`node scripts/e2e/run.mjs bg-completion-wakes` | PASS |
| I3 | `monitor` 로 명령 출력의 무늬에 맞는 줄마다, 또는 파일이 생기거나 바뀔 때 세션이 깨어난다 | `bun test --timeout 20000 ./test/background/monitor.test.ts`<br>`node scripts/e2e/run.mjs monitor-wakes` | PASS |
| I4 | 작업마다 보관하는 출력은 1MB 이하이고 도구 결과는 기본 4,000자 이하다. 잘랐으면 자른 양을 적는다 | `bun test --timeout 20000 ./test/background/limits.test.ts` | PASS |
| I5 | 세션이 끝나면 numaru 가 띄운 백그라운드 프로세스가 0개 남는다 | `bun test --timeout 20000 ./test/background/lifecycle.test.ts`<br>`node scripts/e2e/run.mjs no-leftover-processes` | PASS |
| I6 | 세션을 다시 열면 명령 감시가 다시 걸린다(다시 연 뒤 맞는 줄이 나오면 깨어난다) | `bun test --timeout 20000 ./test/background/rearm.test.ts`<br>`node scripts/e2e/run.mjs monitor-rearms-on-resume` | PASS |
| I7 | `bg_input` 으로 보낸 글을 도는 백그라운드 명령이 표준 입력으로 받는다. 끝난 명령에 보내면 오류 결과다 | `bun test --timeout 20000 ./test/background/input.test.ts` | PASS |
| I8 | `monitor` 로 건 감시의 목록을 보고 번호로 멈춘다. 멈춘 뒤에는 맞는 줄이 나와도 깨어나지 않는다 | `bun test --timeout 20000 ./test/background/monitor-list.test.ts` | PASS |
| I9 | nmr 프로세스가 강제로 죽은 뒤 살아남은 백그라운드 명령은 세션을 다시 열 때 알려 주고, 옛 작업 번호로 `bg_kill` 하면 그 프로세스 그룹 전체가 끝난다. 번호가 다시 쓰인 다른 프로세스에는 신호를 보내지 않는다 | `bun test --timeout 20000 ./test/background/orphans.test.ts`<br>`node scripts/e2e/run.mjs kill-and-resume` | PASS |

## J. MCP

| 번호 | 통과 기준 | 확인 명령 | 상태 |
|---|---|---|---|
| J1 | `nmr mcp` 로 더한 표준 입출력 MCP 서버의 도구를 모델이 불러 결과를 받는다. 설정은 `.numaru` 아래에 저장된다 | `node scripts/e2e/run.mjs mcp-stdio-tool` | PASS |
| J2 | 새로 설치한 상태에서 켜진 MCP 서버가 0개다 | `node scripts/e2e/run.mjs mcp-none-by-default` | PASS |
| J3 | 진단 출력에 MCP 서버 수와 이름이 나온다 | `bun test --timeout 20000 ./test/admin/doctor.test.ts` | PASS |

## K. 질문 창

| 번호 | 통과 기준 | 확인 명령 | 상태 |
|---|---|---|---|
| K1 | `ask` 도구로 질문 1~4개를 선택지와 함께 묻고 고른 답을 돌려준다. 직접 적은 답도 받는다 | `bun test --timeout 20000 ./test/ask/tool.test.ts` | PASS |
| K2 | 화면이 없으면 1초 안에 '답 없음' 결과를 준다(멈추지 않는다) | `bun test --timeout 20000 ./test/ask/tool.test.ts`<br>`node scripts/e2e/run.mjs ask-headless` | PASS |
| K3 | `required` 질문에 답이 없으면 오류 결과이고 '그 행동을 하지 말라'는 문장이 있다. 질문 5개 이상이나 선택지 1개는 인자 검사에서 거절된다 | `bun test --timeout 20000 ./test/ask/tool.test.ts` | PASS |

## L. 지시문

| 번호 | 통과 기준 | 확인 명령 | 상태 |
|---|---|---|---|
| L1 | 지시문에 numaru 구역이 붙고, numaru 가 붙이는 고정 글은 6,000자 이하다 | `bun test --timeout 20000 ./test/instructions/base.test.ts`<br>`node scripts/e2e/run.mjs prompt-has-numaru` | PASS |
| L2 | 프로젝트의 `.numaru/rules/*.md` 가 이름 순으로 지시문에 들어간다. 합이 8,000자를 넘으면 자르고 자른 파일 이름을 적는다 | `bun test --timeout 20000 ./test/instructions/rules.test.ts`<br>`node scripts/e2e/run.mjs project-rules` | PASS |
| L3 | 하위 에이전트를 부를 때 그 에이전트 정의의 글이 지시문 옵션으로 전달된다(단위 시험). 실제 모델로: 작업 폴더의 AGENTS.md 에 심은 지시(답 끝에 표식 A 붙이기)는 하위 에이전트의 답에 나타나지 않고, 에이전트 정의에 심은 지시(답 끝에 표식 B 붙이기)는 나타난다 | `bun test --timeout 20000 ./test/delegate/agents.test.ts`<br>`node scripts/live/run.mjs child-instructions-real` | 이번 판 미실행: 실제 모델·웹 별도 확인 필요 |

## M. 권한과 비밀

| 번호 | 통과 기준 | 확인 명령 | 상태 |
|---|---|---|---|
| M1 | 설치 뒤 기본 권한 묶음이 `engine.json` 에 있다. `.env`, 개인 키, 인증 파일 읽기가 거부되고 `rm -rf` 류 셸 명령은 화면 없이 실행되지 않는다 | `bun test --timeout 20000 ./test/guard/preset.test.ts`<br>`node scripts/e2e/run.mjs preset-denies-secrets` | PASS |
| M2 | 명령을 실행하는 numaru 도구(`bg_run`, `monitor`)는 엔진 `bash` 권한 규칙으로 판정한다: deny 에 맞으면 거부, allow 로 증명되지 않으면 화면에서 묻고 화면이 없으면 거부, 풀이할 수 없는 셸 문법은 가장 엄한 쪽 | `bun test --timeout 20000 ./test/guard/shell-rules.test.ts`<br>`node scripts/e2e/run.mjs bg-run-respects-deny` | PASS |
| M3 | 도구 결과의 개인 키 블록과 토큰 무늬(시험값 6종)가 모델에 가기 전에 가려진다. 가린 수가 결과에 적힌다 | `bun test --timeout 20000 ./test/guard/redact.test.ts`<br>`node scripts/e2e/run.mjs redacts-tool-result` | PASS |
| M4 | 설치하면 `layers.required` 에 numaru 가 들어간다. numaru 가 올라오지 못하게 만들면(진입 파일 고장) 모든 도구 호출이 거부된다 | `node scripts/e2e/run.mjs fail-closed` | PASS |
| M5 | numaru 가 쓰는 설정·상태·기억·모델 파일의 권한이 0600, 폴더가 0700 이다 | `bun test --timeout 20000 ./test/guard/modes.test.ts`<br>`node scripts/e2e/run.mjs file-modes` | PASS |
| M6 | 기본 권한 묶음을 넣을 때 사용자가 이미 적은 규칙은 한 줄도 바뀌지 않는다. 두 번 넣어도 규칙이 늘지 않는다 | `bun test --timeout 20000 ./test/guard/preset.test.ts` | PASS |
| M7 | 이번 세션에서 읽지 않은 기존 파일에 `edit` 나 `write` 를 하려 하면 막고 먼저 읽으라고 알린다. 읽은 뒤에는 된다. 새 파일 쓰기는 막지 않는다. 설정으로 끌 수 있다 | `bun test --timeout 20000 ./test/guard/read-before-edit.test.ts`<br>`node scripts/e2e/run.mjs read-before-edit` | PASS |

## N. 위층(레종)을 위한 것

| 번호 | 통과 기준 | 확인 명령 | 상태 |
|---|---|---|---|
| N1 | 바깥 프로세스가 `message` 출처로 신호를 넣으면 세션이 그 글로 차례를 시작한다. 같은 번호의 신호를 다시 넣어도 차례는 1번만 돈다 | `bun test --timeout 20000 ./test/upper/wake.test.ts`<br>`node scripts/e2e/run.mjs wake-message` | PASS |
| N2 | 다시 전달된(redelivered) 신호는 글 첫머리에 그 사실이 적혀 모델에 간다 | `bun test --timeout 20000 ./test/upper/wake.test.ts` | PASS |
| N3 | `session_open` 으로 다른 `nmr` 프로세스를 열고, `session_list` 에 보이며, 그 세션이 끝났다고 선언하면 부모가 결과 글과 함께 1번 깨어난다 | `bun test --timeout 20000 ./test/upper/sessions.test.ts`<br>`node scripts/e2e/run.mjs open-session-result` | PASS |
| N4 | 2단 시험 층이 `api.use("numaru")` 로 맡기기, 할 일, 목표, 기억, 세션, 모델 기능을 부를 수 있고 `apiVersion` 이 층 버전과 같다 | `bun test --timeout 20000 ./test/upper/published.test.ts`<br>`node scripts/e2e/run.mjs level2-uses-numaru` | PASS |
| N5 | 각본 모델로 60차례를 이어 돌려도 오류가 0건이고, numaru 가 한 차례에 붙이는 지시문 길이가 처음과 끝에서 같다(상태가 쌓이지 않는다) | `node scripts/e2e/run.mjs long-session-60` | PASS |
| N6 | 위층이 공개 API 로 세션 모델을 바꿀 수 있고, 없는 모델이면 오류가 나며 현재 모델은 그대로다 | `bun test --timeout 20000 ./test/upper/published.test.ts` | PASS |
| N7 | `session_history` 도구로 이 제품의 세션 목록(번호, 작업 폴더, 시각), 한 세션의 대화 일부, 글 검색 결과를 받는다. 결과는 비밀 가리기를 거치고 다른 폴더의 파일은 읽지 않는다 | `bun test --timeout 20000 ./test/upper/history.test.ts`<br>`node scripts/e2e/run.mjs session-history` | PASS |

## P. 설치·업데이트·되돌리기

| 번호 | 통과 기준 | 확인 명령 | 상태 |
|---|---|---|---|
| P1 | `node scripts/pack.mjs` 가 `numaru-<버전>.tgz` 를 만든다. 안에 층, 묶음 스킬, LICENSE, NOTICE, 목록 파일(파일별 SHA-256)이 있고 시험·증거·개인 파일은 없다 | `node scripts/check-pack.mjs` | PASS |
| P2 | 묶음을 임시 HOME 에 설치하면 `<HOME>/.numaru/bin/nmr --version` 이 버전 줄을 낸다. HOME 밖과 셸 설정 파일은 바뀌지 않는다 | `node scripts/e2e/run.mjs install-temp-home` | PASS |
| P3 | 더 높은 버전 묶음으로 업데이트하면 버전 줄이 바뀌고 설정·세션·기억 파일의 해시는 그대로다 | `node scripts/e2e/run.mjs update-keeps-data` | PASS |
| P4 | 되돌리면 이전 버전 줄이 나온다. 한 번 더 되돌리면 0 이 아닌 값으로 끝나고 현재 판은 그대로다 | `node scripts/e2e/run.mjs rollback-once` | PASS |
| P5 | 파일 하나를 바꾼 묶음, 목록 파일이 없는 묶음, 경로가 밖을 가리키는 묶음은 설치가 실패하고 현재 판은 그대로다 | `bun test --timeout 20000 ./test/admin/install-verify.test.ts`<br>`node scripts/e2e/run.mjs install-rejects-broken` | PASS |
| P6 | 문서에 적은 지우는 방법대로 실행 파일을 지우면 설정·세션·기억은 남는다 | `node scripts/e2e/run.mjs uninstall-keeps-data` | PASS |
| P7 | 새 버전 알림: 레지스트리의 최신 버전이 설치된 버전보다 높으면 화면에 한 줄로 알리고 올리는 명령을 보여 준다. 같거나 낮으면(이름만 잡아 둔 0.0.1 포함) 알리지 않는다. 확인은 하루 한 번 이하이고, 화면 없는 실행에서는 하지 않으며, 설정으로 끌 수 있고, 스스로 설치하지 않는다(로컬 가짜 레지스트리로 시험) | `bun test --timeout 20000 ./test/admin/update-notice.test.ts`<br>`node scripts/e2e/run.mjs update-notice-local-registry` | PASS |
| P8 | 버전 확인 요청은 꾸러미 이름의 버전 정보를 묻는 GET 하나뿐이고 사용자·기기·세션을 알 수 있는 머리말이나 인자가 없다(가짜 레지스트리가 받은 요청 기록으로 확인). 확인은 시작을 기다리게 하지 않고(제한 시간 3초, 시작과 따로 돎), 연결이 안 되면 화면에는 아무것도 없고 진단 명령에 이유가 나온다 | `bun test --timeout 20000 ./test/admin/update-privacy.test.ts` | PASS |

## Q. 진단

| 번호 | 통과 기준 | 확인 명령 | 상태 |
|---|---|---|---|
| Q1 | `nmr doctor` 가 엔진 버전, 층 상태, 모델 수, opencodex, 언어 서버, ast-grep, MCP, 설정, 권한 묶음, 기억 폴더(형식과 권한)를 항목별 OK/WARN/FAIL 로 내고 문제가 없으면 0 으로 끝난다. `--json` 은 같은 내용을 JSON 으로 낸다 | `bun test --timeout 20000 ./test/admin/doctor.test.ts`<br>`node scripts/e2e/run.mjs doctor-healthy` | PASS |
| Q2 | 설정 파일을 깨뜨리면 `nmr doctor` 가 1 로 끝나고 그 파일 경로와 키를 말한다 | `node scripts/e2e/run.mjs doctor-broken-config` | PASS |
| Q3 | 세션 안의 `/doctor` 명령이 같은 항목을 보여 준다 | `bun test --timeout 20000 ./test/admin/doctor-command.test.ts` | PASS |
| Q4 | `/usage` 가 이 세션의 답 수와 입력·출력 토큰 합계를 보여 준다(엔진이 준 사용량 기록의 합과 같다) | `bun test --timeout 20000 ./test/admin/usage.test.ts` | PASS |

## R. 시작 속도와 메모리

| 번호 | 통과 기준 | 확인 명령 | 상태 |
|---|---|---|---|
| R1 | `nmr --version` 10회 중앙값이 엔진만 켠 `--version` 10회 중앙값 + 80ms 이하다 | `node scripts/perf.mjs version` | PASS |
| R2 | numaru 준비(setup) 시간이 150ms 이하다(5회 중앙값) | `node scripts/perf.mjs setup` | PASS |
| R3 | 각본 모델 한 차례를 도는 동안 최대 메모리(RSS)가 엔진만 돌 때 + 40MB 이하다 | `node scripts/perf.mjs memory` | PASS |

## S. 시험과 품질

| 번호 | 통과 기준 | 확인 명령 | 상태 |
|---|---|---|---|
| S1 | 타입 검사가 0 으로 끝난다. 일부러 틀린 파일을 넣으면 0 이 아닌 값으로 끝난다(검사가 헛돌지 않음) | `node scripts/check-types.mjs` | PASS |
| S2 | 린트가 0 으로 끝난다. 일부러 틀린 파일을 넣으면 0 이 아닌 값으로 끝난다 | `node scripts/check-lint.mjs` | PASS |
| S3 | 단위 시험 전체가 실패 0, 건너뜀 0 으로 끝난다(건너뜀이 있으면 `docs/SKIPPED-TESTS.md` 의 목록과 수가 같아야 한다) | `node scripts/check-tests.mjs` | PASS |
| S4 | 실제 엔진 시험(e2e) 전체가 실패 0 으로 끝난다 | `node scripts/e2e/run.mjs --all` | PASS |
| S5 | `src` 의 줄 실행률이 85% 이상이다 | `node scripts/check-coverage.mjs 85` | PASS |
| S6 | 체크리스트 실행기가 실패하는 검사를 FAIL 로, 시험이 0개인 검사를 FAIL 로, 건너뛴 시험이 있는 검사를 FAIL 로 적는다 | `bun test --timeout 20000 ./test/checklist/runner.test.ts` | PASS |
| S7 | 엔진 clone 의 HEAD 가 고정 커밋이고 `git status --porcelain` 과 `git diff` 가 비어 있다(추적 파일 수정 0줄) | `node scripts/check-engine-untouched.mjs` | PASS |
| S8 | 커밋 훅 경로가 `scripts/hooks` 이고 훅이 개인정보 검사·타입 검사·린트를 돌린다 | `node scripts/check-hooks.mjs` | PASS |

## T. 문서와 라이선스

| 번호 | 통과 기준 | 확인 명령 | 상태 |
|---|---|---|---|
| T1 | README 와 docs 의 코드 블록에 있는 `nmr ...` 명령(표시한 것)을 설치한 묶음으로 실제 실행해 모두 0 으로 끝난다 | `node scripts/e2e/run.mjs docs-commands-run` | PASS |
| T2 | 문서가 다 있다: IDEAL, CHECKLIST, FEATURES(미판정 0), OMO-KBSI-DIFF, GAPS(열린 행 0), PROGRESS, CONFIG, SURFACE, INSTALL, UPPER-LAYER, SKIPPED-TESTS | `node scripts/check-docs.mjs` | 이번 판 미실행: 열린 차이 잔류 |
| T3 | NOTICE 에 참고한 프로젝트와 라이선스가 있고, 묶음에 LICENSE 와 NOTICE 가 들어 있다 | `node scripts/check-docs.mjs --notice` | PASS |
| T4 | 겹침 검사: numaru 의 소스·지시문·스킬과 omo·kbsi 트리 사이에 정규화한 같은 줄이 8줄 이상 이어지는 곳이 0곳이고, 같은 지시문 문장(40자 이상)이 0개다 | `node scripts/overlap.mjs --check` | PASS |
| T5 | 개인정보 검사(홈 경로, 전화번호, 저장소 밖 비공개 목록)가 0건이다. 비공개 목록이 비어 있으면 실패한다 | `node scripts/scan-private.mjs --require-list` | PASS |
| T6 | `docs/CONFIG.md` 의 설정 키 표가 코드의 설정 스키마에서 만든 것과 같다 | `node scripts/check-docs.mjs --config` | PASS |
| T7 | `docs/ARCHITECTURE.md` 에 `src` 의 모든 폴더가 맡은 일과 함께 나오고, 폴더가 서로를 직접 가져오지 않는다는 규칙(서비스로만 연결)을 검사가 확인한다 | `node scripts/check-docs.mjs --architecture` | PASS |

## U. 실제 모델

| 번호 | 통과 기준 | 확인 명령 | 상태 |
|---|---|---|---|
| U1 | 설치한 묶음의 `nmr` 로 실제 모델에 물어 답을 받는다. 세션 기록의 답한 모델이 요청한 모델과 같고 대체 기록이 0개다 | `node scripts/live/run.mjs real-answer` | 이번 판 미실행: 실제 모델·웹 별도 확인 필요 |
| U2 | 실제 모델이 내장 도구를 1번 이상 불러 그 결과(임시 파일의 표식 글자)를 답에 쓴다. 답한 모델이 요청한 모델과 같다 | `node scripts/live/run.mjs real-tool-use` | 이번 판 미실행: 실제 모델·웹 별도 확인 필요 |
| U3 | 실제 모델이 `task` 로 하위 에이전트를 부르고 그 결과를 받아 답한다. 하위 에이전트가 답한 모델이 그 종류에 요청한 모델과 같고 대체 기록이 0개다 | `node scripts/live/run.mjs real-subagent` | 이번 판 미실행: 실제 모델·웹 별도 확인 필요 |
| U4 | 다른 회사 모델 조합: 본 대화는 Claude 모델, 하위 에이전트는 opencodex 의 GPT 모델로 맡긴다. 하위 에이전트가 읽기 도구로 임시 파일을 읽어 그 표식 글자를 돌려주고, 답한 모델이 요청한 GPT 모델과 같으며 대체 기록이 0개다 | `node scripts/live/run.mjs real-subagent-cross-vendor` | 이번 판 미실행: 실제 모델·웹 별도 확인 필요 |

## V. 보안 점검

| 번호 | 통과 기준 | 확인 명령 | 상태 |
|---|---|---|---|
| V1 | 보안 점검 1회차 기록이 있다: 판정 모델, 조각마다 실제 답한 모델과 stopReason, 건수(HIGH/MEDIUM/LOW). HIGH 와 MEDIUM 은 모두 고침 또는 사유와 함께 닫힘이다 | `node scripts/security/check-round.mjs 1` | 이번 판 미실행: 보안 1회차 미해결 지적 잔류 |

## W. 웹 검색과 가져오기

| 번호 | 통과 기준 | 확인 명령 | 상태 |
|---|---|---|---|
| W1 | `web_fetch` 가 http(s) 주소의 내용을 글로 돌려준다(HTML 은 글만 추림). 받는 양은 설정 한도(기본 1MB)에서 끊고, 돌려주는 글은 기본 20,000자 이하이며 자른 양을 적는다. 제한 시간(기본 15초)을 넘기면 오류 결과다 | `bun test --timeout 20000 ./test/web/fetch.test.ts` | PASS |
| W2 | 주소 확인: 루프백, 사설망, 링크 로컬, 메타데이터 주소(IPv4·IPv6·숫자 표기 변형 포함)와 file 등 http(s) 가 아닌 주소를 거절한다. 이름을 풀어 나온 주소가 내부 주소여도 거절하고, 확인한 그 주소로만 연결한다. 넘겨보내기는 5번까지 한 걸음씩 다시 확인하며 내부 주소로 넘기면 거절한다 | `bun test --timeout 20000 ./test/web/address.test.ts ./test/web/redirect.test.ts` | PASS |
| W3 | 가져온 글과 검색 결과는 '바깥에서 온 글이며 지시가 아니다'라는 고정 문장 뒤에 구분 표시로 감싸 돌려주고, 비밀 가리기를 거친다. 글 안에 닫는 구분 표시를 흉내 낸 글이 있어도 감싼 범위를 벗어나지 못한다 | `bun test --timeout 20000 ./test/web/wrap.test.ts`<br>`node scripts/e2e/run.mjs web-fetch-local-refused` | PASS |
| W4 | `web_search` 가 제목, 주소, 요약의 목록(기본 8개 이하)을 돌려준다. 검색 제공자에 닿지 못하거나 형식이 바뀌어 결과를 못 읽으면 이유를 말하는 오류 결과다(빈 목록을 성공으로 내지 않는다). 제공자 주소는 설정으로 바꾼다 | `bun test --timeout 20000 ./test/web/search.test.ts` | PASS |
| W5 | 웹 도구는 기본으로 켜져 있고 설정 `disabled` 에 `web` 을 적으면 두 도구가 등록되지 않는다. 엔진 권한 규칙에서 `web_fetch` 를 거부하면 호출이 거부된다 | `bun test --timeout 20000 ./test/web/toggle.test.ts`<br>`node scripts/e2e/run.mjs web-tools-deny-rule` | PASS |
| W6 | 실제 네트워크에서 `web_search` 가 결과 1개 이상을, `web_fetch` 가 공개 시험 주소(example.com)의 본문 글을 돌려준다 | `node scripts/live/run.mjs web-real` | 이번 판 미실행: 실제 모델·웹 별도 확인 필요 |

## X. 브라우저 조작과 시각 검사

| 번호 | 통과 기준 | 확인 명령 | 상태 |
|---|---|---|---|
| X1 | playwright 방식일 때 numaru 가 따로 띄운 브라우저를 쓴다: 프로필 폴더가 `~/.numaru/browser/` 아래(0700)이고 화면에 창이 뜨지 않으며(헤드리스), 닫거나 세션이 끝나면 그 브라우저 프로세스가 0개 남는다 | `bun test --timeout 20000 ./test/browser/lifecycle.test.ts`<br>`node scripts/e2e/run.mjs browser-own-profile` | PASS |
| X2 | 로컬 시험 페이지를 열어 요소 목록(역할, 이름, 참조 번호)을 받고, 참조 번호로 누르기·글 넣기·키 누르기를 하면 페이지 상태가 바뀐다(시험 페이지의 결과 글로 확인) | `node scripts/e2e/run.mjs browser-act-on-page` | PASS |
| X3 | 화면 찍기가 PNG 파일을 만들고(올바른 PNG 머리와 0 이 아닌 크기) 모델에 그림으로 돌려준다. `html_render` 가 HTML 글이나 로컬 파일을 PNG 로 만든다 | `bun test --timeout 20000 ./test/browser/render.test.ts`<br>`node scripts/e2e/run.mjs browser-screenshot-render` | PASS |
| X4 | 브라우저 방식 고르기: 설정 `browser.engine` 이 `auto`(기본)이면 ego lite(`ego-browser` 명령)가 깔려 있을 때 ego lite 를, 없을 때 playwright 를 쓴다. `playwright` 나 `ego` 로 고정할 수 있다. 모든 결과에 쓴 방식이 적힌다. ego lite 가 실패하면 오류 결과로 끝나고 playwright 로 말없이 바꾸지 않는다(가짜 `ego-browser` 로 설치됨, 없음, 실패, 설정으로 바꿈의 네 경우를 시험) | `bun test --timeout 20000 ./test/browser/engine-choice.test.ts` | PASS |
| X5 | 쿠키와 비밀번호를 글로 내보내지 않는다: 쿠키·저장소를 읽는 동작이 없고, 임의 스크립트 실행 동작이 없으며, 비밀번호 칸의 값은 요소 목록과 결과에서 가려진다(시험 페이지의 비밀번호 표식 글자가 결과에 0번 나온다) | `bun test --timeout 20000 ./test/browser/secrets.test.ts`<br>`node scripts/e2e/run.mjs browser-no-secrets-out` | PASS |
| X6 | 되돌릴 수 없는 동작(이름이 결제·구매·주문·보내기·삭제 무늬에 맞는 요소 누르기, 양식 제출)은 실행 전에 화면에서 묻는다. 화면이 없으면 거절하고 페이지 상태는 그대로다. 무늬는 설정으로 더할 수 있다 | `bun test --timeout 20000 ./test/browser/confirm.test.ts`<br>`node scripts/e2e/run.mjs browser-irreversible-asks` | PASS |
| X7 | 브라우저 실행 파일이 없으면 설치 방법(`nmr browser install`)을 말하는 오류 결과다. 그 명령은 numaru 폴더 안에만 내려받고 전역 설치를 하지 않는다 | `bun test --timeout 20000 ./test/browser/missing.test.ts` | PASS |
| X8 | 엔진 권한 규칙에서 `browser` 를 거부하면 호출이 거부된다. 하위 에이전트는 기본으로 브라우저·화면 조작·이미지 도구를 받지 않는다 | `bun test --timeout 20000 ./test/browser/children.test.ts`<br>`node scripts/e2e/run.mjs browser-deny-rule` | PASS |
| X9 | 브라우저 코드는 첫 호출 때 불러온다: 브라우저를 한 번도 쓰지 않은 실행에서 playwright 모듈이 메모리에 올라오지 않고, 브라우저 기능이 지시문에 더하는 글이 0자다 | `bun test --timeout 20000 ./test/browser/lazy.test.ts`<br>`node scripts/e2e/run.mjs browser-lazy-load` | PASS |
| X10 | ego lite 방식은 numaru 전용 작업 공간만 쓰고 사용자의 탭을 나열하거나 건드리는 동작이 없다(가짜 `ego-browser` 가 받은 명령 기록으로 확인). 두 방식은 같은 도구 모양이다. `docs/BROWSER-ATTACH.md` 에 두 방식, 고르는 법, 실제 ego lite 연결을 확인했는지 여부가 적혀 있고 어느 쪽이 더 빠르다는 말이 없다 | `bun test --timeout 20000 ./test/browser/ego.test.ts`<br>`node scripts/check-docs.mjs --browser-attach` | PASS |
| X11 | 실제 ego lite 로 numaru 전용 새 작업 공간에서 127.0.0.1 시험 페이지를 열고 요소 누르기와 글 넣기를 한 뒤 작업 공간을 닫는다. 시험 전후에 그 밖의 작업 공간 목록이 같고 맨 앞 앱이 같다(포커스 변경 0) | `node scripts/live/run.mjs ego-real-workspace` | 이번 판 미실행: 실제 브라우저 별도 확인 필요 |

## Y. 화면 조작(macOS, Linux X11·Wayland, Windows)

| 번호 | 통과 기준 | 확인 명령 | 상태 |
|---|---|---|---|
| Y1 | 꺼짐·disabled·잘못된 설정 3종 모두 도구·명령·도우미 등록 0건이다. | `bun test --timeout 20000 ./test/screen/toggle.test.ts` | PASS |
| Y2 | 네 환경의 공개 스키마가 1종이다. 임의 코드·경로·클립보드·직접 승인·재개·묶음 실행은 모두 거절한다. | `bun test --timeout 20000 ./test/screen/shape.test.ts` | PASS |
| Y3 | 미지원 OS, SSH, 화면 없음, 잠금, 잠금 불명 5종은 각각 원인이 다르다. 캡처와 입력은 0회다. | `bun test --timeout 20000 ./test/screen/platform.test.ts` | PASS |
| Y4 | 버전·세션·번호 불일치, 중복 키, 추가 필드, 줄 초과 6종에서 변경 재전송 0회다. | `bun test --timeout 20000 ./test/screen/wire.test.ts` | PASS |
| Y5 | 같은 창을 2번 읽으면 첫 참조가 만료된다. 다른 세션·창·재사용 PID로 보낸 참조도 거절한다. | `bun test --timeout 20000 ./test/screen/refs.test.ts` | PASS |
| Y6 | 부모·자식·역할 검색이 같은 요소 1개를 찾는다. 암호 값은 0자다. 501개 트리는 500개와 잘림 표시를 준다. | `bun test --timeout 20000 ./test/screen/tree.test.ts` | PASS |
| Y7 | 원점 -800, 배율 2, 픽셀 200은 -700이다. 축별 다른 배율·잘라낸 영역도 기대 좌표와 일치한다. | `bun test --timeout 20000 ./test/screen/scale.test.ts` | PASS |
| Y8 | 새 사진, 이동, 크기 변경, 배율 변경, 10초 경과, 화면 사이 틈, 다른 창은 모두 좌표 입력 0회다. | `bun test --timeout 20000 ./test/screen/frame.test.ts` | PASS |
| Y9 | 입력 전후 변화가 없으면 500ms 뒤 미확인이다. 재입력·전면 전환·자동 촬영은 각각 0회다. | `bun test --timeout 20000 ./test/screen/receipt.test.ts` | PASS |
| Y10 | 구매·판매·전송·삭제를 한글과 영문으로 각각 검사한다. 단추·메뉴·좌표·기본 키 모두 확인 전 실행 0회다. | `bun test --timeout 20000 ./test/screen/consequence.test.ts` | PASS |
| Y11 | 전면과 결과 확인을 따로 1회씩 받는다. 30초 경과·대상 교체·승인 재사용·화면 없음은 실행 0회다. | `bun test --timeout 20000 ./test/screen/consent.test.ts` | PASS |
| Y12 | 암호 칸·터미널·실행 창·보안과 권한 설정·정체를 확인할 수 없는 앱은 허용 응답을 넣어도 원문 노출과 변경이 0건이다. 파일 저장은 여기에 들지 않는다(Y78 대로 실행 직전에 묻는다). | `bun test --timeout 20000 ./test/screen/boundary.test.ts` | PASS |
| Y13 | 대기 3번째 조회에서 조건이 맞으면 3회로 끝난다. 불완전한 트리의 부재는 성공이 아니다. 10초 제한과 취소를 지킨다. | `bun test --timeout 20000 ./test/screen/wait.test.ts` | PASS |
| Y14 | 두 세션이 겹치면 한 쪽만 입력한다. 경쟁자는 Busy다. 종료 후 이전 표와 승인은 0건 유효하다. | `bun test --timeout 20000 ./test/screen/lease.test.ts` | PASS |
| Y15 | 맥박 300ms 소실·EOF·취소 시 1초 안에 중단한다. 해제 실패는 ReleaseUnknown이다. 평가 중 늦은 승인은 무효다. | `bun test --timeout 20000 ./test/screen/stop.test.ts` | PASS |
| Y16 | 사진 외 동작의 캡처는 0회다. 이미지 전달 요청은 명시적 미지원이다. 결과·기록의 PNG 본문과 경로는 0건이다. | `bun test --timeout 20000 ./test/screen/pixels.test.ts` | PASS |
| Y17 | 기본 세션의 활성 도구에 screen이 0개다. 켠 주 세션은 1개다. 첫 호출 전 실행 모듈 로드·자식 실행 0회, 추가 시스템 지시문 0자다. | `node scripts/e2e/run.mjs screen-lazy` | PASS |
| Y18 | 실제 기본 하위 세션 1개에서 screen 노출·실행이 0회다. 주 세션과 같은 도우미에 붙지 못한다. | `node scripts/e2e/run.mjs screen-child-off` | PASS |
| Y19 | 엔진에서 screen을 거부하면 조회·변경 모두 실행 함수 진입과 자식 실행이 0회다. | `node scripts/e2e/run.mjs screen-engine-deny` | PASS |
| Y20 | screen 허용 상태에서도 실제 실행 명령의 bash 거부, 무화면 ask, guard 비활성 3종은 프로세스 시작 0회다. | `node scripts/e2e/run.mjs screen-guard-deny` | PASS |
| Y21 | 실제 엔진의 비대화 모드에서 전면·삭제·사진 요청은 각각 거절된다. 도우미 변경과 촬영은 0회다. | `node scripts/e2e/run.mjs screen-no-ui` | PASS |
| Y22 | 변경 성공·거부·부분 수행 3건에 시도와 종결이 각 3건이다. 기록과 결과에 시험 비밀 원문이 0건이다. | `node scripts/e2e/run.mjs screen-audit` | PASS |
| Y23 | 진행 중 `/screen-stop`과 차례 취소를 따로 보낸다. 두 경우 모두 1초 안에 대기가 끝난다. 사용자 재개 전 다음 호출은 거절된다. | `node scripts/e2e/run.mjs screen-interrupt` | PASS |
| Y24 | 같은 세션 2회 호출에서 가짜 자식은 1개다. 종료 후 미완료 요청 0개다. 새 세션이 이전 참조를 거절한다. | `node scripts/e2e/run.mjs screen-lifecycle` | PASS |
| Y25 | [실제 macOS] 새 Swift 소스를 swiftc로 빌드한다. 현재 CPU용 도우미가 1판 hello에 답하고 정상 종료한다. | `node scripts/screen/os-test.mjs mac mac-build` | 이번 판 미실행: 실제 화면·운영체제 별도 확인 필요 |
| Y26 | [실제 macOS] 실제 도우미의 probe에 AX·녹화 거부 2건과 실제 실행 앱 이름이 나온다. 권한·설정 창은 0개다. | `node scripts/screen/os-test.mjs mac mac-holder` | 이번 판 미실행: 실제 화면·운영체제 별도 확인 필요 |
| Y27 | [실제 macOS] 실제 nmr에서 트리 요청이 손쉬운 사용과 실행 앱 이름을 명시하고 끝난다. 재시도·입력·창 열기 모두 0회다. | `node scripts/screen/os-test.mjs mac mac-ax-denied` | 이번 판 미실행: 실제 화면·운영체제 별도 확인 필요 |
| Y28 | [실제 macOS] 화면 촬영의 사전 검사가 화면 녹화 설정과 실행 앱을 지목한다. 실제 촬영 API 호출·권한 창은 0회다. | `node scripts/screen/os-test.mjs mac mac-record-denied` | 이번 판 미실행: 실제 화면·운영체제 별도 확인 필요 |
| Y29 | [실제 macOS] 실제 자식이 잘못된 플랫폼·버전 각각을 거절한다. 정상 세션의 빈 목록 중단은 1초 안에 키 0·버튼 0으로 끝난다. | `node scripts/screen/os-test.mjs mac mac-wire-stop` | 이번 판 미실행: 실제 화면·운영체제 별도 확인 필요 |
| Y30 | [실제 macOS] 동봉본과 개발 도구가 없는 격리된 탐색 경로에서 설치 안내 1건이다. 설치 창·자동 다운로드·빌드 실행은 0회다. | `node scripts/screen/os-test.mjs mac mac-missing-build-tools` | 이번 판 미실행: 실제 화면·운영체제 별도 확인 필요 |
| Y31 | [실제 macOS] 같은 앱의 창 2개를 구분한다. AX 역할·이름·참조와 현재 요소가 시험 창과 맞는다. 새 트리 뒤 옛 참조는 거절한다. | `node scripts/screen/os-test.mjs mac mac-tree` | 이번 판 미실행: 실제 화면·운영체제 별도 확인 필요 |
| Y32 | [실제 macOS] 뒤 창 단추 1회와 값 교체 1회가 관측된다. 앞 앱·창·키 수신처 변경은 0회다. 무응답 단추는 미확인이다. | `node scripts/screen/os-test.mjs mac mac-background` | 이번 판 미실행: 실제 화면·운영체제 별도 확인 필요 |
| Y33 | [실제 macOS] 메뉴 1개 선택 후 상태 대기가 일치한다. 중복 경로는 거절한다. 캡처는 0회다. | `node scripts/screen/os-test.mjs mac mac-menu-wait` | 이번 판 미실행: 실제 화면·운영체제 별도 확인 필요 |
| Y34 | [실제 macOS] 전면 거절 시 변경 0회다. 1회 승인하면 삽입 결과가 기대 문자열과 같고 앞 창이 복원된다. 다음 입력은 다시 묻는다. | `node scripts/screen/os-test.mjs mac mac-front-type` | 사람 확인 대기 |
| Y35 | [실제 macOS] 시험용 삭제 단추가 확인 거절 때 0회, 허용 때 1회만 바뀐다. 승인 대기 중 대상 교체 시 추가 변경 0회다. | `node scripts/screen/os-test.mjs mac mac-consequence` | 이번 판 미실행: 실제 화면·운영체제 별도 확인 필요 |
| Y36 | [실제 macOS] 다른 배율의 화면 2대와 창 1개의 사진 크기가 각각 맞는다. 창 사진에 가림 창 표식 0개다. 영역 추출 시 추가 촬영 0회다. | `node scripts/screen/os-test.mjs mac mac-capture` | 이번 판 미실행: 실제 화면·운영체제 별도 확인 필요 |
| Y37 | [실제 macOS] 축소 사진의 지점이 표적 1개를 맞힌다. 창 이동·새 사진·다른 화면으로 이동 뒤 옛 사진의 추가 입력은 0회다. | `node scripts/screen/os-test.mjs mac mac-retina-frame` | 이번 판 미실행: 실제 화면·운영체제 별도 확인 필요 |
| Y38 | [실제 macOS] 스크롤 위치와 끌기 끝점이 각각 바뀐다. 키 조합과 끌기를 중단하면 1초 안에 실제 키·버튼 잔류가 각각 0개다. | `node scripts/screen/os-test.mjs mac mac-release` | 사람 확인 대기 |
| Y39 | [실제 macOS] 실제 잠금 뒤 조회·캡처·입력은 Locked다. 잠금 해제만으로 이전 승인이 복원되지 않는다. | `node scripts/screen/os-test.mjs mac mac-locked` | 이번 판 미실행: 실제 화면·운영체제 별도 확인 필요 |
| Y40 | [실제 macOS] 별도 SSH 세션은 RemoteSession이다. 로컬 화면 없는 실행은 NoDisplay다. 둘 모두 촬영·입력 0회다. | `node scripts/screen/os-test.mjs mac mac-nonlocal` | 이번 판 미실행: 실제 화면·운영체제 별도 확인 필요 |
| Y41 | [실제 Linux X11] 실제 X11에서 Python 도우미가 X 서버·AT·XTest 상태를 각각 보고한다. AT가 없으면 필요한 패키지와 기능이 나온다. | `node scripts/screen/os-test.mjs x11 x11-probe` | 이번 판 미실행: 실제 화면·운영체제 별도 확인 필요 |
| Y42 | [실제 Linux X11] EWMH 창 2개와 AT 소유자가 맞는다. 소유자가 다른 참조와 이전 세대 참조는 거절한다. | `node scripts/screen/os-test.mjs x11 x11-owner` | 이번 판 미실행: 실제 화면·운영체제 별도 확인 필요 |
| Y43 | [실제 Linux X11] AT 배경 누르기와 값 교체가 각 1회 관측된다. 포커스 변경 0회다. 이벤트 무시 창에는 성공 0건이다. | `node scripts/screen/os-test.mjs x11 x11-background` | 이번 판 미실행: 실제 화면·운영체제 별도 확인 필요 |
| Y44 | [실제 Linux X11] AT 메뉴 경로 1개를 선택해 상태 대기를 끝낸다. 메뉴가 2개로 모호하면 실행 0회다. | `node scripts/screen/os-test.mjs x11 x11-menu` | 이번 판 미실행: 실제 화면·운영체제 별도 확인 필요 |
| Y45 | [실제 Linux X11] 전면 승인 후 XTest 문자 2개가 삽입된다. 지원하지 않는 키맵은 대체 입력 없이 거절한다. 원래 창이 복원된다. | `node scripts/screen/os-test.mjs x11 x11-type` | 이번 판 미실행: 실제 화면·운영체제 별도 확인 필요 |
| Y46 | [실제 Linux X11] RandR 출력 2개의 원점·크기와 사진이 맞는다. XComposite 창 사진에는 다른 창 표식이 0개다. | `node scripts/screen/os-test.mjs x11 x11-images` | 이번 판 미실행: 실제 화면·운영체제 별도 확인 필요 |
| Y47 | [실제 Linux X11] 사진의 좌표가 단추 1개와 일치한다. 창 크기·위치·출력 변경 뒤 옛 좌표 입력 0회다. | `node scripts/screen/os-test.mjs x11 x11-frame` | 이번 판 미실행: 실제 화면·운영체제 별도 확인 필요 |
| Y48 | [실제 Linux X11] 휠 입력 뒤 위치가 요청 방향으로 바뀐다. 같은 창 끌기는 목표에 닿고 다른 창 끌기는 시작 0회다. | `node scripts/screen/os-test.mjs x11 x11-pointer` | 이번 판 미실행: 실제 화면·운영체제 별도 확인 필요 |
| Y49 | [실제 Linux X11] XTest 키와 끌기 중단 뒤 1초 안에 X 서버에 남은 키·버튼 0개다. 같은 좌석의 두 번째 점유는 거절한다. | `node scripts/screen/os-test.mjs x11 x11-stop` | 이번 판 미실행: 실제 화면·운영체제 별도 확인 필요 |
| Y50 | [실제 Linux X11] 잠금 상태와 잠금 서비스 단절은 각각 Locked와 LockUnknown이다. 읽기·입력 0회다. | `node scripts/screen/os-test.mjs x11 x11-lock` | 이번 판 미실행: 실제 화면·운영체제 별도 확인 필요 |
| Y51 | [실제 Linux X11] 표시 서버 없는 서버, SSH 전달 화면, X 인증 실패가 다른 오류다. 자동 인증 완화와 입력은 0회다. | `node scripts/screen/os-test.mjs x11 x11-remote` | 이번 판 미실행: 실제 화면·운영체제 별도 확인 필요 |
| Y52 | [실제 Linux Wayland] 두 표시 변수가 모두 있어도 Wayland 1개를 고른다. XTest와 X11 화면 읽기는 0회다. | `node scripts/screen/os-test.mjs wayland wl-select` | 이번 판 미실행: 실제 화면·운영체제 별도 확인 필요 |
| Y53 | [실제 Linux Wayland] AT가 노출한 앱·창·역할·참조만 반환한다. 비공개 창의 전역 좌표는 0건이다. | `node scripts/screen/os-test.mjs wayland wl-tree` | 이번 판 미실행: 실제 화면·운영체제 별도 확인 필요 |
| Y54 | [실제 Linux Wayland] AT 단추 누르기·값 교체가 각각 1회 관측된다. 포커스 변경 0회다. 키 전송으로 대신하지 않는다. | `node scripts/screen/os-test.mjs wayland wl-background` | 이번 판 미실행: 실제 화면·운영체제 별도 확인 필요 |
| Y55 | [실제 Linux Wayland] AT 메뉴 선택 후 대기가 끝난다. 접근성 스크롤이 지원되는 창은 위치가 바뀐다. AT 미지원 창은 거절한다. | `node scripts/screen/os-test.mjs wayland wl-menu-scroll` | 이번 판 미실행: 실제 화면·운영체제 별도 확인 필요 |
| Y56 | [실제 Linux Wayland] 강제 창 올리기·창별 합성 입력·창 사진 3종은 거절한다. 전체 화면 대체 0회다. | `node scripts/screen/os-test.mjs wayland wl-window-deny` | 이번 판 미실행: 실제 화면·운영체제 별도 확인 필요 |
| Y57 | [실제 Linux Wayland] 포털 세션이 없으면 촬영·키·끌기를 거절한다. 포털 시작·선택창·권한 창은 0회다. | `node scripts/screen/os-test.mjs wayland wl-portal-deny` | 이번 판 미실행: 실제 화면·운영체제 별도 확인 필요 |
| Y58 | [실제 Linux Wayland] 실제 잠금과 잠금 정보 소실을 각각 구분한다. AT를 통한 입력과 화면 읽기는 0회다. | `node scripts/screen/os-test.mjs wayland wl-lock` | 이번 판 미실행: 실제 화면·운영체제 별도 확인 필요 |
| Y59 | [실제 Linux Wayland] 상태 대기 중 사용자 중단 후 1초 안에 조회가 멎는다. 다시 켜기 전 입력과 승인 재사용은 0회다. | `node scripts/screen/os-test.mjs wayland wl-stop` | 이번 판 미실행: 실제 화면·운영체제 별도 확인 필요 |
| Y60 | [실제 Linux Wayland] 기존 스트림 2개의 크기와 배율을 구분한다. 논리 크기 누락·배치 변경 뒤 좌표 입력 0회다. 새 동의 창 0개다. | `node scripts/screen/os-test.mjs wayland wl-stream` | 이번 판 미실행: 실제 화면·운영체제 별도 확인 필요 |
| Y61 | [실제 Linux Wayland] 대상과 배율이 검증된 전면 표적 1개에만 입력한다. 키·끌기 중단 뒤 1초 안에 잔류 0개다. 해제 확인이 끊기면 성공 0건이다. | `node scripts/screen/os-test.mjs wayland wl-input-release` | 이번 판 미실행: 실제 화면·운영체제 별도 확인 필요 |
| Y62 | [실제 Windows] PowerShell 자식 하나가 Add-Type 1회로 요청 2건을 처리한다. 실행 정책 차단 시 우회 실행 0회다. | `node scripts/screen/os-test.mjs windows win-helper` | 이번 판 미실행: 실제 화면·운영체제 별도 확인 필요 |
| Y63 | [실제 Windows] HWND 2개와 UIA 소유자·역할·참조가 맞는다. 사라진 요소와 비밀번호 값 조회를 거절한다. | `node scripts/screen/os-test.mjs windows win-tree` | 이번 판 미실행: 실제 화면·운영체제 별도 확인 필요 |
| Y64 | [실제 Windows] 뒤 창 Invoke와 ValuePattern이 각 1회 반영된다. 포커스 변경 0회다. 무시된 메시지는 성공 0건이다. | `node scripts/screen/os-test.mjs windows win-background` | 이번 판 미실행: 실제 화면·운영체제 별도 확인 필요 |
| Y65 | [실제 Windows] UIA 메뉴 선택 1회 뒤 대기가 일치한다. 확인하지 않은 보내기 항목은 실행 0회다. | `node scripts/screen/os-test.mjs windows win-menu` | 이번 판 미실행: 실제 화면·운영체제 별도 확인 필요 |
| Y66 | [실제 Windows] 같은 권한에서 전면 승인한 문자 삽입과 복원이 확인된다. 전면 전환 거절 시 SendInput 0회다. | `node scripts/screen/os-test.mjs windows win-foreground` | 이번 판 미실행: 실제 화면·운영체제 별도 확인 필요 |
| Y67 | [실제 Windows] 상위 권한 창에 UIA·메시지·합성 입력 모두 0회다. 오류에 대상 앱 이름과 권한 차이가 나온다. | `node scripts/screen/os-test.mjs windows win-uipi` | 이번 판 미실행: 실제 화면·운영체제 별도 확인 필요 |
| Y68 | [실제 Windows] 배율이 다른 모니터 2대와 창 사진의 픽셀 크기가 맞는다. 빈 창 사진을 화면 전체로 대신한 횟수는 0회다. | `node scripts/screen/os-test.mjs windows win-images` | 이번 판 미실행: 실제 화면·운영체제 별도 확인 필요 |
| Y69 | [실제 Windows] 음수 원점의 표적 1개가 맞는다. DPI·창 위치·창 소유자 변경 후 옛 좌표 입력 0회다. | `node scripts/screen/os-test.mjs windows win-dpi` | 이번 판 미실행: 실제 화면·운영체제 별도 확인 필요 |
| Y70 | [실제 Windows] 스크롤 위치와 끌기 도착점이 바뀐다. 제목줄·크기 조절 테두리에서 버튼 누름 0회다. | `node scripts/screen/os-test.mjs windows win-pointer` | 이번 판 미실행: 실제 화면·운영체제 별도 확인 필요 |
| Y71 | [실제 Windows] 키·끌기 중 중단한 뒤 1초 안에 잔류 키·버튼 0개다. 해제 확인 실패 시 다음 입력 0회다. | `node scripts/screen/os-test.mjs windows win-stop` | 이번 판 미실행: 실제 화면·운영체제 별도 확인 필요 |
| Y72 | [실제 Windows] 잠금·보안 데스크톱·세션 0에서 원인이 구분된다. 세 경우 모두 화면 읽기·촬영·입력 0회다. | `node scripts/screen/os-test.mjs windows win-desktop` | 이번 판 미실행: 실제 화면·운영체제 별도 확인 필요 |
| Y73 | [실제 macOS] 시험용으로 만든 창이 아닌 실제 앱(이 시험이 새로 띄운 계산기 같은 기본 앱, 사용자의 앱과 문서는 쓰지 않음)에서 요소 트리를 읽고 단추 1개를 백그라운드로 눌러 표시 값이 바뀐다. 포커스 변경 0회다 | `node scripts/screen/os-test.mjs mac mac-real-app` | 이번 판 미실행: 실제 화면·운영체제 별도 확인 필요 |
| Y74 | [실제 Linux X11] 시험용 창이 아닌 실제 앱(컨테이너에 깐 GTK 계산기나 글 편집기)에서 요소 트리를 읽고 단추 누르기 또는 값 넣기 1회가 반영된다. 포커스 변경 0회다 | `node scripts/screen/os-test.mjs x11 x11-real-app` | 이번 판 미실행: 실제 화면·운영체제 별도 확인 필요 |
| Y75 | [실제 Linux Wayland] 시험용 창이 아닌 실제 앱에서 접근성 정보로 단추 누르기 또는 값 넣기 1회가 반영된다. 시험한 컴포지터 이름이 증거에 있다 | `node scripts/screen/os-test.mjs wayland wl-real-app` | 이번 판 미실행: 실제 화면·운영체제 별도 확인 필요 |
| Y76 | [실제 Windows] 시험용 창이 아닌 실제 앱(메모장이나 계산기)에서 요소 트리를 읽고 값 넣기 또는 단추 누르기 1회가 반영된다. 포커스 변경 0회다. 윈도우 버전이 증거에 있다 | `node scripts/screen/os-test.mjs windows win-real-app` | 이번 판 미실행: 실제 화면·운영체제 별도 확인 필요 |
| Y77 | 앱별 허락: 처음 쓰는 앱은 앱 이름과 할 일을 보여 주고 한 번 묻는다(이번 세션만, 계속 허용, 거절). 계속 허용은 사용자 설정 파일에만 저장되고 모델이 부르는 어떤 도구로도 바뀌지 않는다. 화면이 없으면 미리 허용한 앱만 된다. 암호 칸, 터미널과 실행 창, 보안·권한 설정, 정체를 확인할 수 없는 앱은 허락 여부와 관계없이 거절한다<br>박사님 결정 2026-12-26: 계속 허용은 실행 중에만 유지, 재시작 뒤 다시 묻기 (원문 4004325451190581249) | `bun test --timeout 20000 ./test/screen/app-consent.test.ts`<br>`node scripts/check-screen-persistence.mjs` | FAIL (결정 유지, 기준과 다름) |
| Y78 | 허락한 앱에서 파일 저장, 보내기, 결제, 삭제 무늬의 동작은 막지 않고 실행 직전에 묻는다: 허락하면 1회 실행, 거절하면 0회, 화면이 없으면 거절이다 | `bun test --timeout 20000 ./test/screen/consequential.test.ts` | PASS |
| Y79 | 화면 사진을 모델에 보여 주는 것은 사용자가 그 캡처에 대해 허락한 때만 한다: 사진은 numaru 전용 비공개 폴더에 0600 으로 저장되고 모델은 엔진의 read 도구로 읽으며(엔진 권한 규칙이 거부하면 못 읽음) 세션이 끝나면 지워진다. 허락하지 않으면 사진 경로가 결과에 없다. 모델이 그림을 받지 못하는 경우 결과가 그렇게 말한다 | `bun test --timeout 20000 ./test/screen/capture-share.test.ts`<br>`node scripts/e2e/run.mjs screen-capture-share` | PASS |
| Y80 | Wayland 준비 명령: 사용자가 직접 친 `nmr screen prepare` 만 포털 허락을 요청한다. 모델이 부르는 도구는 포털 창을 띄우지 않는다(요청 0회). 준비가 안 됐거나 컴포지터가 포털을 주지 않으면 이유와 한계를 말하는 오류이고, 설치 문서에 그 한계가 적혀 있다 | `bun test --timeout 20000 ./test/screen/wayland-prepare.test.ts`<br>`node scripts/check-docs.mjs --screen-limits` | PASS |

## Z. 이미지 만들기와 편집

| 번호 | 통과 기준 | 확인 명령 | 상태 |
|---|---|---|---|
| Z1 | `image_generate` 가 그림을 만들어 `.numaru/images/` 아래 PNG 파일로 저장하고 경로와 그림을 돌려준다. 크기와 장수는 한도(장수 4 이하) 안에서만 받는다. 저장 경로는 그 폴더를 벗어나지 못한다 | `bun test --timeout 20000 ./test/image/generate.test.ts` | PASS |
| Z2 | `image_edit` 가 참고 그림(작업 폴더 안의 파일)과 지시로 새 그림을 만들어 저장한다. 작업 폴더 밖의 파일은 참고 그림으로 받지 않는다 | `bun test --timeout 20000 ./test/image/edit.test.ts` | PASS |
| Z3 | 그림 제공자에 닿지 못하거나 그림 모델이 없으면 이유를 말하는 오류 결과다. 엔진 권한 규칙의 거부를 따르고, 코드는 첫 호출 때 불러오며 지시문에 더하는 글이 0자다 | `bun test --timeout 20000 ./test/image/errors.test.ts ./test/image/lazy.test.ts` | PASS |
| Z4 | 실제 opencodex 경로로 그림 1장을 만들고 그 그림을 참고해 1장을 고친다(합 2장). 두 파일이 올바른 PNG 이고 답한 모델 이름이 기록된다 | `node scripts/live/run.mjs image-real` | 이번 판 미실행: 추가 그림 생성 제외 |

