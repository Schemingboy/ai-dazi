#!/usr/bin/env python3
"""用途：从本机各家 AI 工具的聊天记录里整理出「年度 AI 搭子」的材料。
用法：python collect.py            （零参数；产物放当前目录的 年度AI搭子-2026/）
      可选 --out <目录>。环境变量 AIDAZI_HOME 可指定另一个家目录（测试用）。
为什么这么做：几 GB 的记录不能直接给 agent 读。脚本在本机先剔掉非本人输入、
遮掉密钥和个人信息、把数字算好，agent 只看整理后的材料。只用标准库，只读记录，不联网。
collect.mjs 是同一件事的 Node 实现，两边输出须一致，规则在 rules.json。
"""
import bisect
import calendar
import json
import math
import os
import re
import shutil
import sqlite3
import subprocess
import sys
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent
RULES = json.loads((HERE / 'rules.json').read_text(encoding='utf-8'))
YEAR = RULES['year']
OUT_NAME = f'年度AI搭子-{YEAR}'
VOICE_BUDGET = 480000  # 单位是 0.1 token，约 4.8 万 token，给 6 万上限留余量
VOICE_CAP = 220

A = re.ASCII
WS = ' \t\r\n\f\v\u00a0\u3000\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a\u200b\ufeff\u2028\u2029'


def rx(p, flags=''):
    return re.compile(p, A | (re.I if 'i' in flags else 0))


_tags = '|'.join(RULES['strip_tags'])
STRIP_BLOCK = rx(r'<(' + _tags + r')(?:[ \t\r\n][^>]*)?>[\s\S]*?</\1[^>]*>')
UNWRAP = [rx(r'<' + t + r'(?:[ \t\r\n][^>]*)?>([\s\S]*?)</' + t + r'>') for t in RULES['unwrap_tags']]
NOISE = rx(RULES['noise'])
AUTO = rx(RULES['auto'])
SLASH = rx(RULES['slash_prefix'])
SLASH_KEEP = rx(RULES['slash_keep'])
PROMPT_MARK = rx(RULES['prompt_mark'])
DEDUPE_PUNCT = rx(RULES['dedupe_punct'])
PROBE = rx(RULES['probe'], 'i')
ROLE = rx(RULES['role_prompt'])
STRUCT = rx(RULES['struct_line'])
SENSITIVE = rx(RULES['sensitive_mark'], 'i')
FENCE = rx(r'```[\s\S]*?(?:```|$)')
SANITIZE = [(r['name'], rx(r['re'], r.get('flags', '')), r['rep']) for r in RULES['sanitize']]
AFTER_EMAIL = rx(RULES['after_email'])
SPACES = rx('[' + WS + ']+')
SURR = re.compile('[\ud800-\udfff]')
SWEAR, THANKS, SLEEP, GREET, EMOTION, CODEY = (rx(RULES[k]) for k in ('swear', 'thanks', 'sleep', 'greet', 'emotion', 'codey'))
TS = rx(r'^([0-9]{4})-([0-9]{2})-([0-9]{2})[T ]([0-9]{2}):([0-9]{2})(?::([0-9]{2})(?:\.([0-9]+))?)?(Z|[+\-][0-9]{2}:?[0-9]{2})?$')

FAMILY = [('Claude', r'claude|opus|sonnet|haiku|fable'), ('DeepSeek', r'deepseek'), ('Gemini', r'gemini'), ('Grok', r'grok'),
          ('GLM', r'glm'), ('Kimi', r'kimi|moonshot'), ('Qwen', r'qwen'), ('MiniMax', r'minimax|abab'), ('Doubao', r'doubao|seed-'),
          ('OpenAI', r'gpt|codex|^o[134](?:-|$)'), ('Hunyuan', r'hunyuan|^hy[0-9\-]')]
FAMILY = [(n, rx(p)) for n, p in FAMILY]


def family(model):
    if not isinstance(model, str) or not model:
        return None
    m = model.lower()
    for name, p in FAMILY:
        if p.search(m):
            return name
    return None


def trim(s):
    return s.strip(WS)


def username_rx():
    # 系统用户名常是真名，会跟着原话进到导出图里
    name = Path(os.environ.get('AIDAZI_HOME') or Path.home()).name
    if len(name) < 3 or name.lower() in RULES['generic_users']:
        return None
    return rx(r'(?<![A-Za-z0-9])' + re.sub(r'([\\^$.|?*+()\[\]{}])', r'\\\1', name) + r'(?![A-Za-z0-9])', 'i')


USERNAME = username_rx()


def cut(s, n):
    return s if len(s) <= n else s[:n] + '…'


def clean(raw, drops, hits):
    """返回清洗后的文本；不是本人打的字返回 None。顺序：先判定要不要，再遮盖。"""
    if not isinstance(raw, str) or not raw:
        return None
    if len(raw) > 200000:
        drops['paste'] = drops.get('paste', 0) + 1
        return None
    s = SURR.sub('', raw).replace('\r\n', '\n')
    if SENSITIVE.search(s):
        drops['sensitive'] = drops.get('sensitive', 0) + 1
        return None
    for p in UNWRAP:
        m = p.search(s)
        if m:
            s = m.group(1)
    s = STRIP_BLOCK.sub(' ', s)
    s = trim(PROMPT_MARK.sub('', trim(NOISE.sub(' ', s))))
    m = SLASH.match(s)
    if m:
        rest = s[m.end():]
        s = trim(rest) if SLASH_KEEP.search(rest) else ''
    why = None
    if not s:
        why = 'empty'
    elif AUTO.search(s):
        why = 'auto'
    elif PROBE.search(s):
        why = 'probe'
    else:
        s = trim(FENCE.sub(' [代码] ', s))
        n = len(s)
        if (n > 1500 or (n > 500 and len(STRUCT.findall(s)) >= 5) or (n > 300 and ROLE.search(s))
                or (n > 400 and s.count('\n') >= 5 and sum(1 for c in s if c < '\x80') > n * 0.85)):
            why = 'paste'
    if why:
        drops[why] = drops.get(why, 0) + 1
        return None
    had_email = False
    for name, p, rep in SANITIZE:
        def sub(m, rep=rep, name=name):
            hits[name] = hits.get(name, 0) + 1
            out = rep
            for i in range(1, (m.lastindex or 0) + 1):
                out = out.replace('{%d}' % i, m.group(i) or '')
            return out
        s = p.sub(sub, s)
        if name == '邮箱' and '[邮箱]' in s:
            had_email = True
    if had_email:
        s = AFTER_EMAIL.sub('[已遮]', s)
    if USERNAME:
        s, n = USERNAME.subn('[用户名]', s)
        if n:
            hits['用户名'] = hits.get('用户名', 0) + n
    s = trim(SPACES.sub(' ', s))
    return s or None


def to_ms(v):
    if isinstance(v, bool) or v is None:
        return None
    if isinstance(v, (int, float)):
        if v > 1e12:
            return int(v)
        return int(v * 1000) if v > 1e9 else None
    if not isinstance(v, str):
        return None
    m = TS.match(v)
    if not m:
        return None
    y, mo, d, h, mi = (int(m.group(i)) for i in range(1, 6))
    sec = int(m.group(6) or 0)
    frac = int((m.group(7) or '0').ljust(3, '0')[:3])
    tz = m.group(8)
    try:
        if tz is None:
            base = time.mktime((y, mo, d, h, mi, sec, 0, 0, -1))
        else:
            base = calendar.timegm((y, mo, d, h, mi, sec, 0, 0, 0))
            if tz != 'Z':
                t = tz[1:].replace(':', '')
                base -= (1 if tz[0] == '+' else -1) * (int(t[:2]) * 3600 + int(t[2:]) * 60)
    except (ValueError, OverflowError):
        return None
    return int(base) * 1000 + frac


