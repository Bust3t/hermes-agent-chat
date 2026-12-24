// Pure threshold logic for collapsing long message texts (no React, test-safe).

/** An answer longer than this many characters starts collapsed. */
export const COLLAPSE_CHARS = 1800
/** …or longer than this many lines, even when short in characters. */
export const COLLAPSE_LINES = 30

export function isLongText(text: string): boolean {
  return text.length > COLLAPSE_CHARS || text.split('\n').length > COLLAPSE_LINES
}