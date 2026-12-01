/**
 * Isomorphic allowlist HTML sanitizer for Shopify merchant content (product descriptions
 * and store policies). Produces identical output in Node SSR and browser environments so
 * SSR hydration never mismatches.
 */

const ALLOWED_TAGS = new Set([
  "p",
  "br",
  "hr",
  "ul",
  "ol",
  "li",
  "strong",
  "b",
  "em",
  "i",
  "u",
  "s",
  "small",
  "sub",
  "sup",
  "span",
  "div",
  "blockquote",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "table",
  "caption",
  "thead",
  "tbody",
  "tfoot",
  "tr",
  "th",
  "td",
  "a",
  "img",
]);

const DROPPED_TAGS = new Set([
  "script",
  "style",
  "template",
  "noscript",
  "iframe",
  "frame",
  "frameset",
  "object",
  "embed",
  "applet",
  "form",
  "input",
  "button",
  "select",
  "option",
  "textarea",
  "svg",
  "math",
  "link",
  "meta",
  "base",
  "head",
  "title",
  "audio",
  "video",
  "picture",
  "source",
  "canvas",
  "dialog",
]);

const VOID_TAGS = new Set(["br", "hr", "img"]);
const SAFE_HREF = /^(?:https?:|mailto:|tel:|\/|#)/i;
const SAFE_IMAGE_SRC = /^(?:https?:)?\/\//i;
const NUMERIC = /^\d{1,4}$/;

function decodeBasicEntities(value: string): string {
  return value
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&#(\d+);/g, (_, dec) => {
      const code = Number(dec);
      return Number.isFinite(code) && code > 0 ? String.fromCodePoint(code) : "";
    })
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => {
      const code = Number.parseInt(hex, 16);
      return Number.isFinite(code) && code > 0 ? String.fromCodePoint(code) : "";
    });
}

