// 판정 규칙. 근거: 사전협의 대상 정의.txt, 설계 문서 7절. 브라우저·서버·테스트가 같이 쓴다.

export const FLAG_KEYS = ["isp", "isp_result", "new_web_app", "cloud"];
// 전자정부 사전협의 대상 조건은 문화정보화 사전협의 대상 조건에도 그대로 들어 있다(사전협의 대상 정의.txt)
export const NOTE_BOTH = "전자정부 사전협의 대상 사업은 문화정보화 사전협의 대상에도 해당합니다. 두 사전협의를 모두 받아야 합니다.";
export const NOTE_CHECK = "기준 문서에 명시된 유형이 아니므로 담당부서 확인을 권장합니다.";

const TASK_TYPES = ["maint", "hw", "always_exempt", "content", "db", "general"];
const ALLOWED = {
  isp: [true, false], isp_result: [true, false], new_web_app: [true, false], cloud: [true, false],
  sw_dev: ["none", "lt2", "ge2"], ge_10: [true, false], self_run: [true, false],
};

const B_EGOV = {
  isp: "[전자정부 사전협의 대상] 사업비 10억미만이지만 BPR/ISP, ISP, ISMP 사업",
  isp_result: "[전자정부 사전협의 대상] 사업비 10억미만이지만 ISP 등의 결과에 따른 구축 사업",
  new_web_app: "[전자정부 사전협의 대상] 사업비 10억미만이지만 신규 홈페이지, 신규 모바일 앱 구축이 포함된 사업",
  cloud: "[전자정부 사전협의 대상] 사업비 10억미만이지만 클라우드 전환 사업",
  ge2: "[전자정부 사전협의 대상] 사업비 10억미만이지만 사업 유형과 상관없이 SW개발비가 2억원 이상인 사업",
  ge_10: "[전자정부 사전협의 대상] 사업비 10억이상",
};
const B_SELF = "[문화정보화 사전협의 대상] 자체예산 또는 자체인력을 활용하여 추진하는 사업";
const B_CONTENT_DB = "[문화정보화 사전협의 대상] 사업비 규모 상관없는 콘텐츠 제작사업 / 사업비 규모 상관없는 DB 구축 사업";
const B_LT2 = "[문화정보화 사전협의 대상] SW개발비가 2억원 미만 사업이 포함된 사업";
const B_NONE = "전자정부·문화정보화 사전협의 대상 조건 어디에도 해당하지 않음";
const B_EXEMPT_BY_TYPE = {
  maint: "유지관리 및 운영 사업(단, 기능변경 등의 SW개발 요구사항이 2억원 미만)",
  hw: "HW, 상용SW 도입 및 구축 사업(단, SW개발을 통한 기능 추가 없는 사업)",
  always_exempt: "노후장비 교체 / PMO 등 사업관리·품질검증 / 개인정보보호 및 정보보안 / 정보격차 해소·민간지원·국제협력 / 웹사이트 품질수준 제고 / 표준행정정보시스템 구매 설치 / 국가안전보장 관련 / 민간 정보화 지원 사업",
};
const exemptBasis = (t) => "[사전협의 비대상] " + [...t].map((k) => B_EXEMPT_BY_TYPE[k]).join(" / ");

// 모든 항목이 정해진 상태에서 [verdict, basis, note]. 설계 문서 7절 규칙 1~6.
function decide(t, egovBasis, sw, selfRun) {
  if (selfRun && (egovBasis || sw === "lt2" || sw === "ge2")) return ["culture", B_SELF, null]; // 규칙 1
  if (egovBasis) return ["egov", `${egovBasis} / ${egovBasis.replace("전자정부", "문화정보화")}`, NOTE_BOTH];                                              // 규칙 2
  if (t.has("content") || t.has("db")) return ["culture", B_CONTENT_DB, null];                  // 규칙 3
  if (t.has("general") && sw === "lt2") return ["culture", B_LT2, null];                        // 규칙 4
  if (!t.has("general")) return ["none", exemptBasis(t), null];                                 // 규칙 5
  return ["none", B_NONE, NOTE_CHECK];                                                          // 규칙 6
}

