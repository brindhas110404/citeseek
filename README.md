# CiteSeek

[![tests](https://github.com/brindhas110404/citeseek/actions/workflows/tests.yml/badge.svg)](https://github.com/brindhas110404/citeseek/actions/workflows/tests.yml)

**Answers from your research papers, with receipts.**

**Live demo:** https://citeseek.brindhas110404.workers.dev

![CiteSeek answers "What BLEU score did the Transformer get on English-to-German translation?" with 28.4 and two citations; clicking a citation opens the source passage from "Attention Is All You Need" with the matching words highlighted](docs/citeseek-demo.gif)

*Recorded on the live site on 2026-12-22: one question across a library of 7 papers. CiteSeek finds 6 relevant passages, answers "28.4", and clicking a citation opens the exact passage it came from.*

CiteSeek turns research papers into a conversation. Upload a PDF, ask questions in plain English, and get answers grounded in the paper's text. Answers include numbered citations; click one to inspect the retrieved passage behind it. Check important claims against the original paper.

Built entirely on Cloudflare's developer platform: Workers AI, Vectorize, Workflows, Durable Objects, D1 and KV. It runs on the free plan with no credit card.

## Features

| | What it does | How |
|---|---|---|
| **Clickable citations** | Answers cite passages as `[1]`, `[2]`. Clicking one opens an evidence panel with the passage, query-term highlighting and a match score. | Sources streamed alongside the answer; stored with each message in the Durable Object |
| **Streaming answers** | Text appears token by token. | Workers AI `stream: true` → Server-Sent Events |
| **Paper brief** | Each upload gets a summary, key points and four suggested questions. | Extra Workflow step using Llama 3.3 |
| **Account controls** | See every device you're signed in on and sign them out, download all your data (papers with their text, briefs and every conversation) as one file, or delete your account and everything in it. Changing or removing your email notifies the old address. | `src/index.ts` account routes, sessions table with device + last-active |
| **Accounts** | Username + password sign-in. Each person's papers, search and conversations are private to them. | PBKDF2-SHA256 password hashing, HttpOnly session cookies, D1 |
| **Forgot password** | Two ways back in. **Email:** add an optional email at sign-up (or later in Password recovery), confirm it from the link we send, and "Forgot password?" emails you a single-use reset link (30 minutes). **Recovery key:** sign-up also shows a one-time key; use it from the same popup. Either one signs out every other device. Owners can also reset any account from the terminal. | Only hashes of keys and link tokens are stored (D1 `recovery_keys`, `email_tokens`). Reset links go only to confirmed addresses, so a typo can't hand someone your account; the forgot form answers the same either way and is rate-limited per address and network |
| **Abuse protection** | 5 wrong passwords lock an account for 15 minutes; failed sign-ins and sign-ups are also capped per network address. Passwords need 10+ characters and can't be common or contain the username (live strength meter). Cloudflare Turnstile bot check on sign-in and sign-up. | `src/guard.ts`, attempt log in D1, Turnstile siteverify |
| **Archive & Recently deleted** | Papers and conversations can both be archived (hidden from the library) or deleted (kept 30 days in Recently deleted, with Undo, then erased automatically). Each conversation is tagged with the paper it's about. Asking in an archived conversation moves it back. Erasing a paper for good erases its conversations too. | Soft-delete state on papers and chats in D1; lazy 30-day purge of vectors, text, rows and chat history |
| **Paper atlas (3D globe)** | The sign-in page and the home screen open on a spinning globe of 161,141 papers (as deployed) on AI and the fields it touches: 22 conferences (NeurIPS, ICML, ICLR, ACL, EMNLP, NAACL, CVPR, ICCV, WACV, AISTATS, COLT, UAI, CoRL, MIDL, L4DC, CLeaR, CHIL, ML4H, Learning on Graphs, AutoML, CoLLAs, ACML) since 2018, plus recent arXiv preprints from 13 fields (AI, vision, robotics, speech, search, HCI, software, hardware, security, statistics, health, biology, theory). Papers about similar things sit together and research areas form colored "continents". Drag to spin, pinch or ⌘/Ctrl-scroll to zoom, filter by year and conference/arXiv, search titles, and click any dot for its abstract and field, then **Add to my library**. If the paper's own site blocks downloads, CiteSeek finds a free copy by title (arXiv, Semantic Scholar, OpenAlex); missing abstracts are looked up the same way; and when no free copy exists it offers "Open paper page" + "Upload the PDF". | `scripts/build-atlas.mjs` (official proceedings data → local MiniLM embeddings → k-means topics → force layout on a sphere) + `static/globe.js` (Three.js, custom point shader) + `src/resolve.ts` |
| **Home screen** | Opens on a home page: ask across your library, shoot in a paper, pick up a recent conversation, or open any paper's brief from its card. Click the logo to return. | Recent chats remembered per browser; history itself lives in Durable Objects |
| **Shoot to index** | Dropping or choosing a file opens a mini court: pick **Flick it** (swing and let go) or **Slingshot** (pull back with a live trajectory preview, release to launch), then sink the crumpled-paper ball to upload. Your choice is remembered. Real arc physics with rim and backboard bounces. "Skip" uploads directly, and reduced-motion users get the plain form. | `static/court.js`: pointer-velocity throw, gravity, collision, no libraries |
| **Title detection** | Leave the title blank and CiteSeek reads the real title from the paper instead of showing `1706.03762v7.pdf`. Click a title in the brief to rename it. | PDF metadata as a hint, confirmed by Llama 3.3 from the first page |
| **Scoped search** | Ask one paper or your whole library. | One Vectorize namespace per paper |
| **Follow-up understanding** | "How long did *it* train?" is rewritten into a standalone query before searching. | Llama 3.1 8B query rewriting |
| **Hybrid search** | Each question runs vector search (meaning) and BM25 keyword search (exact words such as model names, datasets and numbers) at once; the two ranked lists are merged with reciprocal rank fusion. | Vectorize + SQLite FTS5 in D1 (`src/keyword.ts`) |
| **Reranking** | The top 20 fused candidates are reranked by a cross-encoder, and the best 6 go to the LLM. | `@cf/baai/bge-reranker-base` |
| **Retrieval evaluation** | 40 fixed questions over 5 public papers, scored for vector, BM25, hybrid, and each with the reranker. Run it at `/eval.html` while signed in. | `static/eval/cases.json`, [docs/EVAL.md](docs/EVAL.md) |
| **Token-aware chunking** | ~350-token, sentence-respecting chunks with overlap. | `src/utils.ts` |
| **Broad questions work** | "What is this paper about?" uses the stored brief as context. | Overviews injected into the system prompt |
| **Persistent chat** | Reload the page and the conversation (and its citations) is still there. | Durable Object with SQLite |
| **Use it from Claude or Cursor (MCP)** | Connect an AI assistant to your library: it can list your papers, search them and read each paper's brief, then answer with citations to your passages. Turn it on with a personal access token from the Account panel. | MCP server at `/mcp` (`src/mcp.ts`), Streamable HTTP, token stored as a SHA-256 hash |

## Architecture

```
 Browser (static/)                       Cloudflare Worker (Hono, src/index.ts)
 ─────────────────                       ──────────────────────────────────────
 PDF → text (pdf.js)  ── POST /api/papers ──►  KV: paper text + metadata
                                               │
                                               ▼
                                   Workflow: PaperIngestionWorkflow
                                   ├─ chunk (token-aware)
                                   ├─ embed (BGE, 768-d) → Vectorize [namespace = paper]
                                   ├─ same passages → D1 FTS5 keyword index (BM25)
                                   ├─ summarize (Llama 3.3) → brief + suggested questions
                                   └─ mark ready
 Question ──────────── POST /api/chat ──►  1. history       ← Durable Object (SQLite)
                                           2. rewrite query ← Llama 3.1 8B
                                           3. retrieve      ← Vectorize top-20 + BM25 top-20 (parallel)
                                              fuse          ← reciprocal rank fusion → top-20
                                           4. rerank        ← BGE reranker → top-6
                                           5. answer        ← Llama 3.3 70B (streamed)
 ◄──────── SSE: meta (sources) · token · token · … · done
```

## How retrieval evolved

Search was built in layers. Each new layer was added because the one before it had a weakness, and the last step was proved with measured numbers rather than assumed.

**Version 1: vector search + reranker.** Each passage and each question is turned into a 768-number embedding (`@cf/baai/bge-base-en-v1.5`). Vectorize finds the passages whose embeddings are closest to the question by **cosine similarity** (the angle between the two vectors; passages below 0.3 are dropped). A cross-encoder reranker (`@cf/baai/bge-reranker-base`) then re-sorts the candidates, and the best 6 go to the LLM.

**The weakness.** Embeddings capture meaning, not exact characters. Questions about a specific number, dataset or model name ("test F1 on SQuAD v1.1", "21,015,324 passages") often came back with passages that were *about* the right topic but did not contain the fact.

**Measuring it.** A fixed test set of 40 questions over 5 public papers (`static/eval/cases.json`, run at `/eval.html`) checks whether the passage containing the answer reaches the LLM's 6 passages. Version 1 managed **78%** when searching one paper and only **53%** across the whole library, and just 52% on exact-fact questions there.

**Version 2: + BM25 keyword search (hybrid).** A second search now runs in parallel: BM25 over SQLite FTS5 in D1, which matches exact words and numbers. The two ranked lists are merged with reciprocal rank fusion (only ranks matter, so cosine scores and BM25 scores never need to be compared), and the reranker picks the best 6 from the combined pool.

![Recall@6 before and after hybrid search: 78% to 93% in one paper, 53% to 88% across the library, 52% to 96% on exact-fact questions](docs/retrieval-before-after.svg)

| | One paper | Whole library | Exact-fact questions (library) |
|---|---|---|---|
| Version 1: vector + reranker | 78% | 53% | 52% |
| Version 2: vector + BM25 + reranker | **93%** | **88%** | **96%** |

Recall@6 on 40 questions, measured 2026-12-21 against the live models. Full results, per-question ranks and limits are in [docs/EVAL.md](docs/EVAL.md).

## Using your library from an AI assistant (MCP)

**What we had.** CiteSeek's search only worked inside its own web app. Someone writing in Claude, or coding in Cursor, who wanted a fact from their papers had to switch tabs, ask CiteSeek, and paste the answer back.

**What was missing.** AI assistants now reach outside tools through the [Model Context Protocol](https://modelcontextprotocol.io) (MCP). Without an MCP server, the library was invisible to them.

**What was added.** CiteSeek is now an MCP server too. The same Worker answers MCP requests at `/mcp`, so the assistant uses the exact search the app uses (vector + BM25, fused, then reranked) on the same private library.

| Tool | What it returns |
|---|---|
| `search_papers` | Up to 6 numbered passages for a question, each with its paper title, across the library or one paper |
| `list_papers` | The papers that are ready to search, with their ids |
| `get_paper` | One paper's summary and key points |

### Demo: Claude Code using the MCP server

![Claude Code is asked to list the user's papers and compare how two of them use attention. It calls CiteSeek's MCP tools 3 times, lists the 7 papers in the library, and answers with a Transformer vs BERT comparison table and 7 numbered citations to passages from both papers](docs/mcp-agent-demo.gif)

*Recorded live on 2026-12-23 (waiting sped up 5x): Claude Code, connected to CiteSeek's MCP server, decides on its own to call the tools 3 times (list the library, then search two papers) and answers with citations to the exact passages.*

**Connect it.** Open **Account → Connect an AI assistant → Create token** (the token is shown once). Then, for example:

```bash
# Claude Code
claude mcp add --transport http citeseek https://citeseek.brindhas110404.workers.dev/mcp \
  --header "Authorization: Bearer csk_..."
```

```json
// Cursor (~/.cursor/mcp.json)
{ "mcpServers": { "citeseek": { "url": "https://citeseek.brindhas110404.workers.dev/mcp",
  "headers": { "Authorization": "Bearer csk_..." } } } }
```

Tested live with Claude Code (above). Cursor and other clients use the same standard MCP connection but have not been tested yet. Clients that only launch local servers (such as Claude Desktop's config file) can reach it through `npx mcp-remote https://citeseek.brindhas110404.workers.dev/mcp --header "Authorization: Bearer csk_..."`.

**Design choices.**
- **Passages, not answers.** The tools return the cited text and let the assistant's own model write the answer. A search costs one embedding and a rerank, with no chat-model call, and the assistant decides how to use the evidence.
- **Stateless.** Every request is one JSON-RPC message with a JSON reply (Streamable HTTP without a server-sent event stream), so there are no sessions to keep and any Worker instance can answer.
- **Private by default.** A token belongs to one user and only reaches that user's papers. Only its SHA-256 hash is stored; making a new token replaces the old one, and **Turn off** disables it at once. The tools are read-only, and searches are capped at 300 an hour per user.
- **Tested.** 4 end-to-end tests cover refusing missing or wrong tokens, the handshake and tool list, searching with citations, one user's token never seeing another user's papers, token replacement and revocation, and the Account panel. Removing the ownership check makes the isolation test fail.

## Getting started

**Prerequisites:** Node.js 18+ and a free [Cloudflare account](https://dash.cloudflare.com/sign-up).

```bash
npm install
npx wrangler login               # opens your browser
npm run setup                    # one time: creates the Vectorize index, KV namespace and D1 database
cp .dev.vars.example .dev.vars   # local settings (Turnstile test keys; email is optional)
npm run dev                      # http://localhost:8787
```

`npm run setup` writes the new KV and D1 ids into `wrangler.toml`. It's safe to re-run: anything that already exists on your account is found by name and reused, never recreated. The first time you run `npm run dev`, Cloudflare may ask you to register a free `workers.dev` subdomain. Follow the link it prints.

> Workers AI and Vectorize always use your real Cloudflare account, even locally (there is no local simulator). KV, Durable Objects and Workflows run locally during `npm run dev`. Everything stays within the free tier for normal use.

### Paper atlas

The globe's data is built once, on your machine, and shipped as static files:

```bash
npm run dev            # keep running in one terminal (used to name the map's regions with Workers AI)
npm run atlas:build    # in another; first run ~30–60 min, re-runs reuse .atlas-cache/
```

Papers come from each venue's own published data: **PMLR** (ICML, AISTATS, COLT, UAI, CoRL, MIDL, L4DC, CLeaR, CHIL, ML4H, Learning on Graphs, AutoML, CoLLAs, ACML), **NeurIPS** (neurips.cc data files; proceedings site for 2018–19), **ICLR** (iclr.cc data files, 2020+), **ACL / EMNLP / NAACL** (ACL Anthology, main tracks), **CVPR / ICCV / WACV** (CVF Open Access), plus recent **arXiv** preprints via OpenAlex, with a share for each of 13 fields. Output goes to `static/atlas/` (git-ignored) and deploys with the app. Settings: `ATLAS_FROM_YEAR` (default 2018), `ATLAS_ARXIV_CAP` (default 40000, split across the fields), `ATLAS_SKIP=cvf,arxiv` (leave sources out), `ATLAS_CVF_ABSTRACTS=0` (skip the ~30k CVF abstract pages), `ATLAS_EMBEDDER=tfidf` (skip the neural model), `ATLAS_REFRESH=1` (re-download). Embeddings are remembered per paper, so adding sources later only embeds the new papers.

**How placement works:** every paper's title + abstract is embedded with `all-MiniLM-L6-v2`, running locally through transformers.js (installed automatically on the first build; no API, no cost). Papers are grouped into a few hundred topics with spherical k-means; topics are spread over the sphere by a force layout seeded from PCA, so related topics are neighbours and each gets area proportional to its size; topics are grouped into colored regions (named by Llama 3.1 8B through the dev server, or by keywords). Inside a topic, papers fill a sunflower pattern ordered by their local PCA direction, so near-identical papers sit side by side.

**Adding a paper:** the server fetches the open-access PDF from a short allowlist of paper hosts (arXiv, OpenReview, NeurIPS/PMLR/ACL proceedings…), never arbitrary URLs, and the browser runs it through the normal upload.

### Turnstile (bot check)

Locally, `.dev.vars` (copied from `.dev.vars.example`) holds Cloudflare's public **test** keys, which always pass and show a small "Testing only" box:

```
TURNSTILE_SITE_KEY=1x00000000000000000000AA
TURNSTILE_SECRET_KEY=1x0000000000000000000000000000000AA
```

Before deploying, create a free widget in the Cloudflare dashboard (**Turnstile → Add widget**, add your `*.workers.dev` hostname) and store its keys (see [Adding secrets](#adding-secrets)):

```bash
npx wrangler secret put TURNSTILE_SITE_KEY
npx wrangler secret put TURNSTILE_SECRET_KEY
```

Leave both unset to turn the check off.

It runs in "interaction-only" mode: real visitors pass silently and only see a checkbox if Cloudflare finds them suspicious. A request that skips the check, the way a bot would, is refused. Tested on the live site on 2026-12-24:

![A curl sign-up request sent straight to the live CiteSeek API without a Turnstile token gets HTTP 400 and "Please complete the human check and try again."](docs/turnstile-bot-blocked.png)

### Accounts and passwords

Accounts live in the D1 database `citeseek-db`, table `users`. Passwords are stored only as salted PBKDF2 hashes, so they can't be read back, only replaced. While developing, D1 is a local SQLite file under `.wrangler/state/`; the deployed app uses a separate database on Cloudflare (dashboard → **Storage & Databases → D1 → citeseek-db → Console**).

```bash
npm run reset-password -- --list                # accounts, and whether each has a recovery key
npm run reset-password -- <username>            # set a new password (asks for it, typing hidden)
npm run reset-password -- <username> --remote   # same, on the deployed database
```

### Sending reset emails

Locally nothing needs setting up: with no email service configured, an email you add is confirmed straight away, "Forgot password?" goes straight to choosing a new password, and anything that would have been emailed is printed in the `npm run dev` terminal. This shortcut only works on `localhost`. To send real emails, pick one:

**Brevo (free, no domain or card needed, 300 emails a day)**
1. Sign up at brevo.com, then add and confirm a sender address (your Gmail is fine) under *Senders, Domains & Dedicated IPs*.
2. Create an API key under *SMTP & API → API Keys*.
3. Locally, add to `.dev.vars`: `BREVO_API_KEY=...` and `EMAIL_FROM=you@gmail.com`. For the deployed app, add the same two as secrets (see [Adding secrets](#adding-secrets)): `.dev.vars` is never uploaded.
4. If Brevo refuses to send from the deployed app, turn off **Security → Authorized IPs** in Brevo: Cloudflare sends from many changing addresses.

Emails from a Gmail address sent through another service are more likely to land in spam; a domain of your own fixes that. A reset link is only sent to an address that has been confirmed; an unconfirmed address gets a confirmation link instead.

**Cloudflare Email Service** (needs your own domain on Cloudflare and the Workers Paid plan): onboard the domain under *Email → Email Sending*, then add to `wrangler.toml`:
```toml
send_email = [{ name = "EMAIL" }]
[vars]
EMAIL_FROM = "no-reply@yourdomain.com"
```

Optional: `APP_URL` sets the address used in emailed links (defaults to the address the request came in on).

### Deploy

```bash
npm run setup          # skip if you already ran it in Getting started
npm run atlas:build    # optional, with `npm run dev` running; otherwise the globe is empty
npm run deploy         # → https://citeseek.<your-subdomain>.workers.dev
```

`npm run deploy` first runs `scripts/deploy-check.mjs`, which stops the deploy if the database isn't set up and warns about anything optional that's missing (email, Turnstile, the atlas), printing the command that fixes each one. Run every command from the project folder (the one with `wrangler.toml`).

The deployed app has its own database, separate from the local one, so create your account again on the live site (and confirm your email there).

### Adding secrets

Settings in `.dev.vars` only apply locally. The deployed app reads them as Cloudflare secrets, which take effect immediately without redeploying. Either way works:

- **Terminal:** run `npx wrangler secret put BREVO_API_KEY` (the setting's **name**), press Enter, then paste the **value** when it asks "Enter a secret value". It should finish with `Uploaded secret BREVO_API_KEY`. If it prints anything else after "Uploaded secret", the name and value were swapped: remove it with `npx wrangler secret delete <that name>`.
- **Dashboard:** Workers & Pages → citeseek → Settings → Variables and Secrets → **Add**, type **Secret**, with the name and value in their own boxes.

`npx wrangler secret list` shows the names that are set. The app uses `BREVO_API_KEY`, `EMAIL_FROM`, `TURNSTILE_SITE_KEY`, `TURNSTILE_SECRET_KEY` and, optionally, `APP_URL`.

### Offline test mode

`npm run dev:mock` runs the full app with deterministic fakes for Workers AI and Vectorize (`test/mock-entry.ts`). It needs no account and is useful for UI work.

## API

All routes except `/api/auth/*`, `/api/atlas/lookup`, `/api/log` and `/mcp` require a signed-in session cookie. `/mcp` takes a personal access token instead.

| Method | Path | Description |
|---|---|---|
| `POST` | `/mcp` | MCP server (JSON-RPC 2.0, Streamable HTTP). Needs `Authorization: Bearer csk_...`. Tools: `search_papers`, `list_papers`, `get_paper` |
| `GET` / `POST` / `DELETE` | `/api/account/mcp-token` | MCP access: status / create a new token (shown once, replaces the old one) / turn off |
| `POST` | `/api/auth/signup` | `{ username, password }` → creates an account and signs in |
| `POST` | `/api/auth/login` | `{ username, password }` → signs in |
| `POST` | `/api/auth/reset` | `{ username, recoveryKey, password }` → sets a new password, returns a new recovery key |
| `POST` | `/api/auth/forgot` | `{ email }` → emails a reset link if a confirmed account uses it (same answer either way) |
| `POST` | `/api/auth/reset-token` | `{ token }` → which account a reset link is for |
| `POST` | `/api/auth/reset-link` | `{ token, password }` → sets the new password from an emailed link |
| `POST` | `/api/auth/verify-email` | `{ token }` → confirms an email address |
| `POST` | `/api/auth/logout` | Ends the session |
| `GET` | `/api/auth/me` | The signed-in user, or 401 |
| `POST` | `/api/account/recovery-key` | `{ password }` → a new recovery key (the old one stops working) |
| `POST` | `/api/account/email` | `{ email, password }` → add or change your email (sends a confirmation link); `""` removes it |
| `POST` | `/api/account/email/resend` | Sends the confirmation link again |
| `GET` | `/api/account/sessions` | Devices you're signed in on |
| `POST` | `/api/account/sessions/revoke` | `{ id }` signs out one device; `{ others: true }` signs out all the others |
| `GET` | `/api/account/export` | Download all your data as one JSON file |
| `POST` | `/api/account/delete` | `{ password, confirm }` → deletes your account and everything in it |
| `POST` | `/api/papers` | Upload (multipart: `text` or `file`, `title`, `filename`) |
| `GET` | `/api/papers?state=active\|archived\|deleted` | List papers in a section, plus counts for each section |
| `POST` | `/api/papers/empty-trash` | Erase everything in Recently deleted now |
| `GET` | `/api/papers/:id` | One paper's metadata and indexing progress |
| `PATCH` | `/api/papers/:id` | `{ title }` to rename, `{ state }` to archive, unarchive or restore |
| `DELETE` | `/api/papers/:id` | Move to Recently deleted; `?permanent=1` erases text, vectors and record now |
| `GET` | `/api/chats?state=active\|archived\|deleted` | Your conversations in a section, each with its paper's title |
| `PATCH` | `/api/chat/:sessionId` | `{ state }` to archive, unarchive or restore a conversation |
| `POST` | `/api/chat` | `{ message, sessionId?, paperId? }` → SSE stream (`meta`, `token`, `done`, `error`) |
| `POST` | `/api/eval/retrieve` | `{ query, paperId?, gold?, goldPaperId? }` → every retrieval stage's top passages, for the evaluation page (own papers only, rate limited) |
| `GET` | `/api/chat/:sessionId` | Conversation history including cited passages |
| `GET` | `/api/atlas/lookup?title=` | Finds a free PDF and abstract for a globe paper (public) |
| `GET` | `/api/atlas/pdf?url=` | Fetches a globe paper's PDF from an allowlisted host |
| `POST` | `/api/log` | Browser error reports (public, rate-limited) |
| `DELETE` | `/api/chat/:sessionId` | Move a conversation to Recently deleted; `?permanent=1` erases it now |

## Project structure

```
src/
  index.ts         API routes, streaming chat endpoint, account routes, error logging, cron entry
  mcp.ts           MCP server for AI assistants (tools, JSON-RPC, access tokens)
  rag.ts           embeddings, query rewriting, two-stage hybrid retrieval + reranking, prompts
  keyword.ts       BM25 keyword index (D1 FTS5), query building, reciprocal rank fusion
  workflow.ts      durable ingestion pipeline (chunk → embed → summarize → paper index)
  chat-session.ts  Durable Object: conversation memory in SQLite
  chats.ts         conversation helpers shared by routes and cleanup
  auth.ts          sign-up, sign-in, sessions + devices, recovery keys, auth middleware
  email.ts         account email, confirmation and reset links, change notices
  mail.ts          sends email (Cloudflare Email Service, Brevo, or the dev terminal)
  doccheck.ts      "is this a research paper?" check on upload
  resolve.ts       finds free PDFs and abstracts for globe papers (arXiv, Semantic Scholar, OpenAlex)
  maintenance.ts   daily cleanup job (expired trash, sessions, links, leftover vectors)
  db.ts            D1 schema (auto-created + migrations), papers, archive/trash, conversations
  guard.ts         rate limits, password rules, Turnstile
  utils.ts         text cleaning, token-aware chunking
static/
  index.html, styles.css
  js/              the app, one file per area (core, library, upload, chat, views, auth, account, atlas, boot)
  pdf-reader.js    column-aware PDF text extraction, header/footer removal, OCR for scans
  globe.js         the paper atlas (Three.js)
  court.js         the shoot-to-index upload game
  report.js        sends browser errors to the server logs
scripts/           build-atlas, setup, deploy-check, reset-password
test/e2e/          end-to-end tests (npm test)
test/mock-*.ts|mjs offline fakes for Workers AI, Vectorize and the atlas sources
```

## Tests

```bash
npx playwright install chromium   # once per machine
npm test                          # 27 end-to-end tests, fully offline (about 2 minutes)
```

The tests start the app in offline mode (`test/wrangler.mock.toml`: Workers AI and Vectorize are faked, rate limits are relaxed) and drive a real browser through sign-up, password resets, uploads and the paper check, asking questions and opening citations, whole-library search, archive and Recently deleted, devices, data export, account deletion, the globe (if an atlas is built), PDF column handling, hybrid search (keyword matches, per-user isolation, the evaluation page), the MCP server (tokens, tools, per-user isolation) and the cleanup job.

GitHub Actions runs the type check and these tests on every push (the badge at the top). The 3 globe tests skip themselves there, because the paper atlas is built locally and not committed.

## Design decisions

- **Two-stage library search.** Each paper also gets one "summary vector" (title + brief) in a per-user index. A whole-library question first picks the ~8 most relevant papers from that index, then searches passages only in those, so it costs two searches whether you have 10 papers or 1,000. Papers without a summary vector yet are always searched, and older papers get one in the background.
- **PDFs read like a person would.** Two-column pages are detected from text positions and read column by column; running headers, footers and page numbers are dropped; hyphenated words are rejoined; scanned PDFs are recognized with OCR (loaded only when needed).
- **The globe loads in pieces.** Visitors download one ~3 MB file; titles come in 2,000-title chunks when hovered, and search loads only the word-index pieces for the words typed.
- **Observability and cleanup.** Server errors and browser errors are logged as structured events (Workers Logs). A daily cron job empties expired trash for every user (not just those who visit), clears old sessions and links, and retries any passages Vectorize refused to delete.

- **Hybrid search, measured.** Vector search finds passages that mean the same thing as a question but can miss exact strings such as "SQuAD v1.1" or "21M documents"; BM25 finds those. Both run in parallel and are merged with reciprocal rank fusion (only ranks matter, so cosine scores and BM25 scores never have to be compared). Whether it helps is measured, not assumed: on 40 fixed questions, the answer passage reaches the LLM's top 6 for 93% of questions versus 78% with vector search + reranker alone (88% vs 53% when searching the whole library). Details in [docs/EVAL.md](docs/EVAL.md). Papers added before keyword search existed are indexed the first time they are searched.

- **Workflows for ingestion.** Embedding a long paper is many API calls. Each batch is a checkpointed `step.do()`, so a failure at batch 7 resumes at batch 7 instead of starting over.
- **Namespaces instead of metadata filters.** Vectorize namespaces scope a search to one paper without needing a metadata index created ahead of time.
- **Durable Objects for chat.** A conversation needs ordered, strongly consistent writes; a per-session SQLite database co-located with compute fits better than eventually-consistent KV.
- **D1 for accounts and paper records; KV for paper text.** Users, sessions, paper metadata (including archive/deleted state) and the conversation list need queries ("this user's archived papers"), so they live in D1's SQLite. Full paper text is large, written once and read rarely, so it stays in KV. Both are free with no card required.
- **Per-paper namespaces double as tenant isolation.** Searches only ever query the namespaces of the signed-in user's own active papers, so one account can never retrieve another's passages, and archived or deleted papers drop out of search automatically.
- **Friendly errors, without the risk.** Sign-in says "No account with that username" instead of a vague "wrong username or password". That reveals which usernames exist, but sign-up has to reveal that anyway, and per-account lockouts, per-address limits and Turnstile make the knowledge useless for guessing passwords.
- **Chats are keyed by user.** Each conversation's Durable Object is addressed as `userId:sessionId`, so a guessed session id can't open someone else's history.
- **Citations as a first-class feature.** An answer is only as useful as your ability to check it, so sources travel with every answer and are stored with the message.
