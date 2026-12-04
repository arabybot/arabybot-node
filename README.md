# @arabybot/sdk

The official Node.js SDK for [ArabyBot](https://arabybot.com), the Arabic-first platform for selling and serving customers on WhatsApp, Messenger, Instagram and TikTok.

It covers ArabyBot's three public APIs:

- **WhatsApp send API**: send an approved template or a 24-hour text from your own system, and read each message's status.
- **WhatsApp verification codes (OTP)**: send a one-time code over WhatsApp and verify it.
- **Store API**: read orders and products, change an order's status, add tracking, and update stock and prices. It also checks the store's signed webhooks.

The package has no dependencies. It needs Node.js 18 or newer and works from CommonJS, ES modules and TypeScript.

```bash
npm install @arabybot/sdk
```

## Keys

| API | Key | Where to get it |
| --- | --- | --- |
| WhatsApp send | `abk_…` | ArabyBot dashboard → Developer tools |
| Verification codes | public key `ab_otp_…` + secret `sk_otp_…` | ArabyBot dashboard → OTP → your app |
| Store | `abst_…` (read or write) | Store settings → Connect other software → API keys |

Pass the keys to the constructor, or set them as environment variables: `ARABYBOT_SEND_KEY`, `ARABYBOT_OTP_PUBLIC_KEY`, `ARABYBOT_OTP_SECRET` and `ARABYBOT_STORE_KEY`. Use the SDK on your server only, and never ship a secret to a browser.

```js
import ArabyBot from '@arabybot/sdk';
// const ArabyBot = require('@arabybot/sdk');

const arabybot = new ArabyBot({
  sendKey: process.env.ARABYBOT_SEND_KEY,
  storeKey: process.env.ARABYBOT_STORE_KEY,
  otpPublicKey: process.env.ARABYBOT_OTP_PUBLIC_KEY,
  otpSecret: process.env.ARABYBOT_OTP_SECRET,
});
```

## WhatsApp send API

### Send a template

```js
const sent = await arabybot.whatsapp.sendTemplate({
  to: '966501234567',
  template: 'order_shipped',
  language: 'ar',
  variables: ['Sara', '1042'],
  reference: 'order-1042-shipped',
});
console.log(sent.id, sent.status); // 9183 'accepted'
```

`reference` is your own id for the message, up to 100 characters. If you send the same reference again, you get the first message back (`duplicate: true`) and no second message goes out. With a reference, the SDK can also safely try again after a lost answer.

### Send a text, list templates, check a message

```js
// Only inside the 24 hours after the customer's last message.
await arabybot.whatsapp.sendText({ to: '201001234567', text: 'Your order is on its way.' });

const { templates } = await arabybot.whatsapp.templates();
// [{ name, language, category, status, body, example }]

const status = await arabybot.whatsapp.message(sent.id);
// status.status: accepted | queued | sent | delivered | read | failed

const me = await arabybot.whatsapp.me(); // the key's name and the numbers it can send from
```

## Verification codes (OTP)

```js
const { request_id } = await arabybot.otp.send({ phone: '966501234567', lang: 'ar' });

try {
  await arabybot.otp.verify({ request_id, code: '482913' });
  // verified
} catch (err) {
  if (err.code === 'invalid_code') console.log('tries left:', err.attemptsRemaining);
  else throw err;
}

await arabybot.otp.resend(request_id);
await arabybot.otp.status(request_id); // pending | verified | expired | consumed | failed
await arabybot.otp.ping(); // the app behind the key
```

When the secret is given, every request is signed (`X-Signature: sha256=…`). This matches the app's «Sign requests» setting. The SDK never retries a code limit (`cooldown`, `rate_limit_phone`) on its own. You get the error with `retryAfter` and decide what to tell the person.

## Store API

```js
const store = await arabybot.store.info();

// One page (50 orders, newest first) …
const { orders, has_more } = await arabybot.store.orders({ status: 'new', since: '2026-12-01' });

// … or every matching order, page after page.
for await (const order of arabybot.store.eachOrder({ status: 'confirmed' })) {
  console.log(order.number, order.total, order.currency);
}

const { order } = await arabybot.store.order('1042');

// These need a key with write access.
await arabybot.store.updateOrderStatus('1042', { status: 'shipped', note: 'Sent with Aramex' });
await arabybot.store.addTracking('1042', { carrier: 'Aramex', number: '3456789012', url: 'https://track.example.com/3456789012' });

for await (const product of arabybot.store.eachProduct()) {
  console.log(product.id, product.name, product.stock, product.variants.length);
}
await arabybot.store.updateStock(311, { delta: -2 });                // or { stock: 40 }
await arabybot.store.updateStock(311, { stock: 12, variant_id: 87 }); // a product with sizes
await arabybot.store.updatePrice(311, { price: 249, compare_at_price: 299 });
```

Order statuses are `new`, `confirmed`, `preparing`, `shipped`, `delivered`, `returned` and `cancelled`. They are also exported as `ORDER_STATUSES`.

## Webhooks

The store sends `order.created` and `order.updated` to the addresses you add in its settings. Each request is signed with that webhook's secret. Check the signature against the **raw** body:

```js
import express from 'express';
import { verifyStoreWebhook } from '@arabybot/sdk';

const app = express();
app.post('/arabybot/orders', express.raw({ type: 'application/json' }), (req, res) => {
  let event;
  try {
    event = verifyStoreWebhook({ body: req.body, headers: req.headers, secret: process.env.ARABYBOT_WEBHOOK_SECRET });
  } catch {
    return res.sendStatus(400);
  }
  if (event.event === 'order.created') {
    // event.order: number, status, total, currency, items, …
  }
  res.sendStatus(200);
});
```

`verifyStoreWebhook` refuses a timestamp older than 5 minutes; change that with `tolerance` (seconds). `verifyOtpWebhook` checks the `otp.verified` event an OTP app sends to its webhook address, signed with the app secret.

## Errors

Every failure throws `ArabyBotError`:

```js
import { ArabyBotError } from '@arabybot/sdk';

try {
  await arabybot.whatsapp.sendTemplate({ to: '966501234567', template: 'welcome' });
} catch (err) {
  if (err instanceof ArabyBotError) {
    console.log(err.status);     // 409
    console.log(err.code);       // 'TEMPLATE_NOT_APPROVED'
    console.log(err.message);    // a readable explanation
    console.log(err.retryAfter); // seconds, when ArabyBot asked you to wait
    console.log(err.body);       // the full answer
  }
}
```

Common codes:
- `NO_KEY`, `INVALID_KEY` and `unauthorized`: the key is missing or wrong.
- `NOT_IN_PLAN`: the account's plan does not include this API.
- `MONTHLY_LIMIT`: the plan's sending limit is used up.
- `TEMPLATE_NOT_FOUND` and `TEMPLATE_NOT_APPROVED`: a problem with the template.
- `read_only_key`: a store key without write access tried to change something.
- `transition_not_allowed`: that order status change is not allowed.
- `TIMEOUT` and `NETWORK`: no answer arrived.
- `BAD_RESPONSE`: the answer was not JSON.

## Retries and limits

The SDK waits and tries again after a `429` when the wait is 60 seconds or less (`maxRetryWait`). It also tries again after a lost answer or a `502`/`503`/`504`, but only for reads and for sends that carry a `reference`. It never repeats anything else, so a message or an order change is never sent twice. The send API allows 600 requests a minute per key, and the store API allows 120.

```js
new ArabyBot({ timeout: 15000, maxRetries: 3, maxRetryWait: 30, appInfo: 'my-shop/2.1' });
```

## Documentation

- Developers: https://arabybot.com/developers
- Send a WhatsApp template: https://arabybot.com/guides/api-send-whatsapp-template
- WhatsApp OTP API: https://arabybot.com/guides/whatsapp-otp-api
- Store API (orders): https://arabybot.com/guides/store-api-orders
- Store webhooks: https://arabybot.com/guides/store-webhooks
- Support: support@arabybot.com

---

## بالعربي

الحزمة الرسمية لعربي بوت على Node.js. تبعت منها قوالب ورسائل واتساب من نظامك، وأكواد التحقق على واتساب، وتقرأ طلبات متجرك ومنتجاته وتحدّث الحالة والشحن والمخزون والسعر. وكمان بتتأكد من توقيع تنبيهات المتجر.

المفاتيح بتطلّعها من لوحة عربي بوت: «أدوات المطورين» لمفتاح الإرسال، وتطبيق «أكواد التحقق» للمفتاح العام والسر، وإعدادات المتجر لمفتاح المتجر.

الشرح الكامل في صفحة المطورين: https://arabybot.com/developers

## License

MIT
