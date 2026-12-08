import { requestUrl } from "obsidian";
import type { Settings } from "./settings";
import {
  formatSearchResults,
  stripHtml,
  type SearchResult,
} from "./core";

/**
 * search.ts —— 可选的联网搜索。
 *
 * 只用 Obsidian 的 requestUrl，不依赖任何第三方 SDK。
 * 支持几家常见的搜索 API，返回统一格式给模型。
 */

export type SearchProvider = "tavily" | "serper" | "brave" | "bocha";

export const SEARCH_PROVIDERS: { value: SearchProvider; label: string }[] = [
  { value: "tavily", label: "Tavily" },
  { value: "serper", label: "Serper（Google）" },
  { value: "brave", label: "Brave Search" },
  { value: "bocha", label: "博查 Bocha" },
];

export function isSearchConfigured(settings: Settings): boolean {
  return Boolean(String(settings.searchApiKey ?? "").trim());
}

const MAX_SNIPPET = 300;
const MAX_TITLE = 120;

function clip(text: unknown, max: number): string {
  const s = String(text ?? "").replace(/\s+/g, " ").trim();
  return s.length > max ? `${s.slice(0, max)}…` : s;
}

function normalize(result: unknown): SearchResult | null {
  const r = result as Record<string, any> | null | undefined;
  if (!r) return null;
  const url = String(r.url ?? r.link ?? "").trim();
  if (!url) return null;
  const title = stripHtml(r.title ?? r.name ?? url);
  const snippet = stripHtml(r.snippet ?? r.content ?? r.summary ?? r.description ?? "");
  return {
    title: clip(title || url, MAX_TITLE),
    url,
    snippet: clip(snippet, MAX_SNIPPET),
  };
}

function fail(message: string): string {
  return `联网搜索失败：${message}`;
}

async function readJson(
  url: string,
  method: "GET" | "POST",
  headers: Record<string, string>,
  body?: unknown,
): Promise<{ ok: boolean; data: any; status: number; text: string }> {
  const res = await requestUrl({
    url,
    method,
    headers,
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    throw: false,
  });
  const text = res.text ?? "";
  try {
    return { ok: res.status >= 200 && res.status < 300, data: res.json, status: res.status, text };
  } catch {
    return { ok: false, data: null, status: res.status, text };
  }
}

async function tavily(key: string, query: string, limit: number) {
  const { ok, data, status, text } = await readJson(
    "https://api.tavily.com/search",
    "POST",
    { "Content-Type": "application/json" },
    {
      api_key: key,
      query,
      max_results: limit,
      search_depth: "basic",
      include_answer: true,
    },
  );
  if (!ok) throw new Error(`Tavily ${status}: ${clip(text, 200)}`);
  const results = (data?.results ?? [])
    .map(normalize)
    .filter((r: SearchResult | null): r is SearchResult => r !== null);
  return formatSearchResults(query, results, String(data?.answer ?? ""));
}

async function serper(key: string, query: string, limit: number) {
  const { ok, data, status, text } = await readJson(
    "https://google.serper.dev/search",
    "POST",
    { "Content-Type": "application/json", "X-API-KEY": key },
    { q: query, num: limit },
  );
  if (!ok) throw new Error(`Serper ${status}: ${clip(text, 200)}`);
  const results = (data?.organic ?? [])
    .map(normalize)
    .filter((r: SearchResult | null): r is SearchResult => r !== null);
  const answer =
    data?.answerBox?.answer ??
    data?.answerBox?.snippet ??
    data?.knowledgeGraph?.description ??
    "";
  return formatSearchResults(query, results, String(answer ?? ""));
}

async function brave(key: string, query: string, limit: number) {
  const url =
    `https://api.search.brave.com/res/v1/web/search?` +
    `q=${encodeURIComponent(query)}&count=${limit}`;
  const { ok, data, status, text } = await readJson(url, "GET", {
    Accept: "application/json",
    "X-Subscription-Token": key,
  });
  if (!ok) throw new Error(`Brave ${status}: ${clip(text, 200)}`);
  const results = (data?.web?.results ?? [])
    .map(normalize)
    .filter((r: SearchResult | null): r is SearchResult => r !== null);
  return formatSearchResults(query, results);
}

async function bocha(key: string, query: string, limit: number) {
  const { ok, data, status, text } = await readJson(
    "https://api.bochaai.com/v1/web-search",
    "POST",
    {
      "Content-Type": "application/json",
      Authorization: `Bearer ${key}`,
    },
    { query, count: limit, summary: true },
  );
  if (!ok) throw new Error(`博查 ${status}: ${clip(text, 200)}`);
  const results = (data?.data?.webPages?.value ?? [])
    .map(normalize)
    .filter((r: SearchResult | null): r is SearchResult => r !== null);
  return formatSearchResults(query, results);
}

const RUNNERS: Record<
  SearchProvider,
  (key: string, query: string, limit: number) => Promise<string>
> = { tavily, serper, brave, bocha };

function clampLimit(value: unknown, fallback: number): number {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(1, Math.min(10, Math.floor(n)));
}

/** 执行一次联网搜索，返回给模型的文本。永不抛异常。 */
export async function webSearch(settings: Settings, args: any): Promise<string> {
  const query = String(args?.query ?? "").trim();
  if (!query) return "web_search 需要提供 query 参数。";

  const key = String(settings.searchApiKey ?? "").trim();
  if (!key) {
    return "联网搜索还没配置。请让用户在插件设置里填写搜索 API Key，或改用其他方式回答。";
  }

  const provider = (settings.searchProvider || "tavily") as SearchProvider;
  const runner = RUNNERS[provider];
  if (!runner) return fail(`未知的搜索服务：${provider}`);

  const limit = clampLimit(args?.limit, Number(settings.searchMaxResults) || 5);

  try {
    return await runner(key, query, limit);
  } catch (e) {
    return fail(e instanceof Error ? e.message : String(e));
  }
}