function escapeText(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function escapeAttr(value: string): string {
  return escapeText(value).replace(/"/g, "&quot;");
}

function parseAttributes(raw: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const attrRe = /([a-zA-Z_:][-a-zA-Z0-9_:.]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  let match: RegExpExecArray | null;
  while ((match = attrRe.exec(raw)) !== null) {
    const name = match[1]!.toLowerCase();
    const rawVal = match[2] ?? match[3] ?? match[4] ?? "";
    attrs[name] = decodeBasicEntities(rawVal);
  }
  return attrs;
}

interface Frame {
  tag: string;
  outTag: string;
  attrs: string;
  content: string;
  dropped: boolean;
  unwrap: boolean;
}

/**
 * Rebuilds merchant HTML from an allowlist: formatting, lists, headings, tables,
 * http(s)/mail/tel links and http(s) images survive; scripts, styles, event handlers,
 * inline styles, classes and unknown attributes do not. Returns "" when nothing usable remains.
 */
export function sanitizeMerchantHtml(html: string): string {
  if (!html || !html.trim()) return "";

  const root: Frame = {
    tag: "#root",
    outTag: "#root",
    attrs: "",
    content: "",
    dropped: false,
    unwrap: false,
  };
  const stack: Frame[] = [root];
  let hasImage = false;
  let visibleText = "";

  const top = () => stack[stack.length - 1]!;
  const isInsideDropped = () => stack.some((f) => f.dropped);

  const tokenRe = /<!--[\s\S]*?-->|<(\/?)([a-zA-Z][a-zA-Z0-9:-]*)((?:\s+[^<>]*?)?)\s*(\/?)>/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;

  const pushText = (rawText: string) => {
    if (!rawText || isInsideDropped()) return;
    const decoded = decodeBasicEntities(rawText);
    visibleText += decoded;
    top().content += escapeText(decoded);
  };

  const closeFrame = (frame: Frame) => {
    const parent = top();
    if (frame.dropped) return;
    if (frame.unwrap) {
      parent.content += frame.content;
      return;
    }
    parent.content += `<${frame.outTag}${frame.attrs}>${frame.content}</${frame.outTag}>`;
  };

  while ((match = tokenRe.exec(html)) !== null) {
    if (match.index > lastIndex) {
      pushText(html.slice(lastIndex, match.index));
    }
    lastIndex = tokenRe.lastIndex;

    // HTML comments are match[0] starting with <!-- (match[2] is undefined)
    const rawTag = match[2];
    if (!rawTag) continue;

    const isClosing = match[1] === "/";
    const tag = rawTag.toLowerCase();
    const rawAttrs = match[3] ?? "";
    const selfClosing = match[4] === "/" || VOID_TAGS.has(tag);

    if (isClosing) {
      // Unwind back to the matching open frame if present.
      for (let i = stack.length - 1; i >= 1; i--) {
        if (stack[i]!.tag === tag) {
          while (stack.length - 1 >= i) {
            const popped = stack.pop()!;
            closeFrame(popped);
          }
          break;
        }
      }
      continue;
    }

    if (isInsideDropped()) {
      if (!selfClosing && DROPPED_TAGS.has(tag)) {
        stack.push({ tag, outTag: tag, attrs: "", content: "", dropped: true, unwrap: false });
      }
      continue;
    }

    if (DROPPED_TAGS.has(tag)) {
      if (!selfClosing) {
        stack.push({ tag, outTag: tag, attrs: "", content: "", dropped: true, unwrap: false });
      }
      continue;
    }

    if (!ALLOWED_TAGS.has(tag)) {
      if (!selfClosing) {
        stack.push({ tag, outTag: tag, attrs: "", content: "", dropped: false, unwrap: true });
      }
      continue;
    }

    const attrsMap = parseAttributes(rawAttrs);

    if (tag === "img") {
      const src = (attrsMap["src"] ?? "").trim();
      if (!SAFE_IMAGE_SRC.test(src)) continue;
      hasImage = true;
      const parts = [`src="${escapeAttr(src)}"`, `alt="${escapeAttr(attrsMap["alt"] ?? "")}"`];
      for (const attr of ["width", "height"]) {
        const v = attrsMap[attr];
        if (v && NUMERIC.test(v)) parts.push(`${attr}="${v}"`);
      }
      parts.push('loading="lazy"', 'decoding="async"');
      top().content += `<img ${parts.join(" ")}>`;
      continue;
    }

    if (tag === "br" || tag === "hr") {
      top().content += `<${tag}>`;
      continue;
    }

    let outTag = tag === "h1" ? "h2" : tag;
    let attrStr = "";
    let unwrap = false;

    if (tag === "a") {
      const href = (attrsMap["href"] ?? "").trim();
      if (!SAFE_HREF.test(href)) {
        unwrap = true;
      } else {
        const parts = [`href="${escapeAttr(href)}"`];
        if (/^(?:https?:)?\/\//i.test(href)) {
          parts.push('target="_blank"', 'rel="noopener noreferrer"');
        }
        attrStr = ` ${parts.join(" ")}`;
      }
    } else if (tag === "td" || tag === "th") {
      const parts: string[] = [];
      for (const attr of ["colspan", "rowspan"]) {
        const v = attrsMap[attr];
        if (v && NUMERIC.test(v)) parts.push(`${attr}="${v}"`);
      }
      if (parts.length) attrStr = ` ${parts.join(" ")}`;
    }

    const frame: Frame = {
      tag,
      outTag,
      attrs: attrStr,
      content: "",
      dropped: false,
      unwrap,
    };

    if (selfClosing) {
      if (!unwrap) {
        top().content += `<${outTag}${attrStr}></${outTag}>`;
      }
    } else {
      stack.push(frame);
    }
  }

  if (lastIndex < html.length) {
    pushText(html.slice(lastIndex));
  }

  while (stack.length > 1) {
    closeFrame(stack.pop()!);
  }

  if (!visibleText.trim() && !hasImage) return "";
  return root.content;
}

