/** A signal that aborts with another one, or after a time. Older browsers have no AbortSignal.any. */
export function withTimeout(signal: AbortSignal, milliseconds: number): AbortSignal {
  const both = new AbortController()
  const stop = () => both.abort()
  if (signal.aborted) stop()
  signal.addEventListener('abort', stop, { once: true })
  setTimeout(stop, milliseconds)
  return both.signal
}
