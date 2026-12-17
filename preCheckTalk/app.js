import { judge, merge_facts, parse_choice, QUESTIONS, VERDICT_LABELS } from "./rules.js";

const $ = (id) => document.getElementById(id);
const GREETING = "추진하려는 정보화사업을 자유롭게 설명해 주세요. 필요한 내용은 이어서 여쭙겠습니다.";
let facts, lastAsk, busy = false;

function add(cls, text) {
  const div = document.createElement("div");
  div.className = `msg ${cls}`;
  div.textContent = text;
  $("chat").append(div);
  div.scrollIntoView({ block: "end" });
}

function addCard({ verdict, basis, note }) {
  const card = document.createElement("div");
  card.className = "card";
  const h = document.createElement("h3");
  h.textContent = `판정: ${VERDICT_LABELS[verdict]}`;
  const b = document.createElement("p");
  b.textContent = `근거: ${basis}`;
  card.append(h, b);
  if (note) {
    const n = document.createElement("p");
    n.className = "note";
    n.textContent = note;
    card.append(n);
  }
  $("chat").append(card);
  card.scrollIntoView({ block: "end" });
}

function reset() {
  facts = {};
  lastAsk = null;
  $("chat").replaceChildren();
  add("bot", GREETING);
}

async function onSubmit(e) {
  e.preventDefault();
  const text = $("input").value.trim();
  if (!text || busy) return;
  $("input").value = "";
  add("user", text);
  const choice = parse_choice(lastAsk, text);
  let result = choice && { facts: choice, answer: null, amount_unknown: false };
  if (!result) try {
    setBusy(true);
    const res = await fetch("/api/extract", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        facts: { ...facts, task_types: facts.task_types ? [...facts.task_types] : null },
        last_ask: lastAsk,
        text,
      }),
    });
    if (!res.ok) throw new Error(res.status);
    result = await res.json();
  } catch {
    add("error", "일시적 오류입니다. 다시 입력해 주세요.");
    return;
  } finally {
    setBusy(false);
  }

  facts = merge_facts(facts, result.facts);
  if (result.answer) add("bot", result.answer);
  const r = judge(facts);
  if (result.amount_unknown && (r.ask === "sw_dev" || r.ask === "ge_10")) {
    add("bot", "금액을 확인한 뒤 다시 알려 주세요. 추정으로는 판정하지 않습니다.");
    lastAsk = r.ask;
    return;
  }
  if (r.ask) {
    const again = r.ask === lastAsk && !result.answer;
    add("bot", (again ? "답변을 이해하지 못했습니다. 다시 여쭙겠습니다.\n\n" : "") + QUESTIONS[r.ask]);
    lastAsk = r.ask;
  } else {
    addCard(r);
    lastAsk = null;
  }
}

function setBusy(v) {
  busy = v;
  $("form").querySelector("button").disabled = v;
  $("reset").disabled = v; // 응답 도착 전 초기화하면 이전 사업 항목이 새 세션에 섞인다
}

$("form").addEventListener("submit", onSubmit);
$("input").addEventListener("keydown", (e) => {
  if (e.key === "Enter" && !e.shiftKey && !e.isComposing) { e.preventDefault(); $("form").requestSubmit(); }
});
$("reset").addEventListener("click", reset);
reset();

const status = await fetch("/api/status").then((r) => r.json()).catch(() => ({ ready: false }));
if (!status.ready) {
  add("error", "AI API 키가 설정되지 않았습니다. 화면 오른쪽 위 Settings에서 Anthropic API 키를 저장해 주세요.");
  $("input").disabled = true;
  $("form").querySelector("button").disabled = true;
  $("reset").disabled = true;
}
