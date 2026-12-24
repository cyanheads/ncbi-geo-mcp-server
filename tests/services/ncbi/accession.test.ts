/**
 * @fileoverview Tests for reading accessions, the paths and numbers they give, and the record viewer's page for one it cannot show.
 * @module tests/services/ncbi/accession.test
 */

import { describe, expect, it } from 'vitest';
import {
  accessionStub,
  accessionUrl,
  entrezUid,
  parseAccession,
  readUnavailablePage,
  requireAccession,
  staticDirectory,
} from '@/services/ncbi/accession.js';
import { fixtureText } from '../../helpers/fixtures.js';

describe('parseAccession', () => {
  it.each([
    ['GSE164073', 'GSE', 'GSE164073'],
    ['  gse164073\n', 'GSE', 'GSE164073'],
    ['Gsm4996084', 'GSM', 'GSM4996084'],
    ['GPL570', 'GPL', 'GPL570'],
    ['GDS810', 'GDS', 'GDS810'],
    ['https://www.ncbi.nlm.nih.gov/geo/query/acc.cgi?acc=GSE164073', 'GSE', 'GSE164073'],
    ['www.ncbi.nlm.nih.gov/geo/query/acc.cgi?view=brief&acc=gsm12&form=text', 'GSM', 'GSM12'],
    ['https://www.ncbi.nlm.nih.gov/geo/query/acc.cgi?acc=GSE1297#top', 'GSE', 'GSE1297'],
    ['GSE0001297', 'GSE', 'GSE1297'],
    ['GSM0021215', 'GSM', 'GSM21215'],
    ['https://www.ncbi.nlm.nih.gov/geo/query/acc.cgi?acc=GSE0001297', 'GSE', 'GSE1297'],
    ['GSE 164073', 'GSE', 'GSE164073'],
    ['GSE164073.', 'GSE', 'GSE164073'],
    ['“GSE164073”', 'GSE', 'GSE164073'],
    ['(GSE164073),', 'GSE', 'GSE164073'],
    ['GSE–164073', 'GSE', 'GSE164073'],
    ['GPL 570', 'GPL', 'GPL570'],
  ])('reads %j', (text, kind, id) => {
    expect(parseAccession(text)).toEqual({ kind, id });
  });

  it.each([
    '',
    'GSE',
    '164073',
    'GSE0',
    'GSE000',
    'GSE164 073',
    'GSE164073x',
    'xGSE164073',
    'GSE164073, GSE1297',
    'SRP299835',
    'https://example.org/geo/query/acc.cgi?acc=GSE1',
    'https://www.ncbi.nlm.nih.gov/geo/query/acc.cgi?acc=PRJNA1',
    'https://www.ncbi.nlm.nih.gov/geo/query/acc.cgi?acc=GSE1/../x',
  ])('refuses %j', (text) => {
    expect(parseAccession(text)).toBeUndefined();
  });
});

describe('requireAccession', () => {
  it('returns an accession of a kind the caller takes', () => {
    expect(requireAccession(' gsm12 ', 'GSE', 'GSM')).toEqual({ kind: 'GSM', id: 'GSM12' });
  });

  it('refuses another kind by the declared reason, and names the ones it takes', () => {
    expect(() => requireAccession('GPL570', 'GSE', 'GSM')).toThrow(
      expect.objectContaining({
        message: '"GPL570" is not a GSE or GSM accession.',
        data: { reason: 'invalid_accession' },
      }),
    );
  });
});

describe('the numbers and places of an accession', () => {
  it.each([
    ['GSE164073', '200164073'],
    ['GSM10267014', '310267014'],
    ['GPL570', '100000570'],
    ['GDS810', '810'],
  ])('gives %s the Entrez number %s', (id, uid) => {
    expect(entrezUid(id)).toBe(uid);
  });

  it.each([
    ['GSE1', 'GSEnnn'],
    ['GSE999', 'GSEnnn'],
    ['GSE1297', 'GSE1nnn'],
    ['GSE164073', 'GSE164nnn'],
    ['GSM10267014', 'GSM10267nnn'],
  ])('files %s under %s', (id, stub) => {
    expect(accessionStub(id)).toBe(stub);
  });

  it('puts each kind under its own directory', () => {
    const places = [
      staticDirectory({ kind: 'GSE', id: 'GSE164073' }, 'matrix'),
      staticDirectory({ kind: 'GSM', id: 'GSM12' }, 'suppl'),
      staticDirectory({ kind: 'GPL', id: 'GPL6246' }, 'annot'),
      staticDirectory({ kind: 'GDS', id: 'GDS810' }, 'soft'),
    ];
    expect(places).toEqual([
      'series/GSE164nnn/GSE164073/matrix/',
      'samples/GSMnnn/GSM12/suppl/',
      'platforms/GPL6nnn/GPL6246/annot/',
      'datasets/GDSnnn/GDS810/soft/',
    ]);
  });

  it('links to the page of an accession', () => {
    expect(accessionUrl('GSE1')).toBe('https://www.ncbi.nlm.nih.gov/geo/query/acc.cgi?acc=GSE1');
  });
});

describe('readUnavailablePage', () => {
  it('reads a missing record', () => {
    expect(readUnavailablePage(fixtureText('viewer/not-found.html'))).toEqual({
      state: 'not_found',
      message: 'Could not find a public or private accession "GSE5000"',
    });
  });

  it('reads a private record with its release date, and none of the text after the sentence', () => {
    expect(readUnavailablePage(fixtureText('viewer/private.html'))).toEqual({
      state: 'private',
      message:
        'Accession "GSE300001" is currently private and is scheduled to be released on Jun 17, 2029.',
      releaseDate: '2029-06-17',
    });
  });

  it('reads a deleted record with its date', () => {
    expect(readUnavailablePage(fixtureText('viewer/deleted.html'))).toEqual({
      state: 'deleted',
      message: 'Accession "GSM8409797" was deleted by the GEO staff on Jul 22, 2024.',
      deletedOn: '2024-07-22',
    });
  });

  it('keeps the state when the date cannot be read', () => {
    const page = fixtureText('viewer/private.html').replace('Jun 17, 2029', 'a later date');
    const state = readUnavailablePage(page);
    expect(state).toMatchObject({ state: 'private' });
    expect(state).not.toHaveProperty('releaseDate');
  });

  it('reads quotes written as entities', () => {
    const page =
      '<font color="red">Could not find a public or private accession &quot;GSE5&quot;</font>';
    expect(readUnavailablePage(page)?.message).toBe(
      'Could not find a public or private accession "GSE5"',
    );
  });

  it.each([
    ['a page without a red sentence', '<html><body>Scheduled maintenance</body></html>'],
    ['a sentence it does not know', '<font color="red">Your session has expired.</font>'],
    ['an empty sentence', '<font color="red"></font>'],
    ['no page at all', ''],
  ])('does not take %s for a missing record', (_case, page) => {
    expect(readUnavailablePage(page)).toBeUndefined();
  });
});
