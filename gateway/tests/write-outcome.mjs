/**
 * @file Says what became of a write call sent through the gateway, for the
 * release check (release-smoke.mjs).
 */

/**
 * What became of a write call, from the gateway's answer to it.
 * @param {{ok?: boolean, status?: number, error?: string}} answer
 * @returns {'refused'|'passed'|'unanswered'} refused by the gateway, passed
 *   to the engine (which answered, whatever it said), or neither.
 */
export function writeOutcome(answer) {
  const error = String((answer && answer.error) || '');
  if (error.startsWith('refused')) return 'refused';
  // only an answer of the engine carries its HTTP status
  if (answer && !error && Number.isInteger(answer.status)) return 'passed';
  return 'unanswered';
}
