/**
 * @fileoverview Calls a tool as a client does, and gives its answer in the shapes tests ask about. Every answer is checked on the way: both surfaces have to hold the same data.
 *
 * ```ts
 * const answer = await clock.settle(callTool(getStudyTool, { study: 'GSE1297' }));
 * expect(answer.data).toMatchObject({ outcome: 'found' });
 * expect(answer.rows('GSM21203')).toHaveLength(1);
 *
 * const failed = await clock.settle(callTool(getStudyTool, { study: 'GPL96' }));
 * expectFailure(failed, JsonRpcErrorCode.ValidationError, 'invalid_accession', 'Pass an accession such as');
 * ```
 *
 * A call has a context of its own, so its budget starts when it is made. To let calls share state, as those of one
 * caller do, pass each the same `caller`.
 * @module tests/helpers/tool-calls
 */

import type { AnyToolDefinition, Context, z } from '@cyanheads/mcp-ts-core';
import type { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { expect } from 'vitest';

/** The error a failed call returns in `structuredContent`. */
export interface ToolFailure {
  code: number;
  data: { reason?: string; recovery?: { hint: string } } & Record<string, unknown>;
  message: string;
}

export interface ToolAnswer<Data> {
  /** `structuredContent` of a call that succeeded, its notice included. Reading it from a failed call fails the test. */
  readonly data: Data & { notice?: string };
  /** Present when the call failed. */
  failure?: ToolFailure;
  /** Rows of the text's tables whose first cell is `cell`, as text or as a link's label. */
  rows(cell: string): string[];
  /** All text of `content[]`. */
  text: string;
}

export interface ToolCallOptions {
  /** A context whose state the call sees and adds to, from `testContext()`. */
  caller?: Context;
  signal?: AbortSignal;
}

/** Text without what Markdown adds to it, and without spacing, for finding a value in it. */
function bare(text: string): string {
  return text
    .replaceAll('<br>', '')
    .replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(Number(code)))
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&quot;', '"')
    .replaceAll('&amp;', '&')
    .replace(/[\\>`\s]/g, '');
}

/** Paths of the values in `data` that `text` does not show. */
export function notInText(data: unknown, text: string): string[] {
  const shown = bare(text);
  const absent: string[] = [];
  const visit = (value: unknown, path: string): void => {
    if (typeof value === 'object' && value !== null) {
      for (const [key, part] of Object.entries(value)) visit(part, `${path}.${key}`);
    } else if (value !== undefined && !shown.includes(bare(String(value)))) {
      absent.push(`${path}: ${String(value)}`);
    }
  };
  visit(data, '');
  return absent;
}

/** Runs one call through the tool's own schemas, handler, and `format()`. It does not move the clock. */
export async function callTool<Tool extends AnyToolDefinition>(
  tool: Tool,
  input: z.input<Tool['input']>,
  { caller, signal }: ToolCallOptions = {},
): Promise<ToolAnswer<z.output<Tool['output']>>> {
  // The runner makes the call's context itself, so the caller's state goes in on the way to the handler.
  const handler: typeof tool.handler = (given, ctx) =>
    tool.handler(given, caller ? Object.assign(ctx, { state: caller.state }) : ctx);
  const definition = { ...tool, handler };
  const result = await runToolContract(definition, input, {
    context: { ...(signal && { signal }) },
  });

  const text = result.content.map((block) => ('text' in block ? block.text : '')).join('\n\n');
  const structured = result.structuredContent as Record<string, unknown>;
  const failure = result.isError ? (structured.error as ToolFailure) : undefined;
  if (!failure) expect(notInText(structured, text), 'values the text leaves out').toEqual([]);

  return {
    text,
    ...(failure && { failure }),
    get data() {
      if (failure) throw new Error(`The call failed: ${failure.message}`);
      return structured as z.output<Tool['output']> & { notice?: string };
    },
    rows: (cell) =>
      text
        .split('\n')
        .filter((line) => line.startsWith(`| ${cell} |`) || line.startsWith(`| [${cell}](`)),
  };
}

/** Checks a declared failure on both surfaces: its code, its reason, and a recovery that says what to do next. */
export function expectFailure(
  { failure, text }: Pick<ToolAnswer<unknown>, 'failure' | 'text'>,
  code: JsonRpcErrorCode,
  reason: string,
  hint: string,
): void {
  expect(failure).toMatchObject({ code, data: { reason } });
  expect(failure?.data.recovery?.hint).toContain(hint);
  expect(text).toContain(failure?.message);
  expect(text).toContain(failure?.data.recovery?.hint);
}
