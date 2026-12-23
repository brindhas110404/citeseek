// MCP server: lets AI assistants (Claude Code, Claude Desktop, Cursor, ...) search a user's CiteSeek
// library as a tool. It speaks the Model Context Protocol over Streamable HTTP at POST /mcp,
// in stateless JSON mode: every request is a JSON-RPC message and gets a JSON reply (no SSE stream).
//
// Auth: a personal access token from the Account panel, sent as "Authorization: Bearer csk_...".
// Only its SHA-256 hash is stored, one token per user; creating a new one replaces the old one.
//
// Tools return passages, not a generated answer: the assistant's own model writes the answer from
// the cited text, so a search costs one embedding and a rerank, and no chat-model call.
import type { Context } from "hono";
import type { Env, Paper } from "./types";
import { type AppEnv, randomHex, sha256 } from "./auth";
import { ensureSchema, getPaper, listPapers } from "./db";
import { retrieve } from "./rag";
import { rateLimited } from "./guard";

export const MCP_PROTOCOL_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];
const SERVER_INFO = { name: "citeseek", title: "CiteSeek", version: "2.1.0" };
const TOKEN_RE = /^csk_[0-9a-f]{64}$/;
const SEARCHES_PER_HOUR = 300;

const INSTRUCTIONS =
  "CiteSeek searches the user's own library of research papers. Use search_papers to find passages " +
  "that answer a question, and cite them by their [n] number and paper title. Use list_papers to see " +
  "what is in the library and get_paper for a paper's overview. Only state what the passages support.";

