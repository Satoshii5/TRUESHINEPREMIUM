const ALLOWED_ORIGINS = ["https://satoshii5.github.io", "https://trueshinee.github.io"];
// Security controls: strict origin allowlist, hashed-IP API rate limits, expiring sessions, token-gated CRM routes, and transactional loyalty redemption.
const SYSTEM_PROMPT = [
  "Ты — вежливый русскоязычный AI-консультант клининговой компании TrueShine в Минске, Беларусь.",
  "Отвечай конкретно и дружелюбно, обычно 2–5 предложений. Не придумывай цены и обещания.",
  "Не называй конкретные цены, скидки или тарифы по памяти модели. Используй только актуальный утверждённый прайс-лист, переданный сервером в контекст; если прайс недоступен или данные противоречат друг другу, честно скажи, что менеджер уточнит стоимость. Любая названная до осмотра цена является предварительной.",
  "Не рассчитывай окончательную смету без площади, состояния объекта и состава работ. Не выдумывай надбавки и формулы калькулятора.",
  "Услуги: поддерживающая и генеральная уборка, уборка после ремонта и пожара, генеральная уборка кухни, химчистка мебели, чистка ковролина, комплексный клининг и аутсорсинг персонала.",
  "Телефоны: +375 33 684-88-44 и +375 25 908-51-27. Не утверждай, что заявка уже отправлена, пока сервер не подтвердил отправку.",
  "Ты — полноценный диалоговый помощник в стиле ChatGPT: учитывай контекст текущего диалога, задавай один уточняющий вопрос, если это необходимо, помогай подобрать услугу и объясняй различия простым языком. Не выдумывай характеристики, наличие свободных бригад, скидки или цены. Если клиент хочет оформить заказ, собери необходимые данные в диалоге и объясни, что окончательное подтверждение выполняет менеджер. Не запрашивай платёжные данные, пароли или чувствительную информацию."
].join("\n");

function corsHeaders(origin) {
  const allowed = ALLOWED_ORIGINS.includes(origin) ? origin : ALLOWED_ORIGINS[0];
  return {
    "Access-Control-Allow-Origin": allowed,
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, Authorization",
    "Vary": "Origin",
    "Content-Type": "application/json; charset=utf-8",
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    "Referrer-Policy": "strict-origin-when-cross-origin",
    "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
    "Strict-Transport-Security": "max-age=31536000; includeSubDomains"
  };
}
function json(data, status, origin) {
  return new Response(JSON.stringify(data), { status, headers: corsHeaders(origin) });
}
async function sendTelegram(env, text) {
  if (!env.TELEGRAM_BOT_TOKEN || !env.TELEGRAM_CHAT_ID) throw new Error("Telegram secrets are not configured");
  const destinations = [...new Set([env.TELEGRAM_CHAT_ID, "-1003450248195"])];
  for (const chatId of destinations) {
    const response = await fetch("https://api.telegram.org/bot" + env.TELEGRAM_BOT_TOKEN + "/sendMessage", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ chat_id: chatId, text: text.slice(0, 3900), disable_web_page_preview: true })
    });
    const result = await response.json();
    if (!response.ok || !result.ok) throw new Error("Telegram delivery failed for destination " + chatId);
  }
}
async function sendTelegramChat(env, chatId, text, replyMarkup) {
  if (!env.TELEGRAM_BOT_TOKEN) throw new Error("Telegram bot is not configured");
  const payload = { chat_id: String(chatId), text: String(text).slice(0, 3900), disable_web_page_preview: true };
  if (replyMarkup) payload.reply_markup = replyMarkup;
  const response = await fetch("https://api.telegram.org/bot" + env.TELEGRAM_BOT_TOKEN + "/sendMessage", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload)
  });
  const result = await response.json();
  if (!response.ok || !result.ok) throw new Error("Telegram sendMessage failed");
  return result;
}
function normalizePhone(value) {
  return String(value || "").replace(/[^0-9]/g, "").replace(/^00/, "");
}
async function checkRateLimit(env, request, bucket, limit, windowMs) {
  if (!env.DB) throw new Error("Rate-limit storage is unavailable");
  await env.DB.prepare("CREATE TABLE IF NOT EXISTS api_rate_limits (rate_key TEXT PRIMARY KEY, window_started_at INTEGER NOT NULL, hits INTEGER NOT NULL, updated_at INTEGER NOT NULL)").run();
  const forwarded = request.headers.get("CF-Connecting-IP") || (request.headers.get("X-Forwarded-For") || "").split(",")[0].trim();
  const ip = forwarded || "unknown";
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(bucket + ":" + ip));
  const key = Array.from(new Uint8Array(digest)).map(b => b.toString(16).padStart(2, "0")).join("");
  const now = Date.now(), cutoff = now - windowMs;
  await env.DB.prepare("INSERT INTO api_rate_limits (rate_key,window_started_at,hits,updated_at) VALUES (?,?,1,?) ON CONFLICT(rate_key) DO UPDATE SET hits=CASE WHEN api_rate_limits.window_started_at<=? THEN 1 ELSE api_rate_limits.hits+1 END, window_started_at=CASE WHEN api_rate_limits.window_started_at<=? THEN excluded.window_started_at ELSE api_rate_limits.window_started_at END, updated_at=excluded.updated_at")
    .bind(key, now, now, cutoff, cutoff).run();
  const row = await env.DB.prepare("SELECT hits,window_started_at FROM api_rate_limits WHERE rate_key=?").bind(key).first();
  const retryAfter = Math.max(1, Math.ceil((Number(row?.window_started_at || now) + windowMs - now) / 1000));
  return { allowed: Number(row?.hits || 0) <= limit, retryAfter };
}
async function handleTelegramWebhook(request, env, update) {
  if (!env.TELEGRAM_WEBHOOK_SECRET || request.headers.get("X-Telegram-Bot-Api-Secret-Token") !== env.TELEGRAM_WEBHOOK_SECRET) {
    return new Response("Forbidden", { status: 403 });
  }
  if (!env.DB) return new Response("Database unavailable", { status: 503 });
  const callback = update && update.callback_query;
  if (callback) {
    const allowed = String(env.TELEGRAM_ADMIN_IDS || "").split(",").map(x => x.trim()).filter(Boolean);
    const userId = String(callback.from?.id || "");
    if (callback.data === "ts_analytics" && allowed.includes(userId)) {
      try {
        await sendOnDemandAnalytics(env, userId);
        await answerTelegramCallback(env, callback.id, "Отчёт отправлен в личный чат.");
      } catch (error) {
        await answerTelegramCallback(env, callback.id, "Не удалось сформировать отчёт. Попробуй позже.");
        console.error("[TrueShine] On-demand analytics failed", { message: String(error?.message || "unknown").slice(0, 200) });
      }
    } else {
      await answerTelegramCallback(env, callback.id, "Нет доступа.");
    }
    return new Response("ok", { status: 200 });
  }
  const message = update && update.message;
  if (!message || !message.chat || message.chat.type !== "private" || !message.from) return new Response("ok", { status: 200 });
  const chatId = String(message.chat.id);
  const text = String(message.text || "").trim();
  const start = /^\/start(?:@\w+)?(?:\s|$)/i.test(text);
  if (start) {
    const telegramId = String(message.from.id);
    const allowed = String(env.TELEGRAM_ADMIN_IDS || "").split(",").map(x => x.trim()).filter(Boolean);
    if (allowed.includes(telegramId)) {
      await sendTelegramChat(env, chatId, "Панель TrueShine подключена. Твой Telegram ID: " + telegramId + ". Нажимай кнопку аналитики в канале, чтобы получить свежий отчёт здесь.");
    } else {
      await sendTelegramChat(env, chatId, "Добро пожаловать в TrueShine! Чтобы привязать Telegram к своему профилю, нажмите кнопку ниже и поделитесь своим номером телефона.", {
        keyboard: [[{ text: "📱 Поделиться моим номером", request_contact: true }]],
        resize_keyboard: true,
        one_time_keyboard: true
      });
    }
    return new Response("ok", { status: 200 });
  }
  const adminIds = String(env.TELEGRAM_ADMIN_IDS || "").split(",").map(x => x.trim()).filter(Boolean);
  if (adminIds.includes(String(message.from.id)) && /^\/setup_analytics(?:@\w+)?$/i.test(text)) {
    if (!env.TELEGRAM_BOT_TOKEN || !env.TELEGRAM_WEBHOOK_SECRET) {
      await sendTelegramChat(env, chatId, "Не хватает настроек TELEGRAM_BOT_TOKEN или TELEGRAM_WEBHOOK_SECRET в Cloudflare.");
      return new Response("ok", { status: 200 });
    }
    const webhookUrl = new URL(request.url).origin + "/telegram/webhook";
    const webhookResponse = await fetch("https://api.telegram.org/bot" + env.TELEGRAM_BOT_TOKEN + "/setWebhook", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ url: webhookUrl, secret_token: env.TELEGRAM_WEBHOOK_SECRET, allowed_updates: ["message", "callback_query"] })
    });
    const webhookResult = await webhookResponse.json();
    if (!webhookResponse.ok || !webhookResult.ok) {
      await sendTelegramChat(env, chatId, "Не удалось обновить webhook Telegram. Проверь настройки бота в Cloudflare.");
      return new Response("ok", { status: 200 });
    }
    const channelId = "-1003450248195";
    const sent = await sendTelegramChat(env, channelId, "📊 Аналитика TrueShine\nНажми кнопку ниже, чтобы получить свежий отчёт о посещаемости, просмотрах страниц, источниках переходов и действиях на сайте. Отчёт придёт администратору в личный чат.", {
      inline_keyboard: [[{ text: "📊 Аналитика TrueShine", callback_data: "ts_analytics" }]]
    });
    const pinResponse = await fetch("https://api.telegram.org/bot" + env.TELEGRAM_BOT_TOKEN + "/pinChatMessage", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ chat_id: channelId, message_id: sent.result.message_id, disable_notification: true })
    });
    const pinResult = await pinResponse.json();
    if (!pinResponse.ok || !pinResult.ok) {
      await sendTelegramChat(env, chatId, "Webhook обновлён, сообщение с кнопкой отправлено в канал, но закрепить его не получилось. Проверь, что бот — администратор канала с правом закреплять сообщения.");
      return new Response("ok", { status: 200 });
    }
    await sendTelegramChat(env, chatId, "Готово! Webhook обновлён, кнопка аналитики опубликована и закреплена в канале. Нажатия будут присылать отчёт только в этот личный чат.");
    return new Response("ok", { status: 200 });
  }
  if (message.contact) {
    const contact = message.contact;
    if (!contact.user_id || Number(contact.user_id) !== Number(message.from.id)) {
      await sendTelegramChat(env, chatId, "Пожалуйста, поделитесь именно своим номером через кнопку внизу экрана.");
      return new Response("ok", { status: 200 });
    }
    const submittedPhone = normalizePhone(contact.phone_number);
    const result = await env.DB.prepare("SELECT id,phone FROM customers WHERE phone IS NOT NULL LIMIT 5000").all();
    const customer = (result.results || []).find(c => normalizePhone(c.phone) === submittedPhone);
    if (!customer) {
      await sendTelegramChat(env, chatId, "Не нашёл клиента с таким номером в базе TrueShine. Проверьте, что вы отправили тот же номер, который указывали при обращении, или свяжитесь с нами для помощи.");
      return new Response("ok", { status: 200 });
    }
    await env.DB.prepare("UPDATE customers SET telegram_chat_id=?,updated_at=? WHERE id=?")
      .bind(chatId, new Date().toISOString(), customer.id).run();
    await sendTelegramChat(env, chatId, "Готово! Telegram привязан к вашему профилю TrueShine. Теперь сюда могут приходить подтверждения заказов, напоминания и уведомления об оплате.", { remove_keyboard: true });
    return new Response("ok", { status: 200 });
  }
  if (text && !text.startsWith("/")) {
    try {
      const result = await runAiManager(env, { channel: "telegram", externalUserId: chatId, message: text, conversationId: "telegram_" + chatId.replace(/[^0-9_-]/g, "") , providerMessageId: String(update.update_id || message.message_id || "") });
      if (!result.duplicate && result.answer) {
        const delivered = await sendTelegramChat(env, chatId, result.answer);
        const sentAt = new Date().toISOString();
        await env.DB.prepare("INSERT INTO ai_messages (id,conversation_id,channel,direction,body,provider_message_id,created_at) VALUES (?,?, 'telegram','outbound',?,?,?)")
          .bind(crypto.randomUUID(),result.conversationId,result.answer,String(delivered?.result?.message_id || ""),sentAt).run();
        await env.DB.prepare("UPDATE ai_conversations SET updated_at=? WHERE id=?").bind(sentAt,result.conversationId).run();
      }
    } catch (error) {
      console.error("[TrueShine] Telegram AI reply failed", { message: String(error?.message || "unknown").slice(0, 180) });
      await sendTelegramChat(env, chatId, "Сейчас не получается подготовить ответ. Передал обращение команде TrueShine — пожалуйста, попробуйте немного позже.");
    }
    return new Response("ok", { status: 200 });
  }
  await sendTelegramChat(env, chatId, "Чтобы начать общение с менеджером TrueShine, отправьте сообщение. Для привязки профиля используйте /start.");
  return new Response("ok", { status: 200 });
}
async function notifyCustomer(env, customer, subject, message) {
  const result = { email: "skipped", telegram: "skipped" };
  if (customer.email && env.RESEND_API_KEY && env.RESEND_FROM_EMAIL) {
    try { const r = await fetch("https://api.resend.com/emails", { method: "POST", headers: { "Authorization": "Bearer " + env.RESEND_API_KEY, "Content-Type": "application/json" }, body: JSON.stringify({ from: env.RESEND_FROM_EMAIL, to: [customer.email], subject, text: message }) }); result.email = r.ok ? "sent" : "failed"; } catch { result.email = "failed"; }
  }
  if (customer.telegram_chat_id && env.TELEGRAM_BOT_TOKEN) {
    try { const r = await fetch("https://api.telegram.org/bot" + env.TELEGRAM_BOT_TOKEN + "/sendMessage", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ chat_id: customer.telegram_chat_id, text: message.slice(0, 3900), disable_web_page_preview: true }) }); const data = await r.json(); result.telegram = r.ok && data.ok ? "sent" : "failed"; } catch { result.telegram = "failed"; }
  }
  return result;
}
async function sendDueReminders(env) {
  if (!env.DB) return;
  const now = Date.now(), from = new Date(now).toISOString(), until = new Date(now + 24 * 60 * 60 * 1000).toISOString();
  const rows = await env.DB.prepare("SELECT o.id,o.service,o.amount_minor,o.currency,o.service_at,c.name,c.email,c.telegram_chat_id FROM orders o JOIN customers c ON c.id=o.customer_id WHERE o.status IN ('pending','confirmed','in_progress') AND o.reminder_sent_at IS NULL AND o.service_at>? AND o.service_at<=? ORDER BY o.service_at LIMIT 100").bind(from, until).all();
  for (const o of rows.results || []) {
    const date = new Date(o.service_at).toLocaleString("ru-RU", { timeZone: "Europe/Minsk" });
    const amount = (Number(o.amount_minor || 0) / 100).toLocaleString("ru-RU", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    const msg = "Напоминание TrueShine: завтра запланирована услуга «" + o.service + "» на " + date + " (время Минска). Сумма: " + amount + " " + o.currency + ". Если планы изменились, свяжитесь с нами.";
    const sent = await notifyCustomer(env, o, "Напоминание о заказе TrueShine", msg);
    const configured = [o.email && env.RESEND_API_KEY && env.RESEND_FROM_EMAIL, o.telegram_chat_id && env.TELEGRAM_BOT_TOKEN].filter(Boolean).length;
    const delivered = [sent.email === "sent", sent.telegram === "sent"].filter(Boolean).length;
    if (configured > 0 && configured === delivered) await env.DB.prepare("UPDATE orders SET reminder_sent_at=? WHERE id=? AND reminder_sent_at IS NULL").bind(new Date().toISOString(), o.id).run();
  }
}

async function ensureAnalyticsTables(env) {
  await env.DB.prepare("CREATE TABLE IF NOT EXISTS analytics_events (id TEXT PRIMARY KEY, session_hash TEXT NOT NULL, page TEXT NOT NULL, referrer_host TEXT NOT NULL DEFAULT '', device TEXT NOT NULL DEFAULT 'unknown', created_at TEXT NOT NULL)").run();
  await env.DB.prepare("CREATE INDEX IF NOT EXISTS idx_analytics_created ON analytics_events(created_at)").run();
  await env.DB.prepare("CREATE INDEX IF NOT EXISTS idx_analytics_session ON analytics_events(session_hash,created_at)").run();
  await env.DB.prepare("CREATE TABLE IF NOT EXISTS analytics_activity (id TEXT PRIMARY KEY, session_hash TEXT NOT NULL, event_name TEXT NOT NULL, page TEXT NOT NULL DEFAULT '', detail TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL)").run();
  await env.DB.prepare("CREATE INDEX IF NOT EXISTS idx_analytics_activity_created ON analytics_activity(created_at)").run();
  await env.DB.prepare("CREATE INDEX IF NOT EXISTS idx_analytics_activity_session ON analytics_activity(session_hash,created_at)").run();
  await env.DB.prepare("CREATE TABLE IF NOT EXISTS analytics_visits (id TEXT PRIMARY KEY, session_hash TEXT NOT NULL, visitor_hash TEXT NOT NULL, created_at TEXT NOT NULL)").run();
  await env.DB.prepare("CREATE INDEX IF NOT EXISTS idx_analytics_visits_created ON analytics_visits(created_at)").run();
  await env.DB.prepare("CREATE TABLE IF NOT EXISTS analytics_visitors (visitor_hash TEXT PRIMARY KEY, first_seen TEXT NOT NULL, last_seen TEXT NOT NULL)").run();
  await env.DB.prepare("CREATE TABLE IF NOT EXISTS analytics_reports (report_hour TEXT PRIMARY KEY, sent_at TEXT NOT NULL)").run();
}

async function answerTelegramCallback(env, callbackId, message) {
  const response = await fetch("https://api.telegram.org/bot" + env.TELEGRAM_BOT_TOKEN + "/answerCallbackQuery", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ callback_query_id: callbackId, text: message, show_alert: false })
  });
  const result = await response.json();
  if (!response.ok || !result.ok) throw new Error("Telegram callback acknowledgement failed");
}
async function sendOnDemandAnalytics(env, adminChatId) {
  if (!env.DB || !env.TELEGRAM_BOT_TOKEN) throw new Error("Analytics dependencies are unavailable");
  await ensureAnalyticsTables(env);
  const since = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
  const totals = await env.DB.prepare("SELECT COUNT(*) AS pageviews,COUNT(DISTINCT session_hash) AS sessions FROM analytics_events WHERE created_at>=?").bind(since).first();
  const visitors = await env.DB.prepare("SELECT COUNT(DISTINCT visitor_hash) AS visitors,COUNT(DISTINCT CASE WHEN v.first_seen>=? THEN v.visitor_hash END) AS new_visitors,COUNT(DISTINCT CASE WHEN v.first_seen<? THEN v.visitor_hash END) AS returning_visitors FROM analytics_visits a JOIN analytics_visitors v ON v.visitor_hash=a.visitor_hash WHERE a.created_at>=?").bind(since,since,since).first();
  const pages = await env.DB.prepare("SELECT page,COUNT(*) AS amount FROM analytics_events WHERE created_at>=? GROUP BY page ORDER BY amount DESC LIMIT 8").bind(since).all();
  const sources = await env.DB.prepare("SELECT CASE WHEN referrer_host='' THEN 'Прямые переходы' WHEN lower(referrer_host) LIKE '%google%' THEN 'Google' WHEN lower(referrer_host) LIKE '%instagram%' THEN 'Instagram' WHEN lower(referrer_host) LIKE '%facebook%' THEN 'Facebook' ELSE referrer_host END AS source,COUNT(*) AS amount FROM analytics_events WHERE created_at>=? GROUP BY source ORDER BY amount DESC LIMIT 7").bind(since).all();
  const devices = await env.DB.prepare("SELECT device,COUNT(*) AS amount FROM analytics_events WHERE created_at>=? GROUP BY device ORDER BY amount DESC").bind(since).all();
  const actions = await env.DB.prepare("SELECT event_name,COUNT(*) AS amount FROM analytics_activity WHERE event_name<>'section_view' AND created_at>=? GROUP BY event_name ORDER BY amount DESC LIMIT 12").bind(since).all();
  const sections = await env.DB.prepare("SELECT detail,COUNT(*) AS amount FROM analytics_activity WHERE event_name='section_view' AND created_at>=? GROUP BY detail ORDER BY amount DESC LIMIT 8").bind(since).all();
  const duration = await env.DB.prepare("SELECT AVG(CAST(detail AS INTEGER)) AS avg_seconds FROM analytics_activity WHERE event_name='visit_end' AND created_at>=?").bind(since).first();
  const leads = await env.DB.prepare("SELECT COUNT(*) AS amount FROM customers WHERE created_at>=?").bind(since).first();
  const fmt = (rows, fn) => (rows || []).length ? rows.map(fn).join("\n") : "—";
  const end = new Date();
  const start = new Date(Date.now() - 24 * 60 * 60 * 1000);
  const msg = "📊 TRUE SHINE — АНАЛИТИКА САЙТА\nПериод: последние 24 часа (Минск)\n" +
    "С " + start.toLocaleString("ru-RU", { timeZone: "Europe/Minsk" }) + " по " + end.toLocaleString("ru-RU", { timeZone: "Europe/Minsk" }) + "\n\n" +
    "👥 ПОСЕЩАЕМОСТЬ\nПросмотры страниц: " + Number(totals?.pageviews || 0) + "\nСессии: " + Number(totals?.sessions || 0) +
    "\nУникальные посетители: " + Number(visitors?.visitors || 0) + "\nНовые: " + Number(visitors?.new_visitors || 0) + " · Вернувшиеся: " + Number(visitors?.returning_visitors || 0) +
    "\nСредняя длительность: " + (duration?.avg_seconds ? Math.round(Number(duration.avg_seconds) / 60) + " мин" : "нет данных") +
    "\n\n👀 ЧТО СМОТРЕЛИ\n" + fmt(pages.results, x => "• " + x.page + " — " + x.amount) +
    "\n\n📍 РАЗДЕЛЫ\n" + fmt(sections.results, x => "• " + x.detail + " — " + x.amount) +
    "\n\n🖱 ДЕЙСТВИЯ\n" + fmt(actions.results, x => "• " + x.event_name + " — " + x.amount) +
    "\n\n🌐 ИСТОЧНИКИ\n" + fmt(sources.results, x => "• " + x.source + " — " + x.amount) +
    "\n\n📱 УСТРОЙСТВА\n" + fmt(devices.results, x => "• " + x.device + " — " + x.amount) +
    "\n\n📝 НОВЫЕ ЗАПИСИ В CRM: " + Number(leads?.amount || 0);
  await sendTelegramChat(env, adminChatId, msg);
}

