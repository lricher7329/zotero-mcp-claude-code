# Zotero MCP for Claude Code

A Zotero plugin that exposes your library to AI assistants via the [Model Context Protocol](https://modelcontextprotocol.org/) (MCP). This fork adds Claude Code compatibility and write operations.

[![GitHub](https://img.shields.io/badge/GitHub-zotero--mcp--claude--code-blue?logo=github)](https://github.com/lricher7329/zotero-mcp-claude-code)
[![Zotero](https://img.shields.io/badge/Zotero-7--10-green?style=flat-square&logo=zotero&logoColor=CC2936)](https://www.zotero.org)
[![Version](https://img.shields.io/badge/Version-1.10.2-brightgreen)]()
[![License](https://img.shields.io/badge/License-AGPL--3.0--or--later-blue)](./LICENSE)

> **Note:** This fork has been developed and tested with **Claude Code**, **Claude Desktop**, and **Codex** on **Zotero 7–10 for macOS** (latest macOS). The plugin manifest declares compatibility with Zotero 7, 8, 9, and 10. It uses standard MCP over Streamable HTTP, so it should work with any MCP-compatible client and platform, but other clients and operating systems have not been tested by this fork's author.

---

## What it does

The plugin runs an MCP server inside Zotero that AI clients connect to over HTTP. No separate server process needed.

```
AI Client  <--Streamable HTTP-->  Zotero Plugin (integrated MCP server)
```

Your AI assistant can then search your library, read PDFs, extract annotations, create items, manage collections, and more.

## Quick start

### 1. Install the plugin

Download the latest `.xpi` from the [Releases page](https://github.com/lricher7329/zotero-mcp-claude-code/releases) and install it in Zotero via **Tools > Plugins** → gear menu → **Install Plugin From File…**.

> **Upgrading to Zotero 10?** Zotero 10 disables plugin versions older than **v1.8.7** (their manifest caps compatibility at Zotero 9), which leaves nothing listening on port 23120 and MCP clients failing with `ECONNREFUSED`. Install v1.8.7 or later from the Releases page. Existing installs on Zotero 7–9 pick it up through auto-update.

### 2. Connect Claude Code

```bash
claude mcp add zotero-mcp http://127.0.0.1:23120/mcp -t http
```

Or add to your MCP config (`~/.claude.json` or `.mcp.json`):

```json
{
  "mcpServers": {
    "zotero-mcp": {
      "type": "http",
      "url": "http://127.0.0.1:23120/mcp"
    }
  }
}
```

If you've enabled **Require auth token on local connections** (or **Allow remote access** — which forces auth regardless), copy the token from the prefs UI and add it as a header:

```json
{
  "mcpServers": {
    "zotero-mcp": {
      "type": "http",
      "url": "http://127.0.0.1:23120/mcp",
      "headers": {
        "Authorization": "Bearer zmcp_<your-token>"
      }
    }
  }
}
```

See [Authentication](#authentication) below.

### 3. Verify

```bash
claude mcp list
```

You should see `zotero-mcp` with the available tools listed.

## Supported clients

| Client | Connection | Tested |
|--------|-----------|--------|
| **Claude Code** | Native HTTP MCP (recommended) | Yes |
| **Codex** | Native Streamable HTTP MCP via `~/.codex/config.toml` | Yes |
| **Claude Desktop** | Streamable HTTP via mcp-remote (see [Claude Desktop setup](#claude-desktop-setup)) | Yes |
| **Cursor IDE** | Streamable HTTP via mcp-remote | No |
| **Cherry Studio** | Native Streamable HTTP | No |
| **Gemini CLI** | Native HTTP MCP | No |
| **Cline (VS Code)** | Streamable HTTP via mcp-remote | No |
| **Continue.dev** | Streamable HTTP via mcp-remote | No |
| **Qwen Code** | Native HTTP MCP | No |
| **Chatbox** | Streamable HTTP via mcp-remote | No |
| **Trae AI** | Streamable HTTP via mcp-remote | No |

The plugin preferences include a **Client Configuration Generator** that produces ready-to-use config for each client.

### Claude Desktop setup

Claude Desktop runs local MCP servers as stdio commands, so it reaches the plugin's HTTP endpoint through the [`mcp-remote`](https://www.npmjs.com/package/mcp-remote) bridge (requires Node.js). Custom Connectors (Settings → Connectors) can't be used for this: Anthropic's cloud makes those connections, so `127.0.0.1` is unreachable.

Add to `~/Library/Application Support/Claude/claude_desktop_config.json` (Settings → Developer → Edit config), then quit and reopen Claude Desktop:

```json
{
  "mcpServers": {
    "zotero-mcp": {
      "command": "/opt/homebrew/bin/npx",
      "args": ["-y", "mcp-remote", "http://127.0.0.1:23120/mcp"],
      "env": { "PATH": "/opt/homebrew/bin:/usr/bin:/bin" }
    }
  }
}
```

Use full paths: Claude Desktop launched from the Dock doesn't load your shell profile, so `npx` from nvm or other shell-managed installs isn't on its `PATH`. Point `command` at your `npx` (`which npx`) and include the directory containing `node` in `env.PATH`. With auth enabled, add `"--header", "Authorization: Bearer zmcp_<your-token>"` to `args`. Settings → Developer shows the server as **Running**; logs are in `~/Library/Logs/Claude/mcp-server-zotero-mcp.log`.

## MCP tools (57 max total)

### Read tools (30 — always available)

| Tool | Description |
|------|-------------|
| `search_library` | Search with advanced filtering (title, creator, year, tags, item type, boolean operators, relevance scoring, pagination). On Zotero 10, structured `conditions` with nested and/or groups, `resultLevel` (items, attachments, notes, annotations), and `isEmpty`/`isNotEmpty` |
| `search_annotations` | Search annotations/highlights by query, color, or tags |
| `get_item_details` | Get full metadata for an item |
| `get_item_abstract` | Get an item's abstract |
| `get_annotations` | Get annotations for specific items |
| `get_content` | Extract content from PDFs, notes, and attachments |
| `get_collections` | List all collections |
| `search_collections` | Search collections by name |
| `get_collection_details` | Get collection metadata |
| `get_collection_items` | List items in a collection |
| `get_subcollections` | List child collections |
| `search_fulltext` | Full-text search across attachments with context snippets; `maxMatchesPerItem` (default 10); with `itemKeys`, says whether each item had full text to search |
| `get_tags` | List all tags with optional filtering |
| `get_related_items` | Get items linked via Zotero's Related feature |
| `generate_bibliography` | Generate formatted citations using Zotero's citation engine |
| `search_by_identifier` | Find library items by DOI, ISBN, or PMID |
| `check_identifiers` | For up to 200 DOIs, PMIDs or arXiv IDs, which papers are already in the library: one short row each |
| `export_bibtex` | BibTeX or BibLaTeX for a list of items or a collection, with each item's citation key |
| `get_library_stats` | Library summary: item counts by type, tag/collection/trash counts |
| `list_items_missing_pdf` | Items with no PDF attached, with DOI and queue status; filter by collection, tag or date added |
| `pdf_queue_status` | Progress of PDF requests: counts alone by default; per-item status with failure reasons when filtered or with `detail`; `hold` says what has stopped the browser extension fetching, such as a library-proxy sign-in |
| `get_item_types` | List all valid Zotero item types with localized names |
| `get_creator_types` | List valid creator types, optionally filtered by item type |
| `get_item_type_fields` | List valid fields for a given item type |
| `get_trash_items` | List items in the trash with pagination |
| `get_recently_modified` | Get items modified within N days |
| `semantic_search` | AI-powered semantic search using embedding vectors |
| `find_similar` | Find items similar to a given item |
| `semantic_status` | Check semantic index status |
| `fulltext_database` | Query the full-text content cache (list, search, get, stats) |

### Write tools (27 — when enabled in preferences)

| Tool | Description |
|------|-------------|
| `create_item` | Create a new library item with fields, creators, tags, collections |
| `update_item` | Update fields and creators on an existing item |
| `add_note` | Create a standalone or child note; `collectionKey` files a standalone note in a collection |
| `update_note` | Update an existing note's content and tags |
| `trash_item` | Move an item to the trash |
| `add_tags` | Add tags to an item |
| `remove_tags` | Remove tags from an item |
| `rename_tag` | Rename a tag across all items in the library |
| `delete_tag` | Delete a tag from the entire library |
| `create_collection` | Create a new collection or subcollection |
| `rename_collection` | Rename a collection |
| `delete_collection` | Delete a collection (items optionally deleted) |
| `move_collection` | Move a collection to a new parent or root |
| `add_to_collection` | Add an item to a collection |
| `remove_from_collection` | Remove an item from a collection |
| `move_item_to_collection` | Atomically move an item between collections |
| `add_related_item` | Create a bidirectional Related link between items |
| `remove_related_item` | Remove a Related link between items |
| `import_attachment_url` | Import a file from a URL as an attachment |
| `request_pdf` | Queue items for a full-text PDF; a companion browser extension fetches it through the library proxy |
| `capture_reference` | Add a paper from its DOI, PMID, arXiv ID or ISBN using Zotero's own lookup, reuse it if already in the library, and queue its PDF |
| `capture_references` | `capture_reference` for up to 25 identifiers in one call, with shared collection and tags; one row per identifier |
| `batch_tag` | Tag multiple items at once (max 100) |
| `batch_add_to_collection` | Add multiple items to a collection (max 100) |
| `batch_remove_from_collection` | Remove multiple items from a collection (max 100) |
| `batch_trash` | Trash multiple items at once (max 100) |
| `restore_from_trash` | Restore a trashed item back to the library |

Write tools are gated by **per-scope opt-in checkboxes** in preferences (see [Write scopes](#write-scopes) below). Tools whose scopes are disabled are hidden from the `tools/list` response — they don't just fail-on-call, they don't exist as far as the client can see.

**Undo (Zotero 10):** changes made through write tools land on Zotero's undo stack, so **Edit → Undo** (Cmd/Ctrl+Z in the items list) reverts them like Zotero's own edits — labelled "Undo Add Tag", "Undo Edit Metadata", and so on. A batch tool is one undo step. Trashing and restoring are undoable; creating items and permanently deleting are not (a Zotero limitation). The undo history lives in memory and clears when Zotero restarts. On Zotero 7–9 there is no undo.

## Authentication

The plugin auto-generates a per-install bearer token on first start, stored in the `extensions.zotero.zotero-mcp-plugin.mcp.server.authToken` preference and surfaced in **Settings → Zotero MCP for Claude Code → MCP Server → Authentication** with **Copy** and **Regenerate** buttons.

| Pref | Default | Behavior |
|---|---|---|
| `mcp.server.allowRemote` | `false` | When `true`, listener binds `0.0.0.0` and **auth is mandatory** regardless of `requireAuth` |
| `mcp.server.requireAuth` | `false` | When `true`, loopback callers must also present the token |

When auth is required, send the token via either:

```http
Authorization: Bearer zmcp_<48-hex-chars>
```

or

```http
X-Zotero-MCP-Token: zmcp_<48-hex-chars>
```

`X-Zotero-MCP-Token` exists for browser-extension callers that can't set `Authorization`. Both headers force a CORS preflight, defeating drive-by simple-form CSRF.

Loopback default (no auth) keeps existing client configs working out of the box. Public-facing or shared-machine setups should enable `requireAuth`. The `/ping`, `/capabilities`, `/help`, `/mcp/status`, and `GET /mcp` endpoints stay open even when auth is on, so health checks and config generators don't need credentials.

**Regenerating the token** invalidates every existing client config — clients will get 401 until you update them.

### Defense-in-depth checks (always on)

These run regardless of auth state:

- `Origin: null` (sandboxed iframes, `file://`, cross-origin redirects) is rejected
- `POST /mcp` requires `Content-Type: application/json` (defeats `text/plain` CSRF via simple form POST)
- `Host` header must be loopback when `allowRemote=false`
- Duplicate `Host` headers rejected
- `Mcp-Session-Id` validated against `^mcp-[a-f0-9-]{8,80}$` and capped at 256 active sessions with LRU eviction
- Global + per-client token-bucket rate limits, with a stricter bucket on write tools. Remote clients are limited per IP; loopback clients are limited per active `Mcp-Session-Id` (falling back to the address), so Claude Code, its subagents and Claude Desktop don't share one bucket. `initialize`, `notifications/*`, `tools/list` and `ping` get a small reserve so a client can still reconnect after a burst of tool calls
- 10s wall-clock deadline on full request body read
- `Content-Length > 1MB` rejected before reading
- Zotero 9/10-compatible socket reads use Gecko readiness callbacks rather than
  `available()` polling, avoiding accepted-but-unresponsive MCP connections

## Write scopes

`mcp.write.enabled` (single boolean) was replaced in v1.8.0 by **seven granular scopes**. A tool is only exposed in `tools/list` when **every scope it requires** is enabled.

| Scope pref | Tools |
|---|---|
| `mcp.write.notes` | `add_note`, `update_note` |
| `mcp.write.tags` | `add_tags`, `remove_tags` |
| `mcp.write.collections` | `add_to_collection`, `remove_from_collection`, `create_collection`, `rename_collection`, `move_collection`, `move_item_to_collection` |
| `mcp.write.metadata` | `create_item`, `update_item`, `add_related_item`, `remove_related_item` |
| `mcp.write.delete` ⚠ | `trash_item`, `restore_from_trash`, `delete_collection` |
| `mcp.write.bulk` ⚠ | (combined with another scope on bulk operations — see below) |
| `mcp.write.import` ⚠ | `import_attachment_url` (SSRF risk), `request_pdf`, `capture_reference` and `capture_references` (both also need `metadata`) |

Scopes marked ⚠ are destructive and default to off. Multi-scope tools require **all** listed scopes:

| Tool | Scopes required |
|---|---|
| `batch_tag` | `bulk` + `tags` |
| `batch_add_to_collection` | `bulk` + `collections` |
| `batch_remove_from_collection` | `bulk` + `collections` |
| `batch_trash` | `bulk` + `delete` |
| `delete_tag` | `delete` + `bulk` (library-wide) |
| `rename_tag` | `tags` + `bulk` (library-wide rewrite) |
| `delete_collection` with `deleteItems: true` | `delete` + `bulk` |

### Migration from `mcp.write.enabled`

On first run after upgrading from v1.7.0 or earlier:

- If the legacy `mcp.write.enabled` was `true`, the safe scopes (`notes`, `tags`, `collections`, `metadata`) migrate **on**; the destructive scopes (`delete`, `bulk`, `import`) stay **off**. Re-enable them deliberately if you need them.
- If `mcp.write.enabled` was unset or `false`, all scopes default to off.

### Reading scope state programmatically

```js
Zotero.Prefs.get("extensions.zotero.zotero-mcp-plugin.mcp.write.metadata", true)
// → true | false | undefined
```

The same pref keys appear in `~/Library/Application Support/Zotero/Profiles/<profile>/prefs.js`.

## Plugin preferences

Configure in **Zotero > Settings > Zotero MCP for Claude Code**:

- **MCP Server** -- Enable/disable, port (default 23120), remote access
- **Authentication** -- Bearer token (Copy / Regenerate), require-auth-on-loopback toggle
- **Write Scopes** -- Per-scope opt-in (notes, tags, collections, metadata, delete, bulk, import)
- **Client Configuration Generator** -- Generate config JSON for any supported AI client
- **MCP Content Settings** -- Content processing mode (minimal/preview/standard/complete/custom), max tokens
- **Semantic Search** -- Embedding provider (OpenAI, Ollama, etc.), model, dimensions, API key
- **Semantic Index** -- Build/rebuild/clear index, auto-update, progress monitoring

## Semantic search

The plugin supports AI-powered semantic search using embedding vectors:

1. Configure an embedding provider in preferences (OpenAI, Ollama, or any OpenAI-compatible API)
2. Build the index (indexes item titles, abstracts, and full text)
3. Use `semantic_search` for natural language queries or `find_similar` to find related items

The vector index is stored locally in SQLite with Int8 quantization for efficient storage.

## Development

### Prerequisites

- Zotero 7, 8, 9, or 10
- Node.js 22.8+ (required by `zotero-plugin-scaffold` 0.9)

### Setup

```bash
cd zotero-mcp-plugin
npm install
npm run build    # Production build
npm run start    # Dev mode with auto-reload
```

### Testing

```bash
npm run check        # lint + build/type check + unit tests (the local gate)
npm run test:unit    # Mocha unit tests in Node (no Zotero needed)
npm run lint:check   # Prettier + ESLint
```

### Endpoints

| Endpoint | Method | Purpose | Auth required when `requireAuth=true` |
|----------|--------|---------|---|
| `/mcp` | POST | MCP JSON-RPC 2.0 requests | yes |
| `/mcp` | GET | Endpoint info (JSON) | no |
| `/mcp` | DELETE | Session termination (per MCP 2025-03-26 spec) | yes |
| `/ping` | GET | Health check (returns `pong`) | no |
| `/mcp/status` | GET | Server status | no |
| `/capabilities` | GET | Server capabilities (also at `/help`, `/mcp/capabilities`) | no |

**Protocol versions supported:** `2024-11-05` and `2025-03-26` (negotiated via `initialize`).

## Fork changes

This fork ([lricher7329/zotero-mcp-claude-code](https://github.com/lricher7329/zotero-mcp-claude-code)) adds the following on top of the upstream [cookjohn/zotero-mcp](https://github.com/cookjohn/zotero-mcp):

- **Claude Code compatibility** -- Proper request body reading, Accept header validation, DELETE method, notification handling, batch requests, dual protocol version support (`2024-11-05` + `2025-03-26`)
- **Write operations** -- ~24 MCP write tools for creating/updating items, notes, tags, collections, relations, and attachments, plus batch operations and trash management — all gated by per-scope opt-ins
- **Library introspection** -- Schema discovery tools (item types, creator types, field lists), library stats, trash listing, recently modified items
- **Security hardening (v1.8.0)** -- Per-install bearer token auth; Origin/Content-Type CSRF protection; per-scope write opt-ins (destructive ops default off); global + per-IP + per-session rate limits; SSRF guard with IPv6-mapped-IPv4 and decimal/octal IPv4 detection; itemKey/collectionKey format validation; session ID hardening with LRU cap; body-read deadline; sanitized error messages
- **MCP/JSON-RPC compliance fixes (v1.8.0)** -- Tool execution failures returned as `result.isError` (LLM can recover) rather than `-32603`; argument validation maps to `-32602`; parse-error `id: null` per spec; `notifications/initialized` correct; empty batch returns `-32600`; dropped false `tools.listChanged` advertisement
- **`get_item_details` mode=complete** -- Now enumerates all item-type fields via `Zotero.ItemFields.getItemTypeFields`, including `extra` (PMID/PMCID/citation key per Zotero convention), `collections` membership, `dateAdded`/`dateModified`/`accessDate`. Critical for downstream identifier extraction.
- **What holds the PDF queue (v1.10.2)** -- When the browser extension has stopped fetching, `pdf_queue_status` and `request_pdf` say why in `hold`: it is waiting for you to sign in to your library proxy, pausing after a publisher refused a download, at the day's limit, or switched off. Each comes with a one-line summary and what to do about it. The extension reports this to `/connector/pdfQueue/hold` on Zotero's connector port; the plugin keeps only the reason and its times, in memory, and drops it when the extension next asks for work. An extension without the sign-in step reports nothing, so there is no `hold`. Fixed: `/capabilities` and `initialize` reported version 1.10.0 in v1.10.1
- **Hand requests first (v1.10.1)** -- A PDF asked for from the browser extension's card is fetched before the rest of the queue; a request from the `request_pdf` tool is not. The library status endpoint reports an item's place in the queue (`queuePosition`, `queueWaiting`), so the card can say where it stands. The daily limit still applies
- **List tools for agents, and a request-size fix (v1.10.0)** -- `check_identifiers` and `capture_references` take a list of identifiers, so marking search results as held and capturing the chosen papers is one call each, not one per paper. `export_bibtex` writes a bibliography with citation keys, and `citationKey` is read from Zotero's own field. Fixed: any request of about 4 to 8 KB stalled for 10 seconds and failed with "Parse error" (seen as `add_note` failing on a long note). `pdf_queue_status` now answers with counts alone unless asked for entries.
- **PDFs through the browser, and one-call capture (v1.9.0)** -- A PDF queue (`request_pdf`, `pdf_queue_status`, `list_items_missing_pdf`) that a companion browser extension works through, downloading each paper's PDF with the browser's own library-proxy sign-in; `capture_reference` adds a paper from a DOI, PMID, arXiv ID or ISBN using Zotero's own lookup and queues its PDF; endpoints on Zotero's connector port for the extension's on-page card (library status, open in Zotero, collections and tags, tag search, and from v1.9.1 the PDF for the card's first-page picture). Relicensed to AGPL-3.0-or-later
- **Per-session rate limits on loopback (v1.8.10)** -- Every local client shared one `127.0.0.1` bucket, so parallel Claude Code subagents could exhaust it and reconnects failed with "Rate limit exceeded". Loopback traffic is now limited per active session, reconnect handshakes draw on a small reserve, and the global cap burst rose from 120 to 240
- **Zotero 10 native features (v1.8.9)** -- MCP edits (metadata, notes, tags, collections, related items, restore) can be undone in Zotero with Cmd/Ctrl+Z, one undo step per call or batch; full text reads Zotero's cached index again (Zotero 10 removed the old API, so PDF text timed out) and `search_fulltext` uses Zotero's search index; `get_content` on long papers drops from minutes to about a second; `search_library` accepts structured condition groups and `resultLevel`
- **Zotero 10 support (v1.8.7)** -- Manifest and auto-update `strict_max_version` raised to `10.*`; attachment file-size lookup moved from the legacy `OS.File` API to `IOUtils`
- **Codebase audit** -- Typed errors, API validation, singleton fixes, batched queries, module refactoring, and a Node unit-test suite (`npm run test:unit`)

## License

[AGPL-3.0-or-later](./LICENSE). Derived from [cookjohn/zotero-mcp](https://github.com/cookjohn/zotero-mcp); portions from that project remain under the [MIT License](./LICENSE-MIT). See [NOTICE.md](./NOTICE.md).

## Acknowledgements

- [Zotero](https://www.zotero.org/) -- Open-source reference management
- [cookjohn/zotero-mcp](https://github.com/cookjohn/zotero-mcp) -- Original upstream project
- [Model Context Protocol](https://modelcontextprotocol.org/) -- The protocol standard
- [Zotero Plugin Template](https://github.com/windingwind/zotero-plugin-template) -- Plugin scaffolding
