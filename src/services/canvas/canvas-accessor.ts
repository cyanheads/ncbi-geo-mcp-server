/**
 * @fileoverview The way to the framework's DuckDB canvas: opening one, taking turns to write, dropping a table, and naming failures so that each declared recovery reaches the caller.
 * @module services/canvas/canvas-accessor
 */

import type { Context } from '@cyanheads/mcp-ts-core';
import {
  CANVAS_IDENTIFIER_REGEX,
  type CanvasInstance,
  type DataCanvas,
} from '@cyanheads/mcp-ts-core/canvas';
import { config } from '@cyanheads/mcp-ts-core/config';
import { JsonRpcErrorCode, McpError, serviceUnavailable } from '@cyanheads/mcp-ts-core/errors';
import { callSignal, reasonOf, renameBudgetError } from '@/services/ncbi/call-budget.js';
import { deleteTableRecords, tableRecords } from './table-metadata.js';

let dataCanvas: DataCanvas | undefined;

/** Hands over the framework's canvas, from `setup()`. `undefined` when SQL tables are turned off. */
export function setCanvas(canvas: DataCanvas | undefined): void {
  dataCanvas = canvas;
}

function canvasUnavailable(cause?: unknown): McpError {
  return serviceUnavailable(
    'SQL tables are not available on this deployment.',
    { reason: 'canvas_unavailable' },
    { cause },
  );
}

function requireCanvas(): DataCanvas {
  if (!dataCanvas) throw canvasUnavailable();
  return dataCanvas;
}

/** How long a canvas is left alone after its last use, however many are asked for. No call lasts as long. */
const MIN_IDLE_MS = 10 * 60 * 1000;

/** When each canvas was last opened, the longest unused first. */
const lastUses = new Map<string, { at: number; tenantId: string | undefined }>();

function noteUse(canvasId: string, { tenantId }: Context): void {
  const now = Date.now();
  lastUses.delete(canvasId);
  lastUses.set(canvasId, { at: now, tenantId });
  for (const [each, { at }] of lastUses) {
    if (now - at < config.canvas.ttlMs) break;
    lastUses.delete(each);
  }
}

/** Drops the tenant's canvas that was unused for longest. `false` when each was used in the last ten minutes. */
async function dropLongestUnused(ctx: Context): Promise<boolean> {
  for (const [canvasId, { at, tenantId }] of lastUses) {
    if (tenantId !== ctx.tenantId || Date.now() - at < MIN_IDLE_MS) continue;
    lastUses.delete(canvasId);
    if (await requireCanvas().drop(canvasId, ctx)) return true;
  }
  return false;
}

/** Opens a canvas. A new one takes the place of the longest unused when the tenant can have no more. */
async function open(canvasId: string | undefined, ctx: Context): Promise<CanvasInstance> {
  for (;;) {
    try {
      const canvas = await requireCanvas().acquire(canvasId, ctx, { signal: callSignal(ctx) });
      noteUse(canvas.canvasId, ctx);
      return canvas;
    } catch (error) {
      const isFull = reasonOf(error) === 'canvas_capacity_exhausted';
      if (!isFull || !(await dropLongestUnused(ctx))) throw error;
    }
  }
}

async function acquire(canvasId: string | undefined, ctx: Context): Promise<CanvasInstance> {
  try {
    return await open(canvasId, ctx);
  } catch (error) {
    // How the framework reports that DuckDB is not installed, which it finds out on the first canvas.
    const notInstalled =
      error instanceof McpError && error.code === JsonRpcErrorCode.ConfigurationError;
    throw notInstalled ? canvasUnavailable(error) : error;
  }
}

/**
 * Framework errors whose own hint would keep the recovery a tool declares from the caller, or that advises
 * dropping or defining a view, which no tool here offers.
 */
const HINT_REMOVED: ReadonlySet<string> = new Set([
  'canvas_capacity_exhausted',
  'canvas_not_found',
  'table_view_clash',
  'view_table_clash',
  'view_unreadable',
]);

