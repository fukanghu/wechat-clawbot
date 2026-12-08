import { App, requestUrl } from "obsidian";
import { Settings } from "./settings";
import { TOOLS, executeTool } from "./tools";

interface ChatMessage {
  role: "system" | "user" | "assistant" | "tool";
  content?: string | null;
  tool_calls?: any[];
  tool_call_id?: string;
  name?: string;
}

/**
 * 一个极简的 function-calling agent：
 * 用户消息 → 模型 → 工具调用 → 工具结果 → 模型 → … → 最终文字。
 */
export class Agent {
  constructor(private app: App, private settings: Settings) {}

  async run(userText: string): Promise<string> {
    const messages: ChatMessage[] = [
      { role: "system", content: this.settings.systemPrompt },
      { role: "user", content: userText },
    ];

    const maxRounds = Math.max(
      1,
      Math.min(12, Number(this.settings.maxToolRounds) || 6),
    );

    for (let round = 0; round < maxRounds; round++) {
      const response = await this.chat(messages);
      const message = response?.choices?.[0]?.message;
      if (!message) throw new Error("模型返回为空");

      const calls = message.tool_calls;

      // 只回传必要字段，避免把 reasoning_content 等厂商私有字段再发回去。
      const assistant: ChatMessage = {
        role: "assistant",
        content: message.content ?? null,
      };
      if (Array.isArray(calls) && calls.length > 0) {
        assistant.tool_calls = calls;
      }
      messages.push(assistant);

      if (Array.isArray(calls) && calls.length > 0) {
        for (const call of calls) {
          const name = call?.function?.name ?? "";
          const args = call?.function?.arguments ?? "{}";
          const result = await executeTool(this.app, name, args);
          messages.push({
            role: "tool",
            tool_call_id: call.id,
            name,
            content: result,
          });
        }
        continue;
      }

      const text = String(message.content ?? "").trim();
      return text || "（模型没有返回文字）";
    }

    return "这条指令需要的步骤太多，我先停下了。请拆成更小的指令再试。";
  }

  private async chat(messages: ChatMessage[]): Promise<any> {
    if (!this.settings.apiKey) {
      throw new Error("还没配置模型 API Key，请到插件设置里填写。");
    }

    const base = this.settings.apiBaseUrl.replace(/\/+$/, "");
    const url = /\/chat\/completions$/.test(base)
      ? base
      : `${base}/chat/completions`;

    const res = await requestUrl({
      url,
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${this.settings.apiKey}`,
      },
      body: JSON.stringify({
        model: this.settings.model,
        messages,
        tools: TOOLS,
        tool_choice: "auto",
        temperature: this.settings.temperature,
      }),
      throw: false,
    });

    if (res.status < 200 || res.status >= 300) {
      throw new Error(`模型接口 ${res.status}: ${res.text.slice(0, 300)}`);
    }

    return res.json;
  }
}
