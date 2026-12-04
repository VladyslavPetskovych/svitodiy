/**
 * Конвеєр: чиста симуляція без Redis і без решти гри (belts.js дає їй записи будівель і пише, що змінилось).
 *
 * ── Як з'єднуються стрічки й будівлі ──
 * Стрічка — клітинки 8×8 з напрямком (0 →, 1 ↓, 2 ←, 3 ↑). Будівля конвеєра має «ніжки» (клітинки під нею)
 * і ролі: джерело (кладе речі на стрічку), приймач (бере зі стрічки) або обидві (обробник).
 *  · Вихід джерела — будь-яка клітинка стрічки поруч із його ніжками (по стороні), що НЕ дивиться в нього.
 *    Тож стрічку можна почати з будь-якого боку будівлі, і хата на березі не лишається з жолобом у морі.
 *  · Вхід приймача — стрічка, чия стрілка дивиться в його ніжки.
 *  · Від виходу йдемо за стрілками до приймача (sink), до обриву (open), у будівлю, що не приймає (blocked),
 *    чи по колу (loop).
 * Річ кладуть на стрічку, лише якщо приймач у кінці її бере й має місце (разом із тим, що вже їде):
 * камінь не поїде в рибообробню, а повна скриня зупиняє стрічку — нічого не застрягає й не губиться.
 *
 * ── Як рахуємо ──
 * Подійна симуляція в порядку часу від from до to:
 *  · джерело кладе річ не частіше, ніж раз на gapMs, коли в нього є що класти (шахта — за своїм розкладом);
 *  · річ їде path.length / speed с і потрапляє в приймач (скриня — у f, обробник — на стіл in);
 *  · обробник бере зі столу по одній, коли ніж вільний, є струм (energy Вт·год) і місце для готового;
 *    за cutMs кладе все, що вийшло, у вихід o — звідти, як і з джерела, речі їдуть далі стрічкою.
 * Рахується точно за будь-яку відсутність: ланцюжки шахта → дробарка → скриня працюють і без гравця.
 * Що вийде з обробника, вирішує кубик із зерном «id:номер різу» — тож прогноз для Mini App збігається
 * з тим, що сервер потім зарахує насправді.
 */

export const DIRS = [
  [1, 0],
  [0, 1],
  [-1, 0],
  [0, -1],
];

const key = (x, y) => `${x},${y}`;

/**
 * Карта стрічок: куди веде кожен вихід кожного джерела.
 * @param {[number, number, number][]} cells клітинки стрічки з напрямком
 * @param {{ id: string, k: string, cells: [number, number][], src: boolean, sink: boolean }[]} machines
 */
export function beltGraph(cells, machines) {
  const dir = new Map(cells.map(([x, y, d]) => [key(x, y), Number(d) & 3]));
  /** Клітинка під будівлею → будівля. */
  const owner = new Map();
  for (const m of machines) for (const [x, y] of m.cells) owner.set(key(x, y), m);
  /** @type {{ key: string, cells: [number, number][], sink: string | null, end: string, next: [number, number], srcs: string[] }[]} */
  const paths = [];
  /** Клітинка початку → номер шляху. */
  const routes = new Map();

  const pathFrom = (sx, sy) => {
    const k0 = key(sx, sy);
    if (routes.has(k0)) return routes.get(k0);
    const out = [];
    const seen = new Set();
    let x = sx;
    let y = sy;
    let sink = null;
    let end = "open";
    for (;;) {
      const k = key(x, y);
      if (seen.has(k)) {
        end = "loop";
        break;
      }
      seen.add(k);
      out.push([x, y]);
      const [dx, dy] = DIRS[dir.get(k)];
      x += dx;
      y += dy;
      const m = owner.get(key(x, y));
      if (m) {
        if (m.sink) {
          sink = m.id;
          end = "sink";
        } else end = "blocked";
        break;
      }
      if (!dir.has(key(x, y))) break;
    }
    const i = paths.length;
    paths.push({ key: k0, cells: out, sink, end, next: [x, y], srcs: [] });
    routes.set(k0, i);
    return i;
  };

  /** Джерело → номери шляхів від його виходів (лише ті, що не ведуть назад у нього ж). */
  const outs = new Map();
  for (const m of machines) {
    if (!m.src) continue;
    const mine = new Set(m.cells.map(([x, y]) => key(x, y)));
    const list = [];
    const seen = new Set();
    for (const [x, y] of m.cells)
      for (const [dx, dy] of DIRS) {
        const nx = x + dx;
        const ny = y + dy;
        const nk = key(nx, ny);
        if (mine.has(nk) || seen.has(nk) || !dir.has(nk) || owner.has(nk)) continue;
        seen.add(nk);
        const [ax, ay] = DIRS[dir.get(nk)];
        // Стрілка дивиться в будівлю — це її вхід, а не вихід.
        if (mine.has(key(nx + ax, ny + ay))) continue;
        const p = pathFrom(nx, ny);
        if (paths[p].sink === m.id) continue;
        list.push(p);
        paths[p].srcs.push(m.id);
      }
    // Сталий порядок виходів — щоб по черзі класти то в один, то в інший.
    list.sort((a, b) => (paths[a].key < paths[b].key ? -1 : 1));
    if (list.length) outs.set(m.id, list);
  }
  return { dir, owner, paths, routes, outs };
}

