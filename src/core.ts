/**
 * core.ts —— 不依赖 Obsidian 的纯逻辑：
 *   - ClawBot / iLink 协议常量与客户端（HTTP 通过 setHttp 注入，便于测试）
 *   - 消息解析、二维码转换、文本切分、Vault 路径规范化
 *
 * 这样 `npm test` 可以在 Node 里直接跑，不需要启动 Obsidian。
 */

import qrcode from "qrcode-generator";

export const FIXED_BASE_URL = "https://ilinkai.weixin.qq.com";
export const ILINK_BOT_TYPE = "3";
export const CHANNEL_VERSION = "1.0.0";
export const DEFAULT_LONG_POLL_MS = 35_000;

export const MessageType = { NONE: 0, USER: 1, BOT: 2 } as const;

export const MessageItemType = {
  TEXT: 1,
  IMAGE: 2,
  VOICE: 3,
  FILE: 4,
  VIDEO: 5,
} as const;

export interface Session {
  token: string;
  baseUrl: string;
  botId?: string;
  userId?: string;
}

export interface QrCodeResponse {
  qrcode: string;
  qrcode_img_content?: string;
  ret?: number;
  errcode?: number;
  errmsg?: string;
}

export interface QrStatusResponse {
  status: string;
  bot_token?: string;
  ilink_bot_id?: string;
  baseurl?: string;
  ilink_user_id?: string;
  redirect_host?: string;
  errcode?: number;
  errmsg?: string;
}

export interface HttpResponse {
  status: number;
  text: string;
}

export interface HttpRequestParam {
  url: string;
  method?: string;
  headers?: Record<string, string>;
  body?: string;
}

export type HttpRequest = (param: HttpRequestParam) => Promise<HttpResponse>;

let httpImpl: HttpRequest | null = null;

/** 由 Obsidian 侧（ilink.ts）注入 requestUrl；测试里注入假的实现。 */
export function setHttp(fn: HttpRequest): void {
  httpImpl = fn;
}

export function buildClientVersion(version: string): number {
  const parts = String(version).split(".").map((p) => parseInt(p, 10) || 0);
  const major = parts[0] || 0;
  const minor = parts[1] || 0;
  const patch = parts[2] || 0;
  return ((major & 0xff) << 16) | ((minor & 0xff) << 8) | (patch & 0xff);
}

export const CLIENT_VERSION_INT = buildClientVersion(CHANNEL_VERSION);

/** 随机 uint32 → 十进制字符串 → base64，用于防重放。 */
export function randomWechatUin(): string {
  const buf = new Uint8Array(4);
  crypto.getRandomValues(buf);
  const uint32 =
    ((buf[0] << 24) | (buf[1] << 16) | (buf[2] << 8) | buf[3]) >>> 0;
  return btoa(String(uint32));
}

export function normalizeBase(base: string): string {
  const b = String(base ?? "").trim();
  if (!b) return FIXED_BASE_URL;
  return /^https?:\/\//i.test(b) ? b : `https://${b}`;
}

