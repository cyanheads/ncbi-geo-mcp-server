/**
 * @fileoverview Methylation probes in expression results, the wide table and its long view.
 * @module tests/tools/expression-methylation.test
 */

import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { describe, expect, it } from 'vitest';
import { getExpressionTool } from '@/mcp-server/tools/definitions/get-expression.tool.js';
import { useCanvas } from '../helpers/canvas.js';
import {
  annotationPath,
  serveArrays,
  serveGeneNames,
  serveNoAnnotation,
} from '../helpers/expression-data.js';
import { useFakeClock } from '../helpers/fake-clock.js';
import { gz, lines } from '../helpers/fixtures.js';
import { brokenOff, stalled, useNcbi } from '../helpers/ncbi-router.js';
import { useServices } from '../helpers/services.js';
import { callTool } from '../helpers/tool-calls.js';

const clock = useFakeClock();
const ncbi = useNcbi();
useServices();
const canvas = useCanvas();
const study = 'GSE900';
const manifest = 'platforms/GPL21nnn/GPL21145/suppl/GPL21145_MethylationEPIC_15073387_v-1-0.csv.gz';
const genes = ['AHRR'];
const features = ['cg00401753'];
const ask = (query: Omit<Parameters<typeof callTool<typeof getExpressionTool>>[1], 'study'>) =>
  clock.settle(callTool(getExpressionTool, { study, ...query }));

function serve(platform: string) {
  serveArrays(ncbi, {
    gse: study,
    samples: [{ gsm: 'GSM1', platform }],
    values: {
      [platform]: [
        ['cg00401753', 0.23],
        ['cg06047773', 0.97],
        ['unnamed', 0],
        ['control', null],
      ],
    },
  });
  serveGeneNames(ncbi, genes, [{ id: '57491', symbol: 'AHRR' }]);
  serveNoAnnotation(ncbi, platform);
}

function assay() {
  serve('GPL23976');
  ncbi.file(
    manifest,
    gz(
      lines(
        '[Assay],,,',
        'IlmnID,Genome_Build,CHR,MAPINFO,UCSC_RefGene_Name,UCSC_RefGene_Group,Relation_to_UCSC_CpG_Island',
        'cg06047773,37,chr5,22,AHRR;AHRR,TSS1500;TSS1500,',
        'cg00401753,37,chr5,123,LOC100310782;AHRR;AHRR,TSS1500;Body;Body,N_Shore',
        'unnamed,36,5,55,,Body,',
        'not-in-matrix,37,3,100,AHRR,Body,',
        '[Controls]',
      ),
    ),
  );
}

