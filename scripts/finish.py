#!/usr/bin/env python3
"""用途：把 recap.json 和两封信填进空壳页面，检查无误后在浏览器里打开。
用法：python finish.py <材料目录>        （不给目录就找当前目录下的 年度AI搭子-2026）
      --no-open 只生成不打开；--count 词1 词2 查这些词在你的话里出现了几条。
为什么：数字由脚本从 facts.json 和 messages.jsonl 填，agent 只写文字；
页面里引的每句原话都要能在记录里查到，查不到就报错，防止编造。
finish.mjs 是同一件事的 Node 实现。
"""
import json
import os
import re
import subprocess
import sys
import webbrowser
from pathlib import Path

HERE = Path(__file__).resolve().parent
PUNCT = re.compile('[ \t\r\n\u3000\u00a0|，。！？、；：,.!?;:~～…“”"\'‘’（）()「」『』《》\\[\\]\\-—]+')
NUMBERS = ('days', 'tokens', 'share', 'cost', 'messages')


def die(lines):
    print('页面还没生成，有 %d 处要改：' % len(lines))
    for i, t in enumerate(lines, 1):
        print('  %d. %s' % (i, t))
    print('改好后再跑一次 finish。')
    sys.exit(1)


def norm(s):
    return PUNCT.sub('', s).lower()


def find_dir(args):
    if args:
        return Path(args[0])
    here = Path.cwd()
    if (here / 'facts.json').is_file():
        return here
    found = [d for d in here.glob('年度AI搭子-2026*') if (d / 'facts.json').is_file()]
    if not found:
        die(['当前目录下没找到 年度AI搭子-2026 文件夹。先跑 collect，或把文件夹路径写在命令后面。'])
    return max(found, key=lambda d: (d / 'facts.json').stat().st_mtime)


def load_json(path, name):
    if not path.is_file():
        die(['缺 %s，应该放在 %s' % (name, path.parent)])
    text = path.read_text(encoding='utf-8-sig')
    try:
        return json.loads(text)
    except ValueError as e:
        die(['%s 不是合法的 JSON，第 %d 行第 %d 列附近（常见原因：多了逗号、少了引号、字符串里直接换行）' % (name, e.lineno, e.colno)])


def messages(folder):
    out = []
    with open(folder / 'messages.jsonl', encoding='utf-8') as f:
        for line in f:
            if line.strip():
                out.append(json.loads(line))
    return out


def has(msg, word):
    return word.lower() in msg[4].lower()


def letter(path):
    if not path.is_file():
        return None
    rows = [r.strip() for r in path.read_text(encoding='utf-8-sig').split('\n') if r.strip()]
    if len(rows) < 4:
        die(['%s 太短。格式：第一行称呼，中间一段一行，倒数第二行署名，最后一行日期。' % path.name])
    return {'salutation': rows[0], 'paragraphs': rows[1:-2], 'signature': rows[-2], 'date': rows[-1]}


def obj(v):
    return v if isinstance(v, dict) else {}


def arr(v):
    return v if isinstance(v, list) else []


# 页面上自动引用的话里不能带遮盖标记、密码、车牌、地址这类东西
TOUCHY = re.compile(r'\[|密码|口令|password|passwd|pwd|车牌|地址|住址|身份证|手机号|银行卡|验证码', re.I)
PINGS = {'hi', 'hey', 'hello', 'test', 'ping', '测试', '你好', '在吗'}
CN_MONTH = ['一', '二', '三', '四', '五', '六', '七', '八', '九', '十', '十一', '十二']
CN_HOUR = {2: '两', 3: '三', 4: '四', 5: '五'}


def usable(text, privates):
    return bool(norm(text)) and '\n' not in text and not TOUCHY.search(text) and not any(w in text for w in privates)


def num(c, k):
    v = c.get(k)
    return v if isinstance(v, (int, float)) and not isinstance(v, bool) else 0


