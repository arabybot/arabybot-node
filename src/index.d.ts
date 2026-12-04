export interface ArabyBotOptions {
  /** WhatsApp send key (abk_…) from «Developer tools». Default: ARABYBOT_SEND_KEY. */
  sendKey?: string;
  /** Store key (abst_…), read or write, from the store settings. Default: ARABYBOT_STORE_KEY. */
  storeKey?: string;
  /** OTP app public key (ab_otp_…). Default: ARABYBOT_OTP_PUBLIC_KEY. */
  otpPublicKey?: string;
  /** OTP app secret (sk_otp_…); signs every request when given. Server-side only. Default: ARABYBOT_OTP_SECRET. */
  otpSecret?: string;
  /** Default https://app.arabybot.com */
  baseUrl?: string;
  /** Milliseconds per request. Default 30000. */
  timeout?: number;
  /** Retries after a 429, or a lost answer / 5xx on requests that are safe to repeat. Default 2. */
  maxRetries?: number;
  /** Longest Retry-After (seconds) the SDK waits out by itself. Default 60. */
  maxRetryWait?: number;
  /** A fetch implementation (Node.js 18+ has one built in). */
  fetch?: typeof fetch;
  /** Added to the User-Agent, e.g. "my-shop/2.1". */
  appInfo?: string;
}

export declare class ArabyBotError extends Error {
  name: 'ArabyBotError';
  /** HTTP status; 0 when no answer arrived. */
  status: number;
  /** ArabyBot's error code, e.g. INVALID_KEY, TEMPLATE_NOT_APPROVED, invalid_code, read_only_key, TIMEOUT. */
  code: string;
  /** Seconds to wait before trying again, when ArabyBot said so. */
  retryAfter: number | null;
  /** Verification codes: tries left after a wrong code. */
  attemptsRemaining: number | null;
  /** The parsed answer as ArabyBot sent it. */
  body: Record<string, unknown> | null;
}

// ── WhatsApp send API ─────────────────────────────────────────────────────────

export interface WhatsAppNumber {
  number: string;
  name: string;
  default: boolean;
}

export interface WhatsAppMe {
  success: true;
  key: string;
  numbers: WhatsAppNumber[];
}

export interface WhatsAppTemplate {
  name: string;
  language: string;
  category: string;
  status: string;
  body: string;
  example: Record<string, unknown>;
}

export interface SendTemplateParams {
  /** The recipient's number with its country code, e.g. 966501234567. */
  to: string;
  /** The template name as it is in WhatsApp. */
  template: string;
  /** e.g. ar or en. */
  language?: string;
  /** The body's variables, by order or by name. */
  variables?: string[] | Record<string, string>;
  /** Header value: the image / video / document link, or the header variable's text. */
  header?: string;
  /** Values of the template's variable buttons. */
  buttons?: string[];
  /** The number to send from when the account has more than one. */
  from?: string;
  /** Your own reference (≤ 100 chars). Sending the same reference again returns the first message instead of a second one. */
  reference?: string;
}

export interface SendTextParams {
  to: string;
  /** Up to 4,096 characters. Only inside the 24 hours after the customer's last message. */
  text: string;
  from?: string;
  reference?: string;
}

export interface SendResult {
  success: true;
  id: number;
  message_id: string | null;
  status: string;
  to: string;
  /** true when this reference was already sent: nothing went out twice. */
  duplicate?: boolean;
  [key: string]: unknown;
}

export interface MessageStatus {
  success: true;
  id: number;
  message_id: string | null;
  to: string;
  /** accepted, queued, sending, sent, delivered, read or failed */
  status: string;
  reference: string | null;
  created_at: string;
  updated_at: string | null;
  [key: string]: unknown;
}

export declare class WhatsApp {
  me(): Promise<WhatsAppMe>;
  templates(params?: { from?: string }): Promise<{ success: true; templates: WhatsAppTemplate[] }>;
  sendTemplate(params: SendTemplateParams): Promise<SendResult>;
  sendText(params: SendTextParams): Promise<SendResult>;
  message(id: string | number): Promise<MessageStatus>;
}

// ── Verification codes (OTP) ──────────────────────────────────────────────────

export interface OtpSendParams {
  /** International format, e.g. 966501234567. */
  phone: string;
  lang?: string;
  /** 4–8, never shorter than the app's own setting. */
  length?: number;
  /** 60–900. */
  expiry_seconds?: number;
  metadata?: Record<string, unknown>;
}

export interface OtpSendResult {
  success: true;
  request_id: string;
  expires_in: number;
  expires_at: string;
}

export interface OtpVerifyResult {
  success: true;
  request_id: string;
  phone: string;
  verified_at: string;
}

export interface OtpStatus {
  success: boolean;
  request_id: string;
  /** pending, verified, expired, consumed or failed */
  status: string;
  attempts: number;
  expires_at: string;
  verified_at: string | null;
}

export interface OtpPing {
  success: boolean;
  app_name: string;
  brand_name: string;
  platform_type: string;
  default_lang: string;
  code_length: number;
  expiry_seconds: number;
  status: string;
}