function canvasFailure(error: unknown, ctx: Context): unknown {
  const renamed = renameBudgetError(error, ctx);
  if (!(renamed instanceof McpError) || !HINT_REMOVED.has(reasonOf(renamed) ?? '')) return renamed;
  const { recovery: _hint, tenantId: _tenant, ...data } = renamed.data ?? {};
  return new McpError(renamed.code, renamed.message, data, {
    cause: renamed,
    ...(renamed.literals && { literals: renamed.literals }),
  });
}

/**
 * Opens a canvas, or mints one without an ID, and hands it to `use` with the call's signal, which every canvas
 * operation takes. Each use moves the canvas's expiry. Fails `canvas_unavailable`, `canvas_not_found`, and
 * `canvas_capacity_exhausted` with their declared recovery, and `call_timed_out` when the budget ends; the SQL
 * gate's errors and the caller's own cancellation pass through as they are.
 */
export async function withCanvas<T>(
  canvasId: string | undefined,
  ctx: Context,
  use: (canvas: CanvasInstance, signal: AbortSignal) => T | Promise<T>,
): Promise<T> {
  try {
    return await use(await acquire(canvasId, ctx), callSignal(ctx));
  } catch (error) {
    throw canvasFailure(error, ctx);
  }
}

/** Writers waiting behind the one at work on each canvas. An entry exists only while one is at work. */
const waitingWriters = new Map<string, (() => void)[]>();

/** Waits for a turn. A writer whose signal aborts first leaves the line and fails with the signal's reason. */
async function waitForTurn(line: (() => void)[], signal: AbortSignal): Promise<void> {
  const { promise, resolve, reject } = Promise.withResolvers<void>();
  const leave = () => {
    const place = line.indexOf(resolve);
    // Not in line any more: the turn was just handed over, and has to be used to be passed on.
    if (place === -1) return;
    line.splice(place, 1);
    reject(signal.reason);
  };
  line.push(resolve);
  signal.addEventListener('abort', leave, { once: true });
  try {
    await promise;
  } finally {
    signal.removeEventListener('abort', leave);
  }
}

/**
 * {@link withCanvas} for a write: writes to one canvas run one at a time, in the order they came, so choosing a
 * free table name and loading the table are one step. Never call it while holding a large-read slot, since the
 * write ahead may be waiting for one.
 */
export function writeToCanvas<T>(
  canvasId: string,
  ctx: Context,
  write: (canvas: CanvasInstance, signal: AbortSignal) => Promise<T>,
): Promise<T> {
  return withCanvas(canvasId, ctx, async (canvas, signal) => {
    signal.throwIfAborted();
    const line = waitingWriters.get(canvasId);
    if (line) await waitForTurn(line, signal);
    else waitingWriters.set(canvasId, []);
    try {
      return await write(canvas, signal);
    } finally {
      const next = waitingWriters.get(canvasId)?.shift();
      if (next) next();
      else waitingWriters.delete(canvasId);
    }
  });
}

/**
 * Drops a staged table with its record, and the view over it or the wide table under it as well. Returns the
 * names removed: none when the canvas has no such table, or is unknown or expired.
 */
export async function dropTable(canvasId: string, table: string, ctx: Context): Promise<string[]> {
  // Staged names are lower case, and SQL reads a name in any.
  const name = table.toLowerCase();
  if (!CANVAS_IDENTIFIER_REGEX.test(name)) return [];
  try {
    return await writeToCanvas(canvasId, ctx, async (canvas) => {
      const record = (await tableRecords(canvasId, [name], ctx)).get(name);
      if (!record) return [];
      const names = record.partner ? [name, record.partner] : [name];
      // The view goes first, so that none is ever left without its table.
      if (record.kind === 'table') names.reverse();
      const removed: string[] = [];
      for (const each of names) if (await canvas.drop(each)) removed.push(each);
      await deleteTableRecords(canvasId, names, ctx);
      return removed;
    });
  } catch (error) {
    const reason = reasonOf(error);
    if (reason === 'canvas_not_found' || reason === 'canvas_id_malformed') return [];
    throw error;
  }
}

/** Destroys a canvas and frees its place under the deployment's limit. */
export async function dropCanvas(canvasId: string, ctx: Context): Promise<void> {
  lastUses.delete(canvasId);
  await requireCanvas().drop(canvasId, ctx);
}