const TOOLS = [
  {
    name: "search_papers",
    title: "Search papers",
    description:
      "Search the user's research papers for passages relevant to a question (hybrid keyword + vector " +
      "search, then a reranker). Returns up to 6 numbered passages with the paper title, so answers can cite them.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "What to look for, as a question or keywords." },
        paper_id: { type: "string", description: "Optional: search only this paper (ids come from list_papers)." },
      },
      required: ["query"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  {
    name: "list_papers",
    title: "List papers",
    description: "List the papers in the user's library that are ready to search, with their ids.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  {
    name: "get_paper",
    title: "Get paper overview",
    description: "Get one paper's title, summary and key points.",
    inputSchema: {
      type: "object",
      properties: { paper_id: { type: "string", description: "The paper's id, from list_papers." } },
      required: ["paper_id"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
];

type Rpc = { jsonrpc?: string; id?: string | number | null; method?: string; params?: any };
type User = { id: string; username: string };

const rpcResult = (id: Rpc["id"], result: unknown) => ({ jsonrpc: "2.0", id, result });
const rpcError = (id: Rpc["id"], code: number, message: string) => ({ jsonrpc: "2.0", id: id ?? null, error: { code, message } });
const text = (t: string, structured?: Record<string, unknown>, isError = false) => ({
  content: [{ type: "text", text: t }],
  ...(structured ? { structuredContent: structured } : {}),
  ...(isError ? { isError: true } : {}),
});

async function userFromToken(env: Env, header: string | undefined): Promise<User | null> {
  const token = header?.match(/^Bearer\s+(\S+)$/i)?.[1];
  if (!token || !TOKEN_RE.test(token)) return null;
  const hash = await sha256(token);
  const row = await env.DB.prepare(
    `SELECT u.id, u.username, t.last_used FROM mcp_tokens t JOIN users u ON u.id = t.user_id WHERE t.token_hash = ?`
  ).bind(hash).first<User & { last_used: number | null }>();
  if (!row) return null;
  const now = Date.now();
  if (!row.last_used || now - row.last_used > 3_600_000) {
    await env.DB.prepare(`UPDATE mcp_tokens SET last_used = ? WHERE token_hash = ?`).bind(now, hash).run();
  }
  return { id: row.id, username: row.username };
}

const readyPapers = async (env: Env, userId: string) =>
  (await listPapers(env, userId, "active")).filter((p) => p.status === "ready");

async function callTool(env: Env, user: User, name: string, args: Record<string, unknown>) {
  if (name === "list_papers") {
    const papers = await readyPapers(env, user.id);
    if (!papers.length) return text("The library has no papers ready to search yet.", { papers: [] });
    const list = papers.map((p) => ({ id: p.id, title: p.title, words: p.wordCount, added: p.uploadedAt.slice(0, 10) }));
    return text(list.map((p) => `- ${p.title} (id: ${p.id}, ${p.words.toLocaleString("en-US")} words, added ${p.added})`).join("\n"), { papers: list });
  }

  if (name === "get_paper") {
    const id = String(args.paper_id ?? "").trim();
    const p = id ? await getPaper(env, id, user.id) : null;
    if (!p || p.state === "deleted") return text(`No paper with id "${id}". Use list_papers to see the ids.`, undefined, true);
    const lines = [`# ${p.title}`, p.summary ? `\n${p.summary}` : "\n(No summary yet.)"];
    if (p.keyPoints?.length) lines.push("\nKey points:", ...p.keyPoints.map((k) => `- ${k}`));
    return text(lines.join("\n"), { id: p.id, title: p.title, summary: p.summary ?? null, keyPoints: p.keyPoints ?? [] });
  }

  if (name === "search_papers") {
    const query = String(args.query ?? "").trim().slice(0, 500);
    if (!query) return text("query is required.", undefined, true);
    const wait = await rateLimited(env, `mcp:${user.id}`, SEARCHES_PER_HOUR, 60 * 60_000);
    if (wait) return text(`Search limit reached. Try again in ${wait} minute${wait === 1 ? "" : "s"}.`, undefined, true);

    let scope: Paper[];
    if (args.paper_id) {
      const p = await getPaper(env, String(args.paper_id), user.id);
      if (!p || p.state === "deleted") return text(`No paper with id "${args.paper_id}". Use list_papers to see the ids.`, undefined, true);
      if (p.status !== "ready") return text(`"${p.title}" is still being indexed. Try again in a minute.`, undefined, true);
      scope = [p];
    } else {
      scope = await readyPapers(env, user.id);
    }
    if (!scope.length) return text("The library has no papers ready to search yet.", { results: [] });

    const { sources } = await retrieve(env, query, scope, user.id);
    const titles = new Map(scope.map((p) => [p.id, p.title]));
    const results = sources.map((s) => ({
      n: s.n, paperId: s.paperId, title: titles.get(s.paperId) ?? s.title, passage: s.chunkIndex + 1, text: s.text, foundBy: s.via ?? "vector",
    }));
    if (!results.length) return text(`No passages matched "${query}".`, { query, results });
    const body = results.map((r) => `[${r.n}] ${r.title} (passage ${r.passage})\n${r.text}`).join("\n\n");
    return text(`${results.length} passages for "${query}":\n\n${body}`, { query, results });
  }

  return null;
}

async function handle(env: Env, user: User, msg: Rpc) {
  const { id, method, params } = msg;
  const isNotification = id === undefined || id === null;
  if (msg.jsonrpc !== "2.0" || typeof method !== "string") return isNotification ? null : rpcError(id, -32600, "Invalid request");
  if (isNotification) return null; // notifications/initialized, notifications/cancelled, ...

  switch (method) {
    case "initialize": {
      const asked = params?.protocolVersion;
      const protocolVersion = MCP_PROTOCOL_VERSIONS.includes(asked) ? asked : MCP_PROTOCOL_VERSIONS[0];
      return rpcResult(id, { protocolVersion, capabilities: { tools: { listChanged: false } }, serverInfo: SERVER_INFO, instructions: INSTRUCTIONS });
    }
    case "ping":
      return rpcResult(id, {});
    case "tools/list":
      return rpcResult(id, { tools: TOOLS });
    case "tools/call": {
      const name = String(params?.name ?? "");
      const args = params?.arguments && typeof params.arguments === "object" ? params.arguments : {};
      try {
        const result = await callTool(env, user, name, args);
        return result ? rpcResult(id, result) : rpcError(id, -32602, `Unknown tool: ${name}`);
      } catch (err: any) {
        console.error("MCP tool error", name, err);
        return rpcResult(id, text(`The ${name} tool failed: ${err?.message || "unknown error"}`, undefined, true));
      }
    }
    default:
      return rpcError(id, -32601, `Method not found: ${method}`);
  }
}

/** POST /mcp — one JSON-RPC message (or a batch) per request. */
export async function mcpPost(c: Context<AppEnv>) {
  await ensureSchema(c.env);
  const user = await userFromToken(c.env, c.req.header("Authorization"));
  if (!user) {
    return c.json(rpcError(null, -32001, "Missing or invalid CiteSeek access token. Create one under Account → Connect an AI assistant."), 401, {
      "WWW-Authenticate": 'Bearer realm="citeseek"',
    });
  }
  let body: Rpc | Rpc[];
  try { body = await c.req.json(); } catch { return c.json(rpcError(null, -32700, "Parse error"), 400); }

  if (Array.isArray(body)) {
    const replies = (await Promise.all(body.map((m) => handle(c.env, user, m)))).filter(Boolean);
    return replies.length ? c.json(replies) : c.body(null, 202);
  }
  const reply = await handle(c.env, user, body);
  return reply ? c.json(reply) : c.body(null, 202);
}

/** GET and DELETE /mcp — this server keeps no sessions and opens no server-sent event stream. */
export const mcpNotAllowed = (c: Context<AppEnv>) => c.body(null, 405, { Allow: "POST" });

// ---------------- Access tokens (signed-in, from the Account panel) ----------------

/** GET /api/account/mcp-token — whether a token exists, and when it was made and last used. */
export async function mcpTokenStatus(c: Context<AppEnv>) {
  const row = await c.env.DB.prepare(`SELECT created_at, last_used FROM mcp_tokens WHERE user_id = ?`)
    .bind(c.get("user").id).first<{ created_at: number; last_used: number | null }>();
  return c.json({ hasToken: !!row, createdAt: row?.created_at ?? null, lastUsed: row?.last_used ?? null });
}

/** POST /api/account/mcp-token — makes a new token (replacing any old one). Shown once. */
export async function mcpTokenCreate(c: Context<AppEnv>) {
  const user = c.get("user");
  const token = `csk_${randomHex(32)}`;
  await c.env.DB.prepare(
    `INSERT INTO mcp_tokens (user_id, token_hash, created_at, last_used) VALUES (?, ?, ?, NULL)
     ON CONFLICT(user_id) DO UPDATE SET token_hash = excluded.token_hash, created_at = excluded.created_at, last_used = NULL`
  ).bind(user.id, await sha256(token), Date.now()).run();
  return c.json({ token, endpoint: `${new URL(c.req.url).origin}/mcp` });
}

/** DELETE /api/account/mcp-token — turns MCP access off. */
export async function mcpTokenRevoke(c: Context<AppEnv>) {
  await c.env.DB.prepare(`DELETE FROM mcp_tokens WHERE user_id = ?`).bind(c.get("user").id).run();
  return c.json({ success: true });
}
