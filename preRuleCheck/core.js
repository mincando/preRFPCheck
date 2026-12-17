// 브라우저(index.html)와 Node(test.js) 양쪽에서 쓰는 순수 로직: 기준표 파싱, HWPX 파싱, 인용 추출, 후처리
(function (root) {
  const collapse = s => s.replace(/\s+/g, ' ').trim();
  // 띄어쓰기·낫표·가운뎃점·문장부호 차이는 같은 표기로 본다 (비지적 규칙)
  const norm = s => s.normalize('NFC').replace(/[\s「」『』〈〉《》<>·ㆍ・‧,.\-–()（）\[\]'"“”‘’]/g, '');
  const noParen = s => s.replace(/[(（][^)）]*[)）]/g, ' ').trim();

  // All_Rules.md의 4개 표에서 스캔용 명칭(현행명·약칭·구명칭·폐기명칭)을 뽑는다
  function parseRuleNames(md) {
    const names = new Set();
    let sec = 0;
    for (const line of md.split(/\r?\n/)) {
      const h = line.match(/^##\s*(\d)\./);
      if (h) { sec = +h[1]; continue; }
      if (!line.startsWith('|') || /^\|\s*-/.test(line)) continue;
      const c = line.split('|').slice(1, -1).map(x => x.trim());
      if (['구분', '유형', '변경유형', '폐기 명칭'].includes(c[0])) continue; // 표 머리글
      const add = (s, sep) => (s || '').split(sep).forEach(n => names.add(noParen(n)));
      if (sec === 1) { add(c[1], /\n/); add(c[6], ','); }
      else if (sec === 2) { add(c[1], /\n/); add(c[4], ','); }
      else if (sec === 3) add(c[1], ' / ');
      else if (sec === 4) add(c[0], /\n/);
    }
    // 기준표의 '구 기준' 칸에는 "2021.11.", "제9호" 같은 조각도 있다. 이런 것은 본문 어디에나 나오므로 이름으로 쓰지 않는다.
    return [...names].map(n => n.replace(/[\s·ㆍ・‧]/g, ''))
      .filter(n => (n.match(/[가-힣A-Za-z]/g) || []).length >= 3 && !/^제\d+[조호항]/.test(n))
      .sort((a, b) => b.length - a.length);
  }

  const ENT = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" };
  const decode = s => s.replace(/&(#x?[0-9a-f]+|\w+);/gi, (m, e) =>
    e[0] === '#' ? String.fromCodePoint(e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : +e.slice(1)) : (ENT[e] ?? m));

  // HWPX section XML → [{page, text}]. state = {page, prevV} 를 구역 간에 이어서 넘긴다.
  // shortcut: 쪽 번호는 한글이 저장해 둔 줄 배치(lineseg vertpos)가 위로 되돌아가는 지점과
  // 표 행 높이 누적으로 추정한다(±1~2쪽 오차 가능). 정확한 쪽이 필요하면 PDF로 변환해 넣을 것.
  function parseHwpxSection(xml, state) {
    const blocks = [];
    const re = /<(\/?)([\w:]+)([^>]*?)(\/?)>|([^<]+)/g;
    let m, pDepth = 0, tbl = 0, skip = 0, inT = 0, buf = '', row = '', pending = [], vs = [], brk = false, tblY = 0, rowH = 0, ph = 0;
    state.bodyH ??= 68601; // A4 기본 여백 기준 본문 높이(HWPUNIT)
    while ((m = re.exec(xml))) {
      if (m[5] !== undefined) {
        if (inT && !skip) { const t = decode(m[5]); if (tbl) row += t; else buf += t; }
        continue;
      }
      const close = m[1], tag = m[2], attrs = m[3], self = m[4];
      if (tag === 'hp:header' || tag === 'hp:footer' || tag === 'hp:hiddenComment') { if (!self) skip += close ? -1 : 1; continue; }
      if (skip) continue;
      if (tag === 'hp:pagePr') ph = +(attrs.match(/height="(\d+)"/) || [0, 0])[1];
      else if (tag === 'hp:margin' && ph) {
        const g = k => +(attrs.match(new RegExp(k + '="(\d+)"')) || [0, 0])[1];
        state.bodyH = ph - g('top') - g('bottom') - g('header') - g('footer'); ph = 0;
      }
      else if (tag === 'hp:t') { if (!self) inT = close ? 0 : 1; }
      else if (inT) { if (!close) { if (tbl) row += ' '; else buf += ' '; } } // 탭·줄바꿈 등 hp:t 안의 제어 태그
      else if (tag === 'hp:tbl') { tbl += close ? -1 : 1; }
      else if (tag === 'hp:tr' && tbl === 1) {
        if (!close) { row = ''; rowH = Infinity; }
        else {
          if (collapse(row).replace(/\|/g, '').trim()) pending.push({ text: collapse(row), y: tblY });
          tblY += isFinite(rowH) ? rowH : 0;
        }
      }
      else if (tag === 'hp:cellSz' && tbl === 1) rowH = Math.min(rowH, +(attrs.match(/height="(\d+)"/) || [0, 0])[1]);
      else if (tag === 'hp:tc' && close && tbl === 1) row += ' | ';
      else if (tag === 'hp:lineseg' && pDepth === 1) vs.push(+(attrs.match(/vertpos="(-?\d+)"/) || [0, 0])[1]);
      else if (tag === 'hp:p' && !self) {
        if (!close) {
          if (++pDepth === 1) { buf = ''; pending = []; vs = []; tblY = 0; brk = /pageBreak="1"/.test(attrs); }
        } else {
          if (tbl) row += ' ';
          if (--pDepth === 0) {
            let start = null;
            vs.forEach((v, i) => {
              if (state.prevV !== null && (v < state.prevV || (i === 0 && brk))) state.page++;
              if (i === 0) start = state.page;
              state.prevV = v;
            });
            start ??= state.page;
            if (collapse(buf)) pending.push({ text: collapse(buf), y: 0 });
            const y0 = vs[0] ?? 0, extra = Math.floor((y0 + tblY) / state.bodyH);
            for (const { text, y } of pending) blocks.push({ page: start + Math.floor((y0 + y) / state.bodyH), text });
            if (extra > 0) { state.page += extra; state.prevV = (y0 + tblY) % state.bodyH; } // 표가 다음 쪽으로 넘어감
          }
        }
      }
    }
    return blocks;
  }

  // PDF: 쪽마다 위·아래 2줄 중 30% 이상 쪽에서 반복되는 줄(머리말·꼬리말·쪽번호)을 지운다
  function stripRunningLines(pages) {
    if (pages.length < 4) return pages;
    const sig = l => l.replace(/\d+/g, '#').replace(/\s/g, '');
    const edge = ls => [...ls.slice(0, 2), ...ls.slice(-2)];
    const cnt = new Map();
    for (const ls of pages) for (const s of new Set(edge(ls).map(sig))) cnt.set(s, (cnt.get(s) || 0) + 1);
    return pages.map(ls => ls.filter((l, i) =>
      !((i < 2 || i >= ls.length - 2) && cnt.get(sig(l)) >= pages.length * 0.3)));
  }

  const TAIL = /^(?:\s*(?:시행령|시행규칙))?(?:\s*\d\.\d(?!\d))?(?:\s*[(（\[](?=[^)）\]]*(?:호|고시|예규|훈령|지침|법률|\d{4}))[^)）\]]{0,80}[)）\]])?(?:\s*(?:제\s*\d+\s*조(?:\s*의\s*\d+|\d+\s*의)?(?:\s*제\s*\d+\s*항)?(?:\s*제\s*\d+\s*호)?|\[?별표\s*\d+\]?|별지\s*제?\s*\d+\s*호\s*서식?))?/;
  const LOOSE = [ // 낫표도 없고 기준표에도 없는 인용을 잡는 구조 패턴
    /(?:[가-힣]{2,12}\s*)?(?:고시|예규|훈령|지침|공고|법률|대통령령|부령|총리령)\s*제\s*\d[\d\-]*\s*호/g,
    /[가-힣]{2,20}(?:법|법률|시행령|시행규칙|규정|규칙|지침|기준|고시)\s*(?:시행령|시행규칙)?\s*제\s*\d+\s*조(?:\s*의\s*\d+|\d+\s*의)?/g,
    /W?KWCAG\s*\d(?:\.\d)?|WCAG\s*\d(?:\.\d)?/gi,
    /(?:https?:\/\/|www\.)[A-Za-z0-9.\-_/?=&%#~:]+/g,
  ];

  // blocks → 문서 전체에서 중복 제거된 고유 인용 [{key, text, pages[], snippets[]}]
  // articles=false 이면 조·항·호는 떼어 내고 법령·규정 단위로만 묶는다 (검토 범위: 명칭·번호·시행일까지)
  const ARTICLE_END = /\s*제\s*\d+\s*조(?:\s*의\s*\d+|\d+\s*의)?(?:\s*제\s*\d+\s*항)?(?:\s*제\s*\d+\s*호)?\s*$/;
  function extractCitations(blocks, ruleNames, articles = true) {
    const uniq = new Map();
    for (const { page, text: T } of blocks) {
      const spans = [];
      const free = (s, e) => !spans.some(([a, b]) => s < b && a < e);
      const addTail = (s, e) => { if (free(s, e)) spans.push([s, e + TAIL.exec(T.slice(e))[0].length]); };

      for (const m of T.matchAll(/[「『]\s*[^」』]{2,80}?\s*[」』]/g)) addTail(m.index, m.index + m[0].length);

      // 기준표 명칭은 띄어쓰기·가운뎃점을 무시하고 찾은 뒤 원문 위치로 되돌린다
      let stripped = ''; const map = [];
      for (let i = 0; i < T.length; i++) if (!/[\s·ㆍ・‧]/.test(T[i])) { stripped += T[i]; map.push(i); }
      for (const n of ruleNames)
        for (let i = stripped.indexOf(n); i >= 0; i = stripped.indexOf(n, i + n.length))
          addTail(map[i], map[i + n.length - 1] + 1);

      for (const re of LOOSE) for (const m of T.matchAll(re)) if (free(m.index, m.index + m[0].length)) spans.push([m.index, m.index + m[0].length]);

      for (const [s, e] of spans) {
        let text = collapse(T.slice(s, e));
        if (!articles) text = text.replace(ARTICLE_END, '');
        const key = norm(text);
        if (key.length < 3) continue;
        let u = uniq.get(key);
        if (!u) uniq.set(key, u = { key, text, pages: [], snippets: [] });
        if (!u.pages.includes(page)) u.pages.push(page);
        if (u.snippets.length < 2) u.snippets.push(collapse(T.slice(Math.max(0, s - 80), e + 80)));
      }
    }
    return [...uniq.values()];
  }

  // AI가 띄어쓰기·낫표·가운뎃점 차이만으로 지적한 항목은 결정론적으로 "현행"으로 되돌린다
  function postFilter(r) {
    const m = (r.fix || '').match(/^(.+?)\s*(?:→|->)\s*(.+?)(?:\s*(?:으로|로)?\s*(?:현행화|수정|변경)\s*필요.*)?$/);
    if (r.verdict !== '현행' && m && norm(m[1]) === norm(m[2])) return { ...r, verdict: '현행' };
    return r;
  }

  // ---- 결과 보고서: (양식)Review_Result.hwpx 의 section0.xml 에 검토 결과를 채운다 ----
  const esc = s => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  // "으로/로" 선택: 마지막 글자의 받침 유무(ㄹ 받침은 "로")
  function josa(s) {
    const c = s.replace(/[)\]」』\s]+$/, '').slice(-1);
    if (/[가-힣]/.test(c)) { const j = (c.charCodeAt(0) - 0xAC00) % 28; return j === 0 || j === 8 ? '로' : '으로'; }
    return /[0367]/.test(c) ? '으로' : '로'; // 영·삼·육·칠은 받침 있음
  }
  // 한 지적 → [{k:'b'|'p'|'h', s}] (굵게 쪽번호 / 일반 / 강조) — 양식 (예시)의 서식을 따른다
  function reportSegments(r) {
    const seg = [{ k: 'b', s: `(p.${r.pages.join(', ')})` }];
    const m = (r.fix || '').match(/^(.+?)\s*(?:→|->)\s*(.+)$/);
    const to = t => t.replace(/\s*(?:으로|로)?\s*현행화\s*필요.*$/, '').trim();
    if (m) seg.push({ k: 'p', s: ` ${m[1].trim()} → ` }, { k: 'h', s: to(m[2]) }, { k: 'p', s: `${josa(to(m[2]))} 현행화 필요` });
    else if (r.verdict === '수정 필요' && r.fix) seg.push({ k: 'p', s: ` ${r.quoted} → ` }, { k: 'h', s: to(r.fix) }, { k: 'p', s: `${josa(to(r.fix))} 현행화 필요` });
    else seg.push({ k: 'p', s: ` ${r.quoted} → ${r.fix || '현행 여부 확인 필요'}` });
    return seg;
  }
  const RUN = { b: 65, p: 57, h: 62 }; // 양식 (예시) 박스가 쓰는 글자 모양 번호
  function fillReport(xml, items) {
    // 1) 양식 안내용 (예시) 박스(문서의 첫 표)를 지운다
    const t0 = xml.indexOf('<hp:tbl ');
    if (t0 >= 0) {
      let depth = 0, i = t0; const re = /<(\/?)hp:tbl[ >]/g; re.lastIndex = t0;
      for (let m; (m = re.exec(xml)); ) { depth += m[1] ? -1 : 1; if (!depth) { i = xml.indexOf('>', m.index) + 1; break; } }
      if (i > t0 && xml.slice(t0, i).includes('(예시)')) xml = xml.slice(0, t0) + xml.slice(i);
    }
    // 2) "법령 지침 정보 현행화 분야" 제목 바로 아래의 빈 "- " 문단들을 지적 목록으로 바꾼다
    const h = xml.indexOf('법령 지침 정보 현행화');
    if (h < 0) throw new Error('양식에서 "법령 지침 정보 현행화 분야 검토 결과" 문단을 찾지 못했습니다.');
    const start = xml.indexOf('</hp:p>', h) + 7;
    let end = start;
    for (;;) {
      const m = /^<hp:p [^>]*>(?:(?!<\/hp:p>)[\s\S])*<\/hp:p>/.exec(xml.slice(end));
      if (!m || m[0].replace(/<[^>]+>/g, '').trim() !== '-') break;
      end += m[0].length;
    }
    if (end === start) throw new Error('양식에서 비어 있는 "- " 문단을 찾지 못했습니다.');
    const run = (id, s) => `<hp:run charPrIDRef="${id}"><hp:t>${esc(s)}</hp:t></hp:run>`;
    const paras = items.map(r => '<hp:p id="0" paraPrIDRef="70" styleIDRef="0" pageBreak="0" columnBreak="0" merged="0">' +
      run(25, '   ') + run(15, '- ') + reportSegments(r).map(g => run(RUN[g.k], g.s)).join('') + '</hp:p>').join('');
    return xml.slice(0, start) + paras + xml.slice(end);
  }

  // ---- 훈련용 채점: 사람이 작성한 Review_Rules.md 목록을 프로그램이 빠짐없이 담았는지 ----
  function lcsLen(a, b) { // 가장 긴 공통 연속 문자열 길이
    let best = 0, prev = new Array(b.length + 1).fill(0);
    for (let i = 0; i < a.length; i++) {
      const cur = [0];
      for (let j = 0; j < b.length; j++) { cur[j + 1] = a[i] === b[j] ? prev[j] + 1 : 0; if (cur[j + 1] > best) best = cur[j + 1]; }
      prev = cur;
    }
    return best;
  }
  // 표기가 조금 달라도 같은 인용으로 본다: 정규화 후 공통 연속 문자열이 8자 이상(짧은 쪽이 짧으면 그 60%)
  const sameCite = (a, b) => {
    const x = norm(a).toLowerCase(), y = norm(b).toLowerCase(), n = Math.min(x.length, y.length);
    return n >= 4 && lcsLen(x, y) >= Math.min(8, Math.ceil(n * 0.6));
  };
  // "- (p.4, 8) 기존 표기 → 현행 표기" 줄들 → [{line, left}] (left = 화살표 앞의 기존 표기)
  function parseGold(md) {
    const items = [];
    for (const l of md.split(/\r?\n/)) {
      const m = l.match(/^\s*[-*·]\s*(.+)$/);
      if (!m) continue;
      const left = m[1].replace(/^\(?\s*p\.?\s*[\d,\s~\-]+\)?\s*/i, '').split(/→|->/)[0].trim();
      if (norm(left).length >= 4) items.push({ line: m[1].trim(), left });
    }
    return items;
  }
  // 점수 = 사람 지적 중 프로그램이 "수정 필요/개정 확인 필요"로 잡은 비율(0~100). misses[].cites = 추출은 됐지만 지적하지 않은 인용
  function scoreGold(gold, cites, getResult) {
    const flagged = r => !!r && (r.verdict === '수정 필요' || r.verdict === '개정 확인 필요');
    const misses = [];
    for (const g of gold) {
      const cs = cites.filter(c => sameCite(g.left, c.text) || sameCite(g.left, getResult(c.id)?.quoted || ''));
      if (!cs.some(c => flagged(getResult(c.id)))) misses.push({ gold: g, cites: cs });
    }
    return { score: gold.length ? Math.round((gold.length - misses.length) / gold.length * 100) : 100, misses };
  }

  const api = { parseGold, scoreGold, sameCite, fillReport, reportSegments, collapse, norm, parseRuleNames, parseHwpxSection, stripRunningLines, extractCitations, postFilter };
  if (typeof module !== 'undefined') module.exports = api; else root.Core = api;
})(this);
