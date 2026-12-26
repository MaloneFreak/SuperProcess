/**
 * Spots an answer that got stuck repeating itself.
 *
 * Open models, above all when a schema constrains their answer, can fall into
 * writing the same words until they reach their output limit. That takes many
 * minutes on a local machine and leaves nothing usable, so it has to be
 * stopped while it happens.
 */

interface Window {
  /** Characters looked at, counted from the end. */
  size: number;
  /** Share of distinct pieces below which they count as a repetition. */
  minDistinct: number;
}

/**
 * The short window catches a repeated word or phrase, the long ones a repeated
 * paragraph. Measured on real answers: repetitions stay under 0.03, sound
 * answers above 0.18. A list of steps with nothing but empty fields, the most
 * monotonous answer there can be, stays above 0.06 in the long windows and
 * above 0.2 in the short one.
 */
const WINDOWS: Window[] = [
  { size: 600, minDistinct: 0.1 },
  { size: 6_000, minDistinct: 0.045 },
  { size: 20_000, minDistinct: 0.045 },
];
/** An answer that has already ended is judged on less text: some services cut a repetition off early. */
const FINAL_WINDOW: Window = { size: 300, minDistinct: 0.1 };
const PIECE = 8;
/** Looking again after every chunk would be wasteful. */
const CHECK_EVERY = 300;

function repeats(text: string, { size, minDistinct }: Window): boolean {
  if (text.length < size) return false;
  const tail = text.slice(-size);
  const pieces = new Set<string>();
  const total = size - PIECE + 1;
  for (let i = 0; i < total; i++) pieces.add(tail.slice(i, i + PIECE));
  return pieces.size / total < minDistinct;
}

/** Whether a finished (or cut-off) answer ends in a repetition. */
export function endsRepeating(text: string): boolean {
  return repeats(text, FINAL_WINDOW);
}

/** Watches a growing text; returns true once it has started repeating itself. */
export function repetitionWatch(): (text: string) => boolean {
  let checked = 0;
  return (text) => {
    if (text.length - checked < CHECK_EVERY) return false;
    checked = text.length;
    return WINDOWS.some((window) => repeats(text, window));
  };
}
