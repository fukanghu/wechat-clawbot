# WeChat ClawBot for Obsidian

在 Obsidian 桌面端内直接接入**微信 ClawBot**：手机微信发指令（文字或语音），
由你自己配置的大模型读写 Vault 里的笔记，并把结果回复到微信。

**不需要 WorkBuddy，也不需要 OpenClaw。** 插件自己实现了腾讯官方的
iLink / ClawBot 消息通道。

## 它是怎么工作的

```
手机微信 ──(ClawBot 官方通道)──▶ 插件（Obsidian 桌面端）
                                     │
                                     ├─ ilink 客户端：扫码登录 / 长轮询收消息 / 发消息
                                     ├─ Agent：OpenAI 兼容接口 + 函数调用
                                     └─ Vault API：读 / 搜 / 建 / 追加 / 覆盖笔记
```

- 通道：`ilinkai.weixin.qq.com`，纯 HTTP/JSON，长轮询（出站），**不需要公网 IP、隧道或回调地址**。
- 模型：任何 OpenAI 兼容接口（DeepSeek / 通义 / OpenAI / 本地 Ollama…）。
- 联网搜索（可选）：配置搜索 API Key 后，助手多一个 `web_search` 工具，可以查天气、新闻等实时信息。
- 数据：笔记只在本机，模型请求只带当前指令和必要上下文。

## 安装

### 方式一：下载 Release（推荐）

1. 打开本项目的 GitHub **Releases**，下载最新的
   `wechat-clawbot-<版本>.zip`（或单独下载 `manifest.json`、`main.js`、`styles.css`）。
2. 解压到：

   ```
   <你的Vault>/.obsidian/plugins/wechat-clawbot/
   ```

   目录里应当正好有 `manifest.json`、`main.js`、`styles.css` 三个文件。
3. Obsidian → 设置 → 第三方插件 → 关闭安全模式 → **重新加载** → 启用 **WeChat ClawBot**。

### 方式二：从源码构建

1. 确认 Obsidian 是**桌面版**（Windows / macOS），版本 ≥ 1.7.2。
2. 把本仓库放到 `你的Vault/.obsidian/plugins/wechat-clawbot/`，或软链过去。
3. 安装依赖并构建：

   ```bash
   npm install
   npm test        # 30 项离线测试
   npm run build   # 生成 main.js
   npm run package # 可选：生成 release/wechat-clawbot-<版本>.zip
   ```

4. 启用插件。

> 开发时用 `npm run dev`，会监听 `src/` 并自动重建 `main.js`。

## 配置

设置 → 微信 ClawBot：

| 项 | 说明 |
|---|---|
| API 地址 | 例如 `https://api.deepseek.com/v1` |
| API Key | 你的模型 Key，存在本机插件数据里 |
| 模型名称 | 例如 `deepseek-chat` |
| 系统提示词 | 助手身份与操作规则 |
| 允许的微信用户 ID | 留空=允许所有能给 bot 发消息的人；建议填自己 |
| 指令流水账 | 是否把每条指令和回复追加到日志笔记，默认开启 |
| 日志目录 | 每天一个文件，默认 `微信助手/2026-12-08.md` |
| 搜索服务 | Tavily / Serper / Brave / 博查，默认 Tavily |
| 搜索 API Key | 填了才启用联网搜索；只存本机 |
| 每次结果条数 | 默认 5，最大 10 |

## 连接微信

1. 确保手机微信版本 ≥ 8.0.70，且「我 → 设置 → 插件」里有 **微信 ClawBot** 入口。
2. 点插件设置里的「连接微信」，弹出二维码。
3. 手机微信：我 → 设置 → 插件 → 微信 ClawBot → 扫一扫，扫二维码并确认。
4. 连接成功后，在微信里给这个 bot 发消息即可。

> 入口是账号级灰度。没有 ClawBot 入口的微信账号无法使用这条通道。

## 用法示例

- 「把今天的会议要点记到 日记/2026-12-08.md」
- 「搜一下项目排期，告诉我最近改了哪些」
- 「在 读书笔记/原则.md 末尾追加：决策要可逆」
- 直接发语音，微信会先转成文字再下发。

## 联网搜索（可选）

默认关闭。在设置里选一个搜索服务并填上 API Key 后，模型会多一个 `web_search`
工具，遇到实时信息会先搜再答，并附来源链接。

支持的搜索服务和申请入口：

| 服务 | 入口 | 备注 |
|---|---|---|
| Tavily | https://tavily.com | 默认，专为 LLM 设计，有免费额度 |
| Serper | https://serper.dev | 基于 Google 结果 |
| Brave Search | https://brave.com/search/api/ | 独立索引 |
| 博查 Bocha | https://open.bochaai.com | 中文内容更友好 |

- 搜索词会发送给所选服务商；笔记内容不会自动上传，只有模型主动发起的 `query`。
- Key 存在本机插件数据里（`.obsidian/plugins/wechat-clawbot/data.json`）。
- 不填 Key 时，工具不会交给模型，行为与旧版本完全一致。
- 结果条数越多，回传给模型的上下文越长，建议保持 5 条左右。
- 示例：「北京今天天气怎么样」「搜一下这周 AI 行业新闻」。

## 指令流水账

默认开启。每处理完一条消息，会追加到**当天的日志笔记**，例如
`微信助手/2026-12-08.md`（目录可在设置里改，留空放 Vault 根目录）：

```markdown
# 微信助手日志 · 2026-12-08

## 14:03:09
- 我：把今天的会议要点记到 日记/2026-12-08.md
- 助手：已写入 日记/2026-12-08.md（218 字符）。
```

- 每天一个文件，日期由文件名承担，正文只记时间，不会越堆越长。
- 只是记录，**不参与对话上下文**，助手依然不记得上一句。
- 日志就是普通笔记，可以用 Git 管理、全文搜索、按日期回滚。
- 写日志失败不会影响回复，只在控制台报错。
- 关掉开关即可停止记录；已经写下的内容不会被删除。
- 从旧版本升级：原来的单文件 `微信助手/日志.md` 不会自动拆分，
  保留原地，可自行归档或删除；新记录会写入同目录下的日期文件。

## 重要限制

- **只支持桌面端**：插件依赖桌面 Obsidian 的运行时，手机版 Obsidian 用不了。
- **Obsidian 必须保持运行**：插件不是独立后台服务；Cmd+Q 退出后 bot 就离线了。
- **仅单聊**，不支持群聊。
- **24 小时窗口**：被动回复没问题；主动推送必须在用户发消息后 24 小时内。
- **语音依赖微信转写**：微信给了 `voice_item.text` 就用，没给只会收到 `[语音]`。
- **主动推送有频率限制**：本插件只在收到消息后回复，不主动打扰。
- **合规**：走腾讯官方 ClawBot 通道，遵守《微信 ClawBot 功能使用条款》。腾讯保留限流和终止连接的权利。

## 安全建议

- 给 Vault 做 git 或定期备份，模型误操作时可回滚。
- 在「允许的微信用户 ID」里填自己的 ID（第一次连接后从开发者控制台看
  `[clawbot] 收到消息 from_user_id=...`）。
- 默认只暴露读 / 搜 / 建 / 追加 / 覆盖，不提供删除、重命名和任意命令执行。

## 文件结构

```
.
├── manifest.json
├── main.js              # 构建产物（不入库，由 CI / npm run build 生成）
├── styles.css
├── src/
│   ├── main.ts          # 插件入口、收发循环、消息分发
│   ├── core.ts          # 纯逻辑：iLink 协议、消息解析、路径、日志格式化
│   ├── loop.ts          # agent 工具循环（纯逻辑，可离线测试）
│   ├── ilink.ts         # 把 Obsidian requestUrl 注入 core
│   ├── agent.ts         # OpenAI 兼容 function-calling agent
│   ├── tools.ts         # Vault 读写工具
│   ├── search.ts        # 可选联网搜索（Tavily / Serper / Brave / 博查）
│   ├── journal.ts       # 指令流水账写入
│   ├── settings.ts      # 设置页
│   └── login-modal.ts   # 扫码登录
├── tests/               # 离线测试（模拟 iLink 服务端）
├── scripts/             # 测试与打包脚本
├── .github/workflows/   # CI + tag 自动发 Release
├── esbuild.config.mjs
└── package.json
```

## 发布到 GitHub

`.github/workflows/` 里带了 CI 和 Release 工作流。注意：用 `gh` 的 OAuth token
推送工作流文件需要 **`workflow` scope**，否则 GitHub 会拒绝（报
`refusing to allow an OAuth App to create or update workflow`）。

先补齐权限：

```bash
gh auth refresh -s workflow
```

再推送工作流：

```bash
git add .github/workflows
git commit -m "ci: add workflows"
git push
```

之后打 tag 就会自动发版：

```bash
git tag v0.1.0
git push origin v0.1.0
```

没有 `workflow` 权限时，也可以手动发版：

```bash
npm run package
gh release create v0.1.0 \
  main.js manifest.json styles.css \
  release/wechat-clawbot-0.1.0.zip
```

## 测试覆盖

`npm test` 不启动 Obsidian，直接用 Node 跑 33 项检查：

- 协议版本编码、`X-WECHAT-UIN` 生成
- 文本/语音/图片/文件消息解析
- 二维码 base64 / URL / SVG / `<img>` 与 liteapp 链接本地生成
- 长文本切块、路径规范化与 `..` 拦截
- 登录请求的 URL / 头 / body
- 收消息回带游标和 Bearer token
- 发消息的 `to_user_id` / `context_token` / item 结构
- 限流错误 `ret=-2` 的 `throttled` 标记
- 长轮询异常按 `wait` 处理、HTTP 非 2xx 抛错
- agent 循环：工具调用、重复调用拦截、轮数上限后强制文字作答
- 流水账：按天路径、时间补零、多行指令缩进、失败记录、CRLF 规范化
- emoji 安全：截断 / 切块不劈开代理对，落单代理项会被替换
- 联网搜索结果：HTML 清洗、标题/链接/摘要/答案格式
