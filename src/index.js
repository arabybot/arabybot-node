'use strict';

const { createHmac, timingSafeEqual } = require('node:crypto');

const VERSION = '1.0.0';
const DEFAULT_BASE_URL = 'https://app.arabybot.com';
const ORDER_STATUSES = Object.freeze(['new', 'confirmed', 'preparing', 'shipped', 'delivered', 'returned', 'cancelled']);

/**
 * Every failure the SDK reports: an answer from ArabyBot that is not a success, a request that
 * could not be made, or a key that was not given.
 */
class ArabyBotError extends Error {
  constructor({ message, status = 0, code = 'ERROR', retryAfter = null, attemptsRemaining = null, body = null, cause } = {}) {
    super(message || code, cause !== undefined ? { cause } : undefined);
    this.name = 'ArabyBotError';
    /** HTTP status (0 when no answer arrived). */
    this.status = status;
    /** ArabyBot's error code, e.g. INVALID_KEY, TEMPLATE_NOT_APPROVED, invalid_code, read_only_key. */
    this.code = code;
    /** Seconds to wait before trying again, when ArabyBot said so. */
    this.retryAfter = retryAfter;
    /** Verification codes only: tries left after a wrong code. */
    this.attemptsRemaining = attemptsRemaining;
    /** The parsed answer, as ArabyBot sent it. */
    this.body = body;
  }
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function envValue(name) {
  try {
    return typeof process !== 'undefined' && process.env ? process.env[name] || undefined : undefined;
  } catch {
    return undefined;
  }
}

function requireValue(value, name) {
  if (value === undefined || value === null || String(value).trim() === '') {
    throw new ArabyBotError({ code: 'MISSING_PARAMETER', message: `${name} is required.` });
  }
  return String(value).trim();
}

function segment(value, name) {
  return encodeURIComponent(requireValue(value, name));
}

function compact(obj) {
  const out = {};
  for (const [k, v] of Object.entries(obj || {})) {
    if (v !== undefined) out[k] = v;
  }
  return out;
}

function retryAfterSeconds(headers, body) {
  if (body && Number.isFinite(Number(body.retry_after))) return Number(body.retry_after);
  const h = headers && typeof headers.get === 'function' ? headers.get('retry-after') : null;
  if (h && Number.isFinite(Number(h))) return Number(h);
  return null;
}

/**
 * One HTTP door. Each of the three APIs (WhatsApp send, verification codes, store) has its own
 * key and its own answer shape; this turns them all into a parsed object or an ArabyBotError.
 */
class Transport {
  constructor(options) {
    this.baseUrl = String(options.baseUrl || DEFAULT_BASE_URL).replace(/\/+$/, '');
    this.timeout = Number.isFinite(options.timeout) ? options.timeout : 30000;
    this.maxRetries = Number.isInteger(options.maxRetries) ? Math.max(0, options.maxRetries) : 2;
    this.maxRetryWait = Number.isFinite(options.maxRetryWait) ? options.maxRetryWait : 60;
    this.fetch = options.fetch || (typeof fetch === 'function' ? fetch : null);
    this.userAgent = `arabybot-node/${VERSION}` + (options.appInfo ? ` ${options.appInfo}` : '');
    if (!this.fetch) {
      throw new ArabyBotError({ code: 'NO_FETCH', message: 'No fetch() available: use Node.js 18 or newer, or pass options.fetch.' });
    }
  }

