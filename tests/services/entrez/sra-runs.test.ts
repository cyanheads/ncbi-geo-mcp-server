/**
 * @fileoverview Tests for the runs of SRA experiments: what a row gives, when "no run" is believed, how a page is split into lists, and what a list that fails leaves unknown.
 * @module tests/services/entrez/sra-runs.test
 */

import { describe, expect, it } from 'vitest';
import { laterCall, outcome, testContext } from '../../helpers/context.js';
import { useFakeClock } from '../../helpers/fake-clock.js';
import { fixtureText, lines } from '../../helpers/fixtures.js';
import { found } from '../../helpers/geo-answers.js';
import {
  brokenOff,
  type Reply,
  stalled,
  status,
  unreachable,
  useNcbi,
} from '../../helpers/ncbi-router.js';
import { buildServices, useServices } from '../../helpers/services.js';
import {
  emptyList,
  plainExperiments,
  RUN_HEADER,
  runLine,
  runTables,
} from '../../helpers/sra-answers.js';

const clock = useFakeClock();
const ncbi = useNcbi();
const services = useServices();

const read = (experiments: readonly string[], ctx = testContext()) =>
  clock.settle(services.entrez.runs(experiments, ctx));

/** The lists SRA was asked about, in order. */
const lists = () => ncbi.requests('eutils').map(({ params: { id = '' } }) => id.split(','));

/** SRA's answers in turn, the last of them repeated. */
const serve = (...replies: Reply[]) => ncbi.eutils('efetch', { db: 'sra' }, replies);

const plainRun = (srr: string) => ({
  srr,
  spots: 1000,
  bases: 150_000,
  layout: 'PAIRED',
  sizeMb: 12,
});

describe('a table of runs', () => {
  it('is read from a real answer, quoted cells included', async () => {
    const table = fixtureText('eutils/efetch-sra-runinfo.csv');
    serve(() => new Response(table), runTables({ SRX8541042: [] }));
    const { runs, gaps } = await read(['SRX079566', 'SRX8541042', 'SRX7990876', 'DRX000001']);
    expect(Object.fromEntries(runs)).toEqual({
      SRX079566: [
        { srr: 'SRR292241', spots: 9_721_384, bases: 699_939_648, layout: 'PAIRED', sizeMb: 956 },
        { srr: 'SRR390728', spots: 7_178_576, bases: 516_857_472, layout: 'PAIRED', sizeMb: 186 },
      ],
      SRX7990876: [
        expect.objectContaining({ srr: 'SRR11412255', layout: 'SINGLE' }),
        expect.objectContaining({ srr: 'SRR11412256', spots: 7_275_612 }),
        expect.objectContaining({ srr: 'SRR11412257', bases: 1_093_492_700 }),
        expect.objectContaining({ srr: 'SRR11412258', sizeMb: 397 }),
      ],
      // Its library name is `… DNA fragments, isolated Aug 2008`.
      DRX000001: [
        { srr: 'DRR000001', spots: 10_148_174, bases: 730_668_528, layout: 'PAIRED', sizeMb: 568 },
      ],
      SRX8541042: [],
    });
    expect(gaps).toEqual([]);
    expect(ncbi.requests()[0]).toMatchObject({
      method: 'POST',
      path: 'efetch.fcgi',
      params: {
        db: 'sra',
        id: 'SRX079566,SRX8541042,SRX7990876,DRX000001',
        rettype: 'runinfo',
        retmode: 'text',
      },
    });
  });

  it('gives a blank cell as no value, and a 0 as 0', async () => {
    const blank = { Run: 'SRR1', spots: '', bases: '', size_MB: '', LibraryLayout: '' };
    const tiny = { Run: 'SRR2', spots: '33', bases: '2629', size_MB: '0' };
    const odd = { Run: 'SRR3', spots: '0', bases: 'n/a', LibraryLayout: 'TRANSCRIPTOMIC' };
    serve(runTables({ SRX1: [blank, tiny, odd] }));
    expect((await read(['SRX1'])).runs.get('SRX1')).toEqual([
      { srr: 'SRR1' },
      { srr: 'SRR2', spots: 33, bases: 2629, layout: 'PAIRED', sizeMb: 0 },
      { srr: 'SRR3', spots: 0, sizeMb: 12 },
    ]);
  });

  it('reads the columns by name, wherever they are', async () => {
    const header = 'Run,size_MB,Experiment,LibraryLayout,bases,spots';
    const table = lines(header, 'SRR1,5,SRX1,SINGLE,4,3');
    serve(() => new Response(table));
    expect((await read(['SRX1'])).runs.get('SRX1')).toEqual([
      { srr: 'SRR1', spots: 3, bases: 4, layout: 'SINGLE', sizeMb: 5 },
    ]);
  });

  it('counts no run of an experiment nobody asked for, no second header, and no row without a run', async () => {
    const rows = [
      runLine({ Run: 'SRR000060', Experiment: 'SRX000007' }),
      runLine({ Run: 'SRR1', Experiment: 'SRX1' }),
      RUN_HEADER,
      runLine({ Run: '', Experiment: 'SRX1' }),
    ];
    serve(() => new Response(lines(RUN_HEADER, ...rows)));
    const { runs } = await read(['SRX1']);
    expect([...runs]).toEqual([['SRX1', [plainRun('SRR1')]]]);
  });
});

