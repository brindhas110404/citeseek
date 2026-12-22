import { test, expect } from "@playwright/test";
import { addPaper, paperText, signUp } from "./helpers.mjs";

// The offline embedding mock only sees words of 3+ letters, so an identifier like "XQ-7731"
// is invisible to vector search. Asking for it alone, keyword (BM25) search must still find it.
const CODE = "XQ-7731";
const textWithCode = () =>
  paperText("sensor calibration drift") +
  `\n4 Results\nThe calibration module ${CODE} reduced drift to 0.4 percent across all sensor batches in our trials.`;

test("keyword search finds an exact identifier, and the answer shows it as a keyword match", async ({ page }) => {
  await signUp(page);
  const id = await addPaper(page, "Sensor Calibration Drift", textWithCode());

  const r = await page.request.post("/api/eval/retrieve", { data: { query: CODE, paperId: id } });
  expect(r.ok(), await r.text()).toBeTruthy();
  const res = await r.json();
  const has = (list) => list.some((s) => s.text.includes(CODE));

  // Keyword search ranks the passage with the identifier first, and it survives fusion and reranking.
  // (The offline vector mock scores every passage at 0.5 or more, so it can't show a vector miss;
  // the real comparison is the evaluation in docs/EVAL.md, run against the live models.)
  expect(res.keyword[0]?.text).toContain(CODE);
  expect(res.keyword[0]?.via).toBe("keyword");
  expect(has(res.hybridReranked)).toBeTruthy();

  // The chat answer uses the hybrid results, and the passage is labelled as a keyword match.
  const chat = await page.request.post("/api/chat", { data: { message: CODE, paperId: id } });
  const meta = JSON.parse(/event: meta\ndata: (.*)/.exec(await chat.text())[1]);
  const hit = meta.sources.find((s) => s.text.includes(CODE));
  expect(hit).toBeTruthy();
  expect(["keyword", "both"]).toContain(hit.via);
});

test("keyword search only covers the signed-in user's own papers", async ({ page }) => {
  await signUp(page);
  const id = await addPaper(page, "Sensor Calibration Drift", textWithCode());
  const mine = await (await page.request.post("/api/eval/retrieve", { data: { query: CODE } })).json();
  expect(mine.keyword.length).toBeGreaterThan(0);

  // Erasing the paper for good also removes its keyword index rows (purgePaper -> deleteChunks).
  expect((await page.request.delete(`/api/papers/${id}?permanent=1`)).ok()).toBeTruthy();
  await addPaper(page, "Ocean Waves", paperText("ocean wave forecasting"));
  const gone = await (await page.request.post("/api/eval/retrieve", { data: { query: CODE } })).json();
  expect(gone.keyword.length).toBe(0);

  // A different account never sees another user's passages.
  await signUp(page);
  await addPaper(page, "Other Paper", paperText("ocean wave forecasting"));
  const other = await (await page.request.post("/api/eval/retrieve", { data: { query: CODE } })).json();
  expect(other.keyword.length).toBe(0);
});

test("evaluation endpoint is for signed-in users only", async ({ playwright, baseURL }) => {
  const anon = await playwright.request.newContext({ baseURL });
  const r = await anon.post("/api/eval/retrieve", { data: { query: "attention" } });
  expect(r.status()).toBe(401);
  await anon.dispose();
});

test("evaluation page runs the question set and shows the results", async ({ page }) => {
  await signUp(page);
  // A stand-in for the LoRA paper containing its answer phrases (the real run uses the real paper).
  const cases = JSON.parse((await (await page.request.get("/eval/cases.json")).text())).cases.filter((c) => c.paper === "lora");
  const text = paperText("low rank adaptation of language models") + "\n" + cases.map((c) => `Result: ${c.gold[0]} in our experiments.`).join(" ");
  await addPaper(page, "LoRA: Low-Rank Adaptation of Large Language Models", text);

  await page.goto("/eval.html");
  await expect(page.locator("#papers")).toContainText("ready");
  await expect(page.locator("#papers")).toContainText("not in library");
  await page.click("#run");
  await expect(page.locator("#results")).toBeVisible({ timeout: 60_000 });
  await expect(page.locator("#summary")).toContainText("Hybrid + reranker (now)");
  await expect(page.locator("#summaryNote")).toContainText(`${cases.length} questions`);
  await expect(page.locator("#summaryNote")).not.toContainText("excluded");
  await expect(page.locator("#summaryNote")).not.toContainText("failed");
});
