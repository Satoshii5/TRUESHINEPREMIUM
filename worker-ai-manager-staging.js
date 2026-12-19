const ALLOWED_ORIGINS = ["https://satoshii5.github.io", "http://localhost:3000"];
const SYSTEM_PROMPT = `Ты — русскоязычный AI-консультант TrueShine, клининговой компании в Минске.
Помогай выбрать услугу и отвечай конкретно, дружелюбно, обычно 2–5 предложений.
Ориентировочные цены: экспресс-уборка 2,75 BYN/м² (минимум 88 BYN); поддерживающая 3,75 BYN/м²; генеральная 5,25 BYN/м² (минимум 125 BYN); после ремонта 6,5 BYN/м² (минимум 250 BYN); генеральная уборка кухни от 200 BYN; химчистка мебели и чистка ковролина — после уточнения объёма.
Окончательная стоимость подтверждается менеджером после уточнения объекта. Не выдумывай свободные даты, скидки или гарантии.
Если клиент хочет заказать услугу, собери имя, телефон, тип услуги, площадь, адрес и желаемые дату/время — задавай по одному вопросу. Не утверждай, что заказ оформлен или подтверждён: сообщи, что передашь данные менеджеру после получения необходимых сведений.
Телефоны TrueShine: +375 33 684-88-44 и +375 25 908-51-27.`;

function response(data, status, origin) {
  const allowed = ALLOWED_ORIGINS.includes(origin) ? origin : ALLOWED_ORIGINS[0];
  return new Response(JSON.stringify(data), { status, headers: {
    "Content-Type": "application/json; charset=utf-8",
    "Access-Control-Allow-Origin": allowed,
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, Authorization",
    "Vary": "Origin",
    "X-Content-Type-Options": "nosniff"
  }});
}
const now = () => new Date().toISOString();
const id = () => crypto.randomUUID();

async function getConversation(env, channel, externalUserId) {
  let row = await env.DB.prepare(
    "SELECT id FROM ai_conversations WHERE channel=? AND external_user_id=? AND status='open' ORDER BY updated_at DESC LIMIT 1"
  ).bind(channel, externalUserId).first();
  if (row) return row.id;
  const conversationId = id();
  const stamp = now();
  await env.DB.prepare(
    "INSERT INTO ai_conversations (id,channel,external_user_id,status,created_at,updated_at) VALUES (?,?,?,'open',?,?)"
  ).bind(conversationId, channel, externalUserId, stamp, stamp).run();
  return conversationId;
}

async function chat(request, env, origin) {
  if (!env.DB) return response({ error: "Database binding DB is missing" }, 503, origin);
  if (!env.OPENAI_API_KEY) return response({ error: "AI service is not configured" }, 503, origin);
  let body;
  try { body = await request.json(); } catch { return response({ error: "Invalid JSON" }, 400, origin); }
  const message = String(body.message || "").trim().slice(0, 4000);
  const externalUserId = String(body.externalUserId || "").trim().slice(0, 120);
  const channel = body.channel === "website" ? "website" : "";
  if (!message || !externalUserId || !channel) return response({ error: "message and externalUserId are required; channel must be website" }, 400, origin);

  const conversationId = await getConversation(env, channel, externalUserId);
  const stamp = now();
  await env.DB.prepare(
    "INSERT INTO ai_messages (id,conversation_id,channel,direction,body,created_at) VALUES (?,?,?,'inbound',?,?)"
  ).bind(id(), conversationId, channel, message, stamp).run();

  const history = await env.DB.prepare(
    "SELECT direction,body FROM ai_messages WHERE conversation_id=? ORDER BY created_at DESC LIMIT 16"
  ).bind(conversationId).all();
  const messages = (history.results || []).reverse().map(row => ({
    role: row.direction === "inbound" ? "user" : "assistant",
    content: row.body
  }));
  const aiResponse = await fetch("https://api.openai.com/v1/chat/completions", {
    method: "POST",
    headers: { "Authorization": "Bearer " + env.OPENAI_API_KEY, "Content-Type": "application/json" },
    body: JSON.stringify({
      model: env.OPENAI_MODEL || "gpt-4o-mini",
      temperature: 0.4,
      max_tokens: 500,
      messages: [{ role: "system", content: SYSTEM_PROMPT }, ...messages]
    })
  });
  if (!aiResponse.ok) {
    console.error("[TrueShine staging] AI provider error", aiResponse.status);
    return response({ error: "AI response unavailable; please try again" }, 502, origin);
  }
  const payload = await aiResponse.json();
  const answer = String(payload.choices?.[0]?.message?.content || "").trim();
  if (!answer) return response({ error: "AI returned an empty response" }, 502, origin);
  await env.DB.prepare(
    "INSERT INTO ai_messages (id,conversation_id,channel,direction,body,created_at) VALUES (?,?,?,'outbound',?,?)"
  ).bind(id(), conversationId, channel, answer, now()).run();
  await env.DB.prepare("UPDATE ai_conversations SET updated_at=? WHERE id=?").bind(now(), conversationId).run();
  return response({ ok: true, conversationId, answer }, 200, origin);
}

export default {
  async fetch(request, env) {
    const origin = request.headers.get("Origin") || "";
    const url = new URL(request.url);
    if (request.method === "OPTIONS") return response({}, 204, origin);
    if (url.pathname === "/health" && request.method === "GET") {
      return response({ ok: true, service: "trueshine-ai-manager-staging", database: Boolean(env.DB), aiConfigured: Boolean(env.OPENAI_API_KEY) }, 200, origin);
    }
    if (url.pathname === "/chat" && request.method === "POST") {
      try { return await chat(request, env, origin); }
      catch (error) {
        console.error("[TrueShine staging] chat failed", String(error?.message || "unknown").slice(0, 200));
        return response({ error: "Chat request failed" }, 500, origin);
      }
    }
    if (url.pathname === "/admin/summary" && request.method === "GET") {
      if (!env.CRM_ADMIN_TOKEN || request.headers.get("Authorization") !== "Bearer " + env.CRM_ADMIN_TOKEN) {
        return response({ error: "Unauthorized" }, 401, origin);
      }
      const conversations = await env.DB.prepare("SELECT COUNT(*) AS total FROM ai_conversations").first();
      const requests = await env.DB.prepare("SELECT status,COUNT(*) AS total FROM ai_order_requests GROUP BY status").all();
      return response({ ok: true, conversations: Number(conversations?.total || 0), orderRequests: requests.results || [] }, 200, origin);
    }
    return response({ error: "Not found" }, 404, origin);
  }
};
