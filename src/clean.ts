/**
 * A card body is HTML that agents write. The page keeps its words, drawings,
 * pictures and form controls, and drops whatever could run or load outside.
 * An HTTPS anchor can leave the page only through an explicit tap.
 * The page's Content-Security-Policy is the second wall behind this one.
 */
import createDOMPurify from "dompurify";
import { JSDOM } from "jsdom";

const { window } = new JSDOM("");
const purify = createDOMPurify(window);

const PICTURE = /^app-frame:\/\/images\/([A-Za-z0-9_-]+\.(?:png|jpe?g|webp|gif))$/;
const HTML = "http://www.w3.org/1999/xhtml";
function httpsLink(value: string): boolean {
  if (!/^https:\/\//i.test(value)) return false;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password;
  } catch { return false; }
}

/** Only a reference inside the same body survives in a style or an SVG paint. */
function reachesOut(value: string): boolean {
  return /\\|@import|expression\s*\(|image-set\s*\(|url\s*\(\s*(?!['"]?#)/i.test(value);
}

function specificity(selector: string): number {
  const count = (part: RegExp) => selector.match(part)?.length ?? 0;
  return count(/#[\w-]+/g) * 10_000 + count(/\.[\w-]+|\[[^\]]*\]|(?<!:):(?!:)[\w-]+/g) * 100 + count(/(?<![^\s>+~])[a-z][\w-]*/gi);
}

/**
 * The Mac draws a body in its own frame, so the <style> in one drawing paints every drawing there.
 * This page has no frame and a kept <style> would restyle the page, so the rules move onto the shapes.
 * At-rules are left behind: a style attribute cannot hold them.
 */
function inlineDrawingStyles(html: string): string {
  if (!/<style/i.test(html)) return html;
  const body = new window.DOMParser().parseFromString(html, "text/html").body;
  const rules = [...body.querySelectorAll("svg style")]
    .flatMap((block) => {
      const css = block.textContent.replace(/\/\*[\s\S]*?\*\//g, "").replace(/@[^{};]*(?:;|\{(?:[^{}]|\{[^{}]*\})*\})/g, "");
      return [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)];
    })
    .flatMap(([, selectors, block]) => {
      const declarations = block!.trim().replace(/;+$/, "");
      // One outside reference would cost the shape its whole style attribute.
      if (!declarations || reachesOut(declarations)) return [];
      return selectors!.split(/,(?![^()]*\))/).map((selector) => ({ selector: selector.trim(), declarations }));
    })
    // Stable, so equal selectors keep their source order and the later declaration wins.
    .toSorted((a, b) => specificity(a.selector) - specificity(b.selector));
  const styles = new Map<Element, string[]>();
  for (const { selector, declarations } of rules) {
    let matched: Element[];
    try {
      matched = [...body.querySelectorAll(selector)];
    } catch {
      continue; // A browser skips a selector it cannot read, too.
    }
    for (const element of matched)
      if (element.closest("svg")) styles.set(element, [...(styles.get(element) ?? []), declarations]);
  }
  for (const [element, declarations] of styles)
    element.setAttribute("style", [...declarations, element.getAttribute("style")].filter(Boolean).join(";"));
  return body.innerHTML;
}

purify.addHook("uponSanitizeAttribute", (node, data) => {
  const name = data.attrName;
  if (name === "src") {
    const picture = node.nodeName === "IMG" ? PICTURE.exec(data.attrValue) : null;
    if (picture) data.attrValue = `/pictures/${picture[1]}`;
    else data.keepAttr = false;
  } else if (name === "href" || name === "xlink:href") {
    if (!data.attrValue.startsWith("#") && !(name === "href" && node.nodeName === "A" && node.namespaceURI === HTML && httpsLink(data.attrValue))) data.keepAttr = false;
  } else if (name === "id") {
    // The page's own elements are found by axr- ids; a body may not stand in for one.
    if (data.attrValue.startsWith("axr-")) data.keepAttr = false;
  } else if (name.startsWith("data-axr") || name.startsWith("hx-") || name.startsWith("data-hx-")) data.keepAttr = false;
  else if (reachesOut(data.attrValue) && name !== "value" && name !== "alt") data.keepAttr = false;
});

purify.addHook("afterSanitizeAttributes", (node) => {
  if (node.nodeName === "BUTTON") node.setAttribute("type", "button");
  if (node.nodeName === "A" && node.namespaceURI === HTML && httpsLink(node.getAttribute("href") ?? "")) {
    node.setAttribute("target", "_blank");
    node.setAttribute("rel", "noopener noreferrer");
  }
  if (node.nodeName === "INPUT" && /^(file|image|submit|reset|button|hidden)$/i.test(node.getAttribute("type") ?? ""))
    node.remove();
});

const DEMO = /^app-frame:\/\/media\/([A-Za-z0-9_][A-Za-z0-9_-]*\.(mp4|gif|m4a|mp3|wav))$/;

/**
 * A demo or sound the Mac minted plays in the browser's own player, its bytes read through the card's
 * media route a piece at a time (GET /cards/:id/media/:name). The poster stays its first picture.
 */
function players(html: string, card: string): string {
  if (!/data-inf-(demo|sound)/.test(html)) return html;
  const body = new window.DOMParser().parseFromString(html, "text/html").body;
  for (const figure of body.querySelectorAll("figure[data-inf-demo], figure[data-inf-sound]")) {
    const demo = figure.hasAttribute("data-inf-demo");
    const found = DEMO.exec(figure.getAttribute(demo ? "data-inf-demo" : "data-inf-sound") ?? "");
    if (!found) continue;
    const [, name, kind] = found;
    const source = `/cards/${encodeURIComponent(card)}/media/${name}`;
    const poster = figure.querySelector(":scope > img");
    if (kind === "gif") {
      if (poster) poster.setAttribute("src", source);
      continue;
    }
    const player = body.ownerDocument.createElement(kind === "mp4" ? "video" : "audio");
    for (const [attribute, value] of [["controls", ""], ["playsinline", ""], ["preload", "none"], ["src", source]])
      player.setAttribute(attribute, value!);
    if (kind === "mp4" && figure.getAttribute("data-inf-demo-sound") !== "true") player.setAttribute("muted", "");
    if (poster) {
      if (kind === "mp4" && poster.getAttribute("src")?.startsWith("/pictures/")) player.setAttribute("poster", poster.getAttribute("src")!);
      for (const size of ["width", "height"]) if (poster.getAttribute(size)) player.setAttribute(size, poster.getAttribute(size)!);
      if (poster.getAttribute("alt")) player.setAttribute("aria-label", poster.getAttribute("alt")!);
      poster.replaceWith(player);
    } else figure.prepend(player);
  }
  return body.innerHTML;
}

/** Only a single, plain header row maps unambiguously to labels. Leave merged cells and interactive headers as tables. */
export function labelTables(html: string): string {
  if (!/<table\b/i.test(html)) return html;
  const template = window.document.createElement("template");
  template.innerHTML = html;
  for (const table of template.content.querySelectorAll("table")) {
    const [head, ...rows] = table.rows;
    if (!head || !rows.length || head.cells.length < 2 || (table.tHead && table.tHead.rows.length !== 1)) continue;
    const labels = [...head.cells].map((cell) => cell.textContent.trim());
    // Trade-off tables can start with an empty corner instead of a heading over the option name.
    if (!table.tHead && [...head.cells].some((cell, i) => cell.tagName !== "TH" && (i !== 0 || labels[i] !== ""))) continue;
    if (head.querySelector("a, button, input, select, textarea, details, img, svg, script, style")) continue;
    if (rows.some((row) => row.cells.length !== labels.length) || table.querySelector("[colspan], [rowspan]")) continue;
    // Do not multiply a body-sized heading by the number of rows in the response.
    if (labels.some((label) => label.length > 256)) continue;
    table.setAttribute("data-mobile-rows", "");
    head.setAttribute("data-mobile-head", "");
    for (const row of rows) for (const cell of row.cells) {
      const label = labels[cell.cellIndex];
      if (label) cell.setAttribute("data-mobile-label", label);
    }
  }
  return template.innerHTML;
}

/** `card` names the card whose own recordings the body may play; without one they keep their posters. */
export function cleanBody(html: string, card?: string): string {
  const clean = purify.sanitize(inlineDrawingStyles(labelTables(html)), {
    USE_PROFILES: { html: true, svg: true, svgFilters: true },
    // Card drawings flow their long labels through foreignObject.
    ADD_TAGS: ["foreignobject"],
    HTML_INTEGRATION_POINTS: { foreignobject: true },
    FORBID_TAGS: ["style", "form", "video", "audio", "source", "track", "picture", "image", "feimage"],
    FORBID_ATTR: ["action", "formaction", "form", "srcset", "poster", "background", "autofocus", "target", "ping", "download"],
    // Questions may be named "body" or "title", which this guard would strip.
    SANITIZE_DOM: false,
  });
  return card ? players(clean, card) : clean;
}
