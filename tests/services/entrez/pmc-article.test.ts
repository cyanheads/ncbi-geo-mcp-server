/**
 * @fileoverview JATS identity and text boundaries in PubMed Central articles.
 * @module tests/services/entrez/pmc-article.test
 */

import { describe, expect, it } from 'vitest';
import { readPmcArticle } from '@/services/entrez/pmc-article.js';
import { testContext } from '../../helpers/context.js';

function read(body: string, extra = '') {
  const xml = `<pmc-articleset><article><front><article-meta><article-id pub-id-type="pmcid">PMC1</article-id><article-id pub-id-type="pmid">2</article-id>${extra}</article-meta></front><body>${body}</body></article></pmc-articleset>`;
  return readPmcArticle(xml, 'PMC1', '2', testContext());
}

describe('one JATS article', () => {
  it('allows several versions of a manuscript ID', () => {
    const otherIds =
      '<article-id pub-id-type="manuscript-id-alternative">NIHMS2104707</article-id><article-id pub-id-type="manuscript-id-alternative">NIHPA2104707</article-id>';
    expect(read('GSE2034', otherIds)).toEqual(['GSE2034']);
  });

  it('keeps citation numbers separate from the accession', () => {
    expect(
      read('<ext-link>GSE20685</ext-link><sup><xref ref-type="bibr" rid="CR37">37</xref></sup>'),
    ).toEqual(['GSE20685']);
  });

  it('joins nested inline text and separates blocks, attributes and partial identifiers', () => {
    const text =
      '<p>G<italic>S<bold>E</bold></italic>1&#50;3, gse123. <![CDATA[GSE2]]></p><p>GSE</p><p>99</p><p id="GSE8">xGSE1 GSE3a αGSE4 4GSE5 GSE0</p><!-- GSE7 -->';
    expect(read(text)).toEqual(['GSE123', 'GSE2']);
  });

  it('reads accession labels joined by underscores to filenames, platforms or other studies', () => {
    const labels =
      'GSE2034_GPL96 GSE14020_PL570 GSE3494_U133A GSE3494_hgu133a GSE19184_6568 GSE120957_combined-gene-level-counts GSE12777_GSE15026_GSE65194';
    expect(read(labels)).toEqual([
      'GSE2034',
      'GSE14020',
      'GSE3494',
      'GSE19184',
      'GSE120957',
      'GSE12777',
      'GSE15026',
      'GSE65194',
    ]);
  });

  it.each([
    'https://www.ncbi.nlm.nih.gov/geo/query/acc.cgi?acc=GSE119357',
    'http://ncbi.nlm.nih.gov/projects/geo/query/acc.cgi?acc=gse119357',
    '/geo/query/acc.cgi?view=full&amp;acc=GSE119357#top',
    'geo/query/acc.cgi?acc=GSE119357',
    '//www.ncbi.nlm.nih.gov/geo/query/acc.cgi?acc=GSE119357',
    'www.ncbi.nlm.nih.gov/geo/query/acc.cgi?acc=GSE119357',
    'https://www.ncbi.nlm.nih.gov/gds/?term=GSE119357',
    'https://identifiers.org/geo:GSE119357',
    'ncbi-geo:GSE119357',
  ])('reads an accession given only in a GEO link %s', (href) => {
    expect(read(`<ext-link ext-link-type="uri" xlink:href="${href}">GEO</ext-link>`)).toEqual([
      'GSE119357',
    ]);
  });

  it('reads typed PMC links and counts a visible accession only once', () => {
    expect(read('<ext-link xlink:href="/geo/query/acc.cgi?acc=GSE1"/>')).toEqual(['GSE1']);
    expect(
      read(
        '<ext-link ext-link-type="pmc:entrez-geo" xlink:href="GSE1">data</ext-link> and <ext-link ext-link-type="pmc:entrez-geo" xlink:href="GSE2">GSE2</ext-link>',
      ),
    ).toEqual(['GSE1', 'GSE2']);
  });

  it.each([
    'https://www.ncbi.nlm.nih.gov.example.org/geo/query/acc.cgi?acc=GSE8',
    'https://example.org/geo/query/acc.cgi?acc=GSE8',
    'https://www.ncbi.nlm.nih.gov/pubmed/?acc=GSE8',
    '/geo/query/acc.cgi?acc=GSE8a',
    '/geo/query/acc.cgi?acc=xGSE8',
    '/geo/query/acc.cgi?other=GSE8',
    'GSE8',
  ])('skips unrelated link targets and attributes %s', (href) => {
    expect(
      read(
        `<p xlink:href="/geo/query/acc.cgi?acc=GSE1"><ext-link ext-link-type="uri" id="GSE2" xlink:href="${href}">here</ext-link></p>`,
      ),
    ).toEqual([]);
  });

  it('reads an accession across XML input chunks', () => {
    expect(read(`${' '.repeat(65_365)}GSE123456789`)).toEqual(['GSE123456789']);
  });

  it('rejects contradictory article identifiers', () => {
    expect(() => read('GSE2034', '<article-id pub-id-type="pmid">3</article-id>')).toThrow();
  });

  it('rejects undefined entities and excessive depth as gaps', () => {
    for (const value of ['&undefined;', `${'<p>'.repeat(300)}GSE2${'</p>'.repeat(300)}`]) {
      expect(() => read(value)).toThrow(/does not recognize/);
    }
  });
});
