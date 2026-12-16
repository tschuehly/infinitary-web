/**
 * A card body that runs its own code: a script, a canvas, or a style sheet of its own. The page
 * cannot keep those (src/clean.ts drops them), so the body runs whole in a sealed frame instead, as
 * Infinitary's own windows run it: an opaque origin, no network, no parent page, no navigation.
 * The page talks to it only through the bridge in public/frame.js.
 */
import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";
import { labelTables } from "./clean.ts";

const { window } = new JSDOM("");

/**
 * The frame document's own policy. `sandbox` gives it an opaque origin even when it is opened on its
 * own, outside the page's iframe: same-origin, a card's script could read the page's key and press.
 */
export const FRAME_POLICY = [
  "default-src 'none'",
  "script-src 'unsafe-inline'",
  "style-src 'unsafe-inline'",
  "img-src data: blob:",
  "media-src blob:",
  "font-src data:",
  "connect-src 'none'",
  "form-action 'none'",
  "base-uri 'none'",
  "frame-ancestors 'self'",
  "sandbox allow-scripts",
].join("; ");

/** A drawing's own `<style>` is moved onto its shapes by the cleaner; only a sheet outside every drawing needs the frame. */
export function isFramed(html: string): boolean {
  if (!/<(script|canvas|style)\b/i.test(html)) return false;
  const body = new window.DOMParser().parseFromString(html, "text/html").body;
  return Boolean(body.querySelector("script, canvas")) || [...body.querySelectorAll("style")].some((one) => !one.closest("svg"));
}

/** Recordings by the minted name Infinitary gives them (docs/card-authoring.md, "Demo recordings"). */
export const MEDIA_NAME = /^[A-Za-z0-9_][A-Za-z0-9_-]*\.(mp4|gif|m4a|mp3|wav)$/;

/** Whether the card's own demo or sound figure names this recording; no other name is read. */
export function carriesMedia(html: string, name: string): boolean {
  if (!MEDIA_NAME.test(name)) return false;
  const address = `app-frame://media/${name}`.replace(/[.]/g, "\\.");
  return new RegExp(`\\sdata-inf-(?:demo|sound)\\s*=\\s*["']?${address}["'\\s>]`).test(html);
}

const ASSET = /app-frame:\/\/(images|typefaces)\/([A-Za-z0-9_][A-Za-z0-9_-]*\.(?:png|jpe?g|webp|gif|woff2?|ttf|otf))/g;
export type Asset = { contentType: string; data: string };
/** What each asset kind may be; an answer of another type is dropped. */
const KINDS: Record<string, RegExp> = { images: /^image\/(png|jpeg|webp|gif)$/, typefaces: /^font\/(woff2|woff|ttf|otf)$/ };

/** The card's own pictures and typefaces, as data: addresses the frame's policy lets it load. */
async function inlineAssets(html: string, read: (kind: "images" | "typefaces", name: string) => Promise<Asset>): Promise<string> {
  const names = new Map<string, Promise<string>>();
  for (const [address, kind, name] of html.matchAll(ASSET))
    if (!names.has(address))
      names.set(address, read(kind as "images" | "typefaces", name!).then(
        (asset) => (KINDS[kind!]!.test(asset.contentType) && /^[A-Za-z0-9+/=]*$/.test(asset.data) ? `data:${asset.contentType};base64,${asset.data}` : ""),
        () => "",
      ));
  const resolved = new Map(await Promise.all([...names].map(async ([address, data]) => [address, await data] as const)));
  return html.replace(ASSET, (address) => resolved.get(address) ?? "");
}

/** Elements that would load or navigate before any script runs, which the policy alone does not stop. */
function withoutLoaders(html: string): string {
  if (!/<(meta|base|link|iframe|frame|object|embed|portal)\b/i.test(html)) return html;
  const body = new window.DOMParser().parseFromString(html, "text/html").body;
  for (const one of body.querySelectorAll("meta, base, link, iframe, frame, frameset, object, embed, portal")) one.remove();
  return body.innerHTML;
}

const file = (name: string) => readFileSync(new URL(`../public/${name}`, import.meta.url), "utf8");
// The page's faces, inlined: the frame's policy loads fonts only from data: addresses.
const faces = file("vendor/fonts.css").replace(/url\(\/fonts\/([a-z-]+\.woff2)\)/g, (_, name: string) =>
  `url(data:font/woff2;base64,${readFileSync(new URL(`../public/fonts/${name}`, import.meta.url)).toString("base64")})`);
/** The Mac's card styles, then the page's phone sizes (public/app.css), so a framed body reads as the rest. */
const STYLES = `${file("vendor/tokens.css")}\n${faces}\n${file("vendor/card.css")}\n${file("frame.css")}\n${file("body.css")}`;
const BRIDGE = file("frame.js");
/** What names the frame's code, so a page drawn by other code reloads (see codeOf in src/app.ts). */
export const FRAME_FILES = ["frame.css", "frame.js", "body.css"];

const ATTRIBUTE = (value: string) => value.replace(/[&<>"']/g, (one) => `&#${one.charCodeAt(0)};`);

export async function frameDocument(
  html: string,
  look: { theme: "dark" | "light"; compact: boolean },
  read: (kind: "images" | "typefaces", name: string) => Promise<Asset>,
): Promise<string> {
  const body = await inlineAssets(withoutLoaders(labelTables(html)), read);
  // The bridge runs first, before any of the card's own scripts, so its inf is the one they find.
  return `<!doctype html>
<html lang="en" data-theme="${ATTRIBUTE(look.theme)}"${look.compact ? " data-compact" : ""}>
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="dark light">
<style>${STYLES}</style>
<script>${BRIDGE}</script>
</head>
<body><div class="body">${body}</div></body>
</html>`;
}
