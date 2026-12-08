import { Notice, Plugin } from "obsidian";
import { DEFAULT_SETTINGS, Settings, WeChatClawBotSettingTab } from "./settings";
import { ILinkClient, Session, extractInboundText, splitText } from "./ilink";
import { Agent } from "./agent";
import { LoginModal } from "./login-modal";
import { appendJournal } from "./journal";

interface PersistedData {
  settings?: Partial<Settings> & { journalPath?: string };
  settingsVersion?: number;
  session?: Session;
  cursor?: string;
}

/**
 * 2：旧版本的 maxToolRounds 默认 6 偏小，升级时抬到至少 10。
 * 3：流水账从单文件改为按天分文件，迁移旧的 journalPath。
 */
const SETTINGS_VERSION = 3;

export default class WeChatClawBotPlugin extends Plugin {
  settings: Settings = { ...DEFAULT_SETTINGS };
  session?: Session;
  cursor = "";

  private loopRunning = false;
  private loopGen = 0;
  private status = "未连接";
  private statusBarEl?: HTMLElement;
  private queue: Promise<void> = Promise.resolve();
  private unloaded = false;

  async onload(): Promise<void> {
    const data = ((await this.loadData()) ?? {}) as PersistedData;
    this.settings = Object.assign({}, DEFAULT_SETTINGS, data.settings ?? {});
    const version = Number(data.settingsVersion) || 1;
    const hadSavedSettings = Boolean(
      data.settings && Object.keys(data.settings).length > 0,
    );

    // 旧版本存下来的 6 轮上限太小，长一点的语音指令会直接撞上限。
    if (hadSavedSettings && version < 2) {
      this.settings.maxToolRounds = Math.max(
        Number(this.settings.maxToolRounds) || 0,
        10,
      );
    }

    // 旧版本按单文件记录；升级后改用该文件所在的目录，按天分文件。
    if (hadSavedSettings && version < 3) {
      const legacy = String(data.settings?.journalPath ?? "").trim();
      if (legacy) {
        const parts = legacy
          .replace(/\\/g, "/")
          .split("/")
          .map((part) => part.trim())
          .filter(Boolean);
        parts.pop(); // 去掉旧的文件名，剩下的就是目录
        this.settings.journalFolder = parts.join("/");
      }
    }

    this.session = data.session;
    this.cursor = data.cursor ?? "";
    if (version < SETTINGS_VERSION) {
      void this.persist();
    }

    this.statusBarEl = this.addStatusBarItem();
    this.statusBarEl.addClass("wechat-clawbot-statusbar");
    this.updateStatusBar();

    this.addSettingTab(new WeChatClawBotSettingTab(this.app, this));

    this.addRibbonIcon("message-square", "微信 ClawBot", () => this.openLogin());

    this.addCommand({
      id: "wechat-clawbot-connect",
      name: "连接微信 ClawBot",
      callback: () => this.openLogin(),
    });
    this.addCommand({
      id: "wechat-clawbot-disconnect",
      name: "断开微信 ClawBot",
      callback: () => void this.disconnect(),
    });
    this.addCommand({
      id: "wechat-clawbot-status",
      name: "查看微信 ClawBot 状态",
      callback: () => new Notice(this.getStatusText()),
    });

    if (this.session?.token) {
      if (this.settings.autoConnect) {
        this.startLoop();
      } else {
        this.setStatus("已登录（未自动连接）");
      }
    }
  }

  onunload(): void {
    this.unloaded = true;
    this.loopGen++;
    this.loopRunning = false;
    const session = this.session;
    if (session?.token) {
      void new ILinkClient(session).notifyStop();
    }
  }

  getStatusText(): string {
    return this.status;
  }

  private updateStatusBar(): void {
    this.statusBarEl?.setText(`ClawBot: ${this.status}`);
  }

  private setStatus(status: string): void {
    this.status = status;
    this.updateStatusBar();
  }

  async saveSettings(): Promise<void> {
    await this.persist();
  }

  private async persist(): Promise<void> {
    await this.saveData({
      settings: this.settings,
      settingsVersion: SETTINGS_VERSION,
      session: this.session,
      cursor: this.cursor,
    });
  }

  openLogin(): void {
    new LoginModal(this.app, this, (session) => {
      this.session = session;
      void this.persist();
      this.startLoop();
      new Notice("微信 ClawBot 已连接");
    }).open();
  }

  startLoop(): void {
    if (!this.session?.token) {
      new Notice("还没有登录，请先连接微信。");
      return;
    }
    this.loopGen++;
    const gen = this.loopGen;
    this.loopRunning = true;
    this.setStatus("已连接");
    void this.runLoop(gen);
  }

