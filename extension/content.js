"use strict";

(() => {
  if (globalThis.chatToVaultContentReady) return;
  globalThis.chatToVaultContentReady = true;
  let running = false;
  let notice;
  let noticeTimeout;
  let selection;
  let stopPicker;

  function dismissNotice() {
    clearTimeout(noticeTimeout);
    notice?.remove();
    notice = undefined;
  }

  function show(message, { tone = "info", detail = "", openURL = "" } = {}) {
    dismissNotice();
    notice = document.createElement("aside");
    notice.id = "chat-to-vault-notice";
    notice.dataset.tone = tone;

    const copy = document.createElement("div");
    copy.className = "chat-to-vault-copy";
    copy.setAttribute("role", "status");
    copy.setAttribute("aria-atomic", "true");
    const text = document.createElement("strong");
    text.textContent = message;
    text.title = message;
    copy.append(text);
    if (detail) {
      const description = document.createElement("span");
      description.textContent = detail;
      description.title = detail;
      copy.append(description);
    }
    notice.append(copy);

    const actions = document.createElement("div");
    actions.className = "chat-to-vault-actions";

    if (openURL.startsWith("obsidian://open?")) {
      const open = document.createElement("button");
      open.type = "button";
      open.className = "chat-to-vault-open";
      open.textContent = "打开笔记";
      open.addEventListener("click", event => {
        if (event.isTrusted) location.assign(openURL);
      });
      actions.append(open);
    }

    const dismiss = document.createElement("button");
    dismiss.type = "button";
    dismiss.textContent = "×";
    dismiss.setAttribute("aria-label", "关闭提示");
    dismiss.addEventListener("click", dismissNotice);
    actions.append(dismiss);
    notice.append(actions);
    document.body.append(notice);
    noticeTimeout = setTimeout(dismissNotice, 3000);
  }

  function clearSelection() {
    selection = undefined;
    stopPicker?.();
    stopPicker = undefined;
  }

  function getSelection() {
    if (selection && (selection.page !== location.href || !selection.region.root.isConnected)) {
      clearSelection();
    }
    return selection;
  }

  async function openSelectionPopup(region) {
    selection = { id: crypto.randomUUID(), page: location.href, region };
    try {
      const result = await browser.runtime.sendMessage({ type: "open-selection-popup" });
      if (result?.ok) return;
    } catch {
      // Keep the selection so the toolbar can reopen its directory chooser.
    }
    if (getSelection()?.region === region) {
      show("已选中。打开扩展选目录");
    }
  }

  async function save(folder, region, latestOnly) {
    running = true;
    show(region ? "正在保存选中区域…" : "正在保存对话…");
    try {
      const ready = await browser.runtime.sendMessage({ type: "check-bridge" });
      if (!ready?.ok) throw new Error(ready?.error || "未能确认本地桥接状态。");

      const capture = await globalThis.ChatToVault.capture(region, latestOnly);
      const result = await browser.runtime.sendMessage({ type: "write-capture", capture, folder });
      if (!result?.ok) throw new Error(result?.error || "写入 Vault 失败。");

      const warning = capture.missing ? `，${capture.missing} 项图像未能提取` : "";
      if (region) selection = undefined;
      const scope = region ? "选中区域" : latestOnly ? "最后一轮" : `${capture.turns} 条消息`;
      show("已存入 Obsidian", { tone: "success", detail: `${scope}${warning}`, openURL: result.open_url });
    } catch (error) {
      show("导出失败", { tone: "error", detail: error.message || "请重试。" });
    } finally {
      running = false;
    }
  }

  browser.runtime.onMessage.addListener((message, sender, respond) => {
    if (sender.id && sender.id !== browser.runtime.id) return;
    if (message?.type === "capture-context") {
      const current = getSelection();
      respond({ hasConversation: !!current || globalThis.ChatToVault.hasConversation(), selectionId: current?.id });
      return;
    }
    if (message?.type === "clear-selection") {
      if (selection && selection.id === message.selectionId) {
        clearSelection();
        dismissNotice();
      }
      respond({ ok: true });
      return;
    }
    const latestOnly = message?.type === "capture-latest-to-folder";
    if (!latestOnly && message?.type !== "capture-to-folder" && message?.type !== "pick-region") return;
    if (running) {
      respond({ accepted: false, error: "正在保存，请稍候" });
      return;
    }
    if (message.type === "pick-region") {
      const pickRegion = globalThis.ChatToVault.regionPicker();
      if (!pickRegion) {
        respond({ accepted: false, error: "请先打开对话" });
        return;
      }
      clearSelection();
      dismissNotice();
      stopPicker = globalThis.ChatToVaultPicker(pickRegion, openSelectionPopup);
      respond({ accepted: true });
      return;
    }
    if (typeof message.folder !== "string") return;
    const chosen = getSelection();
    if (message.selectionId && chosen?.id !== message.selectionId) {
      respond({ accepted: false, error: "请重新选取" });
      return;
    }
    stopPicker?.();
    stopPicker = undefined;
    respond({ accepted: true });
    void save(message.folder, message.selectionId ? chosen.region : undefined, latestOnly);
  });
})();
