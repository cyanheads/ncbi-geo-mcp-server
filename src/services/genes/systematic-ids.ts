/**
 * @fileoverview Whole systematic gene identifiers as NCBI and submitters write them.
 * @module services/genes/systematic-ids
 */

import type { GeneRef } from '@/services/ncbi/types.js';

/** A gene ID, excluding transcript and protein IDs. GENCODE remaps can add a mapping number and a PAR copy. */
export function ensemblGene(text: string): string | undefined {
  return /^(ENS[A-Z]*G\d{11})(?:\.\d+(?:_\d+)?)?(?:_PAR_Y)?$/i.exec(text)?.[1]?.toUpperCase();
}

/** A GENCODE remapping or PAR suffix can distinguish two rows for the same Ensembl gene. */
export function mappedCopyGene(text: string): string | undefined {
  return text.includes('_') ? ensemblGene(text) : undefined;
}

/** The NCBI spelling is a search term. Only a returned gene record can confirm the correspondence. */
export function systematicId(text: string) {
  if (text.length < 8) return;
  const id = text.toUpperCase();
  const rice = /^(?:OSNPB_(\d{9})|OS(\d{2})G(\d{7})(?:\.\d+)?)$/.exec(id);
  if (rice) {
    const digits = rice[1] ?? `${rice[2]}${rice[3]}`;
    return {
      family: 'rice',
      tag: `OSNPB_${digits}`,
      name: `Os${digits.slice(0, 2)}g${digits.slice(2)}`,
    };
  }
  const maize = /^(?:GENE:)?(?:ZEAMMB73_)?ZM00001D(\d{6})$/.exec(id)?.[1];
  if (maize) return { family: 'maize', tag: `ZEAMMB73_Zm00001d${maize}`, name: `Zm00001d${maize}` };
  const soy = /^GLYMA[._](\d{2}G\d{6})(?:V\d+|\.WM82\.A\d+\.V\d+|\.\d+)?$/.exec(id)?.[1];
  if (soy) return { family: 'soy', tag: `GLYMA_${soy}v4`, name: `Glyma.${soy}` };
  const sorghum = /^(?:SORBI_3|SOBIC\.)(\d{3}G\d{6})(?:\.V\d+)?(?:\.\d+)?$/.exec(id)?.[1];
  if (sorghum) return { family: 'sorghum', tag: `SORBI_3${sorghum}`, name: `Sobic.${sorghum}` };
  const grass = /^BRADI_?(\dG\d{5})(?:V\d+|\.\d+)?$/.exec(id)?.[1]?.toLowerCase();
  if (grass) return { family: 'brachypodium', tag: `BRADI_${grass}v3`, name: `Bradi${grass}` };
  const bean = /^(?:PHAVU_|PHVUL\.)(\d{3}G\d{6})(?:\.V\d+)?(?:\.\d+)?$/.exec(id)?.[1];
  if (bean) return { family: 'bean', tag: `PHAVU_${bean}`, name: `Phvul.${bean}` };
  const poplar = /^(?:POPTR_|POTRI\.)(\d{3}G\d{6})(?:\.?V\d+)?(?:\.\d+)?$/.exec(id)?.[1];
  if (poplar) return { family: 'poplar', tag: `POPTR_${poplar}v4`, name: `Potri.${poplar}` };
  const alga = /^(?:CHLRE_|CRE)(\d{2})\.?G(\d{6})(?:_\d+)?(?:\.?V\d+)?(?:\.\d+)?$/.exec(id);
  if (alga)
    return {
      family: 'chlamydomonas',
      tag: `CHLRE_${alga[1]}g${alga[2]}v5`,
      name: `Cre${alga[1]}.g${alga[2]}`,
    };
  const arabidopsis = /^(AT[1-5CM]G\d{5})(?:\.\d+)?$/.exec(id)?.[1];
  if (arabidopsis) return { family: 'arabidopsis', tag: arabidopsis, name: arabidopsis };
  const tomato = /^(SOLYC\d{2}G\d{6})(?:\.\d+){0,2}$/.exec(id)?.[1];
  if (tomato) return { family: 'tomato', tag: tomato, name: tomato };
  if (/^FBGN\d{7}$/.test(id)) return { family: 'flybase', tag: text, name: text };
  if (/^WBGENE\d{8}$/.test(id)) return { family: 'wormbase', tag: text, name: text };
  return;
}

/** Which identifier vocabulary a cell uses. Legacy builds stay separate, even when the gene numbers look alike. */
export function identifierFamily(text: string): string | undefined {
  if (ensemblGene(text)) return 'ensembl';
  if (/^GLYMA\d{2}G\d{5}$/i.test(text)) return 'legacy-soy';
  if (/^LOC_OS\d{2}G\d{5}$/i.test(text)) return 'legacy-rice';
  if (/^ZM00001EB\d{6}$/i.test(text)) return 'maize-eb';
  if (/^novel\.\d+$/i.test(text)) return 'novel';
  return systematicId(text)?.family;
}

/** Comparison key for a systematic identifier, including a custom Affymetrix probe set. */
export function systematicKey(text: string): string | undefined {
  const id = text.replace(/_at$/i, '');
  return (ensemblGene(id) ?? systematicId(id)?.name)?.toLowerCase();
}

/** Whether the observed identifiers give a way to look for this gene. */
export function canIdentify(gene: GeneRef, families: ReadonlySet<string>): boolean {
  if (families.has('gene_id') || (families.has('ensembl') && gene.ensemblIds.length > 0))
    return true;
  return [gene.symbol, gene.locusTag, gene.authorityId, ...gene.synonyms].some(
    (name) => name !== undefined && families.has(identifierFamily(name) ?? 'symbol'),
  );
}