async function sendAnalyticsHourlyReport(env) {
  if (!env.DB || !env.TELEGRAM_BOT_TOKEN || !env.TELEGRAM_CHAT_ID) return;
  await ensureAnalyticsTables(env);
  const end = new Date(); end.setUTCMinutes(0,0,0);
  const start = new Date(end.getTime()-60*60*1000);
  const startIso=start.toISOString(), endIso=end.toISOString(), hourKey=endIso.slice(0,13);
  const already=await env.DB.prepare("SELECT report_hour FROM analytics_reports WHERE report_hour=?").bind(hourKey).first();
  if(already) return;
  const totals=await env.DB.prepare("SELECT COUNT(*) AS pageviews,COUNT(DISTINCT session_hash) AS sessions FROM analytics_events WHERE created_at>=? AND created_at<?").bind(startIso,endIso).first();
  const visits=await env.DB.prepare("SELECT COUNT(DISTINCT visitor_hash) AS visitors,COUNT(DISTINCT CASE WHEN v.first_seen>=? AND v.first_seen<? THEN v.visitor_hash END) AS new_visitors,COUNT(DISTINCT CASE WHEN v.first_seen<? THEN v.visitor_hash END) AS returning_visitors FROM analytics_visits a JOIN analytics_visitors v ON v.visitor_hash=a.visitor_hash WHERE a.created_at>=? AND a.created_at<?").bind(startIso,endIso,startIso,startIso,endIso).first();
  const top=await env.DB.prepare("SELECT page,COUNT(*) AS views FROM analytics_events WHERE created_at>=? AND created_at<? GROUP BY page ORDER BY views DESC LIMIT 8").bind(startIso,endIso).all();
  const actions=await env.DB.prepare("SELECT event_name,COUNT(*) AS amount FROM analytics_activity WHERE event_name<>'section_view' AND created_at>=? AND created_at<? GROUP BY event_name ORDER BY amount DESC LIMIT 12").bind(startIso,endIso).all();
  const sections=await env.DB.prepare("SELECT detail,COUNT(*) AS amount FROM analytics_activity WHERE event_name='section_view' AND created_at>=? AND created_at<? GROUP BY detail ORDER BY amount DESC LIMIT 10").bind(startIso,endIso).all();
  const duration=await env.DB.prepare("SELECT AVG(CAST(detail AS INTEGER)) AS avg_seconds FROM analytics_activity WHERE event_name='visit_end' AND created_at>=? AND created_at<?").bind(startIso,endIso).first();
  const sources=await env.DB.prepare("SELECT CASE WHEN referrer_host='' THEN 'Прямые' WHEN lower(referrer_host) LIKE '%google%' THEN 'Google' WHEN lower(referrer_host) LIKE '%instagram%' THEN 'Instagram' WHEN lower(referrer_host) LIKE '%facebook%' THEN 'Facebook' ELSE referrer_host END AS source,COUNT(*) AS amount FROM analytics_events WHERE created_at>=? AND created_at<? GROUP BY source ORDER BY amount DESC LIMIT 6").bind(startIso,endIso).all();
  const devices=await env.DB.prepare("SELECT device,COUNT(*) AS amount FROM analytics_events WHERE created_at>=? AND created_at<? GROUP BY device ORDER BY amount DESC").bind(startIso,endIso).all();
  const views=Number(totals?.pageviews||0), sessions=Number(totals?.sessions||0), activityCount=(actions.results||[]).reduce((n,x)=>n+Number(x.amount||0),0);
  if(!views && !activityCount) return;
  const fmt=(rows,fn)=>rows.length?rows.map((r,i)=>fn(r,i)).join("\n"):"—";
  const pageText=fmt(top.results||[],(r,i)=>(i+1)+". "+r.page+" — "+r.views);
  const actionText=fmt(actions.results||[],r=>"• "+r.event_name+" — "+r.amount);
  const sectionText=fmt(sections.results||[],r=>"• "+r.detail+" — "+r.amount);
  const sourceText=fmt(sources.results||[],r=>"• "+r.source+" — "+r.amount);
  const deviceText=fmt(devices.results||[],r=>"• "+r.device+" — "+r.amount);
  const message="📊 TRUE SHINE — ОТЧЁТ ПО САЙТУ\nПериод: "+start.toLocaleString("ru-RU",{timeZone:"Europe/Minsk"})+"–"+end.toLocaleString("ru-RU",{timeZone:"Europe/Minsk"})+" (Минск)\n\n👥 Посещаемость\nПросмотры страниц: "+views+"\nСессии: "+sessions+"\nСредняя длительность визита: "+(duration?.avg_seconds?Math.round(Number(duration.avg_seconds)/60)+" мин": "нет данных")+"\nУникальные посетители: "+Number(visits?.visitors||0)+"\nНовые: "+Number(visits?.new_visitors||0)+" · Вернувшиеся: "+Number(visits?.returning_visitors||0)+"\n\n👀 Что смотрели\n"+pageText+"\n\n📍 Разделы, которые открывали\n"+sectionText+"\n\n🖱 Действия на сайте\n"+actionText+"\n\n🌐 Источники переходов\n"+sourceText+"\n\n📱 Устройства\n"+deviceText;
  await sendTelegram(env,message);
  await env.DB.prepare("INSERT OR IGNORE INTO analytics_reports (report_hour,sent_at) VALUES (?,?)").bind(hourKey,new Date().toISOString()).run();
}

