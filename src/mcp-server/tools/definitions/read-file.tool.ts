/**
 * @fileoverview `ncbigeo_read_file`: the rows of a submitter's table, what its columns hold, and which sample each belongs to, or the table loaded for SQL.
 * @module mcp-server/tools/definitions/read-file
 */

import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { countLimit } from '@/mcp-server/tools/count-limit.js';
import {
  fileColumns,
  quotedNames,
  STACK_COLUMNS,
  selectColumns,
} from '@/mcp-server/tools/file-columns.js';
import { fileEntries } from '@/mcp-server/tools/file-entries.js';
import { findGenes, wantedGenes } from '@/mcp-server/tools/file-genes.js';
import {
  addCellNotices,
  addFileNotices,
  addGeneNotices,
  addIdentifierNotice,
  addMatchNotices,
} from '@/mcp-server/tools/file-notices.js';
import { askedFiles, openFiles } from '@/mcp-server/tools/file-reads.js';
import { readPage } from '@/mcp-server/tools/file-rows.js';
import {
  addNoSamplesNotices,
  joinMatches,
  matchFile,
  organismsOf,
  processingOf,
  readSheets,
  samplesOfColumns,
} from '@/mcp-server/tools/file-samples.js';
import { stageFiles } from '@/mcp-server/tools/file-stage.js';
import { renderFileTable } from '@/mcp-server/tools/file-table-format.js';
import { fileTableOutput } from '@/mcp-server/tools/file-table-output.js';
import { lookUpGenes } from '@/mcp-server/tools/gene-rows.js';
import { canvasIdInput, clean, offsetInput } from '@/mcp-server/tools/inputs.js';
import { Notices, noticeEnrichment, noticeTrailer } from '@/mcp-server/tools/notices.js';
import { nextOffset } from '@/mcp-server/tools/shared-output.js';
import { DATA_NOTICE } from '@/mcp-server/tools/submitter-text.js';
import { joinNoted } from '@/services/files/column-profile.js';
import { stackTables } from '@/services/files/stack.js';
import { MAX_LINES_BEFORE_TABLE } from '@/services/ncbi/limits.js';
import type { Gap, TableSelection } from '@/services/ncbi/types.js';
import { getServices } from '@/services/services.js';

const MAX_FILES = 50;

/** Columns named in the message about one that is not there. */
const NAMED_COLUMNS = 100;

const rowLimit = countLimit({
  field: 'limit',
  default: 25,
  cap: 1000,
  description: 'Rows to return.',
});

const columnLimit = countLimit({
  field: 'column_limit',
  default: 50,
  cap: 5000,
  description:
    'Columns to describe and show when columns is not given, and the most entries of each list in sampleMatch.',
});

