// 부산분양요정 블로그 위젯: 데이터 수집 → docs/finance.png, docs/busan.png, docs/data.json
import { Resvg } from '@resvg/resvg-js';
import iconv from 'iconv-lite';
import fs from 'node:fs';

const K = {
  datagokr: process.env.DATAGOKR_KEY || '',
  ecos: process.env.ECOS_KEY || 'sample',
  rone: process.env.RONE_KEY || '',
};
const OUT = 'docs';
fs.mkdirSync(OUT, { recursive: true });
const now = new Date(Date.now() + 9 * 3600e3); // KST
const ymd = (d) => d.toISOString().slice(0, 10).replace(/-/g, '');
const ym = (d) => ymd(d).slice(0, 6);
const addMonth = (d, m) => { const x = new Date(d); x.setUTCDate(1); x.setUTCMonth(x.getUTCMonth() + m); return x; };
const prevData = fs.existsSync(`${OUT}/data.json`) ? JSON.parse(fs.readFileSync(`${OUT}/data.json`, 'utf8')) : {};

async function get(url, opt = {}) {
  const r = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0' }, signal: AbortSignal.timeout(20000), ...opt });
  if (!r.ok) throw new Error(`${r.status} ${url.split('?')[0]}`);
  return r;
}
// 실패하면 지난번 값 유지
const DEBUG = {};
async function safe(name, fn) {
  try { const v = await fn().catch(async () => { await new Promise((r) => setTimeout(r, 3000)); return fn(); }); console.log('OK', name, JSON.stringify(v)); return v; }
  catch (e) { console.log('FAIL', name, e.message); DEBUG[name] = e.message.slice(0, 300); return prevData[name] || null; }
}

async function ecos(stat, cycle, from, to, item) {
  const u = `https://ecos.bok.or.kr/api/StatisticSearch/${K.ecos}/json/kr/1/${K.ecos === 'sample' ? 10 : 100}/${stat}/${cycle}/${from}/${to}/${item}`;
  const j = await (await get(u)).json();
  const rows = j.StatisticSearch?.row;
  if (!rows?.length) throw new Error(JSON.stringify(j).slice(0, 200));
  return rows.map((r) => ({ t: r.TIME, v: +r.DATA_VALUE }));
}

const baseRate = () => safe('baseRate', async () => {
  const rows = await ecos('722Y001', 'M', ym(addMonth(now, K.ecos === 'sample' ? -9 : -24)), ym(now), '0101000');
  const last = rows.at(-1);
  const prev = [...rows].reverse().find((r) => r.v !== last.v);
  return { v: last.v, d: prev ? +(last.v - prev.v).toFixed(2) : 0, t: last.t };
});

const mortgage = () => safe('mortgage', async () => {
  const rows = await ecos('121Y006', 'M', ym(addMonth(now, -6)), ym(now), 'BECBLA0302');
  const [p, l] = rows.slice(-2);
  return { v: l.v, d: +(l.v - p.v).toFixed(2), t: l.t };
});

const cofix = () => safe('cofix', async () => {
  const buf = Buffer.from(await (await get('https://portal.kfb.or.kr/fingoods/cofix.php')).arrayBuffer());
  const txt = iconv.decode(buf, 'euc-kr').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ');
  const m = txt.match(/신규취급액기준 COFIX 공시일 : (\d{4})\. (\d{2})\. (\d{2})\. (\d\.\d{2})%/);
  if (!m) throw new Error('cofix parse');
  const v = +m[4];
  // 과거표: 신규/잔액/신잔액 3개씩 → 최신 다음 줄의 첫 값이 전월 신규
  const after = txt.slice(txt.indexOf('단기 COFIX'));
  const nums = [...after.matchAll(/(?<![\d.])(\d\.\d{2})(?![\d%])/g)].map((x) => +x[1]);
  const pv = nums[0] === v ? nums[3] : null;
  return { v, d: pv != null ? +(v - pv).toFixed(2) : null, t: `${m[1]}${m[2]}${m[3]}` };
});

