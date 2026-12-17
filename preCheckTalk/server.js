// 정적 파일 + AI 추출 API. 사용자 입력은 저장·로그하지 않는다.
import http from "node:http";
import { readFile } from "node:fs/promises";
import Anthropic from "@anthropic-ai/sdk";

// .env(ANTHROPIC_API_KEY 등)를 읽는다. 이미 설정된 환경변수가 우선한다.
try {
  process.loadEnvFile(new URL("./.env", import.meta.url));
} catch (e) {
  if (e.code !== "ENOENT") throw e;
}

const PORT = Number(process.env.PORT) || 8000;
const MODEL = process.env.PRERFP_MODEL || "claude-sonnet-5-5";
const API_READY = Boolean(process.env.ANTHROPIC_API_KEY);
const DOC = await readFile(new URL("./사전협의 대상 정의.txt", import.meta.url), "utf8");

const STATIC = {
  "/": ["index.html", "text/html"],
  "/app.js": ["app.js", "text/javascript"],
  "/rules.js": ["rules.js", "text/javascript"],
  "/style.css": ["style.css", "text/css"],
};

const bool = { anyOf: [{ type: "boolean" }, { type: "null" }] };
const SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["facts", "answer", "amount_unknown"],
  properties: {
    facts: {
      type: "object",
      additionalProperties: false,
      required: ["task_types", "isp", "isp_result", "new_web_app", "cloud", "sw_dev", "ge_10", "self_run"],
      properties: {
        task_types: {
          anyOf: [
            { type: "array", items: { type: "string", enum: ["maint", "hw", "always_exempt", "content", "db", "general"] } },
            { type: "null" },
          ],
        },
        isp: bool, isp_result: bool, new_web_app: bool, cloud: bool,
        sw_dev: { anyOf: [{ type: "string", enum: ["none", "lt2", "ge2"] }, { type: "null" }] },
        ge_10: bool, self_run: bool,
      },
    },
    answer: { anyOf: [{ type: "string" }, { type: "null" }] },
    amount_unknown: { type: "boolean" },
  },
};

const SYSTEM = `당신은 정보화사업 사전협의 대상 판정 서비스의 '항목 추출기'다. 사용자의 문장에서 판정 항목만 뽑는다.

규칙:
- 판정하지 말 것. 대상/비대상 결론을 answer에 쓰지 말 것.
- 아래 기준 문서에 없는 내용은 답하지 말 것.
- 추측으로 항목을 채우지 말 것. 이번 문장에서 확인되지 않은 항목은 null.
- 사용자가 앞서 말한 값을 고쳐 말하면 고친 값을 넣는다.

항목:
- task_types: 사업을 구성하는 과업유형 목록(모두). 이번 문장에서 과업유형을 알 수 없으면 null.
  - maint: 유지관리·운영. 유지관리 사업 범위 안에서 하는 기능변경도 maint.
  - hw: HW·상용SW 도입 및 구축 중 SW개발을 통한 기능 추가가 없는 것. 기능 추가 개발이 있으면 general.
  - always_exempt: 노후장비 교체, PMO 등 사업관리·품질검증(감리 포함), 개인정보보호·정보보안, 정보격차 해소·민간지원·국제협력, 웹사이트 품질수준 제고(호환성·접근성), 표준행정정보시스템 구매·설치, 국가안전보장 관련, 민간에 대한 정보화 지원.
  - content: 콘텐츠 제작. db: DB 구축.
  - general: 위에 해당하지 않는 정보화 과업. 유지관리와 별개 과업으로 하는 고도화·기능 개발·시스템 구축.
- isp: BPR/ISP, ISP, ISMP 사업인가. isp_result: ISP 등의 결과에 따른 구축인가.
- new_web_app: 신규 홈페이지 또는 신규 모바일 앱 구축을 포함하는가. cloud: 클라우드 전환 사업인가.
- sw_dev: SW개발비. none=SW 개발 자체가 없음, lt2=2억원 미만(비용 없이 자체 인력으로 개발 포함), ge2=2억원 이상.
- ge_10: 사업비 총액이 10억원 이상인가.
- self_run: 자체예산 또는 자체인력을 활용하여 추진하는가. 외주·용역이라고 하면 false.
- 직전 질문(last_ask)이 "flags"이고 사용자가 '없음' 또는 해당 없다고 답하면 isp, isp_result, new_web_app, cloud 모두 false.
- 사용자는 직전 질문의 보기 번호로 답할 수 있다("1번이랑 6번", "2번만 해당").
  - 직전 질문이 "task_types"일 때 번호: 1=maint, 2=hw, 3=always_exempt, 4=content, 5=db, 6=general.
  - 직전 질문이 "flags"일 때 번호: 1=isp, 2=isp_result, 3=new_web_app, 4=cloud. 고른 번호는 true, 나머지는 false.- 직전 질문이 예/아니오 질문(ge_10, self_run)이면 '예/아니오' 답을 그 항목에 넣는다.
- 사용자가 SW개발비나 사업비 금액을 모른다고 하면 amount_unknown=true, 아니면 false.
- answer: 사용자가 용어나 기준을 물을 때만 기준 문서 범위 안에서 1~3문장으로 답한다. 문서에 없으면 "기준 문서에 해당 내용이 없습니다."라고 쓴다. 질문이 없으면 null.

<기준 문서>
${DOC}
</기준 문서>`;

