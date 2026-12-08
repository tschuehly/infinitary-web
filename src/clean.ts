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

export function cleanBody(html: string): string {
  return purify.sanitize(inlineDrawingStyles(html), {
    USE_PROFILES: { html: true, svg: true, svgFilters: true },
    // Card drawings flow their long labels through foreignObject.
    ADD_TAGS: ["foreignobject"],
    HTML_INTEGRATION_POINTS: { foreignobject: true },
    FORBID_TAGS: ["style", "form", "video", "audio", "source", "track", "picture", "image", "feimage"],
    FORBID_ATTR: ["action", "formaction", "form", "srcset", "poster", "background", "autofocus", "target", "ping", "download"],
    // Questions may be named "body" or "title", which this guard would strip.
    SANITIZE_DOM: false,
  });
}

/** A card that runs its own script or canvas is a live preview, which only Infinitary draws. */
export function isLivePreview(html: string): boolean {
  const body = new window.DOMParser().parseFromString(html, "text/html").body;
  return [...body.querySelectorAll("canvas, script, style")].some((one) => !one.closest("figure"));
}
