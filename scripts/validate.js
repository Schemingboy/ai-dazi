/* 用途：检查 recap.json 哪个字段不对，返回中文说明。build.mjs 和空壳页面共用这一份。
   为什么单独放：用空壳的人没有 Node，数据写错只能靠页面自己说清楚。 */
function validateRecap(d) {
  var e = [];
  var obj = function (x) { return x && typeof x === 'object' && !Array.isArray(x); };
  var n = function (v) { return typeof v === 'number' && isFinite(v) && v >= 0; };
  var list = function (v, name) { if (v == null) return []; if (!Array.isArray(v)) { e.push(name + ' 要写成数组 [ … ]'); return []; } return v; };
  var says = function (v, name) { list(v, name).forEach(function (m, i) { if (!obj(m) || !m.who || !m.text) e.push(name + '[' + i + '] 缺 who 或 text'); }); };
  if (!obj(d)) return ['整份数据要是一个 { … } 对象'];
  if (!(typeof d.year === 'number' && d.year % 1 === 0)) e.push('缺 year（整数，例如 2026）');
  var names = {};
  if (!Array.isArray(d.cast) || !d.cast.length) e.push('缺 cast：至少要有一位 AI，例如 [{"family":"Claude","days":30}]');
  else d.cast.forEach(function (c, i) {
    if (!obj(c) || typeof c.family !== 'string' || !c.family) { e.push('cast[' + i + '] 缺 family'); return; }
    if (names[c.family]) e.push('cast 里 ' + c.family + ' 写了两次'); names[c.family] = 1;
    ['tokens', 'share', 'cost', 'messages', 'swears', 'apologies', 'days'].forEach(function (k) { if (k in c && !n(c[k])) e.push('cast[' + i + '].' + k + ' 必须是非负数字，拿不到就删掉这个字段'); });
    if ('lines' in c && !(Array.isArray(c.lines) && c.lines.every(function (t) { return typeof t === 'string'; }))) e.push('cast[' + i + '].lines 要写成一串句子的数组');
    if ('bits' in c && !Array.isArray(c.bits)) e.push('cast[' + i + '].bits 要写成数组');
  });
  var letter = function (l, name) { if (!obj(l) || !Array.isArray(l.paragraphs) || !l.paragraphs.some(function (p) { return typeof p === 'string' && p.trim(); })) e.push(name + '.paragraphs 是空的（信的正文，一段一个字符串）'); };
  if (!obj(d.letters)) e.push('缺 letters.gentle（给用户的那封信）');
  else { letter(d.letters.gentle, 'letters.gentle'); if (d.letters.roast) letter(d.letters.roast, 'letters.roast'); }
  list(d.months, 'months').forEach(function (m, i) {
    if (!obj(m) || !(m.month >= 1 && m.month <= 12)) { e.push('months[' + i + '].month 必须是 1 到 12'); return; }
    Object.keys(m.families || {}).forEach(function (f) {
      if (!names[f]) e.push('months 里的 ' + f + ' 不在 cast 里');
      if (!n(m.families[f])) e.push('months ' + m.month + ' 月的 ' + f + ' 不是非负数字');
    });
  });
  if (d.hours != null && !(Array.isArray(d.hours) && d.hours.length === 24 && d.hours.every(n))) e.push('hours 必须是 24 个非负数字（0 点到 23 点各来过几天）');
  says(d.chat, 'chat');
  if (d.caught != null) {
    if (!obj(d.caught)) e.push('caught 要写成对象');
    else { says(d.caught.before, 'caught.before'); says(d.caught.after, 'caught.after'); says(d.caught.last, 'caught.last'); list(d.caught.choices, 'caught.choices').forEach(function (c, i) { if (!c || !c.say) e.push('caught.choices[' + i + '] 缺 say（按钮上的字）'); else says(c.replies, 'caught.choices[' + i + '].replies'); }); }
  }
  if (d.label != null) { if (!obj(d.label) || !d.label.name) e.push('label 缺 name'); else { list(d.label.votes, 'label.votes').forEach(function (v, i) { if (!v || !v.who || !v.reason) e.push('label.votes[' + i + '] 缺 who 或 reason'); }); list(d.label.guesses, 'label.guesses'); } }
  if (d.shift != null) { if (!obj(d.shift) || !Array.isArray(d.shift.months)) e.push('shift 要有 months 数组'); }
  if (d.lamp != null) { if (!obj(d.lamp)) e.push('lamp 要写成对象'); else { list(d.lamp.known, 'lamp.known'); list(d.lamp.beyond, 'lamp.beyond').forEach(function (b, i) { if (!b || !b.title) e.push('lamp.beyond[' + i + '] 缺 title'); }); } }
  list(d.labels, 'labels').forEach(function (l, i) { if (!l || !l.name || !l.who) e.push('labels[' + i + '] 缺 name 或 who'); });
  if (d.shift && Array.isArray(d.shift.months)) d.shift.months.forEach(function (m, i) { if (m && m.quote && typeof m.quote.text !== 'string') e.push('shift.months[' + i + '].quote 缺 text'); });
  list(d.privates, 'privates').forEach(function (w, i) { if (typeof w !== 'string') e.push('privates[' + i + '] 要是字符串'); });
  if (d.couplet != null && (!obj(d.couplet) || !d.couplet.up || !d.couplet.down || !d.couplet.top)) e.push('couplet 要有 up、down、top 三项，写不好就整项删掉');
  return e.filter(function (x, i) { return e.indexOf(x) === i; });
}
