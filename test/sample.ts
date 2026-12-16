/** Card records in the shape and order `api inf:cards:list` answers (oldest first), with a real plan card's body. */
import { readFileSync } from "node:fs";

const plan = readFileSync(new URL("fixtures/plan-card.html", import.meta.url), "utf8");

export function sampleState() {
  return {
    cards: [
      {
        id: "card-1-route",
        title: "Plan: a phone-sized web app for your cards",
        meta: "Plan the card web app",
        taskId: "task-10",
        author: "crewmate",
        body: plan,
        actions: [
          { id: "save-defer", label: "Save and defer" },
          { id: "abandon", label: "Abandon", declines: true },
          { id: "approve", label: "Approve and build", default: true },
        ],
        offerId: "offer-1",
        lifecycleId: "life-1",
        createdAt: 1796509000000,
        priority: 0,
      },
      {
        id: "card-2-note",
        title: "The nightly build passed again",
        meta: "Fix the nightly build",
        taskId: "task-11",
        author: "crewmate",
        body: "<p>The nightly build passed after the lockfile fix.</p>",
        actions: [],
        noteDone: { label: "Got it", restWords: "Got it", closesTask: false },
        offerId: "offer-2",
        lifecycleId: "life-2",
        createdAt: 1796509719240,
        priority: 0,
      },
    ],
    board: {
      projects: [{ id: "project-demo", key: "DEMO", name: "infinitary-web" }],
      tasks: [
        { id: "task-10", key: "DEMO-10" },
        { id: "task-11", key: "DEMO-11" },
      ],
    },
    tasks: [
      {
        key: "DEMO-10",
        title: "Plan: make infinitary-web look like Infinitary",
        status: "done",
        lane: "done",
        activity: "Done",
        goal: "A plan for the page in the iPhone app's look.",
        outcome: "Approved and built as one part.",
        blocked_by: [],
      },
      {
        key: "DEMO-13",
        title: "infinitary-web in the iPhone app's look, with first mate chat",
        status: "active",
        lane: "working",
        activity: "Working",
        goal: "Rebuild the web page to copy the iPhone app.",
        blocked_by: [],
      },
    ],
    busy: true,
    lastTurn: {
      you: "Give the page a calmer look",
      reply: null,
      previous: {
        you: "put new cards first",
        words: "Put new cards first when they arrive.",
        reply: { text: "Newest cards now come first.", words: "Newest cards now come first. Reload the page once." },
      },
    },
    rounds: [
      { kind: "message", id: "round-3", at: 1796509900000, you: "Give the page a calmer look", reply: null },
      {
        kind: "choice",
        id: "round-2",
        at: 1796509500000,
        card: { id: "card-0-plan", title: "Plan: show new cards on top", presentation: "decision", taskKey: "DEMO-11" },
        label: "Approve and build",
      },
      {
        kind: "message",
        id: "round-1",
        at: 1796423000000,
        you: "put new cards first",
        reply: { text: "Newest cards now come first." },
      },
    ],
    feed: [
      { kind: "info", text: "Started", at: 1796423100000, taskKey: "DEMO-11" },
      { kind: "ok", text: "Landed: newest cards come first", at: 1796430000000, taskKey: "DEMO-11" },
    ],
    // Shaped like `inf:quota:snapshot`; the sign-in email fields are filled so a test can see they never reach the page.
    quota: {
      providers: [
        { provider: "claude", label: "Claude", accountLabel: "me@example.test", account: "me@example.test", panelAccountLabel: "Account 1", plan: "Max", status: "ok", stale: false, windows: [{ id: "five_hour", label: "5 hours", percentRemaining: 62.4, resetText: "in 2h 10m" }, { id: "week", label: "Week", percentRemaining: 8, resetText: "Fri 9:00 AM" }], credits: { state: "available", usedPercent: 12 } },
        { provider: "codex", label: "Codex", accountLabel: "Personal", plan: "Pro", status: "ok", stale: false, windows: [{ id: "week", label: "Week", percentRemaining: 41, resetText: "in 3d" }], credits: { state: "available", balance: "15.00" } },
        { provider: "grok", label: "Grok", status: "unavailable", stale: true, windows: [], detail: "Could not be read this time." },
      ],
    },
    threads: {
      "card-1-route": [{ who: "crewmate", at: "2026-12-05T22:00:00.000Z", text: "Both routes take the same effort." }],
    },
  };
}
