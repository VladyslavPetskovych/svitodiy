import { CELL } from './layout.js'

/**
 * Дерев'яний конвеєр (server/src/game/belts.js + belt-sim.js): програвання розкладу, маршрути й піксельне малювання.
 *
 * Mini App нічого не моделює сама. Сервер шле стан конвеєра (state.belts):
 *   cells — клітинки стрічки [x, y, напрямок] (0 → праворуч, 1 ↓, 2 ←, 3 ↑);
 *   paths — шляхи від виходів будівель за стрілками: { cells, sink, sinkKind, end, srcs };
 *   trips — що їде: [номер шляху, id речі, коли вирушила, коли доїде] — на horizon секунд уперед;
 *   ev — як змінюються лічильники будівель: [мить, id будівлі, поле, ±скільки]
 *        (out — що чекає вийти, in — на столі обробника, cut — під ножем, box — у скрині);
 *   m — ці лічильники на мить снімка at; until — до якої миті розписано (перепитати стан раніше).
 * Тож риба доїжджає до скрині саме тоді, коли сервер її там зарахує, і нічого не «стрибає».
 *
 * Як стрічка чіпляється до будівель (так само, як belt-sim.js на сервері):
 *   вихід будівлі — клітинка стрічки поруч із нею (по стороні), що не дивиться в неї;
 *   вхід — стрілка, що дивиться в будівлю-приймач.
 *
 * Вигляд — як ряд «Conveyor belts (wooden)» еталонного аркуша: темна дощата стрічка з поперечними
 * планками, що біжать, помаранчеві борти з залізними скобами й жовта стрілка.
 */

export const DIRS = [
  [1, 0],
  [0, 1],
  [-1, 0],
  [0, -1],
]

const key = (x, y) => x + ',' + y

/** Напрямок від клітинки a до сусідньої b (або -1). */
export const dirOf = (a, b) => DIRS.findIndex(([dx, dy]) => b[0] - a[0] === dx && b[1] - a[1] === dy)

/* ───── Програвання розкладу ───── */

/** Лічильник будівлі на мить T: що було на мить снімка + зміни з журналу до T. */
export function countAt(view, id, field, T) {
  let n = view?.m?.[id]?.[field] ?? 0
  for (const [t, eid, f, d] of view?.ev ?? []) if (eid === id && f === field && t <= T) n += d
  return n
}

/** Скільки речей будівля вже поклала на стрічку після снімка (до T) — для шахти й хати. */
export function departed(view, id, T) {
  let n = 0
  for (const [t, eid, f, d] of view?.ev ?? []) if (eid === id && f === 'out' && d < 0 && t > view.at && t <= T) n -= d
  return n
}

/** Що їде просто зараз: { p — номер шляху, id, s — скільки клітинок проїхала, arr }. */
export function tripsAt(view, T) {
  const out = []
  for (const [p, id, dep, arr] of view?.trips ?? []) if (dep <= T && T < arr) out.push({ p, id, s: ((T - dep) / 1000) * view.speed, arr })
  return out
}

/** Скільки речей їде до будівлі на мить T. */
export function comingTo(view, sinkId, T) {
  let n = 0
  for (const [p, , dep, arr] of view?.trips ?? []) if (view.paths[p]?.sink === sinkId && dep <= T && T < arr) n++
  return n
}

/** Точка (px мапи) на шляху, проїхавши s клітинок від центру першої; d — напрямок у цій точці. */
export function pointAt(cells, dirAt, s) {
  const i = Math.max(0, Math.min(cells.length - 1, Math.floor(s)))
  const [x, y] = cells[i]
  const d = dirAt(x, y) ?? 0
  const f = Math.min(1, s - i)
  return { x: x * CELL + CELL / 2 + DIRS[d][0] * f * CELL, y: y * CELL + CELL / 2 + DIRS[d][1] * f * CELL, d }
}

/* ───── Куди веде стрічка ───── */