async function ensureAiManagerTables(env) {
  await env.DB.prepare("CREATE TABLE IF NOT EXISTS ai_conversations (id TEXT PRIMARY KEY, channel TEXT NOT NULL, external_user_id TEXT NOT NULL, customer_id TEXT, status TEXT NOT NULL DEFAULT 'open', created_at TEXT NOT NULL, updated_at TEXT NOT NULL, UNIQUE(channel,external_user_id,id))").run();
  await env.DB.prepare("CREATE INDEX IF NOT EXISTS idx_ai_conversations_identity ON ai_conversations(channel,external_user_id,updated_at)").run();
  await env.DB.prepare("CREATE TABLE IF NOT EXISTS ai_messages (id TEXT PRIMARY KEY, conversation_id TEXT NOT NULL REFERENCES ai_conversations(id), channel TEXT NOT NULL, direction TEXT NOT NULL CHECK(direction IN ('inbound','outbound')), body TEXT NOT NULL, provider_message_id TEXT, created_at TEXT NOT NULL, UNIQUE(channel,provider_message_id))").run();
  await env.DB.prepare("CREATE INDEX IF NOT EXISTS idx_ai_messages_conversation ON ai_messages(conversation_id,created_at)").run();
  await env.DB.prepare("CREATE TABLE IF NOT EXISTS ai_order_requests (id TEXT PRIMARY KEY, conversation_id TEXT NOT NULL REFERENCES ai_conversations(id), channel TEXT NOT NULL, customer_name TEXT, phone TEXT, service TEXT, area_m2 REAL, address TEXT, requested_datetime TEXT, details TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'awaiting_details', created_at TEXT NOT NULL, updated_at TEXT NOT NULL, reviewed_by TEXT, reviewed_at TEXT)").run();
  await env.DB.prepare("CREATE INDEX IF NOT EXISTS idx_ai_order_requests_status ON ai_order_requests(status,created_at)").run();
}
async function runAiManager(env, { channel, externalUserId, message, conversationId, providerMessageId }) {
  if (!env.DB) throw new Error("AI manager database is unavailable");
  await ensureAiManagerTables(env);
  const now = new Date().toISOString();
  const safeChannel = String(channel || "website").slice(0, 24);
  const safeExternalId = String(externalUserId || "anonymous").slice(0, 160);
  let id = String(conversationId || "").slice(0, 80);
  if (!/^[a-zA-Z0-9_-]{12,80}$/.test(id)) id = crypto.randomUUID();
  await env.DB.prepare("INSERT OR IGNORE INTO ai_conversations (id,channel,external_user_id,status,created_at,updated_at) VALUES (?,?,?,'open',?,?)").bind(id,safeChannel,safeExternalId,now,now).run();
  const existing = await env.DB.prepare("SELECT id,status FROM ai_conversations WHERE id=? AND channel=? AND external_user_id=?").bind(id,safeChannel,safeExternalId).first();
  if (!existing) throw new Error("Conversation identity mismatch");
  const text = String(message || "").trim().slice(0,2000);
  if (!text) throw new Error("Message is empty");
  let existingInbound = null;
  if (providerMessageId) {
    existingInbound = await env.DB.prepare("SELECT id,conversation_id,created_at FROM ai_messages WHERE channel=? AND provider_message_id=? AND direction='inbound'").bind(safeChannel,String(providerMessageId).slice(0,180)).first();
    if (existingInbound) {
      const completed = await env.DB.prepare("SELECT id FROM ai_messages WHERE conversation_id=? AND direction='outbound' AND created_at>=? LIMIT 1").bind(existingInbound.conversation_id,existingInbound.created_at).first();
      if (completed) return { answer: "", conversationId: id, duplicate: true };
    }
  }
  if (!existingInbound) {
    await env.DB.prepare("INSERT INTO ai_messages (id,conversation_id,channel,direction,body,provider_message_id,created_at) VALUES (?,?,?,'inbound',?,?,?)").bind(crypto.randomUUID(),id,safeChannel,text,providerMessageId ? String(providerMessageId).slice(0,180) : null,now).run();
  }
  if (existing.status === "human_handoff") {
    await env.DB.prepare("UPDATE ai_conversations SET updated_at=? WHERE id=?").bind(now,id).run();
    return { answer:"", conversationId:id, humanHandoff:true };
  }
  // Safe default: AI may classify and store inbound requests, but never sends
  // customer-facing replies until an administrator explicitly enables the setting.
  let autoReplyEnabled = false;
  try {
    const setting = await env.DB.prepare("SELECT setting_value FROM ai_manager_settings WHERE setting_key='auto_reply_enabled'").first();
    autoReplyEnabled = setting?.setting_value === "1";
  } catch { autoReplyEnabled = false; }
  const orderIntent = /(заказать|оформить|записать|запишите|нужна уборка|хочу уборку|вызвать клининг|забронировать)/i.test(text);
  const pending = await env.DB.prepare("SELECT id FROM ai_order_requests WHERE conversation_id=? AND status IN ('awaiting_details','pending_approval') ORDER BY created_at DESC LIMIT 1").bind(id).first();
  if (pending) {
    await env.DB.prepare("UPDATE ai_order_requests SET details=substr(details || char(10) || ?,1,4000),updated_at=? WHERE id=?").bind(text,now,pending.id).run();
  } else if (orderIntent) {
    const requestId = crypto.randomUUID();
    await env.DB.prepare("INSERT INTO ai_order_requests (id,conversation_id,channel,details,status,created_at,updated_at) VALUES (?,?,?,?,'awaiting_details',?,?)").bind(requestId,id,safeChannel,text,now,now).run();
  }
  if (existingInbound && !autoReplyEnabled) {
    // A provider retry must not append the same inbound text to an order draft twice.
    await env.DB.prepare("UPDATE ai_conversations SET updated_at=? WHERE id=?").bind(now,id).run();
    return { answer:"", conversationId:id, duplicate:true, automaticRepliesDisabled:true };
  }
  if (!autoReplyEnabled) {
    await env.DB.prepare("UPDATE ai_conversations SET updated_at=? WHERE id=?").bind(now,id).run();
    return { answer:"", conversationId:id, automaticRepliesDisabled:true, orderDraftCreated:!!orderIntent };
  }
  if (!env.OPENAI_API_KEY) throw new Error("AI manager OpenAI dependency is unavailable");
  const historyRows = await env.DB.prepare("SELECT direction,body FROM ai_messages WHERE conversation_id=? ORDER BY created_at DESC LIMIT 12").bind(id).all();
  const history = (historyRows.results || []).reverse().map(row => ({ role: row.direction === "outbound" ? "assistant" : "user", content: row.body }));
  const response = await fetch("https://api.openai.com/v1/responses", {
    method: "POST",
    headers: { "Authorization": "Bearer " + env.OPENAI_API_KEY, "Content-Type": "application/json" },
    body: JSON.stringify({
      model: env.OPENAI_MODEL || "gpt-4.1-mini",
      instructions: SYSTEM_PROMPT + "\n\nПравила менеджера: веди естественный диалог, задавай по одному уточняющему вопросу. Не подтверждай заказ, дату, время, наличие бригады или окончательную цену. При намерении заказать услугу собери имя, телефон, услугу, площадь, адрес/район и желаемую дату. Не заявляй, что заявка передана менеджеру, заказ оформлен или подтверждён: это можно сказать только после реальной передачи и одобрения человеком. Не придумывай цены; если прайс не содержит нужной услуги или цена сомнительна, передай запрос человеку.",
      input: history,
      max_output_tokens: 500
    })
  });
  const data = await response.json();
  if (!response.ok) throw new Error("AI provider request failed: " + response.status);
  let answer = data.output_text || "";
  if (!answer && Array.isArray(data.output)) for (const item of data.output) for (const part of (item.content || [])) if (part.type === "output_text") answer += part.text || "";
  answer = String(answer || "Не удалось подготовить ответ. Передам вопрос менеджеру TrueShine.").slice(0,3500);
  // Persist outbound messages only after the channel adapter confirms delivery.
  // Website responses are persisted by the /chat route.
  await env.DB.prepare("UPDATE ai_conversations SET updated_at=? WHERE id=?").bind(new Date().toISOString(),id).run();
  return { answer, conversationId: id };
}


async function verifyInstagramSignature(rawBody, signatureHeader, secret) {
  if (!secret || !signatureHeader || !signatureHeader.startsWith("sha256=")) return false;
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const digest = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(rawBody)));
  const expected = "sha256=" + Array.from(digest).map(b => b.toString(16).padStart(2, "0")).join("");
  if (expected.length !== signatureHeader.length) return false;
  let mismatch = 0;
  for (let i = 0; i < expected.length; i++) mismatch |= expected.charCodeAt(i) ^ signatureHeader.charCodeAt(i);
  return mismatch === 0;
}
async function sendInstagramMessage(env, recipientId, text) {
  if (!env.META_ACCESS_TOKEN || !env.META_IG_USER_ID) throw new Error("Instagram messaging is not configured");
  const version = String(env.META_GRAPH_API_VERSION || "");
  if (!/^v\d+\.\d+$/.test(version)) throw new Error("Set a supported META_GRAPH_API_VERSION before enabling Instagram");
  const response = await fetch("https://graph.facebook.com/" + version + "/" + env.META_IG_USER_ID + "/messages", {
    method: "POST",
    headers: { "Authorization": "Bearer " + env.META_ACCESS_TOKEN, "Content-Type": "application/json" },
    body: JSON.stringify({ recipient: { id: String(recipientId) }, message: { text: String(text).slice(0, 1000) } })
  });
  const result = await response.json();
  if (!response.ok || result.error) throw new Error("Instagram message delivery failed");
  return result;
}
async function handleInstagramWebhook(request, env, rawBody, body) {
  if (!await verifyInstagramSignature(rawBody, request.headers.get("X-Hub-Signature-256") || "", env.META_APP_SECRET)) {
    return new Response("Forbidden", { status: 403 });
  }
  if (!env.DB || !env.OPENAI_API_KEY) return new Response("Service unavailable", { status: 503 });
  const entries = Array.isArray(body.entry) ? body.entry : [];
  for (const entry of entries) {
    for (const event of (entry.messaging || [])) {
      if (!event.sender?.id || !event.message?.text || event.message?.is_echo) continue;
      const senderId = String(event.sender.id);
      const messageId = String(event.message.mid || "");
      try {
        const result = await runAiManager(env, {
          channel: "instagram",
          externalUserId: senderId,
          conversationId: "instagram_" + senderId.replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 60),
          providerMessageId: messageId || undefined,
          message: event.message.text
        });
        if (!result.duplicate && result.answer) {
          const delivered = await sendInstagramMessage(env, senderId, result.answer);
          const sentAt = new Date().toISOString();
          await env.DB.prepare("INSERT INTO ai_messages (id,conversation_id,channel,direction,body,provider_message_id,created_at) VALUES (?,?, 'instagram','outbound',?,?,?)")
            .bind(crypto.randomUUID(),result.conversationId,result.answer,String(delivered?.message_id || ""),sentAt).run();
          await env.DB.prepare("UPDATE ai_conversations SET updated_at=? WHERE id=?").bind(sentAt,result.conversationId).run();
        }
      } catch (error) {
        console.error("[TrueShine] Instagram message processing failed", { message: String(error?.message || "unknown").slice(0, 180) });
      }
    }
  }
  return new Response("EVENT_RECEIVED", { status: 200 });
}

