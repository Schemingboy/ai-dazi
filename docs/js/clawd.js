/* Clawd：Claude Code 的吉祥物（像素小橘蟹），住在纪念墙上（静态版；夜游打开时整个藏起来）。
   - 在一排排碑前溜达、东张西望、伸懒腰、坐一会儿、跺跺脚；鼠标靠近它会盯着看，偶尔招手。
   - 隔一阵挑一块碑擦：先抬头看一眼，转过身对着碑，掏抹布、哈口气，擦碑脚，跳起来擦两下，
     沿着碑边爬上碑顶擦碑顶，再倒挂下来、把身子抻长擦上半截，松手翻个跟头落地；
     碑亮一下、冒几颗星，它对着碑鞠一躬，收起抹布，回头冲你乐一下再走。
   - 可以用鼠标 / 手指拎它：一开始它扒着地往回挣（身子被拽长、冒汗、乱挥手），拽远了才被拔起来；
     吊在手上像个摆，乱蹬乱扭，拎久了没力气就耷拉着，一晃又来劲。松手按甩的速度飞出去，
     撞到屏幕边弹回来；摔重了眼冒金星，爬起来瞪你一眼、跺脚，扭头就走。只点一下它会吓一跳，连点三下它就恼了。
   - 页面滚走了把它甩出窗口：等页面停稳就直接瞬移到窗口边上进场（不从原来的位置一路过来）——
     它在窗口上面就把抹布当降落伞，从顶栏底下飘下来；在窗口下面就背上喷气背包，从窗口底边冲上来，冲过头一点再落稳。
   - 没人动页面久了，它就靠着碑脚睡觉，一动就醒。
   - 系统开了「减少动态效果」：不溜达不擦碑，只站在碑前眨眼；照样能拎。
   画法：一块小 canvas 跟着它（只画它自己和头顶的小符号），灰尘、亮光、汗珠这些是一次性的 DOM 小粒子，
   擦过的亮痕直接放进碑面里。不碰 app.js 的数据，只读碑的位置。
   调试：页面在后台时浏览器不给动画帧，可以在控制台用 MemorialClawd.step(16, 100) 手动往前走。 */
