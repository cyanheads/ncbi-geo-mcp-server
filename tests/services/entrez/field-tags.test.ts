/**
 * @fileoverview Tests for what a typed query means to Entrez: field tags, operators, brackets, ranges, and pasted text.
 * @module tests/services/entrez/field-tags.test
 */

import { JsonRpcErrorCode, type McpError } from '@cyanheads/mcp-ts-core/errors';
import { describe, expect, it } from 'vitest';
import {
  isSearchable,
  operatorOf,
  quoted,
  readQuery,
  requireSearchable,
} from '@/services/entrez/field-tags.js';

/** What `readQuery` throws. */
function refusal(query: string): McpError {
  try {
    readQuery(query);
  } catch (error) {
    return error as McpError;
  }
  throw new Error(`"${query}" was read.`);
}

const TAGS =
  `ALL UID FILT ORGN ACCN TITL DESC SFIL ETYP STYP VTYP PTYP GTYP NSAM SRC AUTH INST NPRO SSTP SSDE
  GEID PDAT UDAT TAGL RGSE RGPL MESH PROJ ATNM ATTR PROP`.split(/\s+/);

describe('field tags', () => {
  it.each(TAGS)('takes [%s] in any letter case', (tag) => {
    expect(readQuery(`x1[${tag}]`)).toBe(`x1[${tag}]`);
    expect(readQuery(`x1[${tag.toLowerCase()}]`)).toBe(`x1[${tag}]`);
  });

  it.each([
    ['All Fields', 'ALL'],
    ['Filter', 'FILT'],
    ['SB', 'FILT'],
    ['Organism', 'ORGN'],
    ['porgn', 'ORGN'],
    ['GEO Accession', 'ACCN'],
    ['Accession', 'ACCN'],
    ['Title', 'TITL'],
    ['ti', 'TITL'],
    ['Description', 'DESC'],
    ['Supplementary Files', 'SFIL'],
    ['suppFile', 'SFIL'],
    ['Entry Type', 'ETYP'],
    ['Sample Type', 'STYP'],
    ['Sample Value Type', 'VTYP'],
    ['Platform Technology Type', 'PTYP'],
    ['DataSet Type', 'GTYP'],
    ['Number of Samples', 'NSAM'],
    ['n_samples', 'NSAM'],
    ['Sample Source', 'SRC'],
    ['Source', 'SRC'],
    ['Author', 'AUTH'],
    ['au', 'AUTH'],
    ['Submitter Institute', 'INST'],
    ['Institute', 'INST'],
    ['Number of Platform Probes', 'NPRO'],
    ['Subset Variable Type', 'SSTP'],
    ['Subset Description', 'SSDE'],
    ['Reporter Identifier', 'GEID'],
    ['Publication Date', 'PDAT'],
    ['dp', 'PDAT'],
    ['Update Date', 'UDAT'],
    ['Tag Length', 'TAGL'],
    ['Related Series', 'RGSE'],
    ['Related Platform', 'RGPL'],
    ['MeSH Terms', 'MESH'],
    ['mh', 'MESH'],
    ['Project', 'PROJ'],
    ['Attribute Name', 'ATNM'],
    ['Attribute', 'ATTR'],
    ['Properties', 'PROP'],
  ])('reads [%s] as [%s]', (name, tag) => {
    expect(readQuery(`x1[${name}]`)).toBe(`x1[${tag}]`);
  });

  it.each([
    ['lupus [ Title ]', 'lupus[TITL]'],
    ['lupus［Title］', 'lupus[TITL]'],
    ['lupus[Title:noexp]', 'lupus[TITL:noexp]'],
    ['mice[ORGN : EXP]', 'mice[ORGN:exp]'],
    ['"single cell"[Title]', '"single cell"[TITL]'],
    ['“single cell” [Title]', '"single cell"[TITL]'],
    ['lupus[TITL]AND kidney[TITL]', 'lupus[TITL] AND kidney[TITL]'],
    ['lupus nephritis[TITL] mouse', 'lupus nephritis[TITL] mouse'],
  ])('reads the tag in %j', (typed, sent) => {
    expect(readQuery(typed)).toBe(sent);
  });

  it.each([
    ['lupus[tiab]', 'tiab'],
    ['lupus[Title/Abstract]', 'Title/Abstract'],
    ['smith j[1au]', '1au'],
    ['TP53[Gene Name]', 'Gene Name'],
    ['TP53[gene]', 'gene'],
    ['lupus[titel] kidney', 'titel'],
    ['lupus[TITL:foo]', 'TITL:foo'],
    ['"breast cancer"[Title:~3]', 'Title:~3'],
    ['lupus[TITL:exp:exp]', 'TITL:exp:exp'],
    ['(lupus OR SLE)[tw]', 'tw'],
    ['kidney AND (lupus AND ("SLE"[majr]))', 'majr'],
    ['lupus[TITL][species]', 'species'],
    ['TP53 [gene]', 'gene'],
    ['smith j [1au]', '1au'],
    ['lupus [Title/Abstract]', 'Title/Abstract'],
    ['lupus [Author - Last]', 'Author - Last'],
    ['lupus [TITL:foo]', 'TITL:foo'],
    ['"Homo sapiens"[TITL:__txid9606]', 'TITL:__txid9606'],
  ])('refuses the tag in %j', (query, tag) => {
    const failure = refusal(query);
    expect(failure).toMatchObject({
      code: JsonRpcErrorCode.ValidationError,
      data: { reason: 'unknown_field_tag', tag, allowed: TAGS },
    });
    expect(failure.message).toContain(`GEO has no field tag [${tag}].`);
    expect(failure.message).toContain('ORGN (Organism)');
  });

  it('puts the tag of a group on each part of it, and leaves the tags inside', () => {
    expect(readQuery('(nephritis OR SLE)[TITL]')).toBe('(nephritis[TITL] OR SLE[TITL])');
    expect(readQuery('((a1 OR b2) AND "c 3")[Source] mouse')).toBe(
      '((a1[SRC] OR b2[SRC]) AND "c 3"[SRC]) mouse',
    );
    expect(readQuery('(human[ORGN] AND lupus)[TITL]')).toBe('(human[ORGN] AND lupus[TITL])');
    // Entrez reads one tag after a run of bare words as the tag of them all.
    expect(readQuery('(lupus nephritis OR "SLE" kidney)[TITL]')).toBe(
      '(lupus nephritis[TITL] OR "SLE"[TITL] kidney[TITL])',
    );
  });

  it('takes the organism tag that links on NCBI pages carry', () => {
    expect(readQuery('lupus AND "Homo sapiens"[porgn:__txid9606]')).toBe(
      'lupus AND "Homo sapiens"[ORGN]',
    );
  });

  it.each(['lupus[title][organism]', '(lupus[title] OR SLE[ti])[ORGN]', '(lupus[title])[title]'])(
    'refuses a second tag on one term in %j',
    (query) => {
      expect(refusal(query)).toMatchObject({
        code: JsonRpcErrorCode.ValidationError,
        data: { reason: 'unreadable_query' },
      });
      expect(refusal(query).message).toContain('A term in query has two field tags');
    },
  );

  it('drops a tag that has nothing to apply to', () => {
    expect(readQuery('()[TITL] lupus')).toBe('lupus');
    expect(readQuery('""[TITL] lupus')).toBe('lupus');
    expect(readQuery('???[TITL] lupus')).toBe('lupus');
  });
});