export function joinUrl(base: string, endpoint: string): string {
  if (/^https?:\/\//i.test(endpoint)) return endpoint;
  const b = normalizeBase(base);
  return new URL(endpoint, b.endsWith("/") ? b : `${b}/`).toString();
}

export class ILinkClient {
  session: Session;

  constructor(session: Session) {
    this.session = session;
  }

  private baseInfo() {
    return { channel_version: CHANNEL_VERSION, bot_agent: "ObsidianClawBot/0.1.0" };
  }

  private commonHeaders(): Record<string, string> {
    return {
      "iLink-App-Id": "bot",
      "iLink-App-ClientVersion": String(CLIENT_VERSION_INT),
    };
  }

  private authHeaders(): Record<string, string> {
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      AuthorizationType: "ilink_bot_token",
      "X-WECHAT-UIN": randomWechatUin(),
      ...this.commonHeaders(),
    };
    if (this.session.token) headers.Authorization = `Bearer ${this.session.token}`;
    return headers;
  }

  private async post(
    endpoint: string,
    body: unknown,
    opts: { base?: string } = {},
  ): Promise<any> {
    if (!httpImpl) throw new Error("HTTP 适配器未注入（调用 setHttp）");
    const base = opts.base || this.session.baseUrl || FIXED_BASE_URL;
    const res = await httpImpl({
      url: joinUrl(base, endpoint),
      method: "POST",
      headers: this.authHeaders(),
      body: JSON.stringify(body),
    });
    if (res.status < 200 || res.status >= 300) {
      throw new Error(`HTTP ${res.status} ${endpoint}: ${res.text.slice(0, 200)}`);
    }
    try {
      return JSON.parse(res.text);
    } catch {
      throw new Error(`响应不是 JSON（${endpoint}）：${res.text.slice(0, 200)}`);
    }
  }

  private async get(
    endpoint: string,
    opts: { base?: string } = {},
  ): Promise<any> {
    if (!httpImpl) throw new Error("HTTP 适配器未注入（调用 setHttp）");
    const base = opts.base || this.session.baseUrl || FIXED_BASE_URL;
    const res = await httpImpl({
      url: joinUrl(base, endpoint),
      method: "GET",
      headers: this.commonHeaders(),
    });
    if (res.status < 200 || res.status >= 300) {
      throw new Error(`HTTP ${res.status} ${endpoint}: ${res.text.slice(0, 200)}`);
    }
    try {
      return JSON.parse(res.text);
    } catch {
      throw new Error(`响应不是 JSON（${endpoint}）：${res.text.slice(0, 200)}`);
    }
  }

  async getBotQrcode(localTokenList: string[] = []): Promise<QrCodeResponse> {
    return this.post(
      `ilink/bot/get_bot_qrcode?bot_type=${encodeURIComponent(ILINK_BOT_TYPE)}`,
      { local_token_list: localTokenList },
    );
  }

  async getQrcodeStatus(
    qrcode: string,
    opts: { verifyCode?: string; base?: string } = {},
  ): Promise<QrStatusResponse> {
    let endpoint = `ilink/bot/get_qrcode_status?qrcode=${encodeURIComponent(qrcode)}`;
    if (opts.verifyCode) {
      endpoint += `&verify_code=${encodeURIComponent(opts.verifyCode)}`;
    }
    try {
      return await this.get(endpoint, { base: opts.base });
    } catch {
      // 长轮询超时/网络抖动都按 wait 处理。
      return { status: "wait" };
    }
  }

  async getUpdates(getUpdatesBuf = ""): Promise<any> {
    return this.post("ilink/bot/getupdates", {
      get_updates_buf: getUpdatesBuf,
      base_info: this.baseInfo(),
    });
  }

  async sendText(params: {
    to: string;
    text: string;
    contextToken?: string;
    runId?: string;
  }): Promise<any> {
    const items = params.text
      ? [{ type: MessageItemType.TEXT, text_item: { text: params.text } }]
      : [];
    const resp = await this.post("ilink/bot/sendmessage", {
      msg: {
        from_user_id: "",
        to_user_id: params.to,
        client_id: `obsidian-clawbot-${Date.now()}-${Math.random()
          .toString(36)
          .slice(2, 10)}`,
        message_type: MessageType.BOT,
        message_state: 2,
        context_token: params.contextToken || undefined,
        run_id: params.runId || undefined,
        ...(items.length ? { item_list: items } : {}),
      },
      base_info: this.baseInfo(),
    });
    if (resp?.ret && resp.ret !== 0) {
      const err: any = new Error(
        `发送失败 ret=${resp.ret} errmsg=${resp.errmsg ?? "(none)"}`,
      );
      if (
        resp.ret === -2 ||
        String(resp.errmsg ?? "").includes("prepare failed")
      ) {
        err.throttled = true;
      }
      throw err;
    }
    return resp;
  }

  async getConfig(ilinkUserId: string, contextToken?: string): Promise<any> {
    return this.post("ilink/bot/getconfig", {
      ilink_user_id: ilinkUserId,
      ...(contextToken ? { context_token: contextToken } : {}),
      base_info: this.baseInfo(),
    });
  }

  async sendTyping(params: {
    ilinkUserId: string;
    typingTicket: string;
    status?: number;
  }): Promise<void> {
    await this.post("ilink/bot/sendtyping", {
      ilink_user_id: params.ilinkUserId,
      typing_ticket: params.typingTicket,
      status: params.status ?? 1,
      base_info: this.baseInfo(),
    });
  }

  async notifyStop(): Promise<void> {
    try {
      await this.post("ilink/bot/msg/notifystop", {
        base_info: this.baseInfo(),
      });
    } catch {
      // 退出时通知失败无所谓。
    }
  }
}

/** 从入站消息里抽出人类可读文本（语音优先用微信侧转写）。 */
export function extractInboundText(msg: any): string {
  const parts: string[] = [];
  for (const item of msg?.item_list ?? []) {
    switch (item?.type) {
      case MessageItemType.TEXT:
        if (item.text_item?.text) parts.push(String(item.text_item.text));
        break;
      case MessageItemType.VOICE:
        parts.push(
          item.voice_item?.text ? `[语音] ${item.voice_item.text}` : "[语音]",
        );
        break;
      case MessageItemType.IMAGE:
        parts.push("[图片]");
        break;
      case MessageItemType.FILE:
        parts.push(`[文件] ${item.file_item?.file_name ?? ""}`.trim());
        break;
      case MessageItemType.VIDEO:
        parts.push("[视频]");
        break;
      default:
        break;
    }
  }
  return parts.join("\n").trim();
}