export function judge(facts) {
  const t = facts.task_types;
  if (!t || t.size === 0) return { ask: "task_types" };
  if ([...t].every((k) => k === "always_exempt")) {                                            // 규칙 0
    return { verdict: "none", basis: exemptBasis(t), note: null };
  }
  const flagHit = FLAG_KEYS.find((k) => facts[k] === true);
  if (!flagHit && FLAG_KEYS.some((k) => facts[k] == null)) return { ask: "flags" };
  const sw = facts.sw_dev;
  if (!flagHit && sw == null) return { ask: "sw_dev" };
  let egovBasis = flagHit ? B_EGOV[flagHit] : sw === "ge2" ? B_EGOV.ge2 : null;
  if (!egovBasis && t.has("general")) {
    if (facts.ge_10 == null) return { ask: "ge_10" };
    if (facts.ge_10) egovBasis = B_EGOV.ge_10;
  }
  let selfRun = facts.self_run;
  if (selfRun == null) {
    // 자체추진 여부가 결과를 바꿀 때만 묻는다
    if (decide(t, egovBasis, sw, true)[0] !== decide(t, egovBasis, sw, false)[0]) return { ask: "self_run" };
    selfRun = false;
  }
  const [verdict, basis, note] = decide(t, egovBasis, sw, selfRun);
  return { verdict, basis, note };
}

// old는 바꾸지 않는다. 허용값만 덮어쓰고, task_types는 통째로 교체한다.
export function merge_facts(old, incoming) {
  const out = { ...old };
  for (const [k, v] of Object.entries(incoming || {})) {
    if (k === "task_types") {
      if (!Array.isArray(v) && !(v instanceof Set)) continue;
      const s = new Set([...v].filter((x) => TASK_TYPES.includes(x)));
      if (s.size) out.task_types = s;
    } else if (ALLOWED[k]?.includes(v)) {
      out[k] = v;
    }
  }
  return out;
}

export const QUESTIONS = {
  task_types:
    "어떤 과업으로 구성된 사업인가요? 해당하는 것을 모두 알려 주세요.\n" +
    "1. 유지관리·운영 (유지관리 범위 안의 기능변경 포함)\n" +
    "2. HW·상용SW 도입 및 구축 (SW개발을 통한 기능 추가 없음)\n" +
    "3. 노후장비 교체, PMO 등 사업관리·품질검증, 개인정보보호·정보보안, 정보격차 해소·민간지원·국제협력, 웹사이트 품질수준 제고(호환성·접근성), 표준행정정보시스템 구매·설치, 국가안전보장 관련, 민간 정보화 지원\n" +
    "4. 콘텐츠 제작\n" +
    "5. DB 구축\n" +
    "6. 시스템 구축·고도화·기능 개발 (유지관리와 별개 과업으로 하는 고도화·기능 개발 포함)",
  flags:
    "다음 중 해당하는 것이 있나요?\n" +
    "1. BPR/ISP, ISP, ISMP 사업\n" +
    "2. ISP 등의 결과에 따른 구축 사업\n" +
    "3. 신규 홈페이지 또는 신규 모바일 앱 구축 포함\n" +
    "4. 클라우드 전환 사업\n" +
    "해당하는 것이 없으면 '없음'이라고 답해 주세요.",
  sw_dev:
    "SW개발비는 어느 정도인가요? 'SW 개발 없음 / 2억원 미만 / 2억원 이상' 중에서 알려 주세요.\n" +
    "(비용 없이 자체 인력으로 개발하는 경우는 2억원 미만에 해당합니다.)",
  ge_10: "사업비 총액이 10억원 이상인가요? (예/아니오)",
  self_run: "자체예산 또는 자체인력을 활용하여 추진하는 사업인가요? (예/아니오)",
};

// 번호 보기 질문(task_types, flags)에 숫자로만 답하면 코드가 직접 해석한다. 아니면 null(AI에 맡김).
// 번호 순서는 QUESTIONS의 보기 순서 = TASK_TYPES, FLAG_KEYS 순서.
export function parse_choice(ask, text) {
  const options = { task_types: TASK_TYPES, flags: FLAG_KEYS }[ask];
  if (!options) return null;
  const s = text.trim();
  if (ask === "flags" && /^(없음|없습니다|없어요|해당\s*없음)\.?$/.test(s)) {
    return Object.fromEntries(FLAG_KEYS.map((k) => [k, false]));
  }
  if (!/^[\d\s,.、번]+$/.test(s)) return null;
  const nums = (s.match(/\d+/g) || []).map(Number);
  if (!nums.length || nums.some((n) => n < 1 || n > options.length)) return null;
  const picked = options.filter((_, i) => nums.includes(i + 1));
  if (ask === "task_types") return { task_types: picked };
  return Object.fromEntries(FLAG_KEYS.map((k) => [k, picked.includes(k)]));
}

export const VERDICT_LABELS = {
  egov: "전자정부 사전협의 대상 + 문화정보화 사전협의 대상",
  culture: "문화정보화 사전협의 대상",
  none: "사전협의 비대상",
};
