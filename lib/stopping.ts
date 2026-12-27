let stopping = false;

/** The worker is about to stop: long jobs end after the piece in hand and leave the rest for the next worker. */
export function setStopping(on = true): void {
  stopping = on;
}

export const isStopping = () => stopping;
