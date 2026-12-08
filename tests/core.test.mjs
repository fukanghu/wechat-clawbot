import test from "node:test";
import assert from "node:assert/strict";

import {
  buildClientVersion,
  CLIENT_VERSION_INT,
  randomWechatUin,
  extractInboundText,
  toImageSrc,
  splitText,
  normalizeVaultPath,
  clamp,
  sliceSafe,
  sanitizeText,
  sanitizeDeep,
  stripHtml,
  formatSearchResults,
  formatJournalDate,
  formatJournalTime,
  formatJournalEntry,
  journalFilePath,
  ILinkClient,
  setHttp,
  FIXED_BASE_URL,
} from "./.build/core.mjs";

import {
  runToolLoop,
  toolCallKey,
  truncate,
} from "./.build/loop.mjs";

function fakeHttp(handler) {
  const calls = [];
  setHttp(async (param) => {
    calls.push(param);
    return handler(param, calls.length);
  });
  return calls;
}

function json(obj, status = 200) {
  return { status, text: JSON.stringify(obj) };
}

test("buildClientVersion 编码为 0x00MMNNPP", () => {
  assert.equal(buildClientVersion("1.0.0"), 0x010000);
  assert.equal(buildClientVersion("2.3.4"), (2 << 16) | (3 << 8) | 4);
  assert.equal(CLIENT_VERSION_INT, 0x010000);
});

test("randomWechatUin 是十进制 uint32 的 base64", () => {
  const seen = new Set();
  for (let i = 0; i < 50; i++) {
    const v = randomWechatUin();
    assert.match(v, /^[A-Za-z0-9+/]+={0,2}$/);
    const decoded = Buffer.from(v, "base64").toString("utf8");
    assert.match(decoded, /^\d+$/);
    const n = Number(decoded);
    assert.ok(n >= 0 && n <= 0xffffffff);
    seen.add(v);
  }
  assert.ok(seen.size > 1, "防重放值不应固定");
});

test("extractInboundText 处理文本/语音/图片/文件", () => {
  assert.equal(
    extractInboundText({ item_list: [{ type: 1, text_item: { text: "你好" } }] }),
    "你好",
  );
  assert.equal(
    extractInboundText({
      item_list: [{ type: 3, voice_item: { text: "明天开会" } }],
    }),
    "[语音] 明天开会",
  );
  assert.equal(
    extractInboundText({ item_list: [{ type: 3, voice_item: {} }] }),
    "[语音]",
  );
  assert.equal(
    extractInboundText({ item_list: [{ type: 2, image_item: {} }] }),
    "[图片]",
  );
  assert.equal(
    extractInboundText({
      item_list: [{ type: 4, file_item: { file_name: "a.pdf" } }],
    }),
    "[文件] a.pdf",
  );
  assert.equal(
    extractInboundText({
      item_list: [
        { type: 1, text_item: { text: "第一行" } },
        { type: 1, text_item: { text: "第二行" } },
      ],
    }),
    "第一行\n第二行",
  );
  assert.equal(extractInboundText({ item_list: [] }), "");
  assert.equal(extractInboundText(undefined), "");
});

test("toImageSrc 兼容图片并能为链接生成二维码", () => {
  assert.equal(toImageSrc("data:image/png;base64,AAA"), "data:image/png;base64,AAA");
  assert.equal(toImageSrc("https://x.test/qr.png"), "https://x.test/qr.png");
  assert.equal(
    toImageSrc("iVBORw0KGgoAAA"),
    "data:image/png;base64,iVBORw0KGgoAAA",
  );
  assert.equal(toImageSrc("/9j/4AAQ"), "data:image/jpeg;base64,/9j/4AAQ");
  assert.equal(toImageSrc("R0lGODlh"), "data:image/gif;base64,R0lGODlh");
  assert.equal(toImageSrc("UklGRg=="), "data:image/webp;base64,UklGRg==");
  assert.equal(
    toImageSrc('<img src="https://x.test/a.png">'),
    "https://x.test/a.png",
  );
  assert.equal(
    toImageSrc("/qr.png"),
    "https://ilinkai.weixin.qq.com/qr.png",
  );
  assert.equal(toImageSrc("//cdn.test/qr.png"), "https://cdn.test/qr.png");
  assert.ok(toImageSrc("<svg></svg>").startsWith("data:image/svg+xml"));

  // ClawBot 真实返回的是 liteapp 链接，应被编码成本地二维码，而不是当图片 URL。
  const qr = toImageSrc(
    "https://liteapp.weixin.qq.com/q/7GiQu1?qrcode=abc&bot_type=3",
  );
  assert.ok(qr.startsWith("data:image/gif;base64,"), qr.slice(0, 30));
  assert.ok(qr.length > 500);

  assert.equal(toImageSrc(""), "");
});

test("splitText 按长度切块且保留换行", () => {
  assert.deepEqual(splitText("", 10), []);
  assert.deepEqual(splitText("短句", 10), ["短句"]);

  const long = "a".repeat(25);
  const chunks = splitText(long, 10);
  assert.equal(chunks.join(""), long);
  assert.ok(chunks.every((c) => c.length <= 10));

  const multi = "line1\nline2\nline3";
  const parts = splitText(multi, 8);
  assert.equal(parts.join("\n"), multi);
  assert.ok(parts.every((p) => p.length <= 8));
});

test("normalizeVaultPath 规范化并做安全校验", () => {
  assert.equal(normalizeVaultPath("日记/2026-12-08"), "日记/2026-12-08.md");
  assert.equal(normalizeVaultPath("/日记//a.md"), "日记/a.md");
  assert.equal(normalizeVaultPath("a\\b"), "a/b.md");
  assert.equal(normalizeVaultPath("x.MD"), "x.MD");
  assert.equal(normalizeVaultPath("日记/", { folder: true }), "日记");
  assert.throws(() => normalizeVaultPath(""));
  assert.throws(() => normalizeVaultPath("../secret"));
  assert.throws(() => normalizeVaultPath("a/../b"));
});

test("clamp 兜底与边界", () => {
  assert.equal(clamp(undefined, 1, 10, 5), 5);
  assert.equal(clamp("3", 1, 10, 5), 3);
  assert.equal(clamp(99, 1, 10, 5), 10);
  assert.equal(clamp(-1, 1, 10, 5), 1);
});

test("ILinkClient 登录请求：URL/头/体", async () => {
  const calls = fakeHttp(() =>
    json({ qrcode: "QR1", qrcode_img_content: "iVBORw0KGgo" }),
  );
  const client = new ILinkClient({ token: "", baseUrl: FIXED_BASE_URL });
  const res = await client.getBotQrcode(["old-token"]);

  assert.equal(res.qrcode, "QR1");
  assert.equal(calls.length, 1);
  const call = calls[0];
  assert.equal(call.method, "POST");
  assert.match(call.url, /^https:\/\/ilinkai\.weixin\.qq\.com\/ilink\/bot\/get_bot_qrcode\?bot_type=3$/);
  assert.equal(call.headers["iLink-App-Id"], "bot");
  assert.equal(call.headers["AuthorizationType"], "ilink_bot_token");
  assert.match(call.headers["X-WECHAT-UIN"], /^[A-Za-z0-9+/]+={0,2}$/);
  assert.equal(call.headers.Authorization, undefined);
  assert.deepEqual(JSON.parse(call.body), { local_token_list: ["old-token"] });
});

test("ILinkClient 收消息：回带游标与 Bearer token", async () => {
  const calls = fakeHttp(() =>
    json({ ret: 0, msgs: [], get_updates_buf: "cursor-2" }),
  );
  const client = new ILinkClient({
    token: "tok",
    baseUrl: "https://biz.example.com",
  });
  const res = await client.getUpdates("cursor-1");

  assert.equal(res.get_updates_buf, "cursor-2");
  const call = calls[0];
  assert.equal(call.url, "https://biz.example.com/ilink/bot/getupdates");
  assert.equal(call.headers.Authorization, "Bearer tok");
  const body = JSON.parse(call.body);
  assert.equal(body.get_updates_buf, "cursor-1");
  assert.equal(body.base_info.channel_version, "1.0.0");
});

test("ILinkClient 发消息：to/context_token/文本结构", async () => {
  const calls = fakeHttp(() => json({ ret: 0, message_id: "1" }));
  const client = new ILinkClient({ token: "tok", baseUrl: FIXED_BASE_URL });

  await client.sendText({
    to: "user-1",
    text: "已写入",
    contextToken: "ctx-1",
  });

  const body = JSON.parse(calls[0].body);
  assert.equal(body.msg.to_user_id, "user-1");
  assert.equal(body.msg.message_type, 2);
  assert.equal(body.msg.message_state, 2);
  assert.equal(body.msg.context_token, "ctx-1");
  assert.equal(body.msg.item_list[0].type, 1);
  assert.equal(body.msg.item_list[0].text_item.text, "已写入");
});

test("ILinkClient 发送限流错误带 throttled 标记", async () => {
  fakeHttp(() => json({ ret: -2, errmsg: "prepare failed" }));
  const client = new ILinkClient({ token: "tok", baseUrl: FIXED_BASE_URL });

  await assert.rejects(
    () => client.sendText({ to: "u", text: "x", contextToken: "c" }),
    (err) => {
      assert.equal(err.throttled, true);
      return true;
    },
  );
});

test("getQrcodeStatus 网络异常按 wait 处理，支持 base 覆盖", async () => {
  const calls = fakeHttp(() => {
    throw new Error("network down");
  });
  const client = new ILinkClient({ token: "", baseUrl: FIXED_BASE_URL });
  const st = await client.getQrcodeStatus("QR1", {
    base: "https://other.example.com",
  });

  assert.equal(st.status, "wait");
  assert.match(calls[0].url, /^https:\/\/other\.example\.com\/ilink\/bot\/get_qrcode_status\?qrcode=QR1$/);
  assert.equal(calls[0].method, "GET");
});

test("HTTP 非 2xx 会抛错", async () => {
  fakeHttp(() => ({ status: 500, text: "boom" }));
  const client = new ILinkClient({ token: "tok", baseUrl: FIXED_BASE_URL });
  await assert.rejects(() => client.getUpdates(), /HTTP 500/);
});

test("toolCallKey 归一化参数空白差异", () => {
  assert.equal(
    toolCallKey("search_notes", '{"query":"会议"}'),
    toolCallKey("search_notes", '{ "query" : "会议" }'),
  );
  assert.notEqual(
    toolCallKey("search_notes", '{"query":"会议"}'),
    toolCallKey("search_notes", '{"query":"周会"}'),
  );
  // 非法 JSON 不抛错，保留原文。
  assert.equal(toolCallKey("x", "not-json"), "x(not-json)");
});

test("truncate 保留短文本并截断长文本", () => {
  assert.equal(truncate("abc", 10), "abc");
  const long = "x".repeat(50);
  const out = truncate(long, 10);
  assert.ok(out.startsWith("xxxxxxxxxx"));
  assert.match(out, /已截断/);
  assert.match(out, /50/);
});

test("runToolLoop 执行工具并用模型文字作答", async () => {
  const sequence = [];
  let chatCount = 0;

  const result = await runToolLoop({
    systemPrompt: "sys",
    userText: "记一下",
    maxRounds: 4,
    chat: async (messages, useTools) => {
      sequence.push(useTools);
      chatCount++;
      if (chatCount === 1) {
        return {
          choices: [
            {
              message: {
                content: null,
                reasoning_content: "不该回传的字段",
                tool_calls: [
                  {
                    id: "c1",
                    type: "function",
                    function: {
                      name: "append_note",
                      arguments: '{"path":"a.md","content":"hi"}',
                    },
                  },
                ],
              },
            },
          ],
        };
      }

      const toolMsg = messages.find((m) => m.role === "tool");
      assert.ok(toolMsg, "第二轮应能看到工具结果");
      assert.equal(toolMsg.tool_call_id, "c1");
      assert.equal(toolMsg.content, "已追加到 a.md。");

      const assistant = messages.find((m) => m.role === "assistant");
      assert.equal(assistant.reasoning_content, undefined);

      return { choices: [{ message: { content: "已经记到 a.md 了。" } }] };
    },
    runTool: async (name, args) => {
      assert.equal(name, "append_note");
      assert.deepEqual(JSON.parse(args), { path: "a.md", content: "hi" });
      return "已追加到 a.md。";
    },
  });

  assert.equal(result, "已经记到 a.md 了。");
  assert.deepEqual(sequence, [true, true]);
});

test("runToolLoop 拦截重复的相同工具调用", async () => {
  let toolCalls = 0;
  let finalToolMessages = [];
  let chatCount = 0;

  const result = await runToolLoop({
    systemPrompt: "s",
    userText: "u",
    maxRounds: 3,
    chat: async (messages, useTools) => {
      if (!useTools) {
        finalToolMessages = messages.filter((m) => m.role === "tool");
        return { choices: [{ message: { content: "done" } }] };
      }
      chatCount++;
      return {
        choices: [
          {
            message: {
              content: null,
              tool_calls: [
                {
                  id: `c${chatCount}`,
                  type: "function",
                  function: {
                    name: "search_notes",
                    arguments: '{ "query" : "会议" }',
                  },
                },
              ],
            },
          },
        ],
      };
    },
    runTool: async () => {
      toolCalls++;
      return "找到 1 条";
    },
  });

  assert.equal(result, "done");
  assert.equal(toolCalls, 1, "相同调用只应执行一次");
  assert.equal(finalToolMessages.length, 3);
  assert.equal(finalToolMessages[0].content, "找到 1 条");
  assert.ok(finalToolMessages[1].content.includes("已经执行过"));
  assert.ok(finalToolMessages[2].content.includes("已经执行过"));
});

test("runToolLoop 到达轮数上限后强制文字作答", async () => {
  const flags = [];
  let chatCount = 0;

  const result = await runToolLoop({
    systemPrompt: "s",
    userText: "整理最近的笔记",
    maxRounds: 2,
    chat: async (_messages, useTools) => {
      flags.push(useTools);
      chatCount++;
      if (useTools) {
        return {
          choices: [
            {
              message: {
                content: null,
                tool_calls: [
                  {
                    id: `c${chatCount}`,
                    type: "function",
                    function: {
                      name: "list_notes",
                      arguments: `{"limit":${chatCount}}`,
                    },
                  },
                ],
              },
            },
          ],
        };
      }
      return {
        choices: [
          { message: { content: "已经完成一部分，写到 日记/a.md。" } },
        ],
      };
    },
    runTool: async () => "ok",
  });

  assert.equal(result, "已经完成一部分，写到 日记/a.md。");
  assert.deepEqual(flags, [true, true, false], "最后一次必须禁用工具");
});

test("runToolLoop 收尾也失败时给出可理解的兜底", async () => {
  const result = await runToolLoop({
    systemPrompt: "s",
    userText: "u",
    maxRounds: 1,
    chat: async (_messages, useTools) => {
      if (!useTools) return { choices: [{ message: { content: "" } }] };
      return {
        choices: [
          {
            message: {
              tool_calls: [
                {
                  id: "c",
                  type: "function",
                  function: { name: "x", arguments: "{}" },
                },
              ],
            },
          },
        ],
      };
    },
    runTool: async () => "ok",
  });

  assert.match(result, /步骤太多/);
});

test("runToolLoop 模型返回为空会抛错", async () => {
  await assert.rejects(
    () =>
      runToolLoop({
        systemPrompt: "s",
        userText: "u",
        maxRounds: 1,
        chat: async () => ({ choices: [] }),
        runTool: async () => "ok",
      }),
    /模型返回为空/,
  );
});

test("formatJournalDate/Time 输出本地日期时间并补零", () => {
  const at = new Date(2026, 11, 8, 9, 5, 3);
  assert.equal(formatJournalDate(at), "2026-12-08");
  assert.equal(formatJournalTime(at), "09:05:03");
});

test("formatJournalEntry 记录多行指令和回复", () => {
  const at = new Date(2026, 11, 8, 14, 3, 9);
  const out = formatJournalEntry({
    at,
    userText: "第一行\n第二行\n\n第四行",
    reply: "已写入。",
  });
  const lines = out.split("\n");

  assert.equal(lines[0], "## 14:03:09");
  assert.equal(lines[1], "- 我：第一行");
  assert.equal(lines[2], "  第二行");
  assert.equal(lines[3], "  ");
  assert.equal(lines[4], "  第四行");
  assert.equal(lines[5], "- 助手：已写入。");
  assert.ok(out.endsWith("\n\n"));
});

test("formatJournalEntry 失败时记录错误而不是回复", () => {
  const out = formatJournalEntry({
    at: new Date(2026, 0, 1, 0, 0, 0),
    userText: "记一下",
    error: "模型接口 500",
  });
  assert.ok(out.includes("- 结果：处理失败：模型接口 500"));
  assert.ok(!out.includes("- 助手："));
});

test("formatJournalEntry 规范化 CRLF", () => {
  const out = formatJournalEntry({
    at: new Date(2026, 0, 1, 0, 0, 0),
    userText: "a\r\nb",
  });
  assert.ok(out.includes("- 我：a\n  b"));
  assert.ok(!out.includes("\r"));
});

test("sliceSafe 不会劈开 emoji 代理对", () => {
  const s = "a😀b";
  assert.equal(sliceSafe(s, 0, 2), "a😀");
  assert.equal(sliceSafe(s, 2), "😀b");
  assert.equal(sliceSafe(s, 0, 1), "a");
  assert.equal(sliceSafe(s, 3), "b");
  assert.equal(sliceSafe("abc", 1, 2), "b");
  assert.equal(sliceSafe("abc", -5, 99), "abc");
});

test("sanitizeText 替换落单代理项但保留正常 emoji", () => {
  assert.equal(sanitizeText("a\uD83Db"), "a\ufffdb");
  assert.equal(sanitizeText("a\uDC00b"), "a\ufffdb");
  assert.equal(sanitizeText("a😀b"), "a😀b");
  assert.equal(sanitizeText("😀"), "😀");
  assert.equal(sanitizeText("普通文本"), "普通文本");
});

test("sanitizeDeep 递归清理数组和对象里的字符串", () => {
  const cleaned = sanitizeDeep({
    a: ["x\uD800", 1, { b: "\uDFFF" }],
    ok: "fine",
    nil: null,
    flag: true,
  });
  assert.deepEqual(cleaned, {
    a: ["x\ufffd", 1, { b: "\ufffd" }],
    ok: "fine",
    nil: null,
    flag: true,
  });
});

test("truncate 截在 emoji 中间时保留完整字符", () => {
  const source = "a".repeat(9) + "😀" + "b".repeat(10);
  const out = truncate(source, 10);
  assert.ok(out.includes("😀"));
  assert.ok(!/[\ud800-\udbff](?![\udc00-\udfff])/.test(out));
  assert.ok(!/(?<![\ud800-\udbff])[\udc00-\udfff]/.test(out));
});

test("splitText 切块不会劈开 emoji 且可无损拼接", () => {
  const line = "a".repeat(9) + "😀" + "b".repeat(15);
  const parts = splitText(line, 10);
  assert.equal(parts.join(""), line);
  for (const part of parts) {
    assert.ok(!/[\ud800-\udbff](?![\udc00-\udfff])/.test(part));
    assert.ok(!/(?<![\ud800-\udbff])[\udc00-\udfff]/.test(part));
  }
});

test("journalFilePath 按天生成日志笔记路径", () => {
  const at = new Date(2026, 11, 8);
  assert.equal(journalFilePath("微信助手", at), "微信助手/2026-12-08.md");
  assert.equal(journalFilePath("", at), "2026-12-08.md");
  assert.equal(
    journalFilePath(" 微信助手/子目录/ ", at),
    "微信助手/子目录/2026-12-08.md",
  );
  assert.equal(
    journalFilePath("微信助手\\子", at),
    "微信助手/子/2026-12-08.md",
  );
  assert.throws(() => journalFilePath("../坏", at));
});

test("stripHtml 去掉搜索结果里的高亮标签和实体", () => {
  assert.equal(stripHtml("<b>北京</b>&nbsp;天气 &amp; 气温"), "北京 天气 & 气温");
  assert.equal(stripHtml(undefined), "");
});

test("formatSearchResults 输出标题、链接、摘要和答案", () => {
  const text = formatSearchResults(
    "北京天气",
    [
      { title: "北京天气", url: "https://example.com/a", snippet: "多云 1℃" },
      { title: "天气预报", url: "https://example.com/b", snippet: "" },
    ],
    "今天多云",
  );
  assert.ok(text.includes("## 联网搜索结果：北京天气"));
  assert.ok(text.includes("摘要：今天多云"));
  assert.ok(text.includes("1. 北京天气"));
  assert.ok(text.includes("https://example.com/a"));
  assert.ok(text.includes("   https://example.com/b"));
});

test("formatSearchResults 没有结果时给出提示", () => {
  assert.equal(
    formatSearchResults("不存在的关键词", []),
    "没有搜到与「不存在的关键词」相关的结果。可以换个关键词再试。",
  );
});
