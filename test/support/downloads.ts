import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { sampleState } from "../sample.ts";

export const digest = (data: Buffer) => createHash("sha256").update(data).digest("hex");
export const pdfPath = fileURLToPath(new URL("../fixtures/report.pdf", import.meta.url));
export const pdf = readFileSync(pdfPath);
export const png = readFileSync(new URL("../fixtures/pasted.png", import.meta.url));

// The protocol 16 snapshot and task detail name the same picture differently: id and frame URL.
export function downloadState() {
  const state = sampleState();
  const taskId = "task-10";
  const file = { id: `${taskId}-${digest(pdf).slice(0, 32)}`, name: "Résumé 2026.pdf", bytes: pdf.length,
    sha256: digest(pdf), path: `/private/crewmates/${taskId}/cards/report.file` };
  const image = `${taskId}-10969fd43ab616fd15d99b86ef13e782`;
  const src = `app-frame://images/${image}.png`;
  const picture = { id: image, alt: "First slide", group: 0, sha256: digest(png) };
  const card = { ...state.cards[0]!, title: "Slides for the announcement", files: [file], pictures: [picture],
    body: `<p>The PDF contains the full set.</p><img src="${src}" alt="First slide" width="120">` };
  const detail = { id: taskId, key: "DEMO-10", cards: [{ id: card.id, state: "open", files: [file], pictures: [{ src, sha256: picture.sha256 }] }],
    events: [] as { actor: string; kind: string; text: string }[] };
  return { ...state, cards: [card], details: { [taskId]: detail }, filePaths: { [file.id]: pdfPath },
    pictures: { [`${image}.png`]: { contentType: "image/png", data: png.toString("base64") } } };
}
