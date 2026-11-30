"use strict";

(() => {
  let running = false;
  let closeTimer;
  let notice;
  let selection;
  let stopPicker;

  function show(message, openURL = "", persistent = false) {
    clearTimeout(closeTimer);
    notice?.remove();
    notice = document.createElement("aside");
    notice.id = "chat-to-vault-notice";
    notice.setAttribute("role", "status");
    notice.setAttribute("aria-live", "polite");

    const text = document.createElement("span");
    text.textContent = message;
    notice.append(text);

    if (openURL.startsWith("obsidian://open?")) {
      const open = document.createElement("button");
      open.type = "button";
      open.className = "chat-to-vault-open";
      open.textContent = "在 Obsidian 打开";
      open.addEventListener("click", event => {
        if (event.isTrusted) location.assign(openURL);
      });
      notice.append(open);
    }

    const dismiss = document.createElement("button");
    dismiss.type = "button";
    dismiss.textContent = "×";
    dismiss.setAttribute("aria-label", "关闭提示");
    dismiss.addEventListener("click", () => notice?.remove());
    notice.append(dismiss);
    document.body.append(notice);
    if (!persistent) closeTimer = setTimeout(() => notice?.remove(), 18000);
  }

  function getSelection() {
    if (selection && (selection.page !== location.href || !selection.region.root.isConnected)) {
      selection = undefined;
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
      show("已选中区域。点击工具栏扩展，选择保存目录。", "", true);
    }
  }

  async function save(folder, region) {
    running = true;
    show(region ? "正在保存选中区域…" : "正在保存对话…");
    try {
      const ready = await browser.runtime.sendMessage({ type: "check-bridge" });
      if (!ready?.ok) throw new Error(ready?.error || "未能确认本地桥接状态。");

      const capture = await globalThis.ChatToVault.capture(region);
      const result = await browser.runtime.sendMessage({ type: "write-capture", capture, folder });
      if (!result?.ok) throw new Error(result?.error || "写入 Vault 失败。");

      const warning = capture.missing ? `，${capture.missing} 项图像未能提取` : "";
      if (region) selection = undefined;
      const scope = region ? "选中区域" : `${capture.turns} 条消息`;
      show(`已存入 Obsidian · ${scope}${warning}`, result.open_url);
    } catch (error) {
      show(error.message || "导出失败，请重试。");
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
      if (getSelection()?.id === message.selectionId) {
        selection = undefined;
        notice?.remove();
      }
      respond({ ok: true });
      return;
    }
    if (message?.type !== "capture-to-folder" && message?.type !== "pick-region") return;
    if (running) {
      respond({ accepted: false, error: "正在保存另一篇对话，请稍后再试。" });
      return;
    }
    if (message.type === "pick-region") {
      const pickRegion = globalThis.ChatToVault.regionPicker();
      if (!pickRegion) {
        respond({ accepted: false, error: "请打开一条对话并等消息显示后再选择。" });
        return;
      }
      selection = undefined;
      notice?.remove();
      stopPicker?.();
      stopPicker = globalThis.ChatToVaultPicker(pickRegion, region => {
        stopPicker = undefined;
        void openSelectionPopup(region);
      });
      respond({ accepted: true });
      return;
    }
    if (typeof message.folder !== "string") return;
    const chosen = getSelection();
    if (message.selectionId && chosen?.id !== message.selectionId) {
      respond({ accepted: false, error: "选中的区域已变化，请重新选择。" });
      return;
    }
    stopPicker?.();
    stopPicker = undefined;
    respond({ accepted: true });
    void save(message.folder, message.selectionId ? chosen.region : undefined);
  });
})();
