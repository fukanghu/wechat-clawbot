import { App, Modal } from "obsidian";
import { FIXED_BASE_URL, ILinkClient, Session, toImageSrc } from "./ilink";
import type WeChatClawBotPlugin from "./main";

const QR_MAX_AGE_MS = 150_000;

function errMsg(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

export class LoginModal extends Modal {
  private plugin: WeChatClawBotPlugin;
  private onSuccess: (session: Session) => void;

  private imgEl!: HTMLImageElement;
  private statusEl!: HTMLElement;
  private codeWrap!: HTMLElement;
  private codeInput!: HTMLInputElement;

  private generation = 0;
  private qrcode = "";
  private pollBase = FIXED_BASE_URL;
  private verifyCode = "";
  private expired = false;

  constructor(
    app: App,
    plugin: WeChatClawBotPlugin,
    onSuccess: (session: Session) => void,
  ) {
    super(app);
    this.plugin = plugin;
    this.onSuccess = onSuccess;
  }

  async onOpen(): Promise<void> {
    this.titleEl.setText("连接微信 ClawBot");
    const { contentEl } = this;
    contentEl.empty();
    contentEl.addClass("wechat-clawbot-modal");

    this.imgEl = contentEl.createEl("img", { cls: "wechat-clawbot-qr" });
    this.imgEl.style.display = "none";

    this.statusEl = contentEl.createEl("p", {
      cls: "wechat-clawbot-status",
      text: "正在生成二维码…",
    });

    this.codeWrap = contentEl.createDiv({ cls: "wechat-clawbot-code" });
    this.codeWrap.style.display = "none";
    this.codeInput = this.codeWrap.createEl("input", {
      type: "text",
      placeholder: "请输入手机微信上显示的配对码",
    });
    const submit = this.codeWrap.createEl("button", { text: "提交" });
    submit.onclick = () => {
      this.verifyCode = this.codeInput.value.trim();
      this.codeWrap.style.display = "none";
    };

    const actions = contentEl.createDiv({ cls: "wechat-clawbot-actions" });
    const regen = actions.createEl("button", { text: "重新生成" });
    regen.onclick = () => void this.start();
    const close = actions.createEl("button", { text: "关闭" });
    close.onclick = () => this.close();

    await this.start();
  }

  private async start(): Promise<void> {
    const gen = ++this.generation;
    this.expired = false;
    this.verifyCode = "";
    this.pollBase = FIXED_BASE_URL;
    this.imgEl.style.display = "none";
    this.imgEl.removeAttribute("src");
    this.codeWrap.style.display = "none";
    this.statusEl.setText("正在生成二维码…");

    const client = new ILinkClient({ token: "", baseUrl: FIXED_BASE_URL });
    try {
      const qr = await client.getBotQrcode();
      if (gen !== this.generation) return;
      if (!qr?.qrcode) {
        this.statusEl.setText(
          `二维码获取失败：${qr?.errmsg ?? "服务端没有返回 qrcode"}`,
        );
        return;
      }
      this.qrcode = qr.qrcode;
      const src = toImageSrc(qr.qrcode_img_content);
      if (src) {
        this.imgEl.src = src;
        this.imgEl.style.display = "";
      }
      this.statusEl.setText(
        "请打开手机微信：我 → 设置 → 插件 → 微信 ClawBot → 扫一扫，扫描上方二维码",
      );
      void this.poll(gen);
    } catch (e) {
      if (gen !== this.generation) return;
      this.statusEl.setText(`二维码获取失败：${errMsg(e)}`);
    }
  }

  private async poll(gen: number): Promise<void> {
    const startedAt = Date.now();
    const client = new ILinkClient({ token: "", baseUrl: this.pollBase });

    while (gen === this.generation && !this.expired) {
      if (Date.now() - startedAt > QR_MAX_AGE_MS) {
        this.statusEl.setText("二维码已过期，请点「重新生成」");
        this.expired = true;
        return;
      }

      const st = await client.getQrcodeStatus(this.qrcode, {
        verifyCode: this.verifyCode || undefined,
        base: this.pollBase,
      });
      if (gen !== this.generation) return;

      switch (st.status) {
        case "wait":
          this.statusEl.setText("等待扫码…");
          break;

        case "scaned":
          this.statusEl.setText("已扫码，请在手机上确认");
          break;

        case "scaned_but_redirect":
          if (st.redirect_host && !/^https?:\/\//i.test(st.redirect_host)) {
            this.pollBase = `https://${st.redirect_host}`;
          } else if (st.redirect_host) {
            this.pollBase = st.redirect_host;
          }
          this.statusEl.setText("已扫码，正在切换节点…");
          break;

        case "need_verifycode":
          this.statusEl.setText("请输入手机微信上显示的配对码");
          this.codeWrap.style.display = "";
          break;

        case "verify_code_blocked":
          this.statusEl.setText("配对码错误次数过多，请重新生成二维码");
          this.expired = true;
          return;

        case "expired":
          this.statusEl.setText("二维码已过期，请点「重新生成」");
          this.expired = true;
          return;

        case "binded_redirect": {
          const existing = this.plugin.session;
          if (existing?.token) {
            this.statusEl.setText("该微信已绑定过，沿用现有登录。");
            this.onSuccess(existing);
            setTimeout(() => this.close(), 600);
          } else {
            this.statusEl.setText(
              "该微信已绑定过，但本插件没有登录凭据。请先在手机微信里解除绑定，再重新扫码。",
            );
            this.expired = true;
          }
          return;
        }

        case "confirmed": {
          if (!st.bot_token || !st.baseurl) {
            this.statusEl.setText(
              "确认成功，但服务端没有返回登录凭据，请重试。",
            );
            this.expired = true;
            return;
          }
          this.statusEl.setText("已连接！");
          this.imgEl.style.display = "none";
          this.onSuccess({
            token: st.bot_token,
            baseUrl: st.baseurl,
            botId: st.ilink_bot_id,
            userId: st.ilink_user_id,
          });
          setTimeout(() => this.close(), 600);
          return;
        }

        default:
          this.statusEl.setText(`状态：${st.status}`);
          break;
      }
    }
  }

  onClose(): void {
    this.generation++;
    this.contentEl.empty();
  }
}
