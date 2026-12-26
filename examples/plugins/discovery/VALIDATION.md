# Discovery 1.1 validation

## Recommendation quality

Run `node test/discovery/evaluate.cjs`. The fixture contains 24 authored queries and 72 fictional records, including sparse tags, same-genre distractors, cross-genre analogues, history, mystery, romance, nonfiction and multiple fantasy and science fiction subgenres. Each source has one grade-2 and one grade-1 match. Other records are treated as irrelevant. No generative judge is involved. Linear gain is used for normalized discounted cumulative gain. Precision@3 cannot exceed 2/3. The random ordering and synthetic popularity values are deterministic.

| Scorer | Precision@3 | Recall@3 | NDCG@3 | MRR | Authors@3 | Coverage |
|---|---:|---:|---:|---:|---:|---:|
| Random | .028 | .042 | .030 | .107 | 2.79 | .819 |
| Genre | .194 | .292 | .232 | .440 | 2.46 | .389 |
| Synthetic popularity | .028 | .042 | .036 | .124 | 3.00 | .056 |
| Previous | .458 | .688 | .581 | .875 | 2.63 | .681 |
| Current | .583 | .875 | .888 | .972 | 2.79 | .722 |

This compares pure feature scoring on a small exhaustive pool with the previous rank.js frozen in test/discovery/previous.cjs. It omits retrieval cutoffs, live IDF, progress, series consolidation, exposure and diversity. Overlapping words and artificially correlated fields favor lexical methods. Neither real-world user benefit nor commercial parity follows from these results. No real-model quality comparison was performed. Mock embeddings establish reachability and fallback only.

- Dungeon Clock returned Guild Reset, Last Level and Rose Spy. The two intended matches came first.
- Stone Steps returned Rising Fist, Jade Rank and Burning Court. The two intended matches were reversed.
- Crownfall returned Clock Chapel, Copper Uprising and Burning Court. The sparse target Dragon Regency was missed. Short descriptions, shared authors and a common rebellion theme remain difficult.

## Performance

Local Linux development host, AMD Ryzen 5 7500X3D, Node 24.21.0, SQLite WAL, temporary disk storage. Single runs, concurrent system activity uncontrolled. These are measurements of the development revision during implementation, before final diagnostics and title lookup changes.

`scale.cjs` builds the plugin index in 64-document transactions, including generated 128-dimensional normalized vectors, six LSH tables and jobs. It uses short repeating descriptions, missing text, variable author frequencies and synthetic series. For each size it averages 40 single-source probes per strategy and 40 individual revision writes. Cumulative elapsed includes earlier probes. The 100k run used about 22.8 user and 5.9 system CPU seconds. RSS is process memory at sampling time. DB page allocation excludes WAL, ABS, and the optional provider response cache. Embedding model inference is excluded.

| Documents | Elapsed s | Term ms | Semantic ms | Revision ms | RSS MiB | DB MiB |
|---:|---:|---:|---:|---:|---:|---:|
| 1,000 | .43 | 2.88 | 1.21 | .78 | 69 | 3.7 |
| 10,000 | 4.21 | 1.20 | 1.54 | .27 | 111 | 36.3 |
| 25,000 | 10.87 | 1.32 | 1.87 | .30 | 112 | 92.2 |
| 100,000 | 48.94 | 1.41 | 2.72 | .62 | 128 | 373.4 |

The separate Chrome fixture creates actual ABS models and preloads conventional postings for all but 25 starter books before plugin enable. Reconciliation runs while an authenticated administrator opens home and queries the book endpoint. The first attempt using an unindexed starter book returned an empty shelf at 10k because its neighbours were still missing. Measurements below use a pre-indexed source. Each row is a fresh server. Times include browser, loopback, authentication, live ORM hydration and ranking. Five subsequent calls may reuse candidate IDs but are not full response cache hits. The concurrent column is wall time for three parallel same-account shelf calls and one library request. The 100k data preparation took 122 seconds including database inserts. It does not measure a normal complete initial scan.

| ABS items | Initial ms | Next five ms | Concurrent ms |
|---:|---:|---|---:|
| 1,000 | 158 | 181, 121, 106, 72, 87 | 337 |
| 10,000 | 282 | 188, 109, 67, 97, 83 | 176 |
| 25,000 | 109 | 454, 45, 33, 35, 41 | 100 |
| 100,000 | 1,526 | 94, 81, 70, 78, 68 | 167 |