describe('an experiment missing from an answer', () => {
  it('is asked for once more with the others, and has the runs of the second answer', async () => {
    const all = plainExperiments(120);
    const { SRX1002: _second, SRX1101: _last, ...most } = all;
    serve(runTables(most), runTables(most), runTables(most), runTables(all));
    const { runs, gaps } = await read(Object.keys(all));
    expect(lists().map((list) => list.length)).toEqual([50, 50, 20, 4]);
    expect(lists().at(-1)).toEqual(['SRX1002', 'SRX1050', 'SRX1101', 'SRX1120']);
    expect(runs.size).toBe(120);
    expect(runs.get('SRX1101')).toEqual([plainRun('SRR1101')]);
    expect(gaps).toEqual([]);
  });

  it('means that the answer may be cut, also in the runs of the last experiment it has', async () => {
    const cut = lines(
      RUN_HEADER,
      runLine({ Run: 'SRR1', Experiment: 'SRX1' }),
      runLine({ Run: 'SRR2', Experiment: 'SRX2' }),
    );
    serve(
      () => new Response(cut),
      runTables({ SRX1: ['SRR1'], SRX2: ['SRR2', 'SRR3'], SRX3: ['SRR4'] }),
    );
    const { runs, gaps } = await read(['SRX1', 'SRX2', 'SRX3']);
    expect(runs.get('SRX2')?.map(({ srr }) => srr)).toEqual(['SRR2', 'SRR3']);
    expect(lists()).toEqual([
      ['SRX1', 'SRX2', 'SRX3'],
      ['SRX2', 'SRX3'],
    ]);
    expect(gaps).toEqual([]);
  });

  it('has no public run once the second answer leaves it out too', async () => {
    serve(runTables({ SRX1: ['SRR1'], SRX2: [] }));
    const { runs, gaps } = await read(['SRX1', 'SRX2']);
    expect(runs.get('SRX1')).toEqual([plainRun('SRR1')]);
    expect(runs.get('SRX2')).toEqual([]);
    expect(lists()).toEqual([
      ['SRX1', 'SRX2'],
      ['SRX1', 'SRX2'],
    ]);
    expect(gaps).toEqual([]);
  });

  it('has none either when SRA knows no accession of the list', async () => {
    serve(emptyList);
    const { runs, gaps } = await read(['SRX1', 'SRX2']);
    expect(Object.fromEntries(runs)).toEqual({ SRX1: [], SRX2: [] });
    expect(gaps).toEqual([]);
    expect(ncbi.requests()).toHaveLength(2);
  });

  it('is unknown, and not without runs, when the second request fails', async () => {
    serve(runTables({ SRX1: ['SRR1'], SRX2: [] }), status(503));
    const { runs, gaps } = await read(['SRX1', 'SRX2']);
    expect([...runs.keys()]).toEqual(['SRX1']);
    expect(gaps).toEqual([
      { part: 'SRA runs', reason: "NCBI's search service answered with HTTP status 503." },
    ]);
  });
});

