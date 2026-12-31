---
name: ncbi-geo-guide
description: Judge GEO data before concluding from ncbigeo_* results. Covers which studies have readable values, groups named only in titles, telling logged from raw values, probes that disagree, failed samples, and unmatched table columns. Use when comparing a gene across groups, going from a paper to its data, counting studies or samples, pooling studies, or loading a matrix for SQL.
license: Apache-2.0
metadata:
  author: cyanheads
  version: "1.2"
---

## Scope

NCBI's Gene Expression Omnibus: study and sample records, NCBI's RNA-seq counts for human studies, the Series Matrix of array studies, and tables that submitters deposited. Keyless.

- Single-cell containers (H5, H5AD, RDS, MTX), signal tracks, and raw array files are listed with a URL and not read.
- Raw reads are in SRA and are not downloaded. The study record names the SRA study and BioProject, and each sequencing sample its experiment and runs.
- Nothing is normalized or tested. Fold changes and p-values come from your own calculation, the submitter's results table, or the GEO2R link.

## Identifiers

| Identifier | Comes from | Goes to |
|:--|:--|:--|
| Study (`GSE164073`) | ncbigeo_search_studies, or the study rows of ncbigeo_search_samples | every other data tool |
| Sample (`GSM4996084`) | ncbigeo_get_samples, or ncbigeo_search_samples in either view | ncbigeo_get_samples, ncbigeo_list_files, your own groups in ncbigeo_get_expression. ncbigeo_get_study answers with its study |
| Platform (`GPL570`) | platforms on a study, or a platform name in either search | both searches, ncbigeo_get_expression |
| Curated DataSet (`GDS…`) | curatedDataSets on a study row | ncbigeo_get_study, which answers with its study |
| Attribute key (`tissue`, `ch2:source`, `curated:disease state`) | attributes in ncbigeo_get_study or ncbigeo_get_samples | sample filters and grouping. SQL uses the column ncbigeo_get_samples lists beside the key |
| Row ID (`203928_x_at`, a Gene ID) | features in ncbigeo_get_expression | the features input, on the same platform only |
| File name | ncbigeo_list_files, the submitter tables of ncbigeo_get_study, or candidateFiles in ncbigeo_get_expression | ncbigeo_read_file |

## Gates

### Before saying something is absent

- **A study without a standard matrix can still have values.** Most sequencing studies keep them in a submitter's table. Check the submitter tables and the sample-level files before saying there is no data.
- **A study that lists no samples still has data.** It is usually a reanalysis of public data: the tables are its own, and the samples behind them are in `reanalysisOf`.
- **A gene or row ID that is not found may be written another way.** Look at `featureIdExamples` of the matrix, or `examples` of a table's identifier column, and ask again in that form.
- **A search on attributes finds one spelling.** A filter matches the whole name and the whole value, so `sex: female` misses the records that say `gender: F`. Give every likely name and value: [references/attribute-names.md](references/attribute-names.md). There are no ranges: for ages over 60, list 61, 62, and so on. When that still finds little, put the word in the text query or the sample source.
- **Check who deposited the data.** For a paper without a GEO link, open the accessions in `publication.namedStudies`. In the other direction, `namedInArticles` can lead from a study without a PubMed ID to a paper. Compare titles, authors and dates before attributing the data. A paper can mention a study it reused. If full text is unavailable, search by title words, then author and date range.
- **`not_measured`, `not_checked`, and `unknown_gene` are three answers.** The matrix has no row for the gene; a source was down, so ask again; neither NCBI nor the platform's table has a gene by that name for this organism. None of them means the gene is not expressed.
- **Ask for a microRNA with its strand**, as in `hsa-miR-21-5p`: `miR` is the mature microRNA and `mir` the stem-loop, whose values on an array are another molecule's. When `nearNames` lists what the platform or file has instead, choose by the name and say which you took; the two strands are different molecules. NCBI's counts have no mature microRNA, only the stem-loop's gene (`MIR21`), so report that as the gene's reads.
- **Private, deleted, and not found are three answers too.** Report the date that comes with the first two.
- **Read `gaps` first.** Whatever it lists was not looked at.

