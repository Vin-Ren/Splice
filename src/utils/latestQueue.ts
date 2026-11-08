/** One in-flight update plus one replaceable latest update. */
export function createLatestQueue<T>(send: (value: T) => void) {
  let inFlight = false;
  let hasPending = false;
  let pending!: T;
  return {
    push(value: T) {
      if (inFlight) {
        pending = value;
        hasPending = true;
        return;
      }
      inFlight = true;
      send(value);
    },
    acknowledge() {
      if (!inFlight) return;
      if (hasPending) {
        const value = pending;
        hasPending = false;
        send(value);
      } else inFlight = false;
    },
    reset() {
      inFlight = false;
      hasPending = false;
    },
    get busy() {
      return inFlight || hasPending;
    }
  };
}
