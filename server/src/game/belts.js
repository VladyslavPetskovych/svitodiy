import { addResourceToInventory, consumeResources, getFishMeta, getRedis } from "../bot.js";
import { CABLE_CELL, onLand } from "./cables.js";
import { BELT, BELT_CRATE } from "./belt-def.js";
import { beltGraph, simulate } from "./belt-sim.js";
import { PROCESSORS, isProcessor } from "./cutter-def.js";
import { deckCells, footCellsOf, getDecor } from "./decor.js";
import { drain, settleLocked, withEnergyLock, writeCharge } from "./energy.js";
import { GameError, badRequest, conflict } from "./errors.js";
import { FISH_HUT } from "./fishhut-def.js";
import { onIsland } from "./island-bounds.js";
import { homeOwner } from "./household.js";
import { beltsKey, cablesKey, decoKey, homeKey, takeCooldown } from "./keys.js";
import { batteryCap, networksOf } from "./power.js";
import { MINE, mineReady } from "./mine.js";

/**
 * Дерев'яні конвеєри рідного острова (лише Mini App).
 *
 * Стрічка лежить на суші чи помості клітинками 8×8 px: hash «cx,cy» → напрямок (0 →, 1 ↓, 2 ←, 3 ↑).
 * Кожна клітинка коштує BELT.cost; прибрав — повертається.
 *
 * Будівлі конвеєра (MACHINES нижче):
 *   шахта — джерело каменю; рибальська хата — джерело риби (найціннішої першою);
 *   скриня — приймач усього (BELT_CRATE.cap); рибообробня й каменедробарка (cutter-def.js) — приймач свого
 *   (риби / каменю) і джерело того, що з нього вийшло.
 * Як стрічки чіпляються до будівель і як рахується рух — belt-sim.js: вихід — стрічка поруч із будівлею, що
 * дивиться геть; вхід — стрілка в будівлю; річ кладуть лише туди, де її візьмуть.
 *
 * Рахуємо ліниво: у homeKey поле beltsAt — до якої миті конвеєр уже пораховано; кожне читання стану
 * прокручує симуляцію до «зараз» (точно, хоч би скільки гравця не було) і пише змінені записи будівель.
 * Потім той самий розрахунок іде ще на BELT.horizonMs уперед — без запису: це розклад для Mini App
 * (state.belts), яка просто програє його й перепитує стан до його кінця.
 */
export { BELT };

/** Шахта: камінь за її розкладом (mine.js), повна — не копає. */
const MINE_SRC = {
  next(r, t) {
    const from = Number(r.c) || Number(r.t) || t;
    return { at: mineReady(r, t) >= 1 ? t : Math.max(t, from + MINE.everyMs), ids: [MINE.res] };
  },
  take(r, _id, t) {
    const from = Number(r.c) || Number(r.t) || t;
    // Повна шахта не копала, поки стояла повна: після першого каменю відлік іде від цієї миті.
    r.c = (t - from) / MINE.everyMs >= MINE.cap ? t - (MINE.cap - 1) * MINE.everyMs : from + MINE.everyMs;
  },
  give(r) {
    r.c = (Number(r.c) || Date.now()) - MINE.everyMs;
  },
};

/** Рибальська хата: риба, що вже в ній (улов рахує fishhut.js до конвеєра), найцінніша перша. */
const HUT_SRC = {
  next(r, t) {
    const f = r.f ?? {};
    const ids = Object.keys(f)
      .filter((id) => Number(f[id]) > 0)
      .sort((a, b) => (getFishMeta(b)?.sellPrice ?? 0) - (getFishMeta(a)?.sellPrice ?? 0));
    return ids.length ? { at: t, ids } : null;
  },
  take(r, id) {
    const f = { ...(r.f ?? {}) };
    f[id] = (Number(f[id]) || 0) - 1;
    if (f[id] <= 0) delete f[id];
    r.f = f;
  },
  give(r, id) {
    r.f = { ...(r.f ?? {}), [id]: (Number(r.f?.[id]) || 0) + 1 };
  },
};

/** Обробник як джерело: віддає готове (o) у тому порядку, як воно готове. */
const PROC_SRC = {
  next(r, t) {
    const ids = [...new Set((r.o ?? []).map(([, id]) => id).filter((id) => typeof id === "string"))];
    return ids.length ? { at: t, ids } : null;
  },
  take(r, id) {
    const o = [...(r.o ?? [])];
    const i = o.findIndex(([, x]) => x === id);
    if (i >= 0) o.splice(i, 1);
    r.o = o;
  },
  give(r, id) {
    r.o = [[0, id], ...(r.o ?? [])];
  },
};

