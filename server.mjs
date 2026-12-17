// 문화체육관광부 사전협의 지원 — 통합 서버. 이 PC(127.0.0.1)에서만 접속된다. (node server.mjs 또는 start.bat)
// 화면 파일을 내주고, 대상 확인(preCheckTalk)·법령 점검(preRuleCheck)의 API 를 한 포트로 묶고, Anthropic 호출에 .env 의 키를 붙여 중계한다.
// 사용자 입력·키는 저장하거나 로그에 남기지 않는다.
import http from "node:http";
import path from "node:path";
import { readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { Readable } from "node:stream";
import { fileURLToPath } from "node:url";

const ROOT = path.dirname(fileURLToPath(import.meta.url));
try {
  process.loadEnvFile(path.join(ROOT, ".env")); // 이미 설정된 환경변수가 우선한다
} catch (e) {
  if (e.code !== "ENOENT") throw e;
}
const ENV = path.join(ROOT, ".env");
let KEY = process.env.ANTHROPIC_API_KEY || "";

// Settings 화면에서 저장한 값을 .env 에 적는다. 다른 줄은 그대로 둔다.
async function setEnv(name, line) {
  const lines = (await readFile(ENV, "utf8").catch(() => "")).split(/\r?\n/).filter((l) => !l.startsWith(name + "="));
  while (lines.length && !lines.at(-1)) lines.pop();
  await writeFile(ENV, [...lines, line, ""].join("\n"));
}
// API 유형별 .env 변수. Gemini 키는 저장만 한다: 검토 기능은 아직 Anthropic 키로만 동작한다.
const KEY_ENV = { anthropic: "ANTHROPIC_API_KEY", gemini: "GEMINI_API_KEY" };
async function saveSettings(b) {
  if (typeof b.apiKey === "string" && b.apiKey) { // 빈 값이면 저장된 키를 그대로 둔다
    const name = Object.hasOwn(KEY_ENV, b.apiType ?? "anthropic") && KEY_ENV[b.apiType ?? "anthropic"];
    if (!name) throw new Error("API 유형이 올바르지 않습니다.");
    if (!/^[\x21-\x7e]{10,300}$/.test(b.apiKey)) throw new Error("API 키 형식이 올바르지 않습니다. 공백 없이 붙여 넣어 주세요.");
    await setEnv(name, name + "=" + b.apiKey);
    process.env[name] = b.apiKey;
    KEY = process.env.ANTHROPIC_API_KEY || "";
  }
}
const hint = (k) => (k ? "…" + k.slice(-4) : "");
// keys: 유형별 저장된 키의 끝 4자리(없으면 빈 문자열). hasKey 는 실제로 쓰는 Anthropic 키 기준이다.
const settings = () => ({ hasKey: Boolean(KEY), keys: Object.fromEntries(Object.entries(KEY_ENV).map(([t, n]) => [t, hint(process.env[n])])) });
const UPSTREAM = (process.env.ANTHROPIC_BASE_URL || "https://api.anthropic.com").replace(/\/$/, "");

// 루트 .env 를 읽은 뒤에 불러야 preCheckTalk 가 같은 키를 쓴다
const talk = await import("./preCheckTalk/server.js").catch((e) => {
  if (e.code !== "ERR_MODULE_NOT_FOUND") throw e;
  console.error("[오류] preCheckTalk 폴더에서 npm install 을 먼저 실행해 주세요.");
  process.exit(1);
});
const rule = createRequire(import.meta.url)("./preRuleCheck/server.js");

const TYPES = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".md": "text/plain", ".hwpx": "application/octet-stream" };
// 내줄 파일은 여기 적힌 것뿐이다
const STATIC = {
  "/": "index.html",
  "/talk/": "preCheckTalk/index.html",
  "/law/": "preRuleCheck/index.html",
  ...Object.fromEntries(["index.html", "app.js", "rules.js", "style.css"].map((f) => [`/talk/${f}`, `preCheckTalk/${f}`])),
  ...Object.fromEntries(["index.html", "core.js", "All_Rules.md", "Review_Method.md", "(양식)Review_Result.hwpx"]
    .map((f) => [`/law/${f}`, `preRuleCheck/${f}`])),
};
const RULE_POST = { "/api/rules": rule.handleAdd, "/api/method": rule.handleMethod, "/api/refresh": rule.handleRefresh };

function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on("data", (c) => {
      size += c.length;
      if (size > limit) { reject(new Error("too large")); req.destroy(); } else chunks.push(c);
    });
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}


