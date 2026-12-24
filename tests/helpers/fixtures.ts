/**
 * @fileoverview Files under `tests/fixtures/`: small excerpts of real NCBI answers, with invented people, institutes, and contacts.
 *
 * ```ts
 * const page = fixtureText('static/GSE249301-suppl.html');
 * const answer = fixtureJson('datasets/cap1.json');
 * ncbi.file('platforms/GPLnnn/GPL96/annot/GPL96.annot.gz', gz(fixtureText('platforms/GPL96.annot.txt')));
 * ```
 *
 * Fixtures are kept as plain text and gzipped in the test, so a change to one can be read. Git changes CRLF to LF in
 * text files, so a test of line endings writes its own bytes. Keep each under 20 KB.
 * @module tests/helpers/fixtures
 */

import { readFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';

const FOLDER = new URL('../fixtures/', import.meta.url);

/** A fixture's bytes, by its path under `tests/fixtures/`. */
export function fixture(path: string): Buffer<ArrayBuffer> {
  return readFileSync(new URL(path, FOLDER)) as Buffer<ArrayBuffer>;
}

export function fixtureText(path: string): string {
  return fixture(path).toString();
}

export function fixtureJson(path: string): unknown {
  return JSON.parse(fixtureText(path));
}

/** Gzipped bytes, as GEO stores its files. */
export function gz(content: string | Uint8Array): Buffer<ArrayBuffer> {
  return gzipSync(content) as Buffer<ArrayBuffer>;
}

/** Lines joined with a line feed, each ended by one. */
export function lines(...content: string[]): string {
  return content.map((line) => `${line}\n`).join('');
}
