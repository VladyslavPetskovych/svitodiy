import { getRedis } from "./redisClient.js";

/**
 * Нагадування «острів повний» (раз на день, коли все, що працює саме, наповнилось і стоїть).
 * Саму перевірку й надсилання робить сервер гри (server/src/game/fullReminder.js) — лише там є логіка
 * острова; тут — спільне з ботом: ключ «не нагадувати», кнопки й обробники натискань у чаті.
 */
export const CB_FULL_REMIND_OFF = "fullremind_off";
export const CB_FULL_REMIND_ON = "fullremind_on";

/** Гравець вимкнув нагадування «острів повний». */
export const fullRemindOffKey = (userId) => `svitodiy:fullremind:off:${userId}`;

/**
 * Кнопки під нагадуванням: на острів (Mini App, якщо задано MINIAPP_URL) і вимкнути / увімкнути знову.
 * @param {boolean} [off] нагадування вже вимкнені — кнопка вмикає знову
 */
export function fullRemindKeyboard(off = false) {
  const url = process.env.MINIAPP_URL;
  const row = [];
  if (url) row.push({ text: "🎮 На острів", web_app: { url } });
  row.push(
    off
      ? { text: "🔔 Нагадувати знову", callback_data: CB_FULL_REMIND_ON }
      : { text: "🔕 Не нагадувати", callback_data: CB_FULL_REMIND_OFF }
  );
  return { inline_keyboard: [row] };
}

/** @param {import("telegraf").Telegraf} bot */
export function registerFullRemindHandlers(bot) {
  const toggle = (off) => async (ctx) => {
    const userId = ctx.from?.id;
    if (userId == null) return ctx.answerCbQuery();
    if (off) await getRedis().set(fullRemindOffKey(userId), "1");
    else await getRedis().del(fullRemindOffKey(userId));
    await ctx.answerCbQuery({ text: off ? "Гаразд, більше не нагадуватиму" : "Нагадуватиму, коли острів наповниться" });
    try {
      await ctx.editMessageReplyMarkup(fullRemindKeyboard(off));
    } catch {
      /* повідомлення застаре — не страшно */
    }
  };
  bot.action(CB_FULL_REMIND_OFF, toggle(true));
  bot.action(CB_FULL_REMIND_ON, toggle(false));
}
