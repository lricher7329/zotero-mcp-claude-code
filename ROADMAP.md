# Zotero MCP for Claude Code — Roadmap

> Living plan and current development state. Updated as milestones progress.
> Workflow: project-workflow skill (`~/.claude/skills/coding/skills/project-workflow/SKILL.md`).
> Status legend: `[ ]` planned · `[~]` in progress · `[x]` complete.

## Current State

- **Tier:** C — Direct (solo tooling; remote CI is the tag-triggered release workflow only)
- **Local check:** `cd zotero-mcp-plugin && npm run check` (Prettier + ESLint, build + `tsc`, Mocha unit tests in Node)
  (`npm test` is scaffold's in-Zotero runner; it launches a second Zotero and is not part of the gate)
- **Released:** v1.10.2 (2026-12-09) — `pdf_queue_status` and `request_pdf` report what holds the PDF queue (`hold`), as told by the browser extension. Before that, v1.10.1 (2026-12-03) — PDFs requested from the card are fetched first, and library status reports an item's place in the queue. Before that, v1.10.0 (2026-12-03) — list tools for agents (`check_identifiers`, `capture_references`, `export_bibtex`) and the fix for requests of 4 to 8 KB (M7). Before that, v1.9.1 (2026-12-03) — `pdfFile` endpoint for the card's first-page picture. Before that, v1.9.0 (2026-12-03) — PDF queue, `capture_reference`, and the endpoints for the connector's on-page card (M5 and M6); relicensed to AGPL-3.0-or-later. Before that, v1.8.10 (2026-10-08) — per-session rate limits on loopback, reconnect reserve, global burst 120 → 240. Before that, v1.8.9 (2026-10-05) — M3 Zotero 10 native features; includes M2 (v1.8.8 tag was never published: GitHub Actions outage). v1.8.7 added Zotero 10 support
- **Active milestone:** none. M7 shipped in v1.10.0
- **Branch:** `main`
- **Next step:** none scheduled in this repo. Candidates: an option for `export_bibtex` to leave tags out of `keywords`; items in `IDEAS.md`. In `~/Code/tools/claude-research`, simplify the `literature-discovery` and `check-claims` skills to use the list tools
- **Updated:** 2026-12-09

## Milestones

### M1 — Zotero 10 compatibility  `[x] complete`
Branch: `main` · Merged: 2026-10-05 · Release: v1.8.7
- [x] Phase 1.1 — Raise `strict_max_version` to `10.*` (manifest, `prepare-release.js`, `update.json`, `update-beta.json`)
- [x] Phase 1.2 — Replace removed `OS.File.stat` with `IOUtils.stat` in `itemFormatter.ts`
- [x] Phase 1.3 — Update compatibility docs (README, CLAUDE.md files, AUTO_UPDATE_GUIDE)
- [x] Phase 1.4 — Release v1.8.7; verify port 23120, `initialize`, `search_library`, `get_item_details` on Zotero 10.0.5

### M2 — Tooling refresh  `[x] complete`
Branch: `main` (worked in `claude/plugin-version-check-6fff38` worktree) · Merged: 2026-10-05 · Release: v1.8.8
- [x] Phase 2.1 — `zotero-plugin-scaffold` 0.8.0 → 0.9.2, `zotero-types` beta → 4.1.3, `zotero-plugin-toolkit` beta → 6.0.0 (`ZoteroToolkit` now imported from `zotero-plugin-toolkit/ztoolkit`; 6.0 drops Prompt manager / plugin + debug bridges / toolkit global — none were used); stricter types surfaced a real bug — `annotationSortIndex` is a zero-padded string, was sorted as a number (NaN / string concatenation) — fixed with regression tests
- [x] Phase 2.2 — Local tests: `npm run test:unit` (Mocha + tsx in Node, mocked Zotero globals) is the runnable suite; scaffold's `npm test` stays out of the gate
- [x] Phase 2.3 — `npm run check` = lint + build/type check + unit tests; release workflow now runs unit tests and uses Node 24 (scaffold 0.9 requires Node ≥ 22.8)
- [x] Phase 2.4 — Root-level docs deliberately left outside the Prettier gate (formatting them is ~200 lines of table-alignment churn); plugin lint scope is `zotero-mcp-plugin/` only
- [x] Phase 2.5 — Smoke-tested on Zotero 10.0.5: `initialize`, `tools/list` (50), `get_annotations` order matches DB `sortIndex`
- [x] Phase 2.6 — Disable closes port 23120 and re-enable restores it (shutdown path OK). The orphaned server seen 2026-10-05 13:35 came from reinstalling over the same version with the old build; not retested — revisit only if it recurs

### M3 — Zotero 10 native features  `[x] complete`
Branch: `main` (worked in `claude/plugin-version-check-6fff38` worktree) · Merged: 2026-10-05 · Release: v1.8.9. All features detect Zotero 10 at runtime; Zotero 7–9 keep current behaviour.
- [x] Phase 3.1 — Full text on Zotero 10: `Zotero.Fulltext.getItemContent` was removed, so PDF text silently fell back to a 30 s extraction that timed out (`get_content`, `search_fulltext`). Now reads Zotero's `.zotero-ft-cache` via `getItemCacheFile` (Zotero 7–10); library-wide `search_fulltext` narrows candidates with Zotero's search index instead of scanning 1,000 items (live: 9.5 s, was > 60 s). Real text then exposed a cubic-time sentence scorer (`intelligentContentProcessor` TF-IDF/TextRank): `get_content` on a 200 KB paper took 130 s; rewritten to tokenize once and precompute row sums — 0.6 s in Node, ~98% same output, perf regression test added. Live on Zotero 10.0.5: `get_content` 1.1 s (all 202,771 chars), `search_fulltext` per-item and library-wide 0.0–0.1 s
- [x] Phase 3.2 — Undoable MCP writes: label saves with Zotero's own `undo-action-*` messages (`undoSupport.ts`) so edits, tags, collection moves, related items, restore, and replace-trash can be undone with Cmd/Ctrl+Z; batches are one undo step. Creates and permanent deletes stay non-undoable (Zotero limitation). Live: `add_tags` via MCP, then Cmd+Z in Zotero removed the tag
- [x] Phase 3.3 — Richer `search_library`: structured `conditions` tree → Zotero 10 condition groups (`groupStart`/`groupEnd` + per-group `joinMode`, optional group `resultLevel`), top-level `resultLevel`, `isEmpty`/`isNotEmpty` (`searchConditions.ts`). Wrapped in one group so it never changes how other filters combine; Zotero 7–9 accept a flat all-joined list and reject the rest with "requires Zotero 10"; bad input → MCP invalid-params. Live on Zotero 10.0.5 (all < 0.2 s): `isEmpty` abstract (1,422), `numAnnotations > 0`, same-annotation group (yellow + text → 1, wrong colour → 0), any-group, `resultLevel` annotation/attachment, invalid operator → -32602. Child results now carry `itemType`, annotation text/colour/page, and parent item key/title (were "No Title") — verified live
- [x] Phase 3.4 — Released v1.8.9 (3.1–3.3 plus everything from the unpublished v1.8.8)

### M4 — Write operations via Zotero web API  `[ ] deferred`
- Deferred 2026-10-05: only pays off for writes while Zotero is closed, unsynced group libraries, or remote machines — none needed now. Zotero 10's local API writes (port 23119) don't cover those cases either (Zotero must run; loopback only)

### M5 — PDF queue  `[x] complete`
Branch: `milestone/pdf-queue`. Plan: `.claude/plans/plan-lite-2026-12-02.md` (Milestone B). Companion: the connector fork `lricher7329/zotero-connectors`, branch `milestone/pdf-queue`, which fetches queued PDFs through the library proxy.
- [x] Phase 5.1 — Queue core (`pdfQueue.ts`): persisted to `zotero-mcp-pdf-queue.json` in the data directory; 3 attempts, 10-minute claim timeout, 14-day retention, 500 pending cap
- [x] Phase 5.2 — Connector endpoints on Zotero's port 23119 (`pdfQueueEndpoints.ts`): `/connector/pdfQueue/next`, `/attach`, `/fail`; attach only for a claimed entry, and the saved file must start with `%PDF-`
- [x] Phase 5.3 — MCP tools: `list_items_missing_pdf`, `pdf_queue_status` (read), `request_pdf` (write scope `import`); unit tests in `test/pdfQueue.test.ts`
- [x] Phase 5.4 — Manual check in a running Zotero (2026-12-02, connector fork at `90dd277`): `request_pdf` for two items, both attached with Chrome open — one open-access paper fetched straight from the publisher (`UUS5T2Z6`), one paywalled Elsevier paper fetched from ScienceDirect through the library proxy (`BWZS376J`). Not run: a third item, and a request made with Chrome closed
- [x] Phase 5.5 — `capture_reference` tool (`captureReference.ts`, scopes `metadata` + `import`): DOI, PMID, arXiv ID or ISBN → existing item reused, else Zotero's own lookup → PDF queued. Tried in a running Zotero 2026-12-02 (`HC7RFBX8` created by DOI and its PDF fetched; a PMID duplicate found and fixed). Merged 2026-12-02
- [x] Phase 5.6 — Release: v1.9.0 (2026-12-03)

### M6 — Endpoints for the connector's on-page card  `[x] complete`
Branch: `milestone/page-panel`. Plan: `.claude/plans/plan-lite-2026-12-02-2.md` (Milestone F). Companion: connector fork branch `feature/page-panel`, which draws the card. All on Zotero's own connector port (23119).

- [x] `POST /connector/libraryStatus` — is this exact DOI or PMID in the library, with its PDF and queue state (`libraryStatusEndpoint.ts`, lookup shared with `capture_reference` in `libraryLookup.ts`). Seen working in Chrome 2026-12-02
- [x] `POST /connector/pdfQueue/request` — queue one item's PDF, same checks and scope as `request_pdf`. Unit tests only
- [x] `POST /connector/openItem` — open a PDF in the reader or select an item. Unit tests only
- [x] `POST /connector/itemFiling` — read and change an item's collections and tags (`itemFilingEndpoint.ts`, scopes `collections` and `tags`). Unit tests only
- [x] `POST /connector/tagSearch` — the library's tags matching typed text, for the card's tag box (`itemFilingEndpoint.ts`, read-only). Unit tests only
- [x] Tried from the card in Chrome by the owner (2026-12-03: filing, tag search and removal, open PDF); released in v1.9.0
- [x] `itemFiling` accepts `removeTags` and lists only hand-added tags
- [x] `POST /connector/pdfFile` — one library PDF's bytes (base64, up to 20 MB) for the card's first-page picture (`pdfFileEndpoint.ts`, read-only). Unit tests only; released in v1.9.1

### M7 — Agent batch tools and fixes  `[x] complete`
Branch: `milestone/agent-batch-tools` · Release: v1.10.0 (2026-12-03). Plan: `.claude/plans/plan-lite-2026-12-03.md`. Gaps recorded by the `literature-discovery` and `check-claims` skills in `~/Code/tools/claude-research`.

- [x] Phase 7.1 — Requests of about 4 to 8 KB fail after 10 seconds with "Parse error" (seen as `add_note` failing on a long note): read the request as bytes and decode once
- [x] Phase 7.2 — `check_identifiers`: which of these identifiers are in the library, one compact row each
- [x] Phase 7.3 — `capture_references`: capture a list of identifiers in one call
- [x] Phase 7.4 — `add_note` can file a standalone note in a collection
- [x] Phase 7.5 — `search_fulltext`: `maxMatchesPerItem`, and each searched item's text status
- [x] Phase 7.6 — `pdf_queue_status`: counts only by default
- [x] Phase 7.7 — `citationKey` from Zotero's own field; `export_bibtex`
- [x] Phase 7.8 — Tried in a running Zotero 10 on 2026-12-03 (build installed over v1.9.1): requests of 4,641, 6,141 and 8,141 bytes answer at once; `check_identifiers` (held with PDF, held and queued, not held, not an identifier, repeat); `export_bibtex` for three items; `citationKey` in `get_item_details`; `search_fulltext` with `maxMatchesPerItem: 60` showed all 48 matches and marked an item with no PDF as `no_full_text`; `pdf_queue_status` with no arguments is counts only; a 5,308-character note filed in a collection saved whole (then trashed); `capture_references` with held papers, a repeat and an unknown DOI. That run showed an unknown DOI came back as an error, not `not_found`: fixed, in `capture_reference` too. **Not tried live:** `capture_references` creating a new item (same code path as `capture_reference`), `export_bibtex` by collection or as BibLaTeX. Released as v1.10.0
- Note for a later change: `export_bibtex` puts an item's tags in the entry's `keywords` field, as Zotero's export does. A draft's `references.bib` would carry them

## Detail Documents

- [README.md](README.md) — install, client setup, tools, auth, write scopes
- [AUTO_UPDATE_GUIDE.md](AUTO_UPDATE_GUIDE.md) — Zotero auto-update manifest and release assets
- [zotero-mcp-plugin/CLAUDE.md](zotero-mcp-plugin/CLAUDE.md) — release process and version-file checklist
- [IDEAS.md](IDEAS.md) — unscoped ideas backlog

## Changelog

- 2026-12-09 — v1.10.2 released: `hold` in `pdf_queue_status` and `request_pdf` (`POST /connector/pdfQueue/hold` from the connector fork's sign-in step; kept in memory, cleared when the extension next asks for work, marked stale after 15 minutes without a report); `SERVER_INFO_VERSION` corrected (v1.10.1 reported 1.10.0); `npm run check`: 248 tests
- 2026-12-03 — v1.10.1 released: hand-requested PDFs fetched first (`priority` on queue entries, set only by `/connector/pdfQueue/request`); `queuePosition` and `queueWaiting` in library status; `npm run check`: 235 tests
- 2026-12-03 — v1.10.0 released: M7 (`check_identifiers`, `capture_references`, `export_bibtex`, `add_note` into a collection, `search_fulltext` match options, shorter `pdf_queue_status`, the 4 to 8 KB request fix); `npm run check`: 231 tests
- 2026-12-03 — v1.9.1 released: `POST /connector/pdfFile` for the card's first-page picture; `npm run check`: 207 tests
- 2026-12-03 — v1.9.0 released: M5 (PDF queue, `capture_reference`) and M6 (card endpoints, with tag search and removal); `npm run check`: 199 tests
- 2026-12-02 — `capture_reference` built (`npm run check`: 176 tests); queue now tries untried entries first; `request_pdf` and `capture_reference` added to the write rate limit
- 2026-12-02 — M5 Phase 5.4 passed for two papers after a series of connector fixes found in live testing (alarm listener, EZproxy `url=` encoding, forwarding addresses, ScienceDirect route, tab download); no plugin code changed
- 2026-12-02 — Relicensed to AGPL-3.0-or-later (upstream MIT portions keep their notice in `LICENSE-MIT`). M5 started: PDF queue core, connector endpoints and three MCP tools built; `npm run check` passes; not yet run inside Zotero
- 2026-10-05 — ROADMAP created; M1 (Zotero 10 compatibility) complete, v1.8.7 released
- 2026-10-05 — M2 started; phases 2.1–2.4 done, Zotero 10 smoke test pending
- 2026-10-05 — M2 complete (toolkit 6.0.0, scaffold 0.9.2, `npm run check`, annotation-order fix); landed on `main`; released as v1.8.8
- 2026-10-05 — M3 redefined as Zotero 10 native features (fulltext fix, undoable writes, richer search); web-API writes moved to M4 (deferred)
- 2026-10-05 — M3 complete (fulltext on Zotero 10, sentence-scoring speed-up, undoable writes, structured search); released as v1.8.9. v1.8.8 left tagged but unreleased
- 2026-10-05 — Claude Desktop verified end to end with v1.8.9 via `mcp-remote` (stdio bridge; Custom Connectors can't reach localhost); README row → Tested: Yes, setup section added
