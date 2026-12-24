/**
 * @fileoverview One page of the rows a call selects from its tables, and how many it selects in all.
 * @module mcp-server/tools/file-rows
 */

import type { Cell } from '@/services/files/cells.js';
import { rowFilter } from '@/services/files/row-filter.js';
import type { OpenTable } from '@/services/ncbi/types.js';
import type { FileColumn } from './file-columns.js';
import type { GeneRow } from './file-genes.js';

export interface RowPage {
  /** Rows the selection has over all pages. */
  matched: number;
  rows: Cell[][];
}

/**
 * Reads a page over the tables in their order. `ofGenes` are the rows already found for the genes asked for;
 * without them every row is a candidate. Rows of several tables start with their file and its sample.
 */
export async function readPage(
  tables: readonly OpenTable[],
  columns: readonly FileColumn[],
  { ofGenes, contains }: { ofGenes?: readonly GeneRow[]; contains?: string },
  { offset, limit }: { offset: number; limit: number },
): Promise<RowPage> {
  const passes = tables.map((table) =>
    rowFilter(table.columns, contains === undefined ? {} : { contains }),
  );
  const isStacked = tables.length > 1;
  const rows: Cell[][] = [];
  let matched = 0;
  const take = (place: number, cells: readonly Cell[]) => {
    if (!passes[place]?.(cells)) return;
    if (matched >= offset && rows.length < limit) {
      const { name = null, gsm = null } = tables[place]?.file ?? {};
      const own = columns.map(({ position }) => cells[position] ?? null);
      rows.push(isStacked ? [name, gsm, ...own] : own);
    }
    matched++;
  };

  if (ofGenes) {
    for (const { table, cells } of ofGenes) take(table, cells);
    return { matched, rows };
  }
  const total = tables.reduce((sum, { rowCount }) => sum + rowCount, 0);
  for (const [place, table] of tables.entries()) {
    for await (const cells of table.rows()) {
      take(place, cells);
      // Without a filter the count is known, so nothing after the page has to be read.
      if (contains === undefined && rows.length === limit) return { matched: total, rows };
    }
  }
  return { matched, rows };
}
