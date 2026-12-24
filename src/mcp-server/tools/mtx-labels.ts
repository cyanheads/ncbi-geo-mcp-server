/**
 * @fileoverview The lists that name the cells and genes of an MTX matrix, told by their file names among all files of a study.
 * @module mcp-server/tools/mtx-labels
 */

import type { RemoteFile } from '@/services/ncbi/types.js';

/** The word for what a list names. Before it, and sometimes after it, stands what its matrix is called. */
const LABEL_WORD = /^(.*)(barcodes?|features?|genes)(.*)$/;

/** What split-pipe calls the matrix that `all_genes` lies beside. */
const SPLIT_PIPE_MATRICES = ['dge', 'count_matrix'];

/** A file name without what differs within one set of files: the study GEO puts first, case, extensions, and separators. */
const nameInSet = (name: string) =>
  name
    .toLowerCase()
    .replace(/\.(?:gz|bz2|mtx|tsv|txt|csv)(?=[._-]|$)/g, '')
    .replace(/[._-]+/g, '_')
    .replace(/^gse\d+_/, '')
    .replace(/_$/, '');

/** Whether any of `sorted` starts with `text`: the first that is not before it does, if one does. */
function hasStart(sorted: readonly string[], text: string): boolean {
  let low = 0;
  let high = sorted.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if ((sorted[middle] ?? '') < text) low = middle + 1;
    else high = middle;
  }
  return sorted[low]?.startsWith(text) ?? false;
}

/**
 * Tells the lists that label the MTX matrices among `files`, which are all files known of a study, from its tables.
 * Such a list is a text file named for
 * - barcodes, at the end of the name,
 * - features or genes there, when the name of a matrix starts with what comes before that word, or
 * - any of these in place of the word `matrix`, as `S1_genes_raw.tsv` is beside `S1_matrix_raw.mtx`.
 *
 * A name such as `differential_genes.csv` matches no matrix and stays a table.
 */
export function mtxLabels(files: readonly RemoteFile[]): (file: RemoteFile) => boolean {
  const matrices = new Set(
    files.filter(({ type }) => type === 'MTX').map(({ name }) => nameInSet(name)),
  );
  if (matrices.size === 0) return () => false;
  // With a separator at the end, `S1_genes.tsv` is also beside `S1.mtx`.
  const sorted = [...matrices].map((matrix) => `${matrix}_`).sort();

  return ({ name, type }) => {
    const [, before = '', word, after = ''] = LABEL_WORD.exec(nameInSet(name)) ?? [];
    if (!word || !/^(?:TSV|TXT|CSV)$/.test(type)) return false;
    if (after === '') {
      if (word.startsWith('barcode')) return true;
      if (hasStart(sorted, before)) return true;
    }
    if (matrices.has(`${before}matrix${after}`)) return true;
    const set = /^(.*)all_$/.exec(before)?.[1];
    return (
      set !== undefined &&
      SPLIT_PIPE_MATRICES.some((matrix) => matrices.has(`${set}${matrix}${after}`))
    );
  };
}
