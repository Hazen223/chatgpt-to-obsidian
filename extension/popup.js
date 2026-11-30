"use strict";

const DEFAULT_FOLDER = "ChatGPT";
const CHATGPT_ORIGIN = "https://chatgpt.com";
const LOADING_DELAY = 140;
const ELLIPSIS = "…";
const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });

const chooser = document.querySelector("#chooser");
const unavailable = document.querySelector("#unavailable");
const heading = document.querySelector("#heading");
const openChatGPT = document.querySelector("#open-chatgpt");
const directory = document.querySelector("#directory");
const pathLabel = document.querySelector("#path");
const pathParts = document.querySelector("#path-parts");
const pathPlaceholder = document.querySelector("#path-placeholder");
const folders = document.querySelector("#folders");
const empty = document.querySelector("#empty");
const loading = document.querySelector("#loading");
const row = document.querySelector("#folder-row");
const up = document.querySelector("#up");
const status = document.querySelector("#status");
const retry = document.querySelector("#retry");
const settings = document.querySelector("#settings");
const pick = document.querySelector("#pick");
const cancel = document.querySelector("#cancel");
const save = document.querySelector("#save");

let tabId;
let selectionId;
let currentFolder = "";
let pathNames = [];
let loaded = false;
let pending = false;
let saving = false;
let picking = false;
let activeRequest = 0;
let loadingTimer = 0;
let retryLoad = null;
let keyboardMode = true;

document.addEventListener("pointerdown", () => { keyboardMode = false; },
  { capture: true, passive: true });
document.addEventListener("keydown", () => { keyboardMode = true; }, true);

function setStatus(message = "", error = false) {
  status.textContent = message;
  status.title = message;
  status.toggleAttribute("data-error", error);
}

function stopLoadingTimer() {
  if (!loadingTimer) return;
  window.clearTimeout(loadingTimer);
  loadingTimer = 0;
}

function clearLoadFeedback() {
  stopLoadingTimer();
  loading.hidden = true;
  pathPlaceholder.hidden = true;
}

function updateControls() {
  const canSave = loaded && !pending && !saving && !picking;
  save.disabled = !canSave;
  save.title = saving ? "正在保存" : pending ? "正在读取目录" : loaded ? "" : "请先选择目录";
  save.toggleAttribute("aria-busy", saving);
  pick.disabled = saving || picking;
  cancel.disabled = saving || picking;
  up.disabled = saving || currentFolder === "";
  up.title = saving ? "正在保存" : (currentFolder ? "返回上一级" : "已在根目录");
  folders.inert = saving;
  directory.setAttribute("aria-busy", String(pending));
}

function sendToChat(message) {
  return browser.tabs.sendMessage(tabId, message, { frameId: 0 });
}

function armLoadingStatus(token) {
  stopLoadingTimer();
  loadingTimer = window.setTimeout(() => {
    loadingTimer = 0;
    if (token !== activeRequest || !pending) return;
    if (!loaded) {
      pathPlaceholder.hidden = false;
      loading.hidden = false;
      setStatus("正在读取目录…");
    } else {
      setStatus("读取中…");
    }
  }, LOADING_DELAY);
}

async function list(folder) {
  return browser.runtime.sendMessage({ type: "list-folders", folder });
}

function shortenName(name, budget, measure) {
  if (measure(name) <= budget) return name;
  const units = Array.from(graphemes.segment(name), ({ segment }) => segment);
  let low = 2;
  let high = units.length - 1;
  let display = ELLIPSIS;

  while (low <= high) {
    const count = Math.floor((low + high) / 2);
    const head = Math.ceil(count / 2);
    const tail = count - head;
    const candidate = units.slice(0, head).join("") + ELLIPSIS + units.slice(-tail).join("");
    if (measure(candidate) <= budget) {
      display = candidate;
      low = count + 1;
    } else {
      high = count - 1;
    }
  }
  return display;
}

function fitPath(names, width, measure, gap) {
  const last = names.length - 1;
  const widths = names.map((name, index) => measure(name, index === last));
  const separator = measure("/") + 2 * gap;
  if (widths.reduce((sum, value) => sum + value, last * separator) <= width) return names;

  const parent = Math.max(0, last - 1);
  const prefix = parent > 0 ? [ELLIPSIS] : [];
  const prefixWidth = prefix.length ? measure(ELLIPSIS) + separator : 0;
  const nameBudget = Math.max(0, width - prefixWidth - (last - parent) * separator);
  const currentMeasure = name => measure(name, true);
  if (last === 0) return [shortenName(names[0], nameBudget, currentMeasure)];

  let room = nameBudget - widths[parent] - widths[last];
  if (room >= 0) {
    let start = parent;
    while (start > 1 && room >= widths[start - 1] + separator) {
      start--;
      room -= widths[start] + separator;
    }
    return [...prefix, ...names.slice(start)];
  }

  const parentBudget = Math.min(widths[parent], Math.max(nameBudget / 2, nameBudget - widths[last]));
  return [...prefix,
    shortenName(names[parent], parentBudget, measure),
    shortenName(names[last], nameBudget - parentBudget, currentMeasure)];
}

