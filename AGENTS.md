# Developer Protocol

**Server:** ncbi-geo-mcp-server
**Version:** 0.1.1
**Framework:** [@cyanheads/mcp-ts-core](https://www.npmjs.com/package/@cyanheads/mcp-ts-core) `^0.13.27`
**Engines:** Bun ≥1.4.4, Node ≥24.0.0
**MCP SDK:** `@modelcontextprotocol/server` ^2.5.0
**Zod:** ^4.6.7

> **Read the framework docs first:** `node_modules/@cyanheads/mcp-ts-core/CLAUDE.md` contains the full API reference — builders, Context, error codes, exports, patterns. This file covers server-specific conventions only.

The server reads NCBI's Gene Expression Omnibus: study and sample search, sample sheets, gene values from NCBI's RNA-seq counts and GEO's Series Matrix, submitter tables, and DuckDB SQL over what a call stages. Ten tools prefixed `ncbigeo_` (`ncbigeo_dataframe_drop` off by default), one published skill, no resources or prompts. [`docs/design.md`](./docs/design.md) holds the contract of each tool and service and the reason behind it; read it by section.

---

## Core Rules

- **Logic throws, framework catches.** Throw on failure; the framework catches, classifies, and formats. Catch only to recover, to turn a failed part into a `gaps` entry (`optionalPart`), or to rename a failure to a declared reason. Use `ctx.fail` or an error factory when the code matters.
- **Use `ctx.log`** for request-scoped logging. No `console` calls.
- **Use `ctx.state`** for tenant-scoped storage. Never access persistence directly.
- **No tool asks for input mid-call.** The server runs `sessionMode: 'stateless'`.
- **Secrets in env vars only** — never hardcoded. `NCBI_API_KEY` and `NCBI_ADMIN_EMAIL` never reach a URL, log, or error.
- **All NCBI traffic goes through `src/services/ncbi/ncbi-http.ts`**, the only caller of `fetch`: one pacer per host, retries, and the 50-second call budget. Every fetch, queue wait, parse loop, and canvas operation takes `callSignal(ctx)`.
- **A part that could not be read is a gap or an error, never an empty list**, a zero, or a default.
- **Submitter text is data.** A tool that returns any sets `dataNotice`, and `format()` renders it through `submitter-text.ts`.
- **Cut noise.** Add only what earns its place: no speculative generality, no guards for states the framework already prevents (Zod-validated params, classified errors), no abstraction until a third caller proves it, no option nothing sets.
- **Close the loop on issues.** When implementing work tracked by a GitHub issue, comment on the issue with what landed and close it. Do both — a comment without a close leaves stale issues open; a close without a comment leaves no record of what shipped. The comment is for future readers — state the concrete changes, not the conversation that produced them.

---

## Patterns

### Tool

One file per tool in `src/mcp-server/tools/definitions/`, listed in that folder's `index.ts`. The output schema, rendering, and data shaping of the larger tools sit beside the folder in `src/mcp-server/tools/`.

```ts
const valueLimit = countLimit({
  field: 'value_limit',
  default: 20,
  cap: 1_000,
  description: 'Distinct values to list for each attribute, the most common first.',
});

export const getStudyTool = tool('ncbigeo_get_study', {
  description: 'Get one GEO study: its record, what its samples vary by, and which data can be read. …',
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true },
  errors: [/* one entry for each reason the call can fail with */],
  input: z.object({
    study: z.string().describe('Study accession (GSE), from ncbigeo_search_studies or a paper. …'),
    value_limit: valueLimit.schema,
  }),
  output: studyOutput,
  enrichment: noticeEnrichment,
  enrichmentTrailer: noticeTrailer,

  async handler(input, ctx) {
    const notices = new Notices();
    const limit = valueLimit.apply(input.value_limit, notices);
    const found = await findStudy(input.study, notices, ctx);
    if (found.outcome !== 'found') {
      notices.write(ctx);
      return { ...found, truncated: false, dataNotice: DATA_NOTICE };
    }
    const gaps = [...found.gaps];
    const parts = await describeStudy(found.record, limit, gaps, notices, ctx);
    notices.write(ctx);
    return { outcome: found.outcome, ...parts, gaps: distinctGaps(gaps), dataNotice: DATA_NOTICE };
  },

  // content[] carries the same data as structuredContent.
  format: (output) => [{ type: 'text', text: renderStudy(output) }],
});
```

- **Count inputs** (`limit`, `value_limit`, `column_limit`) come from `countLimit()`: over the cap is served at the cap with a notice, unless `NCBIGEO_CLAMP_LIMITS=false`.
- **Notices** are collected in a `Notices` list and written once, since `ctx.enrich.notice` keeps only its last call.
- **Blank optional inputs** are unset: read them through `clean()` in `tools/inputs.ts`, never `.min(1)` on an optional field.

### Services

Interfaces and the `Services` record are in `src/services/services.ts`. Each implementation exports a factory, `setup()` builds them once, and a service reaches another through `getServices()` inside a method, never by importing its file. Every method takes `Context` last. Fixed read and time limits are in `src/services/ncbi/limits.ts`.

### Server config

`src/config/server-config.ts` parses `NCBI_API_KEY`, `NCBI_ADMIN_EMAIL`, `NCBIGEO_CLAMP_LIMITS`, and `NCBIGEO_DATAFRAME_DROP_ENABLED` with `parseEnvConfig`, called from `setup()` so a bad value ends in the startup banner. The variables that shape the tool list (the two `NCBIGEO_*` switches and `CANVAS_PROVIDER_TYPE`) are also read while tool modules load, through `getToolSwitches()`, which falls back to the default rather than throwing. Booleans use `z.stringbool()`, never `z.coerce.boolean()`.

### Server instructions

`createApp({ instructions })` in `src/index.ts` is sent on every `initialize`: one paragraph, under 2,048 characters. `docs/design.md` quotes it, and `skills/ncbi-geo-guide/SKILL.md` holds the longer checks; update them together.

---

## Context

The parts of `ctx` this server uses:

| Property | Use here |
|:---------|:---------|
| `ctx.log` | Request-scoped logger. Also sent to the client as `notifications/message`, so treat it as client-visible. |
| `ctx.state` | Tenant-scoped KV. Holds the source record of each staged table (`canvas/{canvasId}/{table}`). |
| `ctx.fail` | Throws a reason from the tool's `errors[]`. |
| `ctx.enrich.notice` | The notice text; written through `Notices`. |
| `ctx.signal` | Cancellation. Combined with the call budget in `callSignal(ctx)`. |
| `ctx.timestamp` | Start of the call, from which the budget counts. |
| `ctx.tenantId` | Keeps one tenant's abandoned canvases apart from another's. |

---

## Errors

Handlers throw — the framework catches, classifies, and formats.

**Recommended: typed error contract.** Declare `errors: [{ reason, code, when, recovery, retryable?, severity?, thrownBy? }]` on `tool()` to receive `ctx.fail(reason, …)` typed against the reason union. TypeScript catches typos at compile time, `data.reason` is auto-populated for observability, linter enforces conformance against the handler body. `recovery` is required (≥ 5 words, lint-validated) — the single source of truth for the agent's next move. The framework puts it on the wire whenever a failure carrying that `reason` arrives without a hint — a bare `ctx.fail('reason')` or a service throw with `data: { reason }` — as `data.recovery.hint`, mirrored into `content[]` text unless the message already contains it verbatim; override with an explicit `{ recovery: { hint: '...' } }` when dynamic runtime context matters. A declared `retryable` reaches the same failures the same way, as `data.retryable`, unless the throw sets its own. Every error envelope also carries `data.requestId`, the id the server's log records for that call carry, and `content[]` closes with `(reason … · request <id>)`. Mark an entry the service layer throws with `thrownBy: 'service'` so `error-contract-unthrown` skips it — lint-only metadata, nothing at runtime reads it. Baseline codes (`InternalError`, `ServiceUnavailable`, `Timeout`, `ValidationError`, `SerializationError`, `RequestCancelled`) bubble freely and don't need declaring.

```ts
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';

errors: [
  { reason: 'no_target', code: JsonRpcErrorCode.ValidationError,
    when: 'Neither study nor sample is given',
    recovery: 'Pass study with a GSE accession, or sample with a GSM accession.' },
],
async handler(input, ctx) {
  if (!target) throw ctx.fail('no_target', 'Neither study nor sample was given.');
}
```

**Declare contracts inline on each tool.** The contract is part of the tool's public surface — one file should give the full picture. Don't extract a shared `errors[]` constant; per-tool repetition is the intended cost of locality.

**Services** throw factory errors with `data.reason` set to a declared reason (mark the contract entry `thrownBy: 'service'`). Framework errors from pacing, retries, and the canvas are renamed to this server's reasons before they leave a service (`upstream-errors.ts`, `call-budget.ts`, `canvas-accessor.ts`); the caller's own cancellation is rethrown unchanged.

See framework CLAUDE.md and the `api-errors` skill for the full auto-classification table, all available factories, and the contract reference.

---

## Structure

```text
src/
  index.ts                  # createApp(): tools, instructions, services
  config/
    server-config.ts        # Server env vars (Zod)
  services/
    services.ts             # Service interfaces and the accessor
    ncbi/                   # HTTP client, pacing, call budget, accessions, listings, limits
    entrez/                 # E-utilities search and query building
    geo/                    # Records and sample sheets
    genes/                  # Gene lookup and platform annotation
    matrix/                 # NCBI count files and Series Matrix tables
    files/                  # Submitter tables and workbooks
    canvas/                 # DuckDB staging and table records
  mcp-server/tools/
    definitions/            # *.tool.ts and index.ts
    *.ts                    # Output schemas, rendering, and shaping for the tools
skills/ncbi-geo-guide/      # Published skill for agents that call the tools
tests/                      # Vitest, mirroring src/, with recorded NCBI answers in fixtures/
```

---

## Naming

| What | Convention | Example |
|:-----|:-----------|:--------|
| Files | kebab-case with suffix | `read-file.tool.ts` |
| Tool names | snake_case with the `ncbigeo_` prefix | `ncbigeo_read_file` |
| Directories | kebab-case | `src/services/matrix/` |
| Descriptions | Single string or template literal, no `+` concatenation | `'Read a submitter\'s table: …'` |

---

## Skills

Two skill trees live at the project root, written for different readers:

| Tree | For | Written by |
|:-----|:----|:-----------|
| `framework-skills/` | The agent developing this server — framework skills (`metadata.audience: external`) plus any development-time skills of the server's own | `init` and the `maintenance` sync (framework skills); you (your own) |
| `skills/` | The agents that install the server and call its tools — tool chains, identifier sources, gates | You, deliberately, with the `add-skill` skill |

Development skills are modular instructions. Read them directly when a task matches — e.g., `framework-skills/add-tool/SKILL.md` when adding a tool. `bun run list-skills` prints the full registry. Their directory is deliberately not `skills/`: Claude Code and Codex auto-load a plugin's root `skills/`, so a server that ships `.claude-plugin/` or `.codex-plugin/` would hand them to every agent that installs it.

A published skill in root `skills/` reaches plugin installs and the `.mcpb` bundle as-is, ships in the npm package and the Docker image, and reaches MCP clients because this server sets `createApp({ skills: 'skills' })`. `lint:packaging` validates the tree. This server publishes `ncbi-geo-guide`: check its claims against the tools when behavior changes.

**Agent skill directory:** Copy `framework-skills/` into the directory your agent discovers (Claude Code: `.claude/skills/`, others: equivalent). Skills then load as context without referencing `framework-skills/` paths. After framework updates, run the `maintenance` skill — Phase B re-syncs the agent directory.

Available skills:

| Skill | Purpose |
|:------|:--------|
| `setup` | Post-init project orientation |
| `design-mcp-server` | Design tool surface, resources, and services for a new server |
| `add-tool` | Scaffold a new tool definition |
| `add-app-tool` | Scaffold an MCP App tool + paired UI resource |
| `add-resource` | Scaffold a new resource definition |
| `add-prompt` | Scaffold a new prompt definition |
| `add-skill` | Author a skill the server publishes in root `skills/` for the agents that use it — when one earns its place, structure, validation, delivery |
| `add-service` | Scaffold a new service integration |
| `add-test` | Scaffold test file for a tool, resource, or service |
| `field-test` | Exercise tools/resources/prompts with real inputs, verify behavior, report issues |
| `tool-defs-analysis` | Read-only audit of MCP definition language across the surface — voice, leaks, defaults, recovery hints, output descriptions |
| `security-pass` | Audit server for MCP-flavored security gaps: output injection, scope blast radius, input sinks, tenant isolation |
| `code-simplifier` | Post-session cleanup against `git diff` — modernize syntax, consolidate duplication, align with the codebase |
| `polish-docs-meta` | Finalize docs, README, metadata, and agent protocol for shipping |
| `git-wrapup` | Land working-tree changes as a commit stack — version bump, changelog, verify, commit by concern, release commit on top. No tag, no push to main; opens the release PR when the project declares release PR mode |
| `release-pr-review` | Review pass on an open release PR — simplifier + correctness review, fixes as ordinary commits on top of the stack, PR body kept in sync. Release PR mode only |
| `release-and-publish` | Fast-forward merge (release PR mode) + tag + push + npm + MCP Registry + GH Release + Docker. Picks up from `git-wrapup` |
| `maintenance` | Investigate changelogs, adopt upstream changes, sync skills to agent dirs |
| `orchestrations` | Chain task skills into a gated multi-phase pipeline — build-out, QA-fix, update-ship — when you can spawn sub-agents |
| `report-issue-framework` | File a bug or feature request against `@cyanheads/mcp-ts-core` via `gh` CLI |
| `report-issue-local` | File a bug or feature request against this server's own repo via `gh` CLI |
| `techniques` | Catalog of response/data-shaping techniques — overflow handling, payload shaping, retrieval patterns |
| `api-auth` | Auth modes, scopes, JWT/OAuth |
| `api-canvas` | DataCanvas: register tabular data, run SQL, export, plus the `spillover()` helper for big result sets — Tier 3 opt-in |
| `api-config` | AppConfig, parseConfig, env vars |
| `api-context` | Context interface, RequestContext, logger, state, multi-round-trip input |
| `api-errors` | McpError, JsonRpcErrorCode, error patterns |
| `api-linter` | Definition linter rule catalog — invoked by `bun run lint:mcp` and `devcheck` |
| `api-mirror` | MirrorService: persistent self-refreshing local mirror (embedded SQLite + FTS5) of a bulk upstream dataset — Tier 3 opt-in |
| `api-services` | LLM, Speech, Graph services |
| `api-testing` | createMockContext, test patterns |
| `api-utils` | Formatting, parsing, security, pagination, scheduling, telemetry helpers |
| `api-telemetry` | OTel catalog: spans, metrics, completion logs, env config, cardinality rules |
| `api-workers` | Cloudflare Workers runtime |

**Chaining skills into pipelines.** When the user wants a multi-phase effort — build this server out, QA-and-fix the surface, update-and-ship — *and you can spawn sub-agents*, `framework-skills/orchestrations/SKILL.md` sequences the task skills above into a gated pipeline with verification at each step. Read it to drive the run. Optional: skip it if you can't orchestrate sub-agents, and ignore it entirely if you were *spawned* as one — you've already been scoped to a single phase.

When you complete a skill's checklist, check the boxes and add a completion timestamp at the end (e.g., `Completed: 2026-03-11`).

---

## Commands

**Runtime:** Scripts use Bun's native TypeScript execution — `bun run <cmd>` is the standard invocation. `npm run <cmd>` also works (npm delegates to bun).

| Command | Purpose |
|:--------|:--------|
| `bun run build` | Compile TypeScript |
| `bun run rebuild` | Clean + build |
| `bun run clean` | Remove build artifacts |
| `bun run devcheck` | Lint + format + typecheck + security + changelog sync |
| `bun run audit:fix` | `bun audit fix` — upgrade vulnerable packages to the lowest safe version within existing ranges (`--dry-run` previews, `--latest` rewrites ranges). First response when `devcheck` flags a transitive advisory; then `bun update <name>`, then `bun dedupe` |
| `bun run audit:refresh` | Delete `bun.lock` and reinstall. Last resort after `audit:fix`, `bun update <name>`, and `bun dedupe` — re-resolves every ranged dep (the framework pin included) and rewrites the lockfile as `lockfileVersion: 2` |
| `bun run lint:mcp` | Run the MCP definition linter standalone (rule catalog: `api-linter` skill) |
| `bun run lint:packaging` | Packaging surface checks — `package.json` `author`, `server.json`/`manifest.json` env-var parity, `.mcpbignore` coverage, plugin manifests, the published `skills/` tree (run by devcheck) |
| `bun run list-skills` | Print the skill registry |
| `bun run tree` | Generate directory structure doc |
| `bun run format` | Auto-fix formatting (safe fixes only) |
| `bun run format:unsafe` | Also apply Biome's unsafe autofixes — review the diff; they can change behavior |
| `bun run test` | Run tests (Vitest — use `bun run test`, not `bun test`) |
| `bun run start:stdio` | Production mode (stdio) |
| `bun run start:http` | Production mode (HTTP) |
| `bun run changelog:build` | Regenerate `CHANGELOG.md` from `changelog/*.md` |
| `bun run changelog:check` | Verify `CHANGELOG.md` is in sync (used by devcheck) |
| `bun run bundle` | Build, pack, and clean a `.mcpb` for one-click Claude Desktop install |

**CI is one file.** `.github/workflows/codeql.yml` (scaffolded) is the only GitHub Actions workflow: CodeQL is GitHub-owned end to end, and the file runs only while the repo's CodeQL *default setup* is turned off. Verification — `devcheck`, tests, the release gates — runs locally; don't add a workflow that re-runs it.

---

## Bundling

`npm run bundle` produces a `.mcpb` extension bundle for one-click install in Claude Desktop. `mcpb pack` reads `.mcpbignore`, not `.gitignore`, so every root path the bundle must not ship — source, tests, docs, caches, logs, agent docs, plugin manifests, gitignored local files — needs a root-anchored line there (`/docs/`, never `docs/`, which also strips `node_modules/*/docs/`); `lint:packaging` names each missing or unanchored line. Root `skills/` ships on purpose. The pack step is followed by `scripts/clean-mcpb.ts`, which prunes dev dependencies (`mcpb clean`) and strips five classes of `node_modules/**` content that root-anchored `.mcpbignore` patterns cannot reach: dependency-shipped agent docs — `framework-skills/`, `skills/`, `.claude/`, `.agents/`, `AGENTS.md`, and `CLAUDE.md` at a package's root, and `SKILL.md` anywhere (a `skills/` deeper in a package is runtime code and stays); platform-specific native bindings, which would otherwise lock the bundle to the platform it was packed on; node-gyp build output beside a `binding.gyp` (`config.gypi`, Makefiles, `obj.target/`, `.deps/`, object files and debug symbols), which records the packing machine's paths — compiled `*.node` addons stay; build-only package files — the framework's `changelog/`, `scripts/`, `templates/`, and config bases (`biome.json`, `vitest.config.base.mjs`, `config/tsconfig.base.json`), and `better-sqlite3`'s `deps/` and `src/` C sources; and dependency test suites — a `test/`, `tests/`, or `__tests__/` directory at a package's root, and `*.test.*` and `*.spec.*` scripts anywhere (a `tests/` deeper in a package can be runtime code and stays). This server's bundle therefore carries no DuckDB native, and `manifest.json` sets `CANVAS_PROVIDER_TYPE` to `none`: the dataframe tools are not offered and `stage` fails `canvas_unavailable`. MCPB is stdio-only — HTTP and Cloudflare Workers deployments are unaffected.

**Env vars:** all five server variables are in `server.json` and `.env.example`. `manifest.json` and the plugin manifests ask only for `NCBI_API_KEY` and `NCBI_ADMIN_EMAIL`; the other three are switches for whoever runs the server. `lint:packaging` (run by `devcheck`) checks `server.json` against `manifest.json`, that every `user_config` option is wired into `mcp_config.env` as `"X": "${user_config.X}"` (the host substitutes nothing else — `"${X}"` reaches the server as that literal string), and that an optional string option carries `"default": ""`.

**README install badges** (Claude Desktop `.mcpb`, Codex, GitHub Copilot) and the `encodeURIComponent` config-generation command are ship-time concerns — run the `polish-docs-meta` skill, which carries the badge format, layout, and generation snippets in `framework-skills/polish-docs-meta/references/readme.md`.

---

## Changelog

Directory-based, grouped by minor series via the `.x` semver-wildcard convention. Source of truth: `changelog/<major.minor>.x/<version>.md` (e.g. `changelog/0.1.x/0.1.0.md`) — one file per release, shipped in the npm package. At release, author the per-version file with a concrete version and date, then run `npm run changelog:build` to regenerate the rollup. `changelog/template.md` is a **pristine format reference** — never edited or moved; read it for the frontmatter + section layout when scaffolding. `CHANGELOG.md` is a **navigation index** (header + link + summary per version), regenerated by `npm run changelog:build` — devcheck hard-fails on drift; never hand-edit it.

Each per-version file opens with YAML frontmatter:

```markdown
---
summary: "One-line headline, ≤350 chars"  # required — powers the rollup index
breaking: false                            # optional — true flags breaking changes
security: false                            # optional — true ONLY for a source-code security fix, never a dependency CVE bump
---

# 0.1.0 — YYYY-MM-DD
...
```

`breaking: true` renders a `· ⚠️ Breaking` badge — use it when consumers must update code on upgrade (signature changes, removed APIs, config renames). `security: true` renders a `· 🛡️ Security` badge and pairs with a `## Security` body section — set it only for a security fix in this server's *own source code*, never for a routine dependency or transitive CVE bump (record those under `## Dependencies`). When both are set, badges render `· ⚠️ Breaking · 🛡️ Security`.

`agent-notes` is an optional free-form field for maintenance agents processing the release downstream. Content here won't appear in the rendered CHANGELOG — it's consumed by agents running the `maintenance` skill. Use it for adoption instructions that don't fit the human-facing sections: new files to create, fields to populate, one-time migration steps. Omit entirely when there's nothing to say.

**Section order:** the Keep a Changelog sequence — Added, Changed, Deprecated, Removed, Fixed, Security — then `Dependencies` last. Include only sections with entries — don't ship empty headers.

**Tag annotations** render as GitHub Release bodies via `--notes-from-tag`. They must be structured markdown — never a flat comma-separated string. Subject omits the version number (GitHub prepends it). See `changelog/template.md` for the full format reference.

---

## Publishing

**Every release goes through a release PR, straight-through** — `git-wrapup`'s "Release PR mode", mode `straight-through`. One run: `git-wrapup` lands the commit stack on `release/<version>`, pushes it, and opens the PR (title = the release commit subject, body = the release digest: theme line, `## Changes`, `## Gates`, changelog link last); `release-and-publish` then fast-forwards `main` locally with `git merge --ff-only`, creates the tag on `main`'s tip, pushes `main` and the tag, deletes the branch, and publishes. A caller's brief may run a given release as `gated` instead — a `release-pr-review` pass on the open PR before `release-and-publish`. **Never merge through the GitHub UI or `gh pr merge`**: squash and rebase-merge are disabled in the repo settings because both rewrite the stack (rebase-merge also strips the SSH signatures), and a merge commit breaks the linear history.

---

## Imports

```ts
// Framework — z is re-exported, no separate zod import needed
import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode, McpError } from '@cyanheads/mcp-ts-core/errors';

// Server's own code — via path alias
import { getServices } from '@/services/services.js';
```

---

## Checklist

- [ ] Zod schemas: all fields have `.describe()`, only JSON-Schema-serializable types (no `z.custom()`, `z.date()`, `z.bigint()`, `z.symbol()`, `z.void()`, `z.map()`, `z.set()`, `z.function()`, `z.nan()`; no `.transform()` in `output`, though one in `input` lists as its input type)
- [ ] JSDoc `@fileoverview` + `@module` on every file
- [ ] `ctx.log` for logging, `ctx.state` for storage
- [ ] NCBI requests go through `ncbi-http.ts`, and every wait takes `callSignal(ctx)`
- [ ] Count inputs use `countLimit()`; optional inputs are read through `clean()`
- [ ] A tool that returns submitter text sets `dataNotice`
- [ ] A changed tool, limit, or notice is carried into `docs/design.md`, `README.md`, the server instructions, and `skills/ncbi-geo-guide/`
- [ ] Handlers throw on failure with a declared reason; a failed part is a gap
- [ ] `format()` renders all data the LLM needs — different clients forward different surfaces (Claude Code → `structuredContent`, Claude Desktop → `content[]`); both must carry the same data
- [ ] Raw, domain, and output schemas follow what NCBI really omits: required and optional fields match its sparsity
- [ ] Normalization and `format()` preserve uncertainty; nothing is fabricated from missing upstream data
- [ ] Tests include a sparse upstream payload with fields left out
- [ ] New tool listed in `src/mcp-server/tools/definitions/index.ts`
- [ ] Tests use `createMockContext()` from `@cyanheads/mcp-ts-core/testing`
- [ ] `plugin.json` + `mcp.json` (Agent Plugins 1.0.0 — read by Codex, GitHub Copilot, VS Code, Kiro) populated — `plugin.json` `name` = the unscoped repo name (lowercase `a-z`, `0-9`, `-`, `.` only); `version`, `description`, `author`, `homepage`, `repository`, `license`, `keywords` from `package.json`; no other top-level field, `extensions` included. `mcp.json` holds one `"type": "stdio"` entry keyed by the unscoped name, `npx -y <full package name>`, and the same fixed `env` as `.codex-plugin/mcp.json`. Neither file carries a user-supplied variable (no `""`, no `${…}` besides `${PLUGIN_ROOT}`/`${PLUGIN_DATA}`): keys reach Codex through `.codex-plugin/mcp.json` `env_vars`, which works only while `.codex-plugin/plugin.json` keeps `"mcpServers": "./.codex-plugin/mcp.json"`
- [ ] `.codex-plugin/plugin.json` populated — `name`, `version`, `description`, `repository`, `license` from `package.json`; `interface.displayName` = the unscoped repo name (never the npm scope — `lint:packaging` enforces this); `interface.shortDescription` from `package.json` description
- [ ] `.codex-plugin/mcp.json` updated — server name key is the unscoped repo name; every user-supplied variable (API key, contact email, instance URL) is listed in `env_vars` so Codex forwards it from the user's environment. Never write `"KEY": ""` into `env` — an empty value replaces the user's exported key and is read as unset
- [ ] `.claude-plugin/plugin.json` populated — `name`, `version`, `description`, `author`, `repository`, `license`, `keywords` from `package.json`; inline `mcpServers` entry keyed by the unscoped repo name. Every user-supplied variable is declared under `userConfig` (`type`, `title`, `description`; `sensitive: true` for keys and tokens; `required: true` or `default: ""`) and referenced from `env` as `"KEY": "${user_config.<option>}"` — mirror the `user_config` block in `manifest.json`. Never write `"KEY": ""` into `env`
- [ ] Any new root dev path has a root-anchored line in `.mcpbignore`; `bun run bundle` and `lint:packaging` pass
- [ ] `lint:packaging` passes for the published skill, and `field-test` verified every gate and identifier claim in it against live tool behavior
- [ ] `npm run devcheck` passes
