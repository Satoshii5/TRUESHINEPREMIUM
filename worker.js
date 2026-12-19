const ALLOWED_ORIGINS = ["https://satoshii5.github.io", "https://trueshinee.github.io"];
// OpenAI API is intentionally paused until billing is available. CRM, orders, Telegram notifications and analytics remain enabled.
const OPENAI_ENABLED = false;
// Security controls: strict origin allowlist, hashed-IP API rate limits, expiring sessions, token-gated CRM routes, and transactional loyalty redemption.
const SYSTEM_PROMPT = [
  "Ты — вежливый русскоязычный AI-консультант клининговой компании TrueShine в Минске, Беларусь.",
  "Отвечай конкретно и дружелюбно, обычно 2–5 предложений. Не придумывай цены и обещания.",
  "Цены на сайте — только предварительные ориентиры: экспресс-уборка 2,75 BYN/м² (минимум 88 BYN); поддерживающая 3,1875 BYN/м²; генеральная 5,25 BYN/м² (минимум 125 BYN); после ремонта 6,5 BYN/м² (минимум 250 BYN); после пожара 6,25 BYN/м² (минимум 375 BYN); генеральная уборка кухни от 200 BYN; стандартный санузел 80 BYN, генеральный 150 BYN; духовка и холодильник по 30 BYN; стены ванной 55 BYN; химчистка стула от 100 BYN, каждого следующего +25%; двухместный диван от 120 BYN, каждое следующее звено +25%; матрасы 130/160/200 BYN. Подписки: Базовый 291,20 BYN, Комфорт 504,40 BYN, Премиум 928,20 BYN в месяц. Всегда уточняй, что окончательная стоимость подтверждается после уточнения объекта.",
  "В калькуляторе отдельные процентные дополнительные услуги могут увеличивать расчёт на 20% каждая; фиксированные дополнения рассчитываются отдельно. Не обещай точную смету без данных об объекте и составе работ.",
  "Услуги: поддерживающая и генеральная уборка, уборка после ремонта и пожара, генеральная уборка кухни, химчистка мебели, чистка ковролина, комплексный клининг и аутсорсинг персонала.",
  "Телефоны: +375 33 684-88-44 и +375 25 908-51-27. Не утверждай, что заявка уже отправлена, пока сервер не подтвердил отправку.",
  "Ты — полноценный диалоговый помощник в стиле ChatGPT: учитывай контекст текущего диалога, задавай один уточняющий вопрос, если это необходимо, помогай подобрать услугу и объясняй различия простым языком. Не выдумывай характеристики, наличие свободных бригад, скидки или цены. Если клиент хочет оформить заказ, предложи форму заявки на сайте. Не запрашивай платёжные данные, пароли или чувствительную информацию."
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
    if (String(env.TELEGRAM_AI_ENABLED || "").toLowerCase() !== "true") {
      await sendTelegramChat(env, chatId, "Чтобы привязать аккаунт TrueShine, отправьте /start и нажмите «Поделиться моим номером».");
      return new Response("ok", { status: 200 });
    }
    try { await handleTelegramAIMessage(env, message, update); }
    catch (error) {
      console.error("[TrueShine AI] Telegram handler failed", { message: String(error?.message || "unknown").slice(0, 180) });
      try { await sendTelegramChat(env, chatId, "Извините, произошла временная ошибка. Попробуйте ещё раз или позвоните нам: +375 33 684-88-44."); } catch {}
    }
    return new Response("ok", { status: 200 });
  }
  await sendTelegramChat(env, chatId, "Чтобы привязать аккаунт TrueShine, отправьте /start и нажмите «Поделиться моим номером».");
  return new Response("ok", { status: 200 });
}