export declare class Otp {
  send(params: OtpSendParams): Promise<OtpSendResult>;
  verify(params: { request_id: string; code: string | number }): Promise<OtpVerifyResult>;
  resend(requestId: string | { request_id: string }): Promise<OtpSendResult>;
  status(requestId: string): Promise<OtpStatus>;
  ping(): Promise<OtpPing>;
}

// ── Store API ─────────────────────────────────────────────────────────────────

export type OrderStatus = 'new' | 'confirmed' | 'preparing' | 'shipped' | 'delivered' | 'returned' | 'cancelled';

export interface StoreInfo {
  ok: true;
  id: number;
  name: string;
  currency: string;
  country: string;
  status: string;
  url: string;
}

export interface OrderItem {
  product_id: number;
  variant_id: number | null;
  name: string;
  variant: string | null;
  sku: string | null;
  qty: number;
  returned_qty: number;
  unit_price: number;
  line_total: number;
  uploads: { label: string; url: string | null }[];
}

export interface Order {
  id: number;
  number: string;
  status: OrderStatus;
  cancel_reason: string | null;
  payment_method: string;
  payment_status: string;
  currency: string;
  subtotal: number;
  discount: number;
  shipping: number;
  fee: number;
  vat: number;
  total: number;
  refunded: number;
  coupon: string | null;
  note: string | null;
  customer: { name: string; phone: string };
  shipping_address: { country: string | null; region: string | null; city: string | null; address: string | null; pickup: boolean };
  tracking: { carrier: string | null; number: string | null; url: string | null };
  items: OrderItem[];
  created_at: string;
  confirmed_at: string | null;
  shipped_at: string | null;
  delivered_at: string | null;
  [key: string]: unknown;
}

export interface ProductVariant {
  id: number;
  sku: string | null;
  option1: string | null;
  option2: string | null;
  price: number | null;
  stock: number;
  visible: boolean;
}

export interface Product {
  id: number;
  name: string;
  sku: string | null;
  price: number;
  price_on_request: boolean;
  compare_at_price: number | null;
  track_stock: boolean;
  stock: number;
  visible: boolean;
  url: string;
  image_url: string;
  variants: ProductVariant[];
}

export declare class Store {
  info(): Promise<StoreInfo>;
  orders(params?: { status?: OrderStatus; since?: string; page?: number }): Promise<{ ok: true; orders: Order[]; page: number; has_more: boolean }>;
  eachOrder(params?: { status?: OrderStatus; since?: string }): AsyncGenerator<Order, void, unknown>;
  order(number: string): Promise<{ ok: true; order: Order }>;
  updateOrderStatus(number: string, params: { status: OrderStatus; note?: string }): Promise<{ ok: true; order: Order }>;
  addTracking(number: string, params: { carrier?: string; number?: string; url?: string }): Promise<{ ok: true; order: Order }>;
  products(params?: { page?: number }): Promise<{ ok: true; products: Product[]; page: number; has_more: boolean }>;
  eachProduct(): AsyncGenerator<Product, void, unknown>;
  updateStock(productId: number | string, params: { stock?: number; delta?: number; variant_id?: number }): Promise<Record<string, unknown> & { ok: true }>;
  updatePrice(
    productId: number | string,
    params: { price: number; compare_at_price?: number | null; variant_id?: number },
  ): Promise<{ ok: true; product_id: number; variant_id: number | null; price: number; compare_at_price: number | null }>;
}

// ── Webhooks ──────────────────────────────────────────────────────────────────

export type HeaderBag = Record<string, string | string[] | undefined> | { get(name: string): string | null };

export interface StoreWebhookEvent {
  event: 'order.created' | 'order.updated' | 'ping' | string;
  store_id: number;
  sent_at: string;
  order?: Order;
  [key: string]: unknown;
}

export interface OtpWebhookEvent {
  event: 'otp.verified' | string;
  app_id: string;
  request_id: string;
  phone: string;
  verified_at: string;
}

/** Checks X-ArabyBot-Signature (HMAC-SHA256 of `timestamp.body`) and X-ArabyBot-Timestamp, then parses the body. */
export declare function verifyStoreWebhook(params: {
  /** The raw body exactly as received. */
  body: string | Uint8Array;
  headers?: HeaderBag;
  signature?: string;
  timestamp?: string | number;
  /** The webhook's secret from the store settings. */
  secret: string;
  /** Seconds; default 300. 0 turns the check off. */
  tolerance?: number;
  now?: number;
}): StoreWebhookEvent;

/** Checks X-ArabyBot-Signature (HMAC-SHA256 of the body with the OTP app secret), then parses the body. */
export declare function verifyOtpWebhook(params: {
  body: string | Uint8Array;
  headers?: HeaderBag;
  signature?: string;
  secret: string;
}): OtpWebhookEvent;

export declare const ORDER_STATUSES: readonly OrderStatus[];
export declare const VERSION: string;

export declare class ArabyBot {
  constructor(options?: ArabyBotOptions);
  readonly whatsapp: WhatsApp;
  readonly otp: Otp;
  readonly store: Store;
  static ArabyBot: typeof ArabyBot;
  static ArabyBotError: typeof ArabyBotError;
  static verifyStoreWebhook: typeof verifyStoreWebhook;
  static verifyOtpWebhook: typeof verifyOtpWebhook;
  static ORDER_STATUSES: readonly OrderStatus[];
  static VERSION: string;
}

export default ArabyBot;
