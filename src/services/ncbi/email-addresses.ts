/**
 * @fileoverview Removal of email addresses from record prose.
 * @module services/ncbi/email-addresses
 */

/**
 * `text` with each email address replaced by `[email removed]`. Every parser of record prose (summaries, designs,
 * protocols, processing notes, descriptions) applies it, so both output surfaces agree. File contents are left as deposited.
 */
export function removeEmails(text: string): string {
  return text.replace(
    /[\p{L}\p{N}_%+-]+(?:\.[\p{L}\p{N}_%+-]+)*@[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)+/gu,
    '[email removed]',
  );
}