async function handle(req, res, port) {
  const send = (code, body, type = "application/json") => {
    res.writeHead(code, { "Content-Type": `${type}; charset=utf-8`, "Cache-Control": "no-store" });
    res.end(typeof body === "string" || Buffer.isBuffer(body) ? body : JSON.stringify(body));
  };
  const okHosts = [`127.0.0.1:${port}`, `localhost:${port}`];
  if (!okHosts.includes(req.headers.host)) return send(403, { error: "forbidden" });
  const u = new URL(req.url, "http://x");
  let url = u.pathname;
  try { url = decodeURIComponent(url); } catch {}

  if (req.method === "GET") {
    if (STATIC[url]) {
      const f = path.join(ROOT, STATIC[url]);
      const data = await readFile(f).catch(() => null);
      return data ? send(200, data, TYPES[path.extname(f)]) : send(404, { error: "not found" });
    }
    if (url === "/api/status") return send(200, { ready: Boolean(KEY) });
    if (url === "/api/settings") return send(200, settings()); // 키 자체는 내보내지 않는다
    return send(404, { error: "not found" });
  }

  // 여기부터는 쓰기·키 사용 요청: 다른 사이트가 몰래 부르지 못하게 출처를 확인한다
  if (!okHosts.includes((req.headers.origin || "").replace("http://", ""))) return send(403, { error: "허용되지 않은 출처" });
  if (req.method !== "POST") return send(404, { error: "not found" });

  if (url === "/api/settings") {
    try { await saveSettings(JSON.parse((await readBody(req, 10000)).toString("utf8"))); return send(200, settings()); }
    catch (e) { return send(400, { error: e.message }); }
  }

  if (url.startsWith("/anthropic/")) {
    if (!KEY) return send(503, { error: { message: "API 키가 없습니다. 화면 오른쪽 위 Settings에서 Anthropic API 키를 저장해 주세요." } });
    const headers = { "x-api-key": KEY }; // 브라우저가 보낸 키·출처 헤더는 버리고 필요한 것만 넘긴다
    for (const [k, v] of Object.entries(req.headers)) if (k === "content-type" || k === "accept" || k.startsWith("anthropic-") && !k.includes("browser")) headers[k] = v;
    let up;
    try {
      up = await fetch(UPSTREAM + url.slice("/anthropic".length) + u.search, { method: "POST", headers, body: await readBody(req, 30e6) });
    } catch (e) {
      console.error("anthropic relay failed:", e?.cause?.code ?? e?.name ?? "error");
      return send(502, { error: { message: "Anthropic 서버에 연결하지 못했습니다." } });
    }
    const out = { "Cache-Control": "no-store" };
    for (const k of ["content-type", "retry-after", "request-id"]) if (up.headers.get(k)) out[k] = up.headers.get(k);
    for (const [k, v] of up.headers) if (k.startsWith("anthropic-")) out[k] = v;
    res.writeHead(up.status, out);
    return up.body ? Readable.fromWeb(up.body).on("error", () => res.destroy()).pipe(res) : res.end();
  }

  if (url === "/api/extract") {
    if (!KEY) return send(503, { error: "no_api_key" });
    try {
      const body = JSON.parse((await readBody(req, 20000)).toString("utf8"));
      if (typeof body.text !== "string" || !body.text.trim() || body.text.length > 2000) return send(400, { error: "bad_input" });
      return send(200, await talk.extract(body));
    } catch (e) {
      console.error("extract failed:", e?.status ?? e?.name ?? "error");
      return send(502, { error: "extract_failed" });
    }
  }

  if (RULE_POST[url]) {
    try { return send(200, RULE_POST[url](JSON.parse((await readBody(req, 100000)).toString("utf8")))); }
    catch (e) { return send(400, { error: e.message }); }
  }

  send(404, { error: "not found" });
}

export function start(port) {
  const server = http.createServer((req, res) => handle(req, res, server.address().port).catch((e) => {
    console.error("request failed:", e?.name ?? "error");
    if (!res.headersSent) res.writeHead(e.message === "too large" ? 413 : 500);
    res.end();
  }));
  return new Promise((resolve) => server.listen(port, "127.0.0.1", () => resolve(server)));
}

if (import.meta.main) {
  const server = await start(Number(process.env.PORT) || 8000);
  console.log(`문화체육관광부 사전협의 지원: http://127.0.0.1:${server.address().port}  (종료: Ctrl+C)`);
  console.log("검토하는 동안 이 창을 닫지 마세요. 다 쓰셨으면 이 창을 닫으면 종료됩니다.");
  if (!KEY) console.log("[주의] API 키가 없습니다. 화면 오른쪽 위 Settings에서 Anthropic API 키를 저장해 주세요.");
}
