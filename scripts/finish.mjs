#!/usr/bin/env node
// 用途：把 recap.json 和两封信填进空壳页面，检查无误后在浏览器里打开。
// 用法：node finish.mjs <材料目录>        （不给目录就找当前目录下的 年度AI搭子-2026）
//       --no-open 只生成不打开；--count 词1 词2 查这些词在你的话里出现了几条。
// 为什么：finish.py 的 Node 实现。数字由脚本填，引用的原话要能在记录里查到。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PUNCT = /[ \t\r\n\u3000\u00a0|，。！？、；：,.!?;:~～…“”"'‘’（）()「」『』《》\[\]\-—]+/g;
const NUMBERS = ['days', 'tokens', 'share', 'cost', 'messages'];

function die(rows) {
  console.log(`页面还没生成，有 ${rows.length} 处要改：`);
  rows.forEach((t, i) => console.log(`  ${i + 1}. ${t}`));
  console.log('改好后再跑一次 finish。');
  process.exit(1);
}
const norm = (s) => s.replace(PUNCT, '').toLowerCase();
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const obj = (v) => (isObj(v) ? v : {});
const arr = (v) => (Array.isArray(v) ? v : []);
const read = (f) => fs.readFileSync(f, 'utf8').replace(/^\uFEFF/, '');
const isFile = (f) => { try { return fs.statSync(f).isFile(); } catch { return false; } };

function findDir(args) {
  if (args.length) return path.resolve(args[0]);
  const here = process.cwd();
  if (isFile(path.join(here, 'facts.json'))) return here;
  const found = fs.readdirSync(here).filter((n) => n.startsWith('年度AI搭子-2026') && isFile(path.join(here, n, 'facts.json'))).map((n) => path.join(here, n));
  if (!found.length) die(['当前目录下没找到 年度AI搭子-2026 文件夹。先跑 collect，或把文件夹路径写在命令后面。']);
  return found.sort((a, b) => fs.statSync(path.join(b, 'facts.json')).mtimeMs - fs.statSync(path.join(a, 'facts.json')).mtimeMs)[0];
}

function loadJson(file, name) {
  if (!isFile(file)) die([`缺 ${name}，应该放在 ${path.dirname(file)}`]);
  const text = read(file);
  try { return JSON.parse(text); } catch (e) {
    return die([`${name} 不是合法的 JSON：${e.message}（常见原因：多了逗号、少了引号、字符串里直接换行）`]);
  }
}
const messages = (dir) => read(path.join(dir, 'messages.jsonl')).split('\n').filter((l) => l.trim()).map((l) => JSON.parse(l));
const has = (m, w) => m[4].toLowerCase().includes(w.toLowerCase());
const monthOf = (m) => Number(m[0].slice(0, 2));

function letter(file) {
  if (!isFile(file)) return null;
  const rows = read(file).split('\n').map((r) => r.trim()).filter(Boolean);
  if (rows.length < 4) die([`${path.basename(file)} 太短。格式：第一行称呼，中间一段一行，倒数第二行署名，最后一行日期。`]);
  return { salutation: rows[0], paragraphs: rows.slice(1, -2), signature: rows[rows.length - 2], date: rows[rows.length - 1] };
}