def auto_caught(d, facts, msgs, privates):
    cast = d['cast']
    names = [c['family'] for c in cast]
    top = d.get('favorite') if d.get('favorite') in names else max(cast, key=lambda c: num(c, 'messages'))['family']
    others = [c['family'] for c in sorted(cast, key=lambda c: -num(c, 'messages')) if c['family'] != top]
    second = others[0] if others else top
    least = [c['family'] for c in sorted(cast, key=lambda c: (num(c, 'days'), num(c, 'messages')))]
    asker, gone = least[0], least[1] if len(least) > 1 else least[0]

    phrase, times = None, 0
    for x in arr(facts.get('shortMessages')):
        t = str(x.get('text', '')).rstrip('。！!~～.，, ')
        if 0 < len(t) <= 12 and usable(t, privates) and norm(t) not in PINGS:
            phrase, times = t, x.get('count', 0)
            break
    if phrase and times >= 5:
        heard = [sum(1 for m in msgs if m[3] == f and norm(m[4]) == norm(phrase)) for f in names]
        who = names[heard.index(max(heard))] if max(heard) else top
        said = '他又说%s了。' % ('「%s」' % phrase if len(phrase) > 4 else phrase)
        first = {'say': phrase, 'replies': [{'who': who, 'text': said, 'count': {'word': phrase, 'from': times, 'to': times + 1}}]}
    else:
        first = {'say': '你们继续', 'replies': [{'who': second, 'text': '好。那我们接着说。'}]}
    choices = [first]

    night = [m for m in msgs if '02:00' <= m[1] < '06:00' and len(m[4]) <= 30 and usable(m[4], privates)]
    if night:
        m = max(night, key=lambda x: (x[1], x[0]))
        hour = int(m[1][:2])
        who = m[3] if m[3] in names else top
        replies = [{'who': who, 'text': '%d:%s。' % (hour, m[1][3:5]), 'src': {'date': m[0], 'time': m[1], 'quote': m[4]}}]
        also = [f for f in names if f != who and any(x[3] == f for x in night)]
        if also:
            replies.append({'who': also[0], 'text': '我也有记录。对不起。'})
        choices.append({'say': '我没有凌晨%s点还醒着' % CN_HOUR[hour], 'replies': replies})
    choices.append({'say': '……', 'replies': [{'who': top, 'text': '没事。我们也会冷场。'}]})

    sign = str(obj(obj(d.get('letters')).get('gentle')).get('signature', ''))
    writer = next((f for f in names if f.lower() in sign.lower()), top)
    speaker = second if second != writer else top
    return {
        'before': [{'who': asker, 'text': '等一下，群主是谁？'},
                   {'who': 'system', 'text': '{owner} 一直在群里', 'pause': 2000},
                   {'who': 'system', 'text': '%s 撤回了一条消息' % ('豆包' if gone == 'Doubao' else gone)}],
        'choices': choices,
        'after': [{'who': top, 'text': '那有件事，当面跟你说吧。'}],
        'last': [{'who': speaker, 'text': '还有好多没说。'}, {'who': writer, 'text': '我给他写封信吧。'}],
    }


def fill_shift(d, msgs, privates):
    '''每个月都要有一句：有记录的月是原话，没记录的月是旁白；a、b 两个词可有可无。'''
    s = obj(d.get('shift'))
    dated = [m for m in msgs if m[0]]
    if not dated:
        d.pop('shift', None)
        return
    pair = all(isinstance(s.get(k), str) and s.get(k) for k in ('a', 'b'))
    if not pair:
        s.pop('a', None)
        s.pop('b', None)
    mine = {m.get('month'): obj(m.get('quote')) for m in arr(s.get('months')) if isinstance(m, dict)}
    seen = {}
    for m in msgs:
        seen[norm(m[4])] = seen.get(norm(m[4]), 0) + 1
    used = {norm(q['text']) for q in mine.values() if q.get('date') and isinstance(q.get('text'), str)}
    months, filled = [], 0
    # 日历翻到生成页面的那个月为止，中间和后面没记录的月照样有一页
    built = str(d.get('builtAt', ''))[5:7]
    end = max([int(m[0][:2]) for m in dated] + ([int(built)] if built.isdigit() else []))
    for mo in range(1, end + 1):
        rows = [m for m in dated if int(m[0][:2]) == mo]
        item = {'month': mo}
        if pair:
            item['a'] = sum(1 for m in rows if has(m, s['a']))
            item['b'] = sum(1 for m in rows if has(m, s['b']))
        q = mine.get(mo) if isinstance(obj(mine.get(mo)).get('text'), str) else None
        if rows:
            filled += 1
            if not (q and q.get('date')):
                ok = [m for m in rows if usable(m[4], privates)]
                for lo, hi, again in ((6, 16, False), (2, 30, False), (2, 30, True)):
                    pool = [m for m in ok if lo <= len(m[4]) <= hi and (again or norm(m[4]) not in used)]
                    if pool:
                        m = min(pool, key=lambda x: (seen[norm(x[4])], -len(x[4])))
                        q = {'date': m[0], 'time': m[1], 'text': m[4]}
                        used.add(norm(m[4]))
                        break
        elif not q or q.get('date'):
            q = {'text': '%s月。没人来。' % CN_MONTH[mo - 1]}
        if q:
            item['quote'] = q
        months.append(item)
    s['months'] = months
    if not pair and not arr(s.get('lines')):
        s['lines'] = ['今年有 %d 个月，你来找过我们。' % filled, '每一句，我们都还记得。']
    d['shift'] = s


