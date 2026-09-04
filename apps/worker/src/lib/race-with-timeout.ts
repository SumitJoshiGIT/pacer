/**
 * Resolves to the promise's value, or `undefined` once `timeoutMs` elapses
 * — never rejects, never hangs forever. Same utility as apps/api/src/utils/
 * race-with-timeout.ts (duplicated rather than shared through
 * @aetherintel/shared — it's pure synchronous logic with no I/O, not worth
 * the CJS/ESM DI-seam ceremony every other cross-app shared piece needs).
 * Needed for a provider client's `usage` promise specifically: it never
 * resolves when a stream is abandoned mid-way (see packages/shared/src/
 * llm/shared.ts's own doc comment), and awaiting it unconditionally would
 * hang the BullMQ job that triggered it indefinitely.
 */
export function raceWithTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T | undefined> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(undefined), timeoutMs);
    Promise.resolve(promise).then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      () => {
        clearTimeout(timer);
        resolve(undefined);
      }
    );
  });
}
