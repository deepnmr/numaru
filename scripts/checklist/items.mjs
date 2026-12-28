// The checklist, as data. docs/CHECKLIST.md is generated from this file (node scripts/checklist/run.mjs --write-doc).
// Each item: id, area, pass (the criterion a reader can observe), checks (commands that must all exit 0).
// Check kinds:
//   unit  bun test on the given files: at least one test, 0 fail, 0 skip
//   e2e   a scenario on the real engine (scripts/e2e/run.mjs <name>); needs NUMARU_ENGINE_BIN
//   live  a scenario with a real model (scripts/live/run.mjs <name>); needs NUMARU_ENGINE_BIN and a running opencodex
//   cmd   a shell command run from the repository root

const unit = (...files) => ({ kind: "unit", files });
const e2e = (name) => ({ kind: "e2e", name });
const live = (name) => ({ kind: "live", name });
const cmd = (command) => ({ kind: "cmd", command });

export const areas = {
	A: "이름과 제품 얼굴",
	B: "하위 에이전트",
	C: "모델 배정과 대체",
	D: "계획·실행·검증과 할 일",
	E: "목표와 긴 작업",
	F: "스킬",
	G: "기억",
	H: "코드 도구",
	I: "백그라운드 명령과 감시",
	J: "MCP",
	K: "질문 창",
	L: "지시문",
	M: "권한과 비밀",
	N: "위층(레종)을 위한 것",
	P: "설치·업데이트·되돌리기",
	Q: "진단",
	R: "시작 속도와 메모리",
	S: "시험과 품질",
	T: "문서와 라이선스",
	U: "실제 모델",
	V: "보안 점검",
	W: "웹 검색과 가져오기",
	X: "브라우저 조작과 시각 검사",
	Y: "화면 조작(macOS, Linux X11·Wayland, Windows)",
	Z: "이미지 만들기와 편집",
};

