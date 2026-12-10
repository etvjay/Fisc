/* A value that survives the console re-rendering the node a component is mounted in.
 *
 * The console replaces `#screen`'s children when a read lands (chain state, API probe, settlement
 * attempts). A form held only in component state would be reset mid-transaction, and an async
 * submit resolving into an unmounted component would update nothing a reader can see. This store is
 * the page's memory across those remounts, and it notifies whatever instance is mounted now.
 */
export function createStore(initial) {
  let value = initial;
  const listeners = new Set();

  return {
    get: () => value,
    set(patch) {
      value = { ...value, ...patch };
      for (const fn of listeners) fn(value);
    },
    subscribe(fn) {
      listeners.add(fn);
      fn(value);
      return () => listeners.delete(fn);
    },
    reset() {
      value = initial;
      for (const fn of listeners) fn(value);
    },
  };
}
