// Retrieval evaluation page (/eval.html). Runs the fixed question set in /eval/cases.json against
// POST /api/eval/retrieve while signed in, and scores each retrieval stage.
(() => {
  const MODES = [
    ["vector", "Vector search"],
    ["keyword", "BM25 keyword search"],
    ["hybrid", "Hybrid (vector + BM25, RRF)"],
    ["vectorReranked", "Vector + reranker (before)"],
    ["hybridReranked", "Hybrid + reranker (now)"],
  ];
  const KS = [1, 3, 6];
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

  // Keep in sync with normalizeForMatch() in src/keyword.ts.
  const normalize = (s) =>
    String(s)
      .toLowerCase()
      .replace(/[\u2018\u2019]/g, "'")
      .replace(/[\u201c\u201d]/g, '"')
      .replace(/[\u2010-\u2015\u2212]/g, "-")
      .replace(/[*_`#\\$]/g, "")
      .replace(/\s+/g, " ")
      .trim();

  let data, paperIds = {}, results = [];

  /** Rank (1-based) of the first passage containing any gold phrase, or null. */
  function firstHit(list, gold) {
    const g = gold.map(normalize);
    const i = (list || []).findIndex((p) => { const t = normalize(p.text); return g.some((x) => t.includes(x)); });
    return i < 0 ? null : i + 1;
  }

  async function init() {
    const me = await fetch("/api/auth/me");
    if (!me.ok) { $("signin").hidden = false; return; }
    data = await (await fetch("/eval/cases.json")).json();
    const papers = (await (await fetch("/api/papers")).json()).papers || [];
    const body = $("papers").querySelector("tbody");
    let missing = 0;
    for (const ref of data.papers) {
      const p = papers.find((x) => ref.match.some((m) => normalize(x.title).includes(m)));
      if (p && p.status === "ready") paperIds[ref.key] = p.id;
      else missing++;
      body.insertAdjacentHTML("beforeend", `<tr><td>${esc(ref.title)}</td>
        <td><a href="https://arxiv.org/abs/${ref.arxiv}" target="_blank" rel="noopener">${ref.arxiv}</a></td>
        <td>${p ? (p.status === "ready" ? '<span class="ok">ready</span>' : esc(p.status)) : '<span class="no">not in library</span>'}</td></tr>`);
    }
    $("papersNote").hidden = missing === 0;
    $("setup").hidden = false;
    $("run").disabled = missing === data.papers.length;
    if (missing) $("status").textContent = `${missing} of ${data.papers.length} papers missing; their questions will be skipped.`;
  }

  async function runOne(c, scope) {
    const paperId = paperIds[c.paper];
    const res = await fetch("/api/eval/retrieve", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ query: c.question, paperId: scope === "paper" ? paperId : null, gold: c.gold, goldPaperId: paperId }),
    });
    if (!res.ok) throw new Error(`${res.status} ${(await res.text()).slice(0, 120)}`);
    const r = await res.json();
    const ranks = Object.fromEntries(MODES.map(([m]) => [m, firstHit(r[m], c.gold)]));
    return { id: c.id, paper: c.paper, type: c.type, question: c.question, goldInPaper: r.goldInPaper, ms: r.ms, ranks };
  }

  async function run() {
    const scope = $("scope").value;
    const cases = data.cases.filter((c) => paperIds[c.paper]);
    results = [];
    $("run").disabled = true;
    $("results").hidden = true;
    let done = 0;
    const queue = [...cases];
    const worker = async () => {
      while (queue.length) {
        const c = queue.shift();
        try { results.push(await runOne(c, scope)); }
        catch (e) { results.push({ id: c.id, paper: c.paper, type: c.type, question: c.question, error: String(e.message || e) }); }
        done++;
        $("progress").style.width = `${Math.round((done / cases.length) * 100)}%`;
        $("status").textContent = `${done} / ${cases.length}`;
      }
    };
    await Promise.all([worker(), worker()]);
    results.sort((a, b) => cases.findIndex((c) => c.id === a.id) - cases.findIndex((c) => c.id === b.id));
    render(scope);
    $("run").disabled = false;
  }

  function score(rows, mode) {
    const n = rows.length || 1;
    const at = Object.fromEntries(KS.map((k) => [k, rows.filter((r) => r.ranks[mode] && r.ranks[mode] <= k).length / n]));
    const mrr = rows.reduce((s, r) => s + (r.ranks[mode] ? 1 / r.ranks[mode] : 0), 0) / n;
    return { at, mrr };
  }

  let lastMarkdown = "";
  function render(scope) {
    const ok = results.filter((r) => !r.error);
    const usable = ok.filter((r) => r.goldInPaper !== false);
    const excluded = ok.filter((r) => r.goldInPaper === false);
    const errors = results.filter((r) => r.error);
    const groups = [["All", usable], ["Exact", usable.filter((r) => r.type === "exact")], ["Paraphrase", usable.filter((r) => r.type === "paraphrase")]];
    const pct = (x) => `${Math.round(x * 100)}%`;

    // Main table: overall @1/@3/@6 + MRR; then @6 by question type.
    const best = Math.max(...MODES.map(([m]) => score(usable, m).at[6]));
    let html = `<thead><tr><th>Method</th>${KS.map((k) => `<th class="num">Recall@${k}</th>`).join("")}<th class="num">MRR@10</th><th class="num">Exact @6</th><th class="num">Paraphrase @6</th></tr></thead><tbody>`;
    let md = `| Method | Recall@1 | Recall@3 | Recall@6 | MRR@10 | Exact @6 | Paraphrase @6 |\n|---|---:|---:|---:|---:|---:|---:|\n`;
    for (const [m, label] of MODES) {
      const s = score(usable, m), ex = score(groups[1][1], m), pa = score(groups[2][1], m);
      html += `<tr class="${s.at[6] === best ? "best" : ""}"><td>${label}</td>${KS.map((k) => `<td class="num">${pct(s.at[k])}</td>`).join("")}<td class="num">${s.mrr.toFixed(2)}</td><td class="num">${pct(ex.at[6])}</td><td class="num">${pct(pa.at[6])}</td></tr>`;
      md += `| ${label} | ${KS.map((k) => pct(s.at[k])).join(" | ")} | ${s.mrr.toFixed(2)} | ${pct(ex.at[6])} | ${pct(pa.at[6])} |\n`;
    }
    $("summary").innerHTML = html + "</tbody>";
    const scopeText = scope === "paper" ? "each question searched only its own paper" : "each question searched the whole library";
    const note = `${usable.length} questions (${groups[1][1].length} exact, ${groups[2][1].length} paraphrase); ${scopeText}. Recall@6 = the answer passage was among the 6 passages the LLM sees.` +
      (excluded.length ? ` ${excluded.length} excluded because the answer phrase was not found in the stored paper text (${excluded.map((r) => r.id).join(", ")}).` : "") +
      (errors.length ? ` ${errors.length} failed: ${errors.map((r) => `${r.id} (${r.error})`).join("; ")}.` : "");
    $("summaryNote").textContent = note;
    const avgMs = ok.length ? Math.round(ok.reduce((s, r) => s + (r.ms || 0), 0) / ok.length) : 0;
    lastMarkdown = `CiteSeek retrieval evaluation (${new Date().toISOString().slice(0, 10)})\n\n${md}\n${note} Average server time per question (all stages, including two reranks): ${avgMs} ms.\n`;

    // Per-question detail.
    const cell = (r) => (r == null ? '<span class="rank rx">-</span>' : `<span class="rank ${r === 1 ? "r1" : r <= 6 ? "r5" : ""}">${r}</span>`);
    $("detail").innerHTML = `<thead><tr><th>ID</th><th>Type</th><th>Question</th>${MODES.map(([, l]) => `<th class="num">${esc(l.split(" (")[0])}</th>`).join("")}</tr></thead><tbody>` +
      results.map((r) => `<tr><td class="mono">${r.id}</td><td>${r.type}</td><td>${esc(r.question)}${r.goldInPaper === false ? ' <span class="no">(answer phrase not in stored text)</span>' : ""}${r.error ? ` <span class="no">${esc(r.error)}</span>` : ""}</td>` +
        MODES.map(([m]) => `<td class="num">${r.ranks ? cell(r.ranks[m]) : ""}</td>`).join("") + "</tr>").join("") + "</tbody>";
    $("results").hidden = false;
  }

  $("run").addEventListener("click", () => run().catch((e) => { $("status").textContent = `Failed: ${e.message || e}`; $("run").disabled = false; }));
  $("copyMd").addEventListener("click", async () => {
    try { await navigator.clipboard.writeText(lastMarkdown); $("copied").textContent = "Copied."; }
    catch { $("copied").textContent = "Copy failed; use Download JSON instead."; }
  });
  $("download").addEventListener("click", () => {
    const blob = new Blob([JSON.stringify({ date: new Date().toISOString(), scope: $("scope").value, results }, null, 2)], { type: "application/json" });
    const a = Object.assign(document.createElement("a"), { href: URL.createObjectURL(blob), download: "citeseek-eval.json" });
    a.click();
    URL.revokeObjectURL(a.href);
  });
  init().catch((e) => { $("status").textContent = `Could not load: ${e.message || e}`; });
})();
