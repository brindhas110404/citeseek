import { test, expect } from "@playwright/test";
import { addPaper, openApp, signUp } from "./helpers.mjs";

// The MCP server (src/mcp.ts): JSON-RPC over POST /mcp with a personal access token.
const rpc = (request, token, method, params, id = 1) =>
  request.post("/mcp", {
    headers: { Authorization: `Bearer ${token}`, Accept: "application/json, text/event-stream" },
    data: { jsonrpc: "2.0", id, method, ...(params ? { params } : {}) },
  });
const call = async (request, token, name, args = {}) => (await (await rpc(request, token, "tools/call", { name, arguments: args })).json()).result;
const newToken = async (request) => (await (await request.post("/api/account/mcp-token")).json()).token;

test("MCP: no token or a bad token is refused", async ({ request }) => {
  const none = await request.post("/mcp", { data: { jsonrpc: "2.0", id: 1, method: "tools/list" } });
  expect(none.status()).toBe(401);
  expect(none.headers()["www-authenticate"]).toContain("Bearer");
  expect((await rpc(request, "csk_" + "0".repeat(64), "tools/list")).status()).toBe(401);
  expect((await request.get("/mcp")).status()).toBe(405);
});

test("MCP: handshake, tools, and searching your own papers with citations", async ({ request }) => {
  await signUp({ request });
  const id = await addPaper({ request }, "Sparse Attention Transformers");
  const token = await newToken(request);
  expect(token).toMatch(/^csk_[0-9a-f]{64}$/);

  const init = await (await rpc(request, token, "initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "1" } })).json();
  expect(init.result.protocolVersion).toBe("2025-06-18");
  expect(init.result.serverInfo.name).toBe("citeseek");
  expect(init.result.capabilities.tools).toBeTruthy();

  const note = await request.post("/mcp", { headers: { Authorization: `Bearer ${token}` }, data: { jsonrpc: "2.0", method: "notifications/initialized" } });
  expect(note.status()).toBe(202);

  const tools = (await (await rpc(request, token, "tools/list")).json()).result.tools.map((t) => t.name);
  expect(tools.sort()).toEqual(["get_paper", "list_papers", "search_papers"]);

  const list = await call(request, token, "list_papers");
  expect(list.structuredContent.papers.map((p) => p.id)).toEqual([id]);

  const found = await call(request, token, "search_papers", { query: "sparse attention benchmarks" });
  expect(found.isError).toBeFalsy();
  expect(found.structuredContent.results.length).toBeGreaterThan(0);
  expect(found.structuredContent.results[0].title).toBe("Sparse Attention Transformers");
  expect(found.content[0].text).toContain("[1] Sparse Attention Transformers");

  const one = await call(request, token, "get_paper", { paper_id: id });
  expect(one.structuredContent.title).toBe("Sparse Attention Transformers");

  const unknown = await (await rpc(request, token, "tools/call", { name: "delete_everything", arguments: {} })).json();
  expect(unknown.error.code).toBe(-32602);
  expect((await (await rpc(request, token, "resources/list")).json()).error.code).toBe(-32601);
  expect((await call(request, token, "search_papers", { query: "  " })).isError).toBe(true);
});

test("MCP: a token only sees its own user's papers, and revoking it locks it out", async ({ browser, baseURL }) => {
  const alice = await browser.newContext({ baseURL });
  const bob = await browser.newContext({ baseURL });
  await signUp(alice);
  await signUp(bob);
  const alicePaper = await addPaper(alice, "Alice Private Paper");
  const bobToken = await newToken(bob.request);

  expect((await call(bob.request, bobToken, "list_papers")).structuredContent.papers).toEqual([]);
  expect((await call(bob.request, bobToken, "get_paper", { paper_id: alicePaper })).isError).toBe(true);
  expect((await call(bob.request, bobToken, "search_papers", { query: "alice", paper_id: alicePaper })).isError).toBe(true);

  // A new token replaces the old one; turning access off disables it.
  const second = await newToken(bob.request);
  expect((await rpc(bob.request, bobToken, "tools/list")).status()).toBe(401);
  expect((await rpc(bob.request, second, "tools/list")).status()).toBe(200);
  await bob.request.delete("/api/account/mcp-token");
  expect((await rpc(bob.request, second, "tools/list")).status()).toBe(401);
  await alice.close();
  await bob.close();
});

test("MCP: the Account panel creates a token and shows how to connect", async ({ page }) => {
  await signUp(page);
  await openApp(page);
  await page.click("#keyBtn");
  await expect(page.locator("#mcpBadge")).toHaveText("Off");
  await page.click("#mcpCreate");
  await expect(page.locator("#mcpToken")).toHaveText(/^csk_[0-9a-f]{64}$/);
  await expect(page.locator("#mcpSnippet")).toContainText("claude mcp add --transport http citeseek");
  await expect(page.locator("#mcpBadge")).toHaveText("On");
  const token = await page.locator("#mcpToken").textContent();
  expect((await rpc(page.request, token, "tools/list")).status()).toBe(200);
});