describe('brackets that are text', () => {
  it.each([
    ['benzo[a]pyrene', '"benzo[a]pyrene"'],
    ['benzo[a]pyrene[TITL] liver', '"benzo[a]pyrene"[TITL] liver'],
    ['dibenz[a,h]anthracene', '"dibenz[a,h]anthracene"'],
    ['bicyclo[2.2.1]heptane', '"bicyclo[2.2.1]heptane"'],
    ['poly[lactic]acid', '"poly[lactic]acid"'],
    ['[18F]FDG uptake', '"[18F]FDG" uptake'],
    ['FDG [18F]', 'FDG "[18F]"'],
    ['Cu [II] stress', 'Cu "[II]" stress'],
    ['Fe[III]', '"Fe[III]"'],
    ['[Ca2+]i signaling', '"[Ca2+]i" signaling'],
    ['cis-[Pt(NH3)2Cl2]', '"cis-[Pt(NH3)2Cl2]"'],
    ['Affymetrix [HG-U133_Plus_2]', 'Affymetrix "[HG-U133_Plus_2]"'],
    ['[TITL] lupus', '"[TITL]" lupus'],
    ['lupus[]', '"lupus[]"'],
    ['lupus[titl', '"lupus[titl"'],
    ['Liver development [RNA-seq]', 'Liver development "[RNA-seq]"'],
    ['lupus nephritis [ChIP-Seq]', 'lupus nephritis "[ChIP-Seq]"'],
    ['kidney [scRNA-seq], mouse', 'kidney "[scRNA-seq]" mouse'],
    ['liver[RNA-seq]', '"liver[RNA-seq]"'],
    ['[Fe-S] cluster', '"[Fe-S]" cluster'],
    ['soluble [NiFe] hydrogenase', 'soluble "[NiFe]" hydrogenase'],
    ['cytosolic [calcium]', 'cytosolic "[calcium]"'],
    ['(lupus OR SLE) [array]', '(lupus OR SLE) "[array]"'],
    ['lupus [RNA-seq][TITL]', 'lupus "[RNA-seq]"[TITL]'],
  ])('keeps them in %j', (typed, sent) => {
    expect(readQuery(typed)).toBe(sent);
  });

  it.each([
    ['mice [Mus musculus]', 'mice (Mus musculus)'],
    ['[Mus musculus] liver', '(Mus musculus) liver'],
    ['Aging liver [single cell RNA-Seq].', 'Aging liver (single cell RNA-Seq)'],
    ['liver [mRNA or miRNA]', 'liver (mRNA OR miRNA)'],
    ['liver [Mus musculus][ORGN]', 'liver (Mus musculus[ORGN])'],
    ['lupus [- -]', 'lupus'],
  ])('reads several words in brackets as a group in %j', (typed, sent) => {
    expect(readQuery(typed)).toBe(sent);
  });
});

