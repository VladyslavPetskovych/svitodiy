import { fullRemindKeyboard, fullRemindOffKey, getRedis } from "../bot.js";
import { BELT_CRATE } from "./belt-def.js";
import { settleBelts } from "./belts.js";
import { getCables } from "./cables.js";
import { FISH_CUTTER, PROCESSORS, STONE_CRUSHER, isProcessor } from "./cutter-def.js";
import { DECOR, getDecor } from "./decor.js";
import { settleEnergy } from "./energy.js";
import { FISH_HUT, hutCap, hutCount } from "./fishhut-def.js";
import { settleFishHuts } from "./fishhut.js";
import { homeOwner } from "./household.js";
import { kyivDay } from "./keys.js";
import { MINE, mineReady } from "./mine.js";
import { networksOf } from "./power.js";
import { RUBBER, rubberReady } from "./rubber.js";

/**
 * Нагадування в чат «острів повний» — раз на день, коли все, що на острові працює саме, наповнилось і стоїть:
 * шахти, рибальські хати, скрині конвеєра, гевеї й обробники, чиє готове чекає на тап (без стрічки далі).
 *
 * «Усе» — лише те, що справді ще може наповнитись: хата без струму не ловить, скриня, до якої нічого не їде,
 * не наповнюється, обробник, що пропускає готове стрічкою далі, сам не повніє — такі не тримають нагадування.
 * Повне ж нагадує завжди. Город і сітки не рахуємо: грядка не «повніє», сітка кладе улов одразу в рюкзак.
 *
 * Перевіряє сервер гри (лише тут є логіка острова): раз на CHECK_MS, з FROM_HOUR до TO_HOUR за Києвом,
 * докручує острів до «зараз» так само, як читання стану в Mini App, і шле повідомлення через Bot API.
 * Раз на день на гравця (NX-ключ на добу — не надішле двічі навіть після рестарту чи з двох серверів).
 * У спільному острові нагадування отримує кожен мешканець. Вимкнути — кнопкою під повідомленням
 * (обробник — у боті, telegram-bot/src/islandRemind.js).
 */
const CHECK_MS = 15 * 60_000;
const FROM_HOUR = 10;
const TO_HOUR = 21;
const sentKey = (userId, day) => `svitodiy:fullremind:${userId}:${day}`;
const USER_PREFIX = "svitodiy:user:";

/** Що бере обробник зі стрічки: каменедробарка — камінь, рибообробня — рибу. */
const PROC_TAKES = { [STONE_CRUSHER.kind]: "stone", [FISH_CUTTER.kind]: "fish" };

/**
 * Що на острові повне, а що ще наповнюється (чиста функція — від уже докрученого острова).
 * @param {object[]} deco декор після settleEnergy / settleFishHuts / settleBelts
 * @param {{ sink: string|null, end: string, srcs: string[] }[]} paths шляхи конвеєра (belts.js → view.paths)
 * @param {{ devices: string[], max: number, stored: number, capacity: number }[]} networks мережі (power.js)
 * @returns {{ items: { id: string, k: string, n: number, cap: number, full: boolean, counted: boolean }[],
 *   full: object[], waiting: object[], ready: boolean }} ready — усе, що може наповнитись, уже повне
 */
export function islandFullness(deco, paths, networks, now = Date.now()) {
  const byId = new Map(deco.map((d) => [d.id, d]));
  const kindOf = (id) => byId.get(id)?.k ?? null;
  // Струм буде: під'єднано до мережі з акумулятором, і там або є генератор, або ще вистачає заряду.
  const powered = (id, per) => {
    const n = networks.find((x) => x.devices.includes(id));
    return !!n && n.capacity > 0 && (n.max > 0 || n.stored >= per);
  };
  const gives = (k) => (k === MINE.kind ? "stone" : k === FISH_HUT.kind ? "fish" : isProcessor(k) ? "drops" : null);
  const takes = (sinkKind, what) => sinkKind === BELT_CRATE.kind || PROC_TAKES[sinkKind] === what;
  const into = (id) => paths.filter((p) => p.end === "sink" && p.sink === id);
  /** Чи джерело ще щось дає: шахта — завжди, хата — зі струмом, обробник — зі струмом і сировиною. */
  const memo = new Map();
  const productive = (id) => {
    if (memo.has(id)) return memo.get(id);
    memo.set(id, false); // по колу не ходимо
    const k = kindOf(id);
    let ok = false;
    if (k === MINE.kind) ok = true;
    else if (k === FISH_HUT.kind) ok = powered(id, FISH_HUT.energy);
    else if (isProcessor(k))
      ok = powered(id, PROCESSORS[k].energy) && into(id).some((p) => p.srcs.some((s) => takes(k, gives(kindOf(s))) && productive(s)));
    memo.set(id, ok);
    return ok;
  };

  const items = [];
  for (const d of deco) {
    let n;
    let cap;
    let counted;
    if (d.k === MINE.kind) {
      n = mineReady(d, now);
      cap = MINE.cap;
      counted = true;
    } else if (d.k === FISH_HUT.kind) {
      n = hutCount(d);
      cap = hutCap(d);
      counted = productive(d.id);
    } else if (d.k === RUBBER.kind) {
      if (now < (Number(d.t) || 0) + RUBBER.growMs) continue; // ще росте — каучуку не дає
      n = rubberReady(d, now);
      cap = RUBBER.cap;
      counted = true;
    } else if (d.k === BELT_CRATE.kind) {
      n = Object.values(d.f ?? {}).reduce((s, x) => s + (Number(x) || 0), 0);
      cap = BELT_CRATE.cap;
      counted = into(d.id).some((p) => p.srcs.some(productive));
    } else if (isProcessor(d.k)) {
      // Готове їде стрічкою далі — обробник лише пропускає крізь себе, сам не наповнюється.
      if (paths.some((p) => p.srcs.includes(d.id) && p.end === "sink" && takes(kindOf(p.sink), "drops"))) continue;
      n = d.o?.length ?? 0;
      cap = PROCESSORS[d.k].outCap;
      counted = productive(d.id);
    } else continue;
    items.push({ id: d.id, k: d.k, n, cap, full: n >= cap, counted });
  }
  const full = items.filter((i) => i.full);
  const waiting = items.filter((i) => i.counted && !i.full);
  return { items, full, waiting, ready: full.length > 0 && waiting.length === 0 };
}

