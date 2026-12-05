/**
 * HEURISTIC test for whether text is prose written for a reader, as opposed
 * to data that happens to be text: coordinates, CSS class lists, ids,
 * serialized markup. Shared by every machine layer that carries free text.
 */

/** Share of tokens that must be plain words ("Price,", "(free)") for prose. */
const MIN_PLAIN_WORD_SHARE = 0.6;
/** Above this share of tokens containing a digit, text reads as data. */
const MAX_NUMERIC_SHARE = 0.4;
const PLAIN_WORD = /^["'(]?[A-Za-z][a-z']*[.,;:!?)"']*$/;
const HAS_DIGIT = /\d/;

export function isProse(text: string): boolean {
  const tokens = text.split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return false;
  const plain = tokens.filter((token) => PLAIN_WORD.test(token)).length;
  const numeric = tokens.filter((token) => HAS_DIGIT.test(token)).length;
  return plain / tokens.length >= MIN_PLAIN_WORD_SHARE && numeric / tokens.length <= MAX_NUMERIC_SHARE;
}