  /**
   * @param {object} req
   * @param {string} req.method
   * @param {string} req.path
   * @param {object} [req.query]
   * @param {object} [req.body]
   * @param {(raw: string) => object} req.auth  headers that carry the key, given the exact body sent
   * @param {boolean} [req.retry429]  a 429 here means «not processed, try later»
   * @param {boolean} [req.idempotent]  safe to send again after a lost answer or a 5xx
   */
  async request({ method, path, query, body, auth, retry429 = true, idempotent = method === 'GET' }) {
    let url = this.baseUrl + path;
    const q = new URLSearchParams();
    for (const [k, v] of Object.entries(compact(query))) {
      if (v !== null && v !== '') q.set(k, String(v));
    }
    if ([...q.keys()].length) url += '?' + q.toString();
    const raw = body === undefined ? '' : JSON.stringify(compact(body));
    const headers = {
      Accept: 'application/json',
      'User-Agent': this.userAgent,
      ...(raw !== '' ? { 'Content-Type': 'application/json' } : {}),
      ...auth(raw), // a missing key throws here, before anything is sent
    };

    for (let attempt = 0; ; attempt++) {
      let res;
      let text = '';
      try {
        res = await this.fetch(url, {
          method,
          headers,
          body: raw !== '' ? raw : undefined,
          signal: typeof AbortSignal !== 'undefined' && AbortSignal.timeout ? AbortSignal.timeout(this.timeout) : undefined,
        });
        text = await res.text();
      } catch (cause) {
        if (idempotent && attempt < this.maxRetries) {
          await sleep(500 * 2 ** attempt);
          continue;
        }
        const timedOut = cause && (cause.name === 'TimeoutError' || cause.name === 'AbortError');
        throw new ArabyBotError({
          code: timedOut ? 'TIMEOUT' : 'NETWORK',
          message: timedOut ? `No answer from ArabyBot within ${this.timeout} ms.` : `Could not reach ArabyBot: ${cause && cause.message}`,
          cause,
        });
      }

      let data = null;
      try {
        data = text === '' ? {} : JSON.parse(text);
      } catch {
        data = null;
      }

      const failed = !res.ok || data === null || data.success === false || data.ok === false;
      if (!failed) return data;

      const wait = retryAfterSeconds(res.headers, data);
      const again =
        attempt < this.maxRetries &&
        ((res.status === 429 && retry429 && (wait === null || wait <= this.maxRetryWait)) ||
          (idempotent && [502, 503, 504].includes(res.status)));
      if (again) {
        await sleep(res.status === 429 && wait !== null ? wait * 1000 : 500 * 2 ** attempt);
        continue;
      }

      if (data === null) {
        throw new ArabyBotError({
          status: res.status,
          code: 'BAD_RESPONSE',
          message: `ArabyBot answered HTTP ${res.status} without JSON.`,
          retryAfter: wait,
        });
      }
      throw new ArabyBotError({
        status: res.status,
        code: String(data.error_code || data.error || `HTTP_${res.status}`),
        message: String(data.message_en || data.message || `ArabyBot answered HTTP ${res.status}.`),
        retryAfter: wait,
        attemptsRemaining: Number.isFinite(Number(data.attempts_remaining)) ? Number(data.attempts_remaining) : null,
        body: data,
      });
    }
  }
}

/** WhatsApp send API — key `abk_…` from «Developer tools» in the ArabyBot dashboard. */
class WhatsApp {
  constructor(transport, key) {
    this._t = transport;
    this._key = key;
  }

  _call(method, path, { query, body, idempotent } = {}) {
    const key = this._key;
    return this._t.request({
      method,
      path: '/api/v1' + path,
      query,
      body,
      idempotent,
      auth: () => {
        if (!key) throw new ArabyBotError({ code: 'NO_KEY', message: 'No WhatsApp send key: pass sendKey (abk_…) or set ARABYBOT_SEND_KEY.' });
        return { Authorization: `Bearer ${key}` };
      },
    });
  }

  /** The key's name and the WhatsApp numbers it can send from. */
  async me() {
    return this._call('GET', '/me');
  }

  /** The account's templates with their status, body and a ready request example. */
  async templates({ from } = {}) {
    return this._call('GET', '/templates', { query: { from } });
  }