/**
 * Пройти за стрілками від клітинки (як beltGraph на сервері).
 * dir — Map «x,y» → напрямок; machineAt(x, y) → { uid, kind, sink } | null.
 * @returns {{ cells: [number, number][], end: 'sink'|'open'|'blocked'|'loop', sink: object | null }}
 */
export function traceBelt(start, dir, machineAt) {
  const cells = []
  const seen = new Set()
  let [x, y] = start
  for (;;) {
    const k = key(x, y)
    if (seen.has(k)) return { cells, end: 'loop', sink: null }
    seen.add(k)
    cells.push([x, y])
    const d = dir.get(k)
    if (d === undefined) return { cells, end: 'open', sink: null }
    x += DIRS[d][0]
    y += DIRS[d][1]
    const m = machineAt(x, y)
    if (m) return { cells, end: m.sink ? 'sink' : 'blocked', sink: m.sink ? m : null }
    if (!dir.has(key(x, y))) return { cells, end: 'open', sink: null }
  }
}

/* ───── Прокладання ───── */

/** Ціна кроку: нова клітинка, поворот трохи дорожчий — щоб не було зигзагів. */
const STEP = 10
const TURN = 4

/**
 * Найкоротший маршрут нової стрічки — лише по вільних клітинках (уже покладену стрічку НЕ чіпає й не розвертає).
 * starts — перші клітинки маршруту (будь-яка з них; напр. усі вільні клітинки довкола будівлі-джерела);
 * goals — Map «x,y» → напрямок останньої клітинки (у будівлю-приймач чи в стрічку, куди вливаємось)
 *         або null — вільний кінець (стрілка — як ішли);
 * free(x, y) — чи можна тут класти (суша чи поміст, не під будівлею, без стрічки). Старти й цілі — завжди можна.
 * limit — скільки клітинок найбільше (щоб не обходити пів острова).
 * @returns {[number, number, number][] | null}
 */
export function findBeltRoute({ starts, goals, free, limit = 300 }) {
  if (!starts.length || !goals.size) return null
  const ok = (x, y) => free(x, y) || goals.has(key(x, y))
  // Стан — клітинка й напрямок, яким у неї прийшли (4 — старт).
  const cost = new Map()
  const prev = new Map()
  const heap = new MinHeap()
  const sk = (x, y, d) => `${x},${y},${d}`
  for (const [x, y] of starts) {
    const s = sk(x, y, 4)
    if (cost.has(s)) continue
    cost.set(s, STEP)
    prev.set(s, null)
    heap.push(STEP, [x, y, 4, 1])
  }
  let end = null
  while (heap.size) {
    const [c, [x, y, d, n]] = heap.pop()
    const s = sk(x, y, d)
    if (c > cost.get(s)) continue
    if (goals.has(key(x, y))) {
      end = s
      break
    }
    if (n >= limit) continue
    for (let nd = 0; nd < 4; nd++) {
      const nx = x + DIRS[nd][0]
      const ny = y + DIRS[nd][1]
      if (!ok(nx, ny)) continue
      const ns = sk(nx, ny, nd)
      const nc = c + STEP + (d !== 4 && d !== nd ? TURN : 0)
      if (nc < (cost.get(ns) ?? Infinity)) {
        cost.set(ns, nc)
        prev.set(ns, s)
        heap.push(nc, [nx, ny, nd, n + 1])
      }
    }
  }
  if (!end) return null
  const cells = []
  for (let s = end; s; s = prev.get(s)) {
    const [x, y] = s.split(',').map(Number)
    cells.push([x, y])
  }
  cells.reverse()
  return cells.map(([x, y], i) => {
    const next = cells[i + 1]
    let d = next ? dirOf([x, y], next) : goals.get(key(x, y))
    if (d == null || d < 0) d = i > 0 ? dirOf(cells[i - 1], [x, y]) : 0
    return [x, y, Math.max(0, d)]
  })
}

