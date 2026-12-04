// File: src/web/latest-loader.ts
// Coordinates repeated background reloads (polling, SSE events, post-mutation
// refreshes) so that:
//  - only the newest load for the current key may apply its results; an older
//    response that arrives late is discarded instead of overwriting newer state;
//  - overlapping requests for the same key are coalesced: while one load is in
//    flight, further requests schedule exactly one follow-up run, so a change
//    made during the load is still picked up without stacking requests;
//  - a request for a different key (project switch) supersedes the old one
//    immediately rather than waiting behind it.

export interface LoadContext {
  /** False once a newer load has started or the loader was invalidated. */
  isCurrent(): boolean;
  /** Ask for one more run after this one finishes (e.g. after a recoverable miss). */
  requestFollowUp(): void;
}

export interface LatestLoader<K> {
  request(key: K): Promise<void>;
  /** True while a load is running; its results may still overwrite state. */
  isBusy(): boolean;
  /** Discard any in-flight load and pending follow-up (e.g. on unmount). */
  invalidate(): void;
}

export function createLatestLoader<K>(
  run: (key: K, context: LoadContext) => Promise<void>,
  onError: (error: unknown) => void = (error) => console.error('Background load failed:', error),
): LatestLoader<K> {
  let generation = 0;
  let inFlight: { key: K; generation: number; promise: Promise<void> } | null = null;
  let followUp = false;

  const start = (key: K): Promise<void> => {
    const myGeneration = ++generation;
    followUp = false;
    const context: LoadContext = {
      isCurrent: () => myGeneration === generation,
      requestFollowUp: () => {
        if (myGeneration === generation) followUp = true;
      },
    };
    const entry = { key, generation: myGeneration, promise: Promise.resolve() };
    inFlight = entry;
    entry.promise = Promise.resolve()
      .then(() => run(key, context))
      .catch(onError)
      .finally(() => {
        if (inFlight === entry) inFlight = null;
        if (myGeneration === generation && followUp) {
          followUp = false;
          void start(key);
        }
      });
    return entry.promise;
  };

  return {
    request(key: K) {
      if (inFlight && Object.is(inFlight.key, key) && inFlight.generation === generation) {
        followUp = true;
        return inFlight.promise;
      }
      return start(key);
    },
    isBusy() {
      return inFlight !== null;
    },
    invalidate() {
      generation += 1;
      inFlight = null;
      followUp = false;
    },
  };
}
