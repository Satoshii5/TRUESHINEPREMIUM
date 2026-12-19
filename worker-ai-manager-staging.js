const ALLOWED_ORIGINS = ["https://satoshii5.github.io", "http://localhost:3000"];
const MODEL_DEFAULT = "gpt-4o-mini";
const SYSTEM_PROMPT = `Ты — русскоязычный AI-консультант TrueShine Premium, клининговой компании в Минске.
Отвечай дружелюбно, конкретно, обычно 2–5 предложений. Помогай подобрать услугу и собрать заявку.
Ориентировочные цены: экспресс-уборка 2,75 BYN/м² (минимум 88 BYN); поддерживающая 3,75 BYN/м²; генеральная 5,25 BYN/м² (минимум 125 BYN); после ремонта 6,5 BYN/м² (минимум 250 BYN); генеральная уборка кухни от 200 BYN; химчистка мебели и ковролина — после уточнения объёма.
Окончательная цена, доступность времени и подтверждение заказа определяются менеджером. Никогда не выдумывай свободные даты, скидки, выполненные действия или подтверждение заказа.
Для заявки постарайся получить имя, телефон, услугу, площадь, адрес и желаемые дату/время. Задавай вопросы по одному. Когда информации достаточно, используй функцию submit_order_request и сообщи, что заявка передана менеджеру, но заказ ещё не подтверждён.
Контакты: +375 33 684-88-44, +375 25 908-51-27.`;

const json = (data, status = 200, origin = "") => new Response(JSON.stringify(data), {
  status, headers: {
    "Content-Type": "application/json; charset=utf-8",
    "Access-Control-Allow-Origin": ALLOWED_ORIGINS.includes(origin) ? origin : ALLOWED_ORIGINS[0],
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, Authorization",
    "Vary": "Origin", "X-Content-Type-Options": "nosniff"
  }
});
const now = () => new Date().toISOString();
const uuid = () => crypto.randomUUID();
const safe = (v, max = 500) => String(v ?? "").trim().slice(0, max);

async function getConversation(env, channel, externalUserId) {
  const found = await env.DB.prepare("SELECT id FROM ai_conversations WHERE channel=? AND external_user_id=? AND status='open' ORDER BY updated_at DESC LIMIT 1").bind(channel, externalUserId).first();
  if (found) return found.id;
  const id = uuid(), t = now();
  await env.DB.prepare("INSERT INTO ai_conversations (id,channel,external_user_id,status,created_at,updated_at) VALUES (?,?,?,'open',?,?)").bind(id, channel, externalUserId, t, t).run();
  return id;
}

async function notifyAdmin(env, conversationId, requestId, summary) {
  if (!env.TELEGRAM_BOT_TOKEN || !env.TELEGRAM_ADMIN_CHAT_ID) return { queued: false, reason: "telegram_not_configured" };
  const id = uuid(), t = now(), key = "order-request:" + requestId;
  await env.DB.prepare("INSERT OR IGNORE INTO ai_delivery_outbox (id,channel,conversation_id,recipient_id,message_body,idempotency_key,status,attempts,next_attempt_at,created_at,updated_at) VALUES (?,'telegram',?,?,?,?, 'queued',0,?,?,?)")
    .bind(id, conversationId, env.TELEGRAM_ADMIN_CHAT_ID, summary, key, t, t, t).run();
  try {
    const res = await fetch("https://api.telegram.org/bot" + env.TELEGRAM_BOT_TOKEN + "/sendMessage", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ chat_id: env.TELEGRAM_ADMIN_CHAT_ID, text: summary })
    });
    const data = await res.json();
    if (!res.ok || !data.ok) throw new Error("telegram_delivery_failed");
    await env.DB.prepare("UPDATE ai_delivery_outbox SET status='sent',provider_message_id=?,sent_at=?,updated_at=? WHERE id=?")
      .bind(String(data.result?.message_id || ""), now(), now(), id).run();
    return { queued: true, sent: true };
  } catch (e) {
    await env.DB.prepare("UPDATE ai_delivery_outbox SET status='failed',attempts=attempts+1,last_error_code='telegram_delivery_failed',updated_at=? WHERE id=?").bind(now(), id).run();
    console.error("[staging] admin notification failed");
    return { queued: true, sent: false };
  }
}

