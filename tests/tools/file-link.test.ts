/**
 * @fileoverview Tests for the Markdown link of a file.
 * @module tests/tools/file-link.test
 */

import { expect, it } from 'vitest';
import { fileLink } from '@/mcp-server/tools/file-link.js';

const FOLDER = 'https://ftp.ncbi.nlm.nih.gov/geo/series/GSEnnn/GSE900/suppl/';

it.each([
  ['GSE900_counts.csv.gz', 'GSE900_counts.csv.gz'],
  ['two%20words%20%5B1%5D.txt', 'two words \\[1\\].txt'],
  // A percent sign that starts no escape.
  ['100%_done.txt', '100%\\_done.txt'],
])('shows the name of %s and keeps its URL', (name, label) => {
  expect(fileLink(`${FOLDER}${name}`)).toBe(`[${label}](<${FOLDER}${name}>)`);
});
