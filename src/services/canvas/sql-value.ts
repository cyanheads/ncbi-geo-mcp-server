/**
 * @fileoverview A cell of a table as the DuckDB value its column takes.
 * @module services/canvas/sql-value
 */

import { type Cell, readNumber } from '@/services/files/cells.js';
import type { TableColumn } from '@/services/ncbi/types.js';

/**
 * A cell as its column takes it. In a number column a missing or infinite value is `null`. Any other text there
 * throws, since the whole file was read to call the column a number, and DuckDB would store the cell as `NaN`.
 */
export function sqlValue(cell: Cell | undefined, type: TableColumn['type']): Cell {
  if (type === 'text') return cell ?? null;
  const value = readNumber(cell);
  if (value === undefined) throw new Error('A column read as numbers holds a cell of text.');
  return value;
}