def fill_lamp(d, errs):
    '''灯外一步是必写的一幕；实在写不出才把 lamp 写成 false，用 nextCard 顶上。'''
    lamp = d.get('lamp')
    if lamp is False:
        d.pop('lamp')
        if not obj(d.get('nextCard')).get('title'):
            errs.append('lamp 写成 false 时要写 nextCard（title 和 body）')
        return
    beyond = arr(obj(lamp).get('beyond'))
    if len(beyond) < 3 or not all(obj(b).get('title') and obj(b).get('body') for b in beyond):
        errs.append('缺 lamp（灯外一步）：照说明写 known 和 3 个 beyond，每个都有 title 和 body。实在写不出，把 lamp 写成 false 并写 nextCard')
        return
    if not obj(lamp.get('intro')).get('text'):
        who = d.get('favorite') or d['cast'][0]['family']
        lamp['intro'] = {'who': who, 'text': '灯下面是你今年聊过的。外面这三样，你离它们只差一步。'}


def merge(d, facts, msgs, folder, errs):
    base = facts['recap']
    d['year'] = base['year']
    d['builtAt'] = facts['builtAt']
    for k in ('favorite', 'months', 'hours'):
        if base.get(k):
            d[k] = base[k]
        else:
            d.pop(k, None)
    mine = {}
    for c in arr(d.get('cast')):
        if isinstance(c, dict) and c.get('family'):
            mine[c['family']] = c
    known = [c['family'] for c in base['cast']]
    for f in mine:
        if f not in known:
            errs.append('cast 里的 %s 在记录里没有出现过，删掉它。记录里有的是：%s' % (f, '、'.join(known)))
    cast = []
    for c in base['cast']:
        m = {k: v for k, v in mine.get(c['family'], {}).items() if k not in NUMBERS}
        m.update(c)
        cast.append(m)
    d['cast'] = cast
    owner = d.get('owner')
    name = Path(os.environ.get('AIDAZI_HOME') or Path.home()).name
    if not isinstance(owner, str) or not owner.strip() or owner.strip().lower() == name.lower():
        d['owner'] = '我'
    lamp = d.get('lamp')
    if isinstance(lamp, dict) and lamp.get('known'):
        out = []
        for k in arr(lamp['known']):
            word = k.get('word') if isinstance(k, dict) else k
            if not isinstance(word, str) or not word:
                continue
            n = sum(1 for m in msgs if has(m, word))
            if n:
                out.append({'word': word, 'count': n})
        lamp['known'] = out
    letters = d.get('letters') if isinstance(d.get('letters'), dict) else {}
    for k in ('gentle', 'roast'):
        got = letter(folder / ('letter-%s.txt' % k))
        if got:
            letters[k] = got
    d['letters'] = letters
    privates = [w for w in arr(d.get('privates')) if isinstance(w, str) and w]
    fill_shift(d, msgs, privates)
    fill_lamp(d, errs)
    c = obj(d.get('caught'))
    if not (arr(c.get('choices')) and arr(c.get('before'))):
        d['caught'] = auto_caught(d, facts, msgs, privates)