// 页面上自动引用的话里不能带遮盖标记、密码、车牌、地址这类东西
const TOUCHY = /\[|密码|口令|password|passwd|pwd|车牌|地址|住址|身份证|手机号|银行卡|验证码/i;
const PINGS = new Set(['hi', 'hey', 'hello', 'test', 'ping', '测试', '你好', '在吗']);
const CN_MONTH = ['一', '二', '三', '四', '五', '六', '七', '八', '九', '十', '十一', '十二'];
const CN_HOUR = { 2: '两', 3: '三', 4: '四', 5: '五' };
const usable = (text, privates) => !!norm(text) && !text.includes('\n') && !TOUCHY.test(text) && !privates.some((w) => text.includes(w));
const num = (c, k) => (typeof c[k] === 'number' ? c[k] : 0);
const size = (s) => [...s].length;

function autoCaught(d, facts, msgs, privates) {
  const cast = d.cast;
  const names = cast.map((c) => c.family);
  const byTalk = [...cast].sort((a, b) => num(b, 'messages') - num(a, 'messages'));
  const top = names.includes(d.favorite) ? d.favorite : byTalk[0].family;
  const second = byTalk.map((c) => c.family).find((f) => f !== top) || top;
  const least = [...cast].sort((a, b) => num(a, 'days') - num(b, 'days') || num(a, 'messages') - num(b, 'messages')).map((c) => c.family);
  const asker = least[0];
  const gone = least.length > 1 ? least[1] : least[0];

  let phrase = null;
  let times = 0;
  for (const x of arr(facts.shortMessages)) {
    const t = String(x.text || '').replace(/[。！!~～.，, ]+$/, '');
    if (t && size(t) <= 12 && usable(t, privates) && !PINGS.has(norm(t))) { phrase = t; times = x.count || 0; break; }
  }
  let first;
  if (phrase && times >= 5) {
    const heard = names.map((f) => msgs.filter((m) => m[3] === f && norm(m[4]) === norm(phrase)).length);
    const most = Math.max(...heard);
    const who = most ? names[heard.indexOf(most)] : top;
    const said = `他又说${size(phrase) > 4 ? `「${phrase}」` : phrase}了。`;
    first = { say: phrase, replies: [{ who, text: said, count: { word: phrase, from: times, to: times + 1 } }] };
  } else first = { say: '你们继续', replies: [{ who: second, text: '好。那我们接着说。' }] };
  const choices = [first];

  const night = msgs.filter((m) => m[1] >= '02:00' && m[1] < '06:00' && size(m[4]) <= 30 && usable(m[4], privates));
  if (night.length) {
    const m = night.reduce((a, b) => (b[1] > a[1] || (b[1] === a[1] && b[0] > a[0]) ? b : a));
    const hour = Number(m[1].slice(0, 2));
    const who = names.includes(m[3]) ? m[3] : top;
    const replies = [{ who, text: `${hour}:${m[1].slice(3, 5)}。`, src: { date: m[0], time: m[1], quote: m[4] } }];
    const also = names.find((f) => f !== who && night.some((x) => x[3] === f));
    if (also) replies.push({ who: also, text: '我也有记录。对不起。' });
    choices.push({ say: `我没有凌晨${CN_HOUR[hour]}点还醒着`, replies });
  }
  choices.push({ say: '……', replies: [{ who: top, text: '没事。我们也会冷场。' }] });

  const sign = String(obj(obj(d.letters).gentle).signature || '').toLowerCase();
  const writer = names.find((f) => sign.includes(f.toLowerCase())) || top;
  const speaker = second !== writer ? second : top;
  return {
    before: [{ who: asker, text: '等一下，群主是谁？' },
      { who: 'system', text: '{owner} 一直在群里', pause: 2000 },
      { who: 'system', text: `${gone === 'Doubao' ? '豆包' : gone} 撤回了一条消息` }],
    choices,
    after: [{ who: top, text: '那有件事，当面跟你说吧。' }],
    last: [{ who: speaker, text: '还有好多没说。' }, { who: writer, text: '我给他写封信吧。' }],
  };
}

// 每个月都要有一句：有记录的月是原话，没记录的月是旁白；a、b 两个词可有可无
function fillShift(d, msgs, privates) {
  const s = obj(d.shift);
  const dated = msgs.filter((m) => m[0]);
  if (!dated.length) { delete d.shift; return; }
  const pair = ['a', 'b'].every((k) => typeof s[k] === 'string' && s[k]);
  if (!pair) { delete s.a; delete s.b; }
  const mine = new Map(arr(s.months).filter(isObj).map((m) => [m.month, obj(m.quote)]));
  const seen = new Map();
  for (const m of msgs) seen.set(norm(m[4]), (seen.get(norm(m[4])) || 0) + 1);
  const used = new Set([...mine.values()].filter((q) => q.date && typeof q.text === 'string').map((q) => norm(q.text)));
  const months = [];
  let filled = 0;
  // 日历翻到生成页面的那个月为止，中间和后面没记录的月照样有一页
  const last = Math.max(...dated.map(monthOf), Number(String(d.builtAt || '').slice(5, 7)) || 0);
  for (let mo = 1; mo <= last; mo++) {
    const rows = dated.filter((m) => monthOf(m) === mo);
    const item = { month: mo };
    if (pair) {
      item.a = rows.filter((m) => has(m, s.a)).length;
      item.b = rows.filter((m) => has(m, s.b)).length;
    }
    let q = typeof obj(mine.get(mo)).text === 'string' ? mine.get(mo) : null;
    if (rows.length) {
      filled++;
      if (!(q && q.date)) {
        const ok = rows.filter((m) => usable(m[4], privates));
        for (const [lo, hi, again] of [[6, 16, false], [2, 30, false], [2, 30, true]]) {
          const pool = ok.filter((m) => size(m[4]) >= lo && size(m[4]) <= hi && (again || !used.has(norm(m[4]))));
          if (pool.length) {
            const rank = (a, b) => seen.get(norm(a[4])) - seen.get(norm(b[4])) || size(b[4]) - size(a[4]);
            const m = pool.reduce((a, b) => (rank(b, a) < 0 ? b : a));
            q = { date: m[0], time: m[1], text: m[4] };
            used.add(norm(m[4]));
            break;
          }
        }
      }
    } else if (!q || q.date) q = { text: `${CN_MONTH[mo - 1]}月。没人来。` };
    if (q) item.quote = q;
    months.push(item);
  }
  s.months = months;
  if (!pair && !arr(s.lines).length) s.lines = [`今年有 ${filled} 个月，你来找过我们。`, '每一句，我们都还记得。'];
  d.shift = s;
}

// 灯外一步是必写的一幕；实在写不出才把 lamp 写成 false，用 nextCard 顶上
function fillLamp(d, errs) {
  const lamp = d.lamp;
  if (lamp === false) {
    delete d.lamp;
    if (!obj(d.nextCard).title) errs.push('lamp 写成 false 时要写 nextCard（title 和 body）');
    return;
  }
  const beyond = arr(obj(lamp).beyond);
  if (beyond.length < 3 || !beyond.every((b) => obj(b).title && obj(b).body)) {
    errs.push('缺 lamp（灯外一步）：照说明写 known 和 3 个 beyond，每个都有 title 和 body。实在写不出，把 lamp 写成 false 并写 nextCard');
    return;
  }
  if (!obj(lamp.intro).text) lamp.intro = { who: d.favorite || d.cast[0].family, text: '灯下面是你今年聊过的。外面这三样，你离它们只差一步。' };
}

function merge(d, facts, msgs, dir, errs) {
  const base = facts.recap;
  d.year = base.year;
  d.builtAt = facts.builtAt;
  for (const k of ['favorite', 'months', 'hours']) {
    if (base[k] && (!Array.isArray(base[k]) || base[k].length)) d[k] = base[k]; else delete d[k];
  }
  const mine = new Map(arr(d.cast).filter((c) => isObj(c) && c.family).map((c) => [c.family, c]));
  const known = base.cast.map((c) => c.family);
  for (const f of mine.keys()) if (!known.includes(f)) errs.push(`cast 里的 ${f} 在记录里没有出现过，删掉它。记录里有的是：${known.join('、')}`);
  d.cast = base.cast.map((c) => ({ ...Object.fromEntries(Object.entries(mine.get(c.family) || {}).filter(([k]) => !NUMBERS.includes(k))), ...c }));
  const name = path.basename(path.resolve(process.env.AIDAZI_HOME || os.homedir()));
  if (typeof d.owner !== 'string' || !d.owner.trim() || d.owner.trim().toLowerCase() === name.toLowerCase()) d.owner = '我';
  const lamp = d.lamp;
  if (isObj(lamp) && lamp.known) {
    lamp.known = arr(lamp.known).map((k) => (isObj(k) ? k.word : k)).filter((w) => typeof w === 'string' && w)
      .map((word) => ({ word, count: msgs.filter((m) => has(m, word)).length })).filter((k) => k.count);
  }
  const letters = isObj(d.letters) ? d.letters : {};
  for (const k of ['gentle', 'roast']) { const got = letter(path.join(dir, `letter-${k}.txt`)); if (got) letters[k] = got; }
  d.letters = letters;
  const privates = arr(d.privates).filter((w) => typeof w === 'string' && w);
  fillShift(d, msgs, privates);
  fillLamp(d, errs);
  const c = obj(d.caught);
  if (!(arr(c.choices).length && arr(c.before).length)) d.caught = autoCaught(d, facts, msgs, privates);
}

function checkQuotes(d, msgs, errs) {
  const index = msgs.map((m) => [m[0], m[1], norm(m[4])]);
  const look = (quote, date, tm, where) => {
    const q = norm(quote);
    if (!q) return;
    let md = null;
    if (typeof date === 'string') {
      const p = date.split('-').slice(-2);
      if (p.length === 2 && p.every((x) => /^[0-9]+$/.test(x))) md = p.map((x) => String(Number(x)).padStart(2, '0')).join('-');
    }
    const hits = index.filter((x) => x[2].includes(q));
    const short = [...quote].slice(0, 40).join('');
    if (!hits.length) errs.push(`${where} 引的原话「${short}」在记录里找不到。从 voice.md 原样抄，不要改字。`);
    else if (md && !hits.some((x) => x[0] === md && (typeof tm !== 'string' || x[1] === tm.padStart(5, '0')))) errs.push(`${where} 引的原话「${short}」日期或时间不对。记录里是 ${hits[0][0]} ${hits[0][1]}。`);
  };
  const walk = (v, where) => {
    if (Array.isArray(v)) v.forEach((x, i) => walk(x, `${where}[${i}]`));
    else if (isObj(v)) {
      if (typeof v.quote === 'string') look(v.quote, v.date, v.time, where);
      for (const [k, x] of Object.entries(v)) walk(x, where ? `${where}.${k}` : k);
    }
  };
  walk(d, '');
  for (const m of arr(obj(d.shift).months)) {
    const q = obj(obj(m).quote);
    // 没有日期的是旁白（例如“三月。没人来。”），不是引用
    if (q.date && typeof q.text === 'string') look(q.text, q.date, q.time, `shift.months（${m.month} 月）`);
  }
  arr(obj(d.lamp).beyond).forEach((b, i) => { const s = obj(obj(b).said); if (typeof s.text === 'string') look(s.text, s.date, null, `lamp.beyond[${i}].said`); });
}

// 页面里的那份 validate.js 打包时复制到这里，两处用同一套规则
const validatePage = new Function(read(path.join(HERE, 'validate.js')) + '\nreturn validateRecap;')();
function validate(d) {
  const extra = [];
  const names = new Set([...arr(d.cast).map((c) => obj(c).family), 'system', 'OpenAI', 'Claude', 'DeepSeek', 'Gemini', 'Grok', 'GLM', 'Doubao']);
  arr(d.chat).forEach((m, i) => { if (isObj(m) && m.who && !names.has(m.who)) extra.push(`chat[${i}].who 写的是 ${m.who}，只能用 cast 里的名字或 system`); });
  for (const k of ['caught', 'label', 'shift', 'lamp', 'couplet']) if (d[k] != null && !isObj(d[k])) { extra.push(k + ' 要写成对象'); delete d[k]; }
  const errs = validatePage(d).map((t) => (t.startsWith('缺 letters.gentle') ? '缺温和版的信：写 letter-gentle.txt' : t));
  return [...new Set([...errs, ...extra])];
}

function openFile(file) {
  // Windows 用 explorer：路径里有空格和中文时不用处理引号；它成功时也返回 1
  if (process.platform === 'win32') return !spawnSync('explorer.exe', [file], { timeout: 20000 }).error;
  const r = spawnSync(process.platform === 'darwin' ? 'open' : 'xdg-open', [file], { timeout: 20000 });
  return !r.error && r.status === 0;
}

const argv = process.argv.slice(2);
let words = [];
const ci = argv.indexOf('--count');
if (ci >= 0) words = argv.splice(ci).slice(1);
const noOpen = argv.includes('--no-open');
const dir = findDir(argv.filter((a) => !a.startsWith('--')));
const msgs = messages(dir);
if (words.length) {
  for (const w of words) {
    const months = new Map();
    for (const m of msgs) if (m[0] && has(m, w)) months.set(monthOf(m), (months.get(monthOf(m)) || 0) + 1);
    const whole = msgs.filter((m) => norm(m[4]) === norm(w)).length;
    const total = msgs.filter((m) => has(m, w)).length;
    console.log(`「${w}」：${total} 条话里有；整条只有它的 ${whole} 条；按月 ${[...months.keys()].sort((a, b) => a - b).map((k) => `${k}月 ${months.get(k)}`).join('，') || '无'}`);
  }
} else {
  const facts = loadJson(path.join(dir, 'facts.json'), 'facts.json');
  const d = loadJson(path.join(dir, 'recap.json'), 'recap.json');
  if (!isObj(d)) die(['recap.json 整份要是一个 { … } 对象']);
  const errs = [];
  merge(d, facts, msgs, dir, errs);
  errs.push(...validate(d));
  checkQuotes(d, msgs, errs);
  if (/占位|TODO|示例文字/.test(JSON.stringify(d.letters))) errs.push('信里还有占位文字');
  if (errs.length) die(errs.slice(0, 30));
  const shell = path.join(HERE, '..', 'shell.html');
  if (!isFile(shell)) die(['安装包不完整：缺 shell.html。请重新下载，不要自己另写页面。']);
  const html = fs.readFileSync(shell, 'utf8');
  const mark = 'id="recap-data"></script>';
  if (!html.includes(mark)) die(['shell.html 不是这个版本的空壳，请重新下载。']);
  const body = JSON.stringify(d).replace(/</g, '\\u003c');
  const out = path.join(dir, '年度AI搭子.html');
  fs.writeFileSync(out, html.replace(mark, () => 'id="recap-data">' + body + '</script>'), 'utf8');
  for (const c of d.cast) if (typeof c.line === 'string' && [...c.line].length > 32) console.log(`提示：${c.family} 的 line 有 ${[...c.line].length} 个字，气泡里超过 32 字会挤。`);
  console.log(`页面做好了：${out}`);
  if (!noOpen) console.log(openFile(out) ? '已经在浏览器里打开。' : '没能自动打开，请双击上面那个文件。');
}