// 한국부동산원 주간 아파트 가격지수 → 부산 주간 변동률 계산
const RONE_TBL = { sale: 'T244183132827305', jeonse: 'T247713133046872' };
async function roneWeekly(name) {
  return safe(name, async () => {
    if (!K.rone) throw new Error('no RONE key');
    const d = new Date(now - 35 * 864e5);
    const wk = Math.max(1, Math.ceil(((d - Date.UTC(d.getUTCFullYear(), 0, 1)) / 864e5 + 1) / 7));
    let all = [], j;
    for (let pi = 1; pi <= 5; pi++) {
      const u = `https://www.reb.or.kr/r-one/openapi/SttsApiTblData.do?KEY=${K.rone}&Type=json&pIndex=${pi}&pSize=1000&STATBL_ID=${RONE_TBL[name]}&DTACYCLE_CD=WK&START_WRTTIME=${d.getUTCFullYear()}${String(wk).padStart(2, '0')}`;
      j = await (await get(u)).json();
      const part = j.SttsApiTblData?.[1]?.row || [];
      all = all.concat(part);
      if (part.length < 1000) break;
    }
    const rows = all.filter((r) => r.CLS_FULLNM === '부산');
    if (rows.length < 2) throw new Error('no 부산 rows ' + JSON.stringify(j).slice(0, 200));
    rows.sort((a, b) => a.WRTTIME_IDTFR_ID.localeCompare(b.WRTTIME_IDTFR_ID));
    const [p, l] = rows.slice(-2);
    const [, mm, dd] = l.WRTTIME_DESC.split('-');
    return { v: +((l.DTA_VAL / p.DTA_VAL - 1) * 100).toFixed(2), t: `${+mm}/${+dd}` };
  });
}

const BUSAN = ['26110', '26140', '26170', '26200', '26230', '26260', '26290', '26320', '26350', '26380', '26410', '26440', '26470', '26500', '26530', '26710'];
const deals = () => safe('deals', async () => {
  if (!K.datagokr) throw new Error('no DATAGOKR key');
  const count = async (m) => {
    let s = 0;
    for (const c of BUSAN) {
      const u = `https://apis.data.go.kr/1613000/RTMSDataSvcAptTrade/getRTMSDataSvcAptTrade?serviceKey=${encodeURIComponent(K.datagokr)}&LAWD_CD=${c}&DEAL_YMD=${m}&numOfRows=1&pageNo=1`;
      const x = await (await get(u)).text();
      const n = x.match(/<totalCount>(\d+)<\/totalCount>/);
      if (!n) throw new Error('deals parse ' + x.slice(0, 200));
      s += +n[1];
    }
    return s;
  };
  const m1 = ym(addMonth(now, -1)), m2 = ym(addMonth(now, -2));
  const a = await count(m1), b = await count(m2);
  return { v: a, d: a - b, t: m1 };
});

// ---------- 그리기 ----------
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;');
const UP = '#e5484d', DN = '#2f6fe4', GRAY = '#8a7fa0';
function fmt(x, unit, digits = 2) {
  if (!x || x.v == null) return { val: `--${unit}`, dl: '', c: GRAY };
  const val = (unit === '건' ? x.v.toLocaleString('ko-KR') : x.v.toFixed(digits)) + unit;
  const d = x.d;
  if (d == null) return { val, dl: '', c: GRAY };
  if (d === 0) return { val, dl: '― 유지', c: GRAY };
  const s = unit === '건' ? Math.abs(d).toLocaleString('ko-KR') : Math.abs(d).toFixed(digits);
  return { val, dl: `${d > 0 ? '▲' : '▼'}${s}${unit === '건' ? '' : 'p'}`, c: d > 0 ? UP : DN };
}
function signed(x) {
  if (!x || x.v == null) return { val: '--%', dl: '', c: GRAY };
  const v = x.v;
  return { val: `${v > 0 ? '+' : ''}${v.toFixed(2)}%`, dl: v > 0 ? '▲상승' : v < 0 ? '▼하락' : '―보합', c: v > 0 ? UP : v < 0 ? DN : GRAY };
}
const mlabel = (t) => (t && t.length >= 6 ? `${+t.slice(4, 6)}월` : '');