### Before counting

- **A sample can sit in several studies**: a SuperSeries and its parts, or a later study that reuses it. Count distinct GSM accessions, not the sum over studies.
- **A reanalysis repeats its source's data, possibly under no shared accession.** Read `reanalysisOf` and `reanalyzedBy` before pooling, and count the subjects once.
- **NCBI's counts can cover only part of a study.** `samplesWithCounts` or `samplesWithoutCounts` in ncbigeo_get_study says which samples. Check that before comparing groups.
- **In ncbigeo_search_samples, a study's matching count is final only when `complete` is true.** Otherwise read on, or search that study alone.
- **A sample is not always a subject.** Look for a patient, donor, or replicate attribute, and for titles that differ only in a replicate number. Repeat arrays of one tumor, or several libraries from one donor, are not independent observations.

### Before grouping

- **In a wide cohort, ask only for what you need.** Pick keys from ncbigeo_get_study and pass them as `attributes`. For the range of a numeric trait, read its `numeric` there instead of paging samples or writing SQL.
- **Copy the value from the sheet.** `gg`, `Gg` and `GG` can be three genotypes. When none has the casing you send, `where` can select all three. Check the returned values before using the group.
- **Read titles and descriptions when the attributes do not separate the groups.** Older studies often name the group only there. Build the groups yourself from the accessions.
- **One attribute can go by two names within a study.** GSE31210 writes `age (years)` on 241 samples and `age` on 5. Compare how many samples have a value with the sample count, and read `ungrouped`.
- **Two-channel arrays: find the reference before anything else.** Read both channels of a few samples. The channel that holds the same material everywhere is the reference. It is channel 2 in GSE178748 and channel 1 in GSE145082, so never assume.

### Before comparing values

- **Settle the scale.** Read the definition of `VALUE`, the processing notes, and `range` together. A minimum below zero means logged or centered values, or a ratio. A maximum under about 20 suggests log2 intensities, and one in the thousands suggests unlogged ones. If the three disagree, say so.
- **Subtract logged values, divide linear ones.** The difference between two means of log2 values is a log2 fold change. Their quotient means nothing.
- **State the direction of a two-channel ratio.** The submitter's definition says which channel is over which. With the reference on top, a high value means low expression.
- **Scale raw counts by library size.** Divide each count by its sample's `columnTotal`, or by the column's sum in a submitter's table. That sum leaves out rows such as `__no_feature` or `N_unmapped`, which count reads given to no gene. Leave them out of a sum of your own in SQL too. TPM and FPKM are scaled already.
- **A gene with a handful of reads per sample is unmeasurable there.** Show the counts instead of a fold change.
- **Look for failed samples.** A `columnTotal` far below the others in its group marks a poor library. Name the sample and give the result with and without it.
- **Look at the median beside the mean.** With three samples per group one outlier moves the mean, so show the single values too.
- **Report every probe of a gene separately.** Probes can measure different transcripts, or several genes at once: check `genes` on each row. Average them only when they agree, and say that you did. An `_x_at` probe set on an Affymetrix array can bind related sequences.
- **Compare methylation coordinates within one genome build.** Keep the probe ID with its `site`. On a probe shared by genes, the region can depend on which gene you selected. A probe lookup or a staged table can show regions for several genes together.
- **Check how a row was matched.** `via: alias` is the weakest link, since the alias can belong to another gene.

### Before pooling studies

- **NCBI's counts share one pipeline and one gene annotation**, so human RNA-seq studies that have them can be laid side by side. The studies still differ in lab, tissue handling, and library preparation: compare within each study first, then compare the differences.
- **Array values from different platforms, and submitters' own tables, share neither scale nor rows.** Match genes by Gene ID, and never pool the values themselves.
- **Check that a trait means the same thing in each study.** One reports fibrosis stages 0 to 4, another only mild and advanced.

### Before using a submitter's table

