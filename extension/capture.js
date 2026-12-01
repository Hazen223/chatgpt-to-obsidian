"use strict";

globalThis.ChatToVault = (() => {
  const codeTick = String.fromCharCode(96);
  const assetLimit = 10 * 1024 * 1024;
  const totalLimit = 24 * 1024 * 1024;
  const mediaSelector = "img, svg, canvas, iframe";
  // ChatGPT's designed cards can be HTML/CSS rather than an SVG or canvas.
  const visualSelector = '[data-d-component="card"][data-d-has-border], [data-d-component="box"][data-d-has-border], [data-d-component="box"][data-d-direction="row"]';
  const skipSelector = [
    "script", "style", "noscript", "template", "[hidden]", "[inert]",
    "[aria-hidden='true']", "[data-testid='message-actions']", "textarea", "input", "select",
    ".sr-only", "[data-conversation-role]", "[data-message-attribution]",
    "[data-message-actions]", "[data-message-content-controls]", "[popover]"
  ].join(",");
  const roleNames = { user: "我", assistant: "ChatGPT" };
  const messageSelector = [
    "[data-message-author-role]", "li[data-message-role]", "[data-chatgpt-search-unit-key]",
    "[data-chatgpt-search-message-ids]", "[data-chatgpt-selection-message-id]"
  ].join(",");
  const turnSelector = "[data-turn='user'], [data-turn='assistant'], [data-testid^='conversation-turn-']";

  function markdownText(value) {
    return value.replace(/[\\*_~`\[\]$|!]/g, "\\$&")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;")
      .replace(/(^|\n)( {0,3})(#{1,6} |[-+] |\d+[.)] )/g,
        (_, start, spaces, marker) => {
          const index = /^\d+/.test(marker) ? marker.search(/[.)]/) : 0;
          return start + spaces + marker.slice(0, index) + "\\" + marker.slice(index);
        });
  }

  function block(text) {
    const cleaned = text.trim();
    return cleaned ? "\n\n" + cleaned + "\n\n" : "";
  }

  function fenced(source, language) {
    const ticks = source.match(/`+/g) || [];
    const fence = codeTick.repeat(Math.max(3, ...ticks.map(run => run.length + 1)));
    return fence + language + "\n" + source.replace(/\n$/, "") + "\n" + fence;
  }

  function inlineCode(source) {
    const ticks = source.match(/`+/g) || [];
    const fence = codeTick.repeat(Math.max(1, ...ticks.map(run => run.length + 1)));
    const padding = /^[ `]|[ `]$/.test(source) && /\S/.test(source) ? " " : "";
    return fence + padding + source + padding + fence;
  }

  function isMermaid(source) {
    return /^\s*(?:(?:%%[^\n]*\n)\s*)*(?:flowchart|graph|sequenceDiagram|classDiagram|stateDiagram(?:-v2)?|erDiagram|gantt|journey|gitGraph|pie|mindmap|timeline|quadrantChart|xychart(?:-beta)?|sankey(?:-beta)?|block(?:-beta)?|architecture-beta|kanban|packet-beta|radar-beta|treemap-beta|C4(?:Context|Container|Component|Dynamic|Deployment)|requirementDiagram)\b/.test(source);
  }

  function codeBlock(element) {
    const code = element.querySelector("code") || element;
    const source = code.textContent;
    const classLanguage = (code.getAttribute("class") || "").match(/\blanguage-([\w+.#-]+)/i)?.[1];
    const nearbyLanguage = element.getAttribute("data-language")
      || element.closest("[data-language]")?.getAttribute("data-language")
      || element.previousElementSibling?.textContent.trim();
    const language = /^[\w+.#-]{1,25}$/.test(classLanguage || nearbyLanguage || "")
      ? (classLanguage || nearbyLanguage).toLowerCase() : "";
    const format = (!language || language === "text" || language === "plaintext") && isMermaid(source)
      ? "mermaid" : language;
    return fenced(source, format);
  }

  function safeLink(raw) {
    if (!raw) return "";
    try {
      const url = new URL(raw, location.href);
      return ["https:", "http:", "mailto:"].includes(url.protocol)
        ? url.href.replaceAll("(", "%28").replaceAll(")", "%29") : "";
    } catch {
      return "";
    }
  }

  function renderedMedia(node) {
    if (node.ownerSVGElement || node.closest(skipSelector) ||
      node.closest("pre, code, .katex, math")) return false;
    if (getComputedStyle(node).visibility !== "visible") return false;

    const rectangle = node.getBoundingClientRect();
    if (node.matches(visualSelector)) {
      if (rectangle.width < 200 || rectangle.height < 55) return false;
      // A ChatGPT diagram card can contain an SVG <img> and a separate HTML
      // legend. Capture their shared container, not just the image.
      if (node.getAttribute("data-d-component") === "card") {
        return !!node.querySelector('img[data-d-component="svg"], svg, canvas');
      }
      if (node.hasAttribute("data-d-has-border")) return true;
      return node.querySelectorAll(":scope > [data-d-component]").length >= 2;
    }
    const diagram = !!node.closest("[data-mermaid], .mermaid")
      || /mermaid|flowchart/i.test(node.id);
    if (node.localName === "svg" && !diagram) return rectangle.width >= 96 && rectangle.height >= 55;
    if (node.localName === "iframe") return rectangle.width >= 96 && rectangle.height >= 55;
    return rectangle.width >= 20 && rectangle.height >= 20;
  }

  function imageLabel(element, fallback) {
    const label = element.getAttribute("alt") || element.getAttribute("aria-label")
      || element.getAttribute("title") || element.querySelector("title")?.textContent || fallback;
    return markdownText(label.trim().replace(/\s+/g, " ").slice(0, 160));
  }

  const svgNS = "http://www.w3.org/2000/svg";
  const htmlNS = "http://www.w3.org/1999/xhtml";
  const xlinkNS = "http://www.w3.org/1999/xlink";
  const allowedSVG = new Set(("svg g defs symbol use path rect circle ellipse line polyline polygon " +
    "text tspan textPath title desc clipPath mask marker pattern linearGradient radialGradient stop " +
    "foreignObject filter feGaussianBlur feOffset feFlood feComposite feMerge feMergeNode " +
    "feBlend feColorMatrix feDropShadow a").split(" "));
  const allowedHTML = new Set("div span p br b strong i em small sub sup code pre ul ol li".split(" "));
  const visualProperties = ("color fill fill-opacity fill-rule stroke stroke-width stroke-dasharray " +
    "stroke-dashoffset stroke-linecap stroke-linejoin stroke-miterlimit stroke-opacity opacity " +
    "font-family font-size font-weight font-style text-decoration text-anchor dominant-baseline " +
    "alignment-baseline white-space line-height letter-spacing visibility display overflow " +
    "stop-color stop-opacity flood-color flood-opacity clip-path mask filter marker-start " +
    "marker-mid marker-end background-color border-radius padding text-align " +
    "word-break overflow-wrap paint-order vector-effect").split(" ");
  const svgAttributes = new Set(("id class role x y x1 x2 y1 y2 cx cy r rx ry fx fy fr dx dy d points " +
    "width height viewBox preserveAspectRatio transform pathLength textLength lengthAdjust " +
    "startOffset orient markerUnits markerWidth markerHeight refX refY clipPathUnits maskUnits " +
    "maskContentUnits gradientUnits gradientTransform spreadMethod offset patternUnits " +
    "patternContentUnits patternTransform in in2 result mode operator values type stdDeviation " +
    "color-interpolation-filters").split(" "));

  function safeVisualValue(value) {
    return value && !/[{};<>\\]/.test(value) && !/expression\s*\(/i.test(value)
      && (!/url\s*\(/i.test(value) || /^url\(["']?#[\w:.%-]+["']?\)(?:\s+[\w#().,%\s-]+)?$/i.test(value));
  }

  function cleanSvg(root, copyComputedStyle) {
    function copy(node) {
      if (node.nodeType === Node.TEXT_NODE) return document.createTextNode(node.textContent);
      if (node.nodeType !== Node.ELEMENT_NODE) return null;
      const tag = node.localName;
      const isSvg = node.namespaceURI === svgNS && allowedSVG.has(tag);
      const isHtml = node.namespaceURI === htmlNS && allowedHTML.has(tag);
      if (!isSvg && !isHtml) return null;
      const clean = document.createElementNS(node.namespaceURI, tag);

      for (const { name, value } of node.attributes) {
        if (svgAttributes.has(name) || name.startsWith("aria-")) {
          clean.setAttribute(name, value);
        } else if ((name === "href" || name === "xlink:href") && /^#[\w:.%-]+$/.test(value)) {
          if (name === "href") clean.setAttribute(name, value);
          else clean.setAttributeNS(xlinkNS, name, value);
        } else if (visualProperties.includes(name) && safeVisualValue(value)) {
          clean.setAttribute(name, value);
        }
      }

      const computed = copyComputedStyle ? getComputedStyle(node) : null;
      for (const property of visualProperties) {
        const value = (computed?.getPropertyValue(property) || node.style?.getPropertyValue(property))?.trim();
        if (safeVisualValue(value)) clean.style.setProperty(property, value);
      }
      for (const child of node.childNodes) {
        const converted = copy(child);
        if (converted) clean.append(converted);
      }
      return clean;
    }

    const svg = copy(root);
    if (!svg || svg.localName !== "svg") throw new Error("Invalid SVG");

    if (copyComputedStyle) {
      const view = root.viewBox?.baseVal;
      const rect = root.getBoundingClientRect();
      const width = Math.max(1, view?.width || rect.width);
      const height = Math.max(1, view?.height || rect.height);
      if (!svg.hasAttribute("viewBox")) svg.setAttribute("viewBox", "0 0 " + width + " " + height);
      svg.setAttribute("width", Math.round(width));
      svg.setAttribute("height", Math.round(height));

      if (!svg.style.backgroundColor || svg.style.backgroundColor === "rgba(0, 0, 0, 0)") {
        let background = "";
        for (let ancestor = root.parentElement; ancestor; ancestor = ancestor.parentElement) {
          const color = getComputedStyle(ancestor).backgroundColor;
          if (color && color !== "rgba(0, 0, 0, 0)" && color !== "transparent") {
            background = color;
            break;
          }
        }
        svg.style.backgroundColor = background ||
          (getComputedStyle(document.documentElement).colorScheme === "dark" ? "#212121" : "#ffffff");
      }
    }

    return new Blob([new XMLSerializer().serializeToString(svg)], { type: "image/svg+xml" });
  }

  const imageTypes = new Map([
    ["image/png", "png"], ["image/jpeg", "jpg"], ["image/gif", "gif"], ["image/webp", "webp"],
    ["image/avif", "avif"], ["image/svg+xml", "svg"], ["image/bmp", "bmp"]
  ]);

  async function imageBytes(image) {
    const raw = image.currentSrc || image.getAttribute("src");
    if (!raw) throw new Error("Image source unavailable");
    const url = new URL(raw, location.href);
    const trustedImageHost = url.hostname === "chatgpt.com" ||
      ["oaiusercontent.com", "oaistatic.com", "openai.com"].some(domain =>
        url.hostname === domain || url.hostname.endsWith("." + domain));

    if ((url.protocol === "https:" && trustedImageHost) || url.protocol === "blob:" || url.protocol === "data:") {
      try {
        const response = await fetch(url.href, {
          credentials: "same-origin",
        referrerPolicy: "no-referrer",
          signal: AbortSignal.timeout(7000)
        });
        const length = Number(response.headers.get("content-length"));
        if (!response.ok || length > assetLimit) throw new Error("Image unavailable");
        const blob = await response.blob();
        if (blob.type === "image/svg+xml" && blob.size <= assetLimit) {
          const doc = new DOMParser().parseFromString(await blob.text(), "image/svg+xml");
          return cleanSvg(doc.documentElement, false);
        }
        if (imageTypes.has(blob.type) && blob.size <= assetLimit) return blob;
      } catch {
        // Safari can still export a decoded image when its canvas is origin-clean.
      }
    }

    const width = image.naturalWidth;
    const height = image.naturalHeight;
    if (!width || !height) throw new Error("Image not loaded");
    const ratio = Math.min(1, 4096 / Math.max(width, height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(width * ratio));
    canvas.height = Math.max(1, Math.round(height * ratio));
    canvas.getContext("2d").drawImage(image, 0, 0, canvas.width, canvas.height);
    return canvasBlob(canvas);
  }

  function canvasBlob(canvas) {
    return new Promise((resolve, reject) => {
      canvas.toBlob(blob => {
        if (blob?.size) resolve(blob);
        else reject(new Error("Canvas unavailable"));
      }, "image/png");
    });
  }

  async function canvasSvg(canvas) {
    const png = await canvasBlob(canvas);
    const width = canvas.width;
    const height = canvas.height;
    if (!width || !height) throw new Error("Canvas unavailable");
    const svg = document.createElementNS(svgNS, "svg");
    svg.setAttribute("viewBox", `0 0 ${width} ${height}`);
    svg.setAttribute("width", width);
    svg.setAttribute("height", height);
    const image = document.createElementNS(svgNS, "image");
    image.setAttribute("width", width);
    image.setAttribute("height", height);
    image.setAttribute("href", "data:image/png;base64," + await base64(png));
    svg.append(image);
    return new Blob([new XMLSerializer().serializeToString(svg)], { type: "image/svg+xml" });
  }

  // Freeze computed layout into a self-contained SVG. The foreignObject contains
  // only passive, allowlisted markup; no page scripts, links, or remote URLs.
  const cardTags = new Set("div span p br b strong i em small sub sup code pre ul ol li h1 h2 h3 h4 h5 h6 table thead tbody tfoot tr th td blockquote section article figure figcaption a".split(" "));
  const layoutProperties = ("display position top right bottom left box-sizing width height min-width min-height max-width max-height " +
    "margin margin-top margin-right margin-bottom margin-left padding padding-top padding-right padding-bottom padding-left " +
    "border border-top border-right border-bottom border-left border-radius box-shadow background-color " +
    "color opacity overflow overflow-x overflow-y font-family font-size font-weight font-style line-height letter-spacing " +
    "text-align text-decoration text-transform white-space word-break overflow-wrap vertical-align " +
    "flex flex-direction flex-wrap flex-grow flex-shrink flex-basis align-items align-self align-content justify-content " +
    "gap row-gap column-gap grid-template-columns grid-template-rows grid-column grid-row transform transform-origin").split(" ");

  async function cardSvg(root) {
    const rect = root.getBoundingClientRect();
    const width = Math.ceil(rect.width);
    const height = Math.ceil(rect.height);
    if (width < 1 || height < 1 || width > 10000 || height > 20000) throw new Error("Visual size unavailable");

    async function copy(node) {
      if (node.nodeType === Node.TEXT_NODE) return document.createTextNode(node.textContent);
      if (node.nodeType !== Node.ELEMENT_NODE || node.matches(skipSelector)) return null;
      const tag = node.localName;
      if (tag === "canvas") {
        const blob = await canvasBlob(node);
        const img = document.createElementNS(htmlNS, "img");
        img.setAttribute("src", "data:image/png;base64," + await base64(blob));
        img.setAttribute("width", String(node.getBoundingClientRect().width));
        img.setAttribute("height", String(node.getBoundingClientRect().height));
        return img;
      }
      if (tag === "img") {
        const blob = await imageBytes(node);
        const img = document.createElementNS(htmlNS, "img");
        img.setAttribute("src", `data:${blob.type};base64,` + await base64(blob));
        const bounds = node.getBoundingClientRect();
        img.setAttribute("width", String(bounds.width));
        img.setAttribute("height", String(bounds.height));
        return img;
      }
      if (tag === "svg") {
        const blob = await cleanSvg(node, true);
        const doc = new DOMParser().parseFromString(await blob.text(), "image/svg+xml");
        return document.importNode(doc.documentElement, true);
      }
      if (node.namespaceURI !== htmlNS || !cardTags.has(tag)) {
        if (tag === "iframe") throw new Error("Embedded view unavailable");
        return null;
      }
      const output = document.createElementNS(htmlNS, tag === "a" ? "span" : tag);
      const styles = getComputedStyle(node);
      for (const property of layoutProperties) {
        const value = styles.getPropertyValue(property).trim();
        if (safeVisualValue(value)) output.style.setProperty(property, value);
      }
      for (const child of node.childNodes) {
        const converted = await copy(child);
        if (converted) output.append(converted);
      }
      return output;
    }
    const content = await copy(root);
    if (!content) throw new Error("Visual unavailable");
    content.style.margin = "0";
    const svg = document.createElementNS(svgNS, "svg");
    svg.setAttribute("width", width);
    svg.setAttribute("height", height);
    svg.setAttribute("viewBox", `0 0 ${width} ${height}`);
    const foreign = document.createElementNS(svgNS, "foreignObject");
    foreign.setAttribute("width", "100%");
    foreign.setAttribute("height", "100%");
    foreign.append(content);
    svg.append(foreign);
    return new Blob([new XMLSerializer().serializeToString(svg)], { type: "image/svg+xml" });
  }

  async function readMedia(node) {
    if (node.matches(visualSelector)) return cardSvg(node);
    switch (node.localName) {
      case "svg": return cleanSvg(node, true);
      case "img": return imageBytes(node);
      case "canvas": return canvasSvg(node);
      default: throw new Error("Embedded view unavailable");
    }
  }

  function base64(blob) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onerror = reject;
      reader.onload = () => resolve(reader.result.split(",", 2)[1]);
      reader.readAsDataURL(blob);
    });
  }

  function renderTable(element, render) {
    const rows = Array.from(element.rows, row => Array.from(row.cells, cell =>
      render(cell).trim().replace(/\n+/g, "<br>").replace(/(?<!\\)\|/g, "\\|")));
    if (!rows.length) return "";
    const width = Math.max(...rows.map(row => row.length));
    if (!width) return "";
    const line = row => "| " + Array.from({ length: width }, (_, i) => row[i] || "").join(" | ") + " |";
    if (!element.rows[0].querySelector("th")) rows.unshift([]);
    rows.splice(1, 0, Array(width).fill("---"));
    return block(rows.map(line).join("\n"));
  }

  function renderList(element, render) {
    const ordered = element.tagName === "OL";
    let number = Number(element.getAttribute("start") || 1);
    const items = [];
    for (const item of element.children) {
      if (item.tagName !== "LI" || item.matches(skipSelector)) continue;
      const checkbox = item.querySelector(":scope > input[type='checkbox'], :scope > p > input[type='checkbox']");
      const task = checkbox ? checkbox.checked ? "[x] " : "[ ] " : "";
      if (item.hasAttribute("value")) number = item.value;
      const prefix = (ordered ? number++ + ". " : "- ") + task;
      const indent = " ".repeat(prefix.length - task.length);
      let result = "";
      for (const child of item.childNodes) {
        if (["OL", "UL"].includes(child.tagName)) result = result.trimEnd() + "\n" + render(child).trim();
        else {
          const fragment = render(child, child.tagName === "P");
          result += child.tagName === "P" && result.trim() ? "\n\n" + fragment : fragment;
        }
      }
      const text = result.trim().split("\n");
      items.push(prefix + text[0] + text.slice(1).map(line => "\n" + (line ? indent + line : "")).join(""));
    }
    return block(items.join("\n"));
  }

  function toMarkdown(root, media) {
    function render(node, wrapped = false) {
      if (node.nodeType === Node.TEXT_NODE) return markdownText(node.textContent);
      if (node.nodeType !== Node.ELEMENT_NODE) return "";
      if (media.has(node)) {
        const captured = media.get(node);
        if (captured !== null) return captured;
        // A visual snapshot can fail (for example, an isolated iframe). Keep
        // any readable child text and make the missing visual explicit.
        return block("【未提取：图表或版式】") +
          Array.from(node.childNodes, child => render(child)).join("");
      }
      if (node.matches(skipSelector) || node.matches(mediaSelector)) return "";
      const children = () => Array.from(node.childNodes, child => render(child)).join("");
      const tag = node.tagName;

      if (node.matches("[data-user-message-copy]")) {
        return block(children().replace(/(?<!\n)\n(?!\n)/g, "  \n"));
      }
      if (node.matches(".katex-display, .katex, math") || node.querySelector(":scope > math[display='block']")) {
        const latex = node.querySelector("annotation[encoding='application/x-tex']")?.textContent;
        if (latex) return node.matches(".katex-display, math[display='block'], :has(> math[display='block'])")
          ? block("$$\n" + latex + "\n$$") : "$" + latex + "$";
      }

      const mermaidSource = node.getAttribute("data-mermaid-source");
      if (mermaidSource && isMermaid(mermaidSource)) {
        return block(fenced(mermaidSource, "mermaid")) + children();
      }
      if (node.matches('[data-d-component="divider"]')) return block("---");
      if (node.matches('[data-d-component][data-d-direction="row"], [data-d-component="box"][data-d-direction="col"]')) {
        // ChatGPT lays out these components visually even when the HTML has no separating whitespace.
        const row = node.getAttribute("data-d-direction") === "row";
        const items = Array.from(node.childNodes, child => render(child, row).trim()).filter(Boolean);
        const separator = row && items.every(item => !item.includes("\n")) ? " " : "\n\n";
        return block(items.join(separator));
      }
      if (/^H[1-6]$/.test(tag)) return block("#".repeat(Number(tag[1])) + " " + children().trim());
      switch (tag) {
        case "BUTTON":
          if (node.hasAttribute("data-user-message-bubble")) return children();
          return Array.from(node.querySelectorAll(mediaSelector), child => media.get(child) || "").join("");
        case "PRE": return block(codeBlock(node));
        case "CODE": return inlineCode(node.textContent);
        case "BR": return "  \n";
        case "P": return wrapped ? children() : block(children());
        case "STRONG":
        case "B": return emphasize("**", children());
        case "EM":
        case "I": return emphasize("*", children());
        case "S":
        case "DEL": return emphasize("~~", children());
        case "A": {
          const rendered = children();
          const label = rendered.trim();
          if (node.querySelector(mediaSelector)) return rendered;
          if (label.includes("\n")) return rendered;
          const link = safeLink(node.getAttribute("href"));
          return link ? "[" + (label || markdownText(link)) + "](" + link + ")" : label;
        }
        case "BLOCKQUOTE":
          return block(children().trim().split("\n").map(line => line ? "> " + line : ">").join("\n"));
        case "HR": return block("---");
        case "OL":
        case "UL": return renderList(node, render);
        case "TABLE": return renderTable(node, render);
        case "FIGURE":
        case "FIGCAPTION":
        case "ARTICLE":
        case "SECTION": return block(children());
        case "DIV": {
          if (node.matches(".whitespace-pre-wrap, [data-message-content]") &&
            !node.querySelector("p, pre, table, ul, ol")) {
            return block(children().replace(/(?<!\n)\n(?!\n)/g, "  \n"));
          }
          return children();
        }
        default: return children();
      }
    }

    return render(root).trim().replace(/^[\t ]+$/gm, "");
  }

  function emphasize(mark, text) {
    return text.replace(/^(\s*)(\S[\s\S]*?)(\s*)$/, "$1" + mark + "$2" + mark + "$3");
  }

  function knownRole(role) {
    return role === "user" || role === "assistant" ? role : null;
  }

  function messageRole(node) {
    const explicit = knownRole(node.getAttribute("data-message-author-role"))
      || knownRole(node.getAttribute("data-message-role"));
    if (explicit) return explicit;

    const key = node.getAttribute("data-chatgpt-search-unit-key");
    const keyedRole = key?.match(/:(user|assistant)$/)?.[1];
    if (keyedRole) return keyedRole;

    if (node.hasAttribute("data-chatgpt-search-message-ids") ||
      node.hasAttribute("data-chatgpt-selection-message-id")) {
      const heading = node.previousElementSibling;
      if (heading?.matches("h4[data-conversation-role]")) {
        const role = knownRole(heading.getAttribute("data-conversation-role"));
        if (role) return role;
      }
      if (node.querySelector("[data-testid='generated-image-gallery']")) return "assistant";
    }
    return null;
  }

  function turnRole(node) {
    const explicit = knownRole(node.getAttribute("data-turn"));
    if (explicit) return explicit;

    const prompt = node.querySelector("[data-user-message-bubble], .user-message-bubble-color");
    const response = node.querySelector("[data-assistant-markdown], [data-markdown-text-style], .markdown");
    if (prompt && !response) return "user";
    if (response && !prompt) return "assistant";
    return null;
  }

  function conversationTurns() {
    const candidates = Array.from(document.querySelectorAll(messageSelector + "," + turnSelector))
      .filter(node => !node.closest(skipSelector));
    const recognized = new Map();
    const messageAncestors = new Set();

    for (const node of candidates) {
      const role = messageRole(node);
      if (!role) continue;
      recognized.set(node, role);
      for (let parent = node.parentElement; parent && !messageAncestors.has(parent); parent = parent.parentElement) {
        messageAncestors.add(parent);
      }
    }

    for (const node of candidates) {
      if (recognized.has(node) || messageAncestors.has(node) || !node.matches(turnSelector)) continue;
      const role = turnRole(node);
      if (role) recognized.set(node, role);
    }

    const turns = [];
    for (const root of candidates) {
      const role = recognized.get(root);
      if (!role) continue;
      let parent = root.parentElement;
      while (parent && !recognized.has(parent)) parent = parent.parentElement;
      if (!parent) turns.push({ role, root });
    }
    const timeline = document.querySelector("[data-app-action-timeline-scroll]");
    if (!timeline || !turns.every(({ root }) => timeline.contains(root))) return turns;

    const positioned = turns.map(turn => ({ turn, bounds: turn.root.getBoundingClientRect() }));
    if (positioned.some(({ bounds }) => !bounds.height)) return turns;
    return positioned.sort((first, second) => first.bounds.top - second.bounds.top)
      .map(({ turn }) => turn);
  }

  function regionPicker() {
    const turns = new Map(conversationTurns().map(({ root, role }) => [root, role]));
    if (!turns.size) return null;

    const group = "pre, table, figure, blockquote, ol, ul, dl, [data-mermaid-source], [data-mermaid], .mermaid, .katex-display";
    const block = "p, h1, h2, h3, h4, h5, h6, [data-user-message-copy], .whitespace-pre-wrap, .katex, math";
    const card = '[data-d-component="box"][data-d-has-border]';
    return target => {
      let fragment;
      let atomic;
      let borderedCard;
      for (let node = target; node; node = node.parentElement) {
        if (node.matches(group) && !node.closest(skipSelector)) atomic ||= node;
        if (!borderedCard && node.matches(card) && !node.closest(skipSelector)) borderedCard = node;
        if (!fragment && (node.matches(block) || (node.matches(mediaSelector) && renderedMedia(node)))
          && !node.closest(skipSelector)) fragment = node;

        const role = turns.get(node);
        if (role) {
          const root = atomic || borderedCard || fragment;
          if (root) return { role, root };
          if (!target.closest(skipSelector + ", button")) return { role, root: node };
          return null;
        }
      }
      return null;
    };
  }

  function waitForTurns() {
    const current = conversationTurns();
    if (current.length) return Promise.resolve(current);

    return new Promise(resolve => {
      function finish(turns) {
        observer.disconnect();
        clearTimeout(timer);
        resolve(turns);
      }
      const observer = new MutationObserver(() => {
        const turns = conversationTurns();
        if (turns.length) finish(turns);
      });
      const timer = setTimeout(() => finish(conversationTurns()), 2000);
      observer.observe(document.body, {
        subtree: true, childList: true, attributes: true,
        attributeFilter: ["data-message-author-role", "data-message-role", "data-turn",
          "data-chatgpt-search-unit-key", "data-chatgpt-search-message-ids",
          "data-chatgpt-selection-message-id", "hidden", "aria-hidden", "inert"]
      });
    });
  }

  function pageTitle(turns) {
    const title = document.title.trim().replace(/\s+(?:[|–—-]\s*)?ChatGPT$/i, "").trim();
    if (title && title.toLowerCase() !== "chatgpt") return title;
    const firstUser = turns.find(turn => turn.role === "user")?.root;
    const text = firstUser?.querySelector(".whitespace-pre-wrap, [data-message-content], [data-user-message-copy]")?.textContent
      || firstUser?.textContent || "";
    return text.replace(/\s+/g, " ").trim().slice(0, 85) || "ChatGPT 对话";
  }

  async function capture(selection, latestOnly = false) {
    if (selection && !selection.root.isConnected) throw new Error("所选区域已变化，请重新选择。");
    const conversation = selection ? [selection] : await waitForTurns();
    if (!conversation.length) throw new Error("未读到消息，请刷新页面。");
    // One reply can span multiple consecutive assistant blocks. A trailing prompt starts a new round.
    const turns = latestOnly && !selection
      ? conversation.slice(conversation.findLastIndex(turn => turn.role === "user"))
      : conversation;

    const assets = [];
    let missing = 0;
    let bytes = 0;
    const nodes = turns.flatMap(({ root }) => {
      const selector = mediaSelector + "," + visualSelector;
      const candidates = root.matches(selector) ? [root, ...root.querySelectorAll(selector)]
        : Array.from(root.querySelectorAll(selector));
      const visuals = candidates.filter(node => node.matches(visualSelector) && renderedMedia(node));
      return candidates.filter(node => renderedMedia(node) &&
        !visuals.some(parent => parent !== node && parent.contains(node)));
    });
    const media = new Map();
    const title = selection ? pageTitle(conversation).slice(0, 173) + "（选段）" : pageTitle(conversation).slice(0, 180);
    const created = new Date().toISOString();
    const source = location.origin + location.pathname;

    for (let index = 0; index < nodes.length; index += 4) {
      const batch = nodes.slice(index, index + 4);
      const results = await Promise.allSettled(batch.map(node => assets.length < 96 && bytes < totalLimit
        ? readMedia(node) : Promise.reject(new Error("Attachment limit"))));
      for (const [offset, result] of results.entries()) {
        const node = batch[offset];
        const isImage = node.localName === "img";
        const label = imageLabel(node, isImage ? "对话图片" : "流程图或图表");
        const blob = result.status === "fulfilled" ? result.value : null;
        if (!blob || !blob.size || blob.size > assetLimit || bytes + blob.size > totalLimit ||
          assets.length >= 96 || !imageTypes.has(blob.type)) {
          missing++;
          media.set(node, node.matches(visualSelector) ? null : block("【未提取：" + label + "】"));
          continue;
        }

        const name = (isImage ? "image-" : "diagram-") +
          String(assets.length + 1).padStart(3, "0") + "." + imageTypes.get(blob.type);
        assets.push({ name, base64: await base64(blob) });
        bytes += blob.size;
        media.set(node, block("![" + label + "](./assets/" + name + ")"));
      }
    }

    const sections = turns.map(({ role, root }) => ({ role, text: toMarkdown(root, media) }))
      .filter(({ text }) => text);
    if (!sections.length) throw new Error("未找到可导出的消息正文。");

    const markdown = "# " + markdownText(title) + "\n\n" +
      "原始对话：[ChatGPT](" + safeLink(source) + ")  \n" +
      "保存时间：" + new Intl.DateTimeFormat("zh-CN", {
        dateStyle: "medium", timeStyle: "long"
      }).format(new Date(created)) + "\n\n" +
      sections.map(({ role, text }) => "## " + roleNames[role] + "\n\n" + text).join("\n\n") +
      "\n";
    return { id: crypto.randomUUID(), title, created, markdown, assets, turns: sections.length, missing };
  }

  return { capture, regionPicker, hasConversation: () => conversationTurns().length > 0 };
})();
