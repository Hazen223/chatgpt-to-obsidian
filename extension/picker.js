"use strict";

globalThis.ChatToVaultPicker = (pickRegion, onPick) => {
  const page = location.href;
  const highlight = document.createElement("div");
  highlight.id = "chat-to-vault-highlight";
  highlight.setAttribute("aria-hidden", "true");
  highlight.hidden = true;

  const hint = document.createElement("div");
  hint.id = "chat-to-vault-picker-hint";
  hint.setAttribute("role", "status");
  hint.textContent = "点击要保存的区域，按 Esc 退出";

  const events = new AbortController();
  const listen = (name, handler) => window.addEventListener(name, handler, {
    capture: true, signal: events.signal
  });
  let pointer;
  let frame = 0;

  function findRegion(x, y) {
    if (location.href !== page) {
      stop();
      return null;
    }
    const target = document.elementFromPoint(x, y);
    if (!target) return null;
    const region = pickRegion(target);
    if (!region) return null;
    // While picking, clicks pass through embedded frames to the conversation.
    // Their visible bounds still count as a selectable diagram.
    if (!region.root.matches("pre, table, figure")) {
      const embedded = region.root.querySelectorAll("iframe");
      for (const iframe of embedded) {
        if (!pickRegion(iframe)) continue;
        const bounds = iframe.getBoundingClientRect();
        if (x >= bounds.left && x < bounds.right && y >= bounds.top && y < bounds.bottom) {
          return { role: region.role, root: iframe };
        }
      }
    }
    return region;
  }

  function paint() {
    frame = 0;
    const region = pointer && findRegion(...pointer);
    if (!region) {
      highlight.hidden = true;
      return;
    }
    const bounds = region.root.getBoundingClientRect();
    const left = Math.max(0, bounds.left);
    const top = Math.max(0, bounds.top);
    const width = Math.min(innerWidth, bounds.right) - left;
    const height = Math.min(innerHeight, bounds.bottom) - top;
    highlight.hidden = width <= 0 || height <= 0;
    if (highlight.hidden) return;
    highlight.style.transform = `translate(${left}px, ${top}px)`;
    highlight.style.width = width + "px";
    highlight.style.height = height + "px";
  }

  function schedule() {
    if (!frame) frame = requestAnimationFrame(paint);
  }

  function stop() {
    events.abort();
    if (frame) cancelAnimationFrame(frame);
    document.documentElement.classList.remove("chat-to-vault-picking");
    highlight.remove();
    hint.remove();
  }

  listen("pointermove", event => {
    if (!event.isTrusted) return;
    pointer = [event.clientX, event.clientY];
    schedule();
  });
  listen("pointerout", event => {
    if (event.relatedTarget) return;
    pointer = null;
    schedule();
  });
  listen("scroll", schedule);
  listen("resize", schedule);
  listen("pagehide", stop);
  listen("pointerdown", event => {
    if (!event.isTrusted || event.button !== 0) return;
    event.preventDefault();
    event.stopImmediatePropagation();
  });
  listen("click", event => {
    if (!event.isTrusted || event.detail === 0 || event.button !== 0) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    const region = findRegion(event.clientX, event.clientY);
    if (!region) return;
    stop();
    onPick(region);
  });
  listen("keydown", event => {
    if (event.key !== "Escape") return;
    event.preventDefault();
    event.stopImmediatePropagation();
    stop();
  });

  document.documentElement.classList.add("chat-to-vault-picking");
  document.body.append(highlight, hint);
  return stop;
};