const crateCount = (r) => Object.values(r?.f ?? {}).reduce((s, n) => s + (Number(n) || 0), 0);

const CRATE_SINK = {
  field: "box",
  cap: BELT_CRATE.cap,
  accepts: () => true,
  load: crateCount,
  put(r, id) {
    r.f = { ...(r.f ?? {}), [id]: (Number(r.f?.[id]) || 0) + 1 };
  },
};

const procSink = (p) => ({
  field: "in",
  cap: p.inCap,
  accepts: p.accepts,
  load: (r) => (r.in?.length ?? 0) + (r.cut ? 1 : 0),
  put(r, id, t) {
    r.in = [...(r.in ?? []), [t, id]];
  },
});

/** Будівлі конвеєра: хто що вміє. Нову досить додати сюди (і «foot» у DECOR, і в Mini App — walk/decor.js). */
const MACHINES = {
  [MINE.kind]: { src: MINE_SRC },
  [FISH_HUT.kind]: { src: HUT_SRC },
  [BELT_CRATE.kind]: { sink: CRATE_SINK },
  ...Object.fromEntries(
    Object.values(PROCESSORS).map((p) => [
      p.kind,
      { src: PROC_SRC, sink: procSink(p), proc: { cutMs: p.cutMs, energy: p.energy, outCap: p.outCap, roll: p.roll } },
    ])
  ),
};
const NONE = {};
const opsOf = (k) => MACHINES[k] ?? NONE;

export const isBeltMachine = (k) => !!MACHINES[k];

/** Будівлі конвеєра з декору: клітинки під ними й ролі. */
function machinesOf(deco) {
  return deco
    .filter((d) => MACHINES[d.k])
    .map((d) => ({ id: d.id, k: d.k, cells: footCellsOf(d), src: !!MACHINES[d.k].src, sink: !!MACHINES[d.k].sink }))
    .filter((m) => m.cells.length);
}

const ck = (x, y) => `${x},${y}`;

async function readBelts(owner) {
  const h = await getRedis().hGetAll(beltsKey(owner));
  return Object.entries(h).map(([k, d]) => [...k.split(",").map(Number), Number(d) & 3]);
}

