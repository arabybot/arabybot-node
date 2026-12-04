'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createHmac } = require('node:crypto');
const ArabyBot = require('../src/index.js');
const { ArabyBotError, verifyStoreWebhook, verifyOtpWebhook } = ArabyBot;

function fakeFetch(answers) {
  const calls = [];
  const fn = async (url, init) => {
    calls.push({ url, init });
    const a = answers.shift();
    if (a instanceof Error) throw a;
    return {
      ok: a.status >= 200 && a.status < 300,
      status: a.status,
      headers: new Map(Object.entries(a.headers || {})),
      text: async () => (typeof a.body === 'string' ? a.body : JSON.stringify(a.body)),
    };
  };
  fn.calls = calls;
  return fn;
}

test('sendTemplate posts the body with the bearer key and returns the answer', async () => {
  const fetch = fakeFetch([{ status: 200, body: { success: true, id: 7, message_id: 'wamid.X', status: 'accepted', to: '966500000000' } }]);
  const ab = new ArabyBot({ sendKey: 'abk_test', fetch, baseUrl: 'https://example.test/' });
  const res = await ab.whatsapp.sendTemplate({ to: '966500000000', template: 'order_ready', language: 'ar', variables: ['Sara'], from: undefined });
  assert.equal(res.id, 7);
  const { url, init } = fetch.calls[0];
  assert.equal(url, 'https://example.test/api/v1/messages/template');
  assert.equal(init.method, 'POST');
  assert.equal(init.headers.Authorization, 'Bearer abk_test');
  assert.match(init.headers['User-Agent'], /^arabybot-node\//);
  assert.deepEqual(JSON.parse(init.body), { to: '966500000000', template: 'order_ready', language: 'ar', variables: ['Sara'] });
});

test('an error answer becomes ArabyBotError with code, status and English message', async () => {
  const fetch = fakeFetch([{ status: 409, body: { success: false, error_code: 'TEMPLATE_NOT_APPROVED', message: 'القالب', message_en: 'The template is in review.' } }]);
  const ab = new ArabyBot({ sendKey: 'abk_test', fetch });
  await assert.rejects(ab.whatsapp.sendTemplate({ to: '1', template: 't' }), (e) => {
    assert.ok(e instanceof ArabyBotError);
    assert.equal(e.status, 409);
    assert.equal(e.code, 'TEMPLATE_NOT_APPROVED');
    assert.equal(e.message, 'The template is in review.');
    return true;
  });
  assert.equal(fetch.calls.length, 1, 'a refused send is never repeated');
});

test('a missing key is refused before anything is sent', async () => {
  const fetch = fakeFetch([]);
  const ab = new ArabyBot({ fetch });
  delete process.env.ARABYBOT_STORE_KEY;
  await assert.rejects(ab.store.info(), (e) => e.code === 'NO_KEY');
  await assert.rejects(ab.whatsapp.sendText({ to: '1' }), (e) => e.code === 'MISSING_PARAMETER');
  assert.equal(fetch.calls.length, 0);
});

test('429 waits Retry-After then tries again', async () => {
  const fetch = fakeFetch([
    { status: 429, headers: { 'retry-after': '0' }, body: { ok: false, error: 'rate_limited' } },
    { status: 200, body: { ok: true, id: 1, name: 'Shop' } },
  ]);
  const ab = new ArabyBot({ storeKey: 'abst_x', fetch });
  const res = await ab.store.info();
  assert.equal(res.name, 'Shop');
  assert.equal(fetch.calls.length, 2);
});

test('a 503 on a send without reference is not repeated; with a reference it is', async () => {
  const busy = { status: 503, body: { success: false, error_code: 'TRY_AGAIN', message_en: 'busy' } };
  let fetch = fakeFetch([busy, { status: 200, body: { success: true, id: 1 } }]);
  let ab = new ArabyBot({ sendKey: 'k', fetch });
  await assert.rejects(ab.whatsapp.sendText({ to: '1', text: 'hi' }), (e) => e.code === 'TRY_AGAIN');
  assert.equal(fetch.calls.length, 1);

  fetch = fakeFetch([busy, { status: 200, body: { success: true, id: 1 } }]);
  ab = new ArabyBot({ sendKey: 'k', fetch });
  const ok = await ab.whatsapp.sendText({ to: '1', text: 'hi', reference: 'order-55-ready' });
  assert.equal(ok.id, 1);
  assert.equal(fetch.calls.length, 2);
});

test('OTP signs the exact body with the secret and never waits out a code limit', async () => {
  const fetch = fakeFetch([{ status: 429, body: { success: false, error_code: 'cooldown', message: 'wait', retry_after: 30 } }]);
  const ab = new ArabyBot({ otpPublicKey: 'ab_otp_pub', otpSecret: 'sk_otp_secret', fetch });
  await assert.rejects(ab.otp.send({ phone: '201000000000', length: 6 }), (e) => e.code === 'cooldown' && e.retryAfter === 30);
  const { init } = fetch.calls[0];
  assert.equal(fetch.calls.length, 1);
  assert.equal(init.headers['X-Public-Key'], 'ab_otp_pub');
  const expected = 'sha256=' + createHmac('sha256', 'sk_otp_secret').update(init.body).digest('hex');
  assert.equal(init.headers['X-Signature'], expected);
});

test('OTP wrong code carries attemptsRemaining', async () => {
  const fetch = fakeFetch([{ status: 401, body: { success: false, error_code: 'invalid_code', message: 'Wrong code', attempts_remaining: 2 } }]);
  const ab = new ArabyBot({ otpPublicKey: 'p', fetch });
  await assert.rejects(ab.otp.verify({ request_id: 'r', code: 123456 }), (e) => e.code === 'invalid_code' && e.attemptsRemaining === 2);
  assert.deepEqual(JSON.parse(fetch.calls[0].init.body), { request_id: 'r', code: '123456' });
});

test('GET builds the query and encodes path segments', async () => {
  const fetch = fakeFetch([{ status: 200, body: { ok: true, order: { number: 'A/1' } } }, { status: 200, body: { ok: true, orders: [], page: 2, has_more: false } }]);
  const ab = new ArabyBot({ storeKey: 'abst_x', fetch });
  await ab.store.order('A/1');
  await ab.store.orders({ status: 'new', page: 2 });
  assert.equal(fetch.calls[0].url, 'https://app.arabybot.com/store_api/v1/orders/A%2F1');
  assert.equal(fetch.calls[1].url, 'https://app.arabybot.com/store_api/v1/orders?status=new&page=2');
  assert.equal(fetch.calls[1].init.body, undefined);
});

test('eachOrder walks the pages until has_more is false', async () => {
  const fetch = fakeFetch([
    { status: 200, body: { ok: true, orders: [{ id: 3 }, { id: 2 }], page: 1, has_more: true } },
    { status: 200, body: { ok: true, orders: [{ id: 1 }], page: 2, has_more: false } },
  ]);
  const ab = new ArabyBot({ storeKey: 'abst_x', fetch });
  const ids = [];
  for await (const o of ab.store.eachOrder({ status: 'new' })) ids.push(o.id);
  assert.deepEqual(ids, [3, 2, 1]);
});

test('a non-JSON answer (a proxy error page) is reported as BAD_RESPONSE', async () => {
  const fetch = fakeFetch([{ status: 502, body: '<html>bad gateway</html>' }]);
  const ab = new ArabyBot({ sendKey: 'k', fetch, maxRetries: 0 });
  await assert.rejects(ab.whatsapp.me(), (e) => e.code === 'BAD_RESPONSE' && e.status === 502);
});

test('a network failure on a read is retried, then reported', async () => {
  const fetch = fakeFetch([new TypeError('fetch failed'), new TypeError('fetch failed')]);
  const ab = new ArabyBot({ sendKey: 'k', fetch, maxRetries: 1 });
  await assert.rejects(ab.whatsapp.me(), (e) => e.code === 'NETWORK' && e.status === 0);
  assert.equal(fetch.calls.length, 2);
});

test('store webhook: a good signature passes, a changed body or an old timestamp fails', () => {
  const secret = 'whsec_test';
  const body = JSON.stringify({ event: 'order.created', store_id: 4, order: { number: '1001' } });
  const ts = 1764800000;
  const sig = 'sha256=' + createHmac('sha256', secret).update(ts + '.' + body).digest('hex');
  const headers = { 'X-ArabyBot-Signature': sig, 'X-ArabyBot-Timestamp': String(ts) };
  const ev = verifyStoreWebhook({ body, headers, secret, now: ts * 1000 + 1000 });
  assert.equal(ev.order.number, '1001');
  assert.throws(() => verifyStoreWebhook({ body: body + ' ', headers, secret, now: ts * 1000 }), (e) => e.code === 'BAD_SIGNATURE');
  assert.throws(() => verifyStoreWebhook({ body, headers, secret, now: (ts + 301) * 1000 }), (e) => e.code === 'STALE_TIMESTAMP');
  assert.throws(() => verifyStoreWebhook({ body: JSON.parse(body), headers, secret }), (e) => e.code === 'RAW_BODY_REQUIRED');
});

test('OTP webhook: signature over the body with the app secret', () => {
  const body = Buffer.from(JSON.stringify({ event: 'otp.verified', request_id: 'r1', phone: '2010' }));
  const sig = 'sha256=' + createHmac('sha256', 'sk_otp_s').update(body).digest('hex');
  assert.equal(verifyOtpWebhook({ body, headers: new Map([['x-arabybot-signature', sig]]), secret: 'sk_otp_s' }).request_id, 'r1');
  assert.throws(() => verifyOtpWebhook({ body, signature: sig, secret: 'other' }), (e) => e.code === 'BAD_SIGNATURE');
});
