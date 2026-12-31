# ncbi-geo-mcp-server - Directory Structure

Generated on: 2026-12-31 04:49:32

```text
ncbi-geo-mcp-server/
├── .claude-plugin/
│   └── plugin.json
├── .codex-plugin/
│   ├── mcp.json
│   └── plugin.json
├── .github/
│   ├── ISSUE_TEMPLATE/
│   │   ├── bug_report.yml
│   │   ├── config.yml
│   │   └── feature_request.yml
│   ├── workflows/
│   │   └── codeql.yml
│   ├── CODE_OF_CONDUCT.md
│   ├── CONTRIBUTING.md
│   ├── FUNDING.yml
│   └── SECURITY.md
├── .vscode/
│   ├── extensions.json
│   └── settings.json
├── changelog/
│   ├── 0.1.x/
│   ├── 0.2.x/
│   └── template.md
├── docs/
│   └── design.md
├── framework-skills/
│   ├── add-app-tool/
│   │   └── SKILL.md
│   ├── add-prompt/
│   │   └── SKILL.md
│   ├── add-resource/
│   │   └── SKILL.md
│   ├── add-service/
│   │   └── SKILL.md
│   ├── add-skill/
│   │   └── SKILL.md
│   ├── add-test/
│   │   └── SKILL.md
│   ├── add-tool/
│   │   └── SKILL.md
│   ├── api-auth/
│   │   └── SKILL.md
│   ├── api-canvas/
│   │   └── SKILL.md
│   ├── api-config/
│   │   └── SKILL.md
│   ├── api-context/
│   │   └── SKILL.md
│   ├── api-errors/
│   │   └── SKILL.md
│   ├── api-linter/
│   │   └── SKILL.md
│   ├── api-mirror/
│   │   └── SKILL.md
│   ├── api-services/
│   │   ├── references/
│   │   │   ├── graph.md
│   │   │   ├── llm.md
│   │   │   └── speech.md
│   │   └── SKILL.md
│   ├── api-telemetry/
│   │   └── SKILL.md
│   ├── api-testing/
│   │   └── SKILL.md
│   ├── api-utils/
│   │   ├── references/
│   │   │   ├── formatting.md
│   │   │   ├── parsing.md
│   │   │   └── security.md
│   │   └── SKILL.md
│   ├── api-workers/
│   │   └── SKILL.md
│   ├── code-simplifier/
│   │   └── SKILL.md
│   ├── design-mcp-server/
│   │   └── SKILL.md
│   ├── field-test/
│   │   └── SKILL.md
│   ├── git-wrapup/
│   │   └── SKILL.md
│   ├── maintenance/
│   │   └── SKILL.md
│   ├── orchestrations/
│   │   ├── workflows/
│   │   │   ├── field-test-fix.md
│   │   │   ├── fix-wrapup-release.md
│   │   │   ├── greenfield-build.md
│   │   │   └── maintenance-release.md
│   │   └── SKILL.md
│   ├── polish-docs-meta/
│   │   ├── references/
│   │   │   ├── agent-protocol.md
│   │   │   ├── package-meta.md
│   │   │   ├── readme.md
│   │   │   └── server-json.md
│   │   └── SKILL.md
│   ├── release-and-publish/
│   │   └── SKILL.md
│   ├── release-pr-review/
│   │   └── SKILL.md
│   ├── report-issue-framework/
│   │   └── SKILL.md
│   ├── report-issue-local/
│   │   └── SKILL.md
│   ├── security-pass/
│   │   └── SKILL.md
│   ├── setup/
│   │   └── SKILL.md
│   ├── techniques/
│   │   ├── references/
│   │   │   └── outline-on-overflow.md
│   │   └── SKILL.md
│   └── tool-defs-analysis/
│       └── SKILL.md
├── scripts/
│   ├── build-changelog.ts
│   ├── build.ts
│   ├── check-dependency-specifiers.ts
│   ├── check-docs-sync.ts
│   ├── check-framework-antipatterns.ts
│   ├── check-skill-versions.ts
│   ├── check-skills-sync.ts
│   ├── clean-mcpb.ts
│   ├── clean.ts
│   ├── devcheck.ts
│   ├── install-otel.ts
│   ├── lint-mcp.ts
│   ├── lint-packaging.ts
│   ├── list-skills.ts
│   ├── release-github.ts
│   └── tree.ts
├── skills/
│   └── ncbi-geo-guide/
│       ├── references/
│       │   └── attribute-names.md
│       └── SKILL.md
├── src/
│   ├── config/
│   │   └── server-config.ts
│   ├── mcp-server/
│   │   └── tools/
│   │       ├── definitions/
│   │       │   ├── dataframe-describe.tool.ts
│   │       │   ├── dataframe-drop.tool.ts
│   │       │   ├── dataframe-query.tool.ts
│   │       │   ├── get-expression.tool.ts
│   │       │   ├── get-samples.tool.ts
│   │       │   ├── get-study.tool.ts
│   │       │   ├── index.ts
│   │       │   ├── list-files.tool.ts
│   │       │   ├── read-file.tool.ts
│   │       │   ├── search-samples.tool.ts
│   │       │   └── search-studies.tool.ts
│   │       ├── count-limit.ts
│   │       ├── dataframe-errors.ts
│   │       ├── dataframe-page.ts
│   │       ├── expression-format.ts
│   │       ├── expression-matrix.ts
│   │       ├── expression-notices.ts
│   │       ├── expression-output.ts
│   │       ├── file-columns.ts
│   │       ├── file-entries.ts
│   │       ├── file-genes.ts
│   │       ├── file-link.ts
│   │       ├── file-listing.ts
│   │       ├── file-notices.ts
│   │       ├── file-reads.ts
│   │       ├── file-rows.ts
│   │       ├── file-samples.ts
│   │       ├── file-stage.ts
│   │       ├── file-table-format.ts
│   │       ├── file-table-output.ts
│   │       ├── gene-rows.ts
│   │       ├── gene-tables.ts
│   │       ├── greek-names.ts
│   │       ├── inputs.ts
│   │       ├── matrix-file.ts
│   │       ├── mtx-labels.ts
│   │       ├── no-match.ts
│   │       ├── no-samples.ts
│   │       ├── notices.ts
│   │       ├── sample-format.ts
│   │       ├── sample-groups.ts
│   │       ├── sample-rows.ts
│   │       ├── sample-runs.ts
│   │       ├── search-inputs.ts
│   │       ├── search-notices.ts
│   │       ├── search-output.ts
│   │       ├── search-sample-scan.ts
│   │       ├── search-sample-views.ts
│   │       ├── shared-output.ts
│   │       ├── sheet-lookup.ts
│   │       ├── stem-loops.ts
│   │       ├── study-data.ts
│   │       ├── study-format.ts
│   │       ├── study-lookup.ts
│   │       ├── study-matrices.ts
│   │       ├── study-output.ts
│   │       ├── study-overview.ts
│   │       └── submitter-text.ts
│   ├── services/
│   │   ├── canvas/
│   │   │   ├── caller-sql.ts
│   │   │   ├── canvas-accessor.ts
│   │   │   ├── common-value.ts
│   │   │   ├── file-stage.ts
│   │   │   ├── matrix-stage.ts
│   │   │   ├── sample-sheet-stage.ts
│   │   │   ├── sql-functions.ts
│   │   │   ├── sql-names.ts
│   │   │   ├── sql-part.ts
│   │   │   ├── sql-size.ts
│   │   │   ├── sql-tree.ts
│   │   │   ├── sql-value.ts
│   │   │   ├── stage-writer.ts
│   │   │   ├── staging-service.ts
│   │   │   └── table-metadata.ts
│   │   ├── entrez/
│   │   │   ├── entrez-service.ts
│   │   │   ├── field-tags.ts
│   │   │   ├── pmc-article.ts
│   │   │   ├── pmc-search.ts
│   │   │   ├── publication.ts
│   │   │   ├── query-builder.ts
│   │   │   ├── sra-runs.ts
│   │   │   └── study-types.ts
│   │   ├── files/
│   │   │   ├── cells.ts
│   │   │   ├── column-match.ts
│   │   │   ├── column-profile.ts
│   │   │   ├── file-errors.ts
│   │   │   ├── file-format.ts
│   │   │   ├── file-url.ts
│   │   │   ├── free-name.ts
│   │   │   ├── leading-rows.ts
│   │   │   ├── row-filter.ts
│   │   │   ├── stack.ts
│   │   │   ├── table-reader.ts
│   │   │   ├── table-shape.ts
│   │   │   ├── tally.ts
│   │   │   ├── text-table.ts
│   │   │   ├── workbook.ts
│   │   │   ├── xls-sheets.ts
│   │   │   └── zip-directory.ts
│   │   ├── genes/
│   │   │   ├── gene-service.ts
│   │   │   ├── human-gene-table.ts
│   │   │   ├── microrna-names.ts
│   │   │   ├── microrna-rows.ts
│   │   │   ├── platform-annotation-service.ts
│   │   │   ├── probe-sites.ts
│   │   │   └── systematic-ids.ts
│   │   ├── geo/
│   │   │   ├── attributes.ts
│   │   │   ├── curated-groups.ts
│   │   │   ├── matrix-header.ts
│   │   │   ├── numeric-span.ts
│   │   │   ├── record-service.ts
│   │   │   ├── sample-sheet-service.ts
│   │   │   └── soft-parser.ts
│   │   ├── matrix/
│   │   │   ├── matrix-reader.ts
│   │   │   ├── matrix-service.ts
│   │   │   └── stats.ts
│   │   ├── ncbi/
│   │   │   ├── accession.ts
│   │   │   ├── call-budget.ts
│   │   │   ├── dates.ts
│   │   │   ├── email-addresses.ts
│   │   │   ├── expiring-cache.ts
│   │   │   ├── held-body.ts
│   │   │   ├── hosts.ts
│   │   │   ├── large-reads.ts
│   │   │   ├── limits.ts
│   │   │   ├── ncbi-http.ts
│   │   │   ├── plain-text.ts
│   │   │   ├── read-body.ts
│   │   │   ├── retry-read.ts
│   │   │   ├── slot-line.ts
│   │   │   ├── static-listing.ts
│   │   │   ├── types.ts
│   │   │   └── upstream-errors.ts
│   │   └── services.ts
│   └── index.ts
├── tests/
│   ├── config/
│   │   └── server-config.test.ts
│   ├── fixtures/
│   │   ├── curated/
│   │   │   └── GDS810.soft.txt
│   │   ├── datasets/
│   │   │   ├── cap1.json
│   │   │   ├── discontinued-ids.json
│   │   │   ├── fly.json
│   │   │   ├── merged-ids.json
│   │   │   ├── mouse.json
│   │   │   ├── nap1.json
│   │   │   ├── tp53.json
│   │   │   ├── unknown-organism.json
│   │   │   └── yeast-strain.json
│   │   ├── eutils/
│   │   │   ├── efetch-sra-runinfo.csv
│   │   │   ├── elink-pubmed-gds-none.json
│   │   │   ├── elink-pubmed-gds.json
│   │   │   ├── esearch-gds-bad-range.json
│   │   │   ├── esearch-gds-letters.json
│   │   │   ├── esearch-gds-phrase-missing.json
│   │   │   ├── esearch-gds-quoted-missing-in-or.json
│   │   │   ├── esearch-gds-quoted-missing.json
│   │   │   ├── esearch-gds-range-zero.json
│   │   │   ├── esearch-gds-ranges.json
│   │   │   ├── esearch-gds-scope-zero.json
│   │   │   ├── esearch-gds-zero.json
│   │   │   ├── esearch-gene-slash.json
│   │   │   ├── esummary-gds-search.json
│   │   │   └── esummary-gds.json
│   │   ├── files/
│   │   │   ├── featurecounts.txt
│   │   │   ├── GSE164073_counts.csv
│   │   │   ├── GSE207704_CLDN4_RNAseq.txt
│   │   │   ├── GSE249301_CountMatrix.txt
│   │   │   ├── GSE272731_counts.txt
│   │   │   └── macs-peaks.txt
│   │   ├── genes/
│   │   │   └── human-gene-table.tsv
│   │   ├── matrix/
│   │   │   ├── GSE1297_series_matrix.txt
│   │   │   ├── GSE164073_norm_counts_TPM.tsv
│   │   │   └── GSE272731_series_matrix.txt
│   │   ├── platforms/
│   │   │   ├── GPL1390.txt
│   │   │   ├── GPL6246.txt
│   │   │   ├── GPL891.txt
│   │   │   └── GPL96.annot.txt
│   │   ├── static/
│   │   │   ├── GSE1297-study.html
│   │   │   ├── GSE3165-matrix.html
│   │   │   └── GSE64469-filelist.txt
│   │   └── viewer/
│   │       ├── deleted.html
│   │       ├── GSE1297.self.txt
│   │       ├── GSE178748.gsm.txt
│   │       ├── GSE196218.self.txt
│   │       ├── GSM21203.quick.txt
│   │       ├── not-found.html
│   │       └── private.html
│   ├── fuzz/
│   ├── helpers/
│   │   ├── canvas.ts
│   │   ├── captured-log.ts
│   │   ├── context.ts
│   │   ├── expression-data.ts
│   │   ├── fake-clock.ts
│   │   ├── fixtures.ts
│   │   ├── geo-answers.ts
│   │   ├── geo-records.ts
│   │   ├── markdown.ts
│   │   ├── ncbi-router.ts
│   │   ├── open-tables.ts
│   │   ├── search-answers.ts
│   │   ├── services.ts
│   │   ├── sra-answers.ts
│   │   ├── staged-data.ts
│   │   ├── submitter-files.ts
│   │   ├── tool-calls.ts
│   │   └── workbooks.ts
│   ├── integration/
│   ├── services/
│   │   ├── canvas/
│   │   │   ├── caller-sql.test.ts
│   │   │   ├── canvas-accessor.test.ts
│   │   │   ├── common-value.test.ts
│   │   │   ├── file-stage.test.ts
│   │   │   ├── matrix-stage-limit.test.ts
│   │   │   ├── matrix-stage.test.ts
│   │   │   ├── sample-sheet-stage.test.ts
│   │   │   ├── sql-names.test.ts
│   │   │   ├── sql-value.test.ts
│   │   │   ├── stage-writer.test.ts
│   │   │   ├── staging-service.test.ts
│   │   │   └── table-metadata.test.ts
│   │   ├── entrez/
│   │   │   ├── entrez-service.test.ts
│   │   │   ├── field-tags.test.ts
│   │   │   ├── pmc-article.test.ts
│   │   │   ├── query-builder.test.ts
│   │   │   ├── sra-runs.test.ts
│   │   │   └── study-types.test.ts
│   │   ├── files/
│   │   │   ├── cells.test.ts
│   │   │   ├── column-match.test.ts
│   │   │   ├── column-profile.test.ts
│   │   │   ├── file-errors.test.ts
│   │   │   ├── file-format.test.ts
│   │   │   ├── file-url.test.ts
│   │   │   ├── row-filter.test.ts
│   │   │   ├── stack.test.ts
│   │   │   ├── table-reader.test.ts
│   │   │   ├── table-shape.test.ts
│   │   │   ├── text-table.test.ts
│   │   │   ├── workbook.test.ts
│   │   │   ├── xls-sheets.test.ts
│   │   │   └── zip-directory.test.ts
│   │   ├── genes/
│   │   │   ├── gene-service.test.ts
│   │   │   ├── human-gene-table.test.ts
│   │   │   ├── microrna-names.test.ts
│   │   │   ├── microrna-rows.test.ts
│   │   │   └── platform-annotation-service.test.ts
│   │   ├── geo/
│   │   │   ├── attributes.test.ts
│   │   │   ├── curated-groups.test.ts
│   │   │   ├── matrix-header.test.ts
│   │   │   ├── numeric-span.test.ts
│   │   │   ├── record-service.test.ts
│   │   │   ├── sample-sheet-service.test.ts
│   │   │   └── soft-parser.test.ts
│   │   ├── matrix/
│   │   │   ├── matrix-reader.test.ts
│   │   │   ├── matrix-service.test.ts
│   │   │   └── stats.test.ts
│   │   └── ncbi/
│   │       ├── accession.test.ts
│   │       ├── call-budget.test.ts
│   │       ├── dates.test.ts
│   │       ├── email-addresses.test.ts
│   │       ├── expiring-cache.test.ts
│   │       ├── held-body.test.ts
│   │       ├── large-reads.test.ts
│   │       ├── ncbi-http.test.ts
│   │       ├── plain-text.test.ts
│   │       ├── read-body.test.ts
│   │       ├── retry-read.test.ts
│   │       ├── static-listing.test.ts
│   │       └── upstream-errors.test.ts
│   ├── tools/
│   │   ├── definitions/
│   │   │   ├── dataframe-describe.tool.test.ts
│   │   │   ├── dataframe-drop.tool.test.ts
│   │   │   ├── dataframe-query.tool.test.ts
│   │   │   ├── get-expression.tool.test.ts
│   │   │   ├── get-samples.tool.test.ts
│   │   │   ├── get-study.tool.test.ts
│   │   │   ├── list-files.tool.test.ts
│   │   │   ├── read-file.tool.test.ts
│   │   │   ├── search-samples.tool.test.ts
│   │   │   └── search-studies.tool.test.ts
│   │   ├── count-limit.test.ts
│   │   ├── dataframe-errors.test.ts
│   │   ├── dataframe-page.test.ts
│   │   ├── expression-methylation.test.ts
│   │   ├── expression-micrornas.test.ts
│   │   ├── file-genes.test.ts
│   │   ├── file-link.test.ts
│   │   ├── file-micrornas.test.ts
│   │   ├── file-samples.test.ts
│   │   ├── file-stacks.test.ts
│   │   ├── file-stage.test.ts
│   │   ├── gene-rows.test.ts
│   │   ├── inputs.test.ts
│   │   ├── matrix-file.test.ts
│   │   ├── mtx-labels.test.ts
│   │   ├── notices.test.ts
│   │   ├── sample-groups.test.ts
│   │   ├── sample-runs.test.ts
│   │   ├── shared-output.test.ts
│   │   ├── study-data.test.ts
│   │   ├── study-matrices.test.ts
│   │   ├── submitter-text.test.ts
│   │   └── systematic-genes.test.ts
│   └── index.test.ts
├── .dockerignore
├── .env.example
├── .gitattributes
├── .gitignore
├── .mcpbignore
├── AGENTS.md
├── biome.json
├── bun.lock
├── bunfig.toml
├── CHANGELOG.md
├── CLAUDE.md
├── devcheck.config.json
├── Dockerfile
├── LICENSE
├── manifest.json
├── mcp.json
├── package.json
├── plugin.json
├── README.md
├── server.json
├── tsconfig.build.json
├── tsconfig.json
├── tsconfig.scripts.json
└── vitest.config.ts
```

_Note: This tree excludes files and directories matched by .gitignore and default patterns._
