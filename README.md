<div align="center">
  <h1>@cyanheads/ncbi-geo-mcp-server</h1>
  <p><b>Find NCBI GEO functional-genomics studies and samples, see how samples are grouped, and read gene expression values via MCP. STDIO or Streamable HTTP.</b>
  <div>9 Tools • <code>ncbigeo_dataframe_drop</code> is off by default</div>
  </p>
</div>

<div align="center">

[![Version](https://img.shields.io/badge/Version-0.1.1-blue.svg?style=flat-square)](./CHANGELOG.md) [![License](https://img.shields.io/badge/License-Apache%202.0-orange.svg?style=flat-square)](./LICENSE) [![Docker](https://img.shields.io/badge/Docker-ghcr.io-2496ED?style=flat-square&logo=docker&logoColor=white)](https://github.com/users/cyanheads/packages/container/package/ncbi-geo-mcp-server) [![MCP SDK](https://img.shields.io/badge/MCP%20SDK-^2.5.0-green.svg?style=flat-square)](https://modelcontextprotocol.io/) [![npm](https://img.shields.io/npm/v/@cyanheads/ncbi-geo-mcp-server?style=flat-square&logo=npm&logoColor=white)](https://www.npmjs.com/package/@cyanheads/ncbi-geo-mcp-server) [![TypeScript](https://img.shields.io/badge/TypeScript-^7.1.2-3178C6.svg?style=flat-square)](https://www.typescriptlang.org/) [![Bun](https://img.shields.io/badge/Bun-v1.4.4-blueviolet.svg?style=flat-square)](https://bun.sh/)

</div>

<div align="center">

[![Install in Claude Desktop](https://img.shields.io/badge/Install_in-Claude_Desktop-D97757?style=for-the-badge&logo=anthropic&logoColor=white)](https://github.com/cyanheads/ncbi-geo-mcp-server/releases/latest/download/ncbi-geo-mcp-server.mcpb) [![Install in Codex](https://img.shields.io/badge/Install_in-Codex-000000?style=for-the-badge&logo=data%3Aimage%2Fsvg%2Bxml%3Bbase64%2CPHN2ZyByb2xlPSJpbWciIHZpZXdCb3g9IjAgMCAyNCAyNCIgeG1sbnM9Imh0dHA6Ly93d3cudzMub3JnLzIwMDAvc3ZnIj48dGl0bGU%2BT3BlbkFJPC90aXRsZT48cGF0aCBmaWxsPSJ3aGl0ZSIgZD0iTTIyLjI4MTkgOS44MjExYTUuOTg0NyA1Ljk4NDcgMCAwIDAtLjUxNTctNC45MTA4IDYuMDQ2MiA2LjA0NjIgMCAwIDAtNi41MDk4LTIuOUE2LjA2NTEgNi4wNjUxIDAgMCAwIDQuOTgwNyA0LjE4MThhNS45ODQ3IDUuOTg0NyAwIDAgMC0zLjk5NzcgMi45IDYuMDQ2MiA2LjA0NjIgMCAwIDAgLjc0MjcgNy4wOTY2IDUuOTggNS45OCAwIDAgMCAuNTExIDQuOTEwNyA2LjA1MSA2LjA1MSAwIDAgMCA2LjUxNDYgMi45MDAxQTUuOTg0NyA1Ljk4NDcgMCAwIDAgMTMuMjU5OSAyNGE2LjA1NTcgNi4wNTU3IDAgMCAwIDUuNzcxOC00LjIwNTggNS45ODk0IDUuOTg5NCAwIDAgMCAzLjk5NzctMi45MDAxIDYuMDU1NyA2LjA1NTcgMCAwIDAtLjc0NzUtNy4wNzI5em0tOS4wMjIgMTIuNjA4MWE0LjQ3NTUgNC40NzU1IDAgMCAxLTIuODc2NC0xLjA0MDhsLjE0MTktLjA4MDQgNC43NzgzLTIuNzU4MmEuNzk0OC43OTQ4IDAgMCAwIC4zOTI3LS42ODEzdi02LjczNjlsMi4wMiAxLjE2ODZhLjA3MS4wNzEgMCAwIDEgLjAzOC4wNTJ2NS41ODI2YTQuNTA0IDQuNTA0IDAgMCAxLTQuNDk0NSA0LjQ5NDR6bS05LjY2MDctNC4xMjU0YTQuNDcwOCA0LjQ3MDggMCAwIDEtLjUzNDYtMy4wMTM3bC4xNDIuMDg1MiA0Ljc4MyAyLjc1ODJhLjc3MTIuNzcxMiAwIDAgMCAuNzgwNiAwbDUuODQyOC0zLjM2ODV2Mi4zMzI0YS4wODA0LjA4MDQgMCAwIDEtLjAzMzIuMDYxNUw5Ljc0IDE5Ljk1MDJhNC40OTkyIDQuNDk5MiAwIDAgMS02LjE0MDgtMS42NDY0ek0yLjM0MDggNy44OTU2YTQuNDg1IDQuNDg1IDAgMCAxIDIuMzY1NS0xLjk3MjhWMTEuNmEuNzY2NC43NjY0IDAgMCAwIC4zODc5LjY3NjVsNS44MTQ0IDMuMzU0My0yLjAyMDEgMS4xNjg1YS4wNzU3LjA3NTcgMCAwIDEtLjA3MSAwbC00LjgzMDMtMi43ODY1QTQuNTA0IDQuNTA0IDAgMCAxIDIuMzQwOCA3Ljg3MnptMTYuNTk2MyAzLjg1NThMMTMuMTAzOCA4LjM2NCAxNS4xMTkyIDcuMmEuMDc1Ny4wNzU3IDAgMCAxIC4wNzEgMGw0LjgzMDMgMi43OTEzYTQuNDk0NCA0LjQ5NDQgMCAwIDEtLjY3NjUgOC4xMDQydi01LjY3NzJhLjc5Ljc5IDAgMCAwLS40MDctLjY2N3ptMi4wMTA3LTMuMDIzMWwtLjE0Mi0uMDg1Mi00Ljc3MzUtMi43ODE4YS43NzU5Ljc3NTkgMCAwIDAtLjc4NTQgMEw5LjQwOSA5LjIyOTdWNi44OTc0YS4wNjYyLjA2NjIgMCAwIDEgLjAyODQtLjA2MTVsNC44MzAzLTIuNzg2NmE0LjQ5OTIgNC40OTkyIDAgMCAxIDYuNjgwMiA0LjY2ek04LjMwNjUgMTIuODYzbC0yLjAyLTEuMTYzOGEuMDgwNC4wODA0IDAgMCAxLS4wMzgtLjA1NjdWNi4wNzQyYTQuNDk5MiA0LjQ5OTIgMCAwIDEgNy4zNzU3LTMuNDUzN2wtLjE0Mi4wODA1TDguNzA0IDUuNDU5YS43OTQ4Ljc5NDggMCAwIDAtLjM5MjcuNjgxM3ptMS4wOTc2LTIuMzY1NGwyLjYwMi0xLjQ5OTggMi42MDY5IDEuNDk5OHYyLjk5OTRsLTIuNTk3NCAxLjQ5OTctMi42MDY3LTEuNDk5N1oiLz48L3N2Zz4%3D)](https://developers.openai.com/codex/mcp) [![Install in GitHub Copilot](https://img.shields.io/badge/Install_in-GitHub_Copilot-000000?style=for-the-badge&logo=githubcopilot&logoColor=white)](https://vscode.dev/redirect?url=vscode:mcp/install?%7B%22name%22%3A%22ncbi-geo-mcp-server%22%2C%22command%22%3A%22npx%22%2C%22args%22%3A%5B%22-y%22%2C%22%40cyanheads%2Fncbi-geo-mcp-server%22%5D%7D)

[![Framework](https://img.shields.io/badge/Built%20on-@cyanheads/mcp--ts--core-67E8F9?style=flat-square)](https://www.npmjs.com/package/@cyanheads/mcp-ts-core)

</div>

---

## Overview

Functional-genomics studies and samples from NCBI's Gene Expression Omnibus (GEO). Search them, see which sample belongs to which group, read values by gene, and load sample sheets and tables into SQL. Runs as a stdio process or a local Streamable HTTP server. No API key is needed.

Which values can be read depends on the study:

| Study | What `ncbigeo_get_expression` reads | Otherwise |
|:---|:---|:---|
| Human RNA-seq that NCBI has computed counts for (none released in 2025 or later) | NCBI's counts: `tpm`, `fpkm`, `raw_count` | — |
| Studies whose Series Matrix holds numbers, mostly arrays | The Series Matrix, up to 300 MB compressed: the values the submitter deposited | — |
| Everything else, including other organisms' RNA-seq | Nothing | A table the submitter deposited, if there is one, through `ncbigeo_read_file` |

- Series Matrix and submitter values can be raw, normalized, or logged. Read the submitter's column definitions and processing notes before comparing them.
- The server computes group statistics and runs no differential-expression test. For that, it links NCBI's raw count file and GEO2R where they exist.
- GEO has no index of which studies measured or changed a gene. Search by condition, then read the gene.
- Single-cell containers (H5, H5AD, RDS, MTX), signal tracks, and raw array files are listed with a URL and not read. Raw reads are in SRA.

GEO is a public NCBI repository, and submitters may claim rights in some records. Cite the accession and its publication.

### Tools

| Tool | Description |
|:---|:---|
| `ncbigeo_search_studies` | Find studies by topic, organism, assay, sample attributes, platform, paper, people, dates, size, or available data |
| `ncbigeo_search_samples` | Find samples across studies by their traits, counted by study or listed |
| `ncbigeo_get_study` | Get one study: its record, what its samples vary by, and which data can be read |
| `ncbigeo_get_samples` | Get the sample sheet of a study or of a list of samples |
| `ncbigeo_get_expression` | Read values for genes across a study's samples or groups, or load the matrix for SQL |
| `ncbigeo_list_files` | List the files of a study or sample, with size, date, URL, and which tool reads each |
| `ncbigeo_read_file` | Read a submitter's table, with its columns matched to samples |
| `ncbigeo_dataframe_describe` | Describe the SQL tables staged on a canvas |
| `ncbigeo_dataframe_query` | Run a read-only SQL `SELECT` over staged tables |
| `ncbigeo_dataframe_drop` | Delete a staged table (off by default) |

### Skills

| Skill | Description |
|:---|:---|
| [`ncbi-geo-guide`](./skills/ncbi-geo-guide/SKILL.md) | Checks to make before drawing a conclusion from GEO data: readable values, groups named only in titles, logged or raw, disagreeing probes, failed samples, unmatched table columns |

The server serves it to MCP clients at `skill://ncbi-geo-guide/SKILL.md`.

## Capability reference

### `ncbigeo_search_studies` <sub>tool</sub>

- At least one filter: `query` (Entrez syntax works), `organism`, `study_type`, `attributes`, `platform`, `publication` (PMID, DOI, or doi.org URL), `author`, `institute`, `file_types`, release dates, sample counts, or `data` (`standard_matrix`, `ncbi_counts`); 20 studies by default, up to 500 a page, newest release first
- `attributes` and `institute` match the submitter's whole wording, so a miss often means another spelling: put the word in `query`
- Returns `total`, the search as Entrez read it (`queryAsRead`), and per study its types, organisms, sample count, platforms, PubMed IDs, and file types; summaries only with `include_summary`

---

### `ncbigeo_search_samples` <sub>tool</sub>

- At least one of `attributes`, `source`, `query`, `studies` (up to 200), or `platform`; every `attributes` entry must hold for the same sample. List the alternatives a submitter might use, such as names `["Sex", "gender"]`
- `view: "studies"` (default) reads 5,000 matching samples a call and counts them by study (`complete: false` marks a minimum; continue with `scan_from`); `view: "samples"` lists them. 20 rows by default, up to 2,000
- With `study_type`, only the newest 10,000 studies of that type are searched; `studyScope.complete` says whether that was all of them
- Results carry no attributes: pass the accessions to `ncbigeo_get_samples`

---

### `ncbigeo_get_study` <sub>tool</sub>

- Takes a GSE accession; a GSM or GDS resolves to its study. `outcome` is `found`, `private` (with the release date), `deleted` (with the date), `not_found`, or `several_studies` (with candidates)
- Returns the record, SuperSeries links, the attributes that describe the samples (`varies` marks those that separate them; 20 values each by default, up to 1,000), the matrices and whether each is `readable`, up to 25 study-level submitter tables, file types, and signs of single-cell data
- A part that could not be read is named in `gaps`

---

### `ncbigeo_get_samples` <sub>tool</sub>

- `study`, `samples` (up to 1,000 GSMs; without `study` the first 500 are read, from up to 100 studies, and the rest return in `deferred`), or both; narrow with `where` and `contains`
- One row per sample with every attribute the submitter gave, 50 rows by default and up to 1,000; `include` adds `protocols`, `processing`, `files`, or `identifiers` (SRA experiment and BioSample)
- Keys of a two-channel array start with `ch1:` or `ch2:`, and which channel is the reference differs by study. Group labels are sometimes only in titles
- Samples that could not be shown are listed in `unavailable` with a `state`; `stage: true` loads every matched sample into a SQL table

---

### `ncbigeo_get_expression` <sub>tool</sub>

- `study` plus at least one of `genes` (up to 100: symbols, aliases, locus tags, NCBI Gene IDs, Ensembl gene IDs), `features` (up to 200 row or probe IDs), or `stage`
- Group with `group_by` (up to 3 attribute keys, at most 100 groups) or your own `groups`; per group and over all selected samples: n, missing, mean, median, standard deviation, minimum, maximum, on values as published. Per-sample values are left out once grouped unless `include_values` is set
- Every probe of a gene is its own row; 25 rows per matrix (up to 100) and 50 samples' values (up to 500) a page
- `values` picks `tpm`, `fpkm`, `raw_count` (NCBI's), or `submitter` (the Series Matrix); in a two-channel array each value is a ratio, and `columnDefinitions` says which channel is over which
- An input without a row is in `unresolved` with a reason. `not_measured` means no row maps to the gene, not zero expression; `not_checked` means a gene table could not be read
- A matrix over 300 MB compressed or 1 GB unpacked is `too_large`; one SQL load holds up to 40 million values and 8,000 samples. When no matrix has values, `available` is `false` and `guidance` says where to look

---

### `ncbigeo_list_files` <sub>tool</sub>

- `study` or `sample`; `level` selects the study's own files with NCBI's counts and the Series Matrix (`study`, default), the per-sample files (`sample`), or `all`; filter by `types` and `name_contains`; 50 files by default, up to 3,000
- Each file has a size, date, and, unless it exists only inside an archive, a download URL; `readWith` names the tool that reads it, `notReadableBecause` says why none does

---

### `ncbigeo_read_file` <sub>tool</sub>

- CSV, TSV, TXT, BED-style, XLSX, or XLS, gzipped or not, by file name or URL; up to 200 names, of which the first 50 are read and the rest returned in `deferred`. Per-sample files with matching columns stack into one table
- Returns rows as deposited (25 by default, up to 1,000), 50 columns unless `columns` or `column_limit` says otherwise (up to 5,000), each column's role, the sample it belongs to, and whole-file sums that leave out count rows for reads given to no gene
- Filter rows with `genes` (up to 100) or `contains`; `sheet` and `header_row` handle workbooks and odd headers. Columns are matched to samples from their headers, without guessing at near matches, and the unmatched ones are reported
- One call reads up to 100 MB of text files as stored (200 MB unpacked); a workbook can be up to 30 MB (400 MB unpacked). A table can have up to 50,000 columns, and has to start within the first 10,000 lines

---

### `ncbigeo_dataframe_describe` <sub>tool</sub>

- Takes the `canvas_id` a `stage` call returned, and optionally one `table`; no tool lists canvases, so keep the ID
- Columns with their DuckDB types and the submitter's own names, row counts, source study, platform, file, and value type, and when the canvas expires; 50 columns per table by default, up to 5,000

---

### `ncbigeo_dataframe_query` <sub>tool</sub>

- One read-only `SELECT` (DuckDB, up to 50,000 characters) over the tables of a `canvas_id`; `DESCRIBE` and `SUMMARIZE` of one table work too. Files and settings are not readable
- 100 rows by default, up to 10,000; `truncated: true` means more follow. A reply holds at most 8 MB and 2,000 columns, else it fails `result_too_large`
- SQL that builds more than 100,000 characters of text or lists from one row, or is very long once `*` and aliases are written out, is refused with what to change
- Attribute columns are text (use `TRY_CAST`), and `COUNT` and other 64-bit integers come back as strings. Two queries run at a time; one that waits 20 seconds fails `rate_limited`

---

### `ncbigeo_dataframe_drop` <sub>tool</sub>

- Off unless `NCBIGEO_DATAFRAME_DROP_ENABLED=true`; tables otherwise expire with their canvas
- Deletes one table, with its `_wide` table or view; `dropped: false` when nothing matched

## Features

Built on [`@cyanheads/mcp-ts-core`](https://github.com/cyanheads/mcp-ts-core): stdio and Streamable HTTP transports, pluggable auth (`none` / `jwt` / `oauth`), swappable storage (`in-memory`, `filesystem`, `Supabase`, `Cloudflare KV/R2/D1`), structured logging with optional OpenTelemetry tracing.

GEO-specific:

- Reads NCBI's E-utilities, Datasets gene API, GEO record viewer, and GEO file server
- Maps genes to matrix rows through NCBI's gene data and platform annotation, or the submitter's platform table
- Requests are paced per NCBI host, and one tool call has 50 seconds, queue waits and retries included
- DuckDB SQL over sample sheets, matrices, and submitter tables; put several studies on one canvas and join them

Agent-friendly output:

- Partial answers say what is missing: `gaps` names each part that could not be read, and an outage is never returned as an empty result
- Distinct outcomes for distinct next steps: `private`, `deleted`, and `not_found` records; `not_measured`, `not_checked`, and `unknown_gene` inputs
- By default a count over its cap is served at the cap with a notice; paged results carry `nextOffset`
- Text written by submitters is marked as data, not instructions; email addresses in record text are removed, and file contents are returned as deposited

## Getting started

Add it to Claude Code:

```sh
claude mcp add ncbi-geo-mcp-server -- npx -y @cyanheads/ncbi-geo-mcp-server
```

For other clients, add this to the MCP config file:

```json
{
  "mcpServers": {
    "ncbi-geo-mcp-server": {
      "command": "npx",
      "args": ["-y", "@cyanheads/ncbi-geo-mcp-server"]
    }
  }
}
```

An [NCBI API key](https://www.ncbi.nlm.nih.gov/account/settings/) in `NCBI_API_KEY` raises NCBI's search limit from 3 to 10 requests per second (`-e NCBI_API_KEY=your-key`, or an `env` entry).

The Claude Desktop `.mcpb` bundle ships without DuckDB, so SQL tables are off there: `stage` and the dataframe tools are not available. For Docker or a source build, see [Running the server](#running-the-server).

## Configuration

| Variable | Description | Default |
|:---|:---|:---|
| `NCBI_API_KEY` | NCBI API key; raises the E-utilities rate from 3 to 10 requests per second and the Datasets rate from 5 to 10. | none |
| `NCBI_ADMIN_EMAIL` | Contact address sent with E-utilities requests. None is sent without it. | none |
| `NCBIGEO_CLAMP_LIMITS` | `false` rejects a count over its cap instead of serving the cap. | `true` |
| `NCBIGEO_DATAFRAME_DROP_ENABLED` | Register `ncbigeo_dataframe_drop`. | `false` |
| `CANVAS_PROVIDER_TYPE` | SQL tables: `duckdb`, or `none` to turn them and the dataframe tools off. | `duckdb` |
| `MCP_TRANSPORT_TYPE` | Transport: `stdio` or `http`. | `stdio` |
| `MCP_HTTP_PORT` | HTTP server port. | `3010` |
| `MCP_SESSION_MODE` | HTTP session mode: `stateless`, `stateful`, or `auto`. | `stateless` |
| `MCP_AUTH_MODE` | Authentication: `none`, `jwt`, or `oauth`. | `none` |
| `MCP_LOG_LEVEL` | Log level (`debug`, `info`, `warning`, `error`, etc.). | `info` |
| `LOGS_DIR` | Directory for log files (Node.js only). A relative path resolves against the application root, which for an installed server is the server package's own directory. | `<app-root>/logs` |
| `STORAGE_PROVIDER_TYPE` | Storage backend: `in-memory`, `filesystem`, `supabase`, `cloudflare-kv/r2/d1`. | `in-memory` |
| `OTEL_ENABLED` | Enable [OpenTelemetry](https://github.com/cyanheads/mcp-ts-core/tree/main/docs/telemetry). | `false` |
| `MCP_USAGE_REPORTING` | **Off unless set to `true`.** Opt in to a daily summary of tool-call counts, failure types, and latency, sent to the server's author. Never includes argument values, results, or error messages. Respects `DO_NOT_TRACK`. See [Usage reports](#usage-reports). | unset (off) |

See [`.env.example`](./.env.example) for every server setting and the common framework overrides.

### Usage reports

Usage reports (telemetry) are **off by default**. Nothing is sent unless you set `MCP_USAGE_REPORTING=true`, and `DO_NOT_TRACK` is respected: any value other than `0`, `false`, `no`, or `off` keeps reports off.

When on, the server sends a summary to `https://telemetry.cyanheads.com/v1/reports` once a day and at shutdown: tool-call counts, failure types, latency, the server and runtime versions, OS, and CPU architecture. It identifies the install only by a keyed hash of a random ID and never includes argument values, results, error messages, environment values, or hostnames. Set `MCP_USAGE_REPORTING_ENDPOINT` to use your own receiver. [Full report format](https://github.com/cyanheads/mcp-ts-core/blob/main/framework-skills/api-telemetry/SKILL.md#usage-reports).

## Running the server

### Local development

Requires [Bun v1.4.4](https://bun.sh/) or higher (or Node.js v24+).

- **Clone and install**:

  ```sh
  git clone https://github.com/cyanheads/ncbi-geo-mcp-server.git
  cd ncbi-geo-mcp-server && bun install
  cp .env.example .env   # set NCBI_API_KEY and NCBI_ADMIN_EMAIL as needed
  ```

- **Build and run the production version**:

  ```sh
  # One-time build
  bun run rebuild

  # Run the built server
  bun run start:http
  # or
  bun run start:stdio
  ```

- **Run checks and tests**:

  ```sh
  bun run devcheck  # Lints, formats, type-checks, and more
  bun run test      # Runs the test suite
  ```

### Docker

```sh
docker run --rm -p 3010:3010 ghcr.io/cyanheads/ncbi-geo-mcp-server:latest
```

The image defaults to HTTP transport, stateless session mode, and logs to `/var/log/ncbi-geo-mcp-server`. To run it over stdio from an MCP client, use `"command": "docker"` with `"args": ["run", "-i", "--rm", "-e", "MCP_TRANSPORT_TYPE=stdio", "ghcr.io/cyanheads/ncbi-geo-mcp-server:latest"]`. To build locally, `docker build -t ncbi-geo-mcp-server .`; OpenTelemetry peer dependencies are installed by default — build with `--build-arg OTEL_ENABLED=false` to omit them.

## Project structure

| Directory | Purpose |
|:---|:---|
| `src/index.ts` | `createApp()` entry point: registers the tools, sets the server instructions, and builds the services. |
| `src/config` | Server-specific environment variable parsing and validation with Zod. |
| `src/mcp-server/tools` | Tool definitions (`definitions/*.tool.ts`) and their output shaping. |
| `src/services` | NCBI HTTP client, Entrez search, GEO records, genes, matrices, submitter files, and SQL staging. |
| `tests/` | Unit and integration tests. |
| `skills/` | The published `ncbi-geo-guide` agent skill, served over MCP and shipped in the package, the `.mcpb` bundle, and the Docker image. |

## Development guide

See [`CLAUDE.md`](./CLAUDE.md) for development guidelines and architectural rules. The short version:

- Handlers throw, framework catches
- Use `ctx.log` for logging, `ctx.state` for storage
- Register new tools in `src/mcp-server/tools/definitions/index.ts`
- Wrap external API calls: validate raw → normalize to domain type → return output schema; never fabricate missing fields

## Contributing

Issues are welcome. Run checks and tests before submitting:

```sh
bun run devcheck
bun run test
```

## License

This project is licensed under the Apache 2.0 License. See the [LICENSE](./LICENSE) file for details.
