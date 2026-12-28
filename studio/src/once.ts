/**
 * One answer of the GUI's server asks for the same file many times over (every part of a page reads the run's state).
 * While such an answer is put together, each of these reads happens once. Nothing is remembered from one request to the next.
 */
let seen: Map<string, unknown> | null = null;

/** Remembers only while `work` runs, not in what it still waits for afterwards. What it reads must not be changed. */
export function readingOnce<T>(work: () => T): T {
  const before = seen;
  seen = new Map();
  try { return work(); } finally { seen = before; }
}

export function once<R>(what: string, read: () => R): R {
  if (!seen) return read();
  if (!seen.has(what)) seen.set(what, read());
  return seen.get(what) as R;
}
