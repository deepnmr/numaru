// Work units: which checklist items each unit closes, and the files it owns.
// docs/GAPS.md is generated from this file and the checklist state (node scripts/checklist/gaps.mjs --write-doc).
export const units = [
	{ id: "U01", name: "품질 도구", owns: "scripts/check-*.mjs, scripts/scan-private.mjs, test/checklist/", items: ["A3", "A6", "S1", "S2", "S3", "S5", "S6", "S7", "S8", "T2", "T5", "T6", "A7", "T7"] },
	{ id: "U02", name: "모델 배정·대체·자동 채우기", owns: "src/models/, test/models/", items: ["C3", "C4", "C5", "C6", "C8", "C11"] },
	{ id: "U03", name: "할 일", owns: "src/todo/, test/todo/", items: ["D1", "D2", "D3"] },
	{ id: "U04", name: "권한 묶음·셸 판정·비밀 가리기", owns: "src/guard/, test/guard/", items: ["M1", "M3", "M4", "M5", "M6", "M7"] },
	{ id: "U05", name: "기억", owns: "src/memory/, test/memory/", items: ["G1", "G2", "G3", "G4", "G5", "G6"] },
	{ id: "U06", name: "하위 에이전트", owns: "src/delegate/, agents/, test/delegate/", items: ["B1", "B2", "B3", "B4", "B5", "B6", "B7", "B8", "B9", "B10", "B11", "C1", "C2", "B12", "B13", "B14", "B15", "B16", "C10", "F5"] },
	{ id: "U07", name: "백그라운드 명령과 감시", owns: "src/background/, test/background/", items: ["I1", "I2", "I3", "I4", "I5", "I6", "M2", "I7", "I8", "I9"] },
	{ id: "U08", name: "코드 도구", owns: "src/codetools/, test/codetools/", items: ["H1", "H2", "H3", "H4", "H5", "H6", "H7", "H8", "H9"] },
	{ id: "U09", name: "스킬", owns: "src/skills/, skills/, test/skills/", items: ["F1", "F2", "F3", "F4"] },
	{ id: "U10", name: "질문 창과 지시문", owns: "src/ask/, src/instructions/, test/ask/, test/instructions/", items: ["K1", "K2", "K3", "L1", "L2", "L3"] },
	{ id: "U11", name: "계획·실행·검증 흐름", owns: "src/flow/, test/flow/", items: ["D4", "D5", "D6", "D7", "G7"] },
	{ id: "U12", name: "목표와 이어 가기", owns: "src/goal/, test/goal/", items: ["E1", "E2", "E3", "E4", "E5", "E6", "E7", "E8"] },
	{ id: "U13", name: "위층을 위한 API", owns: "src/upper/, test/upper/, scripts/e2e/layers/level2/", items: ["N1", "N2", "N3", "N4", "N5", "N6", "N7"] },
	{ id: "U14", name: "설치·업데이트·되돌리기·진단·자동 채우기 실행", owns: "bin/, src/admin/, scripts/pack.mjs, scripts/check-pack.mjs, test/admin/", items: ["C7", "J3", "P1", "P2", "P3", "P4", "P5", "P6", "Q1", "Q2", "Q3", "C12", "Q4", "P7", "P8"] },
	{ id: "U15", name: "엔진 위 동작 확인", owns: "scripts/e2e/scenarios/ (이름·세션·MCP·문서 명령)", items: ["A1", "A2", "A4", "A5", "J1", "J2", "S4", "T1"] },
	{ id: "U16", name: "속도와 메모리", owns: "scripts/perf.mjs", items: ["R1", "R2", "R3"] },
	{ id: "U17", name: "겹침 검사와 고지", owns: "scripts/overlap.mjs, NOTICE, LICENSE", items: ["T3", "T4"] },
	{ id: "U18", name: "실제 모델", owns: "scripts/live/", items: ["C9", "U1", "U2", "U3", "U4"] },
	{ id: "U20", name: "웹 검색과 가져오기", owns: "src/web/, test/web/", items: ["W1", "W2", "W3", "W4", "W5", "W6"] },
	{ id: "U21", name: "브라우저 조작과 시각 검사", owns: "src/browser/, test/browser/, docs/BROWSER-ATTACH.md", items: ["X1", "X2", "X3", "X4", "X5", "X6", "X7", "X8", "X9", "X10", "X11"] },
	{ id: "U22", name: "화면 조작: 공통 부분과 macOS", owns: "src/screen/, native/screen-helper/macos/, test/screen/", items: ["Y1", "Y2", "Y3", "Y4", "Y5", "Y6", "Y7", "Y8", "Y9", "Y10", "Y11", "Y12", "Y13", "Y14", "Y15", "Y16", "Y17", "Y18", "Y19", "Y20", "Y21", "Y22", "Y23", "Y24", "Y25", "Y26", "Y27", "Y28", "Y29", "Y30", "Y31", "Y32", "Y33", "Y34", "Y35", "Y36", "Y37", "Y38", "Y39", "Y40", "Y73", "Y77", "Y78", "Y79"] },
	{ id: "U25", name: "화면 조작: Linux X11 과 Wayland", owns: "native/screen-helper/linux/, scripts/screen/", items: ["Y41", "Y42", "Y43", "Y44", "Y45", "Y46", "Y47", "Y48", "Y49", "Y50", "Y51", "Y52", "Y53", "Y54", "Y55", "Y56", "Y57", "Y58", "Y59", "Y60", "Y61", "Y74", "Y75", "Y80"] },
	{ id: "U26", name: "화면 조작: Windows", owns: "native/screen-helper/windows/", items: ["Y62", "Y63", "Y64", "Y65", "Y66", "Y67", "Y68", "Y69", "Y70", "Y71", "Y72", "Y76"] },
	{ id: "U23", name: "이미지 만들기와 편집", owns: "src/image/, test/image/", items: ["Z1", "Z2", "Z3", "Z4"] },
	{ id: "U24", name: "곁대화", owns: "src/aside/, test/aside/", items: ["B17", "B18"] },
	{ id: "U19", name: "보안 점검 1회차", owns: "scripts/security/", items: ["V1"] },
];

/** Gaps that are not a checklist item: found while working. Each must end as closed with evidence. */
export const extraGaps = [];
