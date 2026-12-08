import { App, requestUrl } from "obsidian";
import { Settings } from "./settings";
import { toolsFor, executeTool } from "./tools";
import { AgentMessage, runToolLoop } from "./loop";
import { sanitizeDeep } from "./core";

/**
 * 一个极简的 function-calling agent：
 * 用户消息 → 模型 → 工具调用 → 工具结果 → 模型 → … → 最终文字。
 *
 * 循环本身在 loop.ts（纯逻辑、可离线测试），这里只负责接 Obsidian 和模型 HTTP。
 */
export class Agent {
  constructor(private app: App, private settings: Settings) {}

  async run(userText: string): Promise<string> {
    return runToolLoop({
      systemPrompt: this.systemPrompt(),
      userText,
      maxRounds: this.settings.maxToolRounds,
      chat: (messages, useTools) => this.chat(messages, useTools),
      runTool: (name, args) =>
        executeTool(this.app, name, args, this.settings),
      log: (message, detail) => {
        if (detail === undefined) console.log(`[clawbot] ${message}`);
        else console.log(`[clawbot] ${message}`, detail);
      },
    });
  }

  /** 配置了联网搜索时，给系统提示词补一段能力说明。 */
  private systemPrompt(): string {
    const base = this.settings.systemPrompt;
    if (!String(this.settings.searchApiKey ?? "").trim()) return base;
    return (
      `${base}\n\n` +
      "补充能力：你可以调用 web_search 联网搜索实时信息（天气、新闻、汇率、赛事等）。" +
      "遇到需要最新信息的问题，先搜索再回答，并在回复末尾附上来源链接；" +
      "不要凭空编造搜索结果。与笔记相关的事情仍然优先使用 Vault 工具。"
    );
  }

  private async chat(
    messages: AgentMessage[],
    useTools: boolean,
  ): Promise<any> {
    if (!this.settings.apiKey) {
      throw new Error("还没配置模型 API Key，请到插件设置里填写。");
    }

    const base = this.settings.apiBaseUrl.replace(/\/+$/, "");
    const url = /\/chat\/completions$/.test(base)
      ? base
      : `${base}/chat/completions`;

    const body: Record<string, unknown> = {
      model: this.settings.model,
      messages,
      temperature: this.settings.temperature,
    };
    if (useTools) {
      body.tools = toolsFor(this.settings);
      body.tool_choice = "auto";
    } else {
      // 收尾时禁用工具，确保模型只能给文字答复。
      body.tool_choice = "none";
    }

    const res = await requestUrl({
      url,
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${this.settings.apiKey}`,
      },
      body: JSON.stringify(sanitizeDeep(body)),
      throw: false,
    });

    if (res.status < 200 || res.status >= 300) {
      throw new Error(`模型接口 ${res.status}: ${res.text.slice(0, 300)}`);
    }

    return res.json;
  }
}
