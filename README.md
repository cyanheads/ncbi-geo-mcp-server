<div align="center">
  <h1>@cyanheads/ncbi-geo-mcp-server</h1>
  <p><b>Search NCBI GEO (Gene Expression Omnibus) studies and samples, read gene expression by sample or group, and open submitted data tables via MCP. STDIO or Streamable HTTP.</b>
  <div>9 Tools (+1 opt-in)</div>
  </p>
</div>

<div align="center">

[![Version](https://img.shields.io/badge/Version-0.2.0-blue.svg?style=flat-square)](./CHANGELOG.md) [![License](https://img.shields.io/badge/License-Apache%202.0-orange.svg?style=flat-square)](./LICENSE) [![Docker](https://img.shields.io/badge/Docker-ghcr.io-2496ED?style=flat-square&logo=docker&logoColor=white)](https://github.com/users/cyanheads/packages/container/package/ncbi-geo-mcp-server) [![MCP SDK](https://img.shields.io/badge/MCP%20SDK-^2.6.0-green.svg?style=flat-square)](https://modelcontextprotocol.io/) [![npm](https://img.shields.io/npm/v/@cyanheads/ncbi-geo-mcp-server?style=flat-square&logo=npm&logoColor=white)](https://www.npmjs.com/package/@cyanheads/ncbi-geo-mcp-server) [![TypeScript](https://img.shields.io/badge/TypeScript-^7.1.2-3178C6.svg?style=flat-square)](https://www.typescriptlang.org/) [![Bun](https://img.shields.io/badge/Bun-v1.5.0-blueviolet.svg?style=flat-square)](https://bun.sh/)

</div>

<div align="center">

[![Install in Claude Desktop](https://img.shields.io/badge/Install_in-Claude_Desktop-D97757?style=for-the-badge&logo=anthropic&logoColor=white)](https://github.com/cyanheads/ncbi-geo-mcp-server/releases/latest/download/ncbi-geo-mcp-server.mcpb) [![Install in Codex](https://img.shields.io/badge/Install_in-Codex-000000?style=for-the-badge&logo=data%3Aimage%2Fsvg%2Bxml%3Bbase64%2CPHN2ZyByb2xlPSJpbWciIHZpZXdCb3g9IjAgMCAyNCAyNCIgeG1sbnM9Imh0dHA6Ly93d3cudzMub3JnLzIwMDAvc3ZnIj48dGl0bGU%2BT3BlbkFJPC90aXRsZT48cGF0aCBmaWxsPSJ3aGl0ZSIgZD0iTTIyLjI4MTkgOS44MjExYTUuOTg0NyA1Ljk4NDcgMCAwIDAtLjUxNTctNC45MTA4IDYuMDQ2MiA2LjA0NjIgMCAwIDAtNi41MDk4LTIuOUE2LjA2NTEgNi4wNjUxIDAgMCAwIDQuOTgwNyA0LjE4MThhNS45ODQ3IDUuOTg0NyAwIDAgMC0zLjk5NzcgMi45IDYuMDQ2MiA2LjA0NjIgMCAwIDAgLjc0MjcgNy4wOTY2IDUuOTggNS45OCAwIDAgMCAuNTExIDQuOTEwNyA2LjA1MSA2LjA1MSAwIDAgMCA2LjUxNDYgMi45MDAxQTUuOTg0NyA1Ljk4NDcgMCAwIDAgMTMuMjU5OSAyNGE2LjA1NTcgNi4wNTU3IDAgMCAwIDUuNzcxOC00LjIwNTggNS45ODk0IDUuOTg5NCAwIDAgMCAzLjk5NzctMi45MDAxIDYuMDU1NyA2LjA1NTcgMCAwIDAtLjc0NzUtNy4wNzI5em0tOS4wMjIgMTIuNjA4MWE0LjQ3NTUgNC40NzU1IDAgMCAxLTIuODc2NC0xLjA0MDhsLjE0MTktLjA4MDQgNC43NzgzLTIuNzU4MmEuNzk0OC43OTQ4IDAgMCAwIC4zOTI3LS42ODEzdi02LjczNjlsMi4wMiAxLjE2ODZhLjA3MS4wNzEgMCAwIDEgLjAzOC4wNTJ2NS41ODI2YTQuNTA0IDQuNTA0IDAgMCAxLTQuNDk0NSA0LjQ5NDR6bS05LjY2MDctNC4xMjU0YTQuNDcwOCA0LjQ3MDggMCAwIDEtLjUzNDYtMy4wMTM3bC4xNDIuMDg1MiA0Ljc4MyAyLjc1ODJhLjc3MTIuNzcxMiAwIDAgMCAuNzgwNiAwbDUuODQyOC0zLjM2ODV2Mi4zMzI0YS4wODA0LjA4MDQgMCAwIDEtLjAzMzIuMDYxNUw5Ljc0IDE5Ljk1MDJhNC40OTkyIDQuNDk5MiAwIDAgMS02LjE0MDgtMS42NDY0ek0yLjM0MDggNy44OTU2YTQuNDg1IDQuNDg1IDAgMCAxIDIuMzY1NS0xLjk3MjhWMTEuNmEuNzY2NC43NjY0IDAgMCAwIC4zODc5LjY3NjVsNS44MTQ0IDMuMzU0My0yLjAyMDEgMS4xNjg1YS4wNzU3LjA3NTcgMCAwIDEtLjA3MSAwbC00LjgzMDMtMi43ODY1QTQuNTA0IDQuNTA0IDAgMCAxIDIuMzQwOCA3Ljg3MnptMTYuNTk2MyAzLjg1NThMMTMuMTAzOCA4LjM2NCAxNS4xMTkyIDcuMmEuMDc1Ny4wNzU3IDAgMCAxIC4wNzEgMGw0LjgzMDMgMi43OTEzYTQuNDk0NCA0LjQ5NDQgMCAwIDEtLjY3NjUgOC4xMDQydi01LjY3NzJhLjc5Ljc5IDAgMCAwLS40MDctLjY2N3ptMi4wMTA3LTMuMDIzMWwtLjE0Mi0uMDg1Mi00Ljc3MzUtMi43ODE4YS43NzU5Ljc3NTkgMCAwIDAtLjc4NTQgMEw5LjQwOSA5LjIyOTdWNi44OTc0YS4wNjYyLjA2NjIgMCAwIDEgLjAyODQtLjA2MTVsNC44MzAzLTIuNzg2NmE0LjQ5OTIgNC40OTkyIDAgMCAxIDYuNjgwMiA0LjY2ek04LjMwNjUgMTIuODYzbC0yLjAyLTEuMTYzOGEuMDgwNC4wODA0IDAgMCAxLS4wMzgtLjA1NjdWNi4wNzQyYTQuNDk5MiA0LjQ5OTIgMCAwIDEgNy4zNzU3LTMuNDUzN2wtLjE0Mi4wODA1TDguNzA0IDUuNDU5YS43OTQ4Ljc5NDggMCAwIDAtLjM5MjcuNjgxM3ptMS4wOTc2LTIuMzY1NGwyLjYwMi0xLjQ5OTggMi42MDY5IDEuNDk5OHYyLjk5OTRsLTIuNTk3NCAxLjQ5OTctMi42MDY3LTEuNDk5N1oiLz48L3N2Zz4%3D)](https://developers.openai.com/codex/mcp) [![Install in GitHub Copilot](https://img.shields.io/badge/Install_in-GitHub_Copilot-000000?style=for-the-badge&logo=githubcopilot&logoColor=white)](https://vscode.dev/redirect?url=vscode:mcp/install?%7B%22name%22%3A%22ncbi-geo-mcp-server%22%2C%22command%22%3A%22npx%22%2C%22args%22%3A%5B%22-y%22%2C%22%40cyanheads%2Fncbi-geo-mcp-server%22%5D%7D)

[![Framework](https://img.shields.io/badge/Built%20on-@cyanheads/mcp--ts--core-67E8F9?style=flat-square)](https://www.npmjs.com/package/@cyanheads/mcp-ts-core)

</div>

<div align="center">

**Public Hosted Server:** [https://ncbi-geo.caseyjhand.com/mcp](https://ncbi-geo.caseyjhand.com/mcp)

</div>

---

## Overview

More than 300,000 gene expression and other functional-genomics studies from NCBI's Gene Expression Omnibus (GEO). Find studies by disease, tissue, or paper, compare a gene across a study's sample groups, and query sample sheets and deposited tables with SQL. No API key needed.

### Tools

| Tool | Description |
|:---|:---|
| `ncbigeo_search_studies` | Find studies by topic, organism, assay, paper, author, date, size, or the data they hold |
| `ncbigeo_search_samples` | Find samples across studies by traits such as tissue, sex, or disease stage |
| `ncbigeo_get_study` | Open one study: its design, what its samples differ by, and which data can be read |
| `ncbigeo_get_samples` | Get the sample sheet, one row per sample with every attribute the submitter gave |
| `ncbigeo_get_expression` | Read genes across a study's samples or groups, from NCBI's human RNA-seq counts or the study's array values |
| `ncbigeo_list_files` | List the files of a study or sample, with sizes, URLs, and the tool that reads each |
| `ncbigeo_read_file` | Read a submitter's CSV, TSV, or Excel table, with its columns matched to samples |
| `ncbigeo_dataframe_describe` | Describe the tables loaded for SQL: columns, row counts, and sources |
| `ncbigeo_dataframe_query` | Run a read-only SQL `SELECT` (DuckDB) over the loaded tables |
| `ncbigeo_dataframe_drop` | Delete a loaded table (off by default) |

The [`ncbi-geo-guide`](./skills/ncbi-geo-guide/SKILL.md) agent skill ships with the server: what to check before comparing values or counting samples.

### Example

Does COL1A1 rise with liver fibrosis? Give `ncbigeo_get_expression` a study, a gene, and the attribute to group its samples by:

```json
{ "study": "GSE135251", "genes": ["COL1A1"], "group_by": ["fibrosis stage"] }
```

The answer has statistics for each stage, here from the liver biopsies of 206 people with fatty liver disease and 10 controls:

| Fibrosis stage | Samples | Mean TPM | Median TPM |
|:---|---:|---:|---:|
| 0 | 46 | 3.1 | 2.5 |
| 1 | 48 | 5.1 | 3.0 |
| 2 | 54 | 9.3 | 5.0 |
| 3 | 54 | 9.4 | 6.6 |
| 4 | 14 | 12.6 | 9.3 |

## Capability reference

### `ncbigeo_search_studies` <sub>tool</sub>

- Takes at least one filter: `query` (words or Entrez syntax), `organism`, `study_type`, `platform`, `attributes`, `author`, `institute`, `file_types`, release dates, or sample counts
- `publication` takes a PMID, PMCID, or DOI, alone or in its URL, and finds the studies GEO links to that paper. When GEO links no study, `publication.namedStudies` lists accessions mentioned in the available PubMed Central text. A paper may have reused those data
- `data` keeps studies that `ncbigeo_get_expression` can read: `ncbi_counts` for NCBI's RNA-seq counts, `standard_matrix` for those or array values
- Returns 20 studies by default and up to 500 a page, newest release first; `include_summary` adds their summaries
- `attributes` and `institute` match the submitter's whole wording. When one finds nothing, put the word in `query`
- GEO has no index of which studies measured or changed a gene. Search by condition, then read the gene

---

### `ncbigeo_search_samples` <sub>tool</sub>

- Takes at least one of `attributes`, `source` (tissue or cell), `query`, `studies` (up to 200), or `platform`; organism, assay, and dates narrow it further
- Each `attributes` entry lists names and values a submitter might use, such as `{"names": ["Sex", "gender"], "values": ["female", "F"]}`. A sample has to match every entry
- Values match whole, without ranges or wildcards: for ages over 60, list 61, 62, and so on
- `view: "studies"` (default) counts matches by study, 5,000 samples a call. `complete: false` marks a minimum, and `scan_from` reads on
- `view: "samples"` lists the samples; `ncbigeo_get_samples` has their attributes. Either view returns 20 rows by default, up to 2,000
- With `study_type`, the newest 10,000 studies that fit are searched; `studyScope.complete` says whether that was all

---

### `ncbigeo_get_study` <sub>tool</sub>

- Takes a GSE accession; a GSM or GDS resolves to its study
- Returns the study's design, the attributes that separate its samples (`varies: true`), the matrices that are `readable`, which samples have NCBI counts, and up to 25 of the submitter's study-level tables. Use `ncbigeo_list_files` for readmes and MTX labels
- If GEO lists no PubMed ID, `namedInArticles` gives the number of PubMed Central articles mentioning the accession and up to five results. Check `gaps` for incomplete lookups
- Lists 20 values per attribute by default, up to 1,000, and the span (`numeric`) of an attribute whose values are numbers
- `reanalysisOf` and `reanalyzedBy` name the studies and samples that share its data. A study that reanalyzes others can list no samples of its own
- `outcome` is `found`, `private` (with the release date), `deleted` (with the date), `not_found`, or `several_studies` (with candidates)

---

### `ncbigeo_get_samples` <sub>tool</sub>

- Takes a `study`, up to 1,000 `samples` (GSM), or both. Without a study, at most 500 are read and the rest return in `deferred`
- Returns 50 rows by default, up to 1,000. `attributes` picks the keys to return. `contains` ignores case and accents. `where` also ignores accents and prefers the requested spelling when values differ only in case, so `gg` selects a different genotype from `Gg`
- `include` adds `protocols`, `processing`, `files`, or `identifiers`: the BioSample, the SRA experiment, and its public runs (SRR), which hold the raw reads
- Some studies name their groups only in sample titles. In a two-channel array study, attribute keys start with `ch1:` or `ch2:`
- `unavailable` lists samples that could not be shown, each with its `state`; `stage: true` loads the matched samples for SQL

---

### `ncbigeo_get_expression` <sub>tool</sub>

Where a study's values come from, and which tool reads them:

| Source | Covers | Values | Read with |
|:---|:---|:---|:---|
| NCBI's RNA-seq counts | More than 27,000 human studies, almost all released by August 2024 | `tpm`, `fpkm`, `raw_count` | `ncbigeo_get_expression` |
| GEO's Series Matrix | More than 80,000 other studies, mostly arrays | `submitter`, as deposited | `ncbigeo_get_expression` |
| Submitter tables | Any other study with one, mouse RNA-seq included | As deposited | `ncbigeo_read_file` |

Single-cell containers (H5, H5AD, RDS, MTX), signal tracks, and raw array files are not read. `ncbigeo_list_files` gives their download URLs.

- Takes a `study` plus `genes` (up to 500), `features` (up to 500 row or probe IDs), or `stage`. A gene can be a symbol, alias, locus tag, NCBI Gene ID, Ensembl gene ID, FlyBase ID, or WormBase ID. On microRNA arrays it can also be a mature microRNA's miRBase name or accession (`hsa-miR-21-5p`)
- `group_by` takes up to 3 attribute keys and makes at most 100 groups; `groups` takes up to 50 lists of samples you name yourself. `attributes` picks the keys returned for each sample
- Returns n, missing, mean, median, standard deviation, minimum, and maximum. Single values are left out of grouped results unless `include_values` is set
- Runs no differential-expression test; `geo2rUrl` links GEO's own page for one, where the study has it
- Each probe of a gene is its own row. A page holds 25 rows per matrix (up to 100) and the values of 50 samples (up to 500), those with a value first
- On methylation arrays, `site` gives the chromosome, position and genome build when known. Check `geneRegions` and `island` where available. Both EPIC platforms GPL21145 and GPL23976 use the manifest deposited under GPL21145
- Submitter values can be raw, normalized, or logged, and two-channel arrays hold ratios: read `columnDefinitions` and `dataProcessing` before comparing
- `unresolved` says why an input has no row. `not_measured` means the matrix lacks the gene, which is not zero expression. For an unknown row ID, `featureIdExamples` shows how the matrix writes them
- A matrix over 300 MB compressed or 1 GB unpacked is `too_large`. `stage: true` loads up to 40 million values and 8,000 samples for SQL

---

### `ncbigeo_list_files` <sub>tool</sub>

- Takes a `study` or a `sample`. `level` picks the study's own files with NCBI's counts and the Series Matrix (`study`, default), the per-sample files (`sample`), or `all`
- `types` and `name_contains` filter the list; 50 files by default, up to 3,000
- `readWith` names the tool that reads a file, and `notReadableBecause` says why none does. A file that only an archive holds has no URL of its own

---

### `ncbigeo_read_file` <sub>tool</sub>

- Takes up to 200 file names or URLs and reads the first 50; the rest return in `deferred`. Per-sample files with matching columns stack into one table
- Reads CSV, TSV, TXT, BED-style, XLSX, and XLS, gzipped or not. `sheet` picks a workbook sheet, and `header_row` corrects a header read wrong
- Returns 25 rows by default (up to 1,000) and 50 columns (up to 5,000); `genes` (up to 500, microRNA names and accessions included), `contains`, and `columns` narrow the table, and `stage: true` loads it for SQL
- Each column comes with its role, identifier columns with `examples` to search for, and number columns with a whole-file sum (the library size, for counts). `sampleMatch` ties columns to samples and lists the ones it could not match. Headers can include a measure before or after the sample name, or an Illumina sample number
- `geneMatches[].genes` names the genes resolved for each input. A literal row match can lack a gene identification. `not_searchable` means the identifiers could not answer the question
- One call reads up to 100 MB of text files (200 MB unpacked). A workbook can be up to 30 MB, and a table up to 50,000 columns wide

---

### `ncbigeo_dataframe_describe` <sub>tool</sub>

- Takes the `canvas_id` of a set of loaded tables: `staged.canvasId` in the answer to any call with `stage: true`. Keep it, since no tool lists them
- Returns each table's row count, source, and columns, with DuckDB types and the submitter's own names; 50 columns per table by default, up to 5,000
- The default idle lifetime is 24 hours. Deployments can set a shorter lifetime or reclaim an idle canvas when full. Stage the data again if the canvas expires

---

### `ncbigeo_dataframe_query` <sub>tool</sub>

- Takes a `canvas_id` and one `SELECT` of up to 50,000 characters; `DESCRIBE` and `SUMMARIZE` of one table work too
- Returns 100 rows by default, up to 10,000; `truncated: true` means more follow. An answer over 8 MB or 2,000 columns fails `result_too_large`
- Repeated column names get numeric suffixes. An explicit alias such as `x:1` keeps its name even if two other columns are called `x`
- Attribute columns are text, so numbers need `TRY_CAST`, which turns a value such as `56 years` into NULL. `COUNT` and other 64-bit integers come back as strings
- Functions that read files or settings are refused, as is SQL that would build very long texts or lists

With the raw counts of GSE164073 loaded (`values: "raw_count"`, `stage: true`), this gives counts per million by group:

```sql
SELECT s.ch1_infection, avg(c.value / t.column_total * 1e6) AS mean_cpm, count(*) AS n
FROM gse164073_raw_count c
JOIN gse164073_totals t USING (gsm)
JOIN gse164073_samples s USING (gsm)
WHERE c.symbol = 'IFIT1'
GROUP BY ALL
```

---

### `ncbigeo_dataframe_drop` <sub>tool</sub>

- Registered only with `NCBIGEO_DATAFRAME_DROP_ENABLED=true`; tables otherwise expire on their own
- Takes a `canvas_id` and a `table`, and deletes the table with its `_wide` partner; `dropped: false` means nothing matched

## Features

Built on [`@cyanheads/mcp-ts-core`](https://github.com/cyanheads/mcp-ts-core): stdio and Streamable HTTP transports, pluggable auth (`none` / `jwt` / `oauth`), swappable storage (`in-memory`, `filesystem`, `Supabase`, `Cloudflare KV/R2/D1`), structured logging with optional OpenTelemetry tracing.

GEO-specific:

- Reads NCBI directly (E-utilities, the Datasets gene API, GEO's record viewer and file server), with no index to download first
- Finds a gene's rows through NCBI's gene records and platform annotation, then through the submitter's platform table
- Loads sample sheets, matrices, and submitter tables into DuckDB; pass the same `canvas_id` again to join several studies
- Paces requests to each NCBI host and gives a tool call 50 seconds
- Callers of one HTTP server share its NCBI queues, two large file reads, and two SQL queries at a time; a wait over 20 seconds fails `rate_limited` with `retryAfter`

Agent-friendly output:

- Partial answers: `gaps` names each part that could not be read, and an outage is never returned as an empty result
- Typed outcomes: `private`, `deleted`, and `not_found` records; `not_measured`, `not_checked`, and `unknown_gene` inputs
- Double counting: a notice names a SuperSeries, which repeats the samples of its parts, `sharedWith` lists studies that hold the same samples, and `reanalysisOf` and `reanalyzedBy` link reanalyses
- Limits: a count over its cap is served at the cap with a notice, and paged results carry `nextOffset`
- Submitter text is marked as data, not instructions. Email addresses are removed from record text, while file contents are returned as deposited

## Getting started

Connect to the hosted instance, no install:

```sh
claude mcp add --transport http ncbi-geo-mcp-server https://ncbi-geo.caseyjhand.com/mcp
```

Or run it locally. Add it to Claude Code:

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

Then ask something like:

- Which GEO studies have synovial tissue from women with rheumatoid arthritis?
- Find the GEO data behind PMID 34022129 and compare IFIT1 between infected and mock samples in each tissue.
- Load the GSE31210 sample sheet and count relapses by pathological stage and smoking status.

An optional [NCBI API key](https://www.ncbi.nlm.nih.gov/account/settings/) in `NCBI_API_KEY` raises NCBI's search limit from 3 to 10 requests per second (`-e NCBI_API_KEY=your-key`, or an `env` entry).

The Claude Desktop bundle comes without SQL: `stage` and the dataframe tools are off there. For Docker or a source build, see [Running the server](#running-the-server).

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

Requires [Bun v1.5.0](https://bun.sh/) or higher (or Node.js v24+).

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

The MCP endpoint is then `http://localhost:3010/mcp`.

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

GEO data has its own terms: NCBI [places no restrictions](https://www.ncbi.nlm.nih.gov/geo/info/disclaimer.html) on its use, but submitters may claim rights in what they deposited. Cite the accession and its publication.