export const readFileTool = tool('ncbigeo_read_file', {
  description:
    "Read a submitter's table: CSV, TSV, TXT, BED-style, XLSX, or XLS, gzipped or not. Pass file names or URLs from ncbigeo_get_study or ncbigeo_list_files. Several per-sample files with matching columns stack into one table. Returns rows as deposited, what each column holds, which columns belong to which sample, and each numeric column's sum over the whole file, which is the library size of a count column: rows such as __no_feature, which count reads given to no gene, are left out of it.",
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true },

  errors: [
    {
      reason: 'invalid_file',
      code: JsonRpcErrorCode.ValidationError,
      when: 'No entry of files is the name or URL of a GEO file',
      recovery: 'Pass a name or URL exactly as ncbigeo_list_files returned it.',
    },
    {
      reason: 'unknown_sheet',
      code: JsonRpcErrorCode.ValidationError,
      when: 'The workbook has no sheet of this name',
      recovery: 'Use a sheet name from the message.',
      thrownBy: 'service',
    },
    {
      reason: 'unknown_column',
      code: JsonRpcErrorCode.ValidationError,
      when: 'columns names a column the table lacks',
      recovery: 'Use column names from the message.',
    },
    {
      reason: 'all_files_failed',
      code: JsonRpcErrorCode.NotFound,
      when: 'No file could be read, and none for an outage',
      recovery:
        'Act on the reason the message gives for each file: take names from ncbigeo_list_files, and download a file that is too large from its URL in the message.',
    },
    {
      reason: 'upstream_unavailable',
      code: JsonRpcErrorCode.ServiceUnavailable,
      when: 'NCBI failed, or sent an answer that could not be read',
      retryable: true,
      recovery:
        'NCBI did not answer, so nothing is known about this request. Repeat the same call in a minute.',
      thrownBy: 'service',
    },
    {
      reason: 'rate_limited',
      code: JsonRpcErrorCode.RateLimited,
      when: 'Too many requests at once',
      retryable: true,
      recovery: 'Wait the number of seconds in retryAfter, then repeat the same call.',
      thrownBy: 'service',
    },
    {
      reason: 'call_timed_out',
      code: JsonRpcErrorCode.Timeout,
      when: 'The call reached its 50-second limit',
      retryable: true,
      recovery:
        'Repeat the call with fewer files. If one file alone takes too long, download it from the url ncbigeo_list_files gives.',
      thrownBy: 'service',
    },
    {
      reason: 'canvas_unavailable',
      code: JsonRpcErrorCode.ServiceUnavailable,
      when: 'This deployment has no SQL tables',
      recovery:
        'This deployment has no SQL tables. Call again without stage and page the results instead.',
      thrownBy: 'service',
    },
    {
      reason: 'canvas_not_found',
      code: JsonRpcErrorCode.NotFound,
      when: 'Unknown or expired canvas ID',
      recovery: 'Repeat the call that staged the data without canvas_id to get a new canvas.',
      thrownBy: 'service',
    },
    {
      reason: 'canvas_capacity_exhausted',
      code: JsonRpcErrorCode.RateLimited,
      when: 'No room for a new canvas, and every one was used in the last 10 minutes',
      retryable: true,
      recovery: 'Pass a canvas_id you already hold, or call again without stage.',
      thrownBy: 'service',
    },
  ],

  input: z.object({
    files: z
      .array(z.string())
      .min(1)
      .max(200)
      .describe(
        `File names that start with a GSE or GSM accession, or file URLs, from ncbigeo_list_files or ncbigeo_get_study. The first ${MAX_FILES} are read, and the rest return in deferred.`,
      ),
    sheet: z
      .string()
      .optional()
      .describe(
        'Sheet of a workbook, from files[].sheets of an earlier call. Default: the first sheet.',
      ),
    header_row: z
      .number()
      .int()
      .min(0)
      .optional()
      .describe(
        `Line of the header, counted from 1, or 0 when there is none. Default: found from the first lines. Pass it when the columns came out wrong. At most ${MAX_LINES_BEFORE_TABLE.toLocaleString('en-US')} lines can come before it.`,
      ),
    genes: z
      .array(z.string())
      .max(500)
      .optional()
      .describe(
        "Keep rows for up to 500 symbols, aliases, locus tags, NCBI Gene IDs, Ensembl gene IDs or systematic IDs such as Os01g0884300, FBgn0004837 and WBGene00006789. An Ensembl remapping or _PAR_Y suffix selects only that copy. See geneMatches for each input's resolved genes. A resolved synonym can supply the species of miR-21. MicroRNAs too, by whole miRBase name or accession: hsa-miR-21-5p, MIMAT0000076. A name without a strand, hsa-miR-21, finds the rows of its gene where no row has that name. hsa-mir-21, with a lower-case r, is the stem-loop and is looked up as its gene. With contains, a row has to pass both.",
      ),
    contains: z
      .string()
      .optional()
      .describe(
        'Keep rows with this text in any cell, ignoring case and accents. With genes, a row has to pass both.',
      ),
    columns: z
      .array(z.string())
      .optional()
      .describe(
        'Columns to return, by name from columns[] or sampleMatch of an earlier call. Default: the first column_limit columns.',
      ),
    column_limit: columnLimit.schema,
    limit: rowLimit.schema,
    offset: offsetInput.describe('Selected rows to skip. Pass nextOffset from the previous page.'),
    stage: z
      .boolean()
      .default(false)
      .describe(
        "Load the table into SQL with the study's samples: every row that genes and contains select, whatever the page, and every column unless columns names some. A second table holds each column's sample and whole-file sum.",
      ),
    canvas_id: canvasIdInput,
  }),

  output: fileTableOutput,
  enrichment: noticeEnrichment,
  enrichmentTrailer: noticeTrailer,

  async handler(input, ctx) {
    const notices = new Notices();
    const { staging } = getServices();
    const { asked, invalid } = askedFiles(clean(input.files) ?? []);
    if (asked.length === 0) {
      const problems = invalid.map(({ reason }) => reason).join(' ');
      throw ctx.fail('invalid_file', problems || 'Every entry of files is blank.');
    }
    const sheet = clean(input.sheet);
    const contains = clean(input.contains);
    const genes = [...new Set((clean(input.genes) ?? []).map((gene) => gene.trim()))];
    const wantedColumns = clean(input.columns);
    const limit = rowLimit.apply(input.limit, notices);
    const columnsShown = columnLimit.apply(input.column_limit, notices);
    const canvasId = clean(input.canvas_id);
    if (canvasId && !input.stage) notices.add('canvas_id was not used, since stage is not true.');
    const target = input.stage ? await staging.open(canvasId, ctx) : undefined;

    const options = {
      ...(sheet !== undefined && { sheet }),
      ...(input.header_row !== undefined && { headerRow: input.header_row }),
    };
    const first = asked.slice(0, MAX_FILES);
    const gaps: Gap[] = [];
    const [reads, sheets] = await Promise.all([
      openFiles(first, options, ctx),
      readSheets(
        first.map(({ file }) => file),
        gaps,
        ctx,
      ),
    ]);
    gaps.push(...reads.gaps);
    const refused = [...invalid, ...reads.refused];
    const deferred = [...reads.deferred, ...asked.slice(MAX_FILES).map(({ input: name }) => name)];
    if (reads.tables.length === 0) {
      if (reads.outage) throw reads.outage;
      // A line for each file, since a reason can end in a URL.
      const problems = refused.map(({ file, outcome, reason }) => {
        const address = outcome === 'too_large' && file.url ? ` Download it from ${file.url}` : '';
        return `${file.name} (${outcome}): ${reason}${address}`;
      });
      throw ctx.fail(
        'all_files_failed',
        [['No file could be read.', ...sheets.absent].join(' '), ...problems].join('\n'),
        { files: refused.map(({ file, outcome }) => ({ name: file.name, outcome })) },
      );
    }

    const matched = reads.tables.map((table) => matchFile(table, sheets));
    const { stacked, differ } = stackTables(matched);
    const isStacked = stacked.length > 1;
    const columns = fileColumns(stacked);
    const { selected, unknown } = selectColumns(columns, wantedColumns ?? [], isStacked);
    if (unknown.length > 0) {
      throw ctx.fail(
        'unknown_column',
        `The table has no column ${unknown.map((name) => `"${name}"`).join(', ')}. Its columns are ${quotedNames(columns, NAMED_COLUMNS)}.`,
      );
    }
    const shown = selected.length > 0 ? selected : columns.slice(0, columnsShown);

    const organisms = organismsOf(stacked, sheets);
    const lookups = await lookUpGenes(genes, organisms, { mayFail: false, gaps }, ctx);
    const search =
      genes.length > 0
        ? await findGenes(
            stacked,
            wantedGenes(genes, lookups),
            columns.map(({ name }) => name),
          )
        : undefined;
    const page = await readPage(
      stacked,
      shown,
      { ...(search && { ofGenes: search.rows }), ...(contains !== undefined && { contains }) },
      { offset: input.offset, limit },
    );

    const match = joinMatches(stacked);
    if (target) {
      const selection: TableSelection = {
        ...options,
        ...(search && { tokens: search.tokens }),
        ...(contains !== undefined && { contains }),
        ...(selected.length > 0 && { columns: selected.map(({ name }) => name) }),
      };
      const load = { sheets, match, selection, selectsRows: page.matched > 0 };
      await stageFiles(stacked, load, target, notices, gaps, ctx);
    }

    addFileNotices(
      { refused, deferred },
      { stacked, differ: differ.length, limit: MAX_FILES },
      sheet,
      notices,
    );
    addMatchNotices(match, notices);
    await addNoSamplesNotices(stacked, sheets, notices, gaps, ctx);
    if (search) addGeneNotices(search, notices);
    const totalRows = stacked.reduce((sum, { rowCount }) => sum + rowCount, 0);
    addIdentifierNotice(
      search,
      contains,
      { matchedRows: page.matched, totalRows },
      columns,
      notices,
    );
    const identifierWarnings = joinNoted(
      stacked.flatMap((table) => table.identifierWarnings ?? []),
    );
    addCellNotices(stacked, columns, identifierWarnings, notices);
    const staged = target?.tables.length ? await staging.finish(target, ctx) : undefined;
    notices.write(ctx);

    const isLeftOut = selected.length === 0 && columns.length > shown.length;
    const unmatchedColumns = match?.unmatchedColumns.slice(0, columnsShown) ?? [];
    const unmatchedSamples = match?.unmatchedSamples.slice(0, columnsShown) ?? [];
    const isMatchCut =
      match !== undefined &&
      (match.unmatchedColumns.length > columnsShown ||
        match.unmatchedSamples.length > columnsShown);
    return {
      files: fileEntries(stacked, differ, refused, shown),
      columns: shown.map(({ name, type, role, idType, examples, sum, missing, textCells }) => ({
        name,
        type,
        role,
        ...(idType && { idType }),
        ...(examples && { examples }),
        ...(sum !== undefined && { sum }),
        missing,
        ...(textCells && { textCells }),
      })),
      totalColumns: columns.length,
      truncated: isLeftOut || isMatchCut,
      shownColumns: [...(isStacked ? STACK_COLUMNS : []), ...shown.map(({ name }) => name)],
      rows: page.rows,
      totalRows,
      matchedRows: page.matched,
      offset: input.offset,
      ...nextOffset(input.offset, page.rows.length, page.matched),
      ...(match && {
        sampleMatch: {
          ...match,
          matched: samplesOfColumns(stacked, shown),
          matchedTotal: match.matched.length,
          unmatchedColumns,
          unmatchedColumnsTotal: match.unmatchedColumns.length,
          unmatchedSamples,
          unmatchedSamplesTotal: match.unmatchedSamples.length,
        },
      }),
      geneMatches: search?.matches ?? [],
      dataProcessing: processingOf(stacked, sheets),
      ...(identifierWarnings && { identifierWarnings }),
      deferred,
      ...(staged && { staged }),
      gaps,
      dataNotice: DATA_NOTICE,
    };
  },

  format: (output) => [{ type: 'text', text: renderFileTable(output) }],
});
