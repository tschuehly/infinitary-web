/**
 * The Studio review card as `inf:cards:list` answers it: its body as written, with the addresses Infinitary
 * mints for its files. Its pictures and recording are generated test patterns of the same layout (168
 * frames, 18 across), and both faces are the page's own, so no real footage is kept here.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { sampleState } from "../sample.ts";

export const fixture = (name: string) => new URL(`../fixtures/studio/${name}`, import.meta.url);
export const body = readFileSync(fixture("card.html"), "utf8");
export const POSTER = "studio-0aabef9fb9f20256767a2d24f86494ec.png";
export const TILES = "studio-21443e0a129b11a692a6d163a0bbbdc6.jpg";
export const ORIGINAL = "studio-22934505a1c6d4ea6afe2432ad98e904.mp4";
export const DISPLAY = "studio-d3f9ade95340ebb3b3400ecfdfae2d56.woff2";
export const TEXT = "studio-5fe2bb2f523a173e958842ab14693757.woff2";
export const ID = "card-studio-review";
export const RATING = "rating-e3d7d186eac82d241d1d49bbf4319a3e1fa321c7e57b81d110154503650376ad";
export const STAGED = "video-review-e3d7d186eac82d241d1d49bbf4319a3e1fa321c7e57b81d110154503650376ad";

export function studioState(original = fileURLToPath(fixture("original.mp4")), contentType = "video/mp4") {
  const state = sampleState();
  const asset = (name: string, type: string) => ({ contentType: type, data: readFileSync(fixture(name)).toString("base64") });
  const face = { contentType: "font/woff2", data: readFileSync(new URL("../../public/fonts/spacegrotesk-latin.woff2", import.meta.url)).toString("base64") };
  return {
    ...state,
    cards: [{
      id: ID, title: "Review video 53", meta: "Studio review", taskId: "task-10", author: "crewmate", body,
      actions: [
        { id: "later", label: "Later" },
        { id: "send-changes", label: "Send changes" },
        { id: "approve-video", label: "Approve with rating", default: true },
      ],
      offerId: "offer-9", lifecycleId: "life-9", createdAt: 1796509000000, priority: 0,
    }, ...state.cards],
    pictures: { [POSTER]: asset("poster.png", "image/png"), [TILES]: asset("tiles.jpg", "image/jpeg") },
    typefaces: { [DISPLAY]: face, [TEXT]: face },
    media: { [ORIGINAL]: { path: original, contentType } },
  };
}

