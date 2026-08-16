/**
 * The message to report for a thrown value. Anything can be thrown, and a run has to keep going
 * (or end cleanly) rather than lose what happened, so a non-error is described by its own text.
 */
export function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