async function createOrderRequest(env, conversationId, channel, fields) {
  const reqId = uuid(), t = now();
  const customerName = safe(fields.customer_name, 120) || null;
  const phone = safe(fields.phone, 40) || null;
  const service = safe(fields.service, 160) || null;
  const area = Number(fields.area_m2);
  const areaM2 = Number.isFinite(area) && area > 0 && area <= 100000 ? area : null;
  const address = safe(fields.address, 300) || null;
  const requested = safe(fields.requested_datetime, 120) || null;
  const details = safe(fields.details, 1500);
  await env.DB.prepare("INSERT INTO ai_order_requests (id,conversation_id,channel,customer_name,phone,service,area_m2,address,requested_datetime,details,status,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,'awaiting_details',?,?)")
    .bind(reqId, conversationId, channel, customerName, phone, service, areaM2, address, requested, details, t, t).run();
  const summary = [
    "🧹 Новая заявка TrueShine (тестовый контур)",
    "Имя: " + (customerName || "не указано"),
    "Телефон: " + (phone || "не указан"),
    "Услуга: " + (service || "не указана"),
    "Площадь: " + (areaM2 ? areaM2 + " м²" : "не указана"),
    "Адрес: " + (address || "не указан"),
    "Дата/время: " + (requested || "не указаны"),
    "Детали: " + (details || "—"),
    "ID: " + reqId,
    "Статус: ожидает проверки менеджером; заказ не подтверждён."
  ].join("\n");
  const delivery = await notifyAdmin(env, conversationId, reqId, summary);
  return { requestId: reqId, delivery };
}

async function chat(request, env, origin) {
  if (!env.DB || !env.OPENAI_API_KEY) return json({ error: "Service is not configured" }, 503, origin);
  let body; try { body = await request.json(); } catch { return json({ error: "Invalid JSON" }, 400, origin); }
  const message = safe(body.message, 4000), externalUserId = safe(body.externalUserId, 120);
  const channel = body.channel === "website" ? "website" : "";
  if (!message || !externalUserId || !channel) return json({ error: "message, externalUserId and channel=website are required" }, 400, origin);
  const conversationId = await getConversation(env, channel, externalUserId), t = now();
  await env.DB.prepare("INSERT INTO ai_messages (id,conversation_id,channel,direction,body,created_at) VALUES (?,?,?,'inbound',?,?)").bind(uuid(), conversationId, channel, message, t).run();
  const history = await env.DB.prepare("SELECT direction,body FROM ai_messages WHERE conversation_id=? ORDER BY created_at DESC LIMIT 16").bind(conversationId).all();
  const messages = (history.results || []).reverse().map(x => ({ role: x.direction === "inbound" ? "user" : "assistant", content: x.body }));
  const ai = await fetch("https://api.openai.com/v1/chat/completions", {
    method: "POST", headers: { Authorization: "Bearer " + env.OPENAI_API_KEY, "Content-Type": "application/json" },
    body: JSON.stringify({
      model: env.OPENAI_MODEL || MODEL_DEFAULT, temperature: 0.3, max_tokens: 600,
      messages: [{ role: "system", content: SYSTEM_PROMPT }, ...messages],
      tools: [{
        type: "function", function: {
          name: "submit_order_request", description: "Создать заявку после того, как клиент явно хочет заказать услугу. Передавай известные данные, неизвестные оставляй пустыми.",
          parameters: { type: "object", properties: {
            customer_name: { type: "string" }, phone: { type: "string" }, service: { type: "string" },
            area_m2: { type: "number" }, address: { type: "string" }, requested_datetime: { type: "string" }, details: { type: "string" }
          }, required: ["customer_name","phone","service","area_m2","address","requested_datetime","details"], additionalProperties: false }
        }
      }],
      tool_choice: "auto"
    })
  });
  if (!ai.ok) { console.error("[staging] OpenAI HTTP", ai.status); return json({ error: "AI response unavailable" }, 502, origin); }
  const payload = await ai.json(), choice = payload.choices?.[0]?.message;
  if (!choice) return json({ error: "AI returned an empty response" }, 502, origin);
  let answer = safe(choice.content, 3000), order = null;
  const call = (choice.tool_calls || []).find(x => x.function?.name === "submit_order_request");
  if (call) {
    let fields = {};
    try { fields = JSON.parse(call.function.arguments || "{}"); } catch { fields = {}; }
    order = await createOrderRequest(env, conversationId, channel, fields);
    if (!answer) answer = "Спасибо! Я записал обращение и передал его менеджеру TrueShine. Менеджер уточнит детали и подтвердит стоимость и время. Пока заказ не считается подтверждённым.";
  }
  if (!answer) answer = "Подскажите, пожалуйста, немного подробнее, чтобы я мог помочь.";
  await env.DB.prepare("INSERT INTO ai_messages (id,conversation_id,channel,direction,body,created_at) VALUES (?,?,?,'outbound',?,?)").bind(uuid(), conversationId, channel, answer, now()).run();
  await env.DB.prepare("UPDATE ai_conversations SET updated_at=? WHERE id=?").bind(now(), conversationId).run();
  return json({ ok: true, conversationId, answer, orderRequest: order ? { id: order.requestId, notificationSent: Boolean(order.delivery.sent) } : null }, 200, origin);
}

function authorized(request, env) {
  return Boolean(env.CRM_ADMIN_TOKEN) && request.headers.get("Authorization") === "Bearer " + env.CRM_ADMIN_TOKEN;
}
async function admin(request, env, url, origin) {
  if (!authorized(request, env)) return json({ error: "Unauthorized" }, 401, origin);
  if (!env.DB) return json({ error: "Database unavailable" }, 503, origin);
  if (url.pathname === "/admin/summary" && request.method === "GET") {
    const c = await env.DB.prepare("SELECT COUNT(*) AS total FROM ai_conversations").first();
    const r = await env.DB.prepare("SELECT status,COUNT(*) AS total FROM ai_order_requests GROUP BY status").all();
    return json({ ok: true, conversations: Number(c?.total || 0), orderRequests: r.results || [] }, 200, origin);
  }
  if (url.pathname === "/admin/requests" && request.method === "GET") {
    const status = safe(url.searchParams.get("status"), 40);
    const rows = status
      ? await env.DB.prepare("SELECT * FROM ai_order_requests WHERE status=? ORDER BY created_at DESC LIMIT 100").bind(status).all()
      : await env.DB.prepare("SELECT * FROM ai_order_requests ORDER BY created_at DESC LIMIT 100").all();
    return json({ ok: true, requests: rows.results || [] }, 200, origin);
  }
  const match = url.pathname.match(/^\/admin\/requests\/([a-f0-9-]+)\/decision$/i);
  if (match && request.method === "POST") {
    let body; try { body = await request.json(); } catch { return json({ error: "Invalid JSON" }, 400, origin); }
    const decision = safe(body.decision, 20);
    if (!["approve","reject","request_info"].includes(decision)) return json({ error: "decision must be approve, reject or request_info" }, 400, origin);
    const req = await env.DB.prepare("SELECT * FROM ai_order_requests WHERE id=?").bind(match[1]).first();
    if (!req) return json({ error: "Request not found" }, 404, origin);
    const status = decision === "approve" ? "approved" : decision === "reject" ? "rejected" : "awaiting_details";
    const actor = safe(body.actor_id || "admin", 120), note = safe(body.admin_note, 1000);
    const price = body.final_price_minor == null ? null : Number(body.final_price_minor);
    if (price !== null && (!Number.isInteger(price) || price < 0)) return json({ error: "final_price_minor must be a non-negative integer" }, 400, origin);
    const t = now();
    await env.DB.prepare("INSERT INTO ai_order_decisions (id,request_id,decision,actor_id,approved_service,final_price_minor,currency,confirmed_datetime,admin_note,created_at) VALUES (?,?,?,?,?,?,?,?,?,?)")
      .bind(uuid(), req.id, decision, actor, safe(body.approved_service || req.service,160) || null, price, price === null ? null : "BYN", safe(body.confirmed_datetime || req.requested_datetime,120) || null, note, t).run();
    await env.DB.prepare("UPDATE ai_order_requests SET status=?,reviewed_by=?,reviewed_at=?,updated_at=? WHERE id=?").bind(status, actor, t, t, req.id).run();
    await env.DB.prepare("INSERT INTO ai_admin_audit (id,actor_id,action,entity_type,entity_id,after_json,created_at) VALUES (?,?,?,?,?,?,?)")
      .bind(uuid(), actor, "order_request_" + decision, "ai_order_request", req.id, JSON.stringify({ status, note, price }), t).run();
    return json({ ok: true, requestId: req.id, status }, 200, origin);
  }
  return json({ error: "Not found" }, 404, origin);
}