  /**
   * Send an approved template.
   * @param {{to: string, template: string, language?: string, variables?: string[]|object, header?: string, buttons?: string[], from?: string, reference?: string}} params
   */
  async sendTemplate(params = {}) {
    requireValue(params.to, 'to');
    requireValue(params.template, 'template');
    return this._call('POST', '/messages/template', { body: params, idempotent: Boolean(params.reference) });
  }

  /**
   * Send a text inside the 24 hours after the customer's last message.
   * @param {{to: string, text: string, from?: string, reference?: string}} params
   */
  async sendText(params = {}) {
    requireValue(params.to, 'to');
    requireValue(params.text, 'text');
    return this._call('POST', '/messages/text', { body: params, idempotent: Boolean(params.reference) });
  }

  /** Where a message is: accepted, queued, sent, delivered, read or failed. */
  async message(id) {
    return this._call('GET', '/messages/' + segment(id, 'id'));
  }
}

/** Verification codes over WhatsApp — public key `ab_otp_…` and secret `sk_otp_…` of an OTP app. */
class Otp {
  constructor(transport, publicKey, secret) {
    this._t = transport;
    this._publicKey = publicKey;
    this._secret = secret;
  }

  _call(method, path, body) {
    const publicKey = this._publicKey;
    const secret = this._secret;
    return this._t.request({
      method,
      path: '/wa_otp_api' + path,
      body,
      retry429: false, // a code limit is the app's own rule, never something to wait out silently
      idempotent: method === 'GET',
      auth: (raw) => {
        if (!publicKey) throw new ArabyBotError({ code: 'NO_KEY', message: 'No OTP public key: pass otpPublicKey (ab_otp_…) or set ARABYBOT_OTP_PUBLIC_KEY.' });
        const headers = { 'X-Public-Key': publicKey };
        if (secret) headers['X-Signature'] = 'sha256=' + createHmac('sha256', secret).update(raw).digest('hex');
        return headers;
      },
    });
  }

  /**
   * Send a code. Answers request_id, expires_in and expires_at.
   * @param {{phone: string, lang?: string, length?: number, expiry_seconds?: number, metadata?: object}} params
   */
  async send(params = {}) {
    requireValue(params.phone, 'phone');
    return this._call('POST', '/send', params);
  }

  /**
   * Check the code the person typed. A wrong code throws ArabyBotError with code
   * `invalid_code` and attemptsRemaining.
   * @param {{request_id: string, code: string}} params
   */
  async verify(params = {}) {
    requireValue(params.request_id, 'request_id');
    requireValue(params.code, 'code');
    return this._call('POST', '/verify', { request_id: params.request_id, code: String(params.code) });
  }

  /** Send the same request's code again. */
  async resend(requestId) {
    const id = typeof requestId === 'object' && requestId !== null ? requestId.request_id : requestId;
    return this._call('POST', '/resend', { request_id: requireValue(id, 'request_id') });
  }

  /** pending, verified, expired, consumed or failed. */
  async status(requestId) {
    return this._call('GET', '/status/' + segment(requestId, 'request_id'));
  }

  /** The app behind the key and its settings. */
  async ping() {
    return this._call('GET', '/ping');
  }
}

/** Store API — key `abst_…` (read or write) from the store settings. */
class Store {
  constructor(transport, key) {
    this._t = transport;
    this._key = key;
  }

  _call(method, path, { query, body } = {}) {
    const key = this._key;
    return this._t.request({
      method,
      path: '/store_api/v1' + path,
      query,
      body,
      auth: () => {
        if (!key) throw new ArabyBotError({ code: 'NO_KEY', message: 'No store key: pass storeKey (abst_…) or set ARABYBOT_STORE_KEY.' });
        return { Authorization: `Bearer ${key}` };
      },
    });
  }

  /** The store's name, currency, country, status and address. Also a key test. */
  async info() {
    return this._call('GET', '/store');
  }