describe('words with other signs', () => {
  it.each([
    ['poly(I:C) treated', '"poly(I:C)" treated'],
    ['poly(I:C)[TITL]', '"poly(I:C)"[TITL]'],
    ['NAD(P)H', '"NAD(P)H"'],
    ['1,25(OH)2D3', '"1,25(OH)2D3"'],
    ['t(8;14)(q24;q32) lymphoma', '"t(8;14)(q24;q32)" lymphoma'],
    ['CUT&RUN', '"CUT&RUN"'],
    ['H&E staining', '"H&E" staining'],
    ['patient #3', 'patient "#3"'],
    ['p<0.05', '"p<0.05"'],
    ['c:\\data', '"c:\\data"'],
  ])('quotes the word in %j', (typed, sent) => {
    expect(readQuery(typed)).toBe(sent);
  });

  it.each(['liver*', 'IL-6', 'CD4+ T cells', "5' UTR", 'BRCA1/2', 'miR-21*', 'IL-1β', 'Trp53-/-'])(
    'leaves %j bare, for Entrez to expand',
    (typed) => {
      expect(readQuery(typed)).toBe(typed);
    },
  );

  it('drops the punctuation of a sentence', () => {
    expect(readQuery('breast cancer, stage 3; mouse. Why?')).toBe(
      'breast cancer stage 3 mouse Why',
    );
    expect(readQuery('E. coli')).toBe('E coli');
    expect(readQuery('lupus + kidney / * liver')).toBe('lupus kidney liver');
  });
});