async function ensureTelegramAIStorage(env) {
  await env.DB.prepare("CREATE TABLE IF NOT EXISTS ai_conversations (id TEXT PRIMARY KEY,channel TEXT NOT NULL,external_user_id TEXT NOT NULL,customer_id TEXT,status TEXT NOT NULL DEFAULT 'open',created_at TEXT NOT NULL,updated_at TEXT NOT NULL,UNIQUE(channel,external_user_id,id))").run();
  await env.DB.prepare("CREATE TABLE IF NOT EXISTS ai_messages (id TEXT PRIMARY KEY,conversation_id TEXT NOT NULL REFERENCES ai_conversations(id),channel TEXT NOT NULL,direction TEXT NOT NULL CHECK(direction IN ('inbound','outbound')),body TEXT NOT NULL,provider_message_id TEXT,created_at TEXT NOT NULL,UNIQUE(channel,provider_message_id))").run();
  await env.DB.prepare("CREATE TABLE IF NOT EXISTS ai_order_requests (id TEXT PRIMARY KEY,conversation_id TEXT NOT NULL REFERENCES ai_conversations(id),channel TEXT NOT NULL,customer_name TEXT,phone TEXT,service TEXT,area_m2 REAL,address TEXT,requested_datetime TEXT,details TEXT NOT NULL DEFAULT '',status TEXT NOT NULL DEFAULT 'awaiting_details',created_at TEXT NOT NULL,updated_at TEXT NOT NULL,reviewed_by TEXT,reviewed_at TEXT)").run();
  await env.DB.prepare("CREATE TABLE IF NOT EXISTS ai_webhook_events (id TEXT PRIMARY KEY,channel TEXT NOT NULL,provider_event_id TEXT NOT NULL,received_at TEXT NOT NULL,processed_at TEXT,status TEXT NOT NULL DEFAULT 'received',error_code TEXT)").run();
  await env.DB.prepare("CREATE TABLE IF NOT EXISTS ai_order_decisions (id TEXT PRIMARY KEY,request_id TEXT NOT NULL,decision TEXT NOT NULL,actor_id TEXT NOT NULL,approved_service TEXT,final_price_minor INTEGER,currency TEXT,confirmed_datetime TEXT,admin_note TEXT NOT NULL DEFAULT '',created_at TEXT NOT NULL)").run();
  await env.DB.prepare("CREATE TABLE IF NOT EXISTS ai_admin_audit (id TEXT PRIMARY KEY,actor_id TEXT NOT NULL,action TEXT NOT NULL,entity_type TEXT NOT NULL,entity_id TEXT NOT NULL,before_json TEXT,after_json TEXT,created_at TEXT NOT NULL)").run();
  await env.DB.prepare("CREATE INDEX IF NOT EXISTS idx_ai_order_requests_status ON ai_order_requests(status)").run();
  await env.DB.prepare("CREATE INDEX IF NOT EXISTS idx_ai_messages_conversation ON ai_messages(conversation_id)").run();
  await env.DB.prepare("CREATE INDEX IF NOT EXISTS idx_ai_conversations_customer ON ai_conversations(customer_id)").run();
}
async function getAIConversation(env, channel, externalUserId) {
  const found = await env.DB.prepare("SELECT id FROM ai_conversations WHERE channel=? AND external_user_id=? AND status='open' ORDER BY updated_at DESC LIMIT 1").bind(channel,String(externalUserId)).first();
  if (found) return found.id;
  const id = crypto.randomUUID(), t = new Date().toISOString();
  await env.DB.prepare("INSERT INTO ai_conversations (id,channel,external_user_id,status,created_at,updated_at) VALUES (?,?,?,'open',?,?)").bind(id,channel,String(externalUserId),t,t).run();
  return id;
}
async function telegramAIConversation(env, chatId) {
  return getAIConversation(env, "telegram", chatId);
}
async function telegramAINotifyAdmins(env, summary) {
  if (!env.TELEGRAM_BOT_TOKEN) return false;
  const ids = String(env.TELEGRAM_ADMIN_IDS || "").split(",").map(x => x.trim()).filter(x => /^\d+$/.test(x));
  const recipients = [...new Set([...ids, ...(env.TELEGRAM_CHAT_ID ? [String(env.TELEGRAM_CHAT_ID)] : [])])];
  if (!recipients.length) return false;
  let delivered = false;
  for (const id of recipients) {
    try { await sendTelegramChat(env,id,summary); delivered = true; }
    catch (error) { console.error("[TrueShine AI] Admin notification failed", { recipientConfigured: true }); }
  }
  return delivered;
}
async function telegramAICreateRequest(env, conversationId, fields) {
  const cleanField = (v,max=500) => String(v ?? "").replace(/[\u0000-\u001f\u007f]/g," ").trim().slice(0,max);
  const name = cleanField(fields.customer_name,120) || null;
  const phone = cleanField(fields.phone,40) || null;
  const service = cleanField(fields.service,160) || null;
  const areaValue = Number(fields.area_m2);
  const area = Number.isFinite(areaValue) && areaValue > 0 && areaValue <= 100000 ? areaValue : null;
  const address = cleanField(fields.address,300) || null;
  const requested = cleanField(fields.requested_datetime,120) || null;
  const details = cleanField(fields.details,1500);
  const id = crypto.randomUUID(), t = new Date().toISOString();
  let customerId = null;
  if (phone) {
    const normalized = normalizePhone(phone);
    const rows = await env.DB.prepare("SELECT id,phone FROM customers WHERE phone IS NOT NULL LIMIT 5000").all();
    const match = (rows.results || []).find(x => normalizePhone(x.phone) === normalized);
    if (match) customerId = match.id;
  }
  if (customerId) await env.DB.prepare("UPDATE ai_conversations SET customer_id=?,updated_at=? WHERE id=? AND customer_id IS NULL").bind(customerId,t,conversationId).run();
  await env.DB.prepare("INSERT INTO ai_order_requests (id,conversation_id,channel,customer_name,phone,service,area_m2,address,requested_datetime,details,status,created_at,updated_at) VALUES (?,?,'telegram',?,?,?,?,?,?,?,'awaiting_details',?,?)")
    .bind(id,conversationId,name,phone,service,area,address,requested,details,t,t).run();
  const summary = [
    "🧹 НОВАЯ AI-ЗАЯВКА TRUESHINE",
    "Канал: Telegram",
    "Имя: " + (name || "не указано"),
    "Телефон: " + (phone || "не указан"),
    "Услуга: " + (service || "не указана"),
    "Площадь: " + (area ? area + " м²" : "не указана"),
    "Адрес: " + (address || "не указан"),
    "Дата/время: " + (requested || "не указаны"),
    "Детали: " + (details || "—"),
    "ID заявки: " + id,
    "Статус: ожидает проверки менеджером; заказ не подтверждён."
  ].join("\n");
  const notified = await telegramAINotifyAdmins(env,summary);
  return { id, notified };
}
async function handleTelegramAIMessage(env, message, update) {
  await ensureTelegramAIStorage(env);
  const chatId = String(message.chat.id), userText = String(message.text || "").trim().slice(0,4000);
  if (!userText) return;
  const eventKey = String(update?.update_id ?? (chatId + ":" + message.message_id));
  if (!OPENAI_ENABLED || !env.OPENAI_API_KEY) {
    const existing = await env.DB.prepare("SELECT id,status FROM ai_webhook_events WHERE channel='telegram' AND provider_event_id=? LIMIT 1").bind(eventKey).first();
    if (existing && existing.status === "processed") return;
    if (!existing) {
      await env.DB.prepare("INSERT INTO ai_webhook_events (id,channel,provider_event_id,received_at,status) VALUES (?,'telegram',?,?,'received')")
        .bind(crypto.randomUUID(),eventKey,new Date().toISOString()).run();
    }
    const conversationId = await telegramAIConversation(env,chatId), now = new Date().toISOString();
    await env.DB.prepare("INSERT OR IGNORE INTO ai_messages (id,conversation_id,channel,direction,body,provider_message_id,created_at) VALUES (?,?,'telegram','inbound',?,?,?)")
      .bind(crypto.randomUUID(),conversationId,userText,"tg:"+chatId+":"+String(message.message_id||eventKey),now).run();
    const pausedReply = "ИИ-консультант TrueShine временно отключён. Чтобы оформить заявку, воспользуйтесь формой на сайте или позвоните нам: +375 33 684-88-44.";
    const sent = await sendTelegramChat(env,chatId,pausedReply);
    await env.DB.prepare("INSERT OR IGNORE INTO ai_messages (id,conversation_id,channel,direction,body,provider_message_id,created_at) VALUES (?,?,'telegram','outbound',?,?,?)")
      .bind(crypto.randomUUID(),conversationId,pausedReply,"tg:"+chatId+":paused:"+String(sent.result?.message_id||eventKey),new Date().toISOString()).run();
    await env.DB.prepare("UPDATE ai_conversations SET updated_at=? WHERE id=?").bind(new Date().toISOString(),conversationId).run();
    await env.DB.prepare("UPDATE ai_webhook_events SET status='processed',processed_at=? WHERE channel='telegram' AND provider_event_id=?")
      .bind(new Date().toISOString(),eventKey).run();
    return;
  }
  const existing = await env.DB.prepare("SELECT id,status FROM ai_webhook_events WHERE channel='telegram' AND provider_event_id=? LIMIT 1").bind(eventKey).first();
  if (existing && existing.status === "processed") return;
  if (!existing) {
    await env.DB.prepare("INSERT INTO ai_webhook_events (id,channel,provider_event_id,received_at,status) VALUES (?,'telegram',?,?,'received')")
      .bind(crypto.randomUUID(),eventKey,new Date().toISOString()).run();
  }
  const conversationId = await telegramAIConversation(env,chatId), now = new Date().toISOString();
  const providerMessageId = "tg:" + chatId + ":" + String(message.message_id || eventKey);
  const prior = await env.DB.prepare("SELECT id FROM ai_messages WHERE channel='telegram' AND provider_message_id=?").bind(providerMessageId).first();
  if (!prior) {
    await env.DB.prepare("INSERT INTO ai_messages (id,conversation_id,channel,direction,body,provider_message_id,created_at) VALUES (?,?,'telegram','inbound',?,?,?)")
      .bind(crypto.randomUUID(),conversationId,userText,providerMessageId,now).run();
  }
  const history = await env.DB.prepare("SELECT direction,body FROM ai_messages WHERE conversation_id=? ORDER BY created_at DESC LIMIT 16").bind(conversationId).all();
  const messages = (history.results || []).reverse().map(x => ({ role:x.direction === "inbound" ? "user" : "assistant", content:x.body }));
  const tools = [{
    type:"function",
    function:{
      name:"submit_order_request",
      description:"Создать предварительную заявку только если клиент явно хочет заказать услугу или просит оформить заявку И уже сообщил имя, действующий номер телефона и услугу. Не создавать заявку только из-за вопроса о цене. Адрес и желаемое время уточняй по возможности; неизвестные необязательные данные передавай пустыми строками, area_m2=0.",
      parameters:{
        type:"object",
        properties:{
          customer_name:{type:"string"},phone:{type:"string"},service:{type:"string"},
          area_m2:{type:"number"},address:{type:"string"},requested_datetime:{type:"string"},details:{type:"string"}
        },
        required:["customer_name","phone","service","area_m2","address","requested_datetime","details"],
        additionalProperties:false
      }
    }
  }];
  const system = SYSTEM_PROMPT + "\n\nТы работаешь в Telegram TrueShine. Задавай только один уточняющий вопрос за раз. Не утверждай, что заказ подтверждён. Не отправляй клиента заполнять форму сайта: помоги оформить предварительную заявку прямо в чате. Сначала собери имя, действующий телефон и услугу; по возможности уточни площадь, адрес, дату и время. При явной просьбе клиента создать заявку и наличии имени, телефона и услуги вызови submit_order_request. Стоимость и свободное время окончательно подтверждает менеджер.";
  const response = await fetch("https://api.openai.com/v1/chat/completions",{
    method:"POST",
    headers:{Authorization:"Bearer "+env.OPENAI_API_KEY,"Content-Type":"application/json"},
    body:JSON.stringify({model:env.OPENAI_MODEL || "gpt-4.1-mini",temperature:0.3,max_tokens:650,messages:[{role:"system",content:system},...messages],tools,tool_choice:"auto"})
  });
  if (!response.ok) {
    const errorPayload = await response.json().catch(() => ({}));
    const apiError = errorPayload?.error || {};
    const errorCode = String(apiError.code || apiError.type || "unknown").replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 60);
    await env.DB.prepare("UPDATE ai_webhook_events SET status='failed',processed_at=?,error_code=? WHERE channel='telegram' AND provider_event_id=?")
      .bind(new Date().toISOString(),"openai_http_"+response.status+"_"+errorCode,eventKey).run();
    await telegramAINotifyAdmins(env,"⚠️ TrueShine AI: OpenAI отклонил запрос. HTTP "+response.status+"; код: "+errorCode+". Проверь OPENAI_API_KEY, доступ к модели и биллинг проекта OpenAI. Секреты и текст клиента не передавались.");
    await sendTelegramChat(env,chatId,"Извините, сейчас не удалось подготовить ответ. Попробуйте ещё раз немного позже или позвоните нам: +375 33 684-88-44.");
    return;
  }
  const payload = await response.json(), choice = payload.choices?.[0]?.message;
  if (!choice) throw new Error("OpenAI returned an empty Telegram response");
  let answer = String(choice.content || "").trim(), order = null;
  const call = (choice.tool_calls || []).find(x => x.function?.name === "submit_order_request");
  if (call) {
    let fields = {};
    try { fields = JSON.parse(call.function.arguments || "{}"); } catch { fields = {}; }
    const cleanPhone = normalizePhone(fields.phone);
    const missingQuestion = !String(fields.customer_name || "").trim()
      ? "Как к вам обращаться?"
      : (!/^\d{7,15}$/.test(cleanPhone)
        ? "Укажите, пожалуйста, действующий номер телефона в международном формате, например +375..."
        : (!String(fields.service || "").trim() ? "Какую услугу TrueShine вы хотите заказать?" : ""));
    if (missingQuestion) {
      answer = missingQuestion;
    } else {
    order = await telegramAICreateRequest(env,conversationId,fields);
    const toolMessages = messages.concat([
      {role:"assistant",content:choice.content || null,tool_calls:[call]},
      {role:"tool",tool_call_id:call.id,content:JSON.stringify({request_created:true,request_id:order.id,manager_notified:order.notified,order_confirmed:false})}
    ]);
    const followup = await fetch("https://api.openai.com/v1/chat/completions",{
      method:"POST",headers:{Authorization:"Bearer "+env.OPENAI_API_KEY,"Content-Type":"application/json"},
      body:JSON.stringify({model:env.OPENAI_MODEL || "gpt-4.1-mini",temperature:0.3,max_tokens:400,messages:[{role:"system",content:system},...toolMessages]})
    });
    if (followup.ok) {
      const followData = await followup.json();
      answer = String(followData.choices?.[0]?.message?.content || "").trim();
    }
    if (!answer) answer = "Спасибо! Я передал вашу заявку менеджеру TrueShine. Менеджер уточнит стоимость и возможность выбранного времени. Пока заказ не считается подтверждённым.";
    }
  }
  if (!answer) answer = "Подскажите, пожалуйста, немного подробнее, чтобы я мог помочь.";
  const sent = await sendTelegramChat(env,chatId,answer);
  await env.DB.prepare("INSERT INTO ai_messages (id,conversation_id,channel,direction,body,provider_message_id,created_at) VALUES (?,?,'telegram','outbound',?,?,?)")
    .bind(crypto.randomUUID(),conversationId,answer,"tg:"+chatId+":"+String(sent.result?.message_id || crypto.randomUUID()),new Date().toISOString()).run();
  await env.DB.prepare("UPDATE ai_conversations SET updated_at=? WHERE id=?").bind(new Date().toISOString(),conversationId).run();
  await env.DB.prepare("UPDATE ai_webhook_events SET status='processed',processed_at=? WHERE channel='telegram' AND provider_event_id=?")
    .bind(new Date().toISOString(),eventKey).run();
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

