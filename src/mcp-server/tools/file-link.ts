/**
 * @fileoverview A file's URL as a Markdown link that shows its name.
 * @module mcp-server/tools/file-link
 */

import { link } from './shared-output.js';

/** Markdown for a table cell or a line of text. A name with a broken escape is shown as it stands in the URL. */
export function fileLink(url: string): string {
  const name = url.split('/').at(-1) || url;
  try {
    return link(decodeURIComponent(name), url).markdown;
  } catch {
    return link(name, url).markdown;
  }
}