const IMAGE_URL_RE = /\.(png|jpe?g|gif|webp|svg)(\?|#|$)/i;

/** 把任意字符串编码成二维码 GIF data URL（本地生成，不经过第三方）。 */
export function createQrDataUrl(
  content: string,
  cellSize = 6,
  margin = 2,
): string {
  const qr = qrcode(0, "M");
  qr.addData(content);
  qr.make();
  return qr.createDataURL(cellSize, margin);
}

/** 把二维码接口返回的内容转成 <img> 能用的 src。 */
export function toImageSrc(content: string | undefined): string {
  const s = String(content ?? "").trim();
  if (!s) return "";
  if (s.startsWith("data:image/")) return s;

  if (s.startsWith("<")) {
    const match = s.match(/src=["']([^"']+)["']/i);
    if (match) return match[1];
    if (s.startsWith("<svg")) {
      return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(s)}`;
    }
  }

  // 已经是一张 base64 图片时直接用。
  const b64 = s.replace(/\s+/g, "");
  let mime = "";
  if (b64.startsWith("iVBORw0KGgo")) mime = "image/png";
  else if (b64.startsWith("/9j/")) mime = "image/jpeg";
  else if (b64.startsWith("R0lGOD")) mime = "image/gif";
  else if (b64.startsWith("UklGR")) mime = "image/webp";
  if (mime) return `data:${mime};base64,${b64}`;

  // 明确的图片 URL 直接用。
  if (/^https?:\/\//i.test(s) && IMAGE_URL_RE.test(s)) return s;
  if (s.startsWith("//") && IMAGE_URL_RE.test(s)) return `https:${s}`;
  if (s.startsWith("/") && IMAGE_URL_RE.test(s)) {
    return new URL(s, FIXED_BASE_URL).toString();
  }

  // 其余情况：这段字符串是二维码要承载的内容。
  // 微信 ClawBot 实际返回的是 liteapp 链接，例如
  // https://liteapp.weixin.qq.com/q/xxxx?qrcode=...&bot_type=3
  return createQrDataUrl(s);
}

/** 高位代理项（surrogate）。 */
function isHighSurrogate(code: number): boolean {
  return code >= 0xd800 && code <= 0xdbff;
}

function isLowSurrogate(code: number): boolean {
  return code >= 0xdc00 && code <= 0xdfff;
}

/**
 * 按 UTF-16 下标切片，但不会把一个 emoji / 生僻字劈成两半。
 * 截断工具结果时如果不处理，JSON 里会出现孤立代理项，
 * 部分服务端会直接返回 400 invalid high surrogate。
 */
export function sliceSafe(text: string, start: number, end?: number): string {
  const s = String(text ?? "");
  const len = s.length;
  let from = Math.max(0, Math.min(len, start));
  let to = end === undefined ? len : Math.max(from, Math.min(len, end));

  if (
    from > 0 &&
    from < len &&
    isHighSurrogate(s.charCodeAt(from - 1)) &&
    isLowSurrogate(s.charCodeAt(from))
  ) {
    from--;
  }
  if (
    to > 0 &&
    to < len &&
    isHighSurrogate(s.charCodeAt(to - 1)) &&
    isLowSurrogate(s.charCodeAt(to))
  ) {
    to++;
  }

  return s.slice(from, to);
}

/** 把落单的代理项替换成 U+FFFD，保证字符串可以安全地编码成 JSON。 */
export function sanitizeText(text: string): string {
  const s = String(text ?? "");
  if (!/[\ud800-\udfff]/.test(s)) return s;

  let out = "";
  for (let i = 0; i < s.length; i++) {
    const code = s.charCodeAt(i);
    if (isHighSurrogate(code)) {
      const next = s.charCodeAt(i + 1);
      if (isLowSurrogate(next)) {
        out += s[i] + s[i + 1];
        i++;
      } else {
        out += "\ufffd";
      }
    } else if (isLowSurrogate(code)) {
      out += "\ufffd";
    } else {
      out += s[i];
    }
  }
  return out;
}

/** 递归清理对象/数组里的所有字符串，发请求前兜底用。 */
export function sanitizeDeep<T>(value: T): T {
  if (typeof value === "string") return sanitizeText(value) as unknown as T;
  if (Array.isArray(value)) {
    return value.map((item) => sanitizeDeep(item)) as unknown as T;
  }
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      out[key] = sanitizeDeep(item);
    }
    return out as unknown as T;
  }
  return value;
}

/** 把长回复按行切块，避免超过微信文本长度。 */
export function splitText(text: string, max: number): string[] {
  const s = String(text ?? "").trim();
  if (!s) return [];
  if (s.length <= max) return [s];

  const out: string[] = [];
  let buf = "";

  for (const line of s.split("\n")) {
    if (line.length > max) {
      if (buf) {
        out.push(buf);
        buf = "";
      }
      let i = 0;
      while (i < line.length) {
        const chunk = sliceSafe(line, i, i + max);
        out.push(chunk);
        // sliceSafe 可能为了不劈开代理对而多取一个字符，按实际长度前进。
        i += chunk.length;
      }
      continue;
    }
    if (buf && buf.length + line.length + 1 > max) {
      out.push(buf);
      buf = line;
    } else {
      buf = buf ? `${buf}\n${line}` : line;
    }
  }

  if (buf) out.push(buf);
  return out;
}

export function clamp(
  value: unknown,
  min: number,
  max: number,
  fallback: number,
): number {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.floor(n)));
}

function pad2(value: number): string {
  return String(value).padStart(2, "0");
}

/** 本地日期：YYYY-MM-DD */
export function formatJournalDate(date: Date): string {
  return [
    date.getFullYear(),
    pad2(date.getMonth() + 1),
    pad2(date.getDate()),
  ].join("-");
}

/** 本地时间：HH:mm:ss */
export function formatJournalTime(date: Date): string {
  return [
    pad2(date.getHours()),
    pad2(date.getMinutes()),
    pad2(date.getSeconds()),
  ].join(":");
}

export interface JournalEntryInput {
  at: Date;
  userText: string;
  reply?: string;
  error?: string;
}

function journalBullet(label: string, text: string): string {
  const lines = String(text ?? "").replace(/\r\n?/g, "\n").split("\n");
  const first = lines.shift() ?? "";
  const rest = lines.map((line) => `  ${line}`);
  return [`- ${label}：${first}`, ...rest].join("\n");
}

/** 把一条指令+回复格式化成 Markdown 片段。日期由文件名承担，这里只写时间。 */
export function formatJournalEntry(input: JournalEntryInput): string {
  const parts = [
    `## ${formatJournalTime(input.at)}`,
    journalBullet("我", input.userText),
  ];
  if (input.error) {
    parts.push(journalBullet("结果", `处理失败：${input.error}`));
  } else if (input.reply) {
    parts.push(journalBullet("助手", input.reply));
  }
  return `${parts.join("\n")}\n\n`;
}

/** 每天的日志笔记路径：<folder>/YYYY-MM-DD.md */
export function journalFilePath(folder: string, date: Date): string {
  const dir = String(folder ?? "")
    .replace(/\\/g, "/")
    .split("/")
    .map((segment) => segment.trim())
    .filter(Boolean)
    .join("/");
  const name = `${formatJournalDate(date)}.md`;
  return normalizeVaultPath(dir ? `${dir}/${name}` : name);
}

/**
 * 规范化为 Vault 相对路径。
 * - 反斜杠转正斜杠、合并重复斜杠、去掉首尾斜杠
 * - 禁止 . 和 ..
 * - 文件默认补 .md
 */
export function normalizeVaultPath(
  input: unknown,
  opts: { folder?: boolean } = {},
): string {
  let p = String(input ?? "")
    .trim()
    .replace(/\\/g, "/")
    .replace(/\/{2,}/g, "/");
  while (p.startsWith("/")) p = p.slice(1);
  p = p.replace(/\/+$/, "");
  if (!p) throw new Error("路径为空");

  const segments = p.split("/");
  if (segments.some((seg) => seg === ".." || seg === ".")) {
    throw new Error("路径不能包含 . 或 ..");
  }

  if (!opts.folder && !/\.md$/i.test(p)) p += ".md";
  return p;
}

/** 搜索结果里的高亮标签（<strong>、<em> 等）去掉，只留纯文本。 */
export function stripHtml(text: unknown): string {
  return String(text ?? "")
    .replace(/<[^>]+>/g, "")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&nbsp;/g, " ")
    .trim();
}

export interface SearchResult {
  title: string;
  url: string;
  snippet: string;
}

function clipText(text: unknown, max: number): string {
  const s = stripHtml(text).replace(/\s+/g, " ").trim();
  return s.length > max ? `${s.slice(0, max)}…` : s;
}

/** 把归一化后的搜索结果的格式化成给模型看的 Markdown。 */
export function formatSearchResults(
  query: string,
  results: SearchResult[],
  answer = "",
): string {
  if (!results.length && !answer) {
    return `没有搜到与「${query}」相关的结果。可以换个关键词再试。`;
  }
  const blocks: string[] = [];
  if (answer) blocks.push(`摘要：${clipText(answer, 500)}`);
  results.forEach((r, i) => {
    const lines = [`${i + 1}. ${r.title}`, `   ${r.url}`];
    if (r.snippet) lines.push(`   ${r.snippet}`);
    blocks.push(lines.join("\n"));
  });
  return `## 联网搜索结果：${query}\n\n${blocks.join("\n\n")}`;
}