const AI_ADMIN_HTML = `<!doctype html>
<html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>TrueShine AI Manager</title>
<style>
:root{color-scheme:dark;font-family:Inter,system-ui,-apple-system,sans-serif;background:#101914;color:#f2eee4}*{box-sizing:border-box}body{margin:0;padding:20px;max-width:1180px;margin:auto}.brand{color:#d7c49a;letter-spacing:.18em;font-size:12px}h1{font-size:26px;margin:8px 0 18px}.card{background:#19251e;border:1px solid #34463a;border-radius:16px;padding:18px;margin:14px 0}input,button,select{font:inherit;border-radius:10px;padding:11px;border:1px solid #526356;background:#101914;color:#f2eee4}input{width:100%;margin:8px 0}button{cursor:pointer;background:#cdbb91;color:#172019;border:0;font-weight:700}.secondary{background:#34463a;color:white}.danger{background:#874e48;color:white}.tabs,.row{display:flex;gap:8px;flex-wrap:wrap;align-items:center}.tabs button{flex:1;min-width:110px}.muted{color:#b6c0b5;font-size:13px}.item{border-top:1px solid #34463a;padding:14px 0}.item h3{margin:0 0 7px;font-size:16px}.pill{display:inline-block;border:1px solid #60715f;padding:3px 8px;border-radius:99px;font-size:12px;color:#d7c49a}.hidden{display:none}.error{color:#ffaaa0}.ok{color:#b9d6a8}.detail{white-space:pre-wrap;overflow-wrap:anywhere;background:#101914;padding:12px;border-radius:10px;margin:8px 0}.row>*{flex:1}@media(max-width:600px){body{padding:12px}.row{display:block}.row>*{width:100%;margin:4px 0}}
</style></head><body><div class="brand">TRUESHINE PREMIUM · MINSK</div><h1>AI Manager — рабочая панель</h1>
<section class="card" id="login"><b>Защищённый вход</b><p class="muted">Введите CRM_ADMIN_TOKEN из секретов Cloudflare. Токен остаётся только в памяти этой страницы.</p><input id="token" type="password" autocomplete="off" placeholder="Токен администратора"><button id="connect">Войти</button><p id="loginmsg" class="muted"></p></section>
<section id="app" class="hidden"><div class="row"><div class="card"><div class="muted">Диалогов</div><h2 id="conversationCount">—</h2></div><div class="card"><div class="muted">AI-заявок</div><h2 id="requestCount">—</h2></div><div class="card"><div class="muted">Клиентов CRM</div><h2 id="customerCount">—</h2></div></div>
<div class="tabs"><button data-tab="conversations" class="secondary">Диалоги</button><button data-tab="requests" class="secondary">Заявки</button><button data-tab="customers" class="secondary">Клиенты</button><button data-tab="director" class="secondary">ИИ-директор</button></div>
<div class="card"><div class="row"><h2 id="heading">Диалоги</h2><select id="filter"><option value="">Все статусы</option><option value="awaiting_details">Ожидают уточнения</option><option value="approved">Одобрены</option><option value="rejected">Отклонены</option></select><button id="refresh" class="secondary">Обновить</button></div><div id="content" class="muted">Загрузка…</div></div>
<div id="messagesModal" class="card hidden"><div class="row"><h2>История диалога</h2><button id="closeMessages" class="secondary">Закрыть</button></div><div id="messages"></div></div>
</section>
<script>
let token="",tab="conversations";const $=id=>document.getElementById(id);
async function api(path,opts={}){const r=await fetch(path,{...opts,headers:{"Authorization":"Bearer "+token,"Content-Type":"application/json",...(opts.headers||{})}});let d={};try{d=await r.json()}catch{}if(!r.ok)throw Error(d.error||"Ошибка запроса");return d}
function el(tag,cls,txt){const n=document.createElement(tag);if(cls)n.className=cls;if(txt!==undefined)n.textContent=txt;return n}
function showError(e){$("content").textContent=e.message;$("content").className="error"}
async function refresh(){try{const s=await api("/ai-admin/summary");$("conversationCount").textContent=s.conversations;$("requestCount").textContent=s.requests;$("customerCount").textContent=s.customers;await loadTab()}catch(e){showError(e)}}
async function loadTab(){
 try{
  $("content").replaceChildren();
  if(tab==="director"){
   $("heading").textContent="ИИ-директор";
   $("filter").classList.add("hidden");
   const d=await api("/ai-admin/director"),m=d.metrics;
   const money=v=>(Number(v||0)/100).toLocaleString("ru-RU",{minimumFractionDigits:2,maximumFractionDigits:2})+" BYN";
   const metrics=el("div","detail",
    "Период: последние 30 дней\n"+
    "Оплаченных заказов: "+m.paid_orders_30d+"\n"+
    "Полученная выручка: "+money(m.paid_revenue_minor_30d)+"\n"+
    "Средний оплаченный чек: "+money(m.average_paid_order_minor_30d)+"\n"+
    "Клиентов в CRM: "+m.customers_total+"\n"+
    "Новых клиентов за 30 дней: "+m.new_customers_30d+"\n"+
    "Расходы за последние 30 дней: "+money(m.expenses_30d_minor)+"\n"+
    "Остаток выручки после внесённых расходов за тот же период: "+money(m.simple_remainder_minor)+"\n"+
    "Расходы с начала месяца: "+money(m.expenses_current_month_minor)+"\n"+
    "Важно: это не чистая прибыль; учтены только расходы, внесённые в AI Manager."
   );
   $("content").append(metrics);
   const analyze=el("button","","Сформировать анализ ИИ-директора");
   const analysis=el("div","detail","Нажмите кнопку, чтобы получить управленческий анализ.");
   analyze.onclick=async()=>{analyze.disabled=true;analyze.textContent="Анализирую…";try{const result=await api("/ai-admin/director/analyze",{method:"POST",body:"{}"});analysis.textContent=result.analysis||"Недостаточно данных."}catch(e){analysis.textContent=e.message}finally{analyze.disabled=false;analyze.textContent="Сформировать анализ ИИ-директора"}};
   $("content").append(analyze,analysis);
   const form=el("div","item"),formTitle=el("h3","","Добавить расход бизнеса");
   const category=el("input");category.placeholder="Категория (например, транспорт)";category.maxLength=80;
   const amount=el("input");amount.type="number";amount.step="0.01";amount.min="0.01";amount.placeholder="Сумма, BYN";
   const date=el("input");date.type="date";date.value=new Date(Date.now()+3*60*60*1000).toISOString().slice(0,10);
   const description=el("input");description.placeholder="Комментарий к расходу";description.maxLength=500;
   const add=el("button","","Сохранить расход");
   add.onclick=async()=>{try{await api("/ai-admin/expenses",{method:"POST",body:JSON.stringify({category:category.value,amount:amount.value,occurred_on:date.value,description:description.value,actor_id:"admin"})});await loadTab()}catch(e){alert(e.message)}};
   form.append(formTitle,category,amount,date,description,add);
   $("content").append(form);
   const expenseData=await api("/ai-admin/expenses");
   const expenseTitle=el("h3","","Последние расходы");
   $("content").append(expenseTitle);
   if(!expenseData.expenses.length){$("content").append(el("p","muted","Расходы ещё не внесены."))}
   for(const item of expenseData.expenses.slice(0,10)){
    $("content").append(el("p","muted",item.occurred_on+" · "+item.category+" · "+money(item.amount_minor)+" · "+(item.description||"—")));
   }
   return;
  }
  $("heading").textContent=tab==="conversations"?"Диалоги клиентов":tab==="requests"?"Заявки клиентов":"Клиенты и статусы";
  $("filter").classList.toggle("hidden",tab!=="requests");
  const path=tab==="conversations"?"/ai-admin/conversations":tab==="requests"?"/ai-admin/requests"+($("filter").value?"?status="+encodeURIComponent($("filter").value):""):"/ai-admin/customers";
  const d=await api(path);
  const list=tab==="conversations"?d.conversations:tab==="requests"?d.requests:d.customers;
  if(!list.length){$("content").textContent="Записей пока нет.";return}
  for(const q of list){
   const card=el("article","item");
   const title=el("h3","",tab==="conversations"?(q.customer_name||"Диалог")+" · "+q.channel:tab==="requests"?(q.customer_name||"Клиент без имени")+" · "+(q.service||"Услуга не указана"):(q.name||"Клиент")+" · "+(q.phone||""));
   const meta=el("p","muted",tab==="conversations"?["Последнее сообщение: "+(q.last_message||"—"),"Обновлён: "+q.updated_at,"Сообщений: "+q.message_count,"Статус: "+q.status].join(" | "):tab==="requests"?["Телефон: "+(q.phone||"—"),"Площадь: "+(q.area_m2?q.area_m2+" м²":"—"),"Адрес: "+(q.address||"—"),"Когда: "+(q.requested_datetime||"—"),"Канал: "+q.channel,"Статус: "+q.status,"Детали: "+(q.details||"—")].join(" | "):["Телефон: "+q.phone,"Email: "+(q.email||"—"),"Статус клиента: "+(q.client_status||"Новый"),"Оплаченных заказов: "+q.paid_orders,"Telegram привязан: "+(q.telegram_chat_id?"да":"нет")].join(" | "));
   card.append(title,meta);
   if(tab==="conversations"){const b=el("button","secondary","Открыть переписку");b.onclick=()=>loadMessages(q.id);card.append(b)}
   if(tab==="requests"){
    const actions=el("div","row");
    for(const [label,decision,cls] of [["Принять обращение","approve",""],["Отклонить","reject","danger"],["Запросить данные","request_info","secondary"]]){
     const b=el("button",cls,label);
     b.onclick=async()=>{try{await api("/ai-admin/requests/"+q.id+"/decision",{method:"POST",body:JSON.stringify({decision,actor_id:"admin"})});await refresh()}catch(e){alert(e.message)}};
     actions.append(b);
    }
    card.append(actions);
   }
   $("content").append(card);
  }
 }catch(e){showError(e)}
}
async function loadMessages(id){try{const d=await api("/ai-admin/conversations/"+id+"/messages");$("messages").replaceChildren();for(const m of d.messages){const block=el("div","detail",(m.direction==="inbound"?"Клиент":"TrueShine")+" · "+m.created_at+"\n"+m.body);$("messages").append(block)}$("messagesModal").classList.remove("hidden")}catch(e){alert(e.message)}}
$("connect").onclick=async()=>{token=$("token").value.trim();try{await api("/ai-admin/summary");$("login").classList.add("hidden");$("app").classList.remove("hidden");await refresh()}catch(e){token="";$("loginmsg").textContent=e.message;$("loginmsg").className="error"}};
document.querySelectorAll("[data-tab]").forEach(b=>b.onclick=()=>{tab=b.dataset.tab;loadTab()});$("refresh").onclick=refresh;$("filter").onchange=loadTab;$("closeMessages").onclick=()=>$("messagesModal").classList.add("hidden");
</script></body></html>`;
async function ensureAIAdminTables(env) {
  await ensureTelegramAIStorage(env);
  await env.DB.prepare("CREATE TABLE IF NOT EXISTS ai_business_expenses (id TEXT PRIMARY KEY,category TEXT NOT NULL,amount_minor INTEGER NOT NULL CHECK(amount_minor >= 0),currency TEXT NOT NULL DEFAULT 'BYN' CHECK(currency='BYN'),occurred_on TEXT NOT NULL,description TEXT NOT NULL DEFAULT '',source_reference TEXT NOT NULL DEFAULT '',created_by TEXT NOT NULL,created_at TEXT NOT NULL)").run();
}
async function getAIDirectorMetrics(env) {
  const since = new Date(Date.now()-30*86400000).toISOString();
  const sinceDate = since.slice(0,10);
  const minskNow = new Date(Date.now()+3*60*60*1000).toISOString();
  const monthStart = minskNow.slice(0,7)+"-01";
  const [sales,orders,customers,leads,expenses,expenses30] = await Promise.all([
    env.DB.prepare("SELECT COUNT(*) AS count,COALESCE(SUM(amount_minor),0) AS revenue FROM orders WHERE status='paid' AND paid_at>=?").bind(since).first(),
    env.DB.prepare("SELECT status,COUNT(*) AS count FROM orders GROUP BY status").all(),
    env.DB.prepare("SELECT COUNT(*) AS total,SUM(CASE WHEN created_at>=? THEN 1 ELSE 0 END) AS new_count FROM customers WHERE client_status<>'Удалён'").bind(since).first(),
    env.DB.prepare("SELECT status,COUNT(*) AS count FROM ai_order_requests WHERE created_at>=? GROUP BY status").bind(since).all(),
    env.DB.prepare("SELECT COALESCE(SUM(amount_minor),0) AS total FROM ai_business_expenses WHERE occurred_on>=?").bind(monthStart).first(),
    env.DB.prepare("SELECT COALESCE(SUM(amount_minor),0) AS total FROM ai_business_expenses WHERE occurred_on>=?").bind(sinceDate).first()
  ]);
  const paidRevenue = Number(sales?.revenue||0), expenseTotal = Number(expenses?.total||0), expense30 = Number(expenses30?.total||0);
  return {
    period_days:30,
    paid_orders_30d:Number(sales?.count||0),
    paid_revenue_minor_30d:paidRevenue,
    average_paid_order_minor_30d:Number(sales?.count||0)?Math.round(paidRevenue/Number(sales.count)):0,
    customers_total:Number(customers?.total||0),
    new_customers_30d:Number(customers?.new_count||0),
    orders_by_status:orders.results||[],
    ai_requests_30d:leads.results||[],
    expenses_current_month_minor:expenseTotal,
    expenses_30d_minor:expense30,
    simple_remainder_minor:paidRevenue-expense30,
    currency:"BYN"
  };
}
async function handleAIAdmin(request, env, url, origin, body = {}) {
  if (!env.CRM_ADMIN_TOKEN || request.headers.get("Authorization") !== "Bearer " + env.CRM_ADMIN_TOKEN) return json({error:"Unauthorized"},401,origin);
  if (!env.DB) return json({error:"Database unavailable"},503,origin);
  await ensureAIAdminTables(env);
  if (url.pathname === "/ai-admin/director" && request.method === "GET") {
    const metrics=await getAIDirectorMetrics(env);
    return json({ok:true,metrics},200,origin);
  }
  if (url.pathname === "/ai-admin/director/analyze" && request.method === "POST") {
    if (!OPENAI_ENABLED || !env.OPENAI_API_KEY) return json({error:"ИИ-анализ временно отключён; CRM и аналитические данные доступны."},503,origin);
    const metrics=await getAIDirectorMetrics(env);
    const response=await fetch("https://api.openai.com/v1/responses",{
      method:"POST",
      headers:{Authorization:"Bearer "+env.OPENAI_API_KEY,"Content-Type":"application/json"},
      body:JSON.stringify({
        model:env.OPENAI_MODEL||"gpt-4.1-mini",
        instructions:"Ты — ИИ-директор TrueShine Premium, клининговой компании в Минске. Анализируй только переданные агрегированные показатели за период. Не выдумывай данные и не выдавай простую разницу выручки и расходов за чистую прибыль: расходов может быть учтено не полностью. Дай краткую оценку, 3 главных наблюдения, риски и 3 конкретных действия на ближайшие 7 дней. Если данных мало — прямо скажи, чего не хватает.",
        input:JSON.stringify(metrics),
        max_output_tokens:700
      })
    });
    if(!response.ok) return json({error:"AI director analysis is temporarily unavailable"},502,origin);
    const data=await response.json();
    let analysis=String(data.output_text||"");
    if(!analysis&&Array.isArray(data.output)) for(const item of data.output) for(const part of (item.content||[])) if(part.type==="output_text") analysis+=part.text||"";
    return json({ok:true,metrics,analysis:analysis||"Недостаточно данных для анализа."},200,origin);
  }
  if (url.pathname === "/ai-admin/expenses" && request.method === "GET") {
    const rows=await env.DB.prepare("SELECT id,category,amount_minor,currency,occurred_on,description,created_at FROM ai_business_expenses ORDER BY occurred_on DESC,created_at DESC LIMIT 100").all();
    return json({ok:true,expenses:rows.results||[]},200,origin);
  }
  if (url.pathname === "/ai-admin/expenses" && request.method === "POST") {
    const category=String(body.category||"").trim().slice(0,80),amount=Number(body.amount),occurred=String(body.occurred_on||new Date().toISOString().slice(0,10));
    const description=String(body.description||"").replace(/[\u0000-\u001f\u007f]/g," ").trim().slice(0,500);
    const occurredDate=new Date(occurred+"T00:00:00Z");
    if(!category||!Number.isFinite(amount)||amount<=0||amount>10000000||!/^\d{4}-\d{2}-\d{2}$/.test(occurred)||!Number.isFinite(occurredDate.getTime())||occurredDate.toISOString().slice(0,10)!==occurred) return json({error:"Укажите категорию, сумму и корректную дату расхода."},400,origin);
    const id=crypto.randomUUID(),t=new Date().toISOString();
    await env.DB.prepare("INSERT INTO ai_business_expenses (id,category,amount_minor,currency,occurred_on,description,source_reference,created_by,created_at) VALUES (?,?,?,'BYN',?,?, '',?,?)")
      .bind(id,category,Math.round(amount*100),occurred,description,String(body.actor_id||"admin").slice(0,120),t).run();
    return json({ok:true,id},201,origin);
  }
  if (url.pathname === "/ai-admin/summary" && request.method === "GET") {
    const [c,r,u] = await Promise.all([
      env.DB.prepare("SELECT COUNT(*) AS n FROM ai_conversations").first(),
      env.DB.prepare("SELECT COUNT(*) AS n FROM ai_order_requests").first(),
      env.DB.prepare("SELECT COUNT(*) AS n FROM customers WHERE client_status<>'Удалён'").first()
    ]);
    return json({ok:true,conversations:Number(c?.n||0),requests:Number(r?.n||0),customers:Number(u?.n||0)},200,origin);
  }
  if (url.pathname === "/ai-admin/conversations" && request.method === "GET") {
    const rows = await env.DB.prepare("SELECT c.id,c.channel,c.external_user_id,c.customer_id,c.status,c.created_at,c.updated_at,(SELECT body FROM ai_messages m WHERE m.conversation_id=c.id ORDER BY m.created_at DESC LIMIT 1) AS last_message,(SELECT COUNT(*) FROM ai_messages m WHERE m.conversation_id=c.id) AS message_count,(SELECT customer_name FROM ai_order_requests q WHERE q.conversation_id=c.id ORDER BY q.created_at DESC LIMIT 1) AS customer_name FROM ai_conversations c ORDER BY c.updated_at DESC LIMIT 100").all();
    return json({ok:true,conversations:rows.results||[]},200,origin);
  }
  const msgMatch=url.pathname.match(new RegExp("^/ai-admin/conversations/([a-f0-9-]+)/messages$","i"));
  if (msgMatch && request.method==="GET") {
    const rows=await env.DB.prepare("SELECT direction,body,created_at FROM ai_messages WHERE conversation_id=? ORDER BY created_at ASC LIMIT 200").bind(msgMatch[1]).all();
    return json({ok:true,messages:rows.results||[]},200,origin);
  }
  if (url.pathname === "/ai-admin/requests" && request.method === "GET") {
    const status=String(url.searchParams.get("status")||"").slice(0,40);
    const rows=status
      ? await env.DB.prepare("SELECT * FROM ai_order_requests WHERE status=? ORDER BY created_at DESC LIMIT 100").bind(status).all()
      : await env.DB.prepare("SELECT * FROM ai_order_requests ORDER BY created_at DESC LIMIT 100").all();
    return json({ok:true,requests:rows.results||[]},200,origin);
  }
  const decisionMatch=url.pathname.match(new RegExp("^/ai-admin/requests/([a-f0-9-]+)/decision$","i"));
  if (decisionMatch && request.method==="POST") {
    const decision=String(body.decision||"");
    if(!["approve","reject","request_info"].includes(decision))return json({error:"Invalid decision"},400,origin);
    const req=await env.DB.prepare("SELECT * FROM ai_order_requests WHERE id=?").bind(decisionMatch[1]).first();
    if(!req)return json({error:"Request not found"},404,origin);
    const status=decision==="approve"?"approved":decision==="reject"?"rejected":"awaiting_details";
    const actor=String(body.actor_id||"admin").slice(0,120),note=String(body.admin_note||"").slice(0,1000),t=new Date().toISOString();
    await env.DB.batch([
      env.DB.prepare("INSERT INTO ai_order_decisions (id,request_id,decision,actor_id,approved_service,final_price_minor,currency,confirmed_datetime,admin_note,created_at) VALUES (?,?,?,?,?,?,?,?,?,?)")
        .bind(crypto.randomUUID(),req.id,decision,actor,req.service,null,null,req.requested_datetime,note,t),
      env.DB.prepare("UPDATE ai_order_requests SET status=?,reviewed_by=?,reviewed_at=?,updated_at=? WHERE id=?").bind(status,actor,t,t,req.id),
      env.DB.prepare("INSERT INTO ai_admin_audit (id,actor_id,action,entity_type,entity_id,after_json,created_at) VALUES (?,?,?,?,?,?,?)")
        .bind(crypto.randomUUID(),actor,"ai_request_"+decision,"ai_order_request",req.id,JSON.stringify({status,note}),t)
    ]);
    return json({ok:true,requestId:req.id,status},200,origin);
  }
  if (url.pathname === "/ai-admin/customers" && request.method === "GET") {
    const rows=await env.DB.prepare("SELECT id,name,phone,email,telegram_chat_id,client_status,paid_orders,created_at,updated_at FROM customers WHERE client_status<>'Удалён' ORDER BY updated_at DESC LIMIT 200").all();
    return json({ok:true,customers:rows.results||[]},200,origin);
  }
  return json({error:"Not found"},404,origin);
}