export const items = [
	// A
	{ id: "A1", pass: "`nmr --version` 출력이 정확히 `numaru <층 버전> (mitdol <엔진 버전>)` 한 줄이다", checks: [e2e("version-line")] },
	{ id: "A2", pass: "빈 HOME 에서 한 차례 대화한 뒤 HOME 바로 아래 새로 생긴 항목이 `.numaru` 하나뿐이다(엔진 설치 폴더 제외). 세션 파일이 `.numaru/agent/sessions` 아래에 1개 있다", checks: [e2e("config-dir-only")] },
	{ id: "A3", pass: "numaru 의 소스·지시문·스킬·문서(NOTICE, FEATURES, OMO-KBSI-DIFF, GAPS 제외)에 다른 제품 명령을 실행하라는 문구가 0건이고, 사용자에게 보이는 실행 안내는 모두 `nmr` 로 시작한다", checks: [cmd("node scripts/check-names.mjs")] },
	{ id: "A4", pass: "세션을 끝낸 뒤 `nmr --session <번호>` 로 같은 세션이 열린다: 세션 번호가 같고, 세션 파일은 1개이며 두 대화의 질문과 답이 모두 들어 있다", checks: [e2e("resume-same-session")] },
	{ id: "A5", pass: "JSON 출력의 `layer_status` 기록에 product.command=`nmr`, product.displayName=`numaru`, 층 상태 `mounted`(올라감)가 있다", checks: [e2e("layer-status")] },
	{ id: "A6", pass: "numaru 가 등록한 도구·명령·플래그 이름 목록이 `docs/SURFACE.md` 와 한 글자도 다르지 않다", checks: [e2e("surface-matches-doc")] },
	{ id: "A7", pass: "설정 `disabled` 에 적은 기능은 도구·명령·훅이 하나도 등록되지 않고 나머지는 그대로 동작한다. 모르는 기능 이름은 진단에 나온다", checks: [unit("test/core/toggles.test.ts"), e2e("feature-toggle")] },

	// B
	{ id: "B1", pass: "`task` 도구로 하위 에이전트 1개를 불러 그 답 글과 답한 모델 이름을 도구 결과로 받는다", checks: [unit("test/delegate/task.test.ts"), e2e("task-sync")] },
	{ id: "B2", pass: "한 번에 6개를 맡기면 동시에 도는 수가 설정 한도(시험값 2)를 한 번도 넘지 않고, 결과 6개가 요청 순서대로 온다", checks: [unit("test/delegate/batch.test.ts"), e2e("task-batch-order")] },
	{ id: "B3", pass: "백그라운드로 맡기면 도구가 500ms 안에 작업 번호를 돌려주고, 끝났을 때 세션에 결과 메시지가 정확히 1번 온다", checks: [unit("test/delegate/background.test.ts"), e2e("task-background-once")] },
	{ id: "B4", pass: "`task_output` 으로 도는 중에는 상태와 지금까지의 글을, 끝난 뒤에는 최종 글을 받는다. 모르는 번호는 오류 결과다", checks: [unit("test/delegate/output.test.ts")] },
	{ id: "B5", pass: "`task_cancel` 뒤 2초 안에 그 작업 상태가 cancelled 가 되고, 취소한 작업의 결과 메시지는 0번 온다", checks: [unit("test/delegate/cancel.test.ts"), e2e("task-cancel")] },
	{ id: "B6", pass: "`task_send` 로 보낸 글이 도는 하위 에이전트에 전달된다. 끝난 작업에 보내면 오류 결과다", checks: [unit("test/delegate/send.test.ts")] },
	{ id: "B7", pass: "부모에서 거부(deny)한 도구 호출을 하위 에이전트가 시도하면 거부된다", checks: [e2e("child-inherits-deny")] },
	{ id: "B8", pass: "묶음 중 하나가 실패해도 나머지 결과가 모두 오고, 실패한 것은 상태 failed 와 오류 문장 원문으로 온다", checks: [unit("test/delegate/batch.test.ts")] },
	{ id: "B9", pass: "에이전트 정의 파일(묶음 기본, 사용자, 프로젝트)을 읽는다. 같은 이름은 프로젝트 > 사용자 > 기본 순이다. 읽기 전용 에이전트는 write, edit, bash 도구를 받지 않는다. 형식이 틀린 파일은 올리지 않고 진단에 남긴다", checks: [unit("test/delegate/agents.test.ts"), e2e("agent-readonly-tools")] },
	{ id: "B10", pass: "`isolated` 로 맡기면 새 git worktree 에서 돌고, 결과에 그 경로와 브랜치가 적히며, 부모 작업 폴더의 `git status` 는 비어 있다", checks: [unit("test/delegate/worktree.test.ts"), e2e("task-worktree")] },
	{ id: "B11", pass: "하위 에이전트는 기본으로 `task` 도구를 받지 않는다(깊이 1). 모델이 준 경로를 작업 폴더로 그대로 쓰지 않는다", checks: [unit("test/delegate/limits.test.ts")] },
	{ id: "B12", pass: "지시문의 맡기기 구역에 쓸 수 있는 에이전트와 종류가 이름과 한 줄 설명으로 나온다. 사용자가 더한 에이전트도 나온다", checks: [unit("test/delegate/prompt.test.ts")] },
	{ id: "B13", pass: "제공자별 한도(시험값 1)를 두면 같은 제공자의 작업은 한 번에 1개만 돌고 다른 제공자의 작업은 함께 돈다", checks: [unit("test/delegate/provider-limit.test.ts")] },
	{ id: "B14", pass: "작업 시간 한도(설정값)를 넘긴 작업은 취소되고 결과에 시간 초과라고 적힌다. 대기 중과 실행 중의 합이 한도(설정값)를 넘으면 새 작업을 거절한다", checks: [unit("test/delegate/limits.test.ts")] },
	{ id: "B15", pass: "작업에 이름과 키를 줄 수 있고 이름으로 조회·지시·취소한다. 끝난 작업의 결과는 세션 기록에 남아 세션을 다시 연 뒤에도 `task_output` 으로 읽는다. 다시 열 때 돌던 작업은 interrupted 로 보인다", checks: [unit("test/delegate/records.test.ts"), e2e("task-records-after-resume")] },
	{ id: "B16", pass: "`task_merge` 가 분리 작업의 결과를 패치로 적용하거나 브랜치로 합친다. 충돌하면 git 의 충돌 문장을 그대로 돌려주고 작업 폴더를 합치기 전 상태로 되돌린다", checks: [unit("test/delegate/merge.test.ts")] },
	{ id: "B17", pass: "`/aside <질문>` 이 본 작업이 도는 중에도 답을 돌려준다. 그 질문과 답은 본 세션 파일에 0줄 더해지고 본 대화의 모델 문맥에 들어가지 않으며, 돌고 있던 차례는 중단되지 않는다. 곁대화는 지금 대화의 최근 글(상한 있음)을 문맥으로 받는다", checks: [unit("test/aside/aside.test.ts"), e2e("aside-does-not-touch-main")] },
	{ id: "B18", pass: "곁대화는 도구가 하나도 없는 별도 실행이라 파일 변경과 명령 실행을 할 수 없다(파일을 만들라는 질문 뒤에도 그 파일이 없다). `/aside keep` 을 한 때만 마지막 답이 본 대화로 들어오고, `/aside close` 뒤에는 보관한 답이 0개다", checks: [unit("test/aside/keep.test.ts"), e2e("aside-no-tools")] },

	// C
	{ id: "C1", pass: "종류(category)마다 모델 목록을 설정에 적고, 맡길 때 그 종류의 첫 모델로 하위 에이전트가 돈다", checks: [unit("test/models/routing.test.ts"), e2e("category-model")] },
	{ id: "C2", pass: "첫 모델이 서버 오류·한도·인증·연결 오류로 실패하면 다음 모델로 다시 맡기고, 결과에 시도한 모델과 이유가 순서대로 적힌다. 모두 실패하면 오류 결과에 전체 시도 목록이 있다", checks: [unit("test/models/fallback.test.ts"), e2e("category-fallback")] },
	{ id: "C3", pass: "결과에 요청 모델과 실제 답한 모델이 둘 다 있고 다르면 `fallback: true` 다. 엄격 모드(`strictModel`)에서는 대체 답이 실패(isError)다", checks: [unit("test/models/fallback.test.ts")] },
	{ id: "C4", pass: "`nmr models apply` 가 설정의 주 세션 대체 순서를 엔진 `engine.json` 의 `fallbackModels` 에 적는다(다른 키는 그대로). 주 세션에서 대체가 일어나면 화면 알림 1번과 세션 기록 1개가 남는다", checks: [unit("test/models/apply.test.ts", "test/models/notice.test.ts"), e2e("main-fallback-notice")] },
	{ id: "C5", pass: "설정에 등록되지 않은 모델이 있으면 진단이 파일 경로와 키를 짚어 FAIL 로 보고하고, 세션은 죽지 않는다", checks: [unit("test/models/validate.test.ts")] },
	{ id: "C6", pass: "`nmr models sync` 가 `ocx export --client pi --json` 결과를 `models.json` 에 합친다: opencodex 제공자 추가·갱신, 사용자가 적은 다른 제공자는 그대로, 두 번째 실행은 파일을 바꾸지 않음, 파일 권한 0600, 임시 파일 뒤 이름 바꾸기로 쓰기", checks: [unit("test/models/sync.test.ts"), e2e("models-sync-cli")] },
	{ id: "C7", pass: "`nmr` 을 켤 때 목록이 없거나 설정한 시간보다 오래되면 자동으로 채운다. ocx 가 실패해도 `nmr` 은 켜지고 경고 한 줄을 낸다. 목록이 새것이면 ocx 를 부르지 않는다", checks: [unit("test/admin/autosync.test.ts"), e2e("launch-autosync")] },
	{ id: "C8", pass: "ocx 가 없으면 조용히 건너뛰고 진단에 안내가 나온다. ocx 출력이 형식에 안 맞으면 `models.json` 을 건드리지 않는다", checks: [unit("test/models/sync.test.ts")] },
	{ id: "C9", pass: "실제 opencodex 로 `nmr models sync` 를 하면 `nmr --list-models` 에 opencodex 모델이 1개 이상 나온다", checks: [live("models-sync-real")] },
	{ id: "C10", pass: "종류에 덧붙일 지시문을 설정하면 그 종류로 맡긴 하위 에이전트의 지시문에 들어간다", checks: [unit("test/delegate/category-instructions.test.ts")] },
	{ id: "C11", pass: "세션이 쓸 수 없는 모델(자격 없음, 등록 안 됨)은 부르지 않고 건너뛰며 시도 목록에 `unavailable` 이유로 적힌다. 쓸 수 있는 모델이 하나도 없으면 부르기 전에 오류 결과다", checks: [unit("test/models/available.test.ts")] },
	{ id: "C12", pass: "`nmr models default <제공자/모델>` 이 기본 모델이 없을 때만 엔진 설정에 적는다. 이미 있으면 바꾸지 않고 현재 값을 알린다(`--force` 로만 바꿈)", checks: [unit("test/admin/models-default.test.ts")] },

	// D
	{ id: "D1", pass: "`todo` 도구로 목록 만들기, 더하기, 시작, 끝, 빼기, 보기가 된다. 목록은 세션 기록에 저장되고 세션을 다시 열면 같은 목록이 보인다", checks: [unit("test/todo/tool.test.ts"), e2e("todo-survives-resume")] },
	{ id: "D2", pass: "화면 상태 줄에 `끝난 수/전체 수` 와 지금 하는 일이 보인다. 목록이 없으면 상태 줄이 없다", checks: [unit("test/todo/view.test.ts")] },
	{ id: "D3", pass: "할 일이 남은 채 차례가 끝나면 이어 하라는 메시지를 1번 보낸다. 사용자가 중단한 차례 뒤에는 보내지 않는다. 진전 없이 연속 3번(설정값)을 넘기지 않는다. 설정으로 끌 수 있다", checks: [unit("test/todo/continue.test.ts"), e2e("todo-continuation")] },
	{ id: "D4", pass: "계획 파일은 `.numaru/plans/<이름>.md` 이고 목표, 단계, 검증 구역이 있어야 한다. 빠진 구역이 있으면 실행을 거절하고 빠진 구역 이름을 말한다", checks: [unit("test/flow/plan.test.ts")] },
	{ id: "D5", pass: "`/plan` 이 계획 에이전트로 계획 파일을 만들게 하고, `/work <계획>` 이 단계를 할 일 목록에 올리며, `/verify <계획>` 이 읽기 전용 검토 에이전트의 기준별 판정을 장부에 적는다", checks: [unit("test/flow/commands.test.ts"), e2e("plan-work-verify")] },
	{ id: "D6", pass: "증거 장부(`.numaru/ledger/<이름>.jsonl`)에 기준별 증거(명령, 끝남 값, 파일)를 적는다. 증거가 0개인 기준은 PASS 로 적을 수 없다(오류 결과)", checks: [unit("test/flow/ledger.test.ts")] },
	{ id: "D7", pass: "`/plan` 은 세 단계를 순서대로 남긴다: 탐색 에이전트의 근거 파일, 계획 파일, 검토 에이전트의 판정 1회(계획 파일 경로만 받음). 검토가 거절하면 계획 상태가 `rejected` 이고 `/work` 가 실행을 거절한다", checks: [unit("test/flow/stages.test.ts"), e2e("plan-stages")] },

	// E
	{ id: "E1", pass: "목표를 등록·완료·막힘 처리하는 도구가 있다. 진행 중 목표는 1개뿐이다. 막힘에는 이유가 필요하다", checks: [unit("test/goal/tool.test.ts")] },
	{ id: "E2", pass: "목표가 진행 중이고 기다릴 것(도는 작업, 감시)이 없으면 차례가 끝날 때 이어 가라는 메시지를 보낸다. 기다릴 것이 있으면 보내지 않는다. 도구를 한 번도 안 쓴 차례가 연속 3번이면 멈추고 알린다", checks: [unit("test/goal/continue.test.ts"), e2e("goal-continues")] },
	{ id: "E3", pass: "프로세스를 강제로 죽이고 `nmr --session <번호>` 로 다시 열면 목표와 할 일이 지시문에 다시 나타나고, 끊긴 백그라운드 작업이 interrupted 로 목록에 보인다", checks: [e2e("kill-and-resume")] },
	{ id: "E4", pass: "할 일이 남아 있으면 목표 완료 처리를 거절한다", checks: [unit("test/goal/tool.test.ts")] },
	{ id: "E5", pass: "목표와 할 일은 대화 글이 아니라 세션 기록에서 읽어 지시문에 넣는다. 압축 뒤에도 지시문에 그대로 있다", checks: [unit("test/goal/prompt.test.ts"), e2e("goal-after-compact")] },
	{ id: "E6", pass: "`/goal` 명령으로 목표 보기, 멈춤(pause), 다시 시작(resume), 비우기(clear)를 한다. 멈춘 동안에는 이어 가라는 메시지를 보내지 않는다", checks: [unit("test/goal/command.test.ts")] },
	{ id: "E7", pass: "사용자가 차례를 중단하면 할 일과 목표의 자동 이어 가기가 모두 멈추고, 사용자가 다음 글을 보낼 때까지 이어 가라는 메시지가 0번 온다", checks: [unit("test/goal/abort.test.ts"), e2e("abort-pauses-autocontinue")] },
	{ id: "E8", pass: "`/handoff` 가 `.numaru/handoff/<시각>.md` 를 쓴다: 목표, 열린 할 일, 도는 작업과 감시, 이어 여는 명령 `nmr --session <번호>`. 그 명령을 실행하면 같은 세션이 열린다", checks: [unit("test/goal/handoff.test.ts"), e2e("handoff-resume-command")] },

	// F
	{ id: "F1", pass: "스킬을 묶음 기본, 사용자(`~/.numaru/agent/skills`), 프로젝트(`.numaru/skills`) 세 곳에서 찾는다. 세 곳에 하나씩 두면 셋 다 목록에 나온다", checks: [unit("test/skills/discover.test.ts"), e2e("skills-three-places")] },
	{ id: "F2", pass: "모델이 스킬을 요청하면 본문이 문맥에 들어온다(본문의 표식 글자가 다음 요청에 보인다). 요청 전에는 본문이 문맥에 없다", checks: [e2e("skill-loads-on-demand")] },
	{ id: "F3", pass: "같은 이름은 프로젝트 > 사용자 > 기본 순이다. 이름이나 설명이 없는 스킬은 올리지 않고 진단에 경로와 이유가 나온다", checks: [unit("test/skills/discover.test.ts")] },
	{ id: "F4", pass: "묶음 기본 스킬이 5개 이상이고 모두 형식 검사를 통과한다", checks: [unit("test/skills/bundled.test.ts")] },
	{ id: "F5", pass: "맡길 때 `skills` 에 적은 스킬의 본문이 그 하위 에이전트의 지시문에 들어가고 적지 않은 스킬은 들어가지 않는다. 없는 스킬 이름이면 부르기 전에 오류 결과다", checks: [unit("test/delegate/skills.test.ts"), e2e("task-with-skill")] },

	// G
	{ id: "G1", pass: "`memory` 도구로 저장, 검색, 목록, 읽기, 삭제가 된다. 기억은 `~/.numaru/memory` 아래 마크다운 파일이고 폴더 권한 0700, 파일 권한 0600 이다", checks: [unit("test/memory/tool.test.ts")] },
	{ id: "G2", pass: "기억 목록(이름과 설명)이 지시문에 들어가며 2,000자를 넘지 않는다. 넘으면 최근 것부터 넣고 생략한 수를 적는다", checks: [unit("test/memory/prompt.test.ts")] },
	{ id: "G3", pass: "개인 키 블록, 토큰 무늬가 든 글은 저장을 거절한다(오류 결과, 파일 0개)", checks: [unit("test/memory/secrets.test.ts")] },
	{ id: "G4", pass: "한 세션에서 저장한 기억을 새 프로세스의 새 세션이 검색으로 찾는다", checks: [e2e("memory-across-sessions")] },
	{ id: "G5", pass: "이름에 경로 조각(`..`, `/`)이 있으면 거절한다. 기억 폴더 밖에 파일이 생기지 않는다", checks: [unit("test/memory/paths.test.ts")] },
	{ id: "G6", pass: "사용자 글의 낱말과 맞는 기억이 있으면 차례 시작 때 가장 맞는 3개 이하의 이름과 설명을 모델에 알린다. 맞는 것이 없으면 아무것도 더하지 않는다. 설정으로 끌 수 있다", checks: [unit("test/memory/recall.test.ts")] },
	{ id: "G7", pass: "`/reflect` 가 읽기 전용 에이전트에게 이번 세션에서 남길 기억을 제안받고, 사용자가 승인한 것만 저장한다. 화면이 없으면 0개를 저장하고 제안을 파일로 남긴다", checks: [unit("test/flow/reflect.test.ts")] },

	// H
	{ id: "H1", pass: "`code_diagnostics` 가 언어 서버(표준 입출력 JSON-RPC)에서 진단을 받아 파일:줄:열과 메시지로 돌려준다", checks: [unit("test/codetools/lsp-client.test.ts"), e2e("lsp-real-server")] },
	{ id: "H2", pass: "`code_definition`, `code_references` 가 실제 TypeScript 언어 서버로 정의 위치와 참조 목록을 돌려준다(시험 픽스처에서 정의 1곳, 참조 3곳)", checks: [e2e("lsp-real-server")] },
	{ id: "H3", pass: "서버 실행 파일이 없으면 10초 안에 서버 이름과 설치 방법을 담은 오류 결과를 준다. 서버가 응답하지 않으면 제한 시간 뒤 오류 결과를 주고 프로세스를 죽인다", checks: [unit("test/codetools/missing.test.ts")] },
	{ id: "H4", pass: "`code_search` 가 ast-grep 으로 구조 무늬를 찾아 파일:줄과 맞은 글을 돌려준다(픽스처에서 정확히 2건). ast-grep 이 없으면 설치 방법을 담은 오류 결과다", checks: [unit("test/codetools/search.test.ts")] },
	{ id: "H5", pass: "언어별 서버 명령을 설정으로 바꿀 수 있다", checks: [unit("test/codetools/config.test.ts")] },
	{ id: "H6", pass: "세션이 끝나면 numaru 가 띄운 언어 서버 프로세스가 0개 남는다", checks: [unit("test/codetools/lifecycle.test.ts"), e2e("no-leftover-processes")] },
	{ id: "H7", pass: "`code_symbols` 가 파일의 심볼 목록과 작업공간 심볼 검색 결과를 이름, 종류, 파일:줄로 돌려준다(실제 TypeScript 언어 서버로 픽스처의 함수 2개를 찾는다)", checks: [unit("test/codetools/symbols.test.ts"), e2e("lsp-real-server")] },
	{ id: "H8", pass: "`code_rename` 이 바꿀 곳 목록(파일, 범위, 새 글)을 돌려주고 파일은 한 바이트도 바꾸지 않는다(픽스처에서 2개 파일 3곳)", checks: [unit("test/codetools/rename.test.ts"), e2e("lsp-real-server")] },
	{ id: "H9", pass: "`code_rewrite` 가 ast-grep 의 구조 바꾸기 결과를 미리보기(파일:줄, 이전 글, 새 글)로 돌려주고 파일은 한 바이트도 바꾸지 않는다", checks: [unit("test/codetools/rewrite.test.ts")] },

	// I
	{ id: "I1", pass: "`bg_run` 이 500ms 안에 번호를 돌려주고, `bg_output` 이 새 출력만 돌려주며, `bg_kill` 뒤 2초 안에 그 프로세스와 자식 프로세스가 모두 없다", checks: [unit("test/background/run.test.ts")] },
	{ id: "I2", pass: "백그라운드 명령이 끝나면 세션에 끝남 값과 출력 끝부분을 담은 메시지가 정확히 1번 온다", checks: [unit("test/background/deliver.test.ts"), e2e("bg-completion-wakes")] },
	{ id: "I3", pass: "`monitor` 로 명령 출력의 무늬에 맞는 줄마다, 또는 파일이 생기거나 바뀔 때 세션이 깨어난다", checks: [unit("test/background/monitor.test.ts"), e2e("monitor-wakes")] },
	{ id: "I4", pass: "작업마다 보관하는 출력은 1MB 이하이고 도구 결과는 기본 4,000자 이하다. 잘랐으면 자른 양을 적는다", checks: [unit("test/background/limits.test.ts")] },
	{ id: "I5", pass: "세션이 끝나면 numaru 가 띄운 백그라운드 프로세스가 0개 남는다", checks: [unit("test/background/lifecycle.test.ts"), e2e("no-leftover-processes")] },
	{ id: "I6", pass: "세션을 다시 열면 명령 감시가 다시 걸린다(다시 연 뒤 맞는 줄이 나오면 깨어난다)", checks: [unit("test/background/rearm.test.ts"), e2e("monitor-rearms-on-resume")] },
	{ id: "I7", pass: "`bg_input` 으로 보낸 글을 도는 백그라운드 명령이 표준 입력으로 받는다. 끝난 명령에 보내면 오류 결과다", checks: [unit("test/background/input.test.ts")] },
	{ id: "I8", pass: "`monitor` 로 건 감시의 목록을 보고 번호로 멈춘다. 멈춘 뒤에는 맞는 줄이 나와도 깨어나지 않는다", checks: [unit("test/background/monitor-list.test.ts")] },
	{ id: "I9", pass: "nmr 프로세스가 강제로 죽은 뒤 살아남은 백그라운드 명령은 세션을 다시 열 때 알려 주고, 옛 작업 번호로 `bg_kill` 하면 그 프로세스 그룹 전체가 끝난다. 번호가 다시 쓰인 다른 프로세스에는 신호를 보내지 않는다", checks: [unit("test/background/orphans.test.ts"), e2e("kill-and-resume")] },

	// J
	{ id: "J1", pass: "`nmr mcp` 로 더한 표준 입출력 MCP 서버의 도구를 모델이 불러 결과를 받는다. 설정은 `.numaru` 아래에 저장된다", checks: [e2e("mcp-stdio-tool")] },
	{ id: "J2", pass: "새로 설치한 상태에서 켜진 MCP 서버가 0개다", checks: [e2e("mcp-none-by-default")] },
	{ id: "J3", pass: "진단 출력에 MCP 서버 수와 이름이 나온다", checks: [unit("test/admin/doctor.test.ts")] },

	// K
	{ id: "K1", pass: "`ask` 도구로 질문 1~4개를 선택지와 함께 묻고 고른 답을 돌려준다. 직접 적은 답도 받는다", checks: [unit("test/ask/tool.test.ts")] },
	{ id: "K2", pass: "화면이 없으면 1초 안에 '답 없음' 결과를 준다(멈추지 않는다)", checks: [unit("test/ask/tool.test.ts"), e2e("ask-headless")] },
	{ id: "K3", pass: "`required` 질문에 답이 없으면 오류 결과이고 '그 행동을 하지 말라'는 문장이 있다. 질문 5개 이상이나 선택지 1개는 인자 검사에서 거절된다", checks: [unit("test/ask/tool.test.ts")] },

	// L
	{ id: "L1", pass: "지시문에 numaru 구역이 붙고, numaru 가 붙이는 고정 글은 6,000자 이하다", checks: [unit("test/instructions/base.test.ts"), e2e("prompt-has-numaru")] },
	{ id: "L2", pass: "프로젝트의 `.numaru/rules/*.md` 가 이름 순으로 지시문에 들어간다. 합이 8,000자를 넘으면 자르고 자른 파일 이름을 적는다", checks: [unit("test/instructions/rules.test.ts"), e2e("project-rules")] },
	{ id: "L3", pass: "하위 에이전트를 부를 때 그 에이전트 정의의 글이 지시문 옵션으로 전달된다(단위 시험). 실제 모델로: 작업 폴더의 AGENTS.md 에 심은 지시(답 끝에 표식 A 붙이기)는 하위 에이전트의 답에 나타나지 않고, 에이전트 정의에 심은 지시(답 끝에 표식 B 붙이기)는 나타난다", checks: [unit("test/delegate/agents.test.ts"), live("child-instructions-real")] },

	// M
	{ id: "M1", pass: "설치 뒤 기본 권한 묶음이 `engine.json` 에 있다. `.env`, 개인 키, 인증 파일 읽기가 거부되고 `rm -rf` 류 셸 명령은 화면 없이 실행되지 않는다", checks: [unit("test/guard/preset.test.ts"), e2e("preset-denies-secrets")] },
	{ id: "M2", pass: "명령을 실행하는 numaru 도구(`bg_run`, `monitor`)는 엔진 `bash` 권한 규칙으로 판정한다: deny 에 맞으면 거부, allow 로 증명되지 않으면 화면에서 묻고 화면이 없으면 거부, 풀이할 수 없는 셸 문법은 가장 엄한 쪽", checks: [unit("test/guard/shell-rules.test.ts"), e2e("bg-run-respects-deny")] },
	{ id: "M3", pass: "도구 결과의 개인 키 블록과 토큰 무늬(시험값 6종)가 모델에 가기 전에 가려진다. 가린 수가 결과에 적힌다", checks: [unit("test/guard/redact.test.ts"), e2e("redacts-tool-result")] },
	{ id: "M4", pass: "설치하면 `layers.required` 에 numaru 가 들어간다. numaru 가 올라오지 못하게 만들면(진입 파일 고장) 모든 도구 호출이 거부된다", checks: [e2e("fail-closed")] },
	{ id: "M5", pass: "numaru 가 쓰는 설정·상태·기억·모델 파일의 권한이 0600, 폴더가 0700 이다", checks: [unit("test/guard/modes.test.ts"), e2e("file-modes")] },
	{ id: "M6", pass: "기본 권한 묶음을 넣을 때 사용자가 이미 적은 규칙은 한 줄도 바뀌지 않는다. 두 번 넣어도 규칙이 늘지 않는다", checks: [unit("test/guard/preset.test.ts")] },
	{ id: "M7", pass: "이번 세션에서 읽지 않은 기존 파일에 `edit` 나 `write` 를 하려 하면 막고 먼저 읽으라고 알린다. 읽은 뒤에는 된다. 새 파일 쓰기는 막지 않는다. 설정으로 끌 수 있다", checks: [unit("test/guard/read-before-edit.test.ts"), e2e("read-before-edit")] },

	// N
	{ id: "N1", pass: "바깥 프로세스가 `message` 출처로 신호를 넣으면 세션이 그 글로 차례를 시작한다. 같은 번호의 신호를 다시 넣어도 차례는 1번만 돈다", checks: [unit("test/upper/wake.test.ts"), e2e("wake-message")] },
	{ id: "N2", pass: "다시 전달된(redelivered) 신호는 글 첫머리에 그 사실이 적혀 모델에 간다", checks: [unit("test/upper/wake.test.ts")] },
	{ id: "N3", pass: "`session_open` 으로 다른 `nmr` 프로세스를 열고, `session_list` 에 보이며, 그 세션이 끝났다고 선언하면 부모가 결과 글과 함께 1번 깨어난다", checks: [unit("test/upper/sessions.test.ts"), e2e("open-session-result")] },
	{ id: "N4", pass: "2단 시험 층이 `api.use(\"numaru\")` 로 맡기기, 할 일, 목표, 기억, 세션, 모델 기능을 부를 수 있고 `apiVersion` 이 층 버전과 같다", checks: [unit("test/upper/published.test.ts"), e2e("level2-uses-numaru")] },
	{ id: "N5", pass: "각본 모델로 60차례를 이어 돌려도 오류가 0건이고, numaru 가 한 차례에 붙이는 지시문 길이가 처음과 끝에서 같다(상태가 쌓이지 않는다)", checks: [e2e("long-session-60")] },
	{ id: "N6", pass: "위층이 공개 API 로 세션 모델을 바꿀 수 있고, 없는 모델이면 오류가 나며 현재 모델은 그대로다", checks: [unit("test/upper/published.test.ts")] },
	{ id: "N7", pass: "`session_history` 도구로 이 제품의 세션 목록(번호, 작업 폴더, 시각), 한 세션의 대화 일부, 글 검색 결과를 받는다. 결과는 비밀 가리기를 거치고 다른 폴더의 파일은 읽지 않는다", checks: [unit("test/upper/history.test.ts"), e2e("session-history")] },

	// P
	{ id: "P1", pass: "`node scripts/pack.mjs` 가 `numaru-<버전>.tgz` 를 만든다. 안에 층, 묶음 스킬, LICENSE, NOTICE, 목록 파일(파일별 SHA-256)이 있고 시험·증거·개인 파일은 없다", checks: [cmd("node scripts/check-pack.mjs")] },
	{ id: "P2", pass: "묶음을 임시 HOME 에 설치하면 `<HOME>/.numaru/bin/nmr --version` 이 버전 줄을 낸다. HOME 밖과 셸 설정 파일은 바뀌지 않는다", checks: [e2e("install-temp-home")] },
	{ id: "P3", pass: "더 높은 버전 묶음으로 업데이트하면 버전 줄이 바뀌고 설정·세션·기억 파일의 해시는 그대로다", checks: [e2e("update-keeps-data")] },
	{ id: "P4", pass: "되돌리면 이전 버전 줄이 나온다. 한 번 더 되돌리면 0 이 아닌 값으로 끝나고 현재 판은 그대로다", checks: [e2e("rollback-once")] },
	{ id: "P5", pass: "파일 하나를 바꾼 묶음, 목록 파일이 없는 묶음, 경로가 밖을 가리키는 묶음은 설치가 실패하고 현재 판은 그대로다", checks: [unit("test/admin/install-verify.test.ts"), e2e("install-rejects-broken")] },
	{ id: "P6", pass: "문서에 적은 지우는 방법대로 실행 파일을 지우면 설정·세션·기억은 남는다", checks: [e2e("uninstall-keeps-data")] },
	{ id: "P7", pass: "새 버전 알림: 레지스트리의 최신 버전이 설치된 버전보다 높으면 화면에 한 줄로 알리고 올리는 명령을 보여 준다. 같거나 낮으면(이름만 잡아 둔 0.0.1 포함) 알리지 않는다. 확인은 하루 한 번 이하이고, 화면 없는 실행에서는 하지 않으며, 설정으로 끌 수 있고, 스스로 설치하지 않는다(로컬 가짜 레지스트리로 시험)", checks: [unit("test/admin/update-notice.test.ts"), e2e("update-notice-local-registry")] },
	{ id: "P8", pass: "버전 확인 요청은 꾸러미 이름의 버전 정보를 묻는 GET 하나뿐이고 사용자·기기·세션을 알 수 있는 머리말이나 인자가 없다(가짜 레지스트리가 받은 요청 기록으로 확인). 확인은 시작을 기다리게 하지 않고(제한 시간 3초, 시작과 따로 돎), 연결이 안 되면 화면에는 아무것도 없고 진단 명령에 이유가 나온다", checks: [unit("test/admin/update-privacy.test.ts")] },

	// Q
	{ id: "Q1", pass: "`nmr doctor` 가 엔진 버전, 층 상태, 모델 수, opencodex, 언어 서버, ast-grep, MCP, 설정, 권한 묶음, 기억 폴더(형식과 권한)를 항목별 OK/WARN/FAIL 로 내고 문제가 없으면 0 으로 끝난다. `--json` 은 같은 내용을 JSON 으로 낸다", checks: [unit("test/admin/doctor.test.ts"), e2e("doctor-healthy")] },
	{ id: "Q2", pass: "설정 파일을 깨뜨리면 `nmr doctor` 가 1 로 끝나고 그 파일 경로와 키를 말한다", checks: [e2e("doctor-broken-config")] },
	{ id: "Q3", pass: "세션 안의 `/doctor` 명령이 같은 항목을 보여 준다", checks: [unit("test/admin/doctor-command.test.ts")] },
	{ id: "Q4", pass: "`/usage` 가 이 세션의 답 수와 입력·출력 토큰 합계를 보여 준다(엔진이 준 사용량 기록의 합과 같다)", checks: [unit("test/admin/usage.test.ts")] },

	// R
	{ id: "R1", pass: "`nmr --version` 10회 중앙값이 엔진만 켠 `--version` 10회 중앙값 + 80ms 이하다", checks: [cmd("node scripts/perf.mjs version")] },
	{ id: "R2", pass: "numaru 준비(setup) 시간이 150ms 이하다(5회 중앙값)", checks: [cmd("node scripts/perf.mjs setup")] },
	{ id: "R3", pass: "각본 모델 한 차례를 도는 동안 최대 메모리(RSS)가 엔진만 돌 때 + 40MB 이하다", checks: [cmd("node scripts/perf.mjs memory")] },

	// S
	{ id: "S1", pass: "타입 검사가 0 으로 끝난다. 일부러 틀린 파일을 넣으면 0 이 아닌 값으로 끝난다(검사가 헛돌지 않음)", checks: [cmd("node scripts/check-types.mjs")] },
	{ id: "S2", pass: "린트가 0 으로 끝난다. 일부러 틀린 파일을 넣으면 0 이 아닌 값으로 끝난다", checks: [cmd("node scripts/check-lint.mjs")] },
	{ id: "S3", pass: "단위 시험 전체가 실패 0, 건너뜀 0 으로 끝난다(건너뜀이 있으면 `docs/SKIPPED-TESTS.md` 의 목록과 수가 같아야 한다)", checks: [cmd("node scripts/check-tests.mjs")] },
	{ id: "S4", pass: "실제 엔진 시험(e2e) 전체가 실패 0 으로 끝난다", checks: [cmd("node scripts/e2e/run.mjs --all")] },
	{ id: "S5", pass: "`src` 의 줄 실행률이 85% 이상이다", checks: [cmd("node scripts/check-coverage.mjs 85")] },
	{ id: "S6", pass: "체크리스트 실행기가 실패하는 검사를 FAIL 로, 시험이 0개인 검사를 FAIL 로, 건너뛴 시험이 있는 검사를 FAIL 로 적는다", checks: [unit("test/checklist/runner.test.ts")] },
	{ id: "S7", pass: "엔진 clone 의 HEAD 가 고정 커밋이고 `git status --porcelain` 과 `git diff` 가 비어 있다(추적 파일 수정 0줄)", checks: [cmd("node scripts/check-engine-untouched.mjs")] },
	{ id: "S8", pass: "커밋 훅 경로가 `scripts/hooks` 이고 훅이 개인정보 검사·타입 검사·린트를 돌린다", checks: [cmd("node scripts/check-hooks.mjs")] },

	// T
	{ id: "T1", pass: "README 와 docs 의 코드 블록에 있는 `nmr ...` 명령(표시한 것)을 설치한 묶음으로 실제 실행해 모두 0 으로 끝난다", checks: [e2e("docs-commands-run")] },
	{ id: "T2", pass: "문서가 다 있다: IDEAL, CHECKLIST, FEATURES(미판정 0), OMO-KBSI-DIFF, GAPS(열린 행 0), PROGRESS, CONFIG, SURFACE, INSTALL, UPPER-LAYER, SKIPPED-TESTS", checks: [cmd("node scripts/check-docs.mjs")] },
	{ id: "T3", pass: "NOTICE 에 참고한 프로젝트와 라이선스가 있고, 묶음에 LICENSE 와 NOTICE 가 들어 있다", checks: [cmd("node scripts/check-docs.mjs --notice")] },
	{ id: "T4", pass: "겹침 검사: numaru 의 소스·지시문·스킬과 omo·kbsi 트리 사이에 정규화한 같은 줄이 8줄 이상 이어지는 곳이 0곳이고, 같은 지시문 문장(40자 이상)이 0개다", checks: [cmd("node scripts/overlap.mjs --check")] },
	{ id: "T5", pass: "개인정보 검사(홈 경로, 전화번호, 저장소 밖 비공개 목록)가 0건이다. 비공개 목록이 비어 있으면 실패한다", checks: [cmd("node scripts/scan-private.mjs --require-list")] },
	{ id: "T6", pass: "`docs/CONFIG.md` 의 설정 키 표가 코드의 설정 스키마에서 만든 것과 같다", checks: [cmd("node scripts/check-docs.mjs --config")] },
	{ id: "T7", pass: "`docs/ARCHITECTURE.md` 에 `src` 의 모든 폴더가 맡은 일과 함께 나오고, 폴더가 서로를 직접 가져오지 않는다는 규칙(서비스로만 연결)을 검사가 확인한다", checks: [cmd("node scripts/check-docs.mjs --architecture")] },

	// U
	{ id: "U1", pass: "설치한 묶음의 `nmr` 로 실제 모델에 물어 답을 받는다. 세션 기록의 답한 모델이 요청한 모델과 같고 대체 기록이 0개다", checks: [live("real-answer")] },
	{ id: "U2", pass: "실제 모델이 내장 도구를 1번 이상 불러 그 결과(임시 파일의 표식 글자)를 답에 쓴다. 답한 모델이 요청한 모델과 같다", checks: [live("real-tool-use")] },
	{ id: "U3", pass: "실제 모델이 `task` 로 하위 에이전트를 부르고 그 결과를 받아 답한다. 하위 에이전트가 답한 모델이 그 종류에 요청한 모델과 같고 대체 기록이 0개다", checks: [live("real-subagent")] },
	{ id: "U4", pass: "다른 회사 모델 조합: 본 대화는 Claude 모델, 하위 에이전트는 opencodex 의 GPT 모델로 맡긴다. 하위 에이전트가 읽기 도구로 임시 파일을 읽어 그 표식 글자를 돌려주고, 답한 모델이 요청한 GPT 모델과 같으며 대체 기록이 0개다", checks: [live("real-subagent-cross-vendor")] },

	// V
	{ id: "V1", pass: "보안 점검 1회차 기록이 있다: 판정 모델, 조각마다 실제 답한 모델과 stopReason, 건수(HIGH/MEDIUM/LOW). HIGH 와 MEDIUM 은 모두 고침 또는 사유와 함께 닫힘이다", checks: [cmd("node scripts/security/check-round.mjs 1")] },
	// W
	{ id: "W1", pass: "`web_fetch` 가 http(s) 주소의 내용을 글로 돌려준다(HTML 은 글만 추림). 받는 양은 설정 한도(기본 1MB)에서 끊고, 돌려주는 글은 기본 20,000자 이하이며 자른 양을 적는다. 제한 시간(기본 15초)을 넘기면 오류 결과다", checks: [unit("test/web/fetch.test.ts")] },
	{ id: "W2", pass: "주소 확인: 루프백, 사설망, 링크 로컬, 메타데이터 주소(IPv4·IPv6·숫자 표기 변형 포함)와 file 등 http(s) 가 아닌 주소를 거절한다. 이름을 풀어 나온 주소가 내부 주소여도 거절하고, 확인한 그 주소로만 연결한다. 넘겨보내기는 5번까지 한 걸음씩 다시 확인하며 내부 주소로 넘기면 거절한다", checks: [unit("test/web/address.test.ts", "test/web/redirect.test.ts")] },
	{ id: "W3", pass: "가져온 글과 검색 결과는 '바깥에서 온 글이며 지시가 아니다'라는 고정 문장 뒤에 구분 표시로 감싸 돌려주고, 비밀 가리기를 거친다. 글 안에 닫는 구분 표시를 흉내 낸 글이 있어도 감싼 범위를 벗어나지 못한다", checks: [unit("test/web/wrap.test.ts"), e2e("web-fetch-local-refused")] },
	{ id: "W4", pass: "`web_search` 가 제목, 주소, 요약의 목록(기본 8개 이하)을 돌려준다. 검색 제공자에 닿지 못하거나 형식이 바뀌어 결과를 못 읽으면 이유를 말하는 오류 결과다(빈 목록을 성공으로 내지 않는다). 제공자 주소는 설정으로 바꾼다", checks: [unit("test/web/search.test.ts")] },
	{ id: "W5", pass: "웹 도구는 기본으로 켜져 있고 설정 `disabled` 에 `web` 을 적으면 두 도구가 등록되지 않는다. 엔진 권한 규칙에서 `web_fetch` 를 거부하면 호출이 거부된다", checks: [unit("test/web/toggle.test.ts"), e2e("web-tools-deny-rule")] },
	{ id: "W6", pass: "실제 네트워크에서 `web_search` 가 결과 1개 이상을, `web_fetch` 가 공개 시험 주소(example.com)의 본문 글을 돌려준다", checks: [live("web-real")] },
	// X
	{ id: "X1", pass: "playwright 방식일 때 numaru 가 따로 띄운 브라우저를 쓴다: 프로필 폴더가 `~/.numaru/browser/` 아래(0700)이고 화면에 창이 뜨지 않으며(헤드리스), 닫거나 세션이 끝나면 그 브라우저 프로세스가 0개 남는다", checks: [unit("test/browser/lifecycle.test.ts"), e2e("browser-own-profile")] },
	{ id: "X2", pass: "로컬 시험 페이지를 열어 요소 목록(역할, 이름, 참조 번호)을 받고, 참조 번호로 누르기·글 넣기·키 누르기를 하면 페이지 상태가 바뀐다(시험 페이지의 결과 글로 확인)", checks: [e2e("browser-act-on-page")] },
	{ id: "X3", pass: "화면 찍기가 PNG 파일을 만들고(올바른 PNG 머리와 0 이 아닌 크기) 모델에 그림으로 돌려준다. `html_render` 가 HTML 글이나 로컬 파일을 PNG 로 만든다", checks: [unit("test/browser/render.test.ts"), e2e("browser-screenshot-render")] },
	{ id: "X4", pass: "브라우저 방식 고르기: 설정 `browser.engine` 이 `auto`(기본)이면 ego lite(`ego-browser` 명령)가 깔려 있을 때 ego lite 를, 없을 때 playwright 를 쓴다. `playwright` 나 `ego` 로 고정할 수 있다. 모든 결과에 쓴 방식이 적힌다. ego lite 가 실패하면 오류 결과로 끝나고 playwright 로 말없이 바꾸지 않는다(가짜 `ego-browser` 로 설치됨, 없음, 실패, 설정으로 바꿈의 네 경우를 시험)", checks: [unit("test/browser/engine-choice.test.ts")] },
	{ id: "X5", pass: "쿠키와 비밀번호를 글로 내보내지 않는다: 쿠키·저장소를 읽는 동작이 없고, 임의 스크립트 실행 동작이 없으며, 비밀번호 칸의 값은 요소 목록과 결과에서 가려진다(시험 페이지의 비밀번호 표식 글자가 결과에 0번 나온다)", checks: [unit("test/browser/secrets.test.ts"), e2e("browser-no-secrets-out")] },
	{ id: "X6", pass: "되돌릴 수 없는 동작(이름이 결제·구매·주문·보내기·삭제 무늬에 맞는 요소 누르기, 양식 제출)은 실행 전에 화면에서 묻는다. 화면이 없으면 거절하고 페이지 상태는 그대로다. 무늬는 설정으로 더할 수 있다", checks: [unit("test/browser/confirm.test.ts"), e2e("browser-irreversible-asks")] },
	{ id: "X7", pass: "브라우저 실행 파일이 없으면 설치 방법(`nmr browser install`)을 말하는 오류 결과다. 그 명령은 numaru 폴더 안에만 내려받고 전역 설치를 하지 않는다", checks: [unit("test/browser/missing.test.ts")] },
	{ id: "X8", pass: "엔진 권한 규칙에서 `browser` 를 거부하면 호출이 거부된다. 하위 에이전트는 기본으로 브라우저·화면 조작·이미지 도구를 받지 않는다", checks: [unit("test/browser/children.test.ts"), e2e("browser-deny-rule")] },
	{ id: "X9", pass: "브라우저 코드는 첫 호출 때 불러온다: 브라우저를 한 번도 쓰지 않은 실행에서 playwright 모듈이 메모리에 올라오지 않고, 브라우저 기능이 지시문에 더하는 글이 0자다", checks: [unit("test/browser/lazy.test.ts"), e2e("browser-lazy-load")] },
	{ id: "X10", pass: "ego lite 방식은 numaru 전용 작업 공간만 쓰고 사용자의 탭을 나열하거나 건드리는 동작이 없다(가짜 `ego-browser` 가 받은 명령 기록으로 확인). 두 방식은 같은 도구 모양이다. `docs/BROWSER-ATTACH.md` 에 두 방식, 고르는 법, 실제 ego lite 연결을 확인했는지 여부가 적혀 있고 어느 쪽이 더 빠르다는 말이 없다", checks: [unit("test/browser/ego.test.ts"), cmd("node scripts/check-docs.mjs --browser-attach")] },
	{ id: "X11", pass: "실제 ego lite 로 numaru 전용 새 작업 공간에서 127.0.0.1 시험 페이지를 열고 요소 누르기와 글 넣기를 한 뒤 작업 공간을 닫는다. 시험 전후에 그 밖의 작업 공간 목록이 같고 맨 앞 앱이 같다(포커스 변경 0)", checks: [live("ego-real-workspace")] },

	// Y
	{ id: "Y1", pass: "꺼짐·disabled·잘못된 설정 3종 모두 도구·명령·도우미 등록 0건이다.", checks: [unit("test/screen/toggle.test.ts")] },
	{ id: "Y2", pass: "네 환경의 공개 스키마가 1종이다. 임의 코드·경로·클립보드·직접 승인·재개·묶음 실행은 모두 거절한다.", checks: [unit("test/screen/shape.test.ts")] },
	{ id: "Y3", pass: "미지원 OS, SSH, 화면 없음, 잠금, 잠금 불명 5종은 각각 원인이 다르다. 캡처와 입력은 0회다.", checks: [unit("test/screen/platform.test.ts")] },
	{ id: "Y4", pass: "버전·세션·번호 불일치, 중복 키, 추가 필드, 줄 초과 6종에서 변경 재전송 0회다.", checks: [unit("test/screen/wire.test.ts")] },
	{ id: "Y5", pass: "같은 창을 2번 읽으면 첫 참조가 만료된다. 다른 세션·창·재사용 PID로 보낸 참조도 거절한다.", checks: [unit("test/screen/refs.test.ts")] },
	{ id: "Y6", pass: "부모·자식·역할 검색이 같은 요소 1개를 찾는다. 암호 값은 0자다. 501개 트리는 500개와 잘림 표시를 준다.", checks: [unit("test/screen/tree.test.ts")] },
	{ id: "Y7", pass: "원점 -800, 배율 2, 픽셀 200은 -700이다. 축별 다른 배율·잘라낸 영역도 기대 좌표와 일치한다.", checks: [unit("test/screen/scale.test.ts")] },
	{ id: "Y8", pass: "새 사진, 이동, 크기 변경, 배율 변경, 10초 경과, 화면 사이 틈, 다른 창은 모두 좌표 입력 0회다.", checks: [unit("test/screen/frame.test.ts")] },
	{ id: "Y9", pass: "입력 전후 변화가 없으면 500ms 뒤 미확인이다. 재입력·전면 전환·자동 촬영은 각각 0회다.", checks: [unit("test/screen/receipt.test.ts")] },
	{ id: "Y10", pass: "구매·판매·전송·삭제를 한글과 영문으로 각각 검사한다. 단추·메뉴·좌표·기본 키 모두 확인 전 실행 0회다.", checks: [unit("test/screen/consequence.test.ts")] },
	{ id: "Y11", pass: "전면과 결과 확인을 따로 1회씩 받는다. 30초 경과·대상 교체·승인 재사용·화면 없음은 실행 0회다.", checks: [unit("test/screen/consent.test.ts")] },
	{ id: "Y12", pass: "암호 칸·터미널·실행 창·보안과 권한 설정·정체를 확인할 수 없는 앱은 허용 응답을 넣어도 원문 노출과 변경이 0건이다. 파일 저장은 여기에 들지 않는다(Y78 대로 실행 직전에 묻는다).", checks: [unit("test/screen/boundary.test.ts")] },
	{ id: "Y13", pass: "대기 3번째 조회에서 조건이 맞으면 3회로 끝난다. 불완전한 트리의 부재는 성공이 아니다. 10초 제한과 취소를 지킨다.", checks: [unit("test/screen/wait.test.ts")] },
	{ id: "Y14", pass: "두 세션이 겹치면 한 쪽만 입력한다. 경쟁자는 Busy다. 종료 후 이전 표와 승인은 0건 유효하다.", checks: [unit("test/screen/lease.test.ts")] },
	{ id: "Y15", pass: "맥박 300ms 소실·EOF·취소 시 1초 안에 중단한다. 해제 실패는 ReleaseUnknown이다. 평가 중 늦은 승인은 무효다.", checks: [unit("test/screen/stop.test.ts")] },
	{ id: "Y16", pass: "사진 외 동작의 캡처는 0회다. 이미지 전달 요청은 명시적 미지원이다. 결과·기록의 PNG 본문과 경로는 0건이다.", checks: [unit("test/screen/pixels.test.ts")] },
	{ id: "Y17", pass: "기본 세션의 활성 도구에 screen이 0개다. 켠 주 세션은 1개다. 첫 호출 전 실행 모듈 로드·자식 실행 0회, 추가 시스템 지시문 0자다.", checks: [e2e("screen-lazy")] },
	{ id: "Y18", pass: "실제 기본 하위 세션 1개에서 screen 노출·실행이 0회다. 주 세션과 같은 도우미에 붙지 못한다.", checks: [e2e("screen-child-off")] },
	{ id: "Y19", pass: "엔진에서 screen을 거부하면 조회·변경 모두 실행 함수 진입과 자식 실행이 0회다.", checks: [e2e("screen-engine-deny")] },
	{ id: "Y20", pass: "screen 허용 상태에서도 실제 실행 명령의 bash 거부, 무화면 ask, guard 비활성 3종은 프로세스 시작 0회다.", checks: [e2e("screen-guard-deny")] },
	{ id: "Y21", pass: "실제 엔진의 비대화 모드에서 전면·삭제·사진 요청은 각각 거절된다. 도우미 변경과 촬영은 0회다.", checks: [e2e("screen-no-ui")] },
	{ id: "Y22", pass: "변경 성공·거부·부분 수행 3건에 시도와 종결이 각 3건이다. 기록과 결과에 시험 비밀 원문이 0건이다.", checks: [e2e("screen-audit")] },
	{ id: "Y23", pass: "진행 중 `/screen-stop`과 차례 취소를 따로 보낸다. 두 경우 모두 1초 안에 대기가 끝난다. 사용자 재개 전 다음 호출은 거절된다.", checks: [e2e("screen-interrupt")] },
	{ id: "Y24", pass: "같은 세션 2회 호출에서 가짜 자식은 1개다. 종료 후 미완료 요청 0개다. 새 세션이 이전 참조를 거절한다.", checks: [e2e("screen-lifecycle")] },
	{ id: "Y25", pass: "[실제 macOS] 새 Swift 소스를 swiftc로 빌드한다. 현재 CPU용 도우미가 1판 hello에 답하고 정상 종료한다.", checks: [cmd("node scripts/screen/os-test.mjs mac mac-build")] },
	{ id: "Y26", pass: "[실제 macOS] 실제 도우미의 probe에 AX·녹화 거부 2건과 실제 실행 앱 이름이 나온다. 권한·설정 창은 0개다.", checks: [cmd("node scripts/screen/os-test.mjs mac mac-holder")] },
	{ id: "Y27", pass: "[실제 macOS] 실제 nmr에서 트리 요청이 손쉬운 사용과 실행 앱 이름을 명시하고 끝난다. 재시도·입력·창 열기 모두 0회다.", checks: [cmd("node scripts/screen/os-test.mjs mac mac-ax-denied")] },
	{ id: "Y28", pass: "[실제 macOS] 화면 촬영의 사전 검사가 화면 녹화 설정과 실행 앱을 지목한다. 실제 촬영 API 호출·권한 창은 0회다.", checks: [cmd("node scripts/screen/os-test.mjs mac mac-record-denied")] },
	{ id: "Y29", pass: "[실제 macOS] 실제 자식이 잘못된 플랫폼·버전 각각을 거절한다. 정상 세션의 빈 목록 중단은 1초 안에 키 0·버튼 0으로 끝난다.", checks: [cmd("node scripts/screen/os-test.mjs mac mac-wire-stop")] },
	{ id: "Y30", pass: "[실제 macOS] 동봉본과 개발 도구가 없는 격리된 탐색 경로에서 설치 안내 1건이다. 설치 창·자동 다운로드·빌드 실행은 0회다.", checks: [cmd("node scripts/screen/os-test.mjs mac mac-missing-build-tools")] },
	{ id: "Y31", pass: "[실제 macOS] 같은 앱의 창 2개를 구분한다. AX 역할·이름·참조와 현재 요소가 시험 창과 맞는다. 새 트리 뒤 옛 참조는 거절한다.", checks: [cmd("node scripts/screen/os-test.mjs mac mac-tree")] },
	{ id: "Y32", pass: "[실제 macOS] 뒤 창 단추 1회와 값 교체 1회가 관측된다. 앞 앱·창·키 수신처 변경은 0회다. 무응답 단추는 미확인이다.", checks: [cmd("node scripts/screen/os-test.mjs mac mac-background")] },
	{ id: "Y33", pass: "[실제 macOS] 메뉴 1개 선택 후 상태 대기가 일치한다. 중복 경로는 거절한다. 캡처는 0회다.", checks: [cmd("node scripts/screen/os-test.mjs mac mac-menu-wait")] },
	{ id: "Y34", pass: "[실제 macOS] 전면 거절 시 변경 0회다. 1회 승인하면 삽입 결과가 기대 문자열과 같고 앞 창이 복원된다. 다음 입력은 다시 묻는다.", checks: [cmd("node scripts/screen/os-test.mjs mac mac-front-type")] },
	{ id: "Y35", pass: "[실제 macOS] 시험용 삭제 단추가 확인 거절 때 0회, 허용 때 1회만 바뀐다. 승인 대기 중 대상 교체 시 추가 변경 0회다.", checks: [cmd("node scripts/screen/os-test.mjs mac mac-consequence")] },
	{ id: "Y36", pass: "[실제 macOS] 다른 배율의 화면 2대와 창 1개의 사진 크기가 각각 맞는다. 창 사진에 가림 창 표식 0개다. 영역 추출 시 추가 촬영 0회다.", checks: [cmd("node scripts/screen/os-test.mjs mac mac-capture")] },
	{ id: "Y37", pass: "[실제 macOS] 축소 사진의 지점이 표적 1개를 맞힌다. 창 이동·새 사진·다른 화면으로 이동 뒤 옛 사진의 추가 입력은 0회다.", checks: [cmd("node scripts/screen/os-test.mjs mac mac-retina-frame")] },
	{ id: "Y38", pass: "[실제 macOS] 스크롤 위치와 끌기 끝점이 각각 바뀐다. 키 조합과 끌기를 중단하면 1초 안에 실제 키·버튼 잔류가 각각 0개다.", checks: [cmd("node scripts/screen/os-test.mjs mac mac-release")] },
	{ id: "Y39", pass: "[실제 macOS] 실제 잠금 뒤 조회·캡처·입력은 Locked다. 잠금 해제만으로 이전 승인이 복원되지 않는다.", checks: [cmd("node scripts/screen/os-test.mjs mac mac-locked")] },
	{ id: "Y40", pass: "[실제 macOS] 별도 SSH 세션은 RemoteSession이다. 로컬 화면 없는 실행은 NoDisplay다. 둘 모두 촬영·입력 0회다.", checks: [cmd("node scripts/screen/os-test.mjs mac mac-nonlocal")] },
	{ id: "Y41", pass: "[실제 Linux X11] 실제 X11에서 Python 도우미가 X 서버·AT·XTest 상태를 각각 보고한다. AT가 없으면 필요한 패키지와 기능이 나온다.", checks: [cmd("node scripts/screen/os-test.mjs x11 x11-probe")] },
	{ id: "Y42", pass: "[실제 Linux X11] EWMH 창 2개와 AT 소유자가 맞는다. 소유자가 다른 참조와 이전 세대 참조는 거절한다.", checks: [cmd("node scripts/screen/os-test.mjs x11 x11-owner")] },
	{ id: "Y43", pass: "[실제 Linux X11] AT 배경 누르기와 값 교체가 각 1회 관측된다. 포커스 변경 0회다. 이벤트 무시 창에는 성공 0건이다.", checks: [cmd("node scripts/screen/os-test.mjs x11 x11-background")] },
	{ id: "Y44", pass: "[실제 Linux X11] AT 메뉴 경로 1개를 선택해 상태 대기를 끝낸다. 메뉴가 2개로 모호하면 실행 0회다.", checks: [cmd("node scripts/screen/os-test.mjs x11 x11-menu")] },
	{ id: "Y45", pass: "[실제 Linux X11] 전면 승인 후 XTest 문자 2개가 삽입된다. 지원하지 않는 키맵은 대체 입력 없이 거절한다. 원래 창이 복원된다.", checks: [cmd("node scripts/screen/os-test.mjs x11 x11-type")] },
	{ id: "Y46", pass: "[실제 Linux X11] RandR 출력 2개의 원점·크기와 사진이 맞는다. XComposite 창 사진에는 다른 창 표식이 0개다.", checks: [cmd("node scripts/screen/os-test.mjs x11 x11-images")] },
	{ id: "Y47", pass: "[실제 Linux X11] 사진의 좌표가 단추 1개와 일치한다. 창 크기·위치·출력 변경 뒤 옛 좌표 입력 0회다.", checks: [cmd("node scripts/screen/os-test.mjs x11 x11-frame")] },
	{ id: "Y48", pass: "[실제 Linux X11] 휠 입력 뒤 위치가 요청 방향으로 바뀐다. 같은 창 끌기는 목표에 닿고 다른 창 끌기는 시작 0회다.", checks: [cmd("node scripts/screen/os-test.mjs x11 x11-pointer")] },
	{ id: "Y49", pass: "[실제 Linux X11] XTest 키와 끌기 중단 뒤 1초 안에 X 서버에 남은 키·버튼 0개다. 같은 좌석의 두 번째 점유는 거절한다.", checks: [cmd("node scripts/screen/os-test.mjs x11 x11-stop")] },
	{ id: "Y50", pass: "[실제 Linux X11] 잠금 상태와 잠금 서비스 단절은 각각 Locked와 LockUnknown이다. 읽기·입력 0회다.", checks: [cmd("node scripts/screen/os-test.mjs x11 x11-lock")] },
	{ id: "Y51", pass: "[실제 Linux X11] 표시 서버 없는 서버, SSH 전달 화면, X 인증 실패가 다른 오류다. 자동 인증 완화와 입력은 0회다.", checks: [cmd("node scripts/screen/os-test.mjs x11 x11-remote")] },
	{ id: "Y52", pass: "[실제 Linux Wayland] 두 표시 변수가 모두 있어도 Wayland 1개를 고른다. XTest와 X11 화면 읽기는 0회다.", checks: [cmd("node scripts/screen/os-test.mjs wayland wl-select")] },
	{ id: "Y53", pass: "[실제 Linux Wayland] AT가 노출한 앱·창·역할·참조만 반환한다. 비공개 창의 전역 좌표는 0건이다.", checks: [cmd("node scripts/screen/os-test.mjs wayland wl-tree")] },
	{ id: "Y54", pass: "[실제 Linux Wayland] AT 단추 누르기·값 교체가 각각 1회 관측된다. 포커스 변경 0회다. 키 전송으로 대신하지 않는다.", checks: [cmd("node scripts/screen/os-test.mjs wayland wl-background")] },
	{ id: "Y55", pass: "[실제 Linux Wayland] AT 메뉴 선택 후 대기가 끝난다. 접근성 스크롤이 지원되는 창은 위치가 바뀐다. AT 미지원 창은 거절한다.", checks: [cmd("node scripts/screen/os-test.mjs wayland wl-menu-scroll")] },
	{ id: "Y56", pass: "[실제 Linux Wayland] 강제 창 올리기·창별 합성 입력·창 사진 3종은 거절한다. 전체 화면 대체 0회다.", checks: [cmd("node scripts/screen/os-test.mjs wayland wl-window-deny")] },
	{ id: "Y57", pass: "[실제 Linux Wayland] 포털 세션이 없으면 촬영·키·끌기를 거절한다. 포털 시작·선택창·권한 창은 0회다.", checks: [cmd("node scripts/screen/os-test.mjs wayland wl-portal-deny")] },
	{ id: "Y58", pass: "[실제 Linux Wayland] 실제 잠금과 잠금 정보 소실을 각각 구분한다. AT를 통한 입력과 화면 읽기는 0회다.", checks: [cmd("node scripts/screen/os-test.mjs wayland wl-lock")] },
	{ id: "Y59", pass: "[실제 Linux Wayland] 상태 대기 중 사용자 중단 후 1초 안에 조회가 멎는다. 다시 켜기 전 입력과 승인 재사용은 0회다.", checks: [cmd("node scripts/screen/os-test.mjs wayland wl-stop")] },
	{ id: "Y60", pass: "[실제 Linux Wayland] 기존 스트림 2개의 크기와 배율을 구분한다. 논리 크기 누락·배치 변경 뒤 좌표 입력 0회다. 새 동의 창 0개다.", checks: [cmd("node scripts/screen/os-test.mjs wayland wl-stream")] },
	{ id: "Y61", pass: "[실제 Linux Wayland] 대상과 배율이 검증된 전면 표적 1개에만 입력한다. 키·끌기 중단 뒤 1초 안에 잔류 0개다. 해제 확인이 끊기면 성공 0건이다.", checks: [cmd("node scripts/screen/os-test.mjs wayland wl-input-release")] },
	{ id: "Y62", pass: "[실제 Windows] PowerShell 자식 하나가 Add-Type 1회로 요청 2건을 처리한다. 실행 정책 차단 시 우회 실행 0회다.", checks: [cmd("node scripts/screen/os-test.mjs windows win-helper")] },
	{ id: "Y63", pass: "[실제 Windows] HWND 2개와 UIA 소유자·역할·참조가 맞는다. 사라진 요소와 비밀번호 값 조회를 거절한다.", checks: [cmd("node scripts/screen/os-test.mjs windows win-tree")] },
	{ id: "Y64", pass: "[실제 Windows] 뒤 창 Invoke와 ValuePattern이 각 1회 반영된다. 포커스 변경 0회다. 무시된 메시지는 성공 0건이다.", checks: [cmd("node scripts/screen/os-test.mjs windows win-background")] },
	{ id: "Y65", pass: "[실제 Windows] UIA 메뉴 선택 1회 뒤 대기가 일치한다. 확인하지 않은 보내기 항목은 실행 0회다.", checks: [cmd("node scripts/screen/os-test.mjs windows win-menu")] },
	{ id: "Y66", pass: "[실제 Windows] 같은 권한에서 전면 승인한 문자 삽입과 복원이 확인된다. 전면 전환 거절 시 SendInput 0회다.", checks: [cmd("node scripts/screen/os-test.mjs windows win-foreground")] },
	{ id: "Y67", pass: "[실제 Windows] 상위 권한 창에 UIA·메시지·합성 입력 모두 0회다. 오류에 대상 앱 이름과 권한 차이가 나온다.", checks: [cmd("node scripts/screen/os-test.mjs windows win-uipi")] },
	{ id: "Y68", pass: "[실제 Windows] 배율이 다른 모니터 2대와 창 사진의 픽셀 크기가 맞는다. 빈 창 사진을 화면 전체로 대신한 횟수는 0회다.", checks: [cmd("node scripts/screen/os-test.mjs windows win-images")] },
	{ id: "Y69", pass: "[실제 Windows] 음수 원점의 표적 1개가 맞는다. DPI·창 위치·창 소유자 변경 후 옛 좌표 입력 0회다.", checks: [cmd("node scripts/screen/os-test.mjs windows win-dpi")] },
	{ id: "Y70", pass: "[실제 Windows] 스크롤 위치와 끌기 도착점이 바뀐다. 제목줄·크기 조절 테두리에서 버튼 누름 0회다.", checks: [cmd("node scripts/screen/os-test.mjs windows win-pointer")] },
	{ id: "Y71", pass: "[실제 Windows] 키·끌기 중 중단한 뒤 1초 안에 잔류 키·버튼 0개다. 해제 확인 실패 시 다음 입력 0회다.", checks: [cmd("node scripts/screen/os-test.mjs windows win-stop")] },
	{ id: "Y72", pass: "[실제 Windows] 잠금·보안 데스크톱·세션 0에서 원인이 구분된다. 세 경우 모두 화면 읽기·촬영·입력 0회다.", checks: [cmd("node scripts/screen/os-test.mjs windows win-desktop")] },
	{ id: "Y73", pass: "[실제 macOS] 시험용으로 만든 창이 아닌 실제 앱(이 시험이 새로 띄운 계산기 같은 기본 앱, 사용자의 앱과 문서는 쓰지 않음)에서 요소 트리를 읽고 단추 1개를 백그라운드로 눌러 표시 값이 바뀐다. 포커스 변경 0회다", checks: [cmd("node scripts/screen/os-test.mjs mac mac-real-app")] },
	{ id: "Y74", pass: "[실제 Linux X11] 시험용 창이 아닌 실제 앱(컨테이너에 깐 GTK 계산기나 글 편집기)에서 요소 트리를 읽고 단추 누르기 또는 값 넣기 1회가 반영된다. 포커스 변경 0회다", checks: [cmd("node scripts/screen/os-test.mjs x11 x11-real-app")] },
	{ id: "Y75", pass: "[실제 Linux Wayland] 시험용 창이 아닌 실제 앱에서 접근성 정보로 단추 누르기 또는 값 넣기 1회가 반영된다. 시험한 컴포지터 이름이 증거에 있다", checks: [cmd("node scripts/screen/os-test.mjs wayland wl-real-app")] },
	{ id: "Y76", pass: "[실제 Windows] 시험용 창이 아닌 실제 앱(메모장이나 계산기)에서 요소 트리를 읽고 값 넣기 또는 단추 누르기 1회가 반영된다. 포커스 변경 0회다. 윈도우 버전이 증거에 있다", checks: [cmd("node scripts/screen/os-test.mjs windows win-real-app")] },
	{ id: "Y77", pass: "앱별 허락: 처음 쓰는 앱은 앱 이름과 할 일을 보여 주고 한 번 묻는다(이번 세션만, 계속 허용, 거절). 계속 허용은 사용자 설정 파일에만 저장되고 모델이 부르는 어떤 도구로도 바뀌지 않는다. 화면이 없으면 미리 허용한 앱만 된다. 암호 칸, 터미널과 실행 창, 보안·권한 설정, 정체를 확인할 수 없는 앱은 허락 여부와 관계없이 거절한다", checks: [unit("test/screen/app-consent.test.ts"), cmd("node scripts/check-screen-persistence.mjs")] },
	{ id: "Y78", pass: "허락한 앱에서 파일 저장, 보내기, 결제, 삭제 무늬의 동작은 막지 않고 실행 직전에 묻는다: 허락하면 1회 실행, 거절하면 0회, 화면이 없으면 거절이다", checks: [unit("test/screen/consequential.test.ts")] },
	{ id: "Y79", pass: "화면 사진을 모델에 보여 주는 것은 사용자가 그 캡처에 대해 허락한 때만 한다: 사진은 numaru 전용 비공개 폴더에 0600 으로 저장되고 모델은 엔진의 read 도구로 읽으며(엔진 권한 규칙이 거부하면 못 읽음) 세션이 끝나면 지워진다. 허락하지 않으면 사진 경로가 결과에 없다. 모델이 그림을 받지 못하는 경우 결과가 그렇게 말한다", checks: [unit("test/screen/capture-share.test.ts"), e2e("screen-capture-share")] },
	{ id: "Y80", pass: "Wayland 준비 명령: 사용자가 직접 친 `nmr screen prepare` 만 포털 허락을 요청한다. 모델이 부르는 도구는 포털 창을 띄우지 않는다(요청 0회). 준비가 안 됐거나 컴포지터가 포털을 주지 않으면 이유와 한계를 말하는 오류이고, 설치 문서에 그 한계가 적혀 있다", checks: [unit("test/screen/wayland-prepare.test.ts"), cmd("node scripts/check-docs.mjs --screen-limits")] },

	// Z
	{ id: "Z1", pass: "`image_generate` 가 그림을 만들어 `.numaru/images/` 아래 PNG 파일로 저장하고 경로와 그림을 돌려준다. 크기와 장수는 한도(장수 4 이하) 안에서만 받는다. 저장 경로는 그 폴더를 벗어나지 못한다", checks: [unit("test/image/generate.test.ts")] },
	{ id: "Z2", pass: "`image_edit` 가 참고 그림(작업 폴더 안의 파일)과 지시로 새 그림을 만들어 저장한다. 작업 폴더 밖의 파일은 참고 그림으로 받지 않는다", checks: [unit("test/image/edit.test.ts")] },
	{ id: "Z3", pass: "그림 제공자에 닿지 못하거나 그림 모델이 없으면 이유를 말하는 오류 결과다. 엔진 권한 규칙의 거부를 따르고, 코드는 첫 호출 때 불러오며 지시문에 더하는 글이 0자다", checks: [unit("test/image/errors.test.ts", "test/image/lazy.test.ts")] },
	{ id: "Z4", pass: "실제 opencodex 경로로 그림 1장을 만들고 그 그림을 참고해 1장을 고친다(합 2장). 두 파일이 올바른 PNG 이고 답한 모델 이름이 기록된다", checks: [live("image-real")] },
];

for (const item of items) item.area = item.id.replace(/\d+$/, "");