  private async runLoop(gen: number): Promise<void> {
    const session = this.session;
    if (!session?.token) return;

    while (this.loopRunning && gen === this.loopGen && !this.unloaded) {
      let res: any;
      try {
        res = await new ILinkClient(session).getUpdates(this.cursor);
      } catch (e) {
        if (!this.loopRunning || gen !== this.loopGen) return;
        const message = e instanceof Error ? e.message : String(e);
        if (/HTTP (401|403)\b/.test(message)) {
          console.warn("[clawbot] 登录失效：", message);
          this.setStatus("登录失效，请重新连接");
          this.loopRunning = false;
          return;
        }
        console.warn("[clawbot] getUpdates 失败，3 秒后重试：", e);
        this.setStatus("重连中…");
        await sleep(3000);
        continue;
      }

      if (!this.loopRunning || gen !== this.loopGen) return;

      const code = res?.errcode ?? res?.ret;
      if (code && code !== 0) {
        console.warn("[clawbot] getUpdates 错误：", code, res.errmsg);
        if (code === -14 || code === 401 || code === 403) {
          this.setStatus(`登录失效（${code}），请重新连接`);
          this.loopRunning = false;
          return;
        }
      }

      if (res?.get_updates_buf) {
        this.cursor = String(res.get_updates_buf);
        void this.persist();
      }

      if (this.status !== "已连接") this.setStatus("已连接");

      for (const msg of res?.msgs ?? []) {
        if (msg?.message_type !== 1) continue;
        this.enqueue(msg, session);
      }

      // 防止长轮询退化成紧循环，打爆接口和 CPU。
      await sleep(1000);
    }
  }

  private enqueue(msg: any, session: Session): void {
    this.queue = this.queue
      .then(() => this.handleInbound(msg, session))
      .catch((e) => console.error("[clawbot] handleInbound:", e));
  }

  private async handleInbound(msg: any, session: Session): Promise<void> {
    const from = String(msg?.from_user_id ?? "");
    const contextToken = String(msg?.context_token ?? "");
    const text = extractInboundText(msg);

    if (!from || !text) return;

    // 便于第一次配置白名单时从控制台抄自己的 ID。
    console.log("[clawbot] 收到消息 from_user_id=", from, "text=", text);

    if (!this.isAllowed(from)) {
      console.warn("[clawbot] 忽略未授权发送者：", from);
      return;
    }

    const client = new ILinkClient(session);
    let reply = "";
    let failure = "";

    try {
      reply = await withTimeout(
        new Agent(this.app, this.settings).run(text),
        180_000,
        "模型响应超时（180 秒），请稍后再试，或把指令拆小一点。",
      );
      await this.sendReply(client, from, contextToken, reply);
    } catch (e) {
      failure = errMsg(e);
      console.error("[clawbot] 处理失败：", e);
      try {
        await this.sendReply(
          client,
          from,
          contextToken,
          `处理失败：${failure}`,
        );
      } catch (sendErr) {
        console.error("[clawbot] 错误提示也发送失败：", sendErr);
      }
    }

    await this.writeJournal(text, reply, failure);
  }

  /** 指令流水账：只记录，不参与对话上下文。 */
  private async writeJournal(
    userText: string,
    reply: string,
    failure: string,
  ): Promise<void> {
    if (!this.settings.journalEnabled) return;
    try {
      await appendJournal(this.app, this.settings.journalFolder, {
        userText,
        reply: failure ? undefined : reply,
        error: failure || undefined,
      });
    } catch (e) {
      console.error("[clawbot] 写流水账失败：", e);
    }
  }

  private async sendReply(
    client: ILinkClient,
    to: string,
    contextToken: string,
    text: string,
  ): Promise<void> {
    const chunks = splitText(text, 1800);
    for (const chunk of chunks) {
      await client.sendText({ to, text: chunk, contextToken });
    }
  }

  private isAllowed(userId: string): boolean {
    const raw = (this.settings.allowedUserIds || "").trim();
    if (!raw) return true;
    const list = raw
      .split(/[\s,，;；]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    return list.includes(userId);
  }

  async disconnect(): Promise<void> {
    this.loopGen++;
    this.loopRunning = false;

    if (this.session?.token) {
      try {
        await new ILinkClient(this.session).notifyStop();
      } catch {
        // 忽略
      }
    }

    this.session = undefined;
    this.cursor = "";
    this.setStatus("未连接");
    await this.persist();
    new Notice("已断开微信 ClawBot");
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function errMsg(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

function withTimeout<T>(
  promise: Promise<T>,
  ms: number,
  message: string,
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(message)), ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}
