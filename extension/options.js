"use strict";

const form = document.querySelector("#settings");
const input = document.querySelector("#token");
const status = document.querySelector("#status");
const submit = form.querySelector("button");

browser.storage.local.get("token").then(({ token }) => {
  if (token && !input.value) input.value = token;
});

form.addEventListener("submit", async event => {
  event.preventDefault();
  submit.disabled = true;
  status.textContent = "正在测试连接…";
  try {
    await browser.storage.local.set({ token: input.value.trim().toLowerCase() });
    const result = await browser.runtime.sendMessage({ type: "check-bridge" });
    status.textContent = result?.ok
      ? `已连接到 Vault「${result.vault}」。`
      : result?.error || "未能确认连接。";
  } catch {
    status.textContent = "扩展无法测试连接。";
  } finally {
    submit.disabled = false;
  }
});