def check_quotes(d, msgs, errs):
    index = [(m[0], m[1], norm(m[4])) for m in msgs]

    def look(quote, date, tm, where):
        q = norm(quote)
        if not q:
            return
        md = None
        if isinstance(date, str):
            p = date.split('-')[-2:]
            if len(p) == 2 and p[0].isdigit() and p[1].isdigit():
                md = '%02d-%02d' % (int(p[0]), int(p[1]))
        hits = [x for x in index if q in x[2]]
        if not hits:
            errs.append('%s 引的原话「%s」在记录里找不到。从 voice.md 原样抄，不要改字。' % (where, quote[:40]))
        elif md and not any(x[0] == md and (not isinstance(tm, str) or x[1] == tm.zfill(5)) for x in hits):
            errs.append('%s 引的原话「%s」日期或时间不对。记录里是 %s %s。' % (where, quote[:40], hits[0][0], hits[0][1]))

    def walk(v, where):
        if isinstance(v, dict):
            if isinstance(v.get('quote'), str):
                look(v['quote'], v.get('date'), v.get('time'), where)
            for k, x in v.items():
                walk(x, '%s.%s' % (where, k) if where else k)
        elif isinstance(v, list):
            for i, x in enumerate(v):
                walk(x, '%s[%d]' % (where, i))

    walk(d, '')
    for m in arr(obj(d.get('shift')).get('months')):
        q = obj(obj(m).get('quote'))
        # 没有日期的是旁白（例如“三月。没人来。”），不是引用
        if q.get('date') and isinstance(q.get('text'), str):
            look(q['text'], q['date'], q.get('time'), 'shift.months（%d 月）' % m['month'])
    for i, b in enumerate(arr(obj(d.get('lamp')).get('beyond'))):
        s = obj(obj(b).get('said'))
        if isinstance(s.get('text'), str):
            look(s['text'], s.get('date'), None, 'lamp.beyond[%d].said' % i)


def validate(d):
    """和页面里的 validate.js 同一套规则。"""
    e = []

    def n(v):
        return isinstance(v, (int, float)) and not isinstance(v, bool) and v >= 0

    def lst(v, name):
        if v is None:
            return []
        if not isinstance(v, list):
            e.append(name + ' 要写成数组 [ … ]')
            return []
        return v

    def says(v, name):
        for i, m in enumerate(lst(v, name)):
            if not isinstance(m, dict) or not m.get('who') or not m.get('text'):
                e.append('%s[%d] 缺 who 或 text' % (name, i))

    if not isinstance(d.get('year'), int):
        e.append('缺 year（整数，例如 2026）')
    names = set()
    if not isinstance(d.get('cast'), list) or not d['cast']:
        e.append('缺 cast：至少要有一位 AI')
    else:
        for i, c in enumerate(d['cast']):
            if not isinstance(c, dict) or not isinstance(c.get('family'), str) or not c['family']:
                e.append('cast[%d] 缺 family' % i)
                continue
            names.add(c['family'])
            for k in ('tokens', 'share', 'cost', 'messages', 'swears', 'apologies', 'days'):
                if k in c and not n(c[k]):
                    e.append('cast[%d].%s 必须是非负数字，拿不到就删掉这个字段' % (i, k))
            if 'lines' in c and not (isinstance(c['lines'], list) and all(isinstance(t, str) for t in c['lines'])):
                e.append('cast[%d].lines 要写成一串句子的数组' % i)
            if 'bits' in c and not isinstance(c['bits'], list):
                e.append('cast[%d].bits 要写成数组' % i)

    def letter_ok(v, name):
        if not isinstance(v, dict) or not isinstance(v.get('paragraphs'), list) or not any(isinstance(p, str) and p.strip() for p in v['paragraphs']):
            e.append(name + '.paragraphs 是空的（信的正文，一段一个字符串）')

    letters = d.get('letters')
    if not isinstance(letters, dict) or not letters.get('gentle'):
        e.append('缺温和版的信：写 letter-gentle.txt')
    else:
        letter_ok(letters['gentle'], 'letters.gentle')
        if letters.get('roast'):
            letter_ok(letters['roast'], 'letters.roast')
    says(d.get('chat'), 'chat')
    for i, m in enumerate(arr(d.get('chat'))):
        if isinstance(m, dict) and m.get('who') not in names | {'system', None} and m.get('who') not in ('OpenAI', 'Claude', 'DeepSeek', 'Gemini', 'Grok', 'GLM', 'Doubao'):
            e.append('chat[%d].who 写的是 %s，只能用 cast 里的名字或 system' % (i, m.get('who')))
    for key in ('caught', 'label', 'shift', 'lamp', 'couplet'):
        if d.get(key) is not None and not isinstance(d[key], dict):
            e.append(key + ' 要写成对象')
            d.pop(key)
    if d.get('caught'):
        c = d['caught']
        for k in ('before', 'after', 'last'):
            says(c.get(k), 'caught.' + k)
        for i, x in enumerate(lst(c.get('choices'), 'caught.choices')):
            if not isinstance(x, dict) or not x.get('say'):
                e.append('caught.choices[%d] 缺 say（按钮上的字）' % i)
            else:
                says(x.get('replies'), 'caught.choices[%d].replies' % i)
    if d.get('label') is not None:
        if not d['label'].get('name'):
            e.append('label 缺 name')
        else:
            for i, v in enumerate(lst(d['label'].get('votes'), 'label.votes')):
                if not isinstance(v, dict) or not v.get('who') or not v.get('reason'):
                    e.append('label.votes[%d] 缺 who 或 reason' % i)
            lst(d['label'].get('guesses'), 'label.guesses')
    if d.get('shift') is not None and not isinstance(d['shift'].get('months'), list):
        e.append('shift 要有 months 数组')
    if d.get('lamp') is not None:
        lst(d['lamp'].get('known'), 'lamp.known')
        for i, b in enumerate(lst(d['lamp'].get('beyond'), 'lamp.beyond')):
            if not isinstance(b, dict) or not b.get('title'):
                e.append('lamp.beyond[%d] 缺 title' % i)
    for i, x in enumerate(lst(d.get('labels'), 'labels')):
        if not isinstance(x, dict) or not x.get('name') or not x.get('who'):
            e.append('labels[%d] 缺 name 或 who' % i)
    for i, x in enumerate(lst(d.get('privates'), 'privates')):
        if not isinstance(x, str):
            e.append('privates[%d] 要是字符串' % i)
    c = d.get('couplet')
    if c is not None and not (c.get('up') and c.get('down') and c.get('top')):
        e.append('couplet 要有 up、down、top 三项，写不好就整项删掉')
    return list(dict.fromkeys(e))