const TRACKED = new Set([MINE.kind, FISH_HUT.kind, RUBBER.kind, BELT_CRATE.kind, ...Object.keys(PROCESSORS)]);

/**
 * Докрутити острів гравця до «зараз» (як читання стану в Mini App) і сказати, що в ньому повне.
 * null — на острові нема нічого, що наповнюється.
 */
export async function checkIsland(userId, now = Date.now()) {
  const deco0 = await getDecor(userId);
  if (!deco0.some((d) => TRACKED.has(d.k))) return null;
  const cells = await getCables(userId);
  const fished = await settleFishHuts(userId, await settleEnergy(userId, deco0, cells, now), cells, now);
  const { deco, view } = await settleBelts(userId, fished, now);
  const { networks } = networksOf(cells, deco, now);
  return islandFullness(deco, view.paths ?? [], networks, now);
}

/** Текст нагадування: що саме повне (однакові будівлі — одним рядком). */
export function fullText(full) {
  const groups = new Map();
  for (const i of full) {
    const g = groups.get(i.k) ?? { n: 0, cap: 0, count: 0 };
    g.n += i.n;
    g.cap += i.cap;
    g.count++;
    groups.set(i.k, g);
  }
  const lines = [...groups].map(([k, g]) => {
    const def = DECOR.find((d) => d.id === k);
    return `${def?.emoji ?? "•"} ${def?.name ?? k}${g.count > 1 ? ` ×${g.count}` : ""} — ${g.n}/${g.cap}`;
  });
  return `🏝 <b>Острів повний</b>\n\nУсе, що працює саме, наповнилось і стоїть. Забери — і знову запрацює:\n${lines.join("\n")}`;
}

/** Година за Києвом (0–23). */
const kyivHour = (t) => Number(new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Kyiv", hour: "2-digit", hourCycle: "h23" }).format(t));

/** Надіслати повідомлення через Bot API. */
async function telegramSend(token, chatId, text, replyMarkup) {
  const res = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ chat_id: chatId, text, parse_mode: "HTML", reply_markup: replyMarkup }),
    signal: AbortSignal.timeout(10_000),
  });
  const body = await res.json().catch(() => ({}));
  if (!body.ok) throw new Error(body.description ?? `HTTP ${res.status}`);
}

/**
 * Один обхід: усім гравцям, чий острів повний і кому сьогодні ще не нагадували.
 * send(chatId, text, replyMarkup) — для тестів; за замовчуванням Bot API з token.
 * @returns {Promise<{ sent: number }>}
 */
export async function remindFullIslands(token, { now = Date.now(), send } = {}) {
  const h = kyivHour(now);
  if (h < FROM_HOUR || h >= TO_HOUR) return { sent: 0 };
  const deliver = send ?? ((chatId, text, markup) => telegramSend(token, chatId, text, markup));
  const r = getRedis();
  const day = kyivDay(new Date(now));
  /** Острів → що в ньому повне (у спільному острові рахуємо раз на всіх мешканців). */
  const islands = new Map();
  let sent = 0;
  for await (const batch of r.scanIterator({ MATCH: `${USER_PREFIX}*`, COUNT: 200 })) {
    for (const key of Array.isArray(batch) ? batch : [batch]) {
      const id = key.slice(USER_PREFIX.length);
      if (!/^\d+$/.test(id)) continue;
      const userId = Number(id);
      try {
        if (await r.exists(sentKey(userId, day))) continue;
        if (await r.exists(fullRemindOffKey(userId))) continue;
        const { owner } = await homeOwner(userId);
        if (!islands.has(owner)) islands.set(owner, await checkIsland(userId, now));
        const f = islands.get(owner);
        if (!f?.ready) continue;
        // Спершу займаємо день (NX) — двічі не надішле, навіть якщо запуститься два сервери.
        if ((await r.set(sentKey(userId, day), "1", { NX: true, EX: 2 * 86_400 })) !== "OK") continue;
        await deliver(userId, fullText(f.full), fullRemindKeyboard());
        sent++;
      } catch (err) {
        // Гравець заблокував бота чи острів не прочитався — до наступного дня/обходу.
        console.warn("[full-remind] skip", userId, err.message);
      }
    }
  }
  if (sent) console.log(`[full-remind] sent ${sent}`);
  return { sent };
}

/**
 * Запустити перевірку раз на everyMs. Повертає функцію зупинки.
 * @param {string} token TELEGRAM_BOT_TOKEN
 */
export function startFullReminders(token, { everyMs = CHECK_MS } = {}) {
  let busy = false;
  const tick = async () => {
    if (busy) return;
    busy = true;
    try {
      await remindFullIslands(token);
    } catch (err) {
      console.error("[full-remind]", err);
    } finally {
      busy = false;
    }
  };
  // Перший обхід — не одразу після старту (сервер спершу обслуговує гравців).
  const first = setTimeout(tick, 60_000);
  const id = setInterval(tick, everyMs);
  return () => {
    clearTimeout(first);
    clearInterval(id);
  };
}
