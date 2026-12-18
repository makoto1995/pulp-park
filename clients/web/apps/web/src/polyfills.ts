/**
 * Runtime compatibility polyfills for older Android System WebView (Chrome 88–115).
 * Must be imported first in main.tsx before any module that uses AbortSignal.any/timeout, etc.
 */

function makeAbortError(name: 'AbortError' | 'TimeoutError', message: string): Error {
  if (typeof DOMException === 'function') {
    try {
      return new DOMException(message, name);
    } catch {
      /* fallback below */
    }
  }
  const err = new Error(message);
  err.name = name;
  return err;
}

if (typeof AbortSignal !== 'undefined') {
  const proto = AbortSignal.prototype as AbortSignal & { throwIfAborted?: () => void };
  if (typeof proto.throwIfAborted !== 'function') {
    Object.defineProperty(proto, 'throwIfAborted', {
      configurable: true,
      writable: true,
      value: function throwIfAborted(this: AbortSignal) {
        if (this.aborted) {
          throw (this as AbortSignal & { reason?: unknown }).reason ??
            makeAbortError('AbortError', 'This operation was aborted.');
        }
      },
    });
  }

  const ctor = AbortSignal as typeof AbortSignal & {
    timeout?: (ms: number) => AbortSignal;
    any?: (signals: Iterable<AbortSignal>) => AbortSignal;
  };

  if (typeof ctor.timeout !== 'function') {
    Object.defineProperty(ctor, 'timeout', {
      configurable: true,
      writable: true,
      value: function timeout(ms: number): AbortSignal {
        const controller = new AbortController();
        const delay = Number.isFinite(ms) ? Math.max(0, ms) : 0;
        globalThis.setTimeout(() => {
          const reason = makeAbortError('TimeoutError', 'The operation timed out.');
          try {
            (controller as AbortController & { abort: (r?: unknown) => void }).abort(reason);
          } catch {
            controller.abort();
          }
        }, delay);
        return controller.signal;
      },
    });
  }

  if (typeof ctor.any !== 'function') {
    Object.defineProperty(ctor, 'any', {
      configurable: true,
      writable: true,
      value: function any(signals: Iterable<AbortSignal>): AbortSignal {
        const list = Array.from(signals);
        const controller = new AbortController();
        const abortWith = (reason: unknown) => {
          try {
            (controller as AbortController & { abort: (r?: unknown) => void }).abort(reason);
          } catch {
            controller.abort();
          }
        };
        for (const sig of list) {
          if (sig?.aborted) {
            abortWith((sig as AbortSignal & { reason?: unknown }).reason ?? makeAbortError('AbortError', 'Signal aborted.'));
            return controller.signal;
          }
        }
        const listeners: Array<[AbortSignal, () => void]> = [];
        const cleanup = () => {
          for (const [sig, fn] of listeners) {
            sig.removeEventListener('abort', fn);
          }
          listeners.length = 0;
        };
        for (const sig of list) {
          if (!sig) continue;
          const onAbort = () => {
            cleanup();
            abortWith((sig as AbortSignal & { reason?: unknown }).reason ?? makeAbortError('AbortError', 'Signal aborted.'));
          };
          listeners.push([sig, onAbort]);
          sig.addEventListener('abort', onAbort, { once: true });
        }
        return controller.signal;
      },
    });
  }
}

if (typeof Object.hasOwn !== 'function') {
  Object.defineProperty(Object, 'hasOwn', {
    configurable: true,
    writable: true,
    value: (obj: object, prop: PropertyKey) => Object.prototype.hasOwnProperty.call(obj, prop),
  });
}

if (typeof Array.prototype.at !== 'function') {
  Object.defineProperty(Array.prototype, 'at', {
    configurable: true,
    writable: true,
    value: function at<T>(this: T[], index: number): T | undefined {
      const len = this.length;
      const n = Math.trunc(index) || 0;
      const k = n < 0 ? len + n : n;
      return k >= 0 && k < len ? this[k] : undefined;
    },
  });
}

if (typeof Array.prototype.findLastIndex !== 'function') {
  Object.defineProperty(Array.prototype, 'findLastIndex', {
    configurable: true,
    writable: true,
    value: function findLastIndex<T>(
      this: T[],
      predicate: (value: T, index: number, array: T[]) => unknown,
      thisArg?: unknown,
    ): number {
      for (let i = this.length - 1; i >= 0; i--) {
        if (predicate.call(thisArg, this[i]!, i, this)) return i;
      }
      return -1;
    },
  });
}

if (typeof Array.prototype.findLast !== 'function') {
  Object.defineProperty(Array.prototype, 'findLast', {
    configurable: true,
    writable: true,
    value: function findLast<T>(
      this: T[],
      predicate: (value: T, index: number, array: T[]) => unknown,
      thisArg?: unknown,
    ): T | undefined {
      const idx = this.findLastIndex(predicate, thisArg);
      return idx >= 0 ? this[idx] : undefined;
    },
  });
}

if (typeof globalThis.structuredClone !== 'function') {
  Object.defineProperty(globalThis, 'structuredClone', {
    configurable: true,
    writable: true,
    value: function structuredCloneFallback<T>(value: T): T {
      if (value === null || typeof value !== 'object') return value;
      return JSON.parse(JSON.stringify(value)) as T;
    },
  });
}

/**
 * Creates a request-scoped AbortSignal combining a parent signal and a timeout,
 * with deterministic cleanup so neither timers nor abort listeners leak on older WebViews.
 */
export function createTimeoutSignal(parent: AbortSignal | undefined, timeoutMs: number): {
  signal: AbortSignal;
  cleanup: () => void;
} {
  const controller = new AbortController();
  const abortWith = (reason: unknown) => {
    if (controller.signal.aborted) return;
    try {
      (controller as AbortController & { abort: (r?: unknown) => void }).abort(reason);
    } catch {
      controller.abort();
    }
  };
  if (parent?.aborted) {
    abortWith((parent as AbortSignal & { reason?: unknown }).reason ?? makeAbortError('AbortError', 'Signal aborted.'));
    return { signal: controller.signal, cleanup: () => {} };
  }
  const onParentAbort = () => {
    clearTimeout(timer);
    abortWith((parent as AbortSignal & { reason?: unknown })?.reason ?? makeAbortError('AbortError', 'Signal aborted.'));
  };
  const timer = globalThis.setTimeout(() => {
    parent?.removeEventListener('abort', onParentAbort);
    abortWith(makeAbortError('TimeoutError', 'The operation timed out.'));
  }, Math.max(0, timeoutMs));
  parent?.addEventListener('abort', onParentAbort, { once: true });
  return {
    signal: controller.signal,
    cleanup: () => {
      clearTimeout(timer);
      parent?.removeEventListener('abort', onParentAbort);
    },
  };
}
