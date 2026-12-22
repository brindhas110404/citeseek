import type { Env, Paper } from "./types";
import { contentKey } from "./types";
import { chunkText } from "./utils";

/**
 * Keyword search (BM25) over passages, using SQLite's FTS5 module in D1.
 *
 * Vector search finds passages that *mean* the same thing as the question, but it can miss
 * exact strings: a model name ("BERT-large"), a dataset ("SQuAD v1.1"), a number ("28.4").
 * BM25 ranks passages by how many of the question's rare words they contain, so it catches
 * those. rag.ts runs both and merges the two ranked lists (reciprocal rank fusion).
 *
 * Storage: `chunks` holds one row per passage (same text and index as the Vectorize vector);
 * `chunks_fts` is an FTS5 index over it, kept in sync by triggers (see SCHEMA in db.ts).
 */

/** A passage found by vector search, keyword search, or both. */
export interface Candidate {
  paperId: string;
  title: string;
  chunkIndex: number;
  /** Cosine similarity from vector search; -1 when only keyword search found it. */
  score: number;
  text: string;
  via: "vector" | "keyword" | "both";
}

// Common English words carry no signal for BM25 and only slow the query down.
const STOP = new Set(
  ("a an and are as at be been but by can could did do does for from had has have how i if in into is it its " +
    "me my of on or our so such than that the their them then there these they this those to was we were what " +
    "when where which while who why will with would you your about after also any between both each more most " +
    "other over same some through under up use used using via vs paper papers study author authors explain " +
    "describe tell show give").split(" ")
);

/**
 * Turns a question into a safe FTS5 query: each meaningful word becomes a quoted term,
 * joined with OR. Quoting means user text can never inject FTS5 operators; BM25 then
 * rewards passages that contain more (and rarer) of the terms. Returns null if nothing is left.
 */
export function ftsQuery(question: string): string | null {
  const words = (question.toLowerCase().match(/[\p{L}\p{N}][\p{L}\p{N}._\-]*/gu) ?? [])
    .map((w) => w.replace(/[._\-]+$/, ""))
    .filter((w) => w.length > 1 && !STOP.has(w));
  const terms = [...new Set(words)].slice(0, 16);
  if (!terms.length) return null;
  return terms.map((w) => `"${w.replace(/"/g, '""')}"`).join(" OR ");
}

/** D1 allows 100 bound parameters per statement; keep the paper list well under that. */
const MAX_PAPERS_PER_QUERY = 90;

/** BM25 search over the given papers' passages, best first. */
export async function keywordSearch(env: Env, question: string, paperIds: string[], limit: number): Promise<Candidate[]> {
  const match = ftsQuery(question);
  if (!match || paperIds.length === 0) return [];
  const ids = paperIds.slice(0, MAX_PAPERS_PER_QUERY);
  const { results } = await env.DB.prepare(
    `SELECT c.paper_id AS paperId, c.chunk_index AS chunkIndex, c.text AS text, p.title AS title
       FROM chunks_fts
       JOIN chunks c ON c.rowid = chunks_fts.rowid
       JOIN papers p ON p.id = c.paper_id
      WHERE chunks_fts MATCH ?1 AND c.paper_id IN (${ids.map((_, i) => `?${i + 2}`).join(",")})
      ORDER BY bm25(chunks_fts)
      LIMIT ${Math.max(1, Math.min(50, limit))}`
  )
    .bind(match, ...ids)
    .all<{ paperId: string; chunkIndex: number; text: string; title: string }>();
  return results.map((r) => ({ ...r, chunkIndex: Number(r.chunkIndex), score: -1, via: "keyword" as const }));
}

/** Adds passages [start, start + texts.length) of a paper to the keyword index (idempotent on replay). */
export async function indexChunks(env: Env, paperId: string, start: number, texts: string[]): Promise<void> {
  if (!texts.length) return;
  await env.DB.batch([
    env.DB.prepare(`DELETE FROM chunks WHERE paper_id = ? AND chunk_index >= ? AND chunk_index < ?`).bind(paperId, start, start + texts.length),
    ...texts.map((text, j) =>
      env.DB.prepare(`INSERT INTO chunks (paper_id, chunk_index, text) VALUES (?, ?, ?)`).bind(paperId, start + j, text)
    ),
  ]);
}

/** Removes all of a paper's passages from the keyword index. */
export async function deleteChunks(env: Env, paperId: string): Promise<void> {
  await env.DB.prepare(`DELETE FROM chunks WHERE paper_id = ?`).bind(paperId).run();
}

/**
 * Papers added before keyword search existed have no rows in `chunks`. Rebuild them from the
 * stored paper text the first time they are searched. chunkText() is deterministic, so passage
 * numbers match the Vectorize vectors made at upload time.
 */
export async function ensureKeywordIndex(env: Env, papers: Pick<Paper, "id" | "status" | "ftsChunks">[]): Promise<void> {
  const missing = papers.filter((p) => p.status === "ready" && !p.ftsChunks);
  for (const p of missing) {
    try {
      const content = await env.PAPERS_KV.get(contentKey(p.id));
      if (!content) continue;
      const chunks = chunkText(content);
      for (let i = 0; i < chunks.length; i += 50) await indexChunks(env, p.id, i, chunks.slice(i, i + 50));
      await env.DB.prepare(`UPDATE papers SET fts_chunks = ? WHERE id = ?`).bind(chunks.length, p.id).run();
      p.ftsChunks = chunks.length;
      console.log(JSON.stringify({ event: "keyword_backfill", paperId: p.id, chunks: chunks.length }));
    } catch (err) {
      // Keyword search is an extra signal; vector search still works without it.
      console.warn(JSON.stringify({ event: "keyword_backfill_failed", paperId: p.id, error: String(err).slice(0, 200) }));
    }
  }
}

/**
 * Reciprocal rank fusion: each list adds 1 / (k + rank) for every passage it contains.
 * Only rank positions matter, so a cosine of 0.71 and a BM25 score of 12.4 never have to be
 * compared directly. k = 60 is the value from the original RRF paper (Cormack et al., 2009).
 */
export function fuse(lists: Candidate[][], k = 60): Candidate[] {
  const merged = new Map<string, { c: Candidate; s: number }>();
  for (const list of lists) {
    list.forEach((c, rank) => {
      const key = `${c.paperId}:${c.chunkIndex}`;
      const add = 1 / (k + rank + 1);
      const seen = merged.get(key);
      if (!seen) {
        merged.set(key, { c: { ...c }, s: add });
        return;
      }
      seen.s += add;
      if (seen.c.via !== c.via) seen.c.via = "both";
      if (c.score > seen.c.score) seen.c.score = c.score; // keep the cosine for the evidence panel
    });
  }
  return [...merged.values()].sort((a, b) => b.s - a.s).map((e) => e.c);
}

/**
 * Lowercases and normalizes punctuation and spacing so an evaluation's answer phrase can be found
 * in passage text regardless of curly quotes, dash types, markdown symbols or line breaks.
 * Keep in sync with normalize() in static/js/eval-page.js.
 */
export function normalizeForMatch(s: string): string {
  return s
    .toLowerCase()
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201c\u201d]/g, '"')
    .replace(/[\u2010-\u2015\u2212]/g, "-")
    .replace(/[*_`#\\$]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}
