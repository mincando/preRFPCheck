// 로컬 서버: 화면 파일을 내주고, 화면에서 보낸 "기준 추가" 요청을 All_Rules.md에 기록한다. (node server.js)
const fs = require('fs');
const path = require('path');
const http = require('http');
const { norm } = require('./core.js');

const DIR = __dirname, RULES = path.join(DIR, 'All_Rules.md'), LOG = path.join(DIR, 'All_Rules_changelog.jsonl');
const PORT = +process.env.PORT || 8765;
const METHOD = path.join(DIR, 'Review_Method.md');
const SECTION_COLS = { 1: 8, 2: 7, 4: 4 };

const cell = v => String(v ?? '').replace(/[\r\n|]+/g, ' ').replace(/\s+/g, ' ').trim();
const toRow = cells => '|' + cells.map(c => (c ? ` ${c} ` : ' ')).join('|') + '|';
const splitRow = l => l.split('|').slice(1, -1).map(c => c.trim());

// md에 기준 한 건을 반영한 새 md를 돌려준다. 실패하면 사용자에게 보여 줄 한글 메시지로 throw 한다.
function addRule(md, action, f, today) {
  const eol = md.includes('\r\n') ? '\r\n' : '\n';
  const lines = md.split(/\r?\n/);
  const range = n => { // 섹션 n의 [시작, 끝) 줄 범위
    const s = lines.findIndex(l => new RegExp(`^##\\s*${n}\\.`).test(l));
    if (s < 0) throw new Error(`All_Rules.md에서 "## ${n}." 섹션을 찾지 못했습니다.`);
    let e = lines.findIndex((l, i) => i > s && /^##\s/.test(l));
    return [s, e < 0 ? lines.length : e];
  };
  const rows = n => { const [s, e] = range(n); const out = []; for (let i = s; i < e; i++) if (lines[i].startsWith('|') && !/^\|\s*-/.test(lines[i])) out.push(i); return out.slice(1); }; // 첫 줄은 머리글
  const append = (n, cells) => {
    const [s, e] = range(n);
    let last = -1; for (let i = s; i < e; i++) if (lines[i].startsWith('|')) last = i;
    if (last < 0) throw new Error(`섹션 ${n}에 표가 없습니다.`);
    const cs = cells.map(cell); if (cs.length !== SECTION_COLS[n]) throw new Error('열 수 오류');
    lines.splice(last + 1, 0, toRow(cs)); return toRow(cs);
  };
  const need = (v, label) => { if (!cell(v)) throw new Error(`${label}을(를) 입력해 주세요.`); return cell(v); };
  const names = c => [c, ...String(c).split(/[,，]/)].map(norm).filter(Boolean);

  let section, after, before = null;
  if (action === 'addLaw') {
    const name = need(f.name, '현행 명칭');
    for (const i of rows(1)) { const c = splitRow(lines[i]); if (names(c[1]).includes(norm(name)) || names(c[6]).includes(norm(name))) throw new Error(`"${name}"은(는) 이미 1번 표에 있습니다. 조문만 더하려면 "2. 조문 추가"를 사용하세요.`); }
    section = 1; after = append(1, [f.kind || '', name, f.ministry, f.number, f.date, f.note, f.alias, today]);
  } else if (action === 'addArticle') {
    const name = need(f.name, '법령·행정규칙 명칭'), art = need(f.article, '추가할 조문');
    const i = rows(1).find(i => { const c = splitRow(lines[i]); return norm(c[1]) === norm(name) || names(c[6]).includes(norm(name)); });
    if (i === undefined) throw new Error(`1번 표에 "${name}"이(가) 없습니다. 먼저 "1. 법령 또는 행정규칙 추가"로 등록해 주세요.`);
    const c = splitRow(lines[i]);
    if (norm(c[5]).includes(norm(art))) throw new Error(`"${art}"은(는) 이미 "${c[1]}"에 등록돼 있습니다.`);
    before = lines[i]; c[5] = c[5] ? `${c[5]}, ${cell(art)}` : cell(art); c[7] = today;
    lines[i] = after = toRow(c.map(cell)); section = 1;
  } else if (action === 'addAbolished') {
    const name = need(f.name, '폐지된 명칭');
    for (const i of rows(4)) if (norm(splitRow(lines[i])[0]) === norm(name)) throw new Error(`"${name}"은(는) 이미 4번 표에 있습니다.`);
    section = 4; after = append(4, [name, f.status || '폐지', f.replacement, f.note]);
  } else if (action === 'addNonStatute') {
    const name = need(f.name, '대상명');
    for (const i of rows(2)) if (norm(splitRow(lines[i])[1]) === norm(name)) throw new Error(`"${name}"은(는) 이미 2번 표에 있습니다.`);
    section = 2; after = append(2, [f.kind, name, f.org, f.current, f.old, f.note, today]);
  } else throw new Error('알 수 없는 작업입니다.');

  const head = lines.findIndex(l => /^Updated\s/.test(l));
  if (head >= 0) lines[head] = `Updated ${today}`;
  return { md: lines.join(eol), section, before, after };
}

const ymd = () => { const d = new Date(); return `${d.getFullYear()}.${String(d.getMonth() + 1).padStart(2, '0')}.${String(d.getDate()).padStart(2, '0')}`; };

function handleAdd(body) {
  const r = addRule(fs.readFileSync(RULES, 'utf8'), body.action, body.fields || {}, ymd());
  fs.writeFileSync(RULES + '.tmp', r.md); fs.renameSync(RULES + '.tmp', RULES); // 쓰다 끊겨도 원본이 깨지지 않게 교체 방식
  fs.appendFileSync(LOG, JSON.stringify({ ts: new Date().toISOString(), action: body.action, section: r.section, source: cell(body.source), before: r.before, after: r.after }) + '\n');
  return { ok: true, section: r.section, row: r.after };
}

// 훈련용 실행에서 배운 검토 지침을 Review_Method.md 에 중복 없이 덧붙인다
function addLessons(md, lessons) {
  md = md || '# 검토 지침 노트\n\n> 훈련용 실행에서 사람 검토 결과와 비교해 자동으로 쌓이는 지침입니다. 검증 에이전트가 매번 참고하며, 직접 고치거나 지워도 됩니다.\n\n';
  const have = new Set(md.split(/\r?\n/).map(norm));
  const add = [...new Set(lessons.map(cell).filter(Boolean))].filter(l => !have.has(norm('- ' + l)));
  return { md: md.replace(/\s*$/, '\n') + add.map(l => `- ${l}\n`).join(''), added: add.length };
}
function handleMethod(body) {
  const r = addLessons(fs.existsSync(METHOD) ? fs.readFileSync(METHOD, 'utf8') : '', Array.isArray(body.lessons) ? body.lessons : []);
  if (r.added) { fs.writeFileSync(METHOD + '.tmp', r.md); fs.renameSync(METHOD + '.tmp', METHOD); }
  return { ok: true, added: r.added };
}

// 검토 시작 때 법제처에서 다시 확인한 결과를 1번 표에 반영한다.
// rows: [{ name(표의 현행명칭), status: 'same'|'changed'|그 외, newName, ministry, number, date }]
// same/changed 는 반영하고(최종확인일 = 오늘), 명칭·부처·번호가 바뀌면 옛 값을 3번 표에 남긴다. abolished 는 1번 표에서 빼 4번 표로 옮긴다. complete 일 때만 Updated 를 오늘로 바꾼다.
function refreshRules(md, rows, today, complete) {
  const eol = md.includes('\r\n') ? '\r\n' : '\n', lines = md.split(/\r?\n/);
  const sec = n => lines.findIndex(l => new RegExp(`^##\\s*${n}\\.`).test(l));
  const s1 = sec(1); if (s1 < 0) throw new Error('All_Rules.md에서 "## 1." 섹션을 찾지 못했습니다.');
  let e1 = lines.findIndex((l, i) => i > s1 && /^##\s/.test(l)); if (e1 < 0) e1 = lines.length;
  const changes = [], history = [], gone = []; let confirmed = 0;
  for (let i = s1; i < e1; i++) {
    if (!lines[i].startsWith('|') || /^\|\s*-/.test(lines[i])) continue;
    const c = splitRow(lines[i]); if (c.length !== 8 || c[0] === '구분') continue;
    const u = rows.find(r => r && norm(r.name) === norm(c[1]));
    if (u && u.status === 'abolished') { // 폐지: 1번 표에서 빼고 아래에서 4번 표에 넣는다
      gone.push({ name: c[1], before: lines[i], row: toRow([c[1], '폐지', cell(u.replacement), cell(`${today} 법제처 확인 자동 이동. ${u.note || ''}`)]) });
      lines.splice(i--, 1); e1--; continue;
    }
    if (!u || (u.status !== 'same' && u.status !== 'changed')) continue;
    const old = [...c];
    if (u.status === 'changed') [['newName', 1], ['ministry', 2], ['number', 3], ['date', 4]].forEach(([k, j]) => { if (cell(u[k])) c[j] = cell(u[k]); });
    c[7] = today; confirmed++;
    const before = lines[i]; lines[i] = toRow(c);
    if ([1, 2, 3, 4].some(j => old[j] !== c[j])) changes.push({ before, after: lines[i] });
    if ([1, 2, 3, 4].some(j => old[j] && norm(old[j]) !== norm(c[j]))) { // 옛 표기를 인용한 문서를 계속 잡아내도록 3번 표에 기록
      const fmt = x => x[1] + (x[3] || x[4] || x[2] ? `(${[x[3], x[4] && x[4] + ' 시행', x[2]].filter(Boolean).join(', ')})` : '');
      history.push(toRow([norm(old[1]) !== norm(c[1]) ? '명칭변경' : old[3] && norm(old[3]) !== norm(c[3]) ? '번호변경' : '개정', fmt(old), fmt(c), `${today} 법제처 확인 자동 반영`]));
    }
  }
  const s3 = sec(3);
  if (history.length && s3 >= 0) {
    let last = -1; for (let i = s3 + 1; i < lines.length && !/^##\s/.test(lines[i]); i++) if (lines[i].startsWith('|')) last = i;
    if (last >= 0) lines.splice(last + 1, 0, ...history);
  }
  const s4 = sec(4);
  if (gone.length) {
    if (s4 < 0) throw new Error('All_Rules.md에서 "## 4." 섹션을 찾지 못했습니다.');
    let last = -1; const have = new Set();
    for (let i = s4 + 1; i < lines.length && !/^##\s/.test(lines[i]); i++) if (lines[i].startsWith('|')) { last = i; have.add(norm(splitRow(lines[i])[0])); }
    if (last < 0) throw new Error('섹션 4에 표가 없습니다.');
    const add = gone.filter(g => !have.has(norm(g.name))); // 이미 4번 표에 있으면 1번 표에서 빼기만 한다
    lines.splice(last + 1, 0, ...add.map(g => g.row));
    for (const g of gone) changes.push({ before: g.before, after: g.row, moved: 4 });
  }
  const head = lines.findIndex(l => /^Updated\s/.test(l));
  if (complete && head >= 0) lines[head] = `Updated ${today}`;
  return { md: lines.join(eol), confirmed, changes, history, moved: gone.map(g => g.name) };
}
function handleRefresh(body) {
  const r = refreshRules(fs.readFileSync(RULES, 'utf8'), Array.isArray(body.rows) ? body.rows : [], ymd(), body.complete === true);
  fs.writeFileSync(RULES + '.tmp', r.md); fs.renameSync(RULES + '.tmp', RULES);
  for (const c of r.changes) fs.appendFileSync(LOG, JSON.stringify({ ts: new Date().toISOString(), action: 'refresh', section: 1, ...c }) + '\n');
  return { ok: true, confirmed: r.confirmed, changed: r.changes.length - r.moved.length, moved: r.moved };
}
const POST = { '/api/rules': handleAdd, '/api/method': handleMethod, '/api/refresh': handleRefresh };

const STATIC = { '/Review_Method.md': 'Review_Method.md', '/': 'index.html', '/index.html': 'index.html', '/core.js': 'core.js', '/All_Rules.md': 'All_Rules.md', '/(양식)Review_Result.hwpx': '(양식)Review_Result.hwpx' };
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.md': 'text/plain', '.hwpx': 'application/octet-stream' };

function serve() {
  const okHosts = [`127.0.0.1:${PORT}`, `localhost:${PORT}`];
  http.createServer((req, res) => {
    const send = (code, body, type = 'application/json') => { res.writeHead(code, { 'Content-Type': type + '; charset=utf-8', 'Cache-Control': 'no-store' }); res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body)); };
    if (!okHosts.includes(req.headers.host)) return send(403, { error: 'forbidden' });
    let url = req.url.split('?')[0]; try { url = decodeURIComponent(url); } catch {}
    if (req.method === 'GET' && STATIC[url]) {
      const f = path.join(DIR, STATIC[url]);
      return fs.existsSync(f) ? send(200, fs.readFileSync(f), TYPES[path.extname(f)]) : send(404, { error: 'not found' });
    }
    if (req.method === 'POST' && POST[url]) {
      // 다른 사이트가 이 주소로 몰래 쓰기를 못 하도록 출처 확인
      if (!okHosts.includes((req.headers.origin || '').replace('http://', ''))) return send(403, { error: '허용되지 않은 출처' });
      let data = ''; req.on('data', d => { data += d; if (data.length > 100000) req.destroy(); });
      req.on('end', () => { try { send(200, POST[url](JSON.parse(data))); } catch (e) { send(400, { error: e.message }); } });
      return;
    }
    send(404, { error: 'not found' });
  }).listen(PORT, '127.0.0.1', () => console.log(`http://127.0.0.1:${PORT}/index.html  (종료: Ctrl+C)`));
}

module.exports = { addRule, addLessons, refreshRules, handleAdd, handleMethod, handleRefresh };
if (require.main === module) serve();
