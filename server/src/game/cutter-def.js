import { getFishMeta, rollCookDrops } from "../bot.js";

/**
 * Обробники конвеєра (лише Mini App): стрічка привозить своє, ніж чи щелепи розбирають, а все, що вийшло,
 * будівля кладе на стрічку далі (belt-sim.js: вихід — будь-яка стрічка поруч, що дивиться геть від будівлі)
 * або чекає, поки заберуть тапом.
 *
 * Працюють лише від струму: кабель до мережі з акумулятором, energy Вт·год за кожну річ.
 *
 * Налаштування й чиста логіка без залежностей від решти гри (decor.js і belts.js беруть звідси
 * без кругових імпортів). Сам конвеєр — у belts.js / belt-sim.js: обробник там і приймач (як скриня),
 * і джерело (як шахта).
 *
 * Запис декору (decoKey):
 *   in  — що на столі в черзі [[коли доїхало, id]]; разом із тим, що під ножем і що вже їде стрічкою, — не більше inCap;
 *   cut — [коли почав, id] — що зараз під ножем (за cutMs буде готове);
 *   o   — готове, що чекає на вихід [[коли готове, id]]; набралось outCap — ніж стоїть, поки не розвантажать;
 *   cn  — скільки вже розібрано (зерно кубика: прогноз для Mini App збігається з тим, що потім зарахують).
 */
export const FISH_CUTTER = {
  kind: "fish_cutter",
  foot: [4, 2],
  cutMs: 4000,
  // Електричний тесак і транспортер — ненажерливі: Вт·год з акумуляторів своєї мережі за кожну рибу
  // (рибальська хата бере 1 за рибу; повний акумулятор, 50 Вт·год, — це 10 риб).
  energy: 5,
  inCap: 6,
  outCap: 30,
};

/** Чи це риба (лише її рибообробня бере зі стрічки). */
export const isFish = (id) => !!getFishMeta(id);

/**
 * Каменедробарка — пара до рибообробні: стрічка привозить камінь із шахти, щелепи дроблять його, а все,
 * що було в породі (STONE_DROPS: уламки скла, брухт, старі монети, мушлі-скам'янілості, рідше срібло, кварц
 * і обсидіан), їде далі стрічкою. Записи декору — ті самі поля, що й у рибообробні.
 */
export const STONE_CRUSHER = {
  kind: "stone_crusher",
  foot: [4, 2],
  cutMs: 3000,
  energy: 3,
  inCap: 8,
  outCap: 30,
};

/** Що трапляється в одному камені (ваговий вибір). Каменю серед них нема — по колу нічого не їздить. */
export const STONE_DROPS = [
  { id: "glass_shard", weight: 24 },
  { id: "metal_scrap", weight: 22 },
  { id: "old_coin", weight: 12 },
  { id: "shell", weight: 12 },
  { id: "silver_piece", weight: 5 },
  { id: "quartz", weight: 4 },
  { id: "obsidian", weight: 1 },
];
/** Шанс, що з каменя випаде ще одна річ (друга — так само з таблиці). */
export const STONE_EXTRA = 0.25;

/** Що всередині одного каменю: { id: кількість }. rand — кубик (belt-sim.js дає з зерном). */
export function rollStoneDrops(rand = Math.random) {
  const total = STONE_DROPS.reduce((s, e) => s + e.weight, 0);
  const pick = () => {
    let r = rand() * total;
    for (const e of STONE_DROPS) if ((r -= e.weight) < 0) return e.id;
    return STONE_DROPS[STONE_DROPS.length - 1].id;
  };
  /** @type {Record<string, number>} */
  const out = {};
  const n = rand() < STONE_EXTRA ? 2 : 1;
  for (let i = 0; i < n; i++) {
    const id = pick();
    out[id] = (out[id] ?? 0) + 1;
  }
  return out;
}

/**
 * Усі обробники конвеєра за видом декору: що беруть зі стрічки (accepts) і що з того виходить (roll(rand)).
 * belts.js і decor.js працюють з ними однаково — новий обробник досить додати сюди (і в DECOR / Mini App).
 */
export const PROCESSORS = {
  [FISH_CUTTER.kind]: { ...FISH_CUTTER, accepts: isFish, roll: (rand) => rollCookDrops(rand) },
  [STONE_CRUSHER.kind]: { ...STONE_CRUSHER, accepts: (id) => id === "stone", roll: (rand) => rollStoneDrops(rand) },
};

/** Чи це обробник (рибообробня, каменедробарка). */
export const isProcessor = (k) => !!PROCESSORS[k];

/** Що повернути, коли обробник розбирають: що лежало на столі, що було під ножем, і все готове. */
export function cutterRefund(item) {
  /** @type {Record<string, number>} */
  const out = {};
  const all = [...(item?.in ?? []), ...(item?.o ?? []), ...(Array.isArray(item?.cut) ? [item.cut] : [])];
  for (const [, id] of all) if (typeof id === "string") out[id] = (out[id] ?? 0) + 1;
  return out;
}
