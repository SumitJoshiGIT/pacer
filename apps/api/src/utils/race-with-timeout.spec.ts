import { raceWithTimeout } from './race-with-timeout';

describe('raceWithTimeout', () => {
  it('resolves to the promise value when it settles before the timeout', async () => {
    await expect(raceWithTimeout(Promise.resolve('value'), 1000)).resolves.toBe('value');
  });

  it('resolves to undefined when the promise rejects', async () => {
    await expect(raceWithTimeout(Promise.reject(new Error('boom')), 1000)).resolves.toBeUndefined();
  });

  it('resolves to undefined once the timeout elapses, without ever settling the underlying promise', async () => {
    jest.useFakeTimers();
    try {
      const pending = raceWithTimeout(new Promise(() => {}), 5000);
      await jest.advanceTimersByTimeAsync(5000);
      await expect(pending).resolves.toBeUndefined();
    } finally {
      jest.useRealTimers();
    }
  });

  it('does not leak its timer when given a non-Promise value (defensive, matches loosely-typed callers)', async () => {
    jest.useFakeTimers();
    try {
      // @ts-expect-error deliberately passing a non-Promise to exercise the defensive Promise.resolve() wrap
      const result = await raceWithTimeout(undefined, 5000);
      expect(result).toBeUndefined();
      // If the timer had leaked (not cleared), there would still be a
      // pending timer here — assert none remain.
      expect(jest.getTimerCount()).toBe(0);
    } finally {
      jest.useRealTimers();
    }
  });
});