/** Детермінований кубик за рядком-зерном (FNV-1a → mulberry32). */
export function seeded(str) {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  let a = h >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Прокрутити конвеєр від from до to. Записи в recs ЗМІНЮЮТЬСЯ на місці (дай копії).
 *
 * ops(kind) → { src?, sink?, proc? }:
 *   src.next(rec, t) → { at, ids } | null — найраніша мить ≥ t, коли є що класти, і що саме (у порядку переваги);
 *   src.take(rec, id, t), src.give(rec, id) — узяти / повернути одну річ;
 *   sink.accepts(id), sink.cap, sink.load(rec), sink.put(rec, id, t), sink.field — 'box' | 'in' (для журналу);
 *   proc — { cutMs, energy, outCap, roll(rand) → { id: n } } — обробник (стіл in, ніж cut, вихід o, лічильник cn).
 * Речі в дорозі лежать у записі джерела: cv.fl = [[коли вирушила, id, ключ шляху]]; cv.bt — коли востаннє клала,
 * cv.rr — котрий вихід наступний.
 * net — id обробника → мережа; have — мережа → Вт·год (зменшується, коли ріжуть).
 * log — { trip(p, id, dep, arr), ev(t, id, field, delta) } — для прогнозу Mini App.
 *
 * @returns {{ until: number, used: Map<string, number> }} until — до якої миті пораховано (to, або раніше, якщо
 *   подій забагато — тоді решту дорахуємо наступного разу); used — скільки Вт·год узяли з кожної мережі.
 */
export function simulate(S, from, to, log = null) {
  const { graph, recs, ops, gapMs, speed } = S;
  const net = S.net ?? new Map();
  const have = S.have ?? new Map();
  const used = new Map();
  const travel = (p) => (graph.paths[p].cells.length / speed) * 1000;

  const sources = [];
  const procs = [];
  for (const [id, r] of recs) {
    const o = ops(r.k);
    if (o.src) sources.push([id, r, o.src]);
    if (o.proc) {
      r.in = Array.isArray(r.in) ? r.in : [];
      r.o = Array.isArray(r.o) ? r.o : [];
      procs.push([id, r, o.proc]);
    }
  }

  /** Речі в дорозі: { src, id, dep, arr, p, sink }. */
  const fly = [];
  /** Скільки вже їде до кожного приймача. */
  const coming = new Map();
  const bump = (id, d) => coming.set(id, (coming.get(id) ?? 0) + d);
  const sinkOf = (id) => {
    const r = recs.get(id);
    return r ? ops(r.k).sink ?? null : null;
  };

  // Що їхало з минулого разу: далі, якщо шлях іще веде до приймача, що це бере; інакше — назад у джерело.
  for (const [id, r, so] of sources) {
    for (const f of r.cv?.fl ?? []) {
      const [dep, item, pk] = Array.isArray(f) ? f : [];
      if (typeof item !== "string") continue;
      const p = typeof pk === "string" ? graph.routes.get(pk) : undefined;
      const sid = p === undefined ? null : graph.paths[p].sink;
      const sk = sid && sid !== id ? sinkOf(sid) : null;
      if (sk && sk.accepts(item) && Number.isFinite(Number(dep))) {
        const d = Number(dep);
        fly.push({ src: id, id: item, dep: d, arr: d + travel(p), p, sink: sid });
        bump(sid, 1);
        log?.trip(p, item, d, d + travel(p));
      } else so.give(r, item);
    }
    if (r.cv) r.cv = { ...r.cv, fl: [] };
  }

  /** Ніж бере наступну річ зі столу — щойно може (вільний, є струм і місце для готового). */
  const tryCut = (id, r, pd, t) => {
    if (r.cut || !r.in.length || r.o.length >= pd.outCap) return;
    const n = net.get(id);
    const e = n == null ? 0 : (have.get(n) ?? 0);
    if (e + 1e-9 < pd.energy) return;
    have.set(n, e - pd.energy);
    used.set(n, (used.get(n) ?? 0) + pd.energy);
    const [, item] = r.in.shift();
    r.cut = [t, item];
    log?.ev(t, id, "in", -1);
    log?.ev(t, id, "cut", 1);
  };

  /** Коли й що джерело покладе наступним (або null — нема що чи нема куди). */
  const plan = ([id, r, so], t) => {
    const outs = graph.outs.get(id);
    if (!outs?.length) return null;
    const bt = Number(r.cv?.bt);
    const t0 = Number.isFinite(bt) ? Math.max(t, bt + gapMs) : t;
    const nx = so.next(r, t0);
    if (!nx) return null;
    const rr = Number(r.cv?.rr) || 0;
    for (const item of nx.ids)
      for (let j = 0; j < outs.length; j++) {
        const p = outs[(rr + j) % outs.length];
        const sid = graph.paths[p].sink;
        const sk = sid ? sinkOf(sid) : null;
        if (!sk || !sk.accepts(item)) continue;
        if (sk.load(recs.get(sid)) + (coming.get(sid) ?? 0) >= sk.cap) continue;
        return { at: Math.max(t0, nx.at), item, p, rr: (rr + j + 1) % outs.length };
      }
    return null;
  };

  const max = S.maxEvents ?? 20_000;
  let t = from;
  let until = to;
  let events = 0;
  for (;;) {
    for (const [id, r, pd] of procs) tryCut(id, r, pd, t);
    // Найближча подія: доїхала річ (0) → ніж дорізав (1) → джерело кладе (2).
    let best = Infinity;
    let type = 3;
    let pick = null;
    for (let i = 0; i < fly.length; i++)
      if (fly[i].arr < best) {
        best = fly[i].arr;
        type = 0;
        pick = i;
      }
    for (const pr of procs) {
      const c = pr[1].cut;
      if (!c) continue;
      const done = Number(c[0]) + pr[2].cutMs;
      if (done < best || (done === best && type > 1)) {
        best = done;
        type = 1;
        pick = pr;
      }
    }
    for (const s of sources) {
      const pl = plan(s, t);
      if (pl && (pl.at < best || (pl.at === best && type > 2))) {
        best = pl.at;
        type = 2;
        pick = { s, pl };
      }
    }
    if (!(best <= to)) break;
    if (++events > max) {
      until = t;
      break;
    }
    t = Math.max(t, best);

    if (type === 0) {
      const f = fly[pick];
      fly.splice(pick, 1);
      bump(f.sink, -1);
      const r = recs.get(f.sink);
      const sk = sinkOf(f.sink);
      if (r && sk) {
        sk.put(r, f.id, t);
        log?.ev(t, f.sink, sk.field, 1);
      } else {
        // Приймача вже нема (не мало б статися посеред розрахунку) — назад у джерело.
        const s = sources.find(([sid]) => sid === f.src);
        s?.[2].give(s[1], f.id);
      }
    } else if (type === 1) {
      const [id, r, pd] = pick;
      const rand = seeded(`${id}:${Number(r.cn) || 0}`);
      r.cn = (Number(r.cn) || 0) + 1;
      const drops = pd.roll(rand, r.cut[1]);
      r.cut = undefined;
      let n = 0;
      for (const [d, c] of Object.entries(drops))
        for (let i = 0; i < c; i++) {
          r.o.push([t, d]);
          n++;
        }
      log?.ev(t, id, "cut", -1);
      if (n) log?.ev(t, id, "out", n);
    } else {
      const {
        s: [id, r, so],
        pl,
      } = pick;
      so.take(r, pl.item, t);
      const arr = t + travel(pl.p);
      const sid = graph.paths[pl.p].sink;
      fly.push({ src: id, id: pl.item, dep: t, arr, p: pl.p, sink: sid });
      bump(sid, 1);
      r.cv = { ...(r.cv ?? {}), bt: t, rr: pl.rr };
      log?.trip(pl.p, pl.item, t, arr);
      log?.ev(t, id, "out", -1);
    }
  }

  // Речі, що ще в дорозі, — назад у записи джерел.
  for (const [id, r] of sources) {
    const fl = fly.filter((f) => f.src === id).map((f) => [f.dep, f.id, graph.paths[f.p].key]);
    if (fl.length || r.cv) r.cv = { ...(r.cv ?? {}), fl };
  }
  return { until, used };
}