// 170px 표시 기준(2배 해상도 340px): 글자 크게, 항목은 2줄(이름 / 값)로 배치
function card(title, sub, rows, foot) {
  const W = 340, top = 112, rh = 128, H = top + rows.length * rh + 74;
  let y = top;
  const body = rows.map((r) => {
    const g = `
    <text x="20" y="${y + 40}" font-size="27" font-weight="700" fill="#3b2d55">${esc(r.label)}</text>
    <text x="${W - 20}" y="${y + 40}" font-size="20" font-weight="500" fill="${GRAY}" text-anchor="end">${esc(r.note || '')}</text>
    <text x="20" y="${y + 96}" font-size="46" font-weight="900" fill="#2b1a4a">${esc(r.f.val)}</text>
    <text x="${W - 20}" y="${y + 94}" font-size="25" font-weight="700" fill="${r.f.c}" text-anchor="end">${esc(r.f.dl)}</text>
    ${r.last ? '' : `<line x1="20" x2="${W - 20}" y1="${y + rh - 4}" y2="${y + rh - 4}" stroke="#e6dbf7" stroke-width="2"/>`}`;
    y += rh;
    return g;
  }).join('');
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
  <defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#7b4fd6"/><stop offset="1" stop-color="#d46ab0"/></linearGradient></defs>
  <rect x="2" y="2" width="${W - 4}" height="${H - 4}" rx="20" fill="#fff" stroke="#c9a8f0" stroke-width="4"/>
  <path d="M2 22 a20 20 0 0 1 20 -20 h${W - 44} a20 20 0 0 1 20 20 v78 h-${W - 4} z" fill="url(#g)"/>
  <text x="20" y="40" font-size="22" font-weight="700" fill="#ffe9f3">${esc(sub)}</text>
  <text x="20" y="82" font-size="34" font-weight="900" fill="#fff">${esc(title)}</text>
  ${body}
  <text x="20" y="${H - 42}" font-size="19" font-weight="500" fill="${GRAY}">${esc(foot[0])}</text>
  <text x="20" y="${H - 16}" font-size="19" font-weight="500" fill="${GRAY}">${esc(foot[1])}</text>
</svg>`;
}

function png(svg, file) {
  const r = new Resvg(svg, {
    font: { fontFiles: ['fonts/Pretendard-Medium.otf', 'fonts/Pretendard-Bold.otf', 'fonts/Pretendard-Black.otf'], loadSystemFonts: false, defaultFontFamily: 'Pretendard' },
    fitTo: { mode: 'original' },
  });
  fs.writeFileSync(file, r.render().asPng());
}

const [br, mg, cf, sale, jeonse, dl] = await Promise.all([baseRate(), mortgage(), cofix(), roneWeekly('sale'), roneWeekly('jeonse'), deals()]);
const today = `${now.getUTCFullYear()}.${now.getUTCMonth() + 1}.${now.getUTCDate()}`;

png(card('부동산 금융지표', '부산분양요정 · 금리 체크', [
  { label: '기준금리', note: '한국은행', f: fmt(br, '%') },
  { label: '주택담보대출', note: `${mlabel(mg?.t)} 평균`, f: fmt(mg, '%') },
  { label: 'COFIX', note: `신규 ${cf?.t ? `${+cf.t.slice(4, 6)}/${+cf.t.slice(6)}` : ''}`, f: fmt(cf, '%'), last: true },
], ['출처 한국은행·은행연합회', `${today} 업데이트`]), `${OUT}/finance.png`);

png(card('부산 아파트 동향', '부산분양요정 · 시장 체크', [
  { label: '매매가격', note: `주간 ${sale?.t || ''}`, f: signed(sale) },
  { label: '전세가격', note: `주간 ${jeonse?.t || ''}`, f: signed(jeonse) },
  { label: '거래량', note: `${mlabel(dl?.t)} 신고`, f: fmt(dl, '건'), last: true },
], ['출처 한국부동산원·국토부', `${today} 업데이트`]), `${OUT}/busan.png`);

const rone = {};
fs.writeFileSync(`${OUT}/data.json`, JSON.stringify({ baseRate: br, mortgage: mg, cofix: cf, sale, jeonse, deals: dl, _rone: rone, _debug: DEBUG, updated: now.toISOString() }, null, 1));
console.log('done');