  /**
   * One page of orders, newest first, 50 a page.
   * @param {{status?: string, since?: string, page?: number}} [params]
   */
  async orders({ status, since, page } = {}) {
    return this._call('GET', '/orders', { query: { status, since, page } });
  }

  /** Every order matching the filter, page after page. */
  async *eachOrder({ status, since } = {}) {
    for (let page = 1; page <= 1000; page++) {
      const res = await this.orders({ status, since, page });
      for (const order of res.orders || []) yield order;
      if (!res.has_more) return;
    }
  }

  /** One order by its number. */
  async order(number) {
    return this._call('GET', '/orders/' + segment(number, 'number'));
  }

  /**
   * Move an order to another status (write key).
   * @param {string} number
   * @param {{status: string, note?: string}} params
   */
  async updateOrderStatus(number, params = {}) {
    requireValue(params.status, 'status');
    return this._call('POST', '/orders/' + segment(number, 'number') + '/status', { body: params });
  }

  /**
   * Add shipping tracking to an order (write key).
   * @param {string} number
   * @param {{carrier?: string, number?: string, url?: string}} params
   */
  async addTracking(number, params = {}) {
    return this._call('POST', '/orders/' + segment(number, 'number') + '/tracking', { body: params });
  }

  /** One page of products with their variants and stock, 100 a page. */
  async products({ page } = {}) {
    return this._call('GET', '/products', { query: { page } });
  }

  /** Every product, page after page. */
  async *eachProduct() {
    for (let page = 1; page <= 1000; page++) {
      const res = await this.products({ page });
      for (const product of res.products || []) yield product;
      if (!res.has_more) return;
    }
  }

  /**
   * Set a product's stock, or change it by a difference (write key).
   * @param {number|string} productId
   * @param {{stock?: number, delta?: number, variant_id?: number}} params
   */
  async updateStock(productId, params = {}) {
    if (params.stock === undefined && params.delta === undefined) {
      throw new ArabyBotError({ code: 'MISSING_PARAMETER', message: 'stock or delta is required.' });
    }
    return this._call('POST', '/products/' + segment(productId, 'productId') + '/stock', { body: params });
  }

  /**
   * Set a product's (or one variant's) price (write key).
   * @param {number|string} productId
   * @param {{price: number, compare_at_price?: number|null, variant_id?: number}} params
   */
  async updatePrice(productId, params = {}) {
    requireValue(params.price, 'price');
    return this._call('POST', '/products/' + segment(productId, 'productId') + '/price', { body: params });
  }
}

function safeEqualHex(a, b) {
  const x = Buffer.from(String(a).replace(/^sha256=/i, ''), 'utf8');
  const y = Buffer.from(String(b).replace(/^sha256=/i, ''), 'utf8');
  return x.length === y.length && timingSafeEqual(x, y);
}

function rawText(body) {
  if (typeof body === 'string') return body;
  if (body instanceof Uint8Array) return Buffer.from(body).toString('utf8');
  throw new ArabyBotError({
    code: 'RAW_BODY_REQUIRED',
    message: 'Pass the raw request body (string or Buffer) exactly as received; a parsed object cannot be checked.',
  });
}

function header(headers, name) {
  if (!headers) return undefined;
  if (typeof headers.get === 'function') return headers.get(name) || undefined;
  const lower = name.toLowerCase();
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() === lower) return Array.isArray(v) ? v[0] : v;
  }
  return undefined;
}

/**
 * Check a store webhook (order.created, order.updated, ping) and return the parsed event.
 * The signature is HMAC-SHA256 over `timestamp + "." + body` with the webhook's secret.
 * @param {{body: string|Buffer, headers?: object, signature?: string, timestamp?: string|number, secret: string, tolerance?: number}} params
 */