const ADMIN_HTML = `<!doctype html>
<html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>TrueShine — Панель заявок</title>
<style>
:root{color-scheme:dark;font-family:Inter,system-ui,-apple-system,sans-serif;background:#101914;color:#f2eee4}*{box-sizing:border-box}body{margin:0;padding:24px;max-width:1100px;margin:auto}.brand{color:#d7c49a;letter-spacing:.18em;font-size:12px}.card{background:#19251e;border:1px solid #34463a;border-radius:16px;padding:20px;margin:16px 0}h1{font-size:26px;margin:8px 0 18px}input,button,select{font:inherit;border-radius:10px;padding:12px;border:1px solid #526356;background:#101914;color:#f2eee4}input{width:100%;margin:8px 0}button{cursor:pointer;background:#cdbb91;color:#172019;border:0;font-weight:700}button.secondary{background:#34463a;color:#fff}button.danger{background:#874e48;color:white}.row{display:flex;gap:8px;flex-wrap:wrap;align-items:center}.row>*{flex:1}.muted{color:#b6c0b5;font-size:13px}.request{border-top:1px solid #34463a;padding:16px 0}.request h3{margin:0 0 8px}.pill{display:inline-block;border:1px solid #60715f;padding:3px 8px;border-radius:99px;font-size:12px;color:#d7c49a}.hidden{display:none}.error{color:#ffaaa0}.ok{color:#b9d6a8}@media(max-width:600px){body{padding:14px}.row{display:block}.row>*{width:100%;margin:5px 0}}
</style></head><body><div class="brand">TRUESHINE PREMIUM · MINСК</div><h1>Панель управления заявками</h1>
<section class="card" id="login"><b>Защищённый вход администратора</b><p class="muted">Введите CRM_ADMIN_TOKEN, установленный в секретах Cloudflare. Токен не сохраняется на сервере и остаётся только в памяти этой страницы.</p><input id="token" type="password" autocomplete="off" placeholder="Токен администратора"><button id="connect">Войти</button><p id="loginmsg" class="muted"></p></section>
<section id="app" class="hidden"><div class="row"><div class="card"><div class="muted">Диалогов</div><h2 id="conversations">—</h2></div><div class="card"><div class="muted">Заявки</div><h2 id="total">—</h2></div></div>
<div class="card"><div class="row"><h2>Заявки клиентов</h2><select id="filter"><option value="">Все статусы</option><option value="awaiting_details">Ожидают уточнения</option><option value="approved">Одобрены</option><option value="rejected">Отклонены</option></select><button class="secondary" id="refresh">Обновить</button></div><div id="requests" class="muted">Загрузка…</div></div>
</section><script>
let token="";const $=id=>document.getElementById(id);async function api(path,opts={}){const r=await fetch(path,{...opts,headers:{"Authorization":"Bearer "+token,"Content-Type":"application/json",...(opts.headers||{})}});const d=await r.json();if(!r.ok)throw Error(d.error||"Ошибка запроса");return d}
async function load(){try{const [s,l]=await Promise.all([api("/admin/summary"),api("/admin/requests"+($("filter").value?"?status="+encodeURIComponent($("filter").value):""))]);$("conversations").textContent=s.conversations;$("total").textContent=l.requests.length;$("requests").innerHTML="";if(!l.requests.length){$("requests").textContent="Заявок пока нет.";return}for(const q of l.requests){const el=document.createElement("article");el.className="request";const title=document.createElement("h3");title.textContent=(q.customer_name||"Клиент без имени")+" · "+(q.service||"Услуга не указана");const meta=document.createElement("p");meta.className="muted";meta.textContent=["Телефон: "+(q.phone||"—"),"Площадь: "+(q.area_m2?q.area_m2+" м²":"—"),"Адрес: "+(q.address||"—"),"Когда: "+(q.requested_datetime||"—"),"Статус: "+q.status,"Детали: "+(q.details||"—")].join(" | ");const actions=document.createElement("div");actions.className="row";for(const [label,decision,cls] of [["Одобрить","approve",""],["Отклонить","reject","danger"],["Нужны данные","request_info","secondary"]]){const b=document.createElement("button");b.textContent=label;b.className=cls;b.onclick=async()=>{try{await api("/admin/requests/"+q.id+"/decision",{method:"POST",body:JSON.stringify({decision,actor_id:"admin"})});await load()}catch(e){alert(e.message)}};actions.append(b)}el.append(title,meta,actions);$("requests").append(el)}}catch(e){$("requests").textContent=e.message}}
$("connect").onclick=async()=>{token=$("token").value.trim();try{await api("/admin/summary");$("login").classList.add("hidden");$("app").classList.remove("hidden");$("loginmsg").textContent="";await load()}catch(e){token="";$("loginmsg").textContent=e.message;$("loginmsg").className="error"}};
$("refresh").onclick=load;$("filter").onchange=load;
</script></body></html>`;
export default {
  async fetch(request, env) {
    const origin = request.headers.get("Origin") || "", url = new URL(request.url);
    if (request.method === "OPTIONS") return json({}, 204, origin);
    if (url.pathname === "/admin" && request.method === "GET") return new Response(ADMIN_HTML, { headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" } });
    if (url.pathname === "/health" && request.method === "GET") return json({
      ok: true, service: "trueshine-ai-manager-staging", database: Boolean(env.DB),
      aiConfigured: Boolean(env.OPENAI_API_KEY), adminConfigured: Boolean(env.CRM_ADMIN_TOKEN),
      telegramConfigured: Boolean(env.TELEGRAM_BOT_TOKEN && env.TELEGRAM_ADMIN_CHAT_ID)
    }, 200, origin);
    try {
      if (url.pathname === "/chat" && request.method === "POST") return await chat(request, env, origin);
      if (url.pathname.startsWith("/admin/")) return await admin(request, env, url, origin);
      return json({ error: "Not found" }, 404, origin);
    } catch (e) {
      console.error("[staging] request failed", String(e?.message || "unknown").slice(0,180));
      return json({ error: "Internal server error" }, 500, origin);
    }
  }
};