describe('a list that cannot be read', () => {
  const cutShort = lines(RUN_HEADER, runLine({ Run: 'SRR1', Experiment: 'SRX1' })).slice(0, -30);
  const openQuote = lines(RUN_HEADER, 'SRR1,"never closed');

  it.each([
    ['a 500', status(500), 'answered with HTTP status 500'],
    ['a 404', status(404), 'answered with HTTP status 404'],
    ['a 400 of another kind', status(400), 'answered with HTTP status 400'],
    ['a 429', status(429), 'is limiting requests'],
    ['no connection', unreachable, 'did not answer'],
    ['a page of HTML', () => new Response('<html>Maintenance</html>\n'), 'does not recognize'],
    ['an empty answer', () => new Response(''), 'does not recognize'],
    ['a table that breaks off', () => new Response(cutShort), 'does not recognize'],
    ['a quote that never closes', () => new Response(openQuote), 'does not recognize'],
    [
      'a header without the columns',
      () => new Response('Run,Experiment,spots\nSRR1,SRX1,5\n'),
      'does not recognize',
    ],
    ['a body that fails', brokenOff(`${RUN_HEADER}\n`), 'did not answer'],
  ] satisfies [string, Reply, string][])(
    'for %s leaves its experiments unknown, with the reason',
    async (_case, reply, reason) => {
      serve(reply);
      const { runs, gaps } = await read(['SRX1', 'SRX2']);
      expect(runs.size).toBe(0);
      expect(gaps).toEqual([{ part: 'SRA runs', reason: expect.stringContaining(reason) }]);
      expect(gaps[0]?.reason).not.toMatch(/Maintenance|never closed|upstream says no/);
    },
  );

  it('is asked for again when its answer breaks off', async () => {
    serve(() => new Response(cutShort), runTables({ SRX1: ['SRR1'] }));
    expect((await read(['SRX1'])).runs.get('SRX1')).toEqual([plainRun('SRR1')]);
    expect(ncbi.requests()).toHaveLength(2);
  });

  it('costs only its own experiments', async () => {
    const all = plainExperiments(120);
    const answers = runTables(all);
    serve((request) =>
      request.params.id?.includes('SRX1051') ? status(500)(request) : answers(request),
    );
    const { runs, gaps } = await read(Object.keys(all));
    expect(runs.size).toBe(70);
    expect(runs.has('SRX1050')).toBe(true);
    expect(runs.has('SRX1051')).toBe(false);
    expect(runs.has('SRX1100')).toBe(false);
    expect(runs.has('SRX1101')).toBe(true);
    expect(gaps).toHaveLength(1);
  });

  it('is given up 30 seconds after the first request, with what was read by then', async () => {
    const all = plainExperiments(70);
    const answers = runTables(all);
    serve((request) => (request.params.id?.includes('SRX1001') ? stalled : answers)(request));
    const reading = services.entrez.runs(Object.keys(all), testContext());
    let isOver = false;
    reading.finally(() => {
      isOver = true;
    });
    await clock.advance(29_999);
    expect(isOver).toBe(false);
    await clock.advance(1);
    const { runs, gaps } = await reading;
    expect([...runs.keys()]).toEqual(Object.keys(all).slice(50));
    expect(gaps).toEqual([{ part: 'SRA runs', reason: expect.stringContaining('longer than') }]);
  });

  it('is not sent once the time is up', async () => {
    serve(stalled);
    const reading = services.entrez.runs(Object.keys(plainExperiments(1000)), testContext());
    await clock.advance(30_000);
    expect((await reading).runs.size).toBe(0);
    expect(ncbi.requests()).toHaveLength(3);
  });

  it('is the caller’s own doing when they cancel, and is thrown', async () => {
    serve(stalled);
    const caller = new AbortController();
    const reading = outcome(services.entrez.runs(['SRX1'], testContext({ signal: caller.signal })));
    await clock.tick();
    caller.abort(new Error('The caller left.'));
    expect(await reading).toBeInstanceOf(Error);
    expect(ncbi.requests()[0]?.signal.aborted).toBe(true);
  });
});