async function extract({ facts, last_ask, text }) {
  // 통합 사이트의 Settings 에서 키를 바꾸면 바로 반영되도록 호출 때 환경변수를 읽는다
  const res = await new Anthropic().beta.messages.create({
    model: MODEL,
    max_tokens: 4000,
    betas: ["server-side-fallback-2026-07-01"],
    fallbacks: "default",
    output_config: { effort: "low", format: { type: "json_schema", schema: SCHEMA } },
    system: SYSTEM,
    messages: [{
      role: "user",
      content: `현재 파악된 항목: ${JSON.stringify(facts ?? {})}\n직전 질문: ${last_ask ?? "없음"}\n사용자 입력: ${text}`,
    }],
  });
  if (res.stop_reason !== "end_turn") throw new Error(`stop_reason ${res.stop_reason}`);
  const block = res.content.find((b) => b.type === "text");
  return JSON.parse(block.text);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let data = "";
    req.setEncoding("utf8"); // 한글이 청크 경계에서 깨지지 않게
    req.on("data", (c) => {
      data += c;
      if (data.length > 20000) { reject(new Error("too large")); req.destroy(); }
    });
    req.on("end", () => resolve(data));
    req.on("error", reject);
  });
}

const send = (res, code, type, body) => {
  res.writeHead(code, { "Content-Type": `${type}; charset=utf-8`, "Cache-Control": "no-store" });
  res.end(body);
};

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, "http://x");
  if (req.method === "GET" && STATIC[url.pathname]) {
    const [file, type] = STATIC[url.pathname];
    return send(res, 200, type, await readFile(new URL(`./${file}`, import.meta.url)));
  }
  if (req.method === "GET" && url.pathname === "/api/status") {
    return send(res, 200, "application/json", JSON.stringify({ ready: API_READY }));
  }
  if (req.method === "POST" && url.pathname === "/api/extract") {
    if (!API_READY) return send(res, 503, "application/json", '{"error":"no_api_key"}');
    try {
      const body = JSON.parse(await readBody(req));
      if (typeof body.text !== "string" || !body.text.trim() || body.text.length > 2000) {
        return send(res, 400, "application/json", '{"error":"bad_input"}');
      }
      return send(res, 200, "application/json", JSON.stringify(await extract(body)));
    } catch (e) {
      // 입력 내용은 남기지 않고 오류 종류만 남긴다
      console.error("extract failed:", e?.status ?? e?.name ?? "error");
      return send(res, 502, "application/json", '{"error":"extract_failed"}');
    }
  }
  send(res, 404, "text/plain", "Not found");
});
// 통합 서버(../server.mjs)가 extract 를 가져다 쓸 때는 따로 listen 하지 않는다
export { extract, API_READY };
if (import.meta.main) server.listen(PORT, "127.0.0.1", () => {
  console.log(`http://localhost:${PORT}  (model: ${MODEL}${API_READY ? "" : ", ANTHROPIC_API_KEY 없음"})`);
});
