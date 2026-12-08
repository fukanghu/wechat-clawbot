import { App, TFile } from "obsidian";
import {
  formatJournalDate,
  formatJournalEntry,
  journalFilePath,
} from "./core";

export interface JournalEntry {
  at?: Date;
  userText: string;
  reply?: string;
  error?: string;
}

/** 把一条指令记录追加到当天的日志笔记；笔记或目录不存在时自动创建。 */
export async function appendJournal(
  app: App,
  folder: string,
  entry: JournalEntry,
): Promise<void> {
  const at = entry.at ?? new Date();
  const filePath = journalFilePath(folder, at);
  const content = formatJournalEntry({
    at,
    userText: entry.userText,
    reply: entry.reply,
    error: entry.error,
  });

  await ensureFolder(app, filePath);

  const existing = app.vault.getAbstractFileByPath(filePath);
  if (existing instanceof TFile) {
    await app.vault.append(existing, content);
    return;
  }
  await app.vault.create(
    filePath,
    `# 微信助手日志 · ${formatJournalDate(at)}\n\n${content}`,
  );
}

async function ensureFolder(app: App, filePath: string): Promise<void> {
  const idx = filePath.lastIndexOf("/");
  if (idx <= 0) return;
  const parts = filePath.slice(0, idx).split("/");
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
