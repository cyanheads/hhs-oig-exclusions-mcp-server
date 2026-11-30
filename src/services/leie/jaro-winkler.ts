/**
 * @fileoverview Jaro–Winkler similarity for normalized LEIE fields.
 * @module services/leie/jaro-winkler
 */

/** Return the raw similarity of two already-normalized fields. */
export function jaroWinkler(left: string, right: string): number {
  if (left === right) return 1;
  if (!left || !right) return 0;

  const window = Math.max(0, Math.floor(Math.max(left.length, right.length) / 2) - 1);
  const matchedRight = new Uint8Array(right.length);
  const leftSequence: string[] = [];
  for (let index = 0; index < left.length; index++) {
    const letter = left.charAt(index);
    const end = Math.min(index + window + 1, right.length);
    for (let candidate = Math.max(0, index - window); candidate < end; candidate++) {
      if (matchedRight[candidate] || right.charAt(candidate) !== letter) continue;
      matchedRight[candidate] = 1;
      leftSequence.push(letter);
      break;
    }
  }
  const matches = leftSequence.length;
  if (!matches) return 0;

  let transpositions = 0;
  let matchIndex = 0;
  for (const [index, matched] of matchedRight.entries()) {
    if (matched && right.charAt(index) !== leftSequence[matchIndex++]) transpositions++;
  }
  const jaro =
    (matches / left.length + matches / right.length + (matches - transpositions / 2) / matches) / 3;
  let prefix = 0;
  const prefixLimit = Math.min(4, left.length, right.length);
  while (prefix < prefixLimit && left.charAt(prefix) === right.charAt(prefix)) prefix++;
  return jaro >= 0.7 ? jaro + prefix * 0.1 * (1 - jaro) : jaro;
}