/** Мінімальна купа пар [ціна, значення]. */
class MinHeap {
  constructor() {
    this.k = []
    this.v = []
  }
  get size() {
    return this.k.length
  }
  push(k, v) {
    const K = this.k
    const V = this.v
    let i = K.length
    K.push(k)
    V.push(v)
    while (i > 0) {
      const p = (i - 1) >> 1
      if (K[p] <= K[i]) break
      ;[K[p], K[i]] = [K[i], K[p]]
      ;[V[p], V[i]] = [V[i], V[p]]
      i = p
    }
  }
  pop() {
    const K = this.k
    const V = this.v
    const top = [K[0], V[0]]
    const lk = K.pop()
    const lv = V.pop()
    if (K.length) {
      K[0] = lk
      V[0] = lv
      let i = 0
      for (;;) {
        const l = i * 2 + 1
        const r = l + 1
        let m = i
        if (l < K.length && K[l] < K[m]) m = l
        if (r < K.length && K[r] < K[m]) m = r
        if (m === i) break
        ;[K[m], K[i]] = [K[i], K[m]]
        ;[V[m], V[i]] = [V[i], V[m]]
        i = m
      }
    }
    return top
  }
}

/* ───── Малювання (канва в пікселях арту) ───── */

const C = {
  out: '#2b1a0e',
  rail: '#b8682c',
  railHi: '#e3954a',
  belt: '#3d2c20',
  slat: '#2a1e15',
  slatHi: '#54402e',
  arrow: '#f0c04c',
  arrowLo: '#a8792a',
  iron: '#cfc8b8',
  ironLo: '#6a625a',
}

/**
 * Одна клітинка стрічки. open — сторони, де стрічка з'єднана (0…3), d — куди їде, phase — зсув планок (0…1).
 * @param {CanvasRenderingContext2D} g
 */
export function drawBeltCell(g, cx, cy, d, open, phase, showArrow = true) {
  const X = cx * CELL
  const Y = cy * CELL
  const px = (x, y, c) => {
    g.fillStyle = c
    g.fillRect(X + x, Y + y, 1, 1)
  }
  g.fillStyle = C.belt
  g.fillRect(X, Y, CELL, CELL)
  // Поперечні планки: через 2 px, біжать у бік руху (p — координата вздовж руху).
  const [dx, dy] = DIRS[d]
  const off = Math.floor(phase * 4) % 4
  for (let y = 0; y < CELL; y++)
    for (let x = 0; x < CELL; x++) {
      const p = dx > 0 ? x : dx < 0 ? CELL - 1 - x : dy > 0 ? y : CELL - 1 - y
      const k = (((p - off) % 4) + 4) % 4
      if (k < 2) px(x, y, k === 0 ? C.slat : C.slatHi)
    }
  // Борти там, де стрічка не з'єднана: темний край, помаранчева дошка, скоба.
  const rail = (side) => {
    for (let i = 0; i < CELL; i++) {
      const [ox, oy, ix, iy] =
        side === 0 ? [CELL - 1, i, CELL - 2, i] : side === 1 ? [i, CELL - 1, i, CELL - 2] : side === 2 ? [0, i, 1, i] : [i, 0, i, 1]
      px(ox, oy, C.out)
      px(ix, iy, i % 4 === 1 ? C.railHi : C.rail)
    }
    // Залізна скоба посередині борту.
    const m = 3
    if (side === 0 || side === 2) {
      const x0 = side === 0 ? CELL - 2 : 1
      px(x0, m, C.iron)
      px(x0, m + 1, C.ironLo)
    } else {
      const y0 = side === 1 ? CELL - 2 : 1
      px(m, y0, C.iron)
      px(m + 1, y0, C.ironLo)
    }
  }
  for (let s = 0; s < 4; s++) if (!open.has(s)) rail(s)
  // Кути між двома відкритими сторонами — стовпчики, щоб поворот не «розтікався».
  const corner = [
    [0, 1, CELL - 1, CELL - 1],
    [1, 2, 0, CELL - 1],
    [2, 3, 0, 0],
    [3, 0, CELL - 1, 0],
  ]
  for (const [a, b, x, y] of corner) if (open.has(a) && open.has(b)) px(x, y, C.out)
  // Жовта стрілка-шеврон по центру: вістря попереду, тінь позаду.
  if (showArrow) {
    const at = (u, v) => [Math.floor(3.5 + u * dx - v * dy), Math.floor(3.5 + u * dy + v * dx)]
    for (const [u, v] of [[1, 0], [0, -1], [0, 1]]) {
      const [x, y] = at(u, v)
      const [lx, ly] = at(u - 1, v)
      px(lx, ly, C.arrowLo)
      px(x, y, C.arrow)
    }
  }
}

