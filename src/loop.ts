/**
 * loop.ts —— 不依赖 Obsidian 的 agent 循环。
 *
 * 单独放在这里是为了能在 Node 里离线测试：注入 chat / runTool 即可，
 * 不需要启动 Obsidian，也不需要真实模型。
 */

import { sliceSafe } from "./core";

export interface AgentMessage {
  role: "system" | "user" | "assistant" | "tool";
  content?: string | null;
  tool_calls?: any[];
  tool_call_id?: string;
  name?: string;
}

export interface ToolLoopOptions {
  systemPrompt: string;
  userText: string;
  /** 最多允许模型连续调用工具的轮数。 */
  maxRounds: number;
  /** 调一次模型。useTools=false 表示禁用工具、只允许输出文字。 */
  chat: (messages: AgentMessage[], useTools: boolean) => Promise<any>;
  /** 执行一个工具。 */
  runTool: (name: string, args: string) => Promise<string>;
  /** 可选日志，便于排查模型空转。 */
  log?: (message: string, detail?: unknown) => void;
}

/** 单条工具结果最多回传给模型多少字符，避免上下文被撑爆。 */
const MAX_TOOL_RESULT_CHARS = 8000;

const FINAL_ANSWER_PROMPT =
  "工具调用次数已达上限。请只根据上面已经拿到的工具结果，用一两句话直接回答用户：" +
  "说明已经完成了什么、写到了哪个文件；如果没做完，说明还差什么。不要再请求工具。";

const FALLBACK_TEXT =
  "这条指令需要的步骤太多，我先停下了。已经完成的部分可以在 Vault 里看到；请拆成更小的指令再试。";

export function truncate(text: string, max: number): string {
  const s = String(text ?? "");
  if (s.length <= max) return s;
  return `${sliceSafe(s, 0, max)}\n\n…（工具结果过长，已截断，共 ${s.length} 字符）`;
}

/**
 * 把工具调用归一化成去重用的 key。
 * 参数先解析再序列化，避免 `{"a":1}` 和 `{ "a": 1 }` 被当成两次不同的调用。
 */
export function toolCallKey(name: string, rawArgs: string): string {
  let args = String(rawArgs ?? "").trim();
  if (args) {
    try {
      args = JSON.stringify(JSON.parse(args));
    } catch {
      // 参数不是合法 JSON 时保留原文，交给 executeTool 报错。
    }
  }
  return `${name}(${args})`;
}

function assistantMessage(message: any): AgentMessage {
  const calls = Array.isArray(message?.tool_calls) ? message.tool_calls : [];
  const assistant: AgentMessage = {
    role: "assistant",
    content: message?.content ?? null,
  };
  if (calls.length) assistant.tool_calls = calls;
  return assistant;
}

export async function runToolLoop(options: ToolLoopOptions): Promise<string> {
  const messages: AgentMessage[] = [
    { role: "system", content: options.systemPrompt },
    { role: "user", content: options.userText },
  ];

  const maxRounds = Math.max(1, Math.min(20, Number(options.maxRounds) || 8));
  const seen = new Map<string, number>();
  let toolCount = 0;

  for (let round = 0; round < maxRounds; round++) {
    const response = await options.chat(messages, true);
    const message = response?.choices?.[0]?.message;
    if (!message) throw new Error("模型返回为空");

    const calls = Array.isArray(message.tool_calls) ? message.tool_calls : [];
    messages.push(assistantMessage(message));

    if (!calls.length) {
      const text = String(message.content ?? "").trim();
      if (text) return text;
      // 既没有工具调用也没有文字：提醒一次再重试。
      messages.push({
        role: "system",
        content: "请直接用文字回答用户，不要返回空内容。",
      });
      continue;
    }

    for (const call of calls) {
      const name = String(call?.function?.name ?? "");
      const args = String(call?.function?.arguments ?? "{}");
      const key = toolCallKey(name, args);
      const times = seen.get(key) ?? 0;
      seen.set(key, times + 1);

      let result: string;
      if (times > 0) {
        // 相同调用重复出现：不再执行，直接提示模型，打破空转。
        result = `这个调用刚刚已经执行过，结果与上次相同（${name} ${args}）。请不要重复调用，基于已有结果继续，或直接回答用户。`;
        options.log?.(`跳过重复工具调用 ${key}`);
      } else {
        options.log?.(`调用工具 ${name} ${args}`);
        result = await options.runTool(name, args);
        toolCount++;
      }

      messages.push({
        role: "tool",
        tool_call_id: String(call?.id ?? ""),
        name,
        content: truncate(result, MAX_TOOL_RESULT_CHARS),
      });
    }
  }

  // 到达轮数上限：禁用工具，强制模型拿已有结果给一个答复。
  if (toolCount > 0) {
    messages.push({ role: "system", content: FINAL_ANSWER_PROMPT });
  }

  try {
    const final = await options.chat(messages, false);
    const text = String(final?.choices?.[0]?.message?.content ?? "").trim();
    if (text) return text;
  } catch (e) {
    options.log?.("收尾回答失败", e);
  }

  return FALLBACK_TEXT;
}
