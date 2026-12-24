/**
 * @fileoverview Open tables of an invented study, GSE1, for tests of what is made of a table once it is read.
 *
 * ```ts
 * const table = tableOf([columnOf('Gene', { role: 'identifier', type: 'text' }), columnOf('S1', { sum: 3 })]);
 * const { match } = matchTable(table, sheetOf([sampleOf('GSM1', { title: 'S1' })]));
 * ```
 * @module tests/helpers/open-tables
 */

import type { OpenTable, TableColumn } from '@/services/ncbi/types.js';

/** A column of numbers, unless `over` says otherwise. */
export function columnOf(name: string, over: Partial<TableColumn> = {}): TableColumn {
  return { name, type: 'number', role: 'number', missing: 0, ...over };
}

/** A gene column, in the first place of most tables. */
export function geneColumn(name = 'Gene'): TableColumn {
  return columnOf(name, { type: 'text', role: 'identifier', idType: 'symbol' });
}

/** A table without rows. */
export function tableOf(columns: TableColumn[], over: Partial<OpenTable> = {}): OpenTable {
  return {
    columns,
    file: { name: 'GSE1_counts.txt.gz', type: 'TXT', level: 'study', origin: 'submitter' },
    infiniteCells: 0,
    unassignedRows: [],
    unclearNames: new Set(),
    preamble: [],
    preambleTotal: 0,
    rowCount: 0,
    async *rows() {},
    ...over,
  };
}