- **Establish what the numbers are**: raw counts, normalized values, or a results table. The processing notes, the file name, and whether the columns hold whole numbers usually settle it.
- **Leave unmatched columns unassigned until you know whose they are.** Compare them with the unmatched samples' titles. When `skippedAccessions` lists numbers, pass those to ncbigeo_get_samples: a deleted sample can keep its column in the table. GSE272731 has three.
- **A warning about identifiers means a spreadsheet turned gene names into dates.** `1-Mar` can be MARCH1 or MARC1. A search for those genes finds nothing, though the row is there.
- **Separate a row match from a gene identification.** Pass identifiers from the rows back in `genes` and use `geneMatches[].genes` for resolved names. An identifier can match literally without a known gene. Keep a remapping suffix such as `.18_2` and any `_PAR_Y` when selecting a particular Ensembl row. Use the base ID to find all copies. `not_searchable` means the table and the lookup lacked a comparable identifier. Check the examples and use `contains` with the spelling in the file.

## Workflows

**A paper to a gene's values.** Search studies by the PMID, PMCID, or DOI. Open each study found, since one may be a SuperSeries of the rest. Choose the attribute that separates the groups, then read the genes grouped by it. If no matrix has values, read the submitter's table and use the columns matched to samples.

**A study that lists no samples.** Read its own tables with ncbigeo_read_file. For the samples behind them, pass the GSM accessions of `reanalysisOf` to ncbigeo_get_samples as `samples`, without `study`: a call reads 500 and returns the rest in `deferred`. Open its GSE accessions as studies.

**Sample groups to raw reads.** Settle the groups, then call ncbigeo_get_samples for them with `include: ["identifiers"]` and take `srr` from `runs`. An empty `runs` means SRA has no public run. No `runs` beside an `srx` means they were not read, so repeat the call. A page of many samples takes longer with identifiers.

**A submitter's table with unmatched columns.** List the study's files and read the table without genes, to see its columns and how each was matched. Set the unmatched columns beside the unmatched samples' titles, the descriptions in the sample sheet, and `skippedAccessions`. Name the pairs you can support, and say which columns stay unassigned. Load the table with `stage`, and join on `gsm` only for the columns that have one.

**A trait to a cohort.** Search samples by the trait, with alternatives and a study type. Open the promising studies and check how each one words the trait. Load their sample sheets onto one canvas, and select the cohort in SQL.

**Correlating a gene with a measurement.** Load the genes for that study. The samples table comes with them, and its attributes are text. In DuckDB: `corr(e.value, TRY_CAST(s.ch1_mmse AS DOUBLE))`, with `e` joined to `s` on `gsm`. `TRY_CAST` turns text such as `>89` or `56 years` into NULL without a word, so count the NULLs before you report a mean or a correlation.

**SQL tables.** Any call that stages returns `staged`, with the `canvasId` and the names of its tables. Describe the canvas for the column names, then query it. Pass that ID as `canvas_id` to later calls to put more studies beside the first. Names start with the study's accession, a sample's for one of its files, or `samples` or `files` when no one study holds them all. A load narrowed to some genes or samples has a hash in its names, so it never replaces the full one. A canvas can expire or be reclaimed when idle. If it is gone, stage again without its ID. SQL compares text with its case and accents. Check spelling before translating a `where` filter to SQL. A matrix of a microRNA array has a `microrna` column to filter by.

| Table | One row per |
|:--|:--|
| `gse…_tpm`, `gse…_raw_count`, `gse…_gpl570` | row and sample, with `feature_id`, `gene_id`, `symbol`, `gsm`, `value`. The same name with `_wide` has a column per sample. Methylation sites add `chromosome`, `position`, `genome_build`, `gene_regions` and `island` when available |
| `gse…_samples` | sample |
| `gse…_totals` | sample, with `column_total`, beside NCBI counts only |
| `gse…_{file}_columns` | column of a submitter's table, with its header, role, `gsm`, `measure`, and `sum` |

Counts per million, by group:

```sql
SELECT s.ch1_infection, c.symbol, avg(c.value / t.column_total * 1e6) AS mean_cpm, count(*) AS n
FROM gse164073_raw_count c
JOIN gse164073_totals t USING (gsm)
JOIN gse164073_samples s USING (gsm)
GROUP BY ALL
```

## References

- [Attribute names](references/attribute-names.md): how submitters write common traits, with record counts, and Entrez field tags for the text query.
