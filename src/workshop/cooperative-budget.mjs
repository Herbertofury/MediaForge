// Cooperative slicing for trusted, synchronous first-party work only.
// A slice cannot interrupt a single expensive mapper call, execute or police
// userscripts, or cap the total storage of the caller's input and result.
function browserYield() {
  const scheduler = globalThis.scheduler;
  if (typeof scheduler?.yield === 'function') return scheduler.yield();
  if (typeof globalThis.MessageChannel === 'function') {
    // One task without nested timer clamping; neither port stays live at idle.
    return new Promise(resolve => {
      const {port1, port2} = new globalThis.MessageChannel();
      port1.onmessage = () => {
        port1.close();
        port2.close();
        resolve();
      };
      port2.postMessage(null);
    });
  }
  // Last resort: one timer when there is another slice, never idle polling.
  return new Promise(resolve => globalThis.setTimeout(resolve, 0));
}

function monotonicNow() {
  return globalThis.performance.now();
}

function checkAbort(signal) {
  if (signal?.aborted) {
    throw signal.reason ?? new DOMException('Workshop work was aborted.', 'AbortError');
  }
}

/**
 * Map a stable array in input order with explicit cooperative yield points.
 * Mapper must be synchronous and side-effect-free, and input must not change
 * during the run. Sparse slots are visited as undefined. Only the completed
 * results are returned; exceptions and cancellation never deliver a subset.
 */
export async function mapCooperatively(items, mapper, {
  signal, maxOperations = 128, maxMilliseconds = 8, yieldTask = browserYield, now = monotonicNow,
} = {}) {
  if (!Array.isArray(items) || typeof mapper !== 'function') {
    throw new TypeError('Workshop batching requires an array and a mapper.');
  }
  if (!Number.isSafeInteger(maxOperations) || maxOperations <= 0 ||
      !Number.isFinite(maxMilliseconds) || maxMilliseconds <= 0) {
    throw new RangeError('Workshop slice budgets must be positive and finite.');
  }
  if (typeof yieldTask !== 'function' || typeof now !== 'function' ||
      (signal !== undefined && (!signal || typeof signal.aborted !== 'boolean'))) {
    throw new TypeError('Invalid Workshop scheduler, clock or cancellation signal.');
  }
  checkAbort(signal);
  const length = items.length;
  const results = new Array(length);
  if (!length) return results;

  function readClock() {
    const time = now();
    if (!Number.isFinite(time)) throw new RangeError('Workshop clock must report finite milliseconds.');
    return time;
  }

  let started = readClock();
  let operations = 0;
  for (let i = 0; i < length; i++) {
    checkAbort(signal);
    const result = mapper(items[i], i);
    if (typeof result?.then === 'function') {
      // Suppress an unhandled rejection from an accidental async mapper;
      // do not wait for its value or commit any results.
      Promise.resolve(result).catch(() => {});
      throw new TypeError('Workshop batching requires a synchronous mapper.');
    }
    results[i] = result;
    checkAbort(signal);
    if (i + 1 < length && (++operations >= maxOperations || readClock() - started >= maxMilliseconds)) {
      await yieldTask();
      checkAbort(signal);
      started = readClock();
      operations = 0;
    }
  }
  return results;
}
