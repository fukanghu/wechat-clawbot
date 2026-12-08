import { App, PluginSettingTab, Setting } from "obsidian";
import type WeChatClawBotPlugin from "./main";
import { SEARCH_PROVIDERS, type SearchProvider } from "./search";

export interface Settings {
  apiBaseUrl: string;
  apiKey: string;
  model: string;
  temperature: number;
  maxToolRounds: number;
  systemPrompt: string;
  allowedUserIds: string;
  autoConnect: boolean;
  journalEnabled: boolean;
  journalFolder: string;
  searchProvider: SearchProvider;
  searchApiKey: string;
  searchMaxResults: number;
}

export const DEFAULT_SETTINGS: Settings = {
  apiBaseUrl: "https://api.deepseek.com/v1",
  apiKey: "",
  model: "deepseek-chat",
  temperature: 0.3,
  maxToolRounds: 8,
  systemPrompt: [
    "你是运行在 Obsidian 里的个人笔记助手，用户通过微信给你发指令。",
    "微信消息可能来自语音转文字，偶尔有错别字或断句问题，请结合上下文理解用户意图。",
    "",
    "规则：",
    "1. 用户让你记录、整理、查找或修改笔记时，直接调用工具完成，不要只描述步骤。",
    "2. 路径一律使用 Vault 相对路径，用正斜杠，例如 \"日记/2026-12-08.md\"。不要使用绝对路径。",
    "3. 新建笔记前，如果主题可能已经存在，先用 search_notes 查一下；能追加就不要另建重复文件。",
    "4. 改动完成后，用一两句话告诉用户：做了什么、写到哪个文件。不要长篇大论。",
    "5. 不要编造笔记内容；找不到就如实说找不到。",
    "6. 除非用户明确要求，不要清空或整篇覆盖已有笔记。",
    "7. 回复用简体中文，适合在手机微信里阅读，避免大段代码和表格。",
    "8. 同一次指令里不要重复调用相同工具、相同参数；信息已经够用就立刻回答，不要为了“更完整”反复搜索。",
    "9. 如果用户的指令确实需要很多步骤，先完成最关键的一步，再告诉用户还差什么，不要把轮数耗尽。",
  ].join("\n"),
  allowedUserIds: "",
  autoConnect: true,
  journalEnabled: true,
  journalFolder: "微信助手",
  searchProvider: "tavily",
  searchApiKey: "",
  searchMaxResults: 5,
};

export class WeChatClawBotSettingTab extends PluginSettingTab {
  plugin: WeChatClawBotPlugin;

  constructor(app: App, plugin: WeChatClawBotPlugin) {
    super(app, plugin);
    this.plugin = plugin;
  }