The 100k cold and one 25k repeat exceeded targets. Long descriptions, many-to-many joins, real concurrent users, listening playback, restart recovery under load, external provider throughput and sustained p95 latency remain unmeasured. The 150 ms scan throttle alone adds about four minutes per 100k items. Synchronous SQLite and serialized reader dispatch can delay other work. A companion service was deferred because the timing evidence does not isolate inference as the bottleneck. Existing external inference endpoints can run independently.

## Tests and security

- Server suite passed with 594 passing and 15 pending. Discovery has 12 additional tests covering real plugin activation, SQLite and Sequelize, restricted items, permission changes, deletions, reader isolation, opt-in semantic retrieval without lexical overlap, invalid AI ranks, model and dimension separation, live updates, persistent jobs, profiles, diversity, series, normalization, provider matching, query filters and Vue compilation.
- Chrome passed desktop and 390-pixel viewport checks in an isolated generated ABS client. Login, shelves, preferences, trace, manual refresh, keyboard access to overflow, touch opening feedback, dismissal, empty query, injected HTTP 503 recovery, item and series pages and plugin settings were exercised. Browser color scheme emulation does not verify every theme. NanoHive was unavailable. No real mobile hardware, screen reader or screenshot-based layout comparison was used.
- No paid services or production data were used. Trusted in-process code has full host privileges. The reader endpoint must remain behind library middleware. Membership and explicit/tag rules are checked on live objects. Candidate IDs alone grant no access. Scope and item changes during an in-flight request do not have transactional snapshot guarantees. Administrator statistics are server operational data. Cached catalog counts and term frequencies can influence retrieval. External model input is untrusted, output is limited to numeric vectors and validated positions, and model text never drives actions. Only install trusted providers. Configure network egress outside ABS if administrators should not reach internal endpoints.

## Original acceptance checklist

| # | Finding | Status |
|---|---|---|
|1|Trusted manual installation tested through manager|Met|
|2|Standalone without containers or AI|Met|
|3|Synthetic relevance improves, production taste unvalidated|Partial|
|4|Home discovery book and series shelves|Met|
|5|Book detail related books and series|Met|
|6|Series page related series|Met|
|7|Series grouping by ABS ID, ambiguous duplicate records remain|Partial|
|8|Whole-number entry preference with incomplete-order fallback|Partial|
|9|Independent completion modes|Met|
|10|Configurable diversification|Met|
|11|Account and library scoped profiles|Met|
|12|Live ABS access checks and scoped hydration|Met|
|13|Deleted, missing and invalid items filtered on request|Met|
|14|Sparse fields tolerated, weak signals can return empty|Met|
|15|Existing BookFinder provider path|Met|
|16|Nonblocking optional enrichment|Met|
|17|Plugin-owned data, no source metadata edits|Met|
|18|Incremental hooks plus daily repair, bulk changes can lag|Partial|
|19|Cached candidate IDs and inference without waiting for providers|Met|
|20|Rotation on request and fresh progress, no live tab updates|Partial|
|21|Manual refresh|Met|
|22|Deterministic order within rotation unless evidence changes|Met|
|23|Explicit positive and negative preference evidence|Met|
|24|Admin indexing and metadata controls, incomplete maintenance|Partial|
|25|Independent embedding and chat endpoints, no trait extraction or AI prose|Partial|
|26|AI restricted to hydrated choices|Met|
|27|Conventional fallback tested with invalid responses|Met|
|28|Reader AI opt-in separate from catalog consent|Met|
|29|No companion dependency, no companion image|Met|
|30|Trace and job statistics, limited error detail|Partial|
|31|Five synthetic baseline comparisons, no live AI comparison|Partial|
|32|Executed suites passed, pending tests remain|Partial|
|33|Disk and API measurements through 100k, limited workload diversity|Partial|
|34|Setup, operation, upgrades and development documentation|Met|

Outstanding enhancements include provider connection testing, independent concurrency budgets, per-library rebuild and cancellation controls, full cache lifecycle management, inferred characteristics, natural-language reasoning beyond the documented grammar, collaborative signals, explicit personal rating integrations, real listening holdouts, a worker or companion deployment and NanoHive validation.