describe('operators', () => {
  it.each([
    ['lupus and kidney', 'lupus AND kidney'],
    ['a1 & b2 | c3 || d4 && e5', 'a1 AND b2 OR c3 OR d4 AND e5'],
    ['lupus Or SLE not mouse', 'lupus OR SLE NOT mouse'],
    ['lupus "and" kidney', 'lupus "and" kidney'],
    ['AND lupus OR', 'lupus'],
    ['lupus AND (OR) kidney', 'lupus AND kidney'],
    ['lupus AND(kidney OR liver)', 'lupus AND (kidney OR liver)'],
  ])('reads %j', (typed, sent) => {
    expect(readQuery(typed)).toBe(sent);
  });

  // Entrez drops a NOT that opens a group or follows an operator, and then finds what was to be left out.
  it.each([
    ['NOT mouse', 'all[FILT] NOT mouse'],
    ['NOT(mouse OR rat)', 'all[FILT] NOT (mouse OR rat)'],
    ['lupus NOT mouse[ORGN]', 'lupus NOT mouse[ORGN]'],
    ['lupus AND NOT mouse', 'lupus NOT mouse'],
    ['lupus OR NOT mouse', 'lupus OR (all[FILT] NOT mouse)'],
    ['lupus NOT NOT mouse', 'lupus NOT mouse'],
    ['(NOT mouse) liver', '(all[FILT] NOT mouse) liver'],
    ['lupus AND (NOT (mouse OR rat))', 'lupus AND (all[FILT] NOT (mouse OR rat))'],
    ['NOT mouse NOT rat', 'all[FILT] NOT mouse NOT rat'],
  ])('keeps the meaning of NOT in %j', (typed, sent) => {
    expect(readQuery(typed)).toBe(sent);
  });

  it('knows them in any letter case, and no other word', () => {
    expect(['and', 'AND', '&', '&&'].map(operatorOf)).toEqual(['AND', 'AND', 'AND', 'AND']);
    expect(['Or', '|', '||', 'not'].map(operatorOf)).toEqual(['OR', 'OR', 'OR', 'NOT']);
    expect(['android', 'nor', '', 'constructor'].map(operatorOf)).toEqual(Array(4).fill(undefined));
  });
});

describe('parentheses and quotes', () => {
  it.each([
    ['((lupus', '((lupus))'],
    ['(lupus OR kidney', '(lupus OR kidney)'],
    // The query goes inside parentheses, which one too many would close.
    ['lupus) OR (kidney', 'lupus OR (kidney)'],
    ['lupus))) kidney', 'lupus kidney'],
    ['lupus () kidney', 'lupus kidney'],
    ['lupus "kidney', 'lupus kidney'],
    ['5" gel', '5 gel'],
    ['""single cell""', 'single cell'],
    ['"lupus"AND"nephritis"', '"lupus" AND "nephritis"'],
    ['"a AND (b OR c)[foo]"', '"a AND (b OR c)[foo]"'],
  ])('closes what %j leaves open', (typed, sent) => {
    expect(readQuery(typed)).toBe(sent);
  });

  it('reads 50 groups in one another, and refuses more', () => {
    const nested = (depth: number) => `${'('.repeat(depth)}lupus${')'.repeat(depth)}`;
    expect(readQuery(nested(50))).toBe(nested(50));
    expect(refusal(nested(51)).message).toContain('nested more than 50 deep');
    expect(refusal(nested(51)).data).toMatchObject({ reason: 'unreadable_query' });
  });
});

describe('ranges', () => {
  it.each([
    ['2020:2022[PDAT] lupus', '2020:2022[PDAT] lupus'],
    ['2020/01/01:2020/12/31[dp]', '2020/01/01:2020/12/31[PDAT]'],
    ['2020/01/01[PDAT]:2020/12/31[PDAT]', '2020/01/01[PDAT] : 2020/12/31[PDAT]'],
    ['("2020/01/01"[PDAT] : "3000"[Publication Date])', '("2020/01/01"[PDAT] : "3000"[PDAT])'],
    ['100:500[n_samples]', '100:500[NSAM]'],
    ['10[NSAM] : 100[NSAM]', '10[NSAM] : 100[NSAM]'],
    ['1000:2000[NPRO]', '1000:2000[NPRO]'],
    ['2020/01/01:2020/12/31[UDAT]', '2020/01/01:2020/12/31[UDAT]'],
  ])('keeps the range of %j', (typed, sent) => {
    expect(readQuery(typed)).toBe(sent);
  });

  it('reads a colon as text where a field has no ranges', () => {
    expect(readQuery('poly:IC[TITL]')).toBe('"poly:IC"[TITL]');
    expect(readQuery('tissue: kidney')).toBe('tissue kidney');
    expect(readQuery('tissue: kidney[SRC]')).toBe('tissue kidney[SRC]');
    expect(readQuery('lupus : kidney')).toBe('lupus kidney');
  });
});