describe('methylation sites', () => {
  it('pairs regions with genes before deduplicating, in matrix order', async () => {
    assay();
    const { data, text } = await ask({ genes });
    expect(data.matrices[0]).toMatchObject({
      platform: 'GPL23976',
      annotation: [{ source: 'submitter', url: `https://ftp.ncbi.nlm.nih.gov/geo/${manifest}` }],
      features: [
        {
          featureId: 'cg00401753',
          values: [0.23],
          site: {
            chromosome: '5',
            genomeBuild: '37',
            position: 123,
            geneRegions: ['Body'],
            island: 'N_Shore',
          },
        },
        { featureId: 'cg06047773', values: [0.97], site: { geneRegions: ['TSS1500'] } },
      ],
    });
    expect(text).toContain(manifest);
    expect(text).toContain('Body');
    expect(
      (await ask({ genes, features })).data.matrices[0]?.features[0]?.site?.geneRegions,
    ).toEqual(['TSS1500', 'Body']);
    expect((await ask({ genes, offset: 2 })).data.matrices[0]?.features).toEqual([]);
  });

  it('uses all regions when transcript lists differ in length', async () => {
    serve('GPL13534');
    ncbi.file(
      'platforms/GPL13nnn/GPL13534/soft/GPL13534_family.soft.gz',
      gz(
        lines(
          '^DATABASE = GeoMiame',
          '^PLATFORM = GPL13534',
          '!platform_table_begin',
          'ID\tCHR\tMAPINFO\tGenome_Build\tUCSC_RefGene_Name\tUCSC_RefGene_Group',
          'cg00401753\t5\t123\t37\tAHRR\tBody;TSS1500',
          '!platform_table_end',
        ),
      ),
    );
    const { data, text } = await ask({ genes });
    expect(data.matrices[0]?.features[0]?.site?.geneRegions).toEqual(['Body', 'TSS1500']);
    expect(text).toContain('_family.soft.gz');
  });

  it.each([true, false])('stages all regions in both shapes, narrowed %s', async (narrowed) => {
    assay();
    const { data } = await ask({ stage: true, ...(narrowed && { genes }) });
    const { canvasId = '', tables = [] } = data.staged ?? {};
    const shapes = tables.filter(({ name }) => name.includes('gpl23976'));
    expect(shapes).toHaveLength(2);
    for (const { name } of shapes) {
      const sql = `SELECT feature_id, chromosome, position, genome_build, gene_regions, island FROM ${name} ORDER BY feature_id`;
      const rows = await canvas.rows({ canvasId }, sql);
      expect(rows).toHaveLength(narrowed ? 2 : 4);
      expect(rows[0]).toEqual({
        feature_id: 'cg00401753',
        chromosome: '5',
        position: 123,
        genome_build: '37',
        gene_regions: 'TSS1500 /// Body',
        island: 'N_Shore',
      });
      if (!narrowed)
        expect(rows.slice(2)).toMatchObject([
          { feature_id: 'control', position: null, gene_regions: null },
          { feature_id: 'unnamed', position: 55, gene_regions: null },
        ]);
    }
  });

  it('preserves exact values and staging when the manifest stalls', async () => {
    serve('GPL21145');
    const started = Promise.withResolvers<void>();
    ncbi.file(manifest, (request) => {
      started.resolve();
      return stalled(request);
    });
    const work = callTool(getExpressionTool, { study, genes, features, stage: true });
    await clock.settle(started.promise);
    await clock.advance(25_000);
    const { data, text } = await clock.settle(work, 1000);
    expect(data.gaps).toMatchObject([{ part: "the submitter's gene table of GPL21145" }]);
    expect(data.unresolved).toMatchObject([{ input: 'AHRR', reason: 'not_checked' }]);
    expect(text).toContain('not_checked');
    expect(data.matrices[0]?.features).toMatchObject([{ values: [0.23] }]);
    const wide = data.staged?.tables.find(({ name }) => name.endsWith('_wide'))?.name;
    expect(
      await canvas.rows({ canvasId: data.staged?.canvasId ?? '' }, `SELECT * FROM ${wide}`),
    ).toEqual([{ feature_id: 'cg00401753', gene_id: null, symbol: null, GSM1: 0.23 }]);
  });

  it('uses the viewer after interrupted family downloads without keeping partial matches', async () => {
    serve('GPL13534');
    const family = 'platforms/GPL13nnn/GPL13534/soft/GPL13534_family.soft.gz';
    const header = ['^PLATFORM = GPL13534', '!platform_table_begin', 'ID\tUCSC_RefGene_Name'];
    ncbi.file(family, brokenOff(lines(...header, 'cg00401753\tAHRR')));
    ncbi.viewer({ acc: 'GPL13534' }, lines(...header, 'cg06047773\tAHRR', '!platform_table_end'));
    const { data, text } = await ask({ genes });
    expect(ncbi.requests('static').filter(({ path }) => path === family)).toHaveLength(3);
    expect(data.gaps).toEqual([]);
    expect(data.matrices[0]?.features).toMatchObject([{ featureId: 'cg06047773', values: [0.97] }]);
    expect(text).toContain('acc.cgi?acc=GPL13534');
  });

  it('reserves matrix time across both annotation sources when the first stalls', async () => {
    serve('GPL21145');
    const started = Promise.withResolvers<void>();
    ncbi.file(annotationPath('GPL21145'), (request) => {
      started.resolve();
      return stalled(request);
    });
    const work = callTool(getExpressionTool, { study, genes, features });
    await clock.settle(started.promise);
    await clock.advance(25_000);
    const { data } = await clock.settle(work, 1000);
    expect(data.matrices[0]?.features).toMatchObject([{ values: [0.23] }]);
    expect(data.gaps.map(({ part }) => part)).toEqual([
      "NCBI's gene table of GPL21145",
      "the submitter's gene table of GPL21145",
    ]);
    expect(data.unresolved).toMatchObject([{ input: 'AHRR', reason: 'not_checked' }]);
  });

  it('stages every matrix row after an incomplete manifest, without partial gene names', async () => {
    serve('GPL21145');
    ncbi.file(manifest, gz(lines('[Assay]', 'IlmnID,UCSC_RefGene_Name', 'cg00401753,AHRR')));
    const { data, text } = await ask({ stage: true });
    expect(data.gaps).toMatchObject([{ part: "the submitter's gene table of GPL21145" }]);
    expect(text).toContain('before its answer was complete');
    expect(
      await canvas.rows(
        { canvasId: data.staged?.canvasId ?? '' },
        'SELECT feature_id, symbol, value FROM gse900_gpl21145 ORDER BY feature_id',
      ),
    ).toEqual([
      { feature_id: 'cg00401753', symbol: null, value: 0.23 },
      { feature_id: 'cg06047773', symbol: null, value: 0.97 },
      { feature_id: 'control', symbol: null, value: null },
      { feature_id: 'unnamed', symbol: null, value: 0 },
    ]);
  });

  it('propagates cancellation while reading annotation', async () => {
    serve('GPL21145');
    const controller = new AbortController();
    ncbi.file(manifest, () => {
      controller.abort();
      throw controller.signal.reason;
    });
    const result = await clock.settle(
      callTool(getExpressionTool, { study, features }, { signal: controller.signal }),
    );
    expect(result.failure?.code).toBe(JsonRpcErrorCode.RequestCancelled);
    expect(result.text).toContain(result.failure?.message);
  });
});