const pathMeasure = document.createElement("canvas").getContext("2d");
function renderPathParts() {
  if (!pathNames.length) return;
  const style = getComputedStyle(pathParts);
  const regular = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
  const emphasized = `${style.getPropertyValue("--path-current-weight").trim()} ${style.fontSize} ${style.fontFamily}`;
  const pathStyle = getComputedStyle(pathLabel);
  const padding = parseFloat(pathStyle.paddingLeft) + parseFloat(pathStyle.paddingRight);
  const width = pathLabel.getBoundingClientRect().width - padding;
  const names = fitPath(pathNames, width, (name, current = false) => {
    pathMeasure.font = current ? emphasized : regular;
    return pathMeasure.measureText(name).width;
  }, parseFloat(style.columnGap));
  const contents = document.createDocumentFragment();
  names.forEach((name, index) => {
    if (index) {
      const slash = document.createElement("span");
      slash.className = "path-sep";
      slash.textContent = "/";
      contents.append(slash);
    }
    const part = document.createElement("bdi");
    part.className = index === names.length - 1 ? "path-current" : "path-ancestor";
    part.textContent = name;
    contents.append(part);
  });
  pathParts.replaceChildren(contents);
}

new ResizeObserver(renderPathParts).observe(pathLabel);

function renderPath(vault, folder) {
  pathNames = folder ? [vault, ...folder.split("/")] : [vault];
  const fullPath = pathNames.join(" / ");
  pathLabel.title = fullPath;
  pathLabel.setAttribute("aria-label", "当前路径：" + fullPath);
  renderPathParts();
}

function findFolderButton(name) {
  for (const button of folders.querySelectorAll("button.folder")) {
    if (button.dataset.name === name) return button;
  }
  return null;
}

function applyFocus(target) {
  if (!target || target.kind === "none") return;

  let node = null;
  if (target.kind === "name") node = findFolderButton(target.name);
  if (!node && target.kind !== "list") node = folders.querySelector("button.folder");
  if (!node && target.kind === "list" && !folders.hidden) node = folders;
  if (!node) node = currentFolder ? up : pathLabel;

  node.focus({ preventScroll: true });
  if (node.classList.contains("folder")) {
    node.scrollIntoView({ block: "nearest", inline: "nearest" });
  }
}

function render(folder, result) {
  currentFolder = folder;
  loaded = true;

  renderPath(result.vault, folder);
  clearLoadFeedback();

  const fragment = document.createDocumentFragment();
  for (const name of result.folders) {
    const item = row.content.cloneNode(true);
    const button = item.querySelector("button");
    button.dataset.name = name;
    button.title = name;
    item.querySelector(".folder__name").textContent = name;
    fragment.append(item);
  }

  folders.replaceChildren(fragment);
  folders.hidden = result.folders.length === 0;
  empty.hidden = result.folders.length !== 0;
  folders.setAttribute("aria-label", folder ? "子目录：" + folder : "子目录：" + result.vault);
  folders.scrollTop = 0;
}

async function navigate(folder, options = {}) {
  const restore = options.restore === true;
  const focus = options.focus || { kind: "none" };
  const token = ++activeRequest;
  pending = true;

  const focusAtStart = document.activeElement;
  const focusWasRetry = focusAtStart === retry;

  clearLoadFeedback();
  setStatus("");
  retry.hidden = true;
  settings.hidden = true;
  retryLoad = (nextOptions = {}) => navigate(folder, { ...options, ...nextOptions });
  updateControls();
  armLoadingStatus(token);

  let target = folder;
  let result = null;
  let failed = false;

  try {
    result = await list(target);
    if (token !== activeRequest) return;

    if (restore && result?.code === "invalid-folder" && target !== "") {
      if (target !== DEFAULT_FOLDER) {
        target = DEFAULT_FOLDER;
        result = await list(target);
        if (token !== activeRequest) return;
      }
      if (result?.code === "invalid-folder") {
        target = "";
        result = await list(target);
        if (token !== activeRequest) return;
      }
    }
  } catch {
    if (token !== activeRequest) return;
    failed = true;
  }

  if (token !== activeRequest) return;

  pending = false;
  clearLoadFeedback();

  if (!failed && result?.ok && Array.isArray(result.folders)) {
    const shouldFocus = focus.kind !== "none" &&
      (document.activeElement === focusAtStart ||
        (focusWasRetry && document.activeElement === document.body));

    render(target, result);
    if (target !== folder) {
      setStatus(target === ""
        ? "上次的目录不可用，已回到根目录。"
        : "上次的目录不可用，已回到 " + DEFAULT_FOLDER + "。");
    } else {
      setStatus("");
    }
    updateControls();
    if (shouldFocus) applyFocus(focus);
    return;
  }

  const needsSettings = !failed && !!result?.setup;
  setStatus(failed ? "无法读取保存目录。" : (result?.error || "无法读取保存目录。"), true);
  retry.hidden = needsSettings;
  settings.hidden = !needsSettings;
  updateControls();

  if (focusAtStart === retry || focusAtStart === document.body) {
    const recovery = needsSettings ? settings : retry;
    if (!recovery.hidden) recovery.focus({ preventScroll: true });
  }
}