/** Світліше / темніше [r, g, b]. */
const shade = ([r, g, b], k) =>
  k > 0 ? `rgb(${r + (255 - r) * k | 0},${g + (255 - g) * k | 0},${b + (255 - b) * k | 0})` : `rgb(${r * (1 + k) | 0},${g * (1 + k) | 0},${b * (1 + k) | 0})`

/**
 * Річ на стрічці зверху — як ряд «Belt items» аркуша: риба — тільцем уздовж руху, хвостом назад;
 * камінь і решта — грудочкою. tint — [r, g, b] основний колір речі (з її спрайта).
 * x, y — центр у px мапи, d — напрямок руху.
 */
export function drawBeltItem(g, x, y, d, fish, tint) {
  const cx = Math.round(x)
  const cy = Math.round(y)
  const [dx, dy] = DIRS[d]
  // u — уздовж руху (голова попереду), v — поперек.
  const px = (u, v, c) => {
    g.fillStyle = c
    g.fillRect(cx + u * dx - v * dy, cy + u * dy + v * dx, 1, 1)
  }
  if (fish) {
    const back = shade(tint, -0.35)
    const body = shade(tint, 0.15)
    const belly = shade(tint, 0.5)
    for (let u = -1; u <= 2; u++) {
      px(u, -1, back)
      px(u, 0, body)
      px(u, 1, u < 2 ? belly : back)
    }
    px(3, 0, back) // морда
    px(2, 0, '#1b1410') // око
    px(-2, 0, back) // хвіст
    px(-3, -1, back)
    px(-3, 1, back)
    return
  }
  const hi = shade(tint, 0.35)
  const lo = shade(tint, -0.4)
  const mid = shade(tint, 0)
  const blob = [
    [-1, -1, hi],
    [0, -1, hi],
    [1, -1, mid],
    [-2, 0, mid],
    [-1, 0, hi],
    [0, 0, mid],
    [1, 0, mid],
    [2, 0, lo],
    [-1, 1, mid],
    [0, 1, lo],
    [1, 1, lo],
  ]
  // Грудочка завжди «згори-зліва» освітлена — не крутимо її за рухом.
  for (const [u, v, c] of blob) {
    g.fillStyle = c
    g.fillRect(cx + u, cy + v, 1, 1)
  }
}

/** Основний колір спрайта речі (середній з непрозорих пікселів) — один раз на картинку. */
const tints = new Map()
export function itemTint(url, fallback = [150, 150, 150]) {
  if (!url) return fallback
  const got = tints.get(url)
  if (got) return got.rgb ?? fallback
  const rec = { rgb: null }
  tints.set(url, rec)
  const img = new Image()
  img.crossOrigin = 'anonymous'
  img.onload = () => {
    try {
      const c = document.createElement('canvas')
      c.width = img.naturalWidth
      c.height = img.naturalHeight
      const g = c.getContext('2d')
      g.drawImage(img, 0, 0)
      const { data } = g.getImageData(0, 0, c.width, c.height)
      let r = 0
      let gg = 0
      let b = 0
      let n = 0
      for (let i = 0; i < data.length; i += 4) {
        if (data[i + 3] < 200) continue
        const lum = data[i] + data[i + 1] + data[i + 2]
        if (lum < 120) continue // контур не рахуємо
        r += data[i]
        gg += data[i + 1]
        b += data[i + 2]
        n++
      }
      if (n) rec.rgb = [r / n, gg / n, b / n]
    } catch {
      /* картинка з іншого домену — лишаємо запасний колір */
    }
  }
  img.src = url
  return fallback
}