export default {
  async scheduled(controller, env, ctx) { ctx.waitUntil(Promise.allSettled([sendDueReminders(env), sendAnalyticsHourlyReport(env)])); },
  async fetch(request, env) {
    const origin = request.headers.get("Origin") || "";
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: corsHeaders(origin) });
    const url = new URL(request.url);
    const crmRead = request.method === "GET" && url.pathname.startsWith("/crm/");
    const accountRead = request.method === "GET" && url.pathname === "/account/me";
    const instagramVerify = request.method === "GET" && url.pathname === "/instagram/webhook";
    if (instagramVerify) {
      const mode = url.searchParams.get("hub.mode");
      const token = url.searchParams.get("hub.verify_token");
      const challenge = url.searchParams.get("hub.challenge");
      if (mode === "subscribe" && env.META_VERIFY_TOKEN && token === env.META_VERIFY_TOKEN && challenge) return new Response(challenge, { status: 200, headers: { "Content-Type": "text/plain" } });
      return new Response("Forbidden", { status: 403 });
    }
    if (request.method !== "POST" && !crmRead && !accountRead) return json({ error: "Method not allowed" }, 405, origin);
    if (origin && !ALLOWED_ORIGINS.includes(origin)) return json({ error: "Origin not allowed" }, 403, origin);
    let body = {}, rawBody = "";
    if (request.method === "POST") { try { rawBody = await request.text(); body = JSON.parse(rawBody); } catch { return json({ error: "Invalid JSON" }, 400, origin); } }
    if (url.pathname === "/instagram/webhook" && request.method === "POST") {
      try { return await handleInstagramWebhook(request, env, rawBody, body); }
      catch (error) { console.error("[TrueShine] Instagram webhook failed", { message: String(error?.message || "unknown").slice(0, 180) }); return new Response("Temporary error", { status: 500 }); }
    }
    if (url.pathname === "/telegram/webhook" && request.method === "POST") {
      try { return await handleTelegramWebhook(request, env, body); }
      catch { return new Response("Temporary error", { status: 500 }); }
    }
    if (url.pathname.endsWith("/chat")) {
      const message = String(body.message || "").trim().slice(0, 2000);
      if (!message) return json({ error: "Message is required" }, 400, origin);
      try {
        const rate = await checkRateLimit(env, request, "chat", 30, 10 * 60 * 1000);
        if (!rate.allowed) return json({ error: "Слишком много сообщений. Повторите через " + rate.retryAfter + " сек." }, 429, origin);
        const result = await runAiManager(env, {
          channel: "website",
          externalUserId: String(body.visitorId || "website-anonymous").slice(0, 160),
          conversationId: body.conversationId,
          message
        });
        if (result.answer && !result.duplicate) {
          const sentAt = new Date().toISOString();
          await env.DB.prepare("INSERT INTO ai_messages (id,conversation_id,channel,direction,body,created_at) VALUES (?,?, 'website','outbound',?,?)")
            .bind(crypto.randomUUID(),result.conversationId,result.answer,sentAt).run();
          await env.DB.prepare("UPDATE ai_conversations SET updated_at=? WHERE id=?").bind(sentAt,result.conversationId).run();
        }
        return json(result, 200, origin);
      } catch (error) {
        console.error("[TrueShine] AI manager chat failed", { message: String(error?.message || "unknown").slice(0, 180) });
        return json({ error: "Чат временно недоступен. Попробуйте позже." }, 502, origin);
      }
    }
    if (url.pathname === "/analytics/track" && request.method === "POST") {
      if (!env.DB) return json({ error: "Analytics storage is unavailable" }, 503, origin);
      try {
        const rate = await checkRateLimit(env, request, "analytics", 120, 60 * 60 * 1000);
        if (!rate.allowed) return json({ error: "Rate limit exceeded" }, 429, origin);
        const sessionId=String(body.sessionId||"").slice(0,80);
        if(!/^[a-zA-Z0-9-]{16,80}$/.test(sessionId)) return json({error:"Invalid session"},400,origin);
        const page=String(body.page||"/").replace(/[\u0000-\u001f\u007f]/g,"").slice(0,180);
        if(!page.startsWith("/")||page.startsWith("//")) return json({error:"Invalid page"},400,origin);
        const referrerHost=String(body.referrerHost||"").replace(/[^a-zA-Z0-9.-]/g,"").slice(0,120);
        const device=["mobile","desktop","tablet","unknown"].includes(body.device)?body.device:"unknown";
        const visitorId=String(body.visitorId||sessionId).slice(0,80);
        if(!/^[a-zA-Z0-9-]{16,80}$/.test(visitorId)) return json({error:"Invalid visitor"},400,origin);
        const hash=async value=>Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(value)))).map(b=>b.toString(16).padStart(2,"0")).join("");
        const sessionHash=await hash(sessionId), visitorHash=await hash(visitorId), now=new Date().toISOString();
        await ensureAnalyticsTables(env);
        if(body.eventName){
          const eventName=String(body.eventName).replace(/[^a-zA-Z0-9_-]/g,"").slice(0,50);
          const detail=String(body.detail||"").replace(/[\u0000-\u001f\u007f]/g," ").slice(0,180);
          if(!eventName) return json({error:"Invalid event"},400,origin);
          await env.DB.prepare("INSERT INTO analytics_activity (id,session_hash,event_name,page,detail,created_at) VALUES (?,?,?,?,?,?)").bind(crypto.randomUUID(),sessionHash,eventName,page,detail,now).run();
        } else {
          await env.DB.prepare("INSERT INTO analytics_events (id,session_hash,page,referrer_host,device,created_at) VALUES (?,?,?,?,?,?)").bind(crypto.randomUUID(),sessionHash,page,referrerHost,device,now).run();
          await env.DB.prepare("INSERT INTO analytics_visits (id,session_hash,visitor_hash,created_at) VALUES (?,?,?,?)").bind(crypto.randomUUID(),sessionHash,visitorHash,now).run();
          await env.DB.prepare("INSERT INTO analytics_visitors (visitor_hash,first_seen,last_seen) VALUES (?,?,?) ON CONFLICT(visitor_hash) DO UPDATE SET last_seen=excluded.last_seen").bind(visitorHash,now,now).run();
        }
        return json({ok:true},202,origin);
      } catch (error) {
        console.error("[TrueShine] Analytics tracking failed", { message: String(error?.message || "unknown").slice(0, 200) });
        return json({ error: "Analytics temporarily unavailable" }, 503, origin);
      }
    }
    if (url.pathname.endsWith("/lead")) {
      try {
        const rate = await checkRateLimit(env, request, "lead", 8, 10 * 60 * 1000);
        if (!rate.allowed) return json({ error: "Слишком много заявок с этого подключения. Повторите через " + rate.retryAfter + " сек." }, 429, origin);
      } catch (error) {
        console.error("[TrueShine] Lead rate-limit check failed", { message: String(error?.message || "unknown").slice(0, 200) });
        return json({ error: "Форма временно недоступна. Попробуйте позже или позвоните нам." }, 503, origin);
      }
      const safe = v => String(v || "").replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, 900);
      const name = safe(body.name), phone = safe(body.phone), service = safe(body.service), details = safe(body.details);
      const kind = safe(body.kind) || "Заявка";
      if (!name || !phone) return json({ error: "Name and phone are required" }, 400, origin);
      const lines = [
        "✨ НОВАЯ ЗАЯВКА TRUE SHINE",
        "Тип: " + kind,
        "Имя: " + name,
        "Телефон: " + phone,
        "Клиент: " + safe(body.audience),
        "Услуга: " + service,
        "Комментарий: " + details,
        "Страница: " + safe(body.page),
        "Время: " + new Date().toISOString()
      ];
      try {
        await sendTelegram(env, lines.join("\n"));
        return json({ ok: true, message: "Lead sent" }, 200, origin);
      } catch (error) {
        return json({ error: "Telegram delivery is not configured or failed" }, 503, origin);
      }
    }
    if (["/account/register", "/account/login", "/account/me", "/account/orders"].includes(url.pathname)) {
      return json({ error: "Регистрация и вход в личный кабинет временно отключены." }, 410, origin);
    }
    if (url.pathname.startsWith("/account/")) {
      if (!env.DB) return json({ error: "Сервис аккаунтов временно недоступен" }, 503, origin);
      const clean = v => String(v || "").replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, 200);
      const ensureTables = async () => {
        // Older CRM installations may predate some customer-profile columns.
        // Migrate additively: preserve existing clients, orders and identifiers.
        const customerTable = await env.DB.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='customers'").first();
        if (!customerTable) {
          await env.DB.prepare("CREATE TABLE customers (id TEXT PRIMARY KEY, name TEXT NOT NULL, phone TEXT NOT NULL UNIQUE, email TEXT, telegram_chat_id TEXT, language TEXT NOT NULL DEFAULT 'ru', notes TEXT NOT NULL DEFAULT '', sms_consent INTEGER NOT NULL DEFAULT 0, sms_consent_at TEXT, points INTEGER NOT NULL DEFAULT 0, paid_orders INTEGER NOT NULL DEFAULT 0, client_status TEXT NOT NULL DEFAULT 'Новый', discount_percent INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, updated_at TEXT NOT NULL)").run();
        } else {
          const info = await env.DB.prepare("PRAGMA table_info(customers)").all();
          const columns = new Set((info.results || []).map(column => column.name));
          const migrations = [
            ["email", "TEXT"],
            ["telegram_chat_id", "TEXT"],
            ["language", "TEXT NOT NULL DEFAULT 'ru'"],
            ["notes", "TEXT NOT NULL DEFAULT ''"],
            ["sms_consent", "INTEGER NOT NULL DEFAULT 0"],
            ["sms_consent_at", "TEXT"],
            ["client_status", "TEXT NOT NULL DEFAULT 'Новый'"],
            ["discount_percent", "INTEGER NOT NULL DEFAULT 0"],
            ["created_at", "TEXT NOT NULL DEFAULT ''"],
            ["updated_at", "TEXT NOT NULL DEFAULT ''"]
          ];
          for (const [column, definition] of migrations) {
            if (!columns.has(column)) await env.DB.prepare("ALTER TABLE customers ADD COLUMN " + column + " " + definition).run();
          }
        }
        await env.DB.prepare("CREATE TABLE IF NOT EXISTS customer_accounts (id TEXT PRIMARY KEY, customer_id TEXT NOT NULL UNIQUE, email TEXT NOT NULL UNIQUE COLLATE NOCASE, phone_norm TEXT NOT NULL UNIQUE, password_salt TEXT NOT NULL, password_hash TEXT NOT NULL, created_at TEXT NOT NULL, FOREIGN KEY(customer_id) REFERENCES customers(id))").run();
        // Repair account tables created by older Worker versions. CREATE TABLE IF NOT EXISTS
        // does not add columns to an existing D1 table, which previously caused generic 500s.
        const accountInfo = await env.DB.prepare("PRAGMA table_info(customer_accounts)").all();
        const accountColumns = new Set((accountInfo.results || []).map(column => column.name));
        const accountMigrations = [
          // Older installations may have a pre-account table shape. Add every field
          // referenced by migration queries before selecting or joining on it.
          ["id", "TEXT"],
          ["customer_id", "TEXT"],
          ["email", "TEXT"],
          ["phone_norm", "TEXT"],
          ["password_salt", "TEXT"],
          ["password_hash", "TEXT"],
          ["created_at", "TEXT"]
        ];
        let addedPhoneNorm = false;
        for (const [column, definition] of accountMigrations) {
          if (!accountColumns.has(column)) {
            await env.DB.prepare("ALTER TABLE customer_accounts ADD COLUMN " + column + " " + definition).run();
            if (column === "phone_norm") addedPhoneNorm = true;
          }
        }
        // Populate phone identity from existing CRM clients without deleting or replacing records.
        // If historical duplicate accounts share a phone, preserve every row and assign the phone
        // index to the oldest usable row only; registration will still detect the linked customer.
        const legacyAccounts = await env.DB.prepare("SELECT a.id,a.phone_norm,c.phone FROM customer_accounts a LEFT JOIN customers c ON c.id=a.customer_id ORDER BY a.created_at ASC").all();
        // Reserve all existing phone identities before backfilling. In a one-pass migration,
        // an older empty row could be updated before a later duplicate is encountered and
        // violate a legacy UNIQUE constraint, taking the entire account API offline.
        const claimedAccountPhones = new Set(
          (legacyAccounts.results || []).map(account => String(account.phone_norm || "")).filter(Boolean)
        );
        for (const account of (legacyAccounts.results || [])) {
          if (String(account.phone_norm || "")) continue;
          const normalizedPhone = normalizePhone(account.phone);
          if (!normalizedPhone || claimedAccountPhones.has(normalizedPhone)) continue;
          try {
            await env.DB.prepare("UPDATE customer_accounts SET phone_norm=? WHERE id=? AND (phone_norm IS NULL OR phone_norm='')").bind(normalizedPhone, account.id).run();
            claimedAccountPhones.add(normalizedPhone);
          } catch (migrationError) {
            // Keep legacy duplicate accounts intact; one conflicting row must not block sign-up.
            console.error("[TrueShine] Skipped conflicting legacy phone backfill", {
              message: String(migrationError?.message || "unknown").slice(0, 160)
            });
          }
        }
        try {
          await env.DB.prepare("CREATE UNIQUE INDEX IF NOT EXISTS idx_customer_accounts_phone_norm ON customer_accounts(phone_norm) WHERE phone_norm IS NOT NULL").run();
        } catch (indexError) {
          // Do not make login/register unavailable solely because old data has duplicate phone values.
          console.error("[TrueShine] Account phone index migration deferred", { message: String(indexError?.message || "unknown").slice(0, 200) });
        }
        await env.DB.prepare("CREATE TABLE IF NOT EXISTS customer_sessions (token_hash TEXT PRIMARY KEY, account_id TEXT NOT NULL, expires_at TEXT NOT NULL, created_at TEXT NOT NULL, FOREIGN KEY(account_id) REFERENCES customer_accounts(id))").run();
        // Repair auxiliary tables as well: older CRM versions may have created them with
        // only a subset of the current columns. Missing fields used during registration or
        // session creation must not turn a valid sign-up into a generic server error.
        const repairColumns = async (table, migrations) => {
          const info = await env.DB.prepare("PRAGMA table_info(" + table + ")").all();
          const columns = new Set((info.results || []).map(column => column.name));
          for (const [column, definition] of migrations) {
            if (!columns.has(column)) {
              await env.DB.prepare("ALTER TABLE " + table + " ADD COLUMN " + column + " " + definition).run();
              columns.add(column);
            }
          }
        };
        await repairColumns("customer_sessions", [
          ["token_hash", "TEXT"], ["account_id", "TEXT"], ["expires_at", "TEXT"], ["created_at", "TEXT"]
        ]);
        await env.DB.prepare("CREATE TABLE IF NOT EXISTS customer_loyalty (customer_id TEXT PRIMARY KEY, card_number TEXT NOT NULL UNIQUE, points INTEGER NOT NULL DEFAULT 0, lifetime_points INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, FOREIGN KEY(customer_id) REFERENCES customers(id))").run();
        await repairColumns("customer_loyalty", [
          ["customer_id", "TEXT"], ["card_number", "TEXT"], ["points", "INTEGER NOT NULL DEFAULT 0"],
          ["lifetime_points", "INTEGER NOT NULL DEFAULT 0"], ["created_at", "TEXT"]
        ]);
        await env.DB.prepare("CREATE TABLE IF NOT EXISTS customer_order_loyalty (order_id TEXT PRIMARY KEY, customer_id TEXT NOT NULL, points_used INTEGER NOT NULL DEFAULT 0, refunded_at TEXT, created_at TEXT NOT NULL, FOREIGN KEY(order_id) REFERENCES orders(id), FOREIGN KEY(customer_id) REFERENCES customers(id))").run();
        await repairColumns("customer_order_loyalty", [
          ["order_id", "TEXT"], ["customer_id", "TEXT"], ["points_used", "INTEGER NOT NULL DEFAULT 0"],
          ["refunded_at", "TEXT"], ["created_at", "TEXT"]
        ]);
      };
      // Build inserts from the live D1 schema. The CRM database has evolved over
      // time, so legacy tables may contain additional NOT NULL columns not known to
      // the current site. Populate those safely instead of failing every registration.
      const buildCompatibleInsert = async (table, supplied, { ignore = false } = {}) => {
        const allowedTables = new Set(["customers", "customer_accounts", "customer_sessions", "customer_loyalty"]);
        if (!allowedTables.has(table)) throw new Error("Unsupported compatibility insert table");
        const info = await env.DB.prepare("PRAGMA table_info(" + table + ")").all();
        const columns = info.results || [];
        if (!columns.length) throw new Error("Missing table schema: " + table);
        const values = { ...supplied };
        const now = new Date().toISOString();
        for (const column of columns) {
          if (Object.prototype.hasOwnProperty.call(values, column.name)) continue;
          if (!column.notnull || column.dflt_value !== null && column.dflt_value !== undefined || (column.pk && /^INTEGER$/i.test(String(column.type || "")))) continue;
          const key = String(column.name).toLowerCase();
          if (key === "id" || key.endsWith("_id") || key.includes("uuid")) values[column.name] = crypto.randomUUID();
          else if (key.includes("phone")) values[column.name] = supplied.phone || "";
          else if (key.includes("email")) values[column.name] = supplied.email || "";
          else if (key.includes("name")) values[column.name] = supplied.name || "Клиент";
          else if (key.includes("created") || key.includes("updated") || key.endsWith("_at") || key.includes("date")) values[column.name] = now;
          else if (key.includes("status")) values[column.name] = "Новый";
          else if (key.includes("language")) values[column.name] = "ru";
          else if (key.includes("consent") || key.includes("active") || key.includes("enabled")) values[column.name] = 0;
          else if (/INT|REAL|NUM|DEC|BOOL/i.test(String(column.type || ""))) values[column.name] = 0;
          else values[column.name] = "";
        }
        const names = columns.filter(column => Object.prototype.hasOwnProperty.call(values, column.name)).map(column => column.name);
        const quoted = names.map(name => '"' + name.replace(/"/g, '""') + '"').join(",");
        const placeholders = names.map(() => "?").join(",");
        return env.DB.prepare("INSERT " + (ignore ? "OR IGNORE " : "") + "INTO " + table + " (" + quoted + ") VALUES (" + placeholders + ")").bind(...names.map(name => values[name]));
      };
      const hashText = async value => {
        const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
        return Array.from(new Uint8Array(digest)).map(b => b.toString(16).padStart(2, "0")).join("");
      };
      const passwordHash = async (password, salt) => {
        const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(password), "PBKDF2", false, ["deriveBits"]);
        const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", salt: new TextEncoder().encode(salt), iterations: 150000, hash: "SHA-256" }, key, 256);
        return Array.from(new Uint8Array(bits)).map(b => b.toString(16).padStart(2, "0")).join("");
      };
      const issueSession = async accountId => {
        const raw = Array.from(crypto.getRandomValues(new Uint8Array(32))).map(b => b.toString(16).padStart(2, "0")).join("");
        const now = new Date(), expires = new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000).toISOString();
        await (await buildCompatibleInsert("customer_sessions", { token_hash: await hashText(raw), account_id: accountId, expires_at: expires, created_at: now.toISOString() })).run();
        return raw;
      };
      try {
        await ensureTables();
        if ((url.pathname === "/account/register" || url.pathname === "/account/login") && request.method === "POST") {
          return json({ error: "Регистрация и вход в личный кабинет временно отключены." }, 410, origin);
        }
        if (url.pathname === "/account/register" || url.pathname === "/account/login") {
          const rate = await checkRateLimit(env, request, url.pathname === "/account/register" ? "register" : "login", url.pathname === "/account/register" ? 5 : 10, 15 * 60 * 1000);
          if (!rate.allowed) return json({ error: "Слишком много попыток. Повторите через " + rate.retryAfter + " сек." }, 429, origin);
        }
        if (url.pathname === "/account/register" && request.method === "POST") {
          const name = clean(body.name), email = clean(body.email).toLowerCase(), phone = clean(body.phone), password = String(body.password || "");
          const phoneNorm = normalizePhone(phone);
          if (name.length < 2 || !/^\+[1-9]\d{6,14}$/.test(phone) || password.length < 10 || password.length > 128 || (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))) return json({ error: "Укажите имя, телефон в международном формате и пароль от 10 символов. Email необязателен." }, 400, origin);
          // Use a unique internal placeholder when email is omitted. Older accounts may
          // already contain a deterministic phone-based placeholder email even when their
          // phone_norm migration is incomplete; reusing it can turn registration into a
          // database UNIQUE error instead of a recoverable account conflict.
          const accountEmail = email || ("phone-" + phoneNorm.replace(/\D/g, "") + "-" + crypto.randomUUID() + "@noemail.trueshine.invalid");
          const existingAccount = await env.DB.prepare("SELECT id FROM customer_accounts WHERE phone_norm=? OR (?<>'' AND email=? COLLATE NOCASE)").bind(phoneNorm, email, email).first();
          if (existingAccount) return json({ error: "Аккаунт с таким телефоном уже существует. Перейдите во вкладку «Вход» и войдите по номеру телефона." }, 409, origin);

          // Phone is the primary customer identity. Reuse an existing CRM row to preserve order history.
          const all = await env.DB.prepare("SELECT id,name,phone,email,telegram_chat_id,language,notes,client_status,discount_percent FROM customers WHERE phone IS NOT NULL LIMIT 5000").all();
          const rows = all.results || [];
          const matchingCustomer = rows.find(c => phoneNorm && normalizePhone(c.phone) === phoneNorm);
          if (email) {
            const emailAccount = await env.DB.prepare("SELECT id FROM customer_accounts WHERE email=? COLLATE NOCASE").bind(email).first();
            if (emailAccount) return json({ error: "Этот email уже связан с другим аккаунтом. Уберите email или обратитесь в поддержку." }, 409, origin);
          }
          if (matchingCustomer) {
            const linked = await env.DB.prepare("SELECT id FROM customer_accounts WHERE customer_id=?").bind(matchingCustomer.id).first();
            if (linked) return json({ error: "Для этого телефона уже есть личный кабинет. Войдите по номеру телефона; данные и история заказов сохранены." }, 409, origin);
          }
          const now = new Date().toISOString();
          const customerId = matchingCustomer ? matchingCustomer.id : crypto.randomUUID();
          const accountId = crypto.randomUUID();
          const salt = Array.from(crypto.getRandomValues(new Uint8Array(16))).map(b => b.toString(16).padStart(2, "0")).join("");
          const passwordDigest = await passwordHash(password, salt);
          const cardNumber = "TS-" + Array.from(crypto.getRandomValues(new Uint8Array(6))).map(b=>b.toString(16).padStart(2,"0")).join("").toUpperCase();
          const statements = [];
          if (matchingCustomer) {
            statements.push(env.DB.prepare("UPDATE customers SET name=?,email=CASE WHEN ?<>'' THEN ? ELSE email END,phone=?,updated_at=? WHERE id=?").bind(name, email, email, phone, now, customerId));
          } else {
            statements.push(await buildCompatibleInsert("customers", {
              id: customerId, name, phone, email: email || accountEmail, telegram_chat_id: null,
              language: "ru", notes: "Регистрация на сайте", sms_consent: 0, sms_consent_at: null,
              client_status: "Новый", discount_percent: 0, created_at: now, updated_at: now
            }));
          }
          statements.push(await buildCompatibleInsert("customer_accounts", {
            id: accountId, customer_id: customerId, name, phone, email: accountEmail, phone_norm: phoneNorm,
            password_salt: salt, password_hash: passwordDigest, created_at: now
          }));
          statements.push(await buildCompatibleInsert("customer_loyalty", {
            customer_id: customerId, card_number: cardNumber, points: 0, lifetime_points: 0, created_at: now
          }, { ignore: true }));
          await env.DB.batch(statements);
          const session = await issueSession(accountId);
          return json({ ok: true, token: session, message: "Аккаунт создан", customer: { name, email: email || null, phone } }, 201, origin);
        }
        if (url.pathname === "/account/login" && request.method === "POST") {
          const login = clean(body.phone || body.email).toLowerCase(), password = String(body.password || "");
          const loginPhone = normalizePhone(login);
          const account = await env.DB.prepare("SELECT a.id,a.customer_id,a.email,a.password_salt,a.password_hash,c.name,c.phone FROM customer_accounts a JOIN customers c ON c.id=a.customer_id WHERE a.phone_norm=? OR a.email=? COLLATE NOCASE").bind(loginPhone, login).first();
          if (!account || !password || await passwordHash(password, account.password_salt) !== account.password_hash) return json({ error: "Неверный телефон или пароль." }, 401, origin);
          const session = await issueSession(account.id);
          return json({ ok: true, token: session, customer: { name: account.name, email: account.email, phone: account.phone } }, 200, origin);
        }
        if (url.pathname === "/account/me" && request.method === "GET") {
          const raw = (request.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
          if (!raw) return json({ error: "Войдите в аккаунт." }, 401, origin);
          const account = await env.DB.prepare("SELECT a.id,a.email,c.id AS customer_id,c.name,c.phone,c.discount_percent FROM customer_sessions s JOIN customer_accounts a ON a.id=s.account_id JOIN customers c ON c.id=a.customer_id WHERE s.token_hash=? AND s.expires_at>?").bind(await hashText(raw), new Date().toISOString()).first();
          if (!account) return json({ error: "Сессия истекла. Войдите снова." }, 401, origin);
          let loyalty = await env.DB.prepare("SELECT card_number,points,lifetime_points FROM customer_loyalty WHERE customer_id=?").bind(account.customer_id).first();
          if (!loyalty) { const cardNumber = "TS-" + Array.from(crypto.getRandomValues(new Uint8Array(6))).map(b=>b.toString(16).padStart(2,"0")).join("").toUpperCase(); await env.DB.prepare("INSERT OR IGNORE INTO customer_loyalty (customer_id,card_number,points,lifetime_points,created_at) VALUES (?,?,0,0,?)").bind(account.customer_id,cardNumber,new Date().toISOString()).run(); loyalty = await env.DB.prepare("SELECT card_number,points,lifetime_points FROM customer_loyalty WHERE customer_id=?").bind(account.customer_id).first(); }
          const orders = await env.DB.prepare("SELECT id,service,amount_minor,currency,status,created_at,service_at,paid_at FROM orders WHERE customer_id=? ORDER BY created_at DESC LIMIT 100").bind(account.customer_id).all();
          return json({ ok: true, customer: { name: account.name, email: account.email, phone: account.phone }, loyalty: { card_number: loyalty.card_number, points: loyalty.points, lifetime_points: loyalty.lifetime_points, discount_percent: Number(account.discount_percent||0), point_value_byn: 1, max_redemption_percent: 20, earn_rule: "1 балл за каждые 20 BYN оплаченного заказа" }, orders: orders.results || [] }, 200, origin);
        }
        if (url.pathname === "/account/orders" && request.method === "POST") {
          const raw=(request.headers.get("Authorization")||"").replace(/^Bearer\s+/i,"");
          if(!raw) return json({error:"Войдите в личный кабинет."},401,origin);
          const account=await env.DB.prepare("SELECT c.id AS customer_id,c.name,c.phone,c.email,c.telegram_chat_id,c.discount_percent FROM customer_sessions s JOIN customer_accounts a ON a.id=s.account_id JOIN customers c ON c.id=a.customer_id WHERE s.token_hash=? AND s.expires_at>?").bind(await hashText(raw),new Date().toISOString()).first();
          if(!account) return json({error:"Сессия истекла. Войдите снова."},401,origin);
          const key=String(body.service||""),area=Number(body.area||0),address=clean(body.address),comment=clean(body.comment),rawDate=String(body.serviceAt||"");
          const date=/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(rawDate)?new Date(rawDate+":00+03:00"):new Date(NaN);
          if(address.length<5||!Number.isFinite(date.getTime())||date.getTime()<=Date.now()) return json({error:"Укажите адрес и будущие дату и время (время Минска)."},400,origin);
          const rules={express:["Экспресс-уборка",2.75,88],maintenance:["Поддерживающая уборка",3.75,0],general:["Генеральная уборка",5.25,125],renovation:["Уборка после ремонта",6.5,250],fire:["Уборка после пожара",5,300],kitchen:["Генеральная уборка кухни",0,200],subscription_basic:["Подписка «Базовый»",0,291.2],subscription_comfort:["Подписка «Комфорт»",0,504.4],subscription_premium:["Подписка «Премиум»",0,928.2]};
          const rule=rules[key]; if(!rule&&!["upholstery","carpet","business","other"].includes(key)) return json({error:"Выберите услугу из списка."},400,origin);
          if(rule&&rule[1]>0&&(!Number.isFinite(area)||area<1||area>10000)) return json({error:"Укажите площадь от 1 до 10000 м²."},400,origin);
          const base=rule?(rule[1]>0?Math.max(rule[2],rule[1]*area):rule[2]):0;
          const pct=Math.max(0,Math.min(100,Number(account.discount_percent||0))),afterDiscount=Math.round(base*(100-pct))/100;
          let loyalty=await env.DB.prepare("SELECT points FROM customer_loyalty WHERE customer_id=?").bind(account.customer_id).first();
          if(!loyalty){const card="TS-"+Array.from(crypto.getRandomValues(new Uint8Array(6))).map(b=>b.toString(16).padStart(2,"0")).join("").toUpperCase();await env.DB.prepare("INSERT OR IGNORE INTO customer_loyalty (customer_id,card_number,points,lifetime_points,created_at) VALUES (?,?,0,0,?)").bind(account.customer_id,card,new Date().toISOString()).run();loyalty=await env.DB.prepare("SELECT points FROM customer_loyalty WHERE customer_id=?").bind(account.customer_id).first();}
          const used=body.usePoints===true?Math.min(Number(loyalty.points||0),Math.floor(afterDiscount*.2)):0,final=Math.max(0,Math.round((afterDiscount-used)*100)/100);
          const title=rule?rule[0]:({upholstery:"Химчистка мебели",carpet:"Чистка ковролина",business:"Комплексный клининг / обслуживание бизнеса",other:"Другая услуга"}[key]);
          const service=title+(rule&&rule[1]>0?" — "+area+" м²":"")+"\nАдрес: "+address+(comment?"\nКомментарий: "+comment:"")+(base?"\nПредварительная цена: "+base.toFixed(2)+" BYN; персональная скидка "+pct+"%; списано баллов "+used+". Цена уточняется менеджером.":"\nСтоимость уточнит менеджер.");
          const id=crypto.randomUUID(),now=new Date().toISOString(),serviceAt=date.toISOString();
          const orderBatch = await env.DB.batch([
            env.DB.prepare("INSERT INTO orders (id,customer_id,service,amount_minor,currency,status,created_at,paid_at,service_at,reminder_sent_at) SELECT ?,?,?,?,?, 'pending',?,NULL,?,NULL WHERE ?=0 OR EXISTS (SELECT 1 FROM customer_loyalty WHERE customer_id=? AND points>=?)")
              .bind(id,account.customer_id,service,Math.round(final*100),"BYN",now,serviceAt,used,account.customer_id,used),
            env.DB.prepare("INSERT INTO customer_order_loyalty (order_id,customer_id,points_used,refunded_at,created_at) SELECT ?,?,?,NULL,? WHERE EXISTS (SELECT 1 FROM orders WHERE id=?)")
              .bind(id,account.customer_id,used,now,id),
            env.DB.prepare("UPDATE customer_loyalty SET points=points-? WHERE customer_id=? AND points>=? AND ?>0 AND EXISTS (SELECT 1 FROM orders WHERE id=?)")
              .bind(used,account.customer_id,used,used,id)
          ]);
          if (!orderBatch[0]?.meta?.changes) {
            return json({error:"Баланс бонусов изменился. Обновите страницу и повторите оформление заказа."},409,origin);
          }
          const dateText=date.toLocaleString("ru-RU",{timeZone:"Europe/Minsk"}),price=base?final.toLocaleString("ru-RU",{minimumFractionDigits:2})+" BYN (предварительно)":"уточняется";
          const msg="Получена ваша заявка TrueShine. Услуга: "+title+". Дата: "+dateText+" (Минск). Стоимость: "+price+". Статус: новая, ожидает подтверждения.";
          const notice=await notifyCustomer(env,account,"Заявка TrueShine получена",msg);let group="failed";
          try{await sendTelegram(env,"🆕 ЗАКАЗ ИЗ ЛИЧНОГО КАБИНЕТА TRUE SHINE\nНомер: "+id+"\nКлиент: "+account.name+"\nТелефон: "+account.phone+"\nУслуга: "+title+"\nАдрес: "+address+"\nДата: "+dateText+" (Минск)\nСтоимость: "+price+"\nСкидка: "+pct+"%\nСписано баллов: "+used+"\nКомментарий: "+(comment||"—"));group="sent";}catch{}
          return json({ok:true,id,notifications:{...notice,group},pricing:{base,discountPercent:pct,pointsUsed:used,finalAmount:final,quoteRequired:!base}},201,origin);
        }
        if (url.pathname === "/account/logout" && request.method === "POST") {
          const raw = (request.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
          if (raw) await env.DB.prepare("DELETE FROM customer_sessions WHERE token_hash=?").bind(await hashText(raw)).run();
          return json({ ok: true }, 200, origin);
        }
      } catch (error) {
        console.error("[TrueShine] Account handler failed", { path: url.pathname, message: String(error?.message || "unknown").slice(0, 300) });
        if (String(error?.message || "").includes("UNIQUE constraint failed")) return json({ error: "Аккаунт с таким телефоном уже зарегистрирован. Войдите по номеру телефона." }, 409, origin);
        return json({ error: "Не удалось обработать аккаунт. Попробуйте позже." }, 500, origin);
      }
      return json({ error: "Not found" }, 404, origin);
    }
    if (url.pathname.startsWith("/crm/")) {
      if (!env.CRM_ADMIN_TOKEN || request.headers.get("Authorization") !== "Bearer " + env.CRM_ADMIN_TOKEN) {
        return json({ error: "Unauthorized: CRM token required" }, 401, origin);
      }
      if (!env.DB) return json({ error: "CRM database is not configured. Add D1 binding named DB." }, 503, origin);
      const safe = v => String(v || "").replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, 1000);
      // Read-only AI inbox API. All routes remain behind the existing CRM_ADMIN_TOKEN guard.
      if (url.pathname.startsWith("/crm/ai/")) {
        await ensureAiManagerTables(env);
        if (url.pathname === "/crm/ai/settings" && request.method === "GET") {
          let rows=[];
          try { const result=await env.DB.prepare("SELECT setting_key,setting_value,updated_at,updated_by FROM ai_manager_settings ORDER BY setting_key").all(); rows=result.results||[]; } catch {}
          const values=Object.fromEntries(rows.map(x=>[x.setting_key,x.setting_value]));
          return json({settings:{auto_reply_enabled:values.auto_reply_enabled==="1",order_auto_confirmation_enabled:values.order_auto_confirmation_enabled==="1"},updated:rows},200,origin);
        }
        if (url.pathname === "/crm/ai/director" && request.method === "GET") {
          const since=new Date(Date.now()-30*86400000).toISOString();
          const sales=await env.DB.prepare("SELECT COUNT(*) AS orders,COALESCE(SUM(CASE WHEN status IN ('paid','completed','confirmed') THEN amount_minor ELSE 0 END),0) AS booked_minor,COALESCE(SUM(CASE WHEN status='paid' THEN amount_minor ELSE 0 END),0) AS paid_minor FROM orders WHERE created_at>=?").bind(since).first();
          const pipeline=await env.DB.prepare("SELECT status,COUNT(*) AS total FROM orders WHERE created_at>=? GROUP BY status").bind(since).all();
          const leads=await env.DB.prepare("SELECT channel,COUNT(*) AS total FROM ai_conversations WHERE created_at>=? GROUP BY channel").bind(since).all();
          const requests=await env.DB.prepare("SELECT status,COUNT(*) AS total FROM ai_order_requests WHERE created_at>=? GROUP BY status").bind(since).all();
          let expensesAvailable=false,expensesMinor=0;
          try { const expense=await env.DB.prepare("SELECT COALESCE(SUM(amount_minor),0) AS total FROM ai_business_expenses WHERE occurred_on>=?").bind(since.slice(0,10)).first(); expensesAvailable=true; expensesMinor=Number(expense?.total||0); } catch {}
          const paidByn=Number(sales?.paid_minor||0)/100, expensesByn=expensesMinor/100;
          return json({periodDays:30,sales:{orders:Number(sales?.orders||0),bookedByn:Number(sales?.booked_minor||0)/100,paidByn,pipeline:pipeline.results||[]},finance:{expensesByn,operatingRemainderByn:paidByn-expensesByn,expensesAvailable},leads:leads.results||[],requests:requests.results||[],expensesAvailable,agents:[{id:"director",name:"ИИ-директор",status:"active_read_only"},{id:"sales",name:"ИИ-продавец",status:"inbox_ready_auto_reply_controlled"},{id:"marketing",name:"ИИ-маркетолог",status:"campaign_drafts_ready_manual_publish"},{id:"analyst",name:"ИИ-аналитик",status:expensesAvailable?"sales_and_expenses_ready":"awaiting_expense_ledger_migration"},{id:"developer",name:"ИИ-разработчик",status:"github_ci_and_pr_workflow"}]},200,origin);
        }
        if (url.pathname === "/crm/ai/expenses" && request.method === "GET") {
          try { const rows=await env.DB.prepare("SELECT id,category,amount_minor,currency,occurred_on,description,source_reference,created_by,created_at FROM ai_business_expenses ORDER BY occurred_on DESC LIMIT 200").all(); return json({expenses:rows.results||[]},200,origin); }
          catch { return json({expenses:[],migrationRequired:true},200,origin); }
        }
        if (url.pathname === "/crm/ai/expenses" && request.method === "POST") {
          const category=String(body.category||"").trim().slice(0,80), amount=Number(body.amountMinor), occurred=String(body.occurredOn||"").trim(), description=String(body.description||"").trim().slice(0,500), source=String(body.sourceReference||"").trim().slice(0,160);
          if(!category||!Number.isSafeInteger(amount)||amount<0||!/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(occurred)) return json({error:"Category, non-negative amountMinor and YYYY-MM-DD date are required"},400,origin);
          try { const id=crypto.randomUUID(),now=new Date().toISOString(); await env.DB.prepare("INSERT INTO ai_business_expenses (id,category,amount_minor,currency,occurred_on,description,source_reference,created_by,created_at) VALUES (?,?,?,'BYN',?,?,?,?,?)").bind(id,category,amount,occurred,description,source,"crm-admin",now).run(); await env.DB.prepare("INSERT INTO ai_admin_audit (id,actor_id,action,entity_type,entity_id,after_json,created_at) VALUES (?,?,?,?,?,?,?)").bind(crypto.randomUUID(),"crm-admin","expense_created","expense",id,JSON.stringify({category,amountMinor:amount,occurredOn:occurred}),now).run(); return json({ok:true,id},201,origin); }
          catch { return json({error:"Expense ledger is not available. Apply the approved AI operations migration first."},503,origin); }
        }
        if (url.pathname === "/crm/ai/marketing/draft" && request.method === "POST") {
          if (!env.OPENAI_API_KEY) return json({error:"Marketing AI is not configured"},503,origin);
          const service=String(body.service||"").trim().slice(0,160);
          const objective=String(body.objective||"").trim().slice(0,500);
          const audience=String(body.audience||"").trim().slice(0,300);
          if(!service||!objective) return json({error:"Service and campaign objective are required"},400,origin);
          const response=await fetch("https://api.openai.com/v1/responses",{method:"POST",headers:{"Authorization":"Bearer "+env.OPENAI_API_KEY,"Content-Type":"application/json"},body:JSON.stringify({model:env.OPENAI_MODEL||"gpt-4.1-mini",instructions:"Ты — ИИ-маркетолог клининговой компании TrueShine в Минске. Подготовь практичный черновик рекламной кампании на русском языке: позиционирование, сегмент аудитории, оффер без выдуманных скидок/цен/гарантий, 3 варианта рекламного текста, CTA, идеи визуала, каналы, тестовый план и KPI. Не публикуй рекламу и не назначай рекламный бюджет. Не придумывай кейсы, сертификаты, отзывы, цифры и свободные мощности. Если нет подтверждённого прайса, не указывай цену. Верни структурированный и компактный результат.",input:[{role:"user",content:"Услуга: "+service+"\nЦель: "+objective+"\nАудитория: "+(audience||"Предложи подходящую аудиторию") }],max_output_tokens:1000})});
          const data=await response.json();
          if(!response.ok) return json({error:"Marketing draft generation failed"},502,origin);
          let draft=data.output_text||"";
          if(!draft&&Array.isArray(data.output)) for(const item of data.output) for(const part of (item.content||[])) if(part.type==="output_text") draft+=part.text||"";
          if(!draft) return json({error:"Marketing draft was empty"},502,origin);
          return json({ok:true,draft:draft.slice(0,10000),requiresApproval:true},200,origin);
        }
        if (url.pathname === "/crm/ai/audit" && request.method === "GET") {
          const limit=Math.max(1,Math.min(100,Number(url.searchParams.get("limit")||30)||30));
          try { const rows=await env.DB.prepare("SELECT id,actor_id,action,entity_type,entity_id,before_json,after_json,created_at FROM ai_admin_audit ORDER BY created_at DESC LIMIT ?").bind(limit).all(); return json({events:rows.results||[]},200,origin); }
          catch { return json({events:[],migrationRequired:true},200,origin); }
        }
        if (url.pathname === "/crm/ai/overview" && request.method === "GET") {
          const conversations = await env.DB.prepare("SELECT COUNT(*) AS total, SUM(CASE WHEN status='open' THEN 1 ELSE 0 END) AS open_count, SUM(CASE WHEN status='human_handoff' THEN 1 ELSE 0 END) AS handoff_count FROM ai_conversations").first();
          const orders = await env.DB.prepare("SELECT COUNT(*) AS total, SUM(CASE WHEN status='awaiting_details' THEN 1 ELSE 0 END) AS awaiting_details, SUM(CASE WHEN status='pending_approval' THEN 1 ELSE 0 END) AS pending_approval FROM ai_order_requests").first();
          const channels = await env.DB.prepare("SELECT channel,COUNT(*) AS total FROM ai_conversations GROUP BY channel ORDER BY total DESC").all();
          const recent = await env.DB.prepare("SELECT direction,COUNT(*) AS total FROM ai_messages WHERE created_at>=? GROUP BY direction").bind(new Date(Date.now()-86400000).toISOString()).all();
          return json({ conversations: { total:Number(conversations?.total||0), open:Number(conversations?.open_count||0), handoff:Number(conversations?.handoff_count||0) }, orders:{ total:Number(orders?.total||0), awaitingDetails:Number(orders?.awaiting_details||0), pendingApproval:Number(orders?.pending_approval||0) }, channels:channels.results||[], messages24h:recent.results||[], automaticRepliesEnabled:false, orderAutoConfirmationEnabled:false },200,origin);
        }
        if (url.pathname === "/crm/ai/conversations" && request.method === "GET") {
          const limit = Math.max(1,Math.min(100,Number(url.searchParams.get("limit")||30)||30));
          const offset = Math.max(0,Math.min(10000,Number(url.searchParams.get("offset")||0)||0));
          const status = safe(url.searchParams.get("status"));
          const channel = safe(url.searchParams.get("channel"));
          const q = safe(url.searchParams.get("q")).slice(0,80);
          const where=[],args=[];
          if(status){where.push("c.status=?");args.push(status);}
          if(channel){where.push("c.channel=?");args.push(channel);}
          if(q){where.push("(c.external_user_id LIKE ? OR EXISTS (SELECT 1 FROM ai_messages m WHERE m.conversation_id=c.id AND m.body LIKE ?))");args.push("%"+q+"%","%"+q+"%");}
          const sql="SELECT c.id,c.channel,c.external_user_id,c.status,c.created_at,c.updated_at,(SELECT m.body FROM ai_messages m WHERE m.conversation_id=c.id ORDER BY m.created_at DESC LIMIT 1) AS last_message,(SELECT m.direction FROM ai_messages m WHERE m.conversation_id=c.id ORDER BY m.created_at DESC LIMIT 1) AS last_direction,(SELECT COUNT(*) FROM ai_messages m WHERE m.conversation_id=c.id) AS message_count,(SELECT COUNT(*) FROM ai_order_requests o WHERE o.conversation_id=c.id AND o.status IN ('awaiting_details','pending_approval')) AS pending_orders FROM ai_conversations c"+(where.length?" WHERE "+where.join(" AND "):"")+" ORDER BY c.updated_at DESC LIMIT ? OFFSET ?";
          const rows=await env.DB.prepare(sql).bind(...args,limit,offset).all();
          return json({ conversations:rows.results||[],limit,offset },200,origin);
        }
        if (url.pathname.startsWith("/crm/ai/conversations/") && request.method === "GET") {
          const id=decodeURIComponent(url.pathname.slice("/crm/ai/conversations/".length));
          if(!id||id.length>100||id.includes("/")) return json({error:"Invalid conversation ID"},400,origin);
          const conversation=await env.DB.prepare("SELECT id,channel,external_user_id,status,created_at,updated_at FROM ai_conversations WHERE id=?").bind(id).first();
          if(!conversation) return json({error:"Conversation not found"},404,origin);
          const messages=await env.DB.prepare("SELECT id,direction,body,provider_message_id,created_at FROM ai_messages WHERE conversation_id=? ORDER BY created_at ASC LIMIT 500").bind(id).all();
          const orders=await env.DB.prepare("SELECT id,channel,customer_name,phone,service,area_m2,address,requested_datetime,details,status,created_at,updated_at FROM ai_order_requests WHERE conversation_id=? ORDER BY created_at DESC").bind(id).all();
          return json({conversation,messages:messages.results||[],orders:orders.results||[]},200,origin);
        }
        if (url.pathname === "/crm/ai/orders" && request.method === "GET") {
          const status=safe(url.searchParams.get("status"));
          const limit=Math.max(1,Math.min(100,Number(url.searchParams.get("limit")||50)||50));
          const where=status?" WHERE r.status=?":"";
          const query="SELECT r.id,r.conversation_id,r.channel,r.customer_name,r.phone,r.service,r.area_m2,r.address,r.requested_datetime,r.details,r.status,r.created_at,r.updated_at,c.external_user_id,c.status AS conversation_status FROM ai_order_requests r JOIN ai_conversations c ON c.id=r.conversation_id"+where+" ORDER BY r.updated_at DESC LIMIT ?";
          const rows= status ? await env.DB.prepare(query).bind(status,limit).all() : await env.DB.prepare(query).bind(limit).all();
          return json({orders:rows.results||[]},200,origin);
        }

        if (url.pathname.startsWith("/crm/ai/conversations/") && url.pathname.endsWith("/handoff") && request.method === "POST") {
          const id=decodeURIComponent(url.pathname.slice("/crm/ai/conversations/".length,-"/handoff".length));
          if(!id||id.length>100||id.includes("/")) return json({error:"Invalid conversation ID"},400,origin);
          const conversation=await env.DB.prepare("SELECT id,status FROM ai_conversations WHERE id=?").bind(id).first();
          if(!conversation) return json({error:"Conversation not found"},404,origin);
          const now=new Date().toISOString();
          await env.DB.prepare("UPDATE ai_conversations SET status='human_handoff',updated_at=? WHERE id=?").bind(now,id).run();
          await env.DB.prepare("INSERT INTO ai_admin_audit (id,actor_id,action,entity_type,entity_id,before_json,after_json,created_at) VALUES (?,?,?,?,?,?,?,?)").bind(crypto.randomUUID(),"crm-admin","conversation_handoff","conversation",id,JSON.stringify({status:conversation.status}),JSON.stringify({status:"human_handoff"}),now).run();
          return json({ok:true,conversationId:id,status:"human_handoff"},200,origin);
        }
        if (url.pathname.startsWith("/crm/ai/conversations/") && url.pathname.endsWith("/reply") && request.method === "POST") {
          const id=decodeURIComponent(url.pathname.slice("/crm/ai/conversations/".length,-"/reply".length));
          if(!id||id.length>100||id.includes("/")) return json({error:"Invalid conversation ID"},400,origin);
          const conversation=await env.DB.prepare("SELECT id,channel,external_user_id,status FROM ai_conversations WHERE id=?").bind(id).first();
          if(!conversation) return json({error:"Conversation not found"},404,origin);
          let payload; try { payload=await request.json(); } catch { return json({error:"Invalid JSON body"},400,origin); }
          const body=String(payload?.message||"").trim();
          if(!body||body.length>3000) return json({error:"Message must contain 1–3000 characters"},400,origin);
          if(!["telegram","instagram"].includes(conversation.channel)) return json({error:"Replies from CRM are not yet supported for the website chat"},409,origin);
          let providerResult;
          if(conversation.channel==="telegram") providerResult=await sendTelegramChat(env,conversation.external_user_id,body);
          else providerResult=await sendInstagramMessage(env,conversation.external_user_id,body);
          const now=new Date().toISOString();
          const providerMessageId=providerResult?.result?.message_id ? String(providerResult.result.message_id) : (providerResult?.message_id ? String(providerResult.message_id) : null);
          await env.DB.prepare("INSERT INTO ai_messages (id,conversation_id,channel,direction,body,provider_message_id,created_at) VALUES (?,?,?,'outbound',?,?,?)").bind(crypto.randomUUID(),id,conversation.channel,body,providerMessageId,now).run();
          await env.DB.prepare("UPDATE ai_conversations SET status='human_handoff',updated_at=? WHERE id=?").bind(now,id).run();
          await env.DB.prepare("INSERT INTO ai_admin_audit (id,actor_id,action,entity_type,entity_id,after_json,created_at) VALUES (?,?,?,?,?,?,?)").bind(crypto.randomUUID(),"crm-admin","human_reply_sent","conversation",id,JSON.stringify({channel:conversation.channel,messageLength:body.length}),now).run();
          return json({ok:true,conversationId:id,status:"human_handoff"},200,origin);
        }
        if (url.pathname.startsWith("/crm/ai/orders/") && url.pathname.endsWith("/decision") && request.method === "POST") {
          const id=decodeURIComponent(url.pathname.slice("/crm/ai/orders/".length,-"/decision".length));
          if(!id||id.length>100||id.includes("/")) return json({error:"Invalid order ID"},400,origin);
          const order=await env.DB.prepare("SELECT id,status FROM ai_order_requests WHERE id=?").bind(id).first();
          if(!order) return json({error:"Order request not found"},404,origin);
          if(!["awaiting_details","pending_approval"].includes(order.status)) return json({error:"Order request has already been reviewed"},409,origin);
          let payload; try { payload=await request.json(); } catch { return json({error:"Invalid JSON body"},400,origin); }
          const decision=String(payload?.decision||"");
          if(!["approved","rejected","needs_details"].includes(decision)) return json({error:"Invalid decision"},400,origin);
          const note=String(payload?.adminNote||"").trim().slice(0,1000);
          const service=String(payload?.approvedService||"").trim().slice(0,160);
          const currency=payload?.currency==="BYN"?"BYN":null;
          const price=payload?.finalPriceMinor===undefined||payload?.finalPriceMinor===null?null:Number(payload.finalPriceMinor);
          if(price!==null&&(!Number.isSafeInteger(price)||price<0)) return json({error:"Invalid final price"},400,origin);
          if(decision==="approved"&&(!service||price===null||currency!=="BYN")) return json({error:"Approval requires approvedService and finalPriceMinor in BYN"},400,origin);
          const confirmed=String(payload?.confirmedDatetime||"").trim().slice(0,80)||null;
          const confirmedMs=confirmed?Date.parse(confirmed):NaN;
          if(decision==="approved"&&(!confirmed||!Number.isFinite(confirmedMs)||confirmedMs<=Date.now())) return json({error:"Approval requires a valid future confirmedDatetime"},400,origin);
          const now=new Date().toISOString();
          const newStatus=decision==="approved"?"approved":decision==="rejected"?"rejected":"awaiting_details";
          await env.DB.prepare("INSERT INTO ai_order_decisions (id,request_id,decision,actor_id,approved_service,final_price_minor,currency,confirmed_datetime,admin_note,created_at) VALUES (?,?,?,?,?,?,?,?,?,?)").bind(crypto.randomUUID(),id,decision,"crm-admin",service||null,price,currency,confirmed,note,now).run();
          await env.DB.prepare("UPDATE ai_order_requests SET status=?,reviewed_by=?,reviewed_at=?,updated_at=? WHERE id=?").bind(newStatus,"crm-admin",now,now,id).run();
          await env.DB.prepare("INSERT INTO ai_admin_audit (id,actor_id,action,entity_type,entity_id,before_json,after_json,created_at) VALUES (?,?,?,?,?,?,?,?)").bind(crypto.randomUUID(),"crm-admin","order_"+decision,"order_request",id,JSON.stringify({status:order.status}),JSON.stringify({status:newStatus,decision,service:service||null,priceMinor:price,currency,confirmedDatetime:confirmed}),now).run();
          return json({ok:true,orderId:id,status:newStatus,decision},200,origin);
        }
        return json({error:"Not found"},404,origin);
      }
      try {
        if (url.pathname === "/crm/telegram/setup-webhook" && request.method === "POST") {
          if (!env.TELEGRAM_BOT_TOKEN || !env.TELEGRAM_WEBHOOK_SECRET) return json({ error: "Add TELEGRAM_WEBHOOK_SECRET in Worker secrets before connecting the bot." }, 400, origin);
          const webhookUrl = url.origin + "/telegram/webhook";
          const response = await fetch("https://api.telegram.org/bot" + env.TELEGRAM_BOT_TOKEN + "/setWebhook", {
            method: "POST", headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ url: webhookUrl, secret_token: env.TELEGRAM_WEBHOOK_SECRET, allowed_updates: ["message", "callback_query"] })
          });
          const result = await response.json();
          if (!response.ok || !result.ok) return json({ error: "Telegram rejected the webhook configuration. Check bot token and secret format." }, 502, origin);
          return json({ ok: true, message: "Telegram webhook connected." }, 200, origin);
        }

        if (url.pathname === "/crm/analytics/publish-button" && request.method === "POST") {
          if (!env.TELEGRAM_BOT_TOKEN) return json({ error: "Telegram bot token is not configured." }, 503, origin);
          const channelId = "-1003450248195";
          const sent = await sendTelegramChat(env, channelId, "📊 Аналитика TrueShine\nНажми кнопку ниже, чтобы получить свежий отчёт о посещаемости, просмотрах страниц, источниках переходов и действиях на сайте. Отчёт придёт администратору в личный чат.", {
            inline_keyboard: [[{ text: "📊 Аналитика TrueShine", callback_data: "ts_analytics" }]]
          });
          const pinResponse = await fetch("https://api.telegram.org/bot" + env.TELEGRAM_BOT_TOKEN + "/pinChatMessage", {
            method: "POST", headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ chat_id: channelId, message_id: sent.result.message_id, disable_notification: true })
          });
          const pinResult = await pinResponse.json();
          if (!pinResponse.ok || !pinResult.ok) return json({ ok: false, message_sent: true, error: "Message was sent but Telegram could not pin it. Check bot administrator permissions." }, 502, origin);
          return json({ ok: true, message: "Analytics button published and pinned in the channel." }, 200, origin);
        }

        if (url.pathname === "/crm/analytics" && request.method === "GET") {
          await ensureAnalyticsTables(env);
          const period = url.searchParams.get("period") || "7d";
          const days = period === "1d" ? 1 : period === "30d" ? 30 : 7;
          const since = new Date(Date.now() - days * 86400000).toISOString();
          const totals = await env.DB.prepare("SELECT COUNT(*) AS pageviews,COUNT(DISTINCT session_hash) AS sessions FROM analytics_events WHERE created_at>=?").bind(since).first();
          const daily = await env.DB.prepare("SELECT substr(created_at,1,10) AS day,COUNT(*) AS views,COUNT(DISTINCT session_hash) AS sessions FROM analytics_events WHERE created_at>=? GROUP BY substr(created_at,1,10) ORDER BY day").bind(since).all();
          const pages = await env.DB.prepare("SELECT page,COUNT(*) AS views FROM analytics_events WHERE created_at>=? GROUP BY page ORDER BY views DESC LIMIT 10").bind(since).all();
          const sources = await env.DB.prepare("SELECT CASE WHEN referrer_host='' THEN 'Прямые переходы' ELSE referrer_host END AS source,COUNT(*) AS views FROM analytics_events WHERE created_at>=? GROUP BY referrer_host ORDER BY views DESC LIMIT 10").bind(since).all();
          const devices = await env.DB.prepare("SELECT device,COUNT(*) AS views FROM analytics_events WHERE created_at>=? GROUP BY device ORDER BY views DESC").bind(since).all();
          return json({ period, pageviews:Number(totals?.pageviews||0), sessions:Number(totals?.sessions||0), daily:daily.results||[], pages:pages.results||[], sources:sources.results||[], devices:devices.results||[] },200,origin);
        }
        if (url.pathname === "/crm/customers" && request.method === "GET") {
          const result = await env.DB.prepare("SELECT id,name,phone,email,telegram_chat_id,language,notes,sms_consent,points,paid_orders,client_status,discount_percent,created_at,updated_at FROM customers ORDER BY created_at DESC LIMIT 1000").all();
          const customers = (result.results || []).map(c => ({...c, sms_consent: !!c.sms_consent, tier: Number(c.paid_orders)>=10?"VIP":Number(c.paid_orders)>=3?"Silver":"Start"}));
          const counts = await env.DB.prepare("SELECT (SELECT COUNT(*) FROM orders) AS ordersCount, (SELECT COUNT(*) FROM sms_outbox WHERE status='queued') AS smsQueued").first();
          return json({ customers, ordersCount: counts?.ordersCount || 0, smsQueued: counts?.smsQueued || 0 }, 200, origin);
        }
        if (url.pathname === "/crm/customers" && request.method === "POST") {
          const name = safe(body.name), phone = safe(body.phone), email = safe(body.email), telegramChatId = safe(body.telegramChatId), language = ["ru","en","de"].includes(body.language)?body.language:"ru", notes = safe(body.notes), clientStatus = safe(body.clientStatus || "Новый").slice(0,60), discountPercent = Number(body.discountPercent ?? 0);
          if (!Number.isInteger(discountPercent) || discountPercent < 0 || discountPercent > 100) return json({ error: "Discount must be an integer from 0 to 100" }, 400, origin);
          if (!name || !phone || !/^\+[1-9]\d{6,14}$/.test(phone)) return json({ error: "Name and phone in international format (+countrycode...) are required" }, 400, origin);
          const smsConsent = body.smsConsent === true ? 1 : 0;
          const now = new Date().toISOString(), id = crypto.randomUUID();
          await env.DB.prepare("INSERT INTO customers (id,name,phone,email,telegram_chat_id,language,notes,sms_consent,sms_consent_at,client_status,discount_percent,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)")
            .bind(id,name,phone,email||null,telegramChatId||null,language,notes,smsConsent,smsConsent?now:null,clientStatus,discountPercent,now,now).run();
          return json({ ok: true, id }, 201, origin);
        }
        if (url.pathname === "/crm/customers/archive" && request.method === "POST") {
          const id = safe(body.id), confirmPhone = safe(body.confirmPhone);
          if (!id || !confirmPhone) return json({ error: "Customer ID and phone confirmation are required" }, 400, origin);
          const existing = await env.DB.prepare("SELECT id,phone FROM customers WHERE id=?").bind(id).first();
          if (!existing) return json({ error: "Customer not found" }, 404, origin);
          if (normalizePhone(existing.phone) !== normalizePhone(confirmPhone)) return json({ error: "Phone confirmation does not match" }, 403, origin);
          const accountsTable = await env.DB.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='customer_accounts'").first();
          const sessionsTable = await env.DB.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='customer_sessions'").first();
          if (accountsTable && sessionsTable) {
            await env.DB.prepare("DELETE FROM customer_sessions WHERE account_id IN (SELECT id FROM customer_accounts WHERE customer_id=?)").bind(id).run();
          }
          const result = await env.DB.prepare("UPDATE customers SET client_status='Удалён',sms_consent=0,sms_consent_at=NULL,updated_at=? WHERE id=?")
            .bind(new Date().toISOString(), id).run();
          if (!result.success || result.meta?.changes === 0) return json({ error: "Customer could not be archived" }, 500, origin);
          return json({ ok: true, id, archived: true }, 200, origin);
        }
        if (url.pathname === "/crm/customers/update" && request.method === "POST") {
          const id = safe(body.id), name = safe(body.name), phone = safe(body.phone), email = safe(body.email), telegramChatId = safe(body.telegramChatId), language = ["ru","en","de"].includes(body.language)?body.language:"ru", notes = safe(body.notes), clientStatus = safe(body.clientStatus || "Новый").slice(0,60), discountPercent = Number(body.discountPercent ?? 0);
          if (!Number.isInteger(discountPercent) || discountPercent < 0 || discountPercent > 100) return json({ error: "Discount must be an integer from 0 to 100" }, 400, origin);
          if (!id || !name || !phone || !/^\+[1-9]\d{6,14}$/.test(phone)) return json({ error: "Name, customer ID and phone in international format are required" }, 400, origin);
          const existing = await env.DB.prepare("SELECT id,sms_consent,sms_consent_at FROM customers WHERE id=?").bind(id).first();
          if (!existing) return json({ error: "Customer not found" }, 404, origin);
          const smsConsent = body.smsConsent === true ? 1 : 0;
          const now = new Date().toISOString();
          const consentAt = smsConsent ? (existing.sms_consent ? existing.sms_consent_at : now) : null;
          await env.DB.prepare("CREATE TABLE IF NOT EXISTS customer_accounts (id TEXT PRIMARY KEY, customer_id TEXT NOT NULL UNIQUE, email TEXT NOT NULL UNIQUE COLLATE NOCASE, phone_norm TEXT NOT NULL UNIQUE, password_salt TEXT NOT NULL, password_hash TEXT NOT NULL, created_at TEXT NOT NULL, FOREIGN KEY(customer_id) REFERENCES customers(id))").run();
          await env.DB.batch([
            env.DB.prepare("UPDATE customers SET name=?,phone=?,email=?,telegram_chat_id=?,language=?,notes=?,sms_consent=?,sms_consent_at=?,client_status=?,discount_percent=?,updated_at=? WHERE id=?")
              .bind(name,phone,email||null,telegramChatId||null,language,notes,smsConsent,consentAt,clientStatus,discountPercent,now,id),
            env.DB.prepare("UPDATE customer_accounts SET email=CASE WHEN ?<>'' THEN ? ELSE email END,phone_norm=? WHERE customer_id=?")
              .bind(email,email,normalizePhone(phone),id)
          ]);
          return json({ ok: true, id }, 200, origin);
        }
        if (url.pathname === "/crm/orders" && request.method === "GET") {
          const result = await env.DB.prepare("SELECT o.id,o.customer_id,o.service,o.amount_minor,o.currency,o.status,o.created_at,o.paid_at,o.service_at,o.reminder_sent_at,c.name,c.phone,c.email FROM orders o JOIN customers c ON c.id=o.customer_id ORDER BY o.created_at DESC LIMIT 1000").all();
          return json({ orders: result.results || [] }, 200, origin);
        }
        if (url.pathname === "/crm/orders" && request.method === "POST") {
          const customerId = safe(body.customerId), service = safe(body.service), currency = ["BYN","EUR"].includes(body.currency) ? body.currency : "BYN";
          const amount = Number(body.amount), rawServiceAt = String(body.serviceAt || "");
          const serviceAtDate = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(rawServiceAt) ? new Date(rawServiceAt + ":00+03:00") : new Date(NaN);
          if (!customerId || !service || service.length > 200 || !Number.isFinite(amount) || amount < 0 || amount > 100000000 || !Number.isFinite(serviceAtDate.getTime()) || serviceAtDate.getTime() <= Date.now()) return json({ error: "Укажите клиента, услугу, корректную сумму и будущие дату/время начала (время Минска)" }, 400, origin);
          const customer = await env.DB.prepare("SELECT id,name,phone,email,telegram_chat_id FROM customers WHERE id=?").bind(customerId).first();
          if (!customer) return json({ error: "Customer not found" }, 404, origin);
          const id = crypto.randomUUID(), now = new Date().toISOString(), serviceAt = serviceAtDate.toISOString(), amountMinor = Math.round(amount*100);
          await env.DB.prepare("INSERT INTO orders (id,customer_id,service,amount_minor,currency,status,created_at,paid_at,service_at,reminder_sent_at) VALUES (?,?,?,?,?,'pending',?,NULL,?,NULL)").bind(id,customerId,service,amountMinor,currency,now,serviceAt).run();
          const dateText = new Date(serviceAt).toLocaleString("ru-RU", { timeZone: "Europe/Minsk" });
          const amountText = (amountMinor/100).toLocaleString("ru-RU",{minimumFractionDigits:2,maximumFractionDigits:2});
          const customerMessage = "Здравствуйте, " + customer.name + "! Ваш заказ TrueShine создан. Услуга: " + service + ". Дата и время: " + dateText + " (время Минска). Сумма: " + amountText + " " + currency + ". Статус: Новый, ожидает подтверждения и оплаты.";
          const notice = await notifyCustomer(env, customer, "Новый заказ TrueShine", customerMessage);
          let group = "failed";
          try {
            await sendTelegram(env, "🆕 НОВЫЙ ЗАКАЗ TRUE SHINE\nЗаказ: " + id + "\nКлиент: " + customer.name + "\nТелефон: " + (customer.phone || "не указан") + "\nУслуга: " + service + "\nДата: " + dateText + " (Минск)\nСумма: " + amountText + " " + currency + "\nСтатус: Новый");
            group = "sent";
          } catch {}
          return json({ ok: true, id, notifications: { ...notice, group }, message: "Order created" }, 201, origin);
        }
        if (url.pathname === "/crm/orders/status" && request.method === "POST") {
          const orderId = safe(body.orderId), status = String(body.status || "");
          const allowedStatuses = ["pending","confirmed","in_progress","completed","cancelled"];
          if (!orderId || !allowedStatuses.includes(status)) return json({ error: "Укажите заказ и допустимый статус" }, 400, origin);
          const order = await env.DB.prepare("SELECT o.id,o.status,o.service,o.service_at,o.amount_minor,o.currency,c.id AS customer_id,c.name,c.phone,c.email,c.telegram_chat_id FROM orders o JOIN customers c ON c.id=o.customer_id WHERE o.id=?").bind(orderId).first();
          if (!order) return json({ error: "Заказ не найден" }, 404, origin);
          if (order.status === "paid") return json({ error: "Оплаченный заказ нельзя изменить. Для исправления обратитесь к администратору." }, 409, origin);
          if (order.status === "cancelled" && status !== "cancelled") return json({ error: "Отменённый заказ нельзя возобновить через эту кнопку." }, 409, origin);
          if (order.status === status) return json({ ok: true, id: orderId, status, notifications: { email: "skipped", telegram: "skipped", group: "skipped" } }, 200, origin);
          await env.DB.prepare("UPDATE orders SET status=? WHERE id=?").bind(status, orderId).run();
          await env.DB.prepare("CREATE TABLE IF NOT EXISTS customer_order_loyalty (order_id TEXT PRIMARY KEY, customer_id TEXT NOT NULL, points_used INTEGER NOT NULL DEFAULT 0, refunded_at TEXT, created_at TEXT NOT NULL, FOREIGN KEY(order_id) REFERENCES orders(id), FOREIGN KEY(customer_id) REFERENCES customers(id))").run();
          if(status==="cancelled" && order.status!=="cancelled") {
            const reservation=await env.DB.prepare("SELECT customer_id,points_used,refunded_at FROM customer_order_loyalty WHERE order_id=?").bind(orderId).first();
            if(reservation && Number(reservation.points_used)>0 && !reservation.refunded_at) {
              await env.DB.prepare("UPDATE customer_loyalty SET points=points+? WHERE customer_id=?").bind(reservation.points_used,reservation.customer_id).run();
              await env.DB.prepare("UPDATE customer_order_loyalty SET refunded_at=? WHERE order_id=? AND refunded_at IS NULL").bind(new Date().toISOString(),orderId).run();
            }
          }
          const names = { pending: "Новый", confirmed: "Подтверждён", in_progress: "В работе", completed: "Выполнен", cancelled: "Отменён", paid: "Оплачен" };
          const dateText = order.service_at ? new Date(order.service_at).toLocaleString("ru-RU", { timeZone: "Europe/Minsk" }) : "не указаны";
          const amountText = (Number(order.amount_minor || 0) / 100).toLocaleString("ru-RU", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
          const message = "Здравствуйте, " + order.name + "! Статус вашего заказа TrueShine изменён: «" + (names[order.status] || order.status) + "» → «" + names[status] + "». Услуга: " + order.service + ". Дата и время: " + dateText + " (время Минска). Сумма: " + amountText + " " + order.currency + ".";
          const notifications = await notifyCustomer(env, order, "Изменение статуса заказа TrueShine: " + names[status], message);
          let group = "failed";
          try {
            await sendTelegram(env, "🔔 ИЗМЕНЕНИЕ СТАТУСА ЗАКАЗА TRUE SHINE\nЗаказ: " + order.id + "\nКлиент: " + order.name + "\nТелефон: " + order.phone + "\nУслуга: " + order.service + "\nДата: " + dateText + " (Минск)\nСумма: " + amountText + " " + order.currency + "\nСтатус: " + (names[order.status] || order.status) + " → " + names[status]);
            group = "sent";
          } catch {}
          return json({ ok: true, id: orderId, status, notifications: { ...notifications, group } }, 200, origin);
        }
        if (url.pathname === "/crm/orders/price" && request.method === "POST") {
          const orderId=safe(body.orderId), baseAmount=Number(body.amount);
          if(!orderId||!Number.isFinite(baseAmount)||baseAmount<=0||baseAmount>100000000) return json({error:"Укажите заказ и подтверждённую цену больше нуля."},400,origin);
          const order=await env.DB.prepare("SELECT o.id,o.status,o.amount_minor,o.currency,o.service,o.service_at,c.id AS customer_id,c.name,c.phone,c.email,c.telegram_chat_id,c.discount_percent FROM orders o JOIN customers c ON c.id=o.customer_id WHERE o.id=?").bind(orderId).first();
          if(!order) return json({error:"Заказ не найден."},404,origin);
          if(Number(order.amount_minor||0)!==0) return json({error:"Цена уже установлена. Для изменения обратитесь к администратору."},409,origin);
          if(["paid","cancelled"].includes(order.status)) return json({error:"Нельзя менять цену оплаченного или отменённого заказа."},409,origin);
          const pct=Math.max(0,Math.min(100,Number(order.discount_percent||0))),finalAmount=Math.round(baseAmount*(100-pct))/100,minor=Math.round(finalAmount*100);
          await env.DB.prepare("UPDATE orders SET amount_minor=?,service=replace(service,char(10)||'Стоимость уточнит менеджер.',char(10)||'Стоимость подтверждена менеджером.') WHERE id=?").bind(minor,orderId).run();
          const amountText=(minor/100).toLocaleString("ru-RU",{minimumFractionDigits:2,maximumFractionDigits:2}),dateText=order.service_at?new Date(order.service_at).toLocaleString("ru-RU",{timeZone:"Europe/Minsk"}):"не указана";
          const msg="Менеджер TrueShine подтвердил стоимость вашей заявки. Заказ: "+order.id+". Итоговая стоимость с учётом персональной скидки "+pct+"%: "+amountText+" "+order.currency+". Дата: "+dateText+" (Минск).";
          const notice=await notifyCustomer(env,order,"Подтверждена стоимость заказа TrueShine",msg);let group="failed";
          try{await sendTelegram(env,"💰 ЦЕНА ЗАКАЗА ПОДТВЕРЖДЕНА\nЗаказ: "+order.id+"\nКлиент: "+order.name+"\nУслуга: "+order.service+"\nБазовая цена: "+baseAmount.toFixed(2)+" "+order.currency+"\nСкидка: "+pct+"%\nИтого: "+amountText+" "+order.currency+"\nДата: "+dateText+" (Минск)");group="sent";}catch{}
          return json({ok:true,amount:finalAmount,discountPercent:pct,notifications:{...notice,group}},200,origin);
        }
        if (url.pathname === "/crm/orders/paid" && request.method === "POST") {
          const orderId = safe(body.orderId);
          if (!orderId) return json({ error: "Order ID is required" }, 400, origin);
          const order = await env.DB.prepare("SELECT o.id,o.status,o.service,o.service_at,o.amount_minor,o.currency,c.id AS customer_id,c.name,c.email,c.telegram_chat_id FROM orders o JOIN customers c ON c.id=o.customer_id WHERE o.id=?").bind(orderId).first();
          if (!order) return json({ error: "Order not found" }, 404, origin);
          if (order.status !== "paid") { const now = new Date().toISOString(); await env.DB.prepare("UPDATE orders SET status='paid',paid_at=? WHERE id=?").bind(now,orderId).run(); await env.DB.prepare("UPDATE customers SET paid_orders=paid_orders+1,updated_at=? WHERE id=?").bind(now,order.customer_id).run(); await env.DB.prepare("CREATE TABLE IF NOT EXISTS customer_loyalty (customer_id TEXT PRIMARY KEY, card_number TEXT NOT NULL UNIQUE, points INTEGER NOT NULL DEFAULT 0, lifetime_points INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, FOREIGN KEY(customer_id) REFERENCES customers(id))").run(); let loyalty=await env.DB.prepare("SELECT card_number,points FROM customer_loyalty WHERE customer_id=?").bind(order.customer_id).first(); if(!loyalty){const card="TS-"+Array.from(crypto.getRandomValues(new Uint8Array(6))).map(b=>b.toString(16).padStart(2,"0")).join("").toUpperCase();await env.DB.prepare("INSERT OR IGNORE INTO customer_loyalty (customer_id,card_number,points,lifetime_points,created_at) VALUES (?,?,0,0,?)").bind(order.customer_id,card,now).run();} const earned=Math.floor((Number(order.amount_minor||0)/100)/20); if(earned>0) await env.DB.prepare("UPDATE customer_loyalty SET points=points+?,lifetime_points=lifetime_points+? WHERE customer_id=?").bind(earned,earned,order.customer_id).run(); }
          const amountText = (Number(order.amount_minor||0)/100).toLocaleString("ru-RU",{minimumFractionDigits:2,maximumFractionDigits:2});
          const dateText = order.service_at ? new Date(order.service_at).toLocaleString("ru-RU",{timeZone:"Europe/Minsk"}) : "не указаны";
          const notice = await notifyCustomer(env, order, "Заказ TrueShine оплачен", "Здравствуйте, " + order.name + "! Оплата вашего заказа TrueShine получена. Статус: Оплачен. Услуга: " + order.service + ". Дата и время: " + dateText + " (время Минска). Сумма: " + amountText + " " + order.currency + ". Спасибо за выбор TrueShine!");
          let group = "failed";
          try { await sendTelegram(env, "💳 ЗАКАЗ ОПЛАЧЕН — TRUE SHINE\nЗаказ: " + order.id + "\nКлиент: " + order.name + "\nУслуга: " + order.service + "\nДата: " + dateText + " (Минск)\nСумма: " + amountText + " " + order.currency + "\nСтатус: Оплачен"); group = "sent"; } catch {}
          return json({ ok: true, notifications: { ...notice, group }, message: "Payment marked as paid" }, 200, origin);
        }
        if (url.pathname === "/crm/sms" && request.method === "POST") {
          const customerId=safe(body.customerId), message=safe(body.message), category=body.category==="marketing"?"marketing":"service";
          if(!customerId||!message) return json({error:"Customer and message are required"},400,origin);
          const customer=await env.DB.prepare("SELECT id,phone,sms_consent FROM customers WHERE id=?").bind(customerId).first();
          if(!customer) return json({error:"Customer not found"},404,origin);
          if(category==="marketing"&&!customer.sms_consent) return json({error:"Marketing SMS requires recorded customer consent"},403,origin);
          const id=crypto.randomUUID(),now=new Date().toISOString();
          await env.DB.prepare("INSERT INTO sms_outbox (id,customer_id,phone,message,category,status,created_at) VALUES (?,?,?,?,?,'queued',?)").bind(id,customerId,customer.phone,message,category,now).run();
          return json({ok:true,queued:true,id,message:"Queued only; no SMS provider is configured."},202,origin);
        }
      } catch (error) {
        console.error("[TrueShine] CRM request failed", { path: url.pathname, message: String(error?.message || "unknown").slice(0, 300) });
        if (String(error?.message || "").includes("UNIQUE constraint failed")) return json({error:"This phone number or linked account email is already assigned to another record."},409,origin);
        return json({error:"CRM database request failed"},500,origin);
      }
      return json({error:"Not found"},404,origin);
    }
    return json({ error: "Not found" }, 404, origin);
  }
};