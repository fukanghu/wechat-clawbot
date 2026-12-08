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
  ILinkClient,
  setHttp,
  FIXED_BASE_URL,
} from "./.build/core.mjs";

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