(function () {
  'use strict';

  const root = document.documentElement;
  /* 本页改动：不依赖纪念墙和顶栏，地面是页面里带 .clawd-floor 的元素下沿 */
  const wallEl = document.body;
  const topbar = null;
  if (!document.body || !window.requestAnimationFrame) return;
  const cv = document.createElement('canvas');
  let ctx = cv.getContext && cv.getContext('2d');
  if (!ctx) return;

  const reduceMQ = window.matchMedia ? window.matchMedia('(prefers-reduced-motion: reduce)') : null;
  const reduced = () => !!(reduceMQ && reduceMQ.matches);
  const nightOn = () => root.classList.contains('night-on');
  const app = () => window.MemorialApp || null;

  /* ---------- 常量 ---------- */

  const ORANGE = '#d77757';             // Claude Code 里 Clawd 的橘色
  const INK = '#22160f';                // 眼睛
  const RAG = '#f1e9da';
  const RAG_DK = '#c6b89f';
  const CREAM = '#fff2d2';
  const RED = '#e8574d';
  const STAR = '#ffd98a';
  const JET = '#9aa4ae';                // 喷气背包
  const JET_LT = '#d3dae0';
  const JET_DK = '#4b535d';
  const FLAME_OUT = '#ff7a3a';
  const FLAME_MID = '#ffc04d';
  const FLAME_CORE = '#fff3c4';
  const TAU = Math.PI * 2;
  const G = 2300;                       // 重力 px/s²
  const CV = 320;                       // 跟着它走的画布边长（CSS px）
  const LEG_X = [-5, -3, 2, 4];         // 四条腿的位置（单位：像素格，原点在脚底中间）
  const IDLE_SLEEP = 40000;             // 页面上多久没人动就去睡觉（毫秒）

  const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
  const lerp = (a, b, t) => a + (b - a) * t;
  const rand = (a, b) => a + Math.random() * (b - a);
  const chance = (p) => Math.random() < p;
  const smooth = (t) => {
    t = clamp(t, 0, 1);
    return t * t * (3 - 2 * t);
  };
  const wrap = (a) => {
    a %= TAU;
    if (a > Math.PI) a -= TAU;
    if (a < -Math.PI) a += TAU;
    return a;
  };
  const approach = (cur, target, rate, dt) => cur + (target - cur) * (1 - Math.exp(-rate * dt));
  const bell = (q) => Math.sin(clamp(q, 0, 1) * Math.PI);

  let S = 4;          // 一个像素格是多少 CSS px（Clawd 是 16×10 格）
  let dpr = 1;
  let clock = 0;      // 动画时间（秒）
  let firstEntry = true;

  /* ---------- 页面元素 ---------- */

  const stage = document.createElement('div');
  stage.className = 'clawd';
  stage.setAttribute('aria-hidden', 'true');
  stage.hidden = true;
  cv.className = 'clawd-cv';
  const hit = document.createElement('div');
  hit.className = 'clawd-hit';
  stage.append(cv, hit);
  const fence = document.createElement('div');
  fence.className = 'clawd-fence';
  fence.appendChild(stage);
  document.body.appendChild(fence);

  /* ---------- 碑的位置 ---------- */

  // rows：一排排碑，从上到下。每排的 y 是碑座底边（Clawd 站的"地面"），stones 是这排的碑
  let rows = [];
  let wallL = 0;
  let wallR = 0;
  let geoDirty = true;
  let geoAt = -99;
  const wiped = new Map();     // 碑 id → 上次擦的时间

  function resize() {
    S = window.innerWidth < 640 ? 4 : 6;
    dpr = Math.min(2, window.devicePixelRatio || 1);
    cv.width = cv.height = Math.round(CV * dpr);
    cv.style.width = cv.style.height = CV + 'px';
    hit.style.width = 13 * S + 'px';
    hit.style.height = 11 * S + 'px';
    geoDirty = true;
  }

  let topH = 0;   // 顶栏高度（量一次缓存着，免得每帧读布局）
  function view() {
    const sy = window.scrollY;
    return {
      top: sy + topH,
      bot: sy + window.innerHeight,
      left: window.scrollX,
      right: window.scrollX + root.clientWidth,
    };
  }

  function archRy(face) {
    const v = getComputedStyle(face).borderTopLeftRadius.split(' ');
    const s = v[1] || v[0] || '';
    const n = parseFloat(s);
    return Number.isFinite(n) && !/%$/.test(s) ? n : 78;
  }

  function readStone(li, ry0) {
    const face = li.querySelector('.stone-face');
    const base = li.querySelector('.stone-base');
    if (!face || !base) return null;
    const r = face.getBoundingClientRect();
    if (!r.width || !r.height) return null;
    const b = base.getBoundingClientRect();
    const sx = window.scrollX;
    const sy = window.scrollY;
    return {
      li,
      face,
      id: li.dataset.id || '',
      L: r.left + sx,
      R: r.right + sx,
      T: r.top + sy,
      W: r.width,
      H: r.height,
      cx: r.left + sx + r.width / 2,
      ry0,
      ry: Math.max(10, Math.min(ry0, r.height - 10)),
      bL: b.left + sx,
      bR: b.right + sx,
      bT: b.top + sy,
      floor: b.bottom + sy,
    };
  }

  function measure() {
    geoDirty = false;
    geoAt = clock;
    wallL = window.scrollX + 8;
    wallR = window.scrollX + root.clientWidth - 8;
    rows = (window.ClawdFloors ? window.ClawdFloors() : []).sort((a, b) => a.y - b.y);
  }
  /* 这一段台面里能走的横向范围 */
  function span(r) {
    const m = Math.min(5 * S, (r.R - r.L) / 2);
    return [r.L + m, r.R - m];
  }
  const under = (r, x) => x >= r.L - 4 * S && x <= r.R + 4 * S;

  // 碑的位置可能变了（排序、加载更多、窗口变宽）：重新读一遍；挪过了就返回 false
  function refresh(g) {
    if (!g.li.isConnected) return false;
    const n = readStone(g.li, g.ry0);
    if (!n) return false;
    const moved = Math.abs(n.floor - g.floor) > 3 || Math.abs(n.L - g.L) > 3;
    Object.assign(g, n);
    return !moved;
  }

  function nearestRow(y, tol) {
    let bi = -1;
    let bd = Infinity;
    for (let i = 0; i < rows.length; i++) {
      if (!under(rows[i], c.x)) continue;
      const d = Math.abs(rows[i].y - y);
      if (d < bd) {
        bd = d;
        bi = i;
      }
    }
    return bd <= (tol == null ? Infinity : tol) ? bi : -1;
  }

  function visibleRows() {
    const v = view();
    return rows.filter((r) => r.y > v.top + 80 && r.y < v.bot - 6);
  }

  // 碑顶是半个椭圆：x 处的碑顶高度、往外的法线角度
  function archY(g, x) {
    const u = (x - g.cx) / (g.W / 2);
    if (Math.abs(u) >= 1) return null;
    return g.T + g.ry - g.ry * Math.sqrt(1 - u * u);
  }
  function archSlope(g, x) {
    const y = archY(g, x);
    if (y == null) return 0;
    const a = g.W / 2;
    const nx = (x - g.cx) / (a * a);
    const ny = (y - (g.T + g.ry)) / (g.ry * g.ry);
    return Math.atan2(nx, -ny);
  }

  /* ---------- 它自己 ---------- */

  const c = {
    live: false,       // 在页面上
    x: 0,              // 脚底中点（文档坐标）
    y: 0,
    rot: 0,
    wob: 0,            // 落地后的晃（弹簧）
    wobv: 0,
    sq: 0,             // 压扁（正）/ 拉长（负），弹簧
    sqv: 0,
    sqx: 0,            // 横着压扁（撞墙）
    sqxv: 0,
    ex: 0,             // 眼睛看的方向（平滑过的）
    ey: 0,
    on: null,          // 站在哪：{ kind: 'floor' } / { kind: 'top', g, slope } / { kind: 'wall', g } 爬碑 / { kind: 'hang', g }；空中为 null
    face: 1,           // 走路朝向
    phase: 0,          // 步伐
    rag: null,         // 手里的抹布：null / 'hold' / 'chute'
    back: false,       // 背对着我们（面朝碑）
    mark: null,        // 头顶的小符号
    markT: 0,
    markDur: 0,
    held: null,        // 正被拎着
    offFor: 0,
    still: 0,          // 页面多久没滚了（秒）
    lastSY: 0,
    jet: false,        // 背着喷气背包
    grumpy: 0,
    pokes: [],
    wipedAt: -99,
    waveAt: -99,
    lastInput: performance.now(),
    wake: false,
    sleeping: false,
  };

  function bodyCenter() {
    return { x: c.x + Math.sin(c.rot) * 5 * S, y: c.y - Math.cos(c.rot) * 5 * S };
  }

  function say(kind, dur) {
    c.mark = kind;
    c.markT = clock;
    c.markDur = dur || 0.8;
  }

  /* ---------- 姿势 ---------- */

  // 每帧从头算：动作只改它关心的部分，其余（眨眼、呼吸、眼睛跟着鼠标）交给 layers()
  let P = null;
  function freshPose() {
    const on = c.on;
    return {
      rot: on && on.kind === 'top' ? on.slope || 0 : 0,
      rotHard: false,
      sx: 1,
      sy: 1,
      dx: 0,
      dy: 0,               // 身体往下沉多少格（负数是往上提）
      sit: 0,
      eyes: 'open',
      lookX: null,
      lookY: null,
      lookHard: false,
      back: c.back,
      armL: 0,             // 手抬多高（格）
      armR: 0,
      armLx: 0,
      armLy: 0,
      armRx: 0,
      armRy: 0,
      legs: [0, 0, 0, 0],  // 每条腿抬起多少（0..1）
      legDx: [0, 0, 0, 0],
      legLen: 2,
      spread: 0,
      rag: c.rag,
      ragSide: 1,
      pack: c.jet,         // 画喷气背包
      flame: 0,            // 喷口的火有多大（0..1）
      blink: true,
      breathe: !reduced(),
      track: true,
      shadow: true,
    };
  }

  function walkPose(dir, run) {
    const s = Math.sin(c.phase);
    const a = Math.max(0, s);
    const b = Math.max(0, -s);
    P.legs = [a, b, a, b];
    const sw = dir * 0.3 * s;
    P.legDx = [sw, -sw, sw, -sw];
    P.dy = -Math.abs(s) * (run ? 0.6 : 0.3);
    P.rot = dir * (run ? 0.13 : 0.05);
    P.armL = s * (run ? 0.6 : 0.25);
    P.armR = -s * (run ? 0.6 : 0.25);
    P.lookX = dir * 0.9;
    P.lookY = 0;
    P.breathe = false;
  }

  // 搓抹布：一只手画小圈，身子跟着扭
  function rubPose(t, side, speed) {
    const w = t * (speed || 13);
    if (side > 0) {
      P.armR = 0.5 + Math.sin(w) * 0.5;
      P.armRx = Math.cos(w) * 0.9;
      P.armL = 0.1;
    } else {
      P.armL = 0.5 + Math.sin(w) * 0.5;
      P.armLx = Math.cos(w) * 0.9;
      P.armR = 0.1;
    }
    P.ragSide = side;
    P.rag = 'hold';
    P.dx = Math.sin(w * 0.5) * 0.5;
    P.breathe = false;
  }

  let blinkAt = 2;
  let blinkEnd = 0;
  let glanceAt = 0;
  let glanceX = 0;
  let glanceY = 0;

  function layers(dt) {
    if (P.breathe) {
      const b = Math.sin(clock * 2.4);
      P.sy *= 1 + 0.028 * b;
      P.sx *= 1 - 0.012 * b;
    }
    if (P.blink && P.eyes === 'open') {
      if (clock > blinkAt) {
        blinkEnd = clock + 0.11;
        blinkAt = clock + (chance(0.2) ? 0.28 : rand(2, 5.5));
      }
      if (clock < blinkEnd) P.eyes = 'blink';
    }
    let tx = P.lookX;
    let ty = P.lookY;
    if (tx == null || ty == null) {
      let lx = 0;
      let ly = 0;
      const ptr = pointerDoc();
      let tracking = false;
      if (P.track && ptr && !P.back) {
        const bc = bodyCenter();
        const dx = ptr.x - bc.x;
        const dy = ptr.y - bc.y;
        const d = Math.hypot(dx, dy);
        if (d < 320 && d > 1) {
          lx = clamp(dx / 80, -1, 1);
          ly = clamp(dy / 80, -1, 1);
          tracking = true;
        }
      }
      if (!tracking) {
        // 没人理它：隔一会儿自己往旁边瞟一眼
        if (clock > glanceAt) {
          glanceAt = clock + rand(2.5, 6);
          const look = chance(0.55);
          glanceX = look ? rand(-1, 1) : 0;
          glanceY = look ? rand(-0.6, 0.4) : 0;
        } else if (glanceAt - clock < 1.2 && chance(dt * 0.8)) {
          glanceX = 0;
          glanceY = 0;
        }
        lx = glanceX;
        ly = glanceY;
      }
      if (tx == null) tx = lx;
      if (ty == null) ty = ly;
    }
    if (P.lookHard) {
      c.ex = tx;
      c.ey = ty;
    } else {
      c.ex = approach(c.ex, tx, 16, dt);
      c.ey = approach(c.ey, ty, 16, dt);
    }
    P.lookX = c.ex;
    P.lookY = c.ey;
  }

  function springs(dt) {
    const n = Math.max(1, Math.ceil(dt / 0.017));
    const h = dt / n;
    for (let i = 0; i < n; i++) {
      c.sqv += (-280 * c.sq - 15 * c.sqv) * h;
      c.sq += c.sqv * h;
      c.sqxv += (-280 * c.sqx - 15 * c.sqxv) * h;
      c.sqx += c.sqxv * h;
      c.wobv += (-160 * c.wob - 8 * c.wobv) * h;
      c.wob += c.wobv * h;
    }
    if (P.rotHard) c.rot = P.rot;
    else c.rot += wrap(P.rot - c.rot) * (1 - Math.exp(-14 * dt));
  }

  /* ---------- 画 ---------- */

  const GLYPH = {
    '!': ['X', 'X', 'X', '.', 'X'],
    '?': ['XXX', '..X', '.XX', '...', '.X.'],
    anger: ['.X.X.', 'XX.XX', '.....', 'XX.XX', '.X.X.'],
    note: ['.XXX', '.X.X', '.X.X', 'XX.X', 'XX..'],
  };

  function render() {
    if (!c.live) return;
    const rot = c.rot + c.wob;
    const sy = P.sy * (1 - c.sq) * (1 + c.sqx * 0.5);
    const sx = P.sx * (1 + c.sq * 0.6) * (1 - c.sqx);
    const hb = 5 * S * sy;
    const bx = c.x + Math.sin(rot) * hb;
    const by = c.y - Math.cos(rot) * hb;
    const L0 = Math.round(bx - CV / 2);
    const T0 = Math.round(by - CV / 2);
    cv.style.transform = `translate3d(${L0}px, ${T0}px, 0)`;
    hit.style.transform = `translate3d(${Math.round(bx - 6.5 * S)}px, ${Math.round(by - 5.5 * S)}px, 0)`;
    const v = view();
    if (by + CV / 2 < v.top - 60 || by - CV / 2 > v.bot + 60) return;   // 屏幕外不画
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, CV, CV);
    if (P.shadow) drawShadow(L0, T0);
    ctx.save();
    ctx.translate(c.x - L0, c.y - T0);
    ctx.rotate(rot);
    ctx.scale(S * sx, S * sy);
    ctx.translate(P.dx, 0);
    drawBody();
    ctx.restore();
    if (c.mark) drawMark(bx - L0, by - T0 - 6.6 * S * Math.max(0.85, sy));
  }

  function drawShadow(L0, T0) {
    let fy = null;
    let k = 1;
    if (c.on && c.on.kind === 'floor') fy = c.y;
    else if (!c.on) {
      for (const r of rows) {
        if (r.y >= c.y - 1) {
          fy = r.y;
          break;
        }
      }
      if (fy != null) {
        const h = fy - c.y;
        if (h > 220) return;
        k = clamp(1 - h / 260, 0.25, 1);
      }
    }
    if (fy == null) return;
    const y = fy - T0 + 1;
    if (y < 0 || y > CV) return;
    ctx.fillStyle = `rgba(0, 0, 0, ${(0.36 * k).toFixed(3)})`;
    ctx.beginPath();
    ctx.ellipse(c.x - L0, y, 6.8 * S * k, 1.3 * S * k, 0, 0, TAU);
    ctx.fill();
  }

  function drawBody() {
    const low = P.sit * 1.6 + P.dy;
    if (P.pack && !P.back) drawJetpack(low);
    if (P.rag && P.rag !== 'chute' && P.back) drawRag(low);
    ctx.fillStyle = ORANGE;
    for (let i = 0; i < 4; i++) {
      const side = i < 2 ? -1 : 1;
      const lx = LEG_X[i] + side * P.spread * 0.7 + P.legDx[i];
      const len = Math.max(0.25, P.legLen - P.legs[i] * 0.9 - low);
      ctx.fillRect(lx, -2 + low, 1, len);
    }
    ctx.fillRect(-6, -10 + low, 12, 8);
    drawArm(-1, low);
    drawArm(1, low);
    if (!P.back) drawEyes(low);
    if (P.rag === 'chute') drawChute(low);
    else if (P.rag && !P.back) drawRag(low);
  }

  function armPos(side, low) {
    const raise = side < 0 ? P.armL : P.armR;
    return {
      x: (side < 0 ? -8 : 6) + (side < 0 ? P.armLx : P.armRx),
      y: -6 + low - raise * 2.4 + (side < 0 ? P.armLy : P.armRy),
    };
  }

  function drawArm(side, low) {
    const a = armPos(side, low);
    ctx.fillStyle = ORANGE;
    ctx.fillRect(a.x, a.y, 2, 2);
  }

  function rect(x, y, w, h) {
    ctx.fillRect(x, y, w, h);
  }

  function drawEyes(low) {
    ctx.fillStyle = INK;
    const lx = P.lookX || 0;
    const ly = P.lookY || 0;
    for (const side of [-1, 1]) {
      const ex = side * 3.5 + lx * 0.8;
      const ey = -7 + low + ly * 0.6;
      switch (P.eyes) {
        case 'wide':
          rect(ex - 0.65, ey - 1.4, 1.3, 2.6);
          break;
        case 'blink':
        case 'closed':
          rect(ex - 0.7, ey + 0.4, 1.4, 0.5);
          break;
        case 'sleep':
          rect(ex - 0.75, ey + 0.55, 1.5, 0.42);
          break;
        case 'tired':
          rect(ex - 0.75, ey + 0.1, 1.5, 0.5);
          break;
        case 'happy':
          rect(ex - 0.9, ey + 0.2, 0.6, 0.6);
          rect(ex - 0.3, ey - 0.4, 0.6, 0.6);
          rect(ex + 0.3, ey + 0.2, 0.6, 0.6);
          break;
        case 'squeeze': {
          // 左眼 >，右眼 <
          const t = -side;
          rect(ex - 0.3 - 0.35 * t, ey - 1, 0.6, 0.6);
          rect(ex - 0.3 + 0.35 * t, ey - 0.3, 0.6, 0.6);
          rect(ex - 0.3 - 0.35 * t, ey + 0.4, 0.6, 0.6);
          break;
        }
        case 'dizzy':
          rect(ex - 0.85, ey - 0.85, 0.55, 0.55);
          rect(ex + 0.3, ey - 0.85, 0.55, 0.55);
          rect(ex - 0.28, ey - 0.28, 0.55, 0.55);
          rect(ex - 0.85, ey + 0.3, 0.55, 0.55);
          rect(ex + 0.3, ey + 0.3, 0.55, 0.55);
          break;
        case 'annoyed':
          rect(ex - 0.5, ey - 0.15, 1, 1.15);
          // 眉毛：外高里低
          rect(ex + side * 0.45 - 0.3, ey - 1.45, 0.6, 0.4);
          rect(ex - side * 0.35 - 0.3, ey - 1.05, 0.6, 0.4);
          break;
        default:
          rect(ex - 0.5, ey - 1, 1, 2);
      }
    }
  }

  function drawRag(low) {
    const side = P.ragSide || 1;
    const a = armPos(side, low);
    const flap = Math.sin(clock * 7 + side) * 0.5;
    const x0 = side < 0 ? a.x - 1.7 : a.x + 1.3;
    ctx.fillStyle = RAG;
    ctx.beginPath();
    ctx.moveTo(x0, a.y + 0.2);
    ctx.lineTo(x0 + 2.4, a.y + 0.2);
    ctx.lineTo(x0 + 2.4 + flap, a.y + 3);
    ctx.lineTo(x0 + flap * 0.6, a.y + 3.2);
    ctx.closePath();
    ctx.fill();
    ctx.fillStyle = RAG_DK;
    ctx.fillRect(x0 + 0.3 + flap * 0.3, a.y + 1.7, 1.8, 0.35);
  }

  // 抹布撑开当降落伞
  function drawChute(low) {
    const sw = Math.sin(clock * 2.1) * 0.4;
    ctx.fillStyle = RAG;
    ctx.fillRect(-4.5 + sw, -18.6, 9, 1.1);
    ctx.fillRect(-7 + sw, -17.6, 14, 1.3);
    ctx.fillRect(-8.5 + sw, -16.4, 17, 1.6);
    ctx.fillStyle = RAG_DK;
    ctx.fillRect(-8.5 + sw, -15.1, 17, 0.4);
    ctx.fillRect(-2.7 + sw, -18.2, 0.35, 2.9);
    ctx.fillRect(2.4 + sw, -18.2, 0.35, 2.9);
    ctx.strokeStyle = 'rgba(241, 233, 218, .85)';
    ctx.lineWidth = 0.25;
    const l = armPos(-1, low);
    const r = armPos(1, low);
    ctx.beginPath();
    ctx.moveTo(-8.2 + sw, -14.8);
    ctx.lineTo(l.x + 1, l.y + 0.6);
    ctx.moveTo(8.2 + sw, -14.8);
    ctx.lineTo(r.x + 1, r.y + 0.6);
    ctx.stroke();
  }

  // 喷气背包：背后一副架子，两个罐子从身子两边露出来，罐底喷火（先画，压在身子后面）
  function drawJetpack(low) {
    const y = low;
    ctx.fillStyle = JET_DK;
    ctx.fillRect(-8.2, -11.2 + y, 16.4, 1.2);              // 架子横梁，从头顶后面露一点
    for (const side of [-1, 1]) {
      const x = side < 0 ? -9.6 : 6.1;                    // 罐子左边缘，3.5 格宽
      ctx.fillStyle = JET_DK;
      ctx.fillRect(x + 0.4, -12.6 + y, 2.7, 0.8);          // 圆一点的罐顶
      ctx.fillRect(x, -12 + y, 3.5, 9);
      ctx.fillStyle = JET;
      ctx.fillRect(x + 0.35, -11.9 + y, 2.8, 8.6);
      ctx.fillStyle = JET_LT;
      ctx.fillRect(x + (side < 0 ? 0.55 : 2.35), -11.4 + y, 0.55, 7.2);   // 高光
      ctx.fillStyle = RED;
      ctx.fillRect(x + 0.35, -8.6 + y, 2.8, 0.8);          // 红箍
      ctx.fillStyle = JET_DK;
      ctx.fillRect(x + 0.5, -3.1 + y, 2.5, 1.1);           // 喷口
      ctx.fillRect(x + 0.1, -2.1 + y, 3.3, 0.7);
      if (P.flame > 0.02) drawFlame(x + 1.75, -1.4 + y, P.flame, side);
    }
  }

  function drawFlame(cx, top, power, side) {
    const fl = 0.82 + 0.18 * Math.sin(clock * 47 + side * 1.9) + 0.1 * Math.sin(clock * 29 + side);
    const len = (2.2 + 4.2 * power) * fl;
    ctx.fillStyle = `rgba(255, 150, 70, ${(0.22 * power).toFixed(3)})`;
    ctx.beginPath();
    ctx.ellipse(cx, top + len * 0.45, 2.6 + power, len * 0.62, 0, 0, TAU);
    ctx.fill();
    const layer = (color, w, l) => {
      ctx.fillStyle = color;
      ctx.fillRect(cx - w / 2, top, w, l * 0.45);
      ctx.fillRect(cx - w * 0.36, top + l * 0.45, w * 0.72, l * 0.33);
      ctx.fillRect(cx - w * 0.18, top + l * 0.78, w * 0.36, l * 0.22);
    };
    layer(FLAME_OUT, 2.9, len);
    layer(FLAME_MID, 2, len * 0.72);
    layer(FLAME_CORE, 1, len * 0.4);
  }

  function drawGlyph(rowsArr, u, color) {
    const w = rowsArr[0].length;
    const h = rowsArr.length;
    for (const pass of [0, 1]) {
      ctx.fillStyle = pass ? color : 'rgba(18, 11, 8, .78)';
      const o = pass ? 0 : u * 0.35;
      for (let j = 0; j < h; j++) {
        for (let i = 0; i < w; i++) {
          if (rowsArr[j][i] === 'X') ctx.fillRect((i - w / 2) * u + o, (j - h) * u + o, u, u);
        }
      }
    }
  }

  function drawStar(x, y, u, color) {
    ctx.fillStyle = color;
    ctx.fillRect(x - u / 2, y - u * 1.5, u, u * 3);
    ctx.fillRect(x - u * 1.5, y - u / 2, u * 3, u);
  }

  function drawMark(x, y) {
    const age = clock - c.markT;
    if (age > c.markDur) {
      c.mark = null;
      return;
    }
    const pop = age < 0.1 ? (age / 0.1) * 1.3 : age < 0.18 ? 1.3 - ((age - 0.1) / 0.08) * 0.3 : 1;
    const fade = clamp((c.markDur - age) / 0.2, 0, 1);
    const u = Math.max(2, Math.round(S * 0.75));
    ctx.save();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.globalAlpha = fade;
    ctx.translate(Math.round(x), Math.round(y));
    if (c.mark === 'stars') {
      // 眼冒金星：三颗星绕着头转
      for (let k = 0; k < 3; k++) {
        const a = clock * 4.2 + (k * TAU) / 3;
        drawStar(Math.cos(a) * 6.5 * S, Math.sin(a) * 1.6 * S + 2 * S, u * 0.7, k % 2 ? CREAM : STAR);
      }
    } else {
      ctx.scale(pop, pop);
      const g = GLYPH[c.mark];
      if (g) drawGlyph(g, u, c.mark === 'anger' ? RED : c.mark === 'note' ? STAR : CREAM);
    }
    ctx.restore();
  }

  /* ---------- 小粒子（一次性的 DOM，用 Web Animations 播完就删） ---------- */

  let pAlive = 0;
  const tr = (x, y, s, r) => `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px) scale(${s == null ? 1 : s}) rotate(${r || 0}deg)`;

  function bit(cls, x, y, frames, dur, o) {
    if (pAlive > 80 || reduced() || !c.live) return;
    o = o || {};
    const el = document.createElement('i');
    el.className = 'clawd-p ' + cls;
    el.style.left = x.toFixed(1) + 'px';
    el.style.top = y.toFixed(1) + 'px';
    if (o.text) el.textContent = o.text;
    stage.appendChild(el);
    pAlive += 1;
    let gone = false;
    const done = () => {
      if (gone) return;
      gone = true;
      el.remove();
      pAlive -= 1;
    };
    if (el.animate) {
      const a = el.animate(frames, { duration: dur, delay: o.delay || 0, easing: o.easing || 'linear', fill: 'both' });
      a.onfinish = done;
      a.oncancel = done;
    }
    setTimeout(done, dur + (o.delay || 0) + 300);
  }

  function dust(x, y, n, spread, fall) {
    for (let i = 0; i < n; i++) {
      const dx = rand(-spread, spread);
      const dy = rand(fall * 0.5, fall);
      bit('clawd-dust', x + rand(-3, 3), y + rand(-3, 3), [
        { transform: tr(0, 0), opacity: 0.95 },
        { transform: tr(dx * 0.6, dy * 0.25), opacity: 0.85, offset: 0.4 },
        { transform: tr(dx, dy), opacity: 0 },
      ], rand(650, 1100), { easing: 'cubic-bezier(.3,0,.8,.6)' });
    }
  }

  function puff(x, y, n, spread) {
    for (let i = 0; i < n; i++) {
      const dir = i % 2 ? 1 : -1;
      bit('clawd-puff', x + dir * rand(2, 8), y - rand(0, 4), [
        { transform: tr(0, 0, 0.4), opacity: 0.85 },
        { transform: tr(dir * rand(spread * 0.5, spread), -rand(4, 12), rand(1.2, 1.8)), opacity: 0 },
      ], rand(380, 560), { easing: 'cubic-bezier(.2,.7,.3,1)' });
    }
  }

  function sparkle(x, y, delay, size) {
    bit('clawd-spark', x, y, [
      { transform: tr(0, 0, 0, 0), opacity: 0 },
      { transform: tr(0, 0, size || 1, 45), opacity: 1, offset: 0.45 },
      { transform: tr(0, 0, 0, 90), opacity: 0 },
    ], 900, { delay, easing: 'ease-in-out' });
  }

  function sweat(x, y, dir) {
    bit('clawd-sweat', x, y, [
      { transform: tr(0, 0, 0.6), opacity: 1 },
      { transform: tr(dir * 14, -8, 1), opacity: 1, offset: 0.35 },
      { transform: tr(dir * 24, 18, 0.8), opacity: 0 },
    ], 620, { easing: 'cubic-bezier(.3,.2,.6,1)' });
  }

  function zee(x, y) {
    bit('clawd-z', x, y, [
      { transform: tr(0, 0, 0.6), opacity: 0 },
      { transform: tr(6, -14, 0.9), opacity: 0.9, offset: 0.3 },
      { transform: tr(16, -40, 1.25), opacity: 0 },
    ], 1900, { text: 'z', easing: 'ease-out' });
  }

  function breath(x, y, dx, dy) {
    bit('clawd-breath', x, y, [
      { transform: tr(0, 0, 0.3), opacity: 0.8 },
      { transform: tr(dx, dy, 1.8), opacity: 0 },
    ], 900, { easing: 'ease-out' });
  }

  function ragFall(x, y) {
    const dir = chance(0.5) ? 1 : -1;
    const below = rows.find((r) => r.y > y + 4);
    const fall = clamp((below ? below.y : y + 200) - y, 40, 600);
    bit('clawd-rag', x, y, [
      { transform: tr(0, 0, 1, 0), opacity: 1 },
      { transform: tr(dir * 20, fall * 0.45, 1, dir * 90), opacity: 1, offset: 0.5 },
      { transform: tr(dir * 34, fall, 1, dir * 170), opacity: 1, offset: 0.85 },
      { transform: tr(dir * 36, fall, 1, dir * 180), opacity: 0 },
    ], 900 + fall * 1.2, { easing: 'cubic-bezier(.35,.1,.7,.9)' });
  }

  // 擦过的地方：碑面里亮一块，慢慢退掉
  function gleam(g, x, y, w, h) {
    if (reduced() || !g.face.isConnected) return;
    if (g.face.querySelectorAll('.clawd-gleam').length > 14) return;
    const el = document.createElement('i');
    el.className = 'clawd-gleam';
    el.style.left = (x - g.L - w / 2).toFixed(1) + 'px';
    el.style.top = (y - g.T - h / 2).toFixed(1) + 'px';
    el.style.width = w + 'px';
    el.style.height = h + 'px';
    g.face.appendChild(el);
    const done = () => el.remove();
    if (el.animate) {
      const a = el.animate([{ opacity: 0 }, { opacity: 1, offset: 0.12 }, { opacity: 0.75, offset: 0.5 }, { opacity: 0 }], { duration: 3400, easing: 'ease-out' });
      a.onfinish = done;
      a.oncancel = done;
    }
    setTimeout(done, 3800);
  }

  // 擦完：一道光从碑面扫过去，冒几颗星
  function shine(g) {
    if (reduced() || !g.li.isConnected) return;
    g.li.classList.remove('clawd-shine');
    void g.li.offsetWidth;
    g.li.classList.add('clawd-shine');
    setTimeout(() => g.li.classList.remove('clawd-shine'), 1700);
    for (let i = 0; i < 4; i++) {
      sparkle(g.L + g.W * rand(0.15, 0.85), g.T + g.H * rand(0.1, 0.72), 200 + i * 190, rand(0.7, 1.15));
    }
  }

  /* ---------- 动作队列 ---------- */

  // 动作：start() 可选（返回 false 表示整串做不下去了，'skip' 表示只跳过这一个），
  // tick(dt, t) 每帧往 P 里写姿势，返回 true 表示做完。
  let A = null;
  const Q = [];

  function play(list) {
    abortActions(false);
    Q.push(...list);
  }

  function abortActions(dropRag) {
    if (A && A.end) A.end();
    A = null;
    Q.length = 0;
    c.sleeping = false;
    if (c.jet) {
      // 喷气背包飞到一半被打断（被拎走 / 又翻走了）：噗一下收掉
      c.jet = false;
      const bc = bodyCenter();
      puff(bc.x, bc.y - 3 * S, 3, 10);
    }
    if (dropRag && c.rag) {
      const bc = bodyCenter();
      ragFall(bc.x + (c.rag === 'hold' ? 7 * S : 0), bc.y - (c.rag === 'chute' ? 12 * S : 0));
      c.rag = null;
    }
  }

  function runActions(dt) {
    for (let guard = 0; guard < 8; guard++) {
      if (!A) {
        if (!Q.length) Q.push(...decide());
        A = Q.shift() || null;
        if (!A) return;
        A.t = 0;
        const ok = A.start ? A.start() : true;
        if (ok === 'skip') {
          A = null;
          continue;
        }
        if (ok === false) {
          A = null;
          Q.length = 0;
          if (!c.on || c.on.kind !== 'floor') Q.push(fall());
          continue;
        }
      }
      A.t += dt;
      if (!A.tick(dt, A.t)) return;
      if (A.end) A.end();
      A = null;
      dt = 0;
    }
  }

  /* ---------- 基本动作 ---------- */

  function idle(dur) {
    return { name: 'idle', tick: (dt, t) => t >= dur };
  }

  function walkTo(tx, o) {
    o = o || {};
    let target = 0;
    return {
      name: o.run ? 'run' : 'walk',
      start() {
        if (!c.on || c.on.kind !== 'floor') return false;
        target = typeof tx === 'function' ? tx() : tx;
        const at = nearestRow(c.y, 8);
        if (at >= 0) target = clamp(target, ...span(rows[at]));
        c.back = false;
        return true;
      },
      tick(dt) {
        const d = target - c.x;
        if (Math.abs(d) < 1) {
          c.x = target;
          return true;
        }
        const dir = Math.sign(d);
        c.face = dir;
        const sp = (o.run ? 46 : 17) * S;
        c.x += dir * Math.min(Math.abs(d), sp * dt);
        c.phase += dt * (o.run ? 24 : 11);
        walkPose(dir, o.run);
        if (o.run && chance(dt * 5)) dust(c.x - dir * 4 * S, c.y - 2, 1, 6, 4);
        return false;
      },
    };
  }

  // 跳：落点由 to() 给（脚底），apex 是比起点、落点里高的那个再高多少 px
  function leap(to, o) {
    o = o || {};
    const crouch = o.crouch == null ? 0.13 : o.crouch;
    let x0 = 0, y0 = 0, x1 = 0, y1 = 0, vx = 0, vy0 = 0, T = 1;
    let launched = false;
    let apexDone = false;
    return {
      name: o.name || 'leap',
      start() {
        const d = to();
        if (!d) return false;
        x0 = c.x;
        y0 = c.y;
        x1 = d.x;
        y1 = d.y;
        const yA = Math.min(y0, y1) - (o.apex || 3 * S);
        vy0 = -Math.sqrt(2 * G * (y0 - yA));
        T = -vy0 / G + Math.sqrt(2 * Math.max(0, y1 - yA) / G);
        vx = (x1 - x0) / T;
        if (Math.abs(x1 - x0) > 2) c.face = Math.sign(x1 - x0);
        return true;
      },
      tick(dt, t) {
        P.breathe = false;
        if (o.back) P.back = true;
        if (t < crouch) {
          const q = Math.sin((t / crouch) * Math.PI * 0.5);
          P.sy = 1 - 0.22 * q;
          P.sx = 1 + 0.16 * q;
          P.armL = P.armR = -0.3 * q;
          if (o.eyes) P.eyes = o.eyes;
          return false;
        }
        const tau = t - crouch;
        if (!launched) {
          launched = true;
          c.sq = -0.28;
          c.on = null;
          if (o.launch) o.launch();
        }
        if (tau >= T) {
          c.x = x1;
          c.y = y1;
          c.on = o.landOn ? o.landOn() : { kind: 'floor' };
          c.sq = o.soft ? 0.14 : 0.26;
          if (!o.soft) puff(c.x, c.y - 2, 2, 12);
          if (o.land) o.land();
          if (o.flip) c.rot = 0;
          return true;
        }
        c.x = x0 + vx * tau;
        c.y = y0 + vy0 * tau + 0.5 * G * tau * tau;
        const up = vy0 + G * tau < 0;
        if (!apexDone && !up) {
          apexDone = true;
          if (o.apexFn) o.apexFn();
        }
        P.legs = [0.6, 0.6, 0.6, 0.6];
        P.armL = P.armR = up ? 1.3 : 0.8;
        P.eyes = o.eyes || (up ? 'wide' : 'open');
        if (o.flip) {
          P.rot = c.face * TAU * smooth(tau / T);
          P.rotHard = true;
          P.legs = [0.9, 0.9, 0.9, 0.9];
          P.eyes = 'happy';
        } else {
          P.rot = clamp(vx / 900, -0.3, 0.3);
        }
        if (o.air) o.air(tau / T, up);
        return false;
      },
    };
  }

  // 自由落体 / 被甩出去：按身体中心算，落到第一块接得住的地方（某排的地面，或者碑顶）
  function fly(o) {
    o = o || {};
    let bx = 0, by = 0;
    let vx = o.vx || 0;
    let vy = o.vy || 0;
    let spin = o.spin || 0;
    let air = 0;
    let bounced = false;
    let prevFeet = 0;
    return {
      name: 'fly',
      start() {
        const bc = bodyCenter();
        bx = bc.x;
        by = bc.y;
        c.on = null;
        c.back = false;
        prevFeet = by + 5 * S;
        return true;
      },
      tick(dt) {
        air += dt;
        vy += G * dt;
        vx *= Math.exp(-0.3 * dt);
        spin *= Math.exp(-0.5 * dt);
        bx += vx * dt;
        by += vy * dt;
        c.rot += spin * dt;
        if (o.walls) {
          const v = view();
          const m = 6.5 * S;
          let bonk = 0;
          if (bx < v.left + m && vx < 0) {
            bx = v.left + m;
            bonk = -1;
          } else if (bx > v.right - m && vx > 0) {
            bx = v.right - m;
            bonk = 1;
          }
          if (bonk) {
            // 撞到屏幕边：拍扁一下，弹回来
            vx = -vx * 0.45;
            spin = -spin * 0.5 + vx * 0.004;
            c.sqx = clamp(Math.abs(vx) / 1400, 0.15, 0.4);
            sparkle(bx + bonk * 6 * S, by, 0, 0.8);
            say('!', 0.4);
          }
        }
        const feet = by + 5 * S;
        if (vy > 0) {
          const land = findLanding(bx, prevFeet, feet, o.noArch);
          if (land) {
            if (o.thrown && vy > 1500 && !bounced) {
              // 摔得太重：先弹一下
              bounced = true;
              by = land.y - 5 * S;
              vy = -vy * 0.24;
              vx *= 0.6;
              c.sq = 0.45;
              puff(bx, land.y - 2, 4, 18);
              dust(bx, land.y - 4, 4, 18, 8);
              prevFeet = by + 5 * S;
              c.x = bx;
              c.y = land.y;
              return false;
            }
            const slope = land.kind === 'top' ? archSlope(land.g, bx) : 0;
            c.wob = clamp(wrap(c.rot - slope), -0.7, 0.7) * 0.7;
            c.rot = slope;
            c.x = bx;
            c.y = land.y;
            c.on = land.kind === 'top' ? { kind: 'top', g: land.g, slope } : { kind: 'floor' };
            c.sq = clamp(vy / 2600, 0.12, 0.5);
            puff(c.x, c.y - 2, vy > 900 ? 4 : 2, 14);
            if (vy > 900) dust(c.x, c.y - 4, 3, 16, 6);
            const info = { vy, air, spin: Math.abs(spin), top: land.kind === 'top' };
            const then = o.onLand ? o.onLand(info) : o.thrown ? thrownLanding(info) : softLanding(info);
            if (then && then.length) Q.unshift(...then);
            return true;
          }
        }
        prevFeet = feet;
        // 掉到最后一排下面去了（被拎到页脚松手）：没地方接，等掉出屏幕就背喷气背包从窗口底下飞回来
        const last = rows[rows.length - 1];
        if (!last || (feet > last.y + 40 && by > view().bot + 300)) {
          const row = entryRow('bottom');
          if (row) Q.unshift(...entryScript(row, 'bottom', true));
          else goAway();
          return true;
        }
        c.x = bx - Math.sin(c.rot) * 5 * S;
        c.y = by + Math.cos(c.rot) * 5 * S;
        P.rot = c.rot;
        P.rotHard = true;
        P.breathe = false;
        P.track = false;
        if (o.pose) {
          o.pose(air);
        } else {
          const t = air;
          P.armL = 1.4 + Math.sin(t * 23) * 0.7;
          P.armR = 1.4 + Math.sin(t * 23 + 2) * 0.7;
          for (let i = 0; i < 4; i++) P.legs[i] = 0.5 + 0.5 * Math.sin(t * 25 + i * 1.6);
          P.legLen = 2.4;
          P.eyes = o.thrown && Math.abs(spin) > 4 ? 'squeeze' : 'wide';
        }
        return false;
      },
    };
  }

  function findLanding(x, y0, y1, noArch) {
    let best = null;
    for (const r of rows) {
      if (r !== rows[rows.length - 1] && !under(r, x)) continue;
      if (r.y >= y0 - 0.5 && r.y <= y1 && (!best || r.y < best.y)) best = { y: r.y, kind: 'floor' };
      if (noArch) continue;
      for (const g of r.stones) {
        if (Math.abs(x - g.cx) > g.W * 0.32) continue;
        const ya = archY(g, x);
        if (ya != null && ya >= y0 - 0.5 && ya <= y1 && (!best || ya < best.y)) best = { y: ya, kind: 'top', g };
      }
    }
    return best;
  }

  function fall() {
    return fly({});
  }

  function softLanding() {
    return [shakeOff(0.35), idle(0.4)];
  }

  // 被甩出去落地：摔重了先晕一会儿，然后瞪你、跺脚、扭头走
  function thrownLanding(info) {
    c.grumpy += 1;
    const hard = info.vy > 1250 || info.air > 0.9 || info.spin > 9;
    const list = [];
    if (hard) list.push(dizzy(1.7), shakeOff(0.5));
    else list.push(shakeOff(0.45));
    list.push(glare(hard ? 1.1 : 0.85));
    // 落在碑顶上：瞪完就跳下来（decide 里管），不在碑顶上扭头跑
    if (!info.top && (hard || c.grumpy > 1)) list.push(...hmph());
    else list.push(idle(0.6));
    return list;
  }

  function turn(toBack, dur) {
    dur = dur || 0.24;
    return {
      name: 'turn',
      start: () => (c.back === toBack ? 'skip' : true),
      tick(dt, t) {
        const q = clamp(t / dur, 0, 1);
        P.sx = 1 - 0.16 * bell(q);
        P.track = false;
        P.lookHard = true;
        P.lookY = 0;
        if (toBack) {
          P.back = q > 0.55;
          P.lookX = q * 2.2 * c.face;
        } else {
          P.back = q < 0.45;
          P.lookX = (1 - q) * -2.2 * c.face;
        }
        if (q >= 1) {
          c.back = toBack;
          return true;
        }
        return false;
      },
    };
  }

  function lookUp(dur) {
    let asked = false;
    return {
      name: 'lookUp',
      tick(dt, t) {
        P.lookX = 0;
        P.lookY = -1.3;
        P.track = false;
        if (!asked && t > dur * 0.35) {
          asked = true;
          say('?', 0.6);
        }
        return t >= dur;
      },
    };
  }

  function lookAround(dur) {
    return {
      name: 'lookAround',
      tick(dt, t) {
        const q = t / dur;
        P.lookX = q < 0.35 ? -1.2 : q < 0.7 ? 1.2 : 0;
        P.lookY = -0.2;
        P.track = false;
        P.rot = P.lookX * 0.04;
        return t >= dur;
      },
    };
  }

  function stretch(dur) {
    return {
      name: 'stretch',
      tick(dt, t) {
        const q = bell(t / dur);
        P.armL = P.armR = 2.3 * q;
        P.sy = 1 + 0.18 * q;
        P.sx = 1 - 0.08 * q;
        if (q > 0.4) P.eyes = 'closed';
        P.breathe = false;
        if (t >= dur) {
          c.sq = 0.12;
          return true;
        }
        return false;
      },
    };
  }

  function sitFor(dur) {
    return {
      name: 'sit',
      tick(dt, t) {
        const q = Math.min(smooth(t / 0.3), smooth((dur - t) / 0.3));
        P.sit = q;
        P.legs = [0, 0, 0, 0];
        if (t > dur * 0.5 && t < dur * 0.62) P.eyes = 'tired';
        if (t >= dur) {
          c.sq = -0.12;
          return true;
        }
        return false;
      },
    };
  }

  function tapFoot(dur) {
    return {
      name: 'tap',
      tick(dt, t) {
        const k = Math.max(0, Math.sin(t * 11));
        P.legs[3] = k;
        P.lookX = 0.9;
        P.lookY = 0.4;
        P.eyes = 'tired';
        if (k < 0.05 && chance(dt * 4)) puff(c.x + 4.5 * S, c.y - 1, 1, 6);
        return t >= dur;
      },
    };
  }

  function wave(dur) {
    let side = 1;
    return {
      name: 'wave',
      start() {
        const p = pointerDoc();
        side = p ? (p.x < c.x ? -1 : 1) : chance(0.5) ? -1 : 1;
        c.waveAt = clock;
        return true;
      },
      tick(dt, t) {
        const w = 1.9 + Math.sin(t * 15) * 0.45;
        if (side < 0) P.armL = w;
        else P.armR = w;
        P.eyes = 'happy';
        P.rot = side * 0.05;
        return t >= dur;
      },
    };
  }

  function cheer(dur) {
    return {
      name: 'cheer',
      start() {
        say('note', dur);
        return true;
      },
      tick(dt, t) {
        const s = Math.abs(Math.sin(t * 9));
        P.armL = P.armR = 1 + s * 1.2;
        P.dy = -s * 1.2;
        P.eyes = 'happy';
        return t >= dur;
      },
    };
  }

  function startle() {
    return leap(() => ({ x: c.x, y: c.y }), {
      name: 'startle',
      apex: 3 * S,
      crouch: 0.04,
      eyes: 'wide',
      launch: () => say('!', 0.7),
    });
  }

  function lookAtPointer(dur) {
    return {
      name: 'lookAt',
      start() {
        say('?', Math.min(dur, 0.9));
        return true;
      },
      tick(dt, t) {
        P.eyes = 'wide';
        return t >= dur;
      },
    };
  }

  function shakeOff(dur) {
    return {
      name: 'shake',
      start() {
        dust(c.x - 5 * S, c.y - 5 * S, 2, 14, 16);
        dust(c.x + 5 * S, c.y - 5 * S, 2, 14, 16);
        return true;
      },
      tick(dt, t) {
        const q = 1 - t / dur;
        P.rot += Math.sin(t * 44) * 0.14 * q;
        P.eyes = 'closed';
        P.breathe = false;
        return t >= dur;
      },
    };
  }

  function dizzy(dur) {
    return {
      name: 'dizzy',
      start() {
        say('stars', dur);
        return true;
      },
      tick(dt, t) {
        const q = 1 - (t / dur) * 0.5;
        P.rot += Math.sin(t * 4.6) * 0.16 * q;
        P.dx = Math.sin(t * 4.6 + 1) * 0.5 * q;
        P.sit = 0.35;
        P.eyes = 'dizzy';
        P.armL = P.armR = -0.35;
        P.track = false;
        P.breathe = false;
        return t >= dur;
      },
    };
  }

  function ptrSide() {
    const p = pointerDoc();
    if (p) return p.x < c.x ? -1 : 1;
    return c.lastGrabX != null ? (c.lastGrabX < c.x ? -1 : 1) : c.face;
  }

  // 瞪人：盯着鼠标，冒个青筋，跺一脚
  function glare(dur) {
    let side = 1;
    let stomped = false;
    return {
      name: 'glare',
      start() {
        side = ptrSide();
        c.back = false;
        say('anger', dur);
        return true;
      },
      tick(dt, t) {
        P.eyes = 'annoyed';
        P.lookX = side * 1;
        P.lookY = -0.2;
        P.track = false;
        P.rot = side * 0.06;
        const s0 = dur * 0.35;
        if (t > s0 && t < s0 + 0.16) P.legs[side < 0 ? 0 : 3] = bell((t - s0) / 0.16);
        if (!stomped && t >= s0 + 0.16) {
          stomped = true;
          c.sq = 0.2;
          puff(c.x + side * 4.5 * S, c.y - 1, 2, 10);
        }
        return t >= dur;
      },
    };
  }

  // 哼：把头扭开，然后快步走远
  function hmph() {
    let side = 1;
    const turnAway = {
      name: 'hmph',
      start() {
        side = ptrSide();
        breath(c.x - side * 7 * S, c.y - 7 * S, -side * 18, -6);
        return true;
      },
      tick(dt, t) {
        P.lookX = -side * 1.2;
        P.lookY = -0.6;
        P.eyes = t < 0.25 ? 'annoyed' : 'closed';
        P.rot = -side * 0.1;
        P.track = false;
        return t >= 0.65;
      },
    };
    const away = walkTo(() => clamp(c.x - side * rand(160, 280), wallL + 5 * S, wallR - 5 * S), { run: true });
    return [turnAway, away, idle(rand(0.8, 1.6))];
  }

  function snapBack() {
    return {
      name: 'snapBack',
      start() {
        c.sq = 0.32;
        c.wobv += 6 * (chance(0.5) ? 1 : -1);
        return true;
      },
      tick(dt, t) {
        P.eyes = t < 0.25 ? 'squeeze' : 'annoyed';
        P.armL = P.armR = -0.2;
        return t >= 0.5;
      },
    };
  }

  /* ---------- 擦碑 ---------- */

  function ragOut() {
    return {
      name: 'ragOut',
      tick(dt, t) {
        const q = t / 0.55;
        P.armR = q < 0.5 ? q * 2.8 : 1.4 - (q - 0.5) * 2;
        if (q > 0.45) {
          P.rag = 'hold';
          P.ragSide = 1;
        }
        if (t >= 0.55) {
          c.rag = 'hold';
          const bc = bodyCenter();
          puff(bc.x + 7 * S, bc.y - 2 * S, 2, 8);
          return true;
        }
        return false;
      },
    };
  }

  function ragAway() {
    return {
      name: 'ragAway',
      tick(dt, t) {
        P.armR = bell(t / 0.45) * 1.2;
        if (t >= 0.45) {
          if (c.rag) {
            const bc = bodyCenter();
            puff(bc.x + 7 * S, bc.y - 2 * S, 2, 8);
          }
          c.rag = null;
          return true;
        }
        return false;
      },
    };
  }

  // 对着碑哈一口气
  function huff() {
    let blown = false;
    return {
      name: 'huff',
      tick(dt, t) {
        if (t < 0.45) {
          const q = smooth(t / 0.45);
          P.sy = 1 + 0.1 * q;
          P.sx = 1 - 0.05 * q;
        } else {
          const q = bell((t - 0.45) / 0.35);
          P.sy = 1 - 0.08 * q;
          P.sx = 1 + 0.05 * q;
          if (!blown) {
            blown = true;
            const bc = bodyCenter();
            breath(bc.x, bc.y - 5 * S, 0, -38);
            breath(bc.x + 6, bc.y - 6 * S, 4, -30);
          }
        }
        P.breathe = false;
        return t >= 0.8;
      },
    };
  }

  // 站在碑脚擦下面一截
  function rubLow(g, dur) {
    let nextG = 0;
    let nextD = 0;
    return {
      name: 'rubLow',
      start: () => (refresh(g) ? true : false),
      tick(dt, t) {
        rubPose(t, 1, 14);
        P.back = true;
        if (t >= nextG) {
          nextG = t + 0.3;
          gleam(g, c.x + rand(-34, 34), g.bT - rand(12, 70), rand(60, 90), rand(34, 50));
        }
        if (t >= nextD) {
          nextD = t + 0.14;
          dust(c.x + rand(3, 9) * S, c.y - rand(4, 8) * S, 1, 10, 26);
        }
        return t >= dur;
      },
    };
  }

  // 跳起来擦一下：跳到最高处那一下扫出一道亮痕
  function hopWipe(g, frac) {
    return leap(() => ({ x: c.x, y: c.y }), {
      name: 'hopWipe',
      apex: Math.max(4 * S, frac * (g.floor - g.T)),
      back: true,
      crouch: 0.15,
      apexFn() {
        const bc = bodyCenter();
        gleam(g, c.x, bc.y, g.W * 0.62, 30);
        dust(c.x + rand(-30, 30), bc.y, 3, 18, 40);
      },
      air(q, up) {
        P.back = true;
        P.rag = 'hold';
        P.ragSide = 1;
        // 扫：拿抹布的手从一边甩到另一边
        P.armR = 1.6;
        P.armRx = Math.cos(q * Math.PI) * 2.2 - 1;
        P.armL = up ? 1 : 0.6;
      },
    });
  }

  // 沿着碑的轮廓爬：碑座侧面 → 碑座顶 → 碑身侧面 → 碑顶的弧，一直到碑顶正中
  function climbPath(g, side) {
    const pts = [];
    const r = g.ry;
    const a = g.W / 2;
    const yc = g.T + r;
    const n = 14;
    if (side < 0) {
      pts.push([g.bL, g.floor], [g.bL, g.bT], [g.L, g.bT], [g.L, yc]);
      for (let i = 1; i <= n; i++) {
        const ph = Math.PI - (i / n) * (Math.PI / 2);
        pts.push([g.cx + a * Math.cos(ph), yc - r * Math.sin(ph)]);
      }
    } else {
      pts.push([g.bR, g.floor], [g.bR, g.bT], [g.R, g.bT], [g.R, yc]);
      for (let i = 1; i <= n; i++) {
        const ph = (i / n) * (Math.PI / 2);
        pts.push([g.cx + a * Math.cos(ph), yc - r * Math.sin(ph)]);
      }
    }
    const lens = [0];
    for (let i = 1; i < pts.length; i++) {
      lens.push(lens[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]));
    }
    return { pts, lens, total: lens[lens.length - 1] };
  }

  function climb(g, side) {
    let path = null;
    let s = 0;
    let seg = 0;
    return {
      name: 'climb',
      start() {
        if (!refresh(g)) return false;
        path = climbPath(g, side);
        c.on = { kind: 'wall', g };
        c.back = false;
        return true;
      },
      tick(dt) {
        s += 34 * S * dt;
        if (s >= path.total) {
          c.x = g.cx;
          c.y = g.T;
          c.on = { kind: 'top', g, slope: 0 };
          return true;
        }
        while (seg < path.lens.length - 2 && path.lens[seg + 1] <= s) seg += 1;
        const [xa, ya] = path.pts[seg];
        const [xb, yb] = path.pts[seg + 1];
        const len = path.lens[seg + 1] - path.lens[seg] || 1;
        const f = (s - path.lens[seg]) / len;
        c.x = lerp(xa, xb, f);
        c.y = lerp(ya, yb, f);
        const tx = (xb - xa) / len;
        const ty = (yb - ya) / len;
        const nx = side < 0 ? ty : -ty;
        const ny = side < 0 ? -tx : tx;
        P.rot = Math.atan2(nx, -ny);
        c.phase += dt * 18;
        walkPose(1, false);
        P.rot = Math.atan2(nx, -ny);
        // 眼睛看着往哪爬（换算到它自己的方向）
        const rx = Math.cos(c.rot);
        const rY = Math.sin(c.rot);
        P.lookX = tx * rx + ty * rY >= 0 ? 0.9 : -0.9;
        P.shadow = false;
        P.track = false;
        return false;
      },
    };
  }

  // 站在碑顶擦碑顶
  function topRub(g, dur) {
    let nextG = 0;
    let nextD = 0;
    return {
      name: 'topRub',
      start: () => (refresh(g) ? true : false),
      tick(dt, t) {
        c.x = g.cx;
        c.y = g.T;
        c.on = { kind: 'top', g, slope: 0 };
        rubPose(t, 1, 12);
        P.armR -= 0.6;
        P.lookY = 1;
        P.lookX = Math.sin(t * 3) * 0.5;
        P.track = false;
        P.shadow = false;
        P.dx = Math.sin(t * 5) * 1.2;
        if (t >= nextG) {
          nextG = t + 0.35;
          gleam(g, g.cx + rand(-0.25, 0.25) * g.W, g.T + rand(8, 36), rand(60, 90), 34);
        }
        if (t >= nextD) {
          nextD = t + 0.18;
          const sd = chance(0.5) ? -1 : 1;
          dust(g.cx + sd * rand(10, 40), g.T + 4, 2, 26, 40);
        }
        return t >= dur;
      },
    };
  }

  // 倒挂在碑顶，身子抻长了擦上半截
  function hangWipe(g, dur) {
    const flip = 0.45;
    let nextG = 0;
    let nextD = 0;
    let dir = 1;
    return {
      name: 'hang',
      start() {
        if (!refresh(g)) return false;
        dir = chance(0.5) ? 1 : -1;
        return true;
      },
      tick(dt, t) {
        c.x = g.cx;
        P.rotHard = true;
        P.shadow = false;
        P.track = false;
        P.breathe = false;
        if (t < flip) {
          // 往前一翻，脚勾住碑顶
          const q = smooth(t / flip);
          c.y = g.T + q * 0.6 * S;
          P.rot = dir * Math.PI * q;
          P.legs = [0, 0, 0, 0];
          P.eyes = 'wide';
          P.armL = P.armR = 1;
          return false;
        }
        c.on = { kind: 'hang', g };
        c.back = true;
        const h = t - flip;
        P.back = true;
        P.rot = Math.PI + Math.sin(h * 2.6) * 0.2;
        // 身子一下一下往下抻
        const reach = 0.5 - 0.5 * Math.cos(h * 2.3);
        P.sy = 1 + 1.05 * reach;
        P.sx = 1 - 0.15 * reach;
        P.legLen = 2;
        P.armL = 0.6 + Math.sin(h * 13) * 0.6;
        P.armR = 0.6 + Math.sin(h * 13 + Math.PI) * 0.6;
        P.armLx = Math.cos(h * 13) * 0.6;
        P.armRx = Math.cos(h * 13 + Math.PI) * 0.6;
        P.rag = 'hold';
        P.ragSide = Math.sin(h * 2) > 0 ? 1 : -1;
        const tipY = c.y + 10 * S * P.sy * 0.8;
        if (h >= nextG) {
          nextG = h + 0.28;
          gleam(g, g.cx + rand(-0.3, 0.3) * g.W, tipY + rand(-24, 10), rand(70, 100), rand(40, 56));
        }
        if (h >= nextD) {
          nextD = h + 0.16;
          dust(g.cx + rand(-30, 30), tipY, 1, 12, 60);
        }
        return t >= dur;
      },
    };
  }

  // 从倒挂的样子松手，翻个跟头落到碑脚
  function dropFlip(g) {
    let inner = null;
    return {
      name: 'dropFlip',
      start() {
        if (!refresh(g)) return false;
        c.rot = Math.PI;
        const bc = bodyCenter();
        const vy = -160;
        const h = Math.max(10, g.floor - 5 * S - bc.y);
        const T = (-vy + Math.sqrt(vy * vy + 2 * G * h)) / G;
        const dir = chance(0.5) ? 1 : -1;
        inner = fly({
          vx: dir * rand(10, 40),
          vy,
          spin: (dir * Math.PI) / T,
          noArch: true,
          onLand: () => [],
          pose(t) {
            P.legs = [0.9, 0.9, 0.9, 0.9];
            P.armL = P.armR = 1.6;
            P.eyes = t < 0.12 ? 'wide' : 'happy';
          },
        });
        inner.t = 0;
        inner.start();
        c.back = false;
        return true;
      },
      tick(dt) {
        if (!inner.tick(dt)) {
          P.rag = c.rag;
          P.ragSide = 1;
          return false;
        }
        c.rot = 0;
        c.wob = 0;
        c.sq = 0.32;
        return true;
      },
    };
  }

  // 退后看一眼：碑亮了，高兴得蹦两下
  function admire(g) {
    let done = false;
    return {
      name: 'admire',
      tick(dt, t) {
        if (!done) {
          done = true;
          if (refresh(g)) shine(g);
        }
        P.back = true;
        const s = Math.abs(Math.sin(t * 9));
        P.dy = t < 0.7 ? -s * 1.2 : 0;
        P.armL = P.armR = t < 0.7 ? 0.8 + s : 0.3;
        return t >= 1.1;
      },
    };
  }

  // 对着碑鞠一躬
  function bow(dur) {
    return {
      name: 'bow',
      tick(dt, t) {
        const q = smooth(Math.min(t / 0.3, (dur - t) / 0.35));
        P.back = true;
        P.dy = q * 1.5;
        P.sy = 1 - q * 0.1;
        P.armL = P.armR = -0.3 * q;
        P.armLx = q * 0.8;
        P.armRx = -q * 0.8;
        P.breathe = false;
        return t >= dur;
      },
    };
  }

  function pleased(dur) {
    return {
      name: 'pleased',
      tick(dt, t) {
        P.eyes = 'happy';
        P.dy = -bell(t / 0.35) * 0.8;
        P.lookY = 0;
        P.lookX = 0;
        return t >= dur;
      },
    };
  }

  function markWiped(g) {
    return {
      name: 'mark',
      tick() {
        c.wipedAt = clock;
        wiped.set(g.id, clock);
        return true;
      },
    };
  }

  function dropRow(row) {
    return [
      turn(false),
      leap(() => ({ x: clamp(c.x + c.face * rand(20, 50), wallL + 5 * S, wallR - 5 * S), y: row.y }), { name: 'hopDown', apex: 4 * S }),
    ];
  }

  function climbUpRow(cur, upper) {
    let g0 = null;
    let bd = Infinity;
    for (const g of cur.stones) {
      const d = Math.abs(g.cx - c.x);
      if (d < bd) {
        bd = d;
        g0 = g;
      }
    }
    if (!g0) return null;
    const side = c.x < g0.cx ? -1 : 1;
    return [
      walkTo(() => (side < 0 ? g0.bL : g0.bR)),
      climb(g0, side),
      lookUp(0.5),
      leap(() => ({ x: g0.cx + rand(-0.15, 0.15) * g0.W, y: upper.y }), { name: 'hopUp', apex: 3 * S }),
    ];
  }

  function wipeScript(g, di) {
    const ci = nearestRow(c.y, 4);
    const list = [];
    wiped.set(g.id, clock);
    if (di === 1 && rows[ci + 1]) list.push(...dropRow(rows[ci + 1]));
    if (di === -1 && rows[ci - 1]) {
      const up = climbUpRow(rows[ci], rows[ci - 1]);
      if (!up) return [idle(1)];
      list.push(...up);
    }
    const side = chance(0.5) ? -1 : 1;
    list.push(
      walkTo(() => (refresh(g), g.cx + rand(-0.1, 0.1) * g.W)),
      lookUp(0.65),
      turn(true),
      ragOut(),
      huff(),
      rubLow(g, 1.6),
      hopWipe(g, 0.3),
      hopWipe(g, 0.5),
      turn(false),
      walkTo(() => (refresh(g), side < 0 ? g.bL : g.bR)),
      climb(g, side),
      topRub(g, 1.3),
      hangWipe(g, 2.8),
      dropFlip(g),
      turn(true, 0.2),
      admire(g),
      bow(1.3),
      ragAway(),
      turn(false),
      pleased(0.9),
      markWiped(g),
      idle(rand(0.8, 1.6)),
    );
    return list;
  }

  /* ---------- 睡觉 ---------- */

  function sleeping() {
    let nextZ = 0.8;
    return {
      name: 'sleep',
      start() {
        c.sleeping = true;
        c.wake = false;
        return true;
      },
      tick(dt, t) {
        P.sit = Math.min(1, t / 0.3);
        P.eyes = 'sleep';
        P.breathe = false;
        P.blink = false;
        P.track = false;
        P.sy = 1 + 0.045 * Math.sin(clock * 1.6);
        P.armL = P.armR = -0.25;
        if (t >= nextZ) {
          nextZ = t + 1.4;
          const bc = bodyCenter();
          zee(bc.x + 5 * S, bc.y - 5 * S);
        }
        if (c.wake && t > 0.5) {
          c.sleeping = false;
          c.wake = false;
          Q.unshift(wakeUp(), rubEyes(0.9), stretch(1.1), idle(0.6));
          return true;
        }
        return false;
      },
      end() {
        c.sleeping = false;
      },
    };
  }

  function yawn(dur) {
    let blown = false;
    return {
      name: 'yawn',
      tick(dt, t) {
        const q = bell(t / dur);
        P.sit = smooth(t / 0.35);
        P.armL = P.armR = 1.6 * q;
        P.sy = 1 + 0.12 * q;
        P.eyes = q > 0.3 ? 'closed' : 'tired';
        if (!blown && t > dur * 0.5) {
          blown = true;
          const bc = bodyCenter();
          breath(bc.x, bc.y - 4 * S, 6, -18);
        }
        return t >= dur;
      },
    };
  }

  function wakeUp() {
    return {
      name: 'wakeUp',
      start() {
        say('!', 0.6);
        c.sq = -0.2;
        return true;
      },
      tick(dt, t) {
        P.sit = 1 - smooth(t / 0.3);
        P.eyes = 'wide';
        return t >= 0.45;
      },
    };
  }

  function rubEyes(dur) {
    return {
      name: 'rubEyes',
      tick(dt, t) {
        P.armL = P.armR = 0.45 + Math.sin(t * 16) * 0.2;
        P.armLx = 1.4 + Math.cos(t * 16) * 0.4;
        P.armRx = -1.4 - Math.cos(t * 16) * 0.4;
        P.eyes = 'closed';
        return t >= dur;
      },
    };
  }

  function sleepScript() {
    // 找两块碑之间的空当坐下（靠着碑座）
    const ci = nearestRow(c.y, 4);
    let x = c.x;
    if (ci >= 0) {
      let bd = Infinity;
      const st = rows[ci].stones;
      for (let i = 0; i < st.length; i++) {
        const cands = [st[i].bL - 4 * S, st[i].bR + 4 * S];
        if (st[i + 1]) cands.push((st[i].bR + st[i + 1].bL) / 2);
        for (const cx of cands) {
          const d = Math.abs(cx - c.x);
          if (d < bd) {
            bd = d;
            x = cx;
          }
        }
      }
    }
    return [walkTo(x), yawn(1.6), sleeping()];
  }

  /* ---------- 进场：从窗口顶上撑着抹布当降落伞飘下来，或者背喷气背包从窗口底下飞上来 ---------- */

  function parachute(row, x) {
    let x0 = 0;
    let speed = 0;
    return {
      name: 'parachute',
      row,
      start() {
        const v = view();
        x0 = x;
        c.x = x;
        c.y = Math.max(v.top - 3 * S, row.y - 900);
        c.on = null;
        c.rag = 'chute';
        c.back = false;
        c.rot = 0;
        speed = 42 * S;
        return true;
      },
      tick(dt, t) {
        c.y += speed * dt;
        c.x = x0 + Math.sin(t * 1.25) * 5 * S;
        P.rot = Math.sin(t * 1.25 + 0.6) * 0.16;
        P.armL = P.armR = 2;
        P.rag = 'chute';
        P.legLen = 2.3;
        P.legs = [0, 0, 0, 0].map((_, i) => 0.25 + 0.25 * Math.sin(t * 3 + i));
        P.lookY = 0.9;
        P.lookX = Math.sin(t * 0.9) * 0.6;
        P.breathe = false;
        P.track = false;
        if (c.y >= row.y) {
          c.y = row.y;
          c.on = { kind: 'floor' };
          c.sq = 0.28;
          puff(c.x, c.y - 2, 3, 14);
          return true;
        }
        return false;
      },
    };
  }

  function foldRag() {
    return {
      name: 'foldRag',
      tick(dt, t) {
        const q = smooth(t / 0.5);
        P.armL = P.armR = 2 * (1 - q);
        P.rag = q < 0.4 ? 'chute' : 'hold';
        P.ragSide = 1;
        if (t >= 0.5) {
          c.rag = null;
          const bc = bodyCenter();
          puff(bc.x + 7 * S, bc.y - 2 * S, 2, 8);
          return true;
        }
        return false;
      },
    };
  }

  // 喷气背包：瞬移到窗口底边下面，点火冲上来，冲过头一点再收着火慢慢落到那排地上
  function jetpack(row, x) {
    let x0 = 0;
    let y0 = 0;
    let apex = 0;
    let t1 = 0;
    let smokeT = 0;
    const t2 = 0.8;
    const smoke = (power) => {
      for (const side of [-1, 1]) {
        const nx = c.x + side * 7.85 * S;
        const ny = c.y + 2 * S;
        bit('clawd-puff', nx + rand(-2, 2), ny, [
          { transform: tr(0, 0, 0.45), opacity: 0.75 * power },
          { transform: tr(rand(-8, 8), rand(14, 30), rand(1.3, 2)), opacity: 0 },
        ], rand(420, 620), { easing: 'cubic-bezier(.2,.7,.3,1)' });
      }
    };
    return {
      name: 'jetpack',
      row,
      start() {
        const v = view();
        x0 = x;
        c.x = x;
        c.y = v.bot + 14 * S;
        c.on = null;
        c.rag = null;
        c.back = false;
        c.rot = 0;
        c.jet = true;
        y0 = c.y;
        apex = row.y - 14 * S;
        t1 = clamp(0.35 + Math.max(0, y0 - apex) / 650, 0.6, 1.5);
        return true;
      },
      tick(dt, t) {
        P.pack = true;
        P.breathe = false;
        P.track = false;
        P.lookHard = false;
        smokeT += dt;
        if (t < t1) {
          // 往上冲：越接近顶点越慢，身子被拉长，眼睛眯着
          const q = t / t1;
          c.y = lerp(y0, apex, 1 - Math.pow(1 - q, 3));
          c.x = x0 + Math.sin(t * 9) * 0.5 * S;
          P.flame = 1;
          P.rot = Math.sin(t * 6.5) * 0.05;
          P.sy = 1 + 0.12 * (1 - q);
          P.sx = 1 - 0.06 * (1 - q);
          P.legLen = 2.6;
          P.legs = [0, 0, 0, 0].map((_, i) => 0.2 + 0.15 * Math.sin(t * 14 + i * 1.7));
          P.armL = P.armR = 0.55;
          if (q < 0.55) {
            P.eyes = 'squeeze';
            P.blink = false;
          }
          P.lookX = 0;
          P.lookY = q < 0.55 ? -0.6 : 0.9;
          if (smokeT > 0.05) {
            smokeT = 0;
            smoke(1);
          }
          return false;
        }
        // 冲过头了：收小火，稳稳落下去
        const q = clamp((t - t1) / t2, 0, 1);
        c.y = lerp(apex, row.y, smooth(q));
        c.x = x0 + Math.sin(t * 3.2) * 0.8 * S * (1 - q);
        P.flame = 0.3 + 0.45 * q + 0.08 * Math.sin(t * 23);
        P.rot = Math.sin(t * 3.2 + 0.7) * 0.07 * (1 - q);
        P.legLen = 2.3;
        P.legs = [0, 0, 0, 0].map((_, i) => 0.12 * (1 - q) * (1 + Math.sin(t * 6 + i)));
        P.armL = P.armR = 0.9 - 0.4 * q;
        P.lookX = Math.sin(t * 2) * 0.4;
        P.lookY = 0.9;
        if (smokeT > 0.09) {
          smokeT = 0;
          smoke(0.6);
        }
        if (q >= 1) {
          c.y = row.y;
          c.on = { kind: 'floor' };
          c.sq = 0.22;
          puff(c.x - 7.85 * S, c.y - 2, 2, 12);
          puff(c.x + 7.85 * S, c.y - 2, 2, 12);
          dust(c.x, c.y - 3, 3, 16, 5);
          return true;
        }
        return false;
      },
    };
  }

  // 落地：熄火，罐口冒一股白气，伸手往背后一摸，背包「噗」地收起来
  function stowJet() {
    let hissed = false;
    return {
      name: 'stowJet',
      tick(dt, t) {
        const q = clamp(t / 0.75, 0, 1);
        P.flame = 0;
        P.breathe = false;
        if (!hissed) {
          hissed = true;
          for (const side of [-1, 1]) {
            bit('clawd-puff', c.x + side * 7.85 * S, c.y - 3 * S, [
              { transform: tr(0, 0, 0.5), opacity: 0.8 },
              { transform: tr(side * rand(6, 12), -rand(14, 24), 1.8), opacity: 0 },
            ], 650, { easing: 'cubic-bezier(.2,.7,.3,1)' });
          }
        }
        P.eyes = t < 0.4 ? 'happy' : 'open';
        P.armL = P.armR = 1.3 * bell(q);
        P.armLx = -0.7 * bell(q);
        P.armRx = 0.7 * bell(q);
        if (c.jet && t > 0.42) {
          c.jet = false;
          P.pack = false;
          const bc = bodyCenter();
          puff(bc.x, bc.y - 4 * S, 3, 12);
        }
        return t >= 0.75;
      },
    };
  }

  // 进场落哪一排（都挑离进场那条边最近的，路短）：从上面来落最上面那排，
  // 从下面来落最下面那排（离窗口底边留点距离，不然刚冒头就落地了）
  function entryRow(from) {
    const vr = visibleRows();
    if (!vr.length) return null;
    if (from !== 'bottom') return vr[0];
    const v = view();
    const room = Math.max(26 * S, (v.bot - v.top) * 0.18);
    for (let i = vr.length - 1; i >= 0; i--) if (vr[i].y < v.bot - room) return vr[i];
    return vr[0];
  }

  function entryScript(row, from, keepX) {
    const v = view();
    const lo = Math.max(wallL + 10 * S, v.left + 10 * S, row.L + 4 * S);
    const hi = Math.min(wallR - 10 * S, v.right - 10 * S, row.R - 4 * S);
    let x = hi > lo ? rand(lo, hi) : (row.L + row.R) / 2;
    // 被翻出窗口再回来：横着基本还在原来的地方，只是瞬移到窗口边上
    if (keepX && hi > lo && Number.isFinite(c.x)) x = clamp(c.x + rand(-30, 30), lo, hi);
    if (reduced()) {
      return [{
        name: 'appear',
        start() {
          c.x = x;
          c.y = row.y;
          c.on = { kind: 'floor' };
          c.rag = null;
          c.back = false;
          c.rot = 0;
          return true;
        },
        tick: () => true,
      }, idle(2)];
    }
    
    const left = Math.random() < .5;
    const edge = left ? Math.max(wallL, row.L) + 8 * S : Math.min(wallR, row.R) - 8 * S;
    return [{ name: 'appear', start() { c.x = edge; c.y = row.y; c.on = { kind: 'floor' }; c.rag = null; c.back = false; c.rot = 0; return true; }, tick: () => true },
      walkTo(edge + (left ? 1 : -1) * rand(20, 60)), lookAround(1.1), wave(1.2), idle(rand(0.8, 1.6))];
  }

  /* ---------- 接下来干什么 ---------- */

  function pickStone() {
    if (clock - c.wipedAt < 8) return null;
    const ci = nearestRow(c.y, 4);
    if (ci < 0) return null;
    const v = view();
    const cands = [];
    let sum = 0;
    for (const di of [0, 1, -1]) {
      const r = rows[ci + di];
      if (!r || r.y < v.top + 80 || r.y > v.bot - 6) continue;
      for (const g of r.stones) {
        if (g.T < v.top + 12) continue;                 // 碑顶得看得见（要爬上去）
        const last = wiped.get(g.id);
        if (last != null && clock - last < 300) continue;
        let w = 1 / (1 + Math.abs(g.cx - c.x) / 350);
        if (di) w *= 0.45;
        const m = app() && app().memo ? app().memo(g.id) : null;
        if (m && !(m.candles > 0)) w *= 1.7;           // 冷清的碑多去几趟
        cands.push([g, w, di]);
        sum += w;
      }
    }
    if (!cands.length) return null;
    let r = Math.random() * sum;
    for (const it of cands) {
      r -= it[1];
      if (r <= 0) return it;
    }
    return cands[cands.length - 1];
  }

  function wanderX() {
    const at = nearestRow(c.y, 8);
    const [lo, hi] = at >= 0 ? span(rows[at]) : [wallL + 6 * S, wallR - 6 * S];
    for (let i = 0; i < 6; i++) {
      const x = rand(lo, hi);
      if (Math.abs(x - c.x) > 60) return x;
    }
    return c.x - lo > hi - c.x ? lo : hi;
  }

  /* 换个地方：跳到看得见的另一段台面上 */
  function hopElsewhere() {
    const at = nearestRow(c.y, 8);
    const cands = visibleRows().filter((r) => r !== rows[at] && Math.abs(r.y - c.y) < 900);
    if (!cands.length) return null;
    const r = cands[Math.floor(Math.random() * cands.length)];
    const [lo, hi] = span(r);
    const x = clamp(c.x + rand(-260, 260), lo, hi);
    return [turn(false), leap(() => ({ x, y: r.y }), { name: 'hop', apex: 5 * S, flip: chance(0.2) }), idle(rand(0.4, 1.2))];
  }

  function decide() {
    if (!c.on) return [fall()];
    if (c.on.kind === 'top') {
      const g = c.on.g;
      return [
        lookAround(0.8),
        leap(() => ({ x: g.cx + rand(-0.35, 0.35) * g.W, y: g.floor }), { name: 'hopOff', apex: 4 * S, flip: chance(0.35) }),
        idle(0.5),
      ];
    }
    if (c.on.kind !== 'floor') return [fall()];
    if (reduced()) return [idle(5)];
    if (nearestRow(c.y, 8) < 0) {
      const v = view();
      const free = visibleRows().map((r) => { const [lo, hi] = span(r); const x = clamp(c.x, lo, hi); return { r, x, d: Math.abs(x - c.x) + Math.abs(r.y - c.y) }; }).sort((a, b) => a.d - b.d)[0];
      if (free) return [leap(() => ({ x: free.x, y: free.r.y }), { name: 'hop', apex: 5 * S }), idle(0.6)];
    }
    if (window.ClawdQuiet && window.ClawdQuiet()) return [sitFor(rand(3, 6))];
    if (performance.now() - c.lastInput > IDLE_SLEEP) return sleepScript();
    // 被扔到墙两边的空地上了：先走回墙前
    if (c.x < wallL - 10 || c.x > wallR + 10) return [walkTo(clamp(c.x, wallL + 10 * S, wallR - 10 * S)), idle(rand(0.5, 1.2))];
    const p = pointerDoc();
    if (p && clock - c.waveAt > 25 && Math.hypot(p.x - c.x, p.y - c.y) < 200 && chance(0.5)) return [wave(1.2), idle(0.8)];
    const pick = chance(0.55) ? pickStone() : null;
    if (pick) return wipeScript(pick[0], pick[2]);
    const r = Math.random();
    if (r < 0.24) return [walkTo(wanderX()), idle(rand(0.6, 1.8))];
    if (r < 0.54) return hopElsewhere() || [walkTo(wanderX()), idle(1)];
    if (r < 0.66) return [lookAround(rand(1.4, 2.2))];
    if (r < 0.76) return [stretch(1.3), idle(0.5)];
    if (r < 0.85) return [sitFor(rand(2.5, 5))];
    if (r < 0.93) return [tapFoot(1.4)];
    return [wave(1.2), idle(rand(0.8, 2))];
  }

  /* ---------- 拎它 ---------- */

  const mouse = { x: 0, y: 0, at: -1e9 };
  function pointerDoc() {
    if (performance.now() - mouse.at > 8000) return null;
    return { x: mouse.x + window.scrollX, y: mouse.y + window.scrollY };
  }

  const POP = () => 11 * S;    // 拽出去多远它才扒不住

  function grab(e) {
    abortActions(true);
    const p = { x: e.clientX + window.scrollX, y: e.clientY + window.scrollY };
    const bc = bodyCenter();
    // 抓的是它身上哪一点（换算到它自己的坐标，单位：格）
    const dx = p.x - bc.x;
    const dy = p.y - bc.y;
    const cr = Math.cos(-c.rot);
    const sr = Math.sin(-c.rot);
    let gx = (dx * cr - dy * sr) / S;
    let gy = (dx * sr + dy * cr) / S;
    if (Math.hypot(gx, gy) < 3) gy = -3;    // 抓在正中间：当作拎着头顶
    const gl = Math.hypot(gx, gy);
    if (gl > 7) {
      gx *= 7 / gl;
      gy *= 7 / gl;
    }
    c.held = {
      id: e.pointerId,
      cx: e.clientX,
      cy: e.clientY,
      t: 0,
      p0: p,
      gx,
      gy,
      moved: 0,
      phase: c.on && c.on.kind === 'floor' ? 'resist' : 'dangle',
    };
    c.back = false;
    c.lastGrabX = p.x;
    stage.classList.add('is-held');
    root.classList.add('clawd-dragging');
    say('!', 0.7);
    c.sq = 0.18;
    if (c.held.phase === 'dangle') startDangle();
    kickLoop();
  }

  function heldPtr() {
    const h = c.held;
    return { x: h.cx + window.scrollX, y: h.cy + window.scrollY };
  }

  function updateHeld(dt) {
    const h = c.held;
    h.t += dt;
    const p = heldPtr();
    h.moved = Math.max(h.moved, Math.hypot(p.x - h.p0.x, p.y - h.p0.y));
    P.breathe = false;
    P.blink = false;
    P.track = false;
    if (h.phase === 'resist') resist(dt, h, p);
    else dangle(dt, h, p);
  }

  // 刚被抓住：脚扒着地往回挣，身子被拽长，手乱挥，冒汗
  function resist(dt, h, p) {
    const dx = p.x - h.p0.x;
    const dy = p.y - h.p0.y;
    const d = Math.hypot(dx, dy);
    const k = clamp(d / POP(), 0, 1);
    const up = d > 0.5 ? -dy / d : 0;
    const side = d > 0.5 ? dx / d : 0;
    P.rot = side * k * 0.55 + Math.sin(h.t * 40) * 0.05 * (0.3 + k);
    P.sy = 1 + Math.max(0, up) * k * 0.55 - Math.max(0, -up) * k * 0.3;
    P.sx = 1 / Math.sqrt(P.sy);
    P.eyes = h.t < 0.15 ? 'wide' : 'squeeze';
    P.lookX = -side * 0.6;
    P.spread = 1;
    for (let i = 0; i < 4; i++) P.legDx[i] = Math.sin(h.t * 30 + i) * 0.15;
    P.armL = 0.6 + Math.sin(h.t * 24) * 0.9;
    P.armR = 0.6 - Math.sin(h.t * 24) * 0.9;
    // 侧着拽：脚底一点一点往那边蹭
    if (Math.abs(dx) > 4) {
      c.x += Math.sign(dx) * k * 7 * S * dt;
      if (chance(dt * 6)) dust(c.x - Math.sign(dx) * 4 * S, c.y - 2, 1, 8, 5);
    }
    if (h.t > 0.25 && h.t - (h.sweatAt || 0) > 0.55) {
      h.sweatAt = h.t;
      const bc = bodyCenter();
      const sd = chance(0.5) ? 1 : -1;
      sweat(bc.x + sd * 5 * S, bc.y - 4 * S, sd);
    }
    if (d > POP() || (h.t > 1.1 && d > POP() * 0.55)) pop(h);
  }

  // 被拔起来了
  function pop(h) {
    h.phase = 'dangle';
    puff(c.x, c.y - 2, 4, 16);
    dust(c.x, c.y - 2, 5, 18, 10);
    c.sq = -0.35;
    say('!', 0.6);
    startDangle();
  }

  function startDangle() {
    const h = c.held;
    const p = heldPtr();
    h.L = Math.max(3, Math.hypot(h.gx, h.gy)) * S;
    h.rest = Math.atan2(-h.gx, -h.gy);
    const bc = bodyCenter();
    h.a = Math.atan2(bc.x - p.x, bc.y - p.y);
    h.w = 0;
    h.pv = { x: 0, y: 0 };
    h.pp = { x: p.x, y: p.y };
    h.still = 0;
    h.kickAt = h.t + 2;
    h.from = bc;
    h.blendT = 0;
    c.on = null;
    if (c.sleeping) c.sleeping = false;
  }

  // 吊在手上：一个单摆，手动的时候还要减掉手的加速度；自己乱扭乱蹬
  function dangle(dt, h, p) {
    const idt = 1 / Math.max(dt, 1e-3);
    const vx = (p.x - h.pp.x) * idt;
    const vy = (p.y - h.pp.y) * idt;
    h.pp.x = p.x;
    h.pp.y = p.y;
    const k = 1 - Math.exp(-dt * 20);
    const nvx = lerp(h.pv.x, vx, k);
    const nvy = lerp(h.pv.y, vy, k);
    const ax = clamp((nvx - h.pv.x) * idt, -9000, 9000);
    const ay = clamp((nvy - h.pv.y) * idt, -9000, 9000);
    h.pv.x = nvx;
    h.pv.y = nvy;
    const speed = Math.hypot(nvx, nvy);
    if (speed < 60) h.still += dt;
    else {
      if (h.still > 1.6 && h.t - (h.reAt || 0) > 1) {
        h.reAt = h.t;
        say('!', 0.5);
      }
      h.still = 0;
    }
    const tired = smooth((h.still - 1.4) / 0.8);
    const fight = 1 - tired;
    let acc = (-ax * Math.cos(h.a) - (G - ay) * Math.sin(h.a)) / h.L - 2.2 * h.w;
    acc += fight * (Math.sin(h.t * 10.5) * 16 + Math.sin(h.t * 3.7) * 7);
    h.w = clamp(h.w + acc * dt, -30, 30);
    h.a = wrap(h.a + h.w * dt);   // 甩得太猛会整圈翻过去；角度只留一圈以内
    let cx = p.x + Math.sin(h.a) * h.L;
    let cy = p.y + Math.cos(h.a) * h.L;
    if (h.blendT < 0.12) {
      h.blendT += dt;
      const q = smooth(h.blendT / 0.12);
      cx = lerp(h.from.x, cx, q);
      cy = lerp(h.from.y, cy, q);
    }
    c.rot = h.rest - h.a + fight * Math.sin(h.t * 17) * 0.07;
    c.x = cx - Math.sin(c.rot) * 5 * S;
    c.y = cy + Math.cos(c.rot) * 5 * S;
    P.rot = c.rot;
    P.rotHard = true;
    P.legLen = 2.6 + tired * 0.3;
    if (fight > 0.05) {
      for (let i = 0; i < 4; i++) {
        P.legs[i] = fight * (0.5 + 0.5 * Math.sin(h.t * 26 + i * 1.7));
        P.legDx[i] = fight * Math.sin(h.t * 19 + i) * 0.35;
      }
      P.armL = fight * (0.5 + Math.sin(h.t * 21) * 1.1);
      P.armR = fight * (0.5 + Math.sin(h.t * 21 + 2) * 1.1);
      P.eyes = 'squeeze';
      if (h.t - (h.sweatAt || 0) > 0.42) {
        h.sweatAt = h.t;
        const sd = chance(0.5) ? 1 : -1;
        sweat(cx + sd * 5 * S, cy - 3 * S, sd);
      }
    } else {
      // 没劲了：耷拉着，隔一会儿蹬一下腿
      P.armL = P.armR = -0.35;
      P.eyes = 'tired';
      if (h.t > h.kickAt) h.kickAt = h.t + rand(1.6, 2.8);
      const left = h.kickAt - h.t;
      if (left < 0.25) {
        const q = bell((0.25 - left) / 0.25);
        P.legs = [q, 0, q, 0];
        P.eyes = 'squeeze';
      }
    }
  }

  function release() {
    const h = c.held;
    c.held = null;
    stage.classList.remove('is-held');
    root.classList.remove('clawd-dragging');
    try {
      hit.releasePointerCapture(h.id);
    } catch (_) {
      /* 已经释放了 */
    }
    if (h.phase === 'resist') {
      if (h.t < 0.35 && h.moved < 6) {
        pokeReaction();
        return;
      }
      // 没被拔起来：弹回原样，瞪你一眼
      play([snapBack(), shakeOff(0.35), glare(0.8), idle(0.6)]);
      return;
    }
    // 吊着的时候松手：按手甩的速度加上摆的速度飞出去
    let vx = h.pv.x + Math.cos(h.a) * h.w * h.L;
    let vy = h.pv.y - Math.sin(h.a) * h.w * h.L;
    const sp = Math.hypot(vx, vy);
    if (sp > 2600) {
      vx *= 2600 / sp;
      vy *= 2600 / sp;
    }
    play([fly({ vx, vy, spin: -h.w * 0.8 + vx * 0.002, thrown: true, walls: true })]);
  }

  function pokeReaction() {
    if (window.ClawdPoked) window.ClawdPoked();
    const now = clock;
    c.pokes = c.pokes.filter((t) => now - t < 4);
    c.pokes.push(now);
    if (c.pokes.length >= 3) {
      c.pokes = [];
      c.grumpy += 1;
      play([glare(0.9), ...hmph()]);
    } else {
      play([startle(), lookAtPointer(0.9), idle(0.6)]);
    }
  }

  hit.addEventListener('pointerdown', (e) => {
    if (!c.live || c.held || (e.pointerType === 'mouse' && e.button !== 0)) return;
    e.preventDefault();
    e.stopPropagation();
    try {
      hit.setPointerCapture(e.pointerId);
    } catch (_) {
      /* 合成的事件没法捕获，没关系 */
    }
    grab(e);
  });
  hit.addEventListener('contextmenu', (e) => e.preventDefault());
  hit.addEventListener('click', (e) => e.stopPropagation());

  const noteInput = () => {
    c.lastInput = performance.now();
    if (c.sleeping) c.wake = true;
  };
  window.addEventListener('pointermove', (e) => {
    if (e.pointerType === 'mouse' || e.pointerType === 'pen') {
      mouse.x = e.clientX;
      mouse.y = e.clientY;
      mouse.at = performance.now();
    }
    if (c.held && e.pointerId === c.held.id) {
      c.held.cx = e.clientX;
      c.held.cy = e.clientY;
    }
    noteInput();
  }, { passive: true });
  window.addEventListener('pointerup', (e) => {
    if (c.held && e.pointerId === c.held.id) release();
  });
  window.addEventListener('pointercancel', (e) => {
    if (c.held && e.pointerId === c.held.id) release();
  });
  window.addEventListener('pointerdown', noteInput, { passive: true });
  window.addEventListener('keydown', noteInput);
  window.addEventListener('scroll', noteInput, { passive: true });

  // 有人给碑点了蜡烛：它在旁边的话会跟着高兴一下
  document.addEventListener('memorial:sync', (e) => {
    const d = e.detail || {};
    if (!d.lightUp || !c.live || c.held || !c.on || c.on.kind !== 'floor' || reduced()) return;
    if (A && !['idle', 'walk', 'sit', 'tap', 'lookAround'].includes(A.name)) return;
    const ci = nearestRow(c.y, 4);
    if (ci < 0) return;
    const g = rows[ci].stones.find((s) => s.id === String(d.id));
    if (!g || Math.abs(g.cx - c.x) > 700) return;
    c.face = g.cx < c.x ? -1 : 1;
    play([cheer(1.2), idle(0.5)]);
  });

  /* ---------- 主循环 ---------- */

  function update(dt) {
    clock += dt;
    if (geoDirty || clock - geoAt > 2.5) {
      measure();
      validate();
    }
    if (!c.live) return;
    P = freshPose();
    if (c.held) updateHeld(dt);
    else runActions(dt);
    layers(dt);
    springs(dt);
    offscreen(dt);
  }

  // 碑重新排过：脚下的地还在不在
  function validate() {
    if (!c.live) return;
    if (!rows.length) {
      goAway();
      return;
    }
    if (c.held || (A && ['fly', 'parachute', 'jetpack', 'dropFlip'].includes(A.name))) return;
    const on = c.on;
    if (!on) return;
    if (on.kind === 'floor') {
      const i = nearestRow(c.y, 60);
      if (i >= 0) {
        c.y = rows[i].y;
        return;
      }
    } else if (on.g && refresh(on.g)) {
      return;
    }
    abortActions(true);
    c.on = null;
    Q.push(fall());
  }

  // 页面一翻把它甩出了窗口：等页面停稳，不从原来的位置一路走 / 飞过来，直接瞬移到窗口边上进场——
  // 它在窗口上面（往下翻了）就从窗口顶上撑伞飘下来；在窗口下面（往回翻了）就背喷气背包从窗口底下飞上来
  function offscreen(dt) {
    const sy = window.scrollY;
    if (sy !== c.lastSY) {
      c.lastSY = sy;
      c.still = 0;
    } else {
      c.still += dt;
    }
    const v = view();
    const bc = bodyCenter();
    const side = bc.y + 8 * S < v.top ? 'top' : bc.y - 8 * S > v.bot ? 'bottom' : null;
    let off = !!side;
    if (c.held || (A && A.name === 'fly')) off = false;
    else if (A && A.row && (A.name === 'parachute' || A.name === 'jetpack')) {
      // 进场进到一半又翻走了：要落的那排也出了窗口才重来
      off = off && (A.row.y < v.top + 40 || A.row.y > v.bot + 4);
    }
    if (!off) {
      c.offFor = 0;
      return;
    }
    c.offFor += dt;
    if (c.offFor < 0.25 || c.still < 0.35) return;
    c.offFor = 0;
    reenter(side);
  }

  function reenter(from) {
    measure();
    const row = entryRow(from);
    if (row) play(entryScript(row, from, true));
    else goAway();
  }

  function goAway() {
    abortActions(false);
    c.live = false;
    c.held = null;
    c.rag = null;
    stage.hidden = true;
    stage.classList.remove('is-held');
    root.classList.remove('clawd-dragging');
    entryAt = -1;
  }

  let entryAt = -1;
  let blocked = false;   // 页面里别处正画着它（合影、手机里……）时，漫游的这只不出来
  window.ClawdCtl = {
    state: () => (c.live ? { live: true, x: c.x - window.scrollX, y: c.y - window.scrollY, S, act: A && A.name, held: !!c.held, on: !!c.on } : { live: false, S }),
    hide() {
      blocked = true;
      if (c.live) goAway();
    },
    /* 页面让它挪窝 */
    hop(x, y) {
      if (!c.live || c.held) return;
      play([leap(() => ({ x: x + window.scrollX, y: y + window.scrollY }), { name: 'hop', apex: 5 * S }), idle(0.6)]);
    },
    /* 给了位置就原地接上；没给就照原样撑抹布或背喷气背包进场 */
    show(x, y) {
      blocked = false;
      if (x == null) return;
      measure();
      c.live = true;
      stage.hidden = false;
      c.x = x + window.scrollX;
      c.y = y + window.scrollY;
      c.on = { kind: 'floor' };
      c.rag = null;
      c.back = false;
      c.rot = 0;
      c.sq = 0.3;
      c.sqx = c.wob = 0;
      P = freshPose();
      firstEntry = false;
      play([shakeOff(0.35), lookAround(1)]);
      kickLoop();
    },
  };
  function startLive(row) {
    c.live = true;
    stage.hidden = false;
    c.on = null;
    c.rot = 0;
    c.sq = c.sqx = c.wob = 0;
    P = freshPose();
    play(entryScript(row));
    firstEntry = false;
    kickLoop();
  }

  let raf = 0;
  let lastT = 0;
  let paused = false;     // 调试用：定住画面
  const running = () => c.live && !nightOn() && !document.hidden && !(window.Motion && Motion.paused);

  function loop(now) {
    raf = 0;
    if (!running()) return;
    const dt = Math.min(0.05, Math.max(0.001, (now - lastT) / 1000));
    lastT = now;
    if (!paused) update(dt);
    if (c.live) render();
    raf = requestAnimationFrame(loop);
  }

  function kickLoop() {
    if (raf || !running()) return;
    lastT = performance.now();
    raf = requestAnimationFrame(loop);
  }

  if (window.Motion) Motion.onResume(() => kickLoop());

  // 不在页面上时，隔半秒看一眼：纪念墙露出来了就进场
  setInterval(() => {
    if (blocked || c.live || nightOn() || document.hidden || (window.Motion && Motion.paused)) return;
    clock += 0.5;
    measure();
    const vr = visibleRows();
    if (!vr.length) {
      entryAt = -1;
      return;
    }
    const now = performance.now();
    if (entryAt < 0) {
      entryAt = now + (firstEntry ? 1600 : 700);
      return;
    }
    if (now >= entryAt) startLive(vr[0]);
  }, 500);

  const markDirty = () => {
    geoDirty = true;
  };
  if (window.ResizeObserver) new ResizeObserver(markDirty).observe(wallEl);
  // 切到「封号日历」：纪念墙被藏起来，它也跟着走
  const wallView = document.getElementById('wallView');
  if (wallView) {
    new MutationObserver(() => {
      geoDirty = true;
      if (wallView.hidden && c.live) goAway();
    }).observe(wallView, { attributes: true, attributeFilter: ['hidden'] });
  }
  new MutationObserver(() => {
    if (nightOn()) {
      if (c.live) goAway();
    } else {
      geoDirty = true;
    }
  }).observe(root, { attributes: true, attributeFilter: ['class'] });
  window.addEventListener('resize', () => {
    resize();
    kickLoop();
  });
  window.addEventListener('load', markDirty);
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) kickLoop();
  });

  resize();

  /* 本页新增：把 Clawd 画进任意画布（合影、日历、邮票、登场），脚底中点在 (x, y)，s 是一个像素格的大小 */
  function puppet(g, x, y, s, pose) {
    const oc = ctx, op = P, oon = c.on, orag = c.rag, oback = c.back, ojet = c.jet;
    c.on = null; c.rag = null; c.back = false; c.jet = false;
    ctx = g;
    P = freshPose();
    Object.assign(P, pose || {});
    g.save();
    g.translate(x, y);
    g.rotate(P.rot);
    g.scale(s * P.sx, s * P.sy);
    drawBody();
    g.restore();
    ctx = oc; P = op; c.on = oon; c.rag = orag; c.back = oback; c.jet = ojet;
  }
  window.ClawdPuppet = puppet;

  // 调试用（页面在后台时浏览器不给动画帧，靠 step 手动往前走）
  window.MemorialClawd = {
    state: () => ({
      live: c.live,
      x: Math.round(c.x),
      y: Math.round(c.y),
      rot: +c.rot.toFixed(2),
      on: c.on && c.on.kind,
      act: A && A.name,
      queue: Q.map((a) => a.name),
      held: c.held && c.held.phase,
      mark: c.mark,
      rag: c.rag,
      jet: c.jet,
      back: c.back,
      rows: rows.length,
      S,
    }),
    step(ms, n) {
      for (let i = 0; i < (n || 1); i++) update((ms || 16) / 1000);
      if (c.live) render();
    },
    pause(on) {
      paused = on !== false;
    },
    enter() {
      measure();
      const vr = visibleRows();
      if (vr.length) startLive(vr[0]);
      return !!vr.length;
    },
    wipe(i) {
      const all = rows.flatMap((r) => r.stones);
      const g = all[i | 0];
      if (!g || !c.on || c.on.kind !== 'floor') return false;
      const ci = nearestRow(c.y, 4);
      const gi = rows.findIndex((r) => r.stones.includes(g));
      play(wipeScript(g, clamp(gi - ci, -1, 1)));
      return true;
    },
    reenter(from) {
      measure();
      reenter(from === 'bottom' ? 'bottom' : 'top');
    },
    toss(vx, vy) {
      play([fly({ vx, vy, spin: vx * 0.01, thrown: true, walls: true })]);
    },
    sleep() {
      play(sleepScript());
    },
    rows: () => rows,
  };
})();