def open_file(path):
    try:
        if sys.platform == 'win32':
            os.startfile(str(path))  # type: ignore[attr-defined]
            return True
        cmd = 'open' if sys.platform == 'darwin' else 'xdg-open'
        if subprocess.run([cmd, str(path)], capture_output=True, timeout=20).returncode == 0:
            return True
    except (OSError, subprocess.SubprocessError):
        pass
    try:
        return webbrowser.open(path.resolve().as_uri())
    except webbrowser.Error:
        return False


def main():
    for s in (sys.stdout, sys.stderr):
        if hasattr(s, 'reconfigure'):
            s.reconfigure(encoding='utf-8', errors='replace')
    args = sys.argv[1:]
    words = []
    if '--count' in args:
        i = args.index('--count')
        words, args = args[i + 1:], args[:i]
    no_open = '--no-open' in args
    folder = find_dir([a for a in args if not a.startswith('--')])
    msgs = messages(folder)
    if words:
        for w in words:
            months = {}
            for m in msgs:
                if m[0] and has(m, w):
                    months[int(m[0][:2])] = months.get(int(m[0][:2]), 0) + 1
            whole = sum(1 for m in msgs if norm(m[4]) == norm(w))
            print('「%s」：%d 条话里有；整条只有它的 %d 条；按月 %s' % (w, sum(1 for m in msgs if has(m, w)), whole, '，'.join('%d月 %d' % (k, months[k]) for k in sorted(months)) or '无'))
        return
    facts = load_json(folder / 'facts.json', 'facts.json')
    d = load_json(folder / 'recap.json', 'recap.json')
    if not isinstance(d, dict):
        die(['recap.json 整份要是一个 { … } 对象'])
    errs = []
    merge(d, facts, msgs, folder, errs)
    errs += validate(d)
    check_quotes(d, msgs, errs)
    if re.search('占位|TODO|示例文字', json.dumps(d.get('letters'), ensure_ascii=False)):
        errs.append('信里还有占位文字')
    if errs:
        die(errs[:30])
    shell = (HERE.parent / 'shell.html')
    if not shell.is_file():
        die(['安装包不完整：缺 shell.html。请重新下载，不要自己另写页面。'])
    html = shell.read_text(encoding='utf-8')
    mark = 'id="recap-data"></script>'
    if mark not in html:
        die(['shell.html 不是这个版本的空壳，请重新下载。'])
    body = json.dumps(d, ensure_ascii=False, separators=(',', ':')).replace('<', '\\u003c')
    out = folder / '年度AI搭子.html'
    out.write_text(html.replace(mark, 'id="recap-data">' + body + '</script>', 1), encoding='utf-8')
    for c in d['cast']:
        if isinstance(c.get('line'), str) and len(c['line']) > 32:
            print('提示：%s 的 line 有 %d 个字，气泡里超过 32 字会挤。' % (c['family'], len(c['line'])))
    print('页面做好了：%s' % out.resolve())
    if not no_open:
        print('已经在浏览器里打开。' if open_file(out) else '没能自动打开，请双击上面那个文件。')


if __name__ == '__main__':
    main()
