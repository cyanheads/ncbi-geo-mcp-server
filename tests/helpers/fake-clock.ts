/**
 * @fileoverview A clock that moves only when a test says so, for the pacer, the retries, and the call budget.
 *
 * ```ts
 * const clock = useFakeClock();
 *
 * it('repeats a failed request', async () => {
 *   const read = services.listing.directory('series/GSEnnn/GSE1/suppl/', testContext());
 *   await clock.settle(read); // moves the clock to each short wait, such as a retry's, as it comes up
 * });
 *
 * it('stops at the end of the budget', async () => {
 *   const read = outcome(services.records.study('GSE1', testContext()));
 *   await clock.advance(50_000); // moves it by hand
 *   expect(await read).toMatchObject({ data: { reason: 'call_timed_out' } });
 * });
 * ```
 *
 * Only `Date` and the timers are fake. Streams, gunzip, and DuckDB run as they do in production, and how long they
 * take cannot end a budget: the clock stands still while gunzip works, and moves from one timer to the next.
 * {@link FakeClock.settle} never moves it to a wait longer than `longestWaitMs`.
 * @module tests/helpers/fake-clock
 */

import { createGunzip, type Gunzip } from 'node:zlib';
import { afterEach, beforeEach, vi } from 'vitest';

/** The time every test starts at. */
export const START = new Date('2026-10-05T12:00:00.000Z');

export interface FakeClock {
  /** Moves the clock from timer to timer, and lets the work of each finish before the next. */
  advance(ms: number): Promise<void>;
  /**
   * Waits for `work`, moving the clock to the next timer whenever that is at most `longestWaitMs` away. The default
   * covers pacing and retries, and leaves the 45- and 50-second budgets alone.
   */
  settle<T>(work: Promise<T>, longestWaitMs?: number): Promise<T>;
  /** Lets work that waits for no timer go on: streams, gunzip, and promises. */
  tick(turns?: number): Promise<void>;
}

const turn = () => new Promise<void>((resolve) => setImmediate(resolve));

type Unpack = (this: Gunzip, chunk: unknown, encoding: unknown, done: () => void) => void;

/** What Node's compression streams share, where each hands its chunks to another thread. */
const zlibStream: { _transform: Unpack } = Object.getPrototypeOf(
  Object.getPrototypeOf(Object.getPrototypeOf(createGunzip())),
);

/** Installs the clock around every test of the file, or of the `describe` it is called in. */
export function useFakeClock(): FakeClock {
  /** When each waiting timer comes due. */
  const due = new Map<unknown, number>();
  /** Streams with a chunk on another thread, which no turn of the event loop waits for. */
  const unpacking = new Set<Gunzip>();
  const unpack = zlibStream._transform;

  beforeEach(() => {
    zlibStream._transform = function (chunk, encoding, done) {
      unpacking.add(this);
      unpack.call(this, chunk, encoding, (...result: []) => {
        unpacking.delete(this);
        done(...result);
      });
    };
    vi.useFakeTimers({
      now: START,
      toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'],
    });
    const fake = { set: globalThis.setTimeout, clear: globalThis.clearTimeout };
    // Vitest does not say when the next timer comes due, which `settle` has to know before it moves the clock.
    const set = (run: (...args: unknown[]) => void, ms = 0, ...args: unknown[]) => {
      const timer = fake.set(() => {
        due.delete(timer);
        run(...args);
      }, ms);
      due.set(timer, Date.now() + ms);
      return timer;
    };
    globalThis.setTimeout = set as unknown as typeof setTimeout;
    globalThis.clearTimeout = (timer) => {
      due.delete(timer);
      fake.clear(timer);
    };
  });

  afterEach(() => {
    zlibStream._transform = unpack;
    unpacking.clear();
    due.clear();
    vi.useRealTimers();
  });

  /** Whether a stream is at work, and not waiting for its reader to take what it has. */
  const isUnpacking = () =>
    [...unpacking].some(
      (stream) => !stream.destroyed && stream.readableLength < stream.readableHighWaterMark,
    );

  const tick = async (turns = 20) => {
    for (let index = 0; index < turns; index++) {
      await turn();
      if (isUnpacking()) index = 0;
    }
  };

  const nextDue = () => Math.min(...due.values());

  return {
    tick,

    async advance(ms) {
      const end = Date.now() + ms;
      await tick();
      for (let next = nextDue(); next <= end; next = nextDue()) {
        await vi.advanceTimersByTimeAsync(Math.max(0, next - Date.now()));
        await tick();
      }
      await vi.advanceTimersByTimeAsync(Math.max(0, end - Date.now()));
      await tick();
    },

    async settle(work, longestWaitMs = 10_000) {
      let isOver = false;
      const end = () => {
        isOver = true;
      };
      work.then(end, end);
      while (!isOver) {
        await tick(5);
        const wait = Math.max(0, nextDue() - Date.now());
        if (!isOver && wait <= longestWaitMs) await vi.advanceTimersByTimeAsync(wait);
      }
      return await work;
    },
  };
}
