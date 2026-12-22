# Retrieval evaluation

How often does CiteSeek's search put the passage that answers a question into the 6 passages the LLM sees? This page explains the test and records results.

## What is measured

- **Question set:** 40 fixed questions over 5 public papers (`static/eval/cases.json`). All 5 are on CiteSeek's globe, so they can be added with **Add to my library**.

  | Paper | arXiv |
  |---|---|
  | BERT: Pre-training of Deep Bidirectional Transformers for Language Understanding | 1810.04805 |
  | Retrieval-Augmented Generation for Knowledge-Intensive NLP Tasks | 2005.11401 |
  | Dense Passage Retrieval for Open-Domain Question Answering | 2004.04906 |
  | Sentence-BERT: Sentence Embeddings using Siamese BERT-Networks | 1908.10084 |
  | LoRA: Low-Rank Adaptation of Large Language Models | 2106.09685 |

- **Two kinds of question.** *Exact* questions (22) name a specific term, number or identifier ("What test F1 does BERT get on SQuAD v1.1?"). *Paraphrase* questions (18) are worded differently from the paper ("How can the model's world knowledge be updated without retraining it?").
- **Gold phrase.** Each question has a short phrase from the sentence that answers it (for example `test f1 to 93.2`). Every phrase was checked against the paper's text when the set was written. A retrieved passage is a hit if it contains the phrase, after lowercasing and normalizing quotes, dashes and spaces.
- **Sanity check.** Before scoring, the page asks the server whether the phrase appears anywhere in *your* stored copy of the paper. If PDF extraction changed the wording, the question is excluded and listed, so a data problem is never counted as a retrieval miss.

## Methods compared

| Method | What it is |
|---|---|
| Vector search | Vectorize, BGE base embeddings, top 20 above a 0.3 cosine floor |
| BM25 keyword search | SQLite FTS5 in D1, Porter stemming, top 20 |
| Hybrid | Both lists merged with reciprocal rank fusion (k = 60) |
| Vector + reranker | The previous production pipeline: vector top 20, BGE reranker, top 6 |
| Hybrid + reranker | The current production pipeline: fused top 20, BGE reranker, top 6 |

## Metrics

- **Recall@k:** share of questions where an answer passage is in the top k. Recall@6 is the main number, because 6 passages go to the LLM.
- **MRR@10:** mean of 1 / rank of the first answer passage (0 if not in the top 10). Higher means the answer comes earlier.

## How to run

1. Add the 5 papers to your library and wait until each one is ready.
2. While signed in, open `https://<your-citeseek>/eval.html`.
3. Choose a scope: each question searches only its own paper, or the whole library (harder, because the right paper has to be picked too).
4. Click **Run evaluation**, then **Copy results as Markdown** and paste them below.

Each question makes one request that runs one embedding and two reranks on Workers AI. The endpoint is for signed-in users, only searches their own papers, and is rate limited.

## Limits

- 40 questions on 5 papers is a small set. Differences of one or two questions (2.5% to 5%) are within noise.
- Questions were written by one person who knew the papers, which may favour some wording.
- Gold phrases test whether the right passage was retrieved, not whether the final answer was correct.

## Results

Run on 2026-12-21 against the deployed app (live Workers AI models), 40 questions (23 exact, 17 paraphrase) over the 5 papers. No questions were excluded (every gold phrase was found in the ingested text) and no requests failed.

### Scope: each question searches its own paper

| Method | Recall@1 | Recall@3 | Recall@6 | MRR@10 | Exact @6 | Paraphrase @6 |
|---|---|---|---|---|---|---|
| Vector search | 33% | 50% | 60% | 0.44 | 61% | 59% |
| BM25 keyword search | 63% | 78% | 88% | 0.73 | 91% | 82% |
| Hybrid (vector + BM25, RRF) | 45% | 55% | 80% | 0.55 | 83% | 76% |
| Vector + reranker (before) | 60% | 70% | 78% | 0.67 | 83% | 71% |
| **Hybrid + reranker (now)** | **68%** | **80%** | **93%** | **0.76** | **100%** | **82%** |

### Scope: each question searches the whole library (6 papers)

| Method | Recall@1 | Recall@3 | Recall@6 | MRR@10 | Exact @6 | Paraphrase @6 |
|---|---|---|---|---|---|---|
| Vector search | 25% | 40% | 50% | 0.35 | 48% | 53% |
| BM25 keyword search | 60% | 75% | 83% | 0.69 | 87% | 76% |
| Hybrid (vector + BM25, RRF) | 38% | 50% | 70% | 0.49 | 70% | 71% |
| Vector + reranker (before) | 45% | 48% | 53% | 0.47 | 52% | 53% |
| **Hybrid + reranker (now)** | **68%** | **80%** | **88%** | **0.75** | **96%** | **76%** |

### What this shows

- The new pipeline (hybrid + reranker) puts the answer passage in the LLM's 6 passages for 93% of questions (per paper) versus 78% before; across the whole library, 88% versus 53%.
- Exact-fact questions gain the most: 100% vs 83% per paper, 96% vs 52% across the library.
- Hybrid fusion alone (no reranker) is worse than BM25 alone on this set; the gain comes from giving the reranker a better candidate pool.
- On this question set, BM25 alone beats vector search, partly because many questions reuse the paper's own terms. Paraphrase questions narrow the gap but do not close it.
- Still missed by the new pipeline: LoRA inference latency (l3), LoRA attention matrices (l8), Sentence-BERT vs averaged GloVe (s6).

### Limits

40 questions over 5 papers is a small set written by one person, so a single question moves Recall by 2.5 points. Treat differences of a few points as noise. Numbers can shift when Workers AI models are updated.