async function persistWebsiteLead(env, fields) {
  if (!env.DB) return null;
  await ensureTelegramAIStorage(env);
  const digits=normalizePhone(fields.phone);
  if (!/^\d{7,15}$/.test(digits)) throw new Error("Invalid lead phone");
  const existingRows=await env.DB.prepare("SELECT id,phone FROM customers WHERE phone IS NOT NULL LIMIT 5000").all();
  let customer=(existingRows.results||[]).find(row=>normalizePhone(row.phone)===digits);
  const now=new Date().toISOString();
  if (!customer) {
    const customerId=crypto.randomUUID();
    await env.DB.prepare("INSERT INTO customers (id,name,phone,created_at,updated_at) VALUES (?,?,?,?,?)")
      .bind(customerId,fields.name,fields.phone,now,now).run();
    customer={id:customerId,phone:fields.phone};
  }
  const leadId=crypto.randomUUID();
  const conversationId=await getAIConversation(env,"website","lead:"+leadId);
  await env.DB.prepare("UPDATE ai_conversations SET customer_id=?,updated_at=? WHERE id=?")
    .bind(customer.id,now,conversationId).run();
  const detailText=[
    "Тип: "+fields.kind,
    "Клиент: "+(fields.audience||"не указан"),
    "Комментарий: "+(fields.details||"—"),
    "Страница: "+(fields.page||"—")
  ].join("\n").slice(0,1500);
  const messageBody=["Новая заявка с сайта", "Имя: "+fields.name, "Телефон: "+fields.phone, "Услуга: "+(fields.service||"не указана"), detailText].join("\n");
  await env.DB.batch([
    env.DB.prepare("INSERT INTO ai_messages (id,conversation_id,channel,direction,body,provider_message_id,created_at) VALUES (?,?,'website','inbound',?,?,?)")
      .bind(crypto.randomUUID(),conversationId,messageBody,"web-lead:"+leadId,now),
    env.DB.prepare("INSERT INTO ai_order_requests (id,conversation_id,channel,customer_name,phone,service,area_m2,address,requested_datetime,details,status,created_at,updated_at) VALUES (?,?,'website',?,?,?,NULL,NULL,NULL,?,'awaiting_details',?,?)")
      .bind(leadId,conversationId,fields.name,fields.phone,fields.service||null,detailText,now,now)
  ]);
  return {leadId,conversationId,customerId:customer.id};
}

