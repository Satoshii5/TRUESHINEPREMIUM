# TrueShine AI Manager — подключение существующей инфраструктуры

## Текущая архитектура

- Production Worker: `trueshine-telegram-leads`
- Production D1: `trueshine-crm`, binding `DB`
- Существующий Telegram-бот: `@TrueShineLide_Bot`
- Webhook: `/telegram/webhook`
- Админ-панель: `/admin`
- Публичный сайт: `https://satoshii5.github.io/TRUESHINEPREMIUM/`

**Новый Telegram-бот не создаётся.** Существующие обработчики `/start`, привязки номера клиента, аналитики и уведомлений должны сохраняться.

## Переменные и секреты production Worker

Откройте Cloudflare → Workers & Pages → `trueshine-telegram-leads` → Settings → Variables and Secrets.

Уже обнаружены в production:
- `TELEGRAM_BOT_TOKEN`
- `TELEGRAM_WEBHOOK_SECRET`
- `TELEGRAM_ADMIN_IDS`
- `TELEGRAM_CHAT_ID`
- `CRM_ADMIN_TOKEN`
- `RESEND_API_KEY`

**Нужно добавить секрет `OPENAI_API_KEY`.** При последней проверке production Worker он отсутствовал. Без него AI-ответы в production не заработают. Создайте API key в OpenAI Platform и добавьте его именно как Secret с именем `OPENAI_API_KEY`. Не отправляйте значение ключа в чат, GitHub, сайт или сообщения.

`OPENAI_MODEL` — необязательная переменная; Worker использует `gpt-4.1-mini` по умолчанию.

## Безопасное включение Telegram AI

Переключатель `TELEGRAM_AI_ENABLED` по умолчанию выключен. Пока код не проверен на staging и production secret `OPENAI_API_KEY` не добавлен, оставляйте его выключенным.

После проверки и согласованного запуска установите в production Worker обычную переменную:
`TELEGRAM_AI_ENABLED=true`

Только после этого обычные текстовые сообщения в личном чате бота будут передаваться AI-консультанту. Команды, callback аналитики и привязка номера остаются отдельными обработчиками.

Не вызывайте `setWebhook` для другого Worker и не меняйте адрес webhook на staging. Production webhook должен оставаться:
`https://trueshine-telegram-leads.<account-subdomain>.workers.dev/telegram/webhook`

## Админ-панель

Откройте адрес production Worker с путём `/admin`. Введите существующий `CRM_ADMIN_TOKEN`. Токен хранится только в памяти открытой страницы и передаётся API в заголовке Authorization.

Разделы:
- **Диалоги** — история переписки сайта и Telegram.
- **Заявки** — заявки, их статусы и решения менеджера.
- **Клиенты** — данные и статусы клиентов из CRM.
- **ИИ-директор** — агрегированные показатели, управленческий анализ и внесение расходов.

AI-заявка не равна подтверждённому заказу. Менеджер должен проверить обращение, согласовать цену и время, затем оформить заказ в основной CRM.

## Сайт

Сайт отправляет сообщения в существующий endpoint `POST /chat`. Для сохранения переписки в CRM он передаёт session ID и message ID. Секреты в `index.html` не размещаются.

## Instagram

Instagram не подключён к Worker в этой версии. Для официального API требуется Meta Developer setup и соответствующие разрешения бизнес-аккаунта. Не подменяйте это неофициальным сбором паролей или автоматизацией личного входа.

## Изолированная проверка

Staging Worker:
- `trueshine-ai-manager-staging`
- D1: `trueshine-crm-staging`
- URL: `https://trueshine-ai-manager-staging.manjiros471.workers.dev`
- `TELEGRAM_AI_ENABLED=false`

Staging использует отдельную базу и не должен получать production bot token. Не выполняйте production deployment до прохождения smoke-тестов и проверки конфигурации.