describe('a key', () => {
  const KEY = 'a-key-of-the-operator';
  const withKey = async (reply: Reply) => {
    const { entrez, http } = buildServices({ ncbiApiKey: KEY });
    serve(reply);
    try {
      return await clock.settle(entrez.runs(['SRX1'], testContext()));
    } finally {
      http.dispose();
    }
  };

  it('that NCBI refuses leaves the runs unknown, and is named as the cause', async () => {
    const refusal = { error: 'API key invalid', 'api-key': KEY, type: 'invalid' };
    const { runs, gaps } = await withKey(() => Response.json(refusal, { status: 400 }));
    expect(runs.size).toBe(0);
    expect(gaps).toEqual([{ part: 'SRA runs', reason: expect.stringContaining('NCBI_API_KEY') }]);
    expect(gaps[0]?.reason).not.toContain(KEY);
  });

  it('is not blamed for a list in which SRA knows no accession', async () => {
    const { runs, gaps } = await withKey(emptyList);
    expect(Object.fromEntries(runs)).toEqual({ SRX1: [] });
    expect(gaps).toEqual([]);
  });
});

describe('a page of experiments', () => {
  /** Answers after `ms`, and counts the lists read at the same time. */
  function slowly(answers: Reply, ms: number) {
    const seen = { now: 0, most: 0 };
    const reply: Reply = async (request) => {
      seen.most = Math.max(seen.most, ++seen.now);
      await new Promise((resolve) => setTimeout(resolve, ms));
      seen.now--;
      return answers(request);
    };
    return { seen, reply };
  }

  it('of 1,000 goes in lists of 50, three at a time, and leaves a search its slot', async () => {
    const all = plainExperiments(1000);
    const { seen, reply } = slowly(runTables(all), 2500);
    serve(reply);
    ncbi.eutils('esearch', {}, found(['200000001']));
    const reading = services.entrez.runs(Object.keys(all), testContext());
    await clock.advance(1000);
    const searched = await clock.settle(
      services.entrez.search('x', { offset: 0, limit: 1 }, testContext()),
      1000,
    );
    expect(searched.total).toBe(1);
    expect(seen.now).toBe(3);

    const { runs, gaps } = await clock.settle(reading);
    expect(runs.size).toBe(1000);
    expect(gaps).toEqual([]);
    const sent = ncbi.requests().filter(({ path }) => path === 'efetch.fcgi');
    expect(sent.map(({ params }) => params.id?.split(',').length)).toEqual(Array(20).fill(50));
    expect(seen.most).toBe(3);
  });

  it('of two callers shares the three', async () => {
    const all = plainExperiments(400);
    const { seen, reply } = slowly(runTables(all), 2500);
    serve(reply);
    const half = (from: number) =>
      services.entrez.runs(Object.keys(all).slice(from, from + 200), testContext());
    const [first, second] = await clock.settle(Promise.all([half(0), half(200)]));
    expect(first.runs.size + second.runs.size).toBe(400);
    expect(seen.most).toBe(3);
  });

  it('is read in full beside a caller who cancels', async () => {
    const all = plainExperiments(400);
    const { reply } = slowly(runTables(all), 2500);
    serve(reply);
    const caller = new AbortController();
    const leaving = outcome(
      services.entrez.runs(Object.keys(all).slice(0, 200), testContext({ signal: caller.signal })),
    );
    const staying = services.entrez.runs(Object.keys(all).slice(200), testContext());
    await clock.advance(1000);
    caller.abort(new Error('The caller left.'));
    const { runs, gaps } = await clock.settle(staying);
    expect(await leaving).toBeInstanceOf(Error);
    expect(runs.size).toBe(200);
    expect(gaps).toEqual([]);
  });

  it('names each experiment once, and nothing is sent for none', async () => {
    serve(runTables({ SRX1: ['SRR1'] }));
    await read(['SRX1', 'SRX1']);
    expect(lists()).toEqual([['SRX1']]);
    expect(await read([])).toEqual({ runs: new Map(), gaps: [] });
    expect(ncbi.requests()).toHaveLength(1);
  });

  it('is not read again within the hour, except where SRA had no run', async () => {
    serve(runTables({ SRX1: ['SRR1'], SRX2: [] }));
    const ctx = testContext();
    await read(['SRX1', 'SRX2'], ctx);
    const again = await read(['SRX1', 'SRX2'], laterCall(ctx));
    expect(Object.fromEntries(again.runs)).toEqual({ SRX1: [plainRun('SRR1')], SRX2: [] });
    expect(lists().slice(2)).toEqual([['SRX2'], ['SRX2']]);
    await clock.advance(60 * 60 * 1000);
    await read(['SRX1'], laterCall(ctx));
    expect(lists().at(-1)).toEqual(['SRX1']);
  });
});