  display(): void {
    const { containerEl } = this;
    containerEl.empty();

    containerEl.createEl("h2", { text: "微信 ClawBot" });

    // ---- 连接状态 ----
    const card = containerEl.createDiv({ cls: "wechat-clawbot-card" });
    const statusLine = card.createDiv({ cls: "wechat-clawbot-status-line" });
    statusLine.createEl("strong", { text: "连接状态：" });
    statusLine.createSpan({ text: this.plugin.getStatusText() });

    if (this.plugin.session?.botId) {
      card.createDiv({
        cls: "wechat-clawbot-muted",
        text: `Bot ID：${this.plugin.session.botId}`,
      });
    }

    const actions = card.createDiv({ cls: "wechat-clawbot-actions" });
    const connectBtn = actions.createEl("button", { text: "连接微信" });
    connectBtn.onclick = () => this.plugin.openLogin();
    const disconnectBtn = actions.createEl("button", { text: "断开" });
    disconnectBtn.onclick = async () => {
      await this.plugin.disconnect();
      this.display();
    };

    card.createDiv({
      cls: "wechat-clawbot-muted",
      text: "提示：插件只在 Obsidian 桌面版运行时工作。请保持 Obsidian 开启，不要 Cmd+Q。",
    });

    // ---- 模型 ----
    containerEl.createEl("h3", { text: "模型（OpenAI 兼容接口）" });

    new Setting(containerEl)
      .setName("API 地址")
      .setDesc("例如 https://api.deepseek.com/v1、https://api.openai.com/v1，或本地 Ollama 的 http://127.0.0.1:11434/v1")
      .addText((text) =>
        text
          .setPlaceholder("https://api.deepseek.com/v1")
          .setValue(this.plugin.settings.apiBaseUrl)
          .onChange(async (value) => {
            this.plugin.settings.apiBaseUrl = value.trim();
            await this.plugin.saveSettings();
          }),
      );

    new Setting(containerEl)
      .setName("API Key")
      .setDesc("保存在本机插件数据里，不会上传到别处。")
      .addText((text) => {
        text.inputEl.type = "password";
        text
          .setPlaceholder("sk-…")
          .setValue(this.plugin.settings.apiKey)
          .onChange(async (value) => {
            this.plugin.settings.apiKey = value.trim();
            await this.plugin.saveSettings();
          });
      });

    new Setting(containerEl)
      .setName("模型名称")
      .setDesc("例如 deepseek-chat、gpt-4o-mini、qwen-plus")
      .addText((text) =>
        text
          .setPlaceholder("deepseek-chat")
          .setValue(this.plugin.settings.model)
          .onChange(async (value) => {
            this.plugin.settings.model = value.trim();
            await this.plugin.saveSettings();
          }),
      );

    new Setting(containerEl)
      .setName("温度")
      .setDesc("0 更稳定，1 更发散。整理笔记建议 0.2–0.4。")
      .addSlider((slider) =>
        slider
          .setLimits(0, 1, 0.1)
          .setValue(this.plugin.settings.temperature)
          .setDynamicTooltip()
          .onChange(async (value) => {
            this.plugin.settings.temperature = value;
            await this.plugin.saveSettings();
          }),
      );

    new Setting(containerEl)
      .setName("最大工具轮数")
      .setDesc("单条微信指令最多允许模型连续调用工具的次数，防止失控。默认 8，复杂任务可调到 12–16。")
      .addSlider((slider) =>
        slider
          .setLimits(1, 20, 1)
          .setValue(this.plugin.settings.maxToolRounds)
          .setDynamicTooltip()
          .onChange(async (value) => {
            this.plugin.settings.maxToolRounds = value;
            await this.plugin.saveSettings();
          }),
      );

    // ---- 联网搜索 ----
    containerEl.createEl("h3", { text: "联网搜索（可选）" });

    new Setting(containerEl)
      .setName("搜索服务")
      .setDesc("配置 API Key 后，助手会多出一个 web_search 工具，可以查天气、新闻和实时资料。")
      .addDropdown((dropdown) => {
        for (const provider of SEARCH_PROVIDERS) {
          dropdown.addOption(provider.value, provider.label);
        }
        dropdown
          .setValue(this.plugin.settings.searchProvider)
          .onChange(async (value) => {
            this.plugin.settings.searchProvider = value as SearchProvider;
            await this.plugin.saveSettings();
          });
      });

    new Setting(containerEl)
      .setName("搜索 API Key")
      .setDesc("留空表示不启用联网搜索。Key 只保存在本机插件数据里。")
      .addText((text) => {
        text.inputEl.type = "password";
        text
          .setPlaceholder("填写后启用联网搜索")
          .setValue(this.plugin.settings.searchApiKey)
          .onChange(async (value) => {
            this.plugin.settings.searchApiKey = value.trim();
            await this.plugin.saveSettings();
          });
      });

    new Setting(containerEl)
      .setName("每次结果条数")
      .setDesc("默认 5 条；条数越多，回传给模型的上下文越长。")
      .addSlider((slider) =>
        slider
          .setLimits(1, 10, 1)
          .setValue(this.plugin.settings.searchMaxResults)
          .setDynamicTooltip()
          .onChange(async (value) => {
            this.plugin.settings.searchMaxResults = value;
            await this.plugin.saveSettings();
          }),
      );

    const searchHelp = containerEl.createDiv({ cls: "wechat-clawbot-muted" });
    searchHelp.createEl("p", {
      text: "申请入口：Tavily（tavily.com）、Serper（serper.dev）、Brave Search API（brave.com/search/api）、博查（open.bochaai.com）。",
    });

    // ---- 行为 ----
    containerEl.createEl("h3", { text: "行为" });

    new Setting(containerEl)
      .setName("系统提示词")
      .setDesc("决定助手的身份、语气和操作规则。")
      .addTextArea((area) => {
        area.inputEl.rows = 10;
        area.inputEl.addClass("wechat-clawbot-prompt");
        area
          .setValue(this.plugin.settings.systemPrompt)
          .onChange(async (value) => {
            this.plugin.settings.systemPrompt = value;
            await this.plugin.saveSettings();
          });
      });

    new Setting(containerEl)
      .setName("启动时自动连接")
      .setDesc("Obsidian 启动后，如果已有登录凭据，自动开始收消息。")
      .addToggle((toggle) =>
        toggle
          .setValue(this.plugin.settings.autoConnect)
          .onChange(async (value) => {
            this.plugin.settings.autoConnect = value;
            await this.plugin.saveSettings();
          }),
      );

    // ---- 日志 ----
    containerEl.createEl("h3", { text: "指令流水账" });

    new Setting(containerEl)
      .setName("记录每条指令和回复")
      .setDesc(
        "把每条微信指令和助手回复追加到一篇笔记里，方便回溯。只做记录，不参与对话上下文。",
      )
      .addToggle((toggle) =>
        toggle
          .setValue(this.plugin.settings.journalEnabled)
          .onChange(async (value) => {
            this.plugin.settings.journalEnabled = value;
            await this.plugin.saveSettings();
          }),
      );

    new Setting(containerEl)
      .setName("日志目录")
      .setDesc(
        "每天一个文件，例如 微信助手/2026-12-08.md。留空表示放在 Vault 根目录。",
      )
      .addText((text) =>
        text
          .setPlaceholder("微信助手")
          .setValue(this.plugin.settings.journalFolder)
          .onChange(async (value) => {
            this.plugin.settings.journalFolder = value.trim();
            await this.plugin.saveSettings();
          }),
      );

    containerEl.createDiv({
      cls: "wechat-clawbot-muted",
      text: "注意：日志会以明文保存你的指令和助手回复，包括语音转写出来的内容。",
    });

    // ---- 安全 ----
    containerEl.createEl("h3", { text: "安全" });

    new Setting(containerEl)
      .setName("允许的微信用户 ID")
      .setDesc(
        "留空表示允许所有能给这个 bot 发消息的人。建议填你自己的 ilink 用户 ID（可先用空值连接，从日志里看 from_user_id）。多个用逗号分隔。",
      )
      .addText((text) =>
        text
          .setPlaceholder("例如 1234567890")
          .setValue(this.plugin.settings.allowedUserIds)
          .onChange(async (value) => {
            this.plugin.settings.allowedUserIds = value.trim();
            await this.plugin.saveSettings();
          }),
      );

    containerEl.createEl("h3", { text: "关于通道" });
    const about = containerEl.createDiv({ cls: "wechat-clawbot-muted" });
    about.createEl("p", {
      text:
        "本插件通过腾讯官方的微信 ClawBot / iLink 通道收发消息，不注入微信客户端、不读取你的聊天记录。它只是一条私密消息管道，模型回复由你配置的服务生成。",
    });
    about.createEl("p", {
      text:
        "已知限制：仅单聊、不支持群聊；回复需在用户发消息后 24 小时内送达；语音依赖微信侧转写；主动推送有频率限制。",
    });
  }
}