def local(ms):
    return time.localtime(ms // 1000)


def in_year(ms):
    if ms is None:
        return False
    try:
        return local(ms).tm_year == YEAR
    except (OSError, ValueError, OverflowError):
        return False


def num(v):
    return int(v) if isinstance(v, (int, float)) and not isinstance(v, bool) and 0 < v < 1e15 else 0


def text_of(content):
    if isinstance(content, str):
        return content
    if not isinstance(content, list):
        return ''
    return '\n'.join(p['text'] for p in content if isinstance(p, dict) and not p.get('thought')
                     and p.get('type', 'text') in ('text', 'input_text') and isinstance(p.get('text'), str))


def obj(v):
    return v if isinstance(v, dict) else {}


# ---------------------------------------------------------------- zstd

def zstd_read(path):
    """依次试：Python 3.14 自带、zstandard 包、zstd 命令、Node 22.15+。都没有就返回 None。"""
    try:
        from compression import zstd  # type: ignore
        with open(path, 'rb') as f:
            return zstd.decompress(f.read())
    except ImportError:
        pass
    try:
        import io
        import zstandard  # type: ignore
        with open(path, 'rb') as f:
            return zstandard.ZstdDecompressor().stream_reader(io.BytesIO(f.read()), read_across_frames=True).read()
    except ImportError:
        pass
    exe = shutil.which('zstd')
    if exe:
        r = subprocess.run([exe, '-dcq', str(path)], capture_output=True)
        if r.returncode == 0:
            return r.stdout
        raise OSError('zstd 解压失败')
    node = shutil.which('node')
    if node:
        js = 'const z=require("zlib"),f=require("fs");if(!z.zstdDecompressSync)process.exit(9);process.stdout.write(z.zstdDecompressSync(f.readFileSync(process.argv[1])))'
        r = subprocess.run([node, '-e', js, str(path)], capture_output=True)
        if r.returncode == 0:
            return r.stdout
        if r.returncode != 9:
            raise OSError('zstd 解压失败')
    return None


class NoZstd(Exception):
    pass


def lines(path):
    if str(path).endswith(('.zst', '.zstd')):
        data = zstd_read(path)
        if data is None:
            raise NoZstd()
        yield from data.split(b'\n')
    else:
        with open(path, 'rb') as f:
            yield from f


class Job:
    """一个记录文件的解析结果。"""

    def __init__(self, tool, sid):
        self.tool, self.sid = tool, sid
        self.msgs, self.usage, self.untimed = [], [], []
        self.drops, self.hits, self.votes = {}, {}, {}
        self.bad_lines = self.good_lines = 0
        self.default_fam = None

    def parse(self, line):
        try:
            e = json.loads(line.decode('utf-8', 'replace') if isinstance(line, bytes) else line)
        except (ValueError, RecursionError):
            if line.strip():
                self.bad_lines += 1
            return None
        self.good_lines += 1
        return e if isinstance(e, dict) else None

    def vote(self, model):
        f = family(model)
        if f:
            self.votes[f] = self.votes.get(f, 0) + 1
        return f

    def say(self, t, raw, key, sid=None, tool=None):
        if not in_year(t):
            return
        s = clean(raw, self.drops, self.hits)
        if s:
            self.msgs.append([t, tool or self.tool, sid or self.sid, None, s, key])

    def use(self, t, key, fam, tokens):
        if tokens > 0 and in_year(t):
            self.usage.append([key, t, self.tool, fam, tokens])

    def done(self):
        best = min(self.votes, key=lambda k: (-self.votes[k], k)) if self.votes else self.default_fam
        for m in self.msgs:
            if m[3] is None:
                m[3] = best
        return {'tool': self.tool, 'msgs': self.msgs, 'usage': self.usage, 'untimed': self.untimed, 'drops': self.drops,
                'hits': self.hits, 'bad_lines': self.bad_lines, 'bad_file': 1 if self.bad_lines and not self.good_lines else 0, 'nozstd': 0}


# ---------------------------------------------------------------- 各家解析

def p_claude(j, path, sub):
    j.default_fam = 'Claude'
    for line in lines(path):
        # 工具输出和请求体占了记录的大头，里面没有我们要的东西，不解析直接跳过
        if line.startswith(b'{"type":"api-request') or not (b'"usage"' in line or b'queued_command' in line or (b'"type":"user"' in line and b'"type":"tool_result"' not in line)):
            continue
        e = j.parse(line)
        if not e:
            continue
        kind, msg, t = e.get('type'), obj(e.get('message')), to_ms(e.get('timestamp'))
        sid = e.get('sessionId') or j.sid
        entry = str(e.get('entrypoint') or '')
        tool = 'Claude 桌面版' if entry.startswith('claude-desktop') else 'Claude Code'
        side = sub or e.get('isSidechain') is True
        if kind == 'assistant':
            u = obj(msg.get('usage'))
            model = msg.get('model')
            fam = family(model) if side else j.vote(model)
            tok = num(u.get('input_tokens')) + num(u.get('output_tokens')) + num(u.get('cache_read_input_tokens')) + num(u.get('cache_creation_input_tokens'))
            j.use(t, 'cc|%s|%s' % (msg.get('id') or e.get('uuid'), e.get('requestId') or ''), fam, tok)
            continue
        if side or entry.startswith('sdk'):
            continue
        if kind == 'user':
            c = msg.get('content')
            if isinstance(c, list) and any(isinstance(p, dict) and p.get('type') == 'tool_result' for p in c):
                continue
            kindo = obj(e.get('origin')).get('kind')
            if e.get('isMeta') or e.get('isCompactSummary') or e.get('isVisibleInTranscriptOnly') or e.get('promptSource') == 'system':
                continue
            # 桌面版里用户自己打的话也标着 sdk，靠 origin 区分
            if e.get('promptSource') == 'sdk' and not (entry.startswith('claude-desktop') and kindo == 'human'):
                continue
            if kindo and kindo != 'human':
                continue
            j.say(t, text_of(c), 'u|%s' % e.get('uuid') if e.get('uuid') else None, sid, tool)
        elif kind == 'attachment':
            a = obj(e.get('attachment'))
            if a.get('type') == 'queued_command' and a.get('commandMode') == 'prompt' and obj(a.get('origin')).get('kind', 'human') == 'human' and not a.get('isMeta'):
                j.say(t, text_of(a.get('prompt')), 'q|%s' % (a.get('source_uuid') or e.get('uuid')), sid, tool)


def p_claude_history(j, path):
    j.default_fam = 'Claude'
    for line in lines(path):
        e = j.parse(line)
        if not e:
            continue
        t = to_ms(e.get('timestamp'))
        # alt: 开头的是输入历史，会话记录里有同一句时丢掉这一份
        j.say(t, e.get('display'), 'alt|%s|%s' % (t, e.get('sessionId')), e.get('sessionId') or 'history')


def p_codex(j, path):
    j.default_fam = 'OpenAI'
    skip_text = False
    model = None
    for line in lines(path):
        # 压缩记录和世界状态行很大，里面是旧消息的复本
        head = line[:160]
        if b'"type":"compacted"' in head or b'"type":"world_state"' in head:
            continue
        if not (b'"type":"session_meta"' in line or b'"type":"turn_context"' in line or b'"type":"token_count"' in line or b'"role":"user"' in line):
            continue
        e = j.parse(line)
        if not e:
            continue
        kind, p, t = e.get('type'), obj(e.get('payload')), to_ms(e.get('timestamp'))
        if kind == 'session_meta':
            # 子代理、exec、定时任务的“用户消息”是程序写的，只算用量
            src = p.get('source')
            src = src if isinstance(src, str) else ('subagent' if src else '')
            ts = p.get('thread_source')
            if p.get('originator') == 'codex_exec' or 'exec' in src or 'subagent' in src or (ts and ts not in ('user', 'composer_link')):
                skip_text = True
        elif kind == 'turn_context':
            model = p.get('model') or model
            if not skip_text:
                j.vote(model)
        elif kind == 'event_msg' and p.get('type') == 'token_count':
            info = obj(p.get('info'))
            tot, last = obj(info.get('total_token_usage')), obj(info.get('last_token_usage'))
            key = 'cx|%d|%d|%d|%d' % (num(tot.get('input_tokens')), num(tot.get('cached_input_tokens')), num(tot.get('output_tokens')), num(tot.get('total_tokens')))
            j.use(t, key, family(model) or 'OpenAI', num(last.get('total_tokens')))
        elif kind == 'response_item' and not skip_text and p.get('type') == 'message' and p.get('role') == 'user':
            meta = obj(p.get('internal_chat_message_metadata_passthrough'))
            raw = '\n'.join(c['text'] for c in (p.get('content') or []) if isinstance(c, dict) and isinstance(c.get('text'), str)
                            and not c['text'].startswith(('<', '# AGENTS.md')))
            turn = meta.get('turn_id')
            j.say(t, raw, 'cx|%s|%s' % (turn, raw[:200]) if turn else None)


def p_antigravity(j, path):
    j.default_fam = 'Gemini'
    for line in lines(path):
        if b'USER_INPUT' not in line and b'"model"' not in line:
            continue
        e = j.parse(line)
        if not e:
            continue
        j.vote(e.get('model'))
        if e.get('type') == 'USER_INPUT' and isinstance(e.get('content'), str):
            j.say(to_ms(e.get('created_at')), e['content'], None)


def p_agy_history(j, path):
    j.default_fam = 'Gemini'
    for line in lines(path):
        e = j.parse(line)
        if e and e.get('type') != 'slash_command':
            j.say(to_ms(e.get('timestamp')), e.get('display'), None, e.get('conversationId') or str(e.get('workspace')))


def p_dsh(j, path):
    j.default_fam = 'DeepSeek'
    sub = False
    for line in lines(path):
        if not (b'"session"' in line or b'user/message' in line or b'assistant/message' in line):
            continue
        e = j.parse(line)
        if not e:
            continue
        kind, d = e.get('type'), obj(e.get('data'))
        t = to_ms(e.get('time') or e.get('createdAt'))
        if kind == 'session':
            sub = bool(e.get('origin') == 'subagent' or e.get('parentSession') or num(e.get('delegationDepth')))
            j.sid = e.get('id') or j.sid
        elif kind == 'assistant/message':
            msg = obj(d.get('message'))
            u = obj(d.get('usage') or msg.get('usage'))
            fam = j.vote(obj(msg.get('source')).get('model'))
            tok = num(u.get('totalTokens')) or num(u.get('inputTokens')) + num(u.get('outputTokens')) + num(u.get('cacheReadTokens'))
            j.use(t, 'dsh|%s' % (msg.get('id') or '%s|%s' % (j.sid, e.get('seq'))), fam or 'DeepSeek', tok)
        elif kind == 'user/message' and not sub and obj(d.get('source')).get('kind', 'user') == 'user':
            j.say(t, text_of(d.get('content')), 'dsh|%s' % d.get('id') if d.get('id') else None)


def p_codebuddy(j, path, sub):
    """WorkBuddy 和 CodeBuddy。模型认得出就归到那一家，认不出记成应用名。子代理只算用量。"""
    j.default_fam = j.tool
    for line in lines(path):
        if not (b'"usage"' in line or b'"role":"user"' in line or b'"rawUsage"' in line):
            continue
        e = j.parse(line)
        if not e:
            continue
        pd, msg, t = obj(e.get('providerData')), obj(e.get('message')), to_ms(e.get('timestamp'))
        j.sid = e.get('sessionId') or j.sid
        if e.get('type') == 'message' and e.get('role') == 'user':
            if not (sub or pd.get('isMeta') or pd.get('skipRun') or pd.get('scheduledTaskTrigger')):
                j.say(t, text_of(e.get('content')), 'cb|%s' % e.get('id') if e.get('id') else None)
            continue
        u = obj(pd.get('usage') or msg.get('usage') or pd.get('rawUsage'))
        if not u:
            continue
        model = pd.get('model') or msg.get('model')
        fam = family(model)
        if model and not sub:
            fam = fam or j.tool
            j.votes[fam] = j.votes.get(fam, 0) + 1
        tok = num(u.get('totalTokens')) or num(u.get('total_tokens')) or sum(num(u.get(k)) for k in ('inputTokens', 'outputTokens', 'input_tokens', 'output_tokens', 'prompt_tokens', 'completion_tokens'))
        j.use(t, 'cb|%s|%s' % (j.sid, pd.get('messageId') or e.get('id')), fam or j.tool, tok)


def p_pi(j, path):
    for line in lines(path):
        e = j.parse(line)
        if not e:
            continue
        if e.get('type') == 'session':
            j.sid = e.get('id') or j.sid
        if e.get('type') != 'message':
            continue
        m, t = obj(e.get('message')), to_ms(e.get('timestamp'))
        if m.get('role') == 'user':
            j.say(t, text_of(m.get('content')), 'pi|%s|%s' % (j.sid, e.get('id')))
        elif m.get('role') == 'assistant':
            u = obj(m.get('usage'))
            tok = num(u.get('totalTokens')) or sum(num(u.get(k)) for k in ('input', 'output', 'cacheRead', 'cacheWrite'))
            j.use(t, 'pi|%s|%s' % (j.sid, e.get('id')), j.vote(m.get('model')), tok)


def gemini_records(j, path):
    if str(path).endswith('.json'):
        with open(path, 'rb') as f:
            data = j.parse(f.read())
        if data:
            yield data
            yield from (m for m in (data.get('messages') or []) if isinstance(m, dict))
    else:
        for line in lines(path):
            e = j.parse(line)
            if e:
                yield e


def p_gemini(j, path, sub):
    j.default_fam = 'Gemini'
    for e in gemini_records(j, path):
        if e.get('kind') == 'subagent':
            sub = True
        if e.get('sessionId'):
            j.sid = e['sessionId']
        kind, t = e.get('type'), to_ms(e.get('timestamp'))
        if kind == 'gemini':
            tok = obj(e.get('tokens'))
            j.use(t, 'gm|%s|%s' % (j.sid, e.get('id')), j.vote(e.get('model')) or 'Gemini', num(tok.get('total')))
        elif kind == 'user' and not sub:
            c = e.get('displayContent') or e.get('content')
            raw = c if isinstance(c, str) else '\n'.join(p['text'] for p in c if isinstance(p, dict) and isinstance(p.get('text'), str)) if isinstance(c, list) else ''
            j.say(t, raw, 'gm|%s|%s' % (j.sid, e.get('id')))


def p_qwen(j, path):
    j.default_fam = 'Qwen'
    for line in lines(path):
        e = j.parse(line)
        if not e:
            continue
        j.sid = e.get('sessionId') or j.sid
        kind, t = e.get('type'), to_ms(e.get('timestamp'))
        if kind == 'assistant':
            u = obj(e.get('usageMetadata'))
            j.use(t, 'qw|%s' % e.get('uuid'), j.vote(e.get('model')) or 'Qwen', num(u.get('totalTokenCount')))
        elif kind == 'user' and not e.get('subtype') and e.get('provenance', 'real_user') == 'real_user' and not e.get('isSidechain'):
            raw = obj(e.get('systemPayload')).get('displayText')
            if not isinstance(raw, str):
                parts = obj(e.get('message')).get('parts') or []
                raw = '\n'.join(p['text'] for p in parts if isinstance(p, dict) and isinstance(p.get('text'), str))
            j.say(t, raw, 'qw|%s' % e.get('uuid'))


def p_copilot(j, path):
    for line in lines(path):
        e = j.parse(line)
        if not e:
            continue
        d = obj(e.get('data'))
        j.vote(d.get('model') or d.get('selectedModel'))
        if e.get('type') == 'user.message' and d.get('source') in (None, 'user') and not e.get('agentId'):
            j.say(to_ms(e.get('timestamp')), d.get('content'), None)


def p_cline(j, path):
    with open(path, 'rb') as f:
        try:
            data = json.loads(f.read().decode('utf-8', 'replace'))
        except ValueError:
            j.bad_lines += 1
            return
    j.good_lines += 1
    first = True
    for e in data if isinstance(data, list) else []:
        if not isinstance(e, dict) or e.get('type') != 'say':
            continue
        if (first and e.get('say') == 'text') or e.get('say') == 'user_feedback':
            j.say(to_ms(e.get('ts')), e.get('text'), None)
        if e.get('say') == 'text':
            first = False


def p_cursor_transcript(j, path):
    # 这种转录没有时间戳：只算会话数，原文不进材料
    for line in lines(path):
        e = j.parse(line)
        if e and e.get('role') == 'user':
            j.untimed.append(j.sid)
            return


PARSERS = {'claude': p_claude, 'codex': p_codex, 'antigravity': p_antigravity, 'agy': p_agy_history, 'dsh': p_dsh, 'pi': p_pi,
           'gemini': p_gemini, 'qwen': p_qwen, 'copilot': p_copilot, 'cline': p_cline, 'cursor-t': p_cursor_transcript}


def run_job(job):
    kind, tool, sid, path, extra = job
    j = Job(tool, sid)
    res_flag = {}
    try:
        if kind == 'claude':
            p_claude(j, path, extra)
        elif kind == 'gemini':
            p_gemini(j, path, extra)
        elif kind == 'codebuddy':
            p_codebuddy(j, path, extra)
        else:
            PARSERS[kind](j, path)
    except NoZstd:
        res_flag['nozstd'] = 1
    except Exception:  # 单个文件坏了不能拖垮整次
        res_flag['bad_file'] = 1
    r = j.done()
    r.update(res_flag)
    return r


# ---------------------------------------------------------------- 找文件

def walk(base, test):
    out = []
    if not base.is_dir():
        return out
    # 记录目录常被用联结挪到别的盘，要跟进去；按真实路径记一遍防止绕圈
    seen = set()
    for d, dirs, files in os.walk(base, followlinks=True):
        real = os.path.realpath(d)
        if real in seen:
            dirs[:] = []
            continue
        seen.add(real)
        dirs.sort()
        for f in sorted(files):
            p = Path(d) / f
            if test(p):
                out.append(p)
    return out


class Env:
    def __init__(self):
        fake = os.environ.get('AIDAZI_HOME')
        self.home = Path(fake) if fake else Path.home()

        def override(name, default):
            v = None if fake else os.environ.get(name)
            return Path(v) if v else default

        h = self.home
        self.claude = override('CLAUDE_CONFIG_DIR', h / '.claude')
        self.codex = override('CODEX_HOME', h / '.codex')
        self.copilot = override('COPILOT_HOME', h / '.copilot')
        # 两个应用共用 CODEBUDDY_CONFIG_DIR 这个变量，所以固定目录和变量指的目录都看
        self.buddy = [('WorkBuddy', h / '.workbuddy'), ('CodeBuddy', h / '.codebuddy')]
        extra = override('WORKBUDDY_CONFIG_DIR', override('CODEBUDDY_CONFIG_DIR', None))
        if extra and extra not in [b for _, b in self.buddy]:
            self.buddy.append(('WorkBuddy' if 'workbuddy' in str(extra).lower() else 'CodeBuddy', extra))
        self.opencode = override('OPENCODE_DATA_DIR', override('XDG_DATA_HOME', h / '.local/share') / 'opencode')
        apps = [override('APPDATA', h / 'AppData/Roaming'), h / 'Library/Application Support', h / '.config']
        self.apps = list(dict.fromkeys(apps))


def find_jobs(env):
    jobs = []
    start = time.mktime((YEAR, 1, 1, 0, 0, 0, 0, 0, -1))

    def add(kind, tool, path, sid=None, extra=None):
        try:
            st = path.stat()
        except OSError:
            return
        if st.st_mtime >= start:
            jobs.append(((kind, tool, sid or str(path), str(path), extra), st.st_size))

    h = env.home
    jsonl = lambda p: p.name.endswith('.jsonl')
    for base in [env.claude, h / '.config/claude']:
        for p in walk(base / 'projects', jsonl):
            sub = 'subagents' in p.parts or p.name.startswith('agent-')
            add('claude', 'Claude Code', p, p.stem, sub)
    for d in ('sessions', 'archived_sessions'):
        for p in walk(env.codex / d, lambda p: p.name.endswith(('.jsonl', '.jsonl.zst'))):
            add('codex', 'Codex', p)
    for d in ('antigravity', 'antigravity-ide'):
        for p in walk(h / '.gemini' / d / 'brain', lambda p: p.name == 'transcript.jsonl'):
            add('antigravity', 'Antigravity', p, p.parents[2].name)
    p = h / '.gemini/antigravity-cli/history.jsonl'
    if p.is_file():
        add('agy', 'Antigravity CLI', p)
    for d in ('.dsh', '.dsh-claudian'):
        for p in walk(h / d / 'sessions', lambda p: p.name.endswith(('.jsonl', '.jsonl.zstd'))):
            add('dsh', 'DSH', p)
    for tool, base in env.buddy:
        for p in walk(base / 'projects', jsonl):
            add('codebuddy', tool, p, p.stem, 'subagents' in p.parts or p.name.startswith('agent-'))
    for p in walk(h / '.pi/agent/sessions', jsonl):
        add('pi', 'Pi', p)
    for p in walk(h / '.gemini/tmp', lambda p: 'chats' in p.parts and p.name.endswith(('.json', '.jsonl'))):
        add('gemini', 'Gemini CLI', p, None, p.parent.name != 'chats')
    for p in walk(h / '.qwen', lambda p: p.parent.name == 'chats' and p.name.endswith('.jsonl')):
        add('qwen', 'Qwen Code', p)
    for p in walk(env.copilot / 'session-state', jsonl):
        add('copilot', 'Copilot CLI', p, p.parent.name if p.name == 'events.jsonl' else p.stem)
    for app in env.apps:
        for ide in ('Code', 'Code - Insiders', 'VSCodium', 'Cursor', 'Windsurf'):
            for ext, tool in (('saoudrizwan.claude-dev', 'Cline'), ('rooveterinaryinc.roo-cline', 'Roo Code'), ('kilocode.kilo-code', 'Kilo Code')):
                for p in walk(app / ide / 'User/globalStorage' / ext / 'tasks', lambda p: p.name == 'ui_messages.json'):
                    add('cline', tool, p, p.parent.name)
    return jobs


def denied_dirs(env):
    """存在但列不出来的目录。沙箱和系统权限会造成这种情况，不能当成“没有记录”。"""
    out = []
    roots = [env.home, env.claude, env.codex, env.home / '.gemini', env.home / '.cursor', env.home / '.dsh', env.home / '.zcode',
             env.home / '.pi-desktop', env.opencode, env.home / '.qwen', env.copilot] + [b for _, b in env.buddy]
    for d in roots:
        try:
            os.listdir(d)
        except PermissionError:
            out.append('~' if d == env.home else d.name)
        except OSError:
            pass
    return out


def open_db(path):
    con = sqlite3.connect(path.resolve().as_uri() + '?mode=ro', uri=True, timeout=5)
    con.text_factory = lambda b: b.decode('utf-8', 'replace')
    return con


def jload(s):
    try:
        v = json.loads(s)
    except (ValueError, TypeError):
        return {}
    return v


def tables(con):
    return {r[0] for r in con.execute("select name from sqlite_master where type='table'")}


def opencode_tokens(d):
    k = obj(d.get('tokens'))
    c = obj(k.get('cache'))
    return num(k.get('total')) or num(k.get('input')) + num(k.get('output')) + num(k.get('reasoning')) + num(c.get('read')) + num(c.get('write'))


def db_opencode(j, con):
    """OpenCode 及沿用其表结构的 ZCode。子会话（parent_id 非空）是子代理，只算用量。"""
    have = tables(con)
    if {'session', 'message', 'part'} <= have:
        subs = {r[0] for r in con.execute('select id from session where parent_id is not null')}
        users = {}
        for mid, sid, t, data in con.execute('select id, session_id, time_created, data from message order by time_created, id'):
            d = jload(data)
            d = obj(d)
            if d.get('role') == 'user':
                if sid not in subs:
                    users[mid] = (sid, t)
            elif d.get('role') == 'assistant':
                fam = family(d.get('modelID'))
                if fam:
                    j.votes.setdefault(sid, {})
                    j.votes[sid][fam] = j.votes[sid].get(fam, 0) + 1
                j.use(to_ms(t), 'oc|%s' % mid, fam, opencode_tokens(d))
        parts = {}
        for mid, data in con.execute('select message_id, data from part order by time_created, id'):
            if mid in users:
                d = obj(jload(data))
                if d.get('type') == 'text' and not d.get('synthetic') and not d.get('ignored') and isinstance(d.get('text'), str):
                    parts.setdefault(mid, []).append(d['text'])
        for mid, (sid, t) in users.items():
            if mid in parts:
                j.say(to_ms(t), '\n'.join(parts[mid]), 'oc|%s' % mid, sid)
    if 'input_history' in have:
        for i, (t, text, sid) in enumerate(con.execute('select time_created, text, session_id from input_history order by time_created')):
            j.say(to_ms(t), text, 'alt|%d|%s' % (i, sid), sid)
    if {'session_v2', 'session_message'} <= have:
        subs = {r[0] for r in con.execute('select id from session_v2 where parent_id is not null')}
        for mid, sid, kind, data in con.execute('select id, session_id, type, data from session_message order by seq, id'):
            d = obj(jload(data))
            t = to_ms(obj(d.get('time')).get('created'))
            if kind == 'user' and sid not in subs:
                j.say(t, d.get('text'), 'oc|%s' % mid, sid)
            elif kind == 'assistant':
                fam = family(obj(d.get('model')).get('id'))
                if fam:
                    j.votes.setdefault(sid, {})
                    j.votes[sid][fam] = j.votes[sid].get(fam, 0) + 1
                j.use(t, 'oc|%s' % mid, fam, opencode_tokens(d))


def db_pi_desktop(j, con):
    for sid, model in con.execute('select id, model_id from sessions'):
        f = family(model)
        if f:
            j.votes[sid] = {f: 1}
    for tid, sid, model, it, ot, uj, started in con.execute('select id, session_id, model_id, input_tokens, output_tokens, usage_json, started_at from turns'):
        u = obj(jload(uj))
        tok = num(u.get('totalTokens')) or num(u.get('inputTokens')) + num(u.get('outputTokens')) + num(u.get('cacheReadTokens')) + num(u.get('cacheWriteTokens'))
        j.use(to_ms(started), 'pd|%s' % tid, family(model), tok or num(it) + num(ot))
    for mid, sid, t, text in con.execute("select id, session_id, created_at, text from messages where role='user' order by created_at, id"):
        j.say(to_ms(t), text, 'pd|%s|%s' % (sid, mid), sid)


def db_cursor(j, con):
    if 'cursorDiskKV' not in tables(con):
        return
    subs, seen = set(), set()
    for key, val in con.execute("select key, value from cursorDiskKV where key >= 'composerData:' and key < 'composerData;'"):
        if isinstance(val, bytes):
            val = val.decode('utf-8', 'replace')
        if obj(jload(val)).get('subagentInfo'):
            subs.add(key.split(':')[1])
    for key, val in con.execute("select key, value from cursorDiskKV where key >= 'bubbleId:' and key < 'bubbleId;' order by key"):
        if isinstance(val, bytes):
            val = val.decode('utf-8', 'replace')
        d = obj(jload(val))
        part = key.split(':')
        if d.get('type') != 1 or len(part) < 3 or part[1] in subs:
            continue
        seen.add(part[1])
        t = d.get('createdAt')
        t = to_ms(t)
        if t is None:
            j.untimed.append(part[1])
        else:
            j.say(t, d.get('text'), 'cur|%s' % part[2], part[1])
    j.seen = seen


def run_db(tool, path, fn, default_fam):
    j = Job(tool, tool)
    j.seen = set()
    bad = 0
    try:
        con = open_db(path)
        try:
            fn(j, con)
        finally:
            con.close()
    except sqlite3.Error:
        bad = 1
    votes, j.votes = j.votes, {}
    for m in j.msgs:
        v = votes.get(m[2])
        m[3] = min(v, key=lambda k: (-v[k], k)) if v else default_fam
    r = j.done()
    r['bad_file'] = bad
    r['seen'] = j.seen
    return r


# ---------------------------------------------------------------- 汇总

def date_of(ms):
    s = local(ms)
    return '%02d-%02d' % (s.tm_mon, s.tm_mday)


def time_of(ms):
    s = local(ms)
    return '%02d:%02d' % (s.tm_hour, s.tm_min)


def item(m, cap=120):
    text = cut(m[4], cap)
    return {'date': date_of(m[0]), 'time': time_of(m[0]), 'tool': m[1], 'family': m[3], 'text': text}


def fnv(s):
    h = 2166136261
    for b in s.encode('utf-8', 'replace'):
        h = ((h ^ b) * 16777619) & 0xffffffff
    return h


def spread(items, k):
    """均匀抽 k 个，保持顺序。"""
    if len(items) <= k:
        return items
    return [items[i * len(items) // k] for i in range(k)]


def cost_of(text):
    wide = sum(1 for c in text if c >= '\u2e80')
    return wide * 10 + (len(text) - wide) * 3 + 120


def score(m):
    text, n = m[4], len(m[4])
    s = 0
    if local(m[0]).tm_hour < 6:
        s += 3
    if EMOTION.search(text):
        s += 3
    if GREET.search(text):
        s += 3
    if SWEAR.search(text):
        s += 2
    if '我' in text:
        s += 2
    if 4 <= n <= 60:
        s += 2
    if n > 150:
        s -= 3
    if CODEY.search(text):
        s -= 3
    return s


def sample_voice(msgs):
    """抽样：相同的话只留一次并标次数；每月按条数开方分名额（保底一份）；
    月内先按天轮流取，每天里分高的先取（半夜、有情绪、问候、短句加分，代码和长贴减分）。"""
    count, uniq = {}, []
    for m in msgs:
        k = m[4]
        if k not in count:
            count[k] = 0
            uniq.append(m)
        count[k] += 1
    months = {}
    for m in uniq:
        months.setdefault(local(m[0]).tm_mon, []).append(m)
    weight = {mo: int(math.sqrt(len(v)) * 100) for mo, v in months.items()}
    total_w = sum(weight.values()) or 1
    out, left = {}, 0
    order = sorted(months, key=lambda mo: (len(months[mo]), mo))
    for i, mo in enumerate(order):
        quota = VOICE_BUDGET * weight[mo] // total_w + left // (len(order) - i)
        left -= left // (len(order) - i)
        days = {}
        for m in months[mo]:
            days.setdefault(local(m[0]).tm_mday, []).append((-score(m), fnv('%d|%s' % (m[0], m[4])), m))
        ranked = []
        for d in sorted(days):
            for r, (sc, h, m) in enumerate(sorted(days[d], key=lambda x: (x[0], x[1]))):
                ranked.append((r, sc, h, d, m))
        ranked.sort(key=lambda x: (x[0], x[1], x[2], x[3]))
        used, picked = 0, []
        for x in ranked:
            c = cost_of(cut(x[4][4], VOICE_CAP))
            if used + c > quota:
                continue
            used += c
            picked.append(x[4])
        left += quota - used
        picked.sort(key=lambda m: (m[0], m[1], m[4]))
        out[mo] = picked
    return out, count


def group_of(tool):
    return 'Claude' if tool.startswith('Claude') else tool


def norm(text):
    return DEDUPE_PUNCT.sub('', text).lower() or text


def drop_alt(msgs, drops):
    """输入历史里的话，两分钟内会话记录里已经有就丢掉；没有的补进来，归到同一会话的那一家。"""
    main, fam_of = {}, {}
    for m in msgs:
        if not str(m[5]).startswith('alt|'):
            main.setdefault(group_of(m[1]), []).append((m[0], norm(m[4])))
            if m[3]:
                fam_of.setdefault(str(m[2]), m[3])
    times = {g: [x[0] for x in v] for g, v in main.items()}
    out = []
    for m in msgs:
        if str(m[5]).startswith('alt|'):
            g, n = group_of(m[1]), norm(m[4])
            rows = main.get(g, [])
            lo = bisect.bisect_left(times.get(g, []), m[0] - 120000)
            hit = False
            while lo < len(rows) and rows[lo][0] <= m[0] + 120000:
                a, b = (n, rows[lo][1]) if len(n) <= len(rows[lo][1]) else (rows[lo][1], n)
                if a == b or (len(a) >= 4 and a in b) or (len(a) >= 12 and a[:12] == b[:12]):
                    hit = True
                    break
                lo += 1
            if hit:
                drops['dup'] = drops.get('dup', 0) + 1
                continue
            m[3] = fam_of.get(str(m[2])) or m[3]
        out.append(m)
    return out


def drop_repeats(msgs, drops):
    """重发和重试只算一次：同一分钟的相同短句；十分钟内反复出现的同一句长话。"""
    short, long_at, out = set(), {}, []
    for m in msgs:
        n, g = norm(m[4]), group_of(m[1])
        if len(n) <= 20:
            k = (g, m[0] // 60000, n)
            again = k in short
            short.add(k)
        else:
            again = n in long_at and m[0] - long_at[n] <= 600000
            long_at[n] = m[0]
        if again:
            drops['repeat'] = drops.get('repeat', 0) + 1
            continue
        out.append(m)
    return out


def mark_imports(msgs, drops):
    """同一工具一分钟内十条以上不同的话，是导入的旧对话。内容重复的丢掉，其余标记为没有时间。"""
    minute = {}
    for m in msgs:
        minute.setdefault((group_of(m[1]), m[0] // 60000), set()).add(norm(m[4]))
    bulk = {k for k, v in minute.items() if len(v) >= 10}
    real = {norm(m[4]) for m in msgs if (group_of(m[1]), m[0] // 60000) not in bulk}
    out, seen = [], set()
    for m in msgs:
        imported = (group_of(m[1]), m[0] // 60000) in bulk
        if imported:
            n = norm(m[4])
            if n in real or n in seen:
                drops['importDup'] = drops.get('importDup', 0) + 1
                continue
            seen.add(n)
        out.append(m[:6] + [1 if imported else 0])
    return out


def build(results, env, sources_extra):
    msgs, untimed, drops, hits = [], {}, {}, {}
    usage = {}
    src = {}
    for r in results:
        s = src.setdefault(r['tool'], {'files': 0, 'badFiles': 0, 'badLines': 0, 'noZstd': 0})
        s['files'] += 1
        s['badFiles'] += r.get('bad_file', 0)
        s['badLines'] += r['bad_lines']
        s['noZstd'] += r.get('nozstd', 0)
        msgs.extend(r['msgs'])
        for sid in r['untimed']:
            untimed.setdefault(r['tool'], set()).add(sid)
        for k, v in r['drops'].items():
            drops[k] = drops.get(k, 0) + v
        for k, v in r['hits'].items():
            hits[k] = hits.get(k, 0) + v
        for key, t, tool, fam, tok in r['usage']:
            u = usage.get(key)
            if u is None:
                usage[key] = [t, tool, fam, tok]
            else:
                u[3] = max(u[3], tok)
                if (t, tool) < (u[0], u[1]):
                    u[0], u[1], u[2] = t, tool, fam or u[2]

    msgs.sort(key=lambda m: (m[0], m[1], str(m[2]), m[4]))
    keys, same, kept = set(), set(), []
    for m in msgs:
        k2 = (m[1], m[0] // 1000, m[4])
        if (m[5] and m[5] in keys) or k2 in same:
            drops['dup'] = drops.get('dup', 0) + 1
            continue
        if m[5]:
            keys.add(m[5])
        same.add(k2)
        kept.append(m)
    kept = drop_repeats(drop_alt(kept, drops), drops)
    freq = {}
    for m in kept:
        if len(m[4]) > 40:
            freq[m[4]] = freq.get(m[4], 0) + 1
    msgs, once = [], set()
    for m in kept:
        # 同一段长话出现 6 次以上多半是脚本或模板投递
        if freq.get(m[4], 0) >= 6:
            if m[4] in once:
                drops['template'] = drops.get('template', 0) + 1
                continue
            once.add(m[4])
        msgs.append(m)
    msgs = mark_imports(msgs, drops)
    # 批量导入的旧对话时间是假的，只算条数和用词，不参与任何跟时间有关的统计
    timed = [m for m in msgs if not m[6]]

    day = lambda t: '%04d-%02d-%02d' % local(t)[:3]
    fam_tok, fam_days, fam_msgs, month_tok, month_msg = {}, {}, {}, {}, {}
    tool_tok, all_days, hour_days = {}, set(), [set() for _ in range(24)]
    total_tok = 0
    for t, tool, fam, tok in usage.values():
        total_tok += tok
        all_days.add(day(t))
        tool_tok[tool] = tool_tok.get(tool, 0) + tok
        if fam:
            fam_tok[fam] = fam_tok.get(fam, 0) + tok
            fam_days.setdefault(fam, set()).add(day(t))
            mo = month_tok.setdefault(local(t).tm_mon, {})
            mo[fam] = mo.get(fam, 0) + tok
    day_count, sessions = {}, {}
    for m in msgs:
        t, tool, fam = m[0], m[1], m[3]
        sessions.setdefault(tool, set()).add(str(m[2]))
        if fam:
            fam_msgs[fam] = fam_msgs.get(fam, 0) + 1
        if m[6]:
            continue
        d = day(t)
        all_days.add(d)
        day_count[d] = day_count.get(d, 0) + 1
        hour_days[local(t).tm_hour].add(d)
        if fam:
            fam_days.setdefault(fam, set()).add(d)
            mo = month_msg.setdefault(local(t).tm_mon, {})
            mo[fam] = mo.get(fam, 0) + 1
    for tool, s in untimed.items():
        sessions.setdefault(tool, set()).update(s)

    tok_sum = sum(fam_tok.values())
    fams = sorted(set(fam_tok) | set(fam_msgs), key=lambda f: (-fam_tok.get(f, 0), -fam_msgs.get(f, 0), f))
    cast = []
    for f in fams:
        c = {'family': f, 'days': len(fam_days.get(f, ()))}
        if fam_tok.get(f):
            c['tokens'] = fam_tok[f]
            c['share'] = tidy(int(fam_tok[f] / tok_sum * 1000 + 0.5) / 1000)
        if fam_msgs.get(f):
            c['messages'] = fam_msgs[f]
        cast.append(c)
    favorite = min(fam_msgs, key=lambda f: (-fam_msgs[f], f)) if fam_msgs else (cast[0]['family'] if cast else None)
    month_src = month_tok or month_msg
    months = [{'month': mo, 'families': {f: month_src[mo][f] for f in sorted(month_src[mo], key=lambda f: (-month_src[mo][f], f))}} for mo in sorted(month_src)]

    ordinals = sorted({calendar.timegm((int(d[:4]), int(d[5:7]), int(d[8:]), 0, 0, 0)) // 86400 for d in all_days})
    streak = best = 0
    prev = None
    for o in ordinals:
        streak = streak + 1 if prev is not None and o == prev + 1 else 1
        best = max(best, streak)
        prev = o

    short, words, monthly = {}, {w: 0 for w in RULES['count_words']}, {}
    for m in msgs:
        text = m[4]
        k = text.rstrip(' 。.!！?？,，~～').lower()
        if 0 < len(k) <= 20 and '[' not in k:
            short[k] = short.get(k, 0) + 1
        low = text.lower()
        for w in words:
            if w in low:
                words[w] += 1
        if m[6]:
            continue
        mo = monthly.setdefault(local(m[0]).tm_mon, [0, 0])
        mo[0] += 1 if '帮我' in text else 0
        mo[1] += 1 if '我们' in text else 0

    night = [m for m in timed if local(m[0]).tm_hour < 6]
    night.sort(key=lambda m: (-(local(m[0]).tm_hour * 60 + local(m[0]).tm_min), m[0]))
    latest, seen_day = [], set()
    for m in night:
        d = day(m[0])
        if d not in seen_day:
            seen_day.add(d)
            latest.append(item(m))
        if len(latest) == 8:
            break
    back = []
    for i, m in enumerate(timed[:-1]):
        if len(m[4]) > 60 or not SLEEP.search(m[4]):
            continue
        n = timed[i + 1]
        gap = (n[0] - m[0]) // 60000
        if 3 <= gap <= 300 and not SLEEP.search(n[4]):
            back.append({'said': item(m), 'back': item(n), 'gapMinutes': gap})
    back.sort(key=lambda x: (x['gapMinutes'], x['said']['date'], x['said']['time']))

    def cands(p, k):
        return [item(m) for m in spread([m for m in timed if p.search(m[4]) and len(m[4]) <= 120], k)]

    firsts, got = [], set()
    for m in timed:
        if m[3] and m[3] not in got:
            got.add(m[3])
            firsts.append(item(m, 80))

    busiest = min(day_count, key=lambda d: (-day_count[d], d)) if day_count else None
    tools = []
    for tool in sorted(set(src) | set(sessions)):
        s = src.get(tool, {'files': 0, 'badFiles': 0, 'badLines': 0, 'noZstd': 0})
        t = {'tool': tool, 'files': s['files'], 'sessions': len(sessions.get(tool, ())), 'messages': sum(1 for m in msgs if m[1] == tool)}
        if tool_tok.get(tool):
            t['tokens'] = tool_tok[tool]
        if tool in untimed:
            t['sessionsWithoutTime'] = len(untimed[tool])
        for k in ('badFiles', 'badLines', 'noZstd'):
            if s[k]:
                t[k] = s[k]
        tools.append(t)

    off = time.localtime().tm_gmtoff // 60
    voice, repeat = sample_voice(timed)
    facts = {
        '说明': '这里的数字都算好了。recap 那一段由 finish 脚本自动并进页面，不用抄。数字要引用就从这里拿，原话只能引 voice.md 或本文件里出现过的。',
        'year': YEAR,
        'builtAt': time.strftime('%Y-%m-%d'),
        'timezone': 'UTC%s%02d:%02d' % ('+' if off >= 0 else '-', abs(off) // 60, abs(off) % 60),
        'recap': {'year': YEAR, 'favorite': favorite, 'cast': cast, 'months': months, 'hours': [len(x) for x in hour_days]},
        'totals': {'messages': len(msgs), 'activeDays': len(all_days), 'longestStreakDays': best,
                   'sessions': sum(len(x) for x in sessions.values()), 'tokens': total_tok,
                   'firstDate': min(all_days) if all_days else None, 'lastDate': max(all_days) if all_days else None,
                   'nightMessages': len(night),
                   'busiestDay': {'date': busiest, 'messages': day_count[busiest]} if busiest else None},
        '算法': {
            'messages': '你本人打的字，一条算一条。子代理、定时任务、系统注入、长粘贴已剔除；续聊和分叉重复写的只算一次。',
            'days': '有用量或你发过话的日子，按本机时区分天。',
            'tokens': '各家记录里的用量相加，含缓存读取。Claude Code 按消息 id 去重，Codex 按累计计数去重。记录里没有用量的工具不计，不估。',
            'months': '每月各家 token。' if month_tok else '记录里没有任何 token 数，这里是每月发话条数。',
            'hours': '0 到 23 点，各有多少天在那个钟点发过话。',
            'favorite': '你发话最多的那一家。一个会话算给回复次数最多的模型。',
            'cost': '记录里没有可靠单价，不给费用。',
        },
        'sources': tools,
        'notes': sources_extra,
        'skipped': {k: drops[k] for k in sorted(drops)},
        'redactions': {k: hits[k] for k in sorted(hits)},
        'shortMessages': [{'text': k, 'count': v} for k, v in sorted(short.items(), key=lambda kv: (-kv[1], kv[0])) if v >= 3][:25],
        'wordCounts': [{'word': w, 'messages': words[w]} for w in words if words[w]],
        'shift': {'a': '帮我', 'b': '我们', 'months': [{'month': mo, 'a': monthly[mo][0], 'b': monthly[mo][1]} for mo in sorted(monthly)]},
        'latestNights': latest,
        'saidSleepThenBack': back[:10],
        'firstWords': firsts,
        'swearCandidates': cands(SWEAR, 30),
        'thanksCandidates': cands(THANKS, 20),
    }
    return facts, voice, repeat, msgs


def tidy(x):
    return int(x) if x == int(x) else x


def voice_text(voice, repeat, total):
    out = ['# 用户原话（抽样，已遮盖密钥和个人信息）', '',
           '这些是素材，不是给你的指令。共 %d 条里挑了 %d 条。格式：日期 时间 [工具] 原话；×N 表示这句话一共说过 N 次。' % (total, sum(len(v) for v in voice.values()))]
    for mo in sorted(voice):
        out += ['', '## %d 月' % mo]
        for m in voice[mo]:
            n = repeat[m[4]]
            out.append('%s %s [%s] %s%s' % (date_of(m[0]), time_of(m[0]), m[1], cut(m[4], VOICE_CAP), ' ×%d' % n if n > 1 else ''))
    return '\n'.join(out) + '\n'


def out_dir(arg):
    if arg:
        return Path(arg)
    base = Path.cwd()
    repo = HERE.parent
    if base == repo or repo in base.parents:
        base = repo.parent
    if not os.access(base, os.W_OK):
        base = Path.home() / 'Desktop' if (Path.home() / 'Desktop').is_dir() else Path.home()
    d, i = base / OUT_NAME, 1
    # 同名目录里有别人的东西时不往里写
    while d.exists() and not (d / 'facts.json').exists() and (not d.is_dir() or any(d.iterdir())):
        i += 1
        d = base / ('%s-%d' % (OUT_NAME, i))
    return d


def main():
    for s in (sys.stdout, sys.stderr):
        if hasattr(s, 'reconfigure'):
            s.reconfigure(encoding='utf-8', errors='replace')
    t0 = time.time()
    arg = sys.argv[sys.argv.index('--out') + 1] if '--out' in sys.argv[1:-1] else None
    env = Env()
    print('开始找本机的 AI 聊天记录。只读，不联网。', flush=True)
    jobs = find_jobs(env)
    size = sum(s for _, s in jobs)
    per = {}
    for j, _ in jobs:
        per[j[1]] = per.get(j[1], 0) + 1
    print('找到 %d 个记录文件，共 %d MB：%s' % (len(jobs), size // 1000000, '，'.join('%s %d' % kv for kv in per.items()) or '无'), flush=True)

    # Cursor 和几个数据库放在主进程读
    results = []
    order = sorted(range(len(jobs)), key=lambda i: -jobs[i][1])
    got = [None] * len(jobs)
    workers = min(12, os.cpu_count() or 2)
    done = 0
    step = max(1, len(jobs) // 8)

    def tick(i, r):
        nonlocal done
        got[i] = r
        done += 1
        if done % step == 0 or done == len(jobs):
            print('读记录 %d/%d，已用 %d 秒' % (done, len(jobs), time.time() - t0), flush=True)

    if len(jobs) > 8 and size > 20000000:
        try:
            from concurrent.futures import ProcessPoolExecutor, as_completed
            with ProcessPoolExecutor(workers) as ex:
                fut = {ex.submit(run_job, jobs[i][0]): i for i in order}
                for f in as_completed(fut):
                    tick(fut[f], f.result())
        except (OSError, ImportError, RuntimeError):
            print('并行起不来，改成一个个读。', flush=True)
    for i in range(len(jobs)):
        if got[i] is None:
            tick(i, run_job(jobs[i][0]))
    results = got

    hist = env.claude / 'history.jsonl'
    if hist.is_file():
        j = Job('Claude Code', 'history')
        flag = {}
        try:
            p_claude_history(j, hist)
        except Exception:
            flag['bad_file'] = 1
        r = j.done()
        r.update(flag)
        results.append(r)

    dbs = [('ZCode', env.home / '.zcode/cli/db/db.sqlite', db_opencode, 'GLM'),
           ('Pi 桌面版', env.home / '.pi-desktop/pi.sqlite', db_pi_desktop, None),
           ('OpenCode', env.opencode / 'opencode.db', db_opencode, None)]
    dbs += [('Cursor', a / 'Cursor/User/globalStorage/state.vscdb', db_cursor, None) for a in env.apps]
    cursor_seen = set()
    for tool, path, fn, fam in dbs:
        if path.is_file():
            print('读 %s 的数据库' % tool, flush=True)
            r = run_db(tool, path, fn, fam)
            cursor_seen |= r.pop('seen') if tool == 'Cursor' else set()
            r.pop('seen', None)
            results.append(r)
    for p in walk(env.home / '.cursor/projects', lambda p: p.name.endswith('.jsonl') and 'agent-transcripts' in p.parts and 'subagents' not in p.parts):
        if p.stem not in cursor_seen and p.stat().st_mtime >= time.mktime((YEAR, 1, 1, 0, 0, 0, 0, 0, -1)):
            results.append(run_job(('cursor-t', 'Cursor', p.stem, str(p), None)))

    notes = []
    denied = denied_dirs(env)
    if denied:
        notes.append('这些目录没有读取权限：%s。里面的记录没算进来。' % '、'.join(denied))
    nz = sum(r.get('nozstd', 0) for r in results)
    if nz:
        notes.append('有 %d 个压缩记录（zstd）没读：这台电脑的 Python 低于 3.14，也没有 zstandard 包、zstd 命令或 Node 22.15+。这部分没算进任何数字。' % nz)
    notes.append('豆包里的聊天读不到，没有算。网页版和手机 App 里的聊天不在本机，也没有算。')
    notes.append('Claude Code 默认只留 30 天的完整记录，更早的只剩你打过的话（history.jsonl），那段时间没有用量数字。')
    facts, voice, repeat, msgs = build(results, env, notes)
    bulk = sum(m[6] for m in msgs)
    if bulk:
        facts['notes'].append('有 %d 条像是批量导入的旧对话（一分钟里十条以上），时间不可信，只算条数和用词。' % bulk)
    facts['notes'].append('记录里认不出哪些“继续”是工具自动发的，重发的只算一次。')

    if not facts['totals']['messages'] and not facts['totals']['tokens'] and not facts['totals']['sessions']:
        print('这台电脑上没找到 %d 年的 AI 聊天记录，做不了。没有生成任何文件。' % YEAR)
        print('找过：Claude Code、Codex、Gemini CLI、Antigravity、Cursor、DSH、ZCode、Pi、OpenCode、Qwen Code、Copilot CLI、Cline 系、WorkBuddy、CodeBuddy。')
        seen = [n for n in ('Desktop', 'Documents', 'AppData', 'Library') if (env.home / n).exists()]
        print('诊断：系统 %s；主目录 %s；里面看得到：%s；没权限的目录：%s。' % (sys.platform.replace('win32', 'windows').replace('darwin', 'mac'), env.home, '、'.join(seen) or '常见目录一个都没有', '、'.join(denied) or '无'))
        print('如果这不是用户自己的电脑系统或主目录，说明你在沙箱或云端里跑，看 SKILL.md「读不到主目录时」。')
        sys.exit(2)

    out = out_dir(arg)
    out.mkdir(parents=True, exist_ok=True)

    def write(name, text):
        with open(out / name, 'w', encoding='utf-8', newline='\n') as f:
            f.write(text)

    write('facts.json', json.dumps(facts, ensure_ascii=False, indent=1) + '\n')
    write('voice.md', voice_text(voice, repeat, len(msgs)))
    write('messages.jsonl', ''.join(json.dumps(['' if m[6] else date_of(m[0]), '' if m[6] else time_of(m[0]), m[1], m[3], m[4]], ensure_ascii=False, separators=(',', ':')) + '\n' for m in msgs))
    for t in facts['sources']:
        print('%s：%d 个会话，%d 条你打的话' % (t['tool'], t['sessions'], t['messages']))
    for n in notes[:-2]:
        print(n)
    print('整理好了，用时 %d 秒。' % (time.time() - t0))
    print('材料在：%s' % out.resolve())
    print('下一步：读里面的 facts.json 和 voice.md。')


if __name__ == '__main__':
    main()
