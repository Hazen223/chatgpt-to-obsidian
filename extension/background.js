"use strict";

const bridgeURL = "http://127.0.0.1:17361";
const chatOrigin = "https://chatgpt.com";

async function bridgeRequest(endpoint, capture) {
  const { token } = await browser.storage.local.get("token");
  if (!/^[a-f0-9]{64}$/.test(token || "")) {
    return { ok: false, setup: true, error: "请在扩展设置里填写连接密钥。" };
  }

  const headers = { Authorization: "Bearer " + token };
  const options = {
    credentials: "omit",
    cache: "no-store",
    redirect: "error",
    headers,
    signal: AbortSignal.timeout(25000)
  };

  if (capture) {
    headers["Content-Type"] = "application/json";
    options.method = "POST";
    options.body = JSON.stringify(capture);
  }

  try {
    const response = await fetch(bridgeURL + endpoint, options);
    const result = await response.json();
    if (response.status === 401 && result?.ok === false) {
      return { ...result, setup: true };
    }
    if (!response.ok && result.ok !== false) {
      return { ok: false, error: "桥接响应异常。" };
    }
    return result;
  } catch {
    return {
      ok: false,
      error: "请启动桥接并允许扩展访问 127.0.0.1。"
    };
  }
}

function isChatPage(url) {
  try {
    return new URL(url).origin === chatOrigin;
  } catch {
    return false;
  }
}

browser.runtime.onMessage.addListener((message, sender, respond) => {
  let request;
  const isChatContent = !!sender.tab && (sender.frameId ?? 0) === 0
    && isChatPage(sender.url || sender.tab.url);
  const isSettings = sender.url === browser.runtime.getURL("options.html");
  const isPopup = sender.url === browser.runtime.getURL("popup.html");
  if (message?.type === "list-folders" && isPopup && typeof message.folder === "string") {
    request = bridgeRequest("/folders?" + new URLSearchParams({ path: message.folder }));
  } else if (message?.type === "open-selection-popup" && isChatContent) {
    request = Promise.resolve().then(async () => {
      await browser.action.openPopup({ windowId: sender.tab.windowId });
      return { ok: true };
    }).catch(() => ({ ok: false }));
  } else if (message?.type === "check-bridge" && (isChatContent || isSettings)) {
    request = bridgeRequest("/health");
  } else if (message?.type === "write-capture" && isChatContent && message.capture) {
    request = bridgeRequest("/capture", { ...message.capture, folder: message.folder });
  } else {
    return false;
  }

  request.then(respond, () => respond({ ok: false, error: "连接设置读取失败。" }));
  return true;
});