folders.addEventListener("click", (event) => {
  const target = event.target instanceof Element
    ? event.target.closest("button.folder")
    : null;
  if (!target || saving) return;

  const name = target.dataset.name;
  if (!name) return;

  const folder = currentFolder ? currentFolder + "/" + name : name;
  const viaKeyboard = event.detail === 0 || keyboardMode;
  void navigate(folder, {
    focus: viaKeyboard ? { kind: "first" } : { kind: "list" }
  });
});

up.addEventListener("click", (event) => {
  if (saving || !currentFolder) return;

  const parts = currentFolder.split("/");
  const exited = parts.pop();
  const parent = parts.join("/");
  const viaKeyboard = event.detail === 0 || keyboardMode;

  void navigate(parent, {
    focus: viaKeyboard ? { kind: "name", name: exited } : { kind: "none" }
  });
});

retry.addEventListener("click", (event) => {
  if (!retryLoad || pending || saving) return;

  const run = retryLoad;
  retryLoad = null;
  const viaKeyboard = event.detail === 0 || keyboardMode;
  void run({ focus: viaKeyboard ? { kind: "first" } : { kind: "list" } });
});

settings.addEventListener("click", () => {
  void browser.runtime.openOptionsPage();
});

openChatGPT.addEventListener("click", async event => {
  event.preventDefault();
  await browser.tabs.create({ url: openChatGPT.href });
  window.close();
});

cancel.addEventListener("click", async () => {
  if (selectionId) {
    await sendToChat({ type: "clear-selection", selectionId }).catch(() => {});
  }
  window.close();
});

pick.addEventListener("click", async () => {
  if (saving || picking) return;
  picking = true;
  updateControls();
  try {
    const reply = await sendToChat({ type: "pick-region" });
    if (!reply?.accepted) {
      setStatus(reply?.error || "请刷新 ChatGPT 页面后再选择。", true);
      return;
    }
    window.close();
  } catch {
    setStatus("请允许扩展访问 chatgpt.com，然后刷新页面。", true);
  } finally {
    picking = false;
    updateControls();
  }
});

save.addEventListener("click", async () => {
  if (!loaded || pending || saving || picking) return;

  const returnFocus = document.activeElement === save;
  saving = true;
  setStatus("正在保存…");
  retry.hidden = true;
  settings.hidden = true;
  updateControls();

  try {
    await browser.storage.local.set({ lastFolder: currentFolder });
    const reply = await sendToChat({
      type: "capture-to-folder",
      folder: currentFolder,
      selectionId
    });

    if (!reply?.accepted) {
      setStatus(reply?.error || "请刷新 ChatGPT 页面后重试。", true);
      return;
    }

    window.close();
  } catch {
    setStatus("无法连接 ChatGPT，请刷新页面后重试。", true);
  } finally {
    saving = false;
    updateControls();
    if (returnFocus) save.focus({ preventScroll: true });
  }
});

async function openChooser() {
  let context;
  try {
    const [tab] = await browser.tabs.query({ active: true, currentWindow: true });
    if (tab?.url && new URL(tab.url).origin === CHATGPT_ORIGIN) {
      tabId = tab.id;
      context = await sendToChat({ type: "capture-context" });
    }
  } catch {
    // A freshly reloaded extension may not be attached to an already-open tab.
  }

  if (tabId === undefined || context?.hasConversation === false) {
    document.documentElement.dataset.view = "empty";
    chooser.hidden = true;
    unavailable.hidden = false;
    return;
  }

  selectionId = context?.selectionId;
  if (selectionId) {
    heading.textContent = "保存选中区域";
    pick.textContent = "重新选取";
  }
  updateControls();
  const { lastFolder } = await browser.storage.local.get("lastFolder").catch(() => ({}));
  await navigate(typeof lastFolder === "string" ? lastFolder : DEFAULT_FOLDER, { restore: true });
}

void openChooser();
