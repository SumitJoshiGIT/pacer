/**
 * Resolves to the promise's value, or `undefined` once `timeoutMs` elapses
 * — never rejects, never hangs forever. Needed for SynthesizeOutcome's
 * `usage` promise specifically: it never resolves when a stream is
 * abandoned mid-way (a real, expected case — see shared.ts's own doc
 * comment), and awaiting it unconditionally would hang the request that
 * triggered it indefinitely.
 */
export function raceWithTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T | undefined> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(undefined), timeoutMs);
    // Promise.resolve(promise) rather than calling .then() on the argument
    // directly — a caller passing something other than a real Promise
    // (undefined, in a loosely-typed test double) would otherwise throw
    // synchronously inside this executor before the timer above is ever
    // cleared, leaking it for the full timeoutMs regardless of the throw.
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