function verifyStoreWebhook({ body, headers, signature, timestamp, secret, tolerance = 300, now } = {}) {
  const text = rawText(body);
  const sig = signature || header(headers, 'x-arabybot-signature');
  const ts = String(timestamp !== undefined ? timestamp : header(headers, 'x-arabybot-timestamp') || '');
  requireValue(secret, 'secret');
  if (!sig || !/^\d+$/.test(ts)) {
    throw new ArabyBotError({ code: 'BAD_SIGNATURE', message: 'X-ArabyBot-Signature or X-ArabyBot-Timestamp is missing.' });
  }
  const current = Math.floor((now !== undefined ? now : Date.now()) / 1000);
  if (tolerance > 0 && Math.abs(current - Number(ts)) > tolerance) {
    throw new ArabyBotError({ code: 'STALE_TIMESTAMP', message: 'The webhook timestamp is outside the allowed window.' });
  }
  const expected = createHmac('sha256', String(secret)).update(ts + '.' + text).digest('hex');
  if (!safeEqualHex(sig, expected)) {
    throw new ArabyBotError({ code: 'BAD_SIGNATURE', message: 'The webhook signature does not match.' });
  }
  return JSON.parse(text);
}

/**
 * Check a verification-code webhook (otp.verified) and return the parsed event.
 * The signature is HMAC-SHA256 over the body with the OTP app's secret.
 * @param {{body: string|Buffer, headers?: object, signature?: string, secret: string}} params
 */
function verifyOtpWebhook({ body, headers, signature, secret } = {}) {
  const text = rawText(body);
  const sig = signature || header(headers, 'x-arabybot-signature');
  requireValue(secret, 'secret');
  if (!sig) throw new ArabyBotError({ code: 'BAD_SIGNATURE', message: 'X-ArabyBot-Signature is missing.' });
  const expected = createHmac('sha256', String(secret)).update(text).digest('hex');
  if (!safeEqualHex(sig, expected)) {
    throw new ArabyBotError({ code: 'BAD_SIGNATURE', message: 'The webhook signature does not match.' });
  }
  return JSON.parse(text);
}

class ArabyBot {
  /**
   * @param {object} [options]
   * @param {string} [options.sendKey]       WhatsApp send key (abk_…); default ARABYBOT_SEND_KEY
   * @param {string} [options.storeKey]      store key (abst_…); default ARABYBOT_STORE_KEY
   * @param {string} [options.otpPublicKey]  OTP app public key (ab_otp_…); default ARABYBOT_OTP_PUBLIC_KEY
   * @param {string} [options.otpSecret]     OTP app secret (sk_otp_…), signs requests; default ARABYBOT_OTP_SECRET
   * @param {string} [options.baseUrl]       default https://app.arabybot.com
   * @param {number} [options.timeout]       milliseconds, default 30000
   * @param {number} [options.maxRetries]    default 2
   * @param {number} [options.maxRetryWait]  seconds a 429 may ask to wait before giving up, default 60
   * @param {Function} [options.fetch]       a fetch implementation
   * @param {string} [options.appInfo]       added to the User-Agent, e.g. "my-shop/2.1"
   */
  constructor(options = {}) {
    const transport = new Transport(options);
    this.whatsapp = new WhatsApp(transport, options.sendKey || envValue('ARABYBOT_SEND_KEY'));
    this.otp = new Otp(transport, options.otpPublicKey || envValue('ARABYBOT_OTP_PUBLIC_KEY'), options.otpSecret || envValue('ARABYBOT_OTP_SECRET'));
    this.store = new Store(transport, options.storeKey || envValue('ARABYBOT_STORE_KEY'));
  }
}

ArabyBot.ArabyBot = ArabyBot;
ArabyBot.default = ArabyBot;
ArabyBot.ArabyBotError = ArabyBotError;
ArabyBot.verifyStoreWebhook = verifyStoreWebhook;
ArabyBot.verifyOtpWebhook = verifyOtpWebhook;
ArabyBot.ORDER_STATUSES = ORDER_STATUSES;
ArabyBot.VERSION = VERSION;

module.exports = ArabyBot;