describe('pasted text', () => {
  it.each([
    ['“single cell” Alzheimer’s', '"single cell" Alzheimer\'s'],
    ['„lupus nephritis“', '"lupus nephritis"'],
    ['«T cell»', '"T cell"'],
    ['TGF–β1', 'TGF-β1'],
    ['COVID—19', 'COVID-19'],
    ['IL‑6', 'IL-6'],
    ['lung\u00a0cancer', 'lung cancer'],
    ['lupus\r\n\tnephritis', 'lupus nephritis'],
    ['（lupus OR SLE）', '(lupus OR SLE)'],
    ['• lupus…', 'lupus'],
    ['Ca²⁺ flux', 'Ca2+ flux'],
    ['10⁶ cells', '"10^6" cells'],
  ])('reads %j as its plain form', (typed, sent) => {
    expect(readQuery(typed)).toBe(sent);
  });

  it('reads both Unicode forms of an accent alike', () => {
    const composed = 'Sjögren Ménière naïve'.normalize('NFC');
    const decomposed = composed.normalize('NFD');
    expect(decomposed).not.toBe(composed);
    expect(readQuery(decomposed)).toBe(composed);
    expect(readQuery(composed)).toBe(composed);
  });
});

describe('text without anything to search for', () => {
  // Entrez would look up the Latin part of a mixed word, and say nothing of the rest.
  it.each([
    '肝癌',
    'lupus 肝',
    'ذئبة',
    '(lupus 肝癌) AND mouse',
    'HeLa细胞',
    'lupus,肝',
    '"HeLa 细胞"',
  ])('refuses the script of %j', (query) => {
    const failure = refusal(query);
    expect(failure).toMatchObject({
      code: JsonRpcErrorCode.ValidationError,
      data: { reason: 'unsearchable_text' },
    });
    expect(failure.message).toContain('in query: its index holds Latin letters and digits');
  });

  // The letters of the tag must not pass for the word's.
  it.each(['肝癌[Title] AND human[ORGN]', '"肝癌"[Title] human[ORGN]', 'lupus NOT 肝[TITL]'])(
    'refuses the script of %j, a word with a tag',
    (query) => {
      expect(refusal(query)).toMatchObject({ data: { reason: 'unsearchable_text' } });
      expect(refusal(query).message).toMatch(/Entrez cannot search for "肝癌?" in query/);
    },
  );

  it.each(['*', '???', '()', '""', '[]', '::', '😀'])('refuses %j', (query) => {
    expect(refusal(query)).toMatchObject({ data: { reason: 'unsearchable_text' } });
    expect(refusal(query).message).toContain('in query has no letters or digits to search for');
  });

  it.each(['NOT', 'and', 'AND OR', '(or)', 'NOT "???"'])(
    'refuses %j, operators without a word to search for',
    (query) => {
      expect(refusal(query)).toMatchObject({ data: { reason: 'unsearchable_text' } });
      expect(refusal(query).message).toContain('in query has operators and no word to search for');
    },
  );

  it('takes Latin and Greek letters, and digits', () => {
    expect(['lupus', 'β', '7', 'Łódź'].map(isSearchable)).toEqual(Array(4).fill(true));
    // Entrez spells Cyrillic letters out: `small pe, Cyrillic`.
    expect(['', '-', '肝', 'печень', '™', '+/-'].map(isSearchable)).toEqual(Array(6).fill(false));
  });

  it('names the word that Entrez would drop, and the input it is in', () => {
    expect(() => requireSearchable('liver 肝 tissue', 'source')).toThrow('"肝" in source');
    expect(() => requireSearchable('+/-', 'attributes')).toThrow('"+/-" in attributes has no');
    expect(() => requireSearchable('+/- dox', 'attributes')).not.toThrow();
  });
});

describe('quoted', () => {
  it('makes one term of any text', () => {
    expect(quoted('kidney" OR "liver', 'SRC')).toBe('"kidney OR liver"[SRC]');
    expect(quoted('"kidney"')).toBe('"kidney"');
    expect(quoted('a AND (b)[TITL]', 'ATTR')).toBe('"a AND (b)[TITL]"[ATTR]');
    expect(quoted('dose: 5\\', 'ATTR')).toBe('"dose: 5\\"[ATTR]');
  });
});