function parse(raw) {
  try {
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

/** Поля записів будівель конвеєра, що йдуть у стан (решту — cv, cn — знає лише сервер). */
const STATE_FIELDS = ["c", "f", "in", "o", "cut"];

/** Що будівля конвеєра має на мить снімка — для Mini App (решту вона додає з журналу ev). */
function countsOf(r, at) {
  if (r.k === MINE.kind) return { out: mineReady(r, at) };
  if (r.k === FISH_HUT.kind) return { out: crateCount(r) };
  if (r.k === BELT_CRATE.kind) return { box: crateCount(r) };
  if (isProcessor(r.k)) return { in: r.in?.length ?? 0, cut: r.cut ? 1 : 0, out: r.o?.length ?? 0 };
  return {};
}

/**
 * Прокрутити конвеєр до now і розписати рух на BELT.horizonMs уперед.
 * commit — під замком острова: записати змінені будівлі, заряд акумуляторів і beltsAt.
 * Без commit (замок зайнятий іншим запитом) — лише порахувати вигляд, нічого не пишучи.
 * @returns {Promise<{ deco: object[], view: object }>}
 */
export async function beltsLocked(owner, deco, now, { commit = true } = {}) {
  const r = getRedis();
  const cells = await readBelts(owner);
  const machines = machinesOf(deco);
  const graph = beltGraph(cells, machines);
  const hk = homeKey(owner);
  const key = decoKey(owner);

  const recs = new Map();
  const orig = new Map();
  for (const m of machines) {
    const v = parse(await r.hGet(key, m.id));
    if (!v || v.k !== m.k) continue;
    recs.set(m.id, v);
    orig.set(m.id, JSON.stringify(v));
  }

  // Струм для обробників: заряд акумуляторів їхніх мереж (спершу зарахувати, що дали генератори).
  const procIds = [...recs.keys()].filter((id) => isProcessor(recs.get(id).k));
  let fresh = deco;
  const net = new Map();
  const have = new Map();
  const charge = new Map();
  let networks = [];
  if (procIds.length) {
    const cables = (await r.hKeys(cablesKey(owner))).map((f) => f.split(",").map(Number));
    if (commit) fresh = await settleLocked(owner, deco, cables, now);
    networks = networksOf(cables, fresh, now).networks;
    for (const d of fresh) if (batteryCap(d.k) > 0) charge.set(d.id, Math.min(batteryCap(d.k), d.e ?? 0));
    networks.forEach((n, i) => {
      have.set(i, n.devices.reduce((s, id) => s + (charge.get(id) ?? 0), 0));
      for (const id of n.devices) if (procIds.includes(id)) net.set(id, i);
    });
  }

  const last = Number(await r.hGet(hk, "beltsAt"));
  const from = Number.isFinite(last) && last > 0 ? Math.min(now, Math.max(last, now - BELT.maxSpanMs)) : now;
  const sim = { graph, recs, ops: opsOf, gapMs: BELT.gapMs, speed: BELT.speed, net, have };
  const { until, used } = simulate(sim, from, now);

  // Витрачене обробниками — з акумуляторів їхніх мереж (спершу з найповніших).
  const newCharge = new Map();
  for (const [i, wh] of used) {
    if (!(wh > 0)) continue;
    const bats = networks[i].devices.filter((id) => charge.has(id)).map((id) => ({ id, e: charge.get(id) }));
    for (const [id, e] of drain(bats, wh)) newCharge.set(id, e);
  }

  const changed = [...recs.keys()].filter((id) => JSON.stringify(recs.get(id)) !== orig.get(id));
  if (commit) {
    // Будівлю могли саме розібрати (removeDecor) — не воскрешаємо її запис.
    for (const id of changed) if (await r.hExists(key, id)) await r.hSet(key, id, JSON.stringify(recs.get(id)));
    if (newCharge.size) await writeCharge(owner, newCharge);
    await r.hSet(hk, "beltsAt", String(until));
  }

  const view = forecast(cells, graph, recs, sim, now);
  const touched = new Set(changed);
  const out = fresh.map((d) => {
    let next = d;
    if (newCharge.has(d.id)) next = { ...next, e: newCharge.get(d.id) };
    if (touched.has(d.id)) {
      const v = recs.get(d.id);
      next = { ...next, ...Object.fromEntries(STATE_FIELDS.map((f) => [f, v[f]]).filter(([, x]) => x != null)) };
      if (!v.cut) delete next.cut;
    }
    return next;
  });
  return { deco: out, view };
}

/**
 * Розклад для Mini App на BELT.horizonMs уперед (без запису): що їде якою стрічкою (trips) і як змінюються
 * лічильники будівель (ev). Mini App нічого не моделює сама — лише програє це й перепитує стан до until.
 */
function forecast(cells, graph, recs, sim, now) {
  const copy = new Map([...recs].map(([id, v]) => [id, structuredClone(v)]));
  const m = Object.fromEntries([...copy].map(([id, v]) => [id, countsOf(v, now)]));
  const trips = [];
  const ev = [];
  const until = now + BELT.horizonMs;
  simulate({ ...sim, recs: copy, have: new Map(sim.have) }, now, until, {
    trip: (p, id, dep, arr) => trips.push([p, id, dep, arr]),
    ev: (t, id, field, d) => ev.push([t, id, field, d]),
  });
  const kindOf = (id) => recs.get(id)?.k ?? null;
  return {
    cells,
    at: now,
    until,
    speed: BELT.speed,
    gapMs: BELT.gapMs,
    crateCap: BELT_CRATE.cap,
    paths: graph.paths.map((p) => ({
      key: p.key,
      cells: p.cells,
      sink: p.sink,
      sinkKind: p.sink ? kindOf(p.sink) : null,
      end: p.end,
      next: p.next,
      srcs: p.srcs,
    })),
    trips,
    ev,
    m,
  };
}

/** Порожній конвеєр (на острові нема ні стрічок, ні будівель конвеєра). */
const emptyView = (cells, now) => ({
  cells,
  at: now,
  until: now + BELT.horizonMs,
  speed: BELT.speed,
  gapMs: BELT.gapMs,
  crateCap: BELT_CRATE.cap,
  paths: [],
  trips: [],
  ev: [],
  m: {},
});

/**
 * Прокрутити конвеєр при читанні стану. Якщо зараз рахує інший запит — лише порахувати вигляд, нічого не пишучи.
 * @returns {Promise<{ deco: object[], view: object }>}
 */
export async function settleBelts(userId, deco, now = Date.now()) {
  const { owner } = await homeOwner(userId);
  if (!deco.some((d) => MACHINES[d.k])) {
    const cells = await readBelts(owner);
    // Нема будівель — нема й руху; відлік ведемо від зараз, щоб нова шахта не «наздоганяла» минуле.
    await getRedis().hSet(homeKey(owner), "beltsAt", String(now));
    return { deco, view: emptyView(cells, now) };
  }
  return (await withEnergyLock(owner, () => beltsLocked(owner, deco, now))) ?? (await beltsLocked(owner, deco, now, { commit: false }));
}

/** Докрутити конвеєр до зараз під замком острова (перед зміною будівель — decor.js, mine.js, fishhut.js). */
export async function settleBeltsLocked(owner, userId, now = Date.now()) {
  const deco = await getDecor(userId);
  if (!deco.some((d) => MACHINES[d.k])) return;
  await beltsLocked(owner, deco, now);
}

/* ───── Прокладання й зняття ───── */

const BATCH_MAX = 200;

function parseCells(list, withDir) {
  if (!Array.isArray(list) || !list.length) throw badRequest("Немає клітинок.");
  if (list.length > BATCH_MAX) throw badRequest("Забагато за раз.");
  const seen = new Map();
  for (const c of list) {
    if (!Array.isArray(c) || c.length !== (withDir ? 3 : 2)) throw badRequest("Невідома клітинка.");
    const [x, y, d] = c;
    if (!Number.isInteger(x) || !Number.isInteger(y) || (withDir && !(Number.isInteger(d) && d >= 0 && d <= 3))) throw badRequest("Невідома клітинка.");
    if (!onIsland(x * CABLE_CELL, y * CABLE_CELL)) throw badRequest("Це поза островом.");
    seen.set(ck(x, y), withDir ? [x, y, d] : [x, y]);
  }
  return [...seen.values()];
}

/** Подвійний тап не спише й не поверне двічі: стрічка — 150 мс на острів, будівля — своя, 600 мс. */
async function lock(owner, what) {
  const ok = what === "belts" ? await takeCooldown(owner, "belts", 150) : await takeCooldown(`${owner}:${what}`, "crate", 600);
  if (!ok) throw new GameError(429, "cooldown", what === "belts" ? "Секунду — ще кладемо попередню стрічку." : "Секунду — ще розвантажуємо.");
}

/** Спершу докрутити конвеєр за старою картою стрічок, потім fn — під тим самим замком острова. */
async function withBelts(userId, fn, what = "belts") {
  const { owner } = await homeOwner(userId);
  await lock(owner, what);
  const result = await withEnergyLock(
    owner,
    async () => {
      const deco = await getDecor(userId);
      if (deco.some((d) => MACHINES[d.k])) await beltsLocked(owner, deco, Date.now());
      return fn(owner, deco);
    },
    { wait: true }
  );
  if (!result) throw new GameError(429, "cooldown", "Секунду — стрічка ще везе.");
  return result;
}

/** Клітинки під будівлями конвеєра — туди стрічку не кладуть. */
function machineCells(deco) {
  const out = new Set();
  for (const d of deco) if (MACHINES[d.k]) for (const [x, y] of footCellsOf(d)) out.add(ck(x, y));
  return out;
}

/**
 * Прокласти стрічку: [[cx, cy, напрямок]]. Нові клітинки коштують BELT.cost, у вже покладених
 * лише міняється напрямок (так продовжують стрічку з її кінця). Лягає на сушу й помости, не під будівлі.
 */
export async function layBelts(userId, list) {
  const cells = parseCells(list, true);
  const deco = await getDecor(userId);
  const deck = deckCells(deco);
  const under = machineCells(deco);
  if (cells.some(([x, y]) => under.has(ck(x, y)))) throw conflict("busy", "Під будівлею стрічку не прокласти.");
  const ok = cells.filter(([x, y]) => onLand(x, y) || deck.has(ck(x, y)));
  if (!ok.length) throw conflict("not_ground", "Стрічка лягає лише на сушу чи поміст.");
  return withBelts(userId, async (owner) => {
    const r = getRedis();
    const k = beltsKey(owner);
    const present = new Set(await r.hKeys(k));
    const fresh = ok.filter(([x, y]) => !present.has(ck(x, y)));
    if (present.size + fresh.length > BELT.max) throw conflict("full", `На острові вже ${BELT.max} м стрічки — більше не вміщається.`);
    const cost = Object.fromEntries(Object.entries(BELT.cost).map(([id, n]) => [id, n * fresh.length]));
    if (fresh.length && !(await consumeResources(userId, cost))) throw conflict("not_enough", "Не вистачає дощок.");
    await r.hSet(k, Object.fromEntries(ok.map(([x, y, d]) => [ck(x, y), String(d)])));
    return { added: fresh.length, turned: ok.length - fresh.length, skipped: cells.length - ok.length };
  });
}

/** Зняти стрічку з клітинок — дошки повертаються (лише за справжні клітинки). */
export async function removeBelts(userId, list) {
  const cells = parseCells(list, false);
  return withBelts(userId, async (owner) => {
    const r = getRedis();
    const k = beltsKey(owner);
    let n = 0;
    for (const [x, y] of cells) if ((await r.hDel(k, ck(x, y))) === 1) n++;
    const refund = Object.fromEntries(Object.entries(BELT.cost).map(([id, c]) => [id, c * n]));
    for (const [id, c] of Object.entries(refund)) if (c) await addResourceToInventory(userId, id, c);
    return { removed: n, refund };
  });
}

/** Зняти стрічку, що опинилась над водою (розібрали чи перенесли помост). Повертає, що віддали. */
export async function pruneBelts(userId) {
  const { owner } = await homeOwner(userId);
  const r = getRedis();
  const k = beltsKey(owner);
  const deck = deckCells(await getDecor(userId));
  let n = 0;
  for (const f of await r.hKeys(k)) {
    const [x, y] = f.split(",").map(Number);
    if (!onLand(x, y) && !deck.has(f) && (await r.hDel(k, f)) === 1) n++;
  }
  const refund = Object.fromEntries(Object.entries(BELT.cost).map(([id, c]) => [id, c * n]));
  for (const [id, c] of Object.entries(refund)) if (c) await addResourceToInventory(userId, id, c);
  return n ? refund : {};
}

const ID = /^[a-z0-9]{6,16}$/;

/** Забрати все зі скрині в рюкзак. */
export async function collectCrate(userId, id) {
  if (typeof id !== "string" || !ID.test(id)) throw badRequest("Невідома скриня.");
  return withBelts(
    userId,
    async (owner) => {
      const r = getRedis();
      const key = decoKey(owner);
      const item = parse(await r.hGet(key, id));
      if (!item || item.k !== BELT_CRATE.kind) throw new GameError(404, "not_found", "Тут немає скрині.");
      const got = Object.fromEntries(Object.entries(item.f ?? {}).filter(([, n]) => n > 0));
      if (!Object.keys(got).length) throw conflict("empty", "📦 Скриня ще порожня — стрічка везе.");
      await r.hSet(key, id, JSON.stringify({ ...item, f: {} }));
      for (const [res, n] of Object.entries(got)) await addResourceToInventory(userId, res, n);
      return { got };
    },
    id
  );
}

/** Забрати з обробника все готове, що чекає на вихід (коли стрічки з нього нема чи вона стоїть). */
export async function collectProcessor(userId, id) {
  if (typeof id !== "string" || !ID.test(id)) throw badRequest("Невідома будівля.");
  return withBelts(
    userId,
    async (owner) => {
      const r = getRedis();
      const key = decoKey(owner);
      const item = parse(await r.hGet(key, id));
      if (!item || !isProcessor(item.k)) throw new GameError(404, "not_found", "Тут немає обробника.");
      /** @type {Record<string, number>} */
      const got = {};
      for (const [, res] of item.o ?? []) if (typeof res === "string") got[res] = (got[res] ?? 0) + 1;
      if (!Object.keys(got).length) throw conflict("empty", "Готового ще нема.");
      await r.hSet(key, id, JSON.stringify({ ...item, o: [] }));
      for (const [res, n] of Object.entries(got)) await addResourceToInventory(userId, res, n);
      return { got };
    },
    id
  );
}

/** Для каталогу. */
export function beltsCatalog() {
  return {
    cost: BELT.cost,
    max: BELT.max,
    gapSec: BELT.gapMs / 1000,
    speed: BELT.speed,
    crateCap: BELT_CRATE.cap,
    crate: BELT_CRATE.kind,
    // Хто з будівель конвеєра джерело, хто приймач (обробник — і те, і те).
    machines: Object.fromEntries(Object.entries(MACHINES).map(([k, m]) => [k, { src: !!m.src, sink: !!m.sink }])),
    // Обробники за видом: скільки ріже, Вт·год за річ, місця на столі й на виході.
    processors: Object.fromEntries(
      Object.values(PROCESSORS).map((p) => [p.kind, { kind: p.kind, cutSec: p.cutMs / 1000, energy: p.energy, inCap: p.inCap, outCap: p.outCap }])
    ),
  };
}
