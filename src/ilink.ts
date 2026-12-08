/**
 * ilink.ts —— 把 Obsidian 的 requestUrl 注入 core 里的 ILinkClient。
 *
 * 其余逻辑都在 core.ts，保证可以在 Node 里离线测试。
 */

import { requestUrl } from "obsidian";
import { setHttp, HttpRequestParam } from "./core";

setHttp(async (param: HttpRequestParam) => {
  const res = await requestUrl({
    url: param.url,
    method: param.method,
    headers: param.headers,
    body: param.body,
    throw: false,
  });
  return { status: res.status, text: res.text };
});

export * from "./core";