export default {
  async scheduled(controller, env, ctx) { ctx.waitUntil(Promise.allSettled([sendDueReminders(env), sendAnalyticsHourlyReport(env)])); },
  async fetch(request, env) {
    const origin = request.headers.get("Origin") || "";
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: corsHeaders(origin) });
    const url = new URL(request.url);
    const crmRead = request.method === "GET" && url.pathname.startsWith("/crm/");
    const aiAdminRead = request.method === "GET" && (url.pathname === "/admin" || url.pathname === "/ai-admin" || url.pathname.startsWith("/ai-admin/"));
    const accountRead = request.method === "GET" && url.pathname === "/account/me";
    if (request.method !== "POST" && !crmRead && !accountRead && !aiAdminRead) return json({ error: "Method not allowed" }, 405, origin);
    if (origin && !ALLOWED_ORIGINS.includes(origin)) return json({ error: "Origin not allowed" }, 403, origin);
    let body = {};
    if (request.method === "POST") { try { body = await request.json(); } catch { return json({ error: "Invalid JSON" }, 400, origin); } }
    if ((url.pathname === "/admin" || url.pathname === "/ai-admin") && request.method === "GET") return new Response(AI_ADMIN_HTML, { headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", "X-Frame-Options": "DENY" } });
    if (url.pathname.startsWith("/ai-admin/")) {
      try { return await handleAIAdmin(request, env, url, origin, body); }
      catch (error) { console.error("[TrueShine AI admin] failed", { path:url.pathname, message:String(error?.message||"unknown").slice(0,180) }); return json({error:"AI Manager request failed"},500,origin); }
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
      } catch (error) {
        console.error("[TrueShine] Chat rate-limit check failed", { message: String(error?.message || "unknown").slice(0, 200) });
        return json({ error: "Чат временно недоступен. Попробуйте позже." }, 503, origin);
      }
      if (!OPENAI_ENABLED || !env.OPENAI_API_KEY) return json({ error: "ИИ-консультант временно отключён. Для оформления заявки воспользуйтесь формой на сайте или позвоните +375 33 684-88-44." }, 503, origin);
      try {
        let persistedConversationId = null, aiInput = null, providerMessageId = null;
        const externalUserId = String(body.externalUserId || "").trim().slice(0,120);
        const messageId = String(body.messageId || "").replace(/[^a-zA-Z0-9_-]/g,"").slice(0,100);
        if (externalUserId) {
          await ensureTelegramAIStorage(env);
          persistedConversationId = await getAIConversation(env,"website",externalUserId);
          providerMessageId = messageId ? "web:"+externalUserId+":"+messageId : null;
          const prior = providerMessageId ? await env.DB.prepare("SELECT id FROM ai_messages WHERE channel='website' AND provider_message_id=?").bind(providerMessageId).first() : null;
          if (!prior) {
            await env.DB.prepare("INSERT INTO ai_messages (id,conversation_id,channel,direction,body,provider_message_id,created_at) VALUES (?,?,'website','inbound',?,?,?)")
              .bind(crypto.randomUUID(),persistedConversationId,message,providerMessageId,new Date().toISOString()).run();
          }
          const history = await env.DB.prepare("SELECT direction,body FROM ai_messages WHERE conversation_id=? ORDER BY created_at DESC LIMIT 16").bind(persistedConversationId).all();
          aiInput = (history.results || []).reverse().map(item => ({role:item.direction==="inbound"?"user":"assistant",content:item.body}));
        }
        const response = await fetch("https://api.openai.com/v1/responses", {
          method: "POST",
          headers: { "Authorization": "Bearer " + env.OPENAI_API_KEY, "Content-Type": "application/json" },
          body: JSON.stringify({
            model: env.OPENAI_MODEL || "gpt-4.1-mini",
            instructions: SYSTEM_PROMPT,
            input: aiInput || (Array.isArray(body.history) ? body.history.slice(-10).map(item => ({ role: item.role === "assistant" ? "assistant" : "user", content: String(item.content || "").slice(0, 2000) })).concat([{ role: "user", content: message }]) : message),
            max_output_tokens: 450
          })
        });
        const data = await response.json();
        if (!response.ok) return json({ error: "AI provider request failed" }, 502, origin);
        let answer = "";
        if (data.output_text) answer = data.output_text;
        if (!answer && Array.isArray(data.output)) {
          for (const item of data.output) for (const part of (item.content || [])) if (part.type === "output_text") answer += part.text || "";
        }
        const finalAnswer = answer || "Не удалось подготовить ответ. Оставьте заявку, и команда TrueShine уточнит детали.";
        if (persistedConversationId) {
          await env.DB.prepare("INSERT INTO ai_messages (id,conversation_id,channel,direction,body,provider_message_id,created_at) VALUES (?,?,'website','outbound',?,?,?)")
            .bind(crypto.randomUUID(),persistedConversationId,finalAnswer,"web:out:"+crypto.randomUUID(),new Date().toISOString()).run();
          await env.DB.prepare("UPDATE ai_conversations SET updated_at=? WHERE id=?").bind(new Date().toISOString(),persistedConversationId).run();
        }
        return json({ answer: finalAnswer, conversationId: persistedConversationId }, 200, origin);
      } catch {
        return json({ error: "AI temporarily unavailable" }, 502, origin);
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
      const leadFields={name,phone,service,details,kind,audience:safe(body.audience),page:safe(body.page)};
      let crmLead=null;
      try { crmLead=await persistWebsiteLead(env,leadFields); }
      catch (error) { console.error("[TrueShine] Website lead CRM persistence failed",{message:String(error?.message||"unknown").slice(0,160)}); }
      const lines = [
        "✨ НОВАЯ ЗАЯВКА TRUE SHINE",
        "Тип: " + kind,
        "Имя: " + name,
        "Телефон: " + phone,
        "Клиент: " + safe(body.audience),
        "Услуга: " + service,
        "Комментарий: " + details,
        "Страница: " + safe(body.page),
        "Время: " + new Date().toISOString(),
        crmLead ? "CRM ID: " + crmLead.leadId : "CRM: сохранение не подтверждено"
      ];
      try {
        await sendTelegram(env, lines.join("\n"));
        return json({ ok: true, message: "Lead sent", crm: crmLead ? "saved" : "not_saved", leadId: crmLead?.leadId || null }, 200, origin);
      } catch (error) {
        if (crmLead) return json({ ok: true, message: "Lead saved in CRM; Telegram notification failed", crm: "saved", notification: "failed", leadId: crmLead.leadId }, 200, origin);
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
          const rules={express:["Экспресс-уборка",2.75,88],maintenance:["Поддерживающая уборка",3.75,0],general:["Генеральная уборка",5.25,125],renovation:["Уборка после ремонта",6.5,250],fire:["Уборка после пожара",6.25,375],kitchen:["Генеральная уборка кухни",0,200],subscription_basic:["Подписка «Базовый»",0,291.2],subscription_comfort:["Подписка «Комфорт»",0,504.4],subscription_premium:["Подписка «Премиум»",0,928.2]};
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