import { App, TFile } from "obsidian";
import type { Settings } from "./settings";
import { webSearch } from "./search";
import { clamp, normalizeVaultPath, sliceSafe } from "./core";

/** OpenAI 兼容的函数调用 schema。 */
export const TOOLS = [
  {
    type: "function",
    function: {
      name: "list_notes",
      description: "按修改时间倒序列出 Vault 中的 Markdown 笔记。可用 folder 限定目录。",
      parameters: {
        type: "object",
        properties: {
          folder: {
            type: "string",
            description: "Vault 相对目录，例如 \"日记\"；省略表示整个 Vault",
          },
          limit: {
            type: "number",
            description: "最多返回多少条，默认 30，最大 200",
          },
        },
        required: [],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "search_notes",
      description: "在 Vault 的所有 Markdown 笔记里按关键词搜索，返回命中的文件路径和上下文片段。",
      parameters: {
        type: "object",
        properties: {
          query: { type: "string", description: "要搜索的关键词" },
          limit: {
            type: "number",
            description: "最多返回多少条命中，默认 15，最大 50",
          },
        },
        required: ["query"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "read_note",
      description: "读取一篇 Markdown 笔记的正文。",
      parameters: {
        type: "object",
        properties: {
          path: { type: "string", description: "Vault 相对路径，例如 \"日记/2026-12-08.md\"" },
        },
        required: ["path"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "create_note",
      description: "新建一篇笔记；若已存在则默认不覆盖，除非传 overwrite=true。",
      parameters: {
        type: "object",
        properties: {
          path: { type: "string", description: "Vault 相对路径，可不带 .md" },
          content: { type: "string", description: "要写入的 Markdown 正文" },
          overwrite: {
            type: "boolean",
            description: "文件已存在时是否覆盖，默认 false",
          },
        },
        required: ["path", "content"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "append_note",
      description: "把内容追加到一篇笔记末尾；文件不存在时会自动新建。",
      parameters: {
        type: "object",
        properties: {
          path: { type: "string", description: "Vault 相对路径，可不带 .md" },
          content: { type: "string", description: "要追加的 Markdown 内容" },
        },
        required: ["path", "content"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "write_note",
      description: "写入一篇笔记：不存在则新建，存在则整篇覆盖。适合用户明确要求替换内容时使用。",
      parameters: {
        type: "object",
        properties: {
          path: { type: "string", description: "Vault 相对路径，可不带 .md" },
          content: { type: "string", description: "完整的 Markdown 正文" },
        },
        required: ["path", "content"],
      },
    },
  },
] as const;

/** 只有配置了搜索 API Key 时才把联网工具交给模型。 */
export const WEB_SEARCH_TOOL = {
  type: "function",
  function: {
    name: "web_search",
    description:
      "联网搜索实时信息，例如天气、新闻、汇率、赛事、最新资料。返回标题、链接和摘要。需要引用来源时使用。",
    parameters: {
      type: "object",
      properties: {
        query: {
          type: "string",
          description: "搜索关键词，尽量具体，例如“北京 今天天气”",
        },
        limit: {
          type: "number",
          description: "最多返回多少条结果，默认 5，最大 10",
        },
      },
      required: ["query"],
    },
  },
} as const;

/** 根据设置返回本次请求可用的工具列表。 */
export function toolsFor(settings: Settings): any[] {
  const tools: any[] = [...TOOLS];
  if (String(settings.searchApiKey ?? "").trim()) {
    tools.push(WEB_SEARCH_TOOL);
  }
  return tools;
}

function errMsg(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

function findFile(app: App, path: string): TFile | null {
  const exact = app.vault.getAbstractFileByPath(path);
  if (exact instanceof TFile) return exact;
  // Obsidian 的索引按原样大小写匹配；macOS/Windows 文件系统通常不区分大小写，
  // 模型给的路径大小写不一致时，退回一次忽略大小写的查找。
  const lower = path.toLowerCase();
  const files = app.vault.getMarkdownFiles();
  const sameCase = files.find((file) => file.path.toLowerCase() === lower);
  if (sameCase) return sameCase;

  // 模型常常漏写目录（例如只给 "2026-12-08.md"），
  // 若去掉目录后能唯一匹配，就认为指的是同一篇笔记。
  const suffix = `/${lower}`;
  const matches = files.filter((file) =>
    file.path.toLowerCase().endsWith(suffix),
  );
  return matches.length === 1 ? matches[0] : null;
}

async function ensureFolder(app: App, filePath: string): Promise<void> {
  const idx = filePath.lastIndexOf("/");
  if (idx <= 0) return;
  const dir = filePath.slice(0, idx);
  const parts = dir.split("/");
  let cur = "";
  for (const part of parts) {
    cur = cur ? `${cur}/${part}` : part;
    if (!app.vault.getAbstractFileByPath(cur)) {
      try {
        await app.vault.createFolder(cur);
      } catch {
        // 并发创建时可能已存在，忽略。
      }
    }
  }
}

async function listNotes(app: App, args: any): Promise<string> {
  const folder = args.folder
    ? normalizeVaultPath(args.folder, { folder: true })
    : "";
  const limit = clamp(args.limit, 1, 200, 30);
  let files = app.vault.getMarkdownFiles();
  if (folder) {
    files = files.filter(
      (f) => f.path === folder || f.path.startsWith(`${folder}/`),
    );
  }
  files.sort((a, b) => b.stat.mtime - a.stat.mtime);
  if (!files.length) {
    return folder
      ? `目录 ${folder} 下没有 Markdown 笔记。`
      : "Vault 里还没有 Markdown 笔记。";
  }
  return files
    .slice(0, limit)
    .map((f) => `- ${f.path}`)
    .join("\n");
}

async function searchNotes(app: App, args: any): Promise<string> {
  const query = String(args.query ?? "").trim();
  if (!query) return "query 不能为空。";
  const limit = clamp(args.limit, 1, 50, 15);
  const q = query.toLowerCase();
  const hits: string[] = [];

  for (const file of app.vault.getMarkdownFiles()) {
    if (hits.length >= limit) break;
    let content = "";
    try {
      content = await app.vault.cachedRead(file);
    } catch {
      content = "";
    }
    const idx = content.toLowerCase().indexOf(q);
    const pathHit = file.path.toLowerCase().includes(q);
    if (idx < 0 && !pathHit) continue;

    let snippet = "";
    if (idx >= 0) {
      const start = Math.max(0, idx - 60);
      const end = Math.min(content.length, idx + query.length + 80);
      snippet = `…${sliceSafe(content, start, end).replace(/\s+/g, " ").trim()}…`;
    }
    hits.push(`### ${file.path}\n${snippet || "（文件名匹配）"}`);
  }

  return hits.length
    ? hits.join("\n\n")
    : `没有找到包含「${query}」的笔记。`;
}

async function readNote(app: App, args: any): Promise<string> {
  const path = normalizeVaultPath(args.path);
  const file = findFile(app, path);
  if (!(file instanceof TFile)) return `找不到笔记：${path}`;
  const content = await app.vault.read(file);
  const max = 12000;
  if (content.length <= max) return content || "（笔记为空）";
  return `${sliceSafe(content, 0, max)}\n\n…（已截断，原文共 ${content.length} 字符）`;
}

async function createNote(app: App, args: any): Promise<string> {
  const path = normalizeVaultPath(args.path);
  const content = String(args.content ?? "");
  const existing = findFile(app, path);
  if (existing && !args.overwrite) {
    return `笔记已存在：${path}。如需覆盖请传 overwrite=true，或改用 append_note 追加。`;
  }
  await ensureFolder(app, path);
  if (existing instanceof TFile) {
    await app.vault.modify(existing, content);
  } else {
    await app.vault.create(path, content);
  }
  return `已写入 ${path}（${content.length} 字符）。`;
}

async function appendNote(app: App, args: any): Promise<string> {
  const path = normalizeVaultPath(args.path);
  const content = String(args.content ?? "");
  const existing = findFile(app, path);
  if (existing instanceof TFile) {
    const current = await app.vault.read(existing);
    const sep = current.endsWith("\n") || !current ? "" : "\n";
    await app.vault.modify(existing, `${current}${sep}${content}`);
    return `已追加到 ${path}。`;
  }
  await ensureFolder(app, path);
  await app.vault.create(path, content);
  return `已新建并写入 ${path}。`;
}

async function writeNote(app: App, args: any): Promise<string> {
  const path = normalizeVaultPath(args.path);
  const content = String(args.content ?? "");
  await ensureFolder(app, path);
  const existing = findFile(app, path);
  if (existing instanceof TFile) {
    await app.vault.modify(existing, content);
    return `已覆盖 ${path}（${content.length} 字符）。`;
  }
  await app.vault.create(path, content);
  return `已新建 ${path}（${content.length} 字符）。`;
}

/** 执行一个工具调用，返回给模型的字符串结果。永不抛异常。 */
export async function executeTool(
  app: App,
  name: string,
  rawArgs: string,
  settings?: Settings,
): Promise<string> {
  let args: any = {};
  if (rawArgs && rawArgs.trim()) {
    try {
      args = JSON.parse(rawArgs);
    } catch {
      return "工具参数不是合法 JSON。";
    }
  }

  try {
    switch (name) {
      case "list_notes":
        return await listNotes(app, args);
      case "search_notes":
        return await searchNotes(app, args);
      case "read_note":
        return await readNote(app, args);
      case "create_note":
        return await createNote(app, args);
      case "append_note":
        return await appendNote(app, args);
      case "write_note":
        return await writeNote(app, args);
      case "web_search":
        if (!settings) return "联网搜索未配置。";
        return await webSearch(settings, args);
      default:
        return `未知工具：${name}`;
    }
  } catch (e) {
    return `工具执行失败：${errMsg(e)}`;
  }
}
