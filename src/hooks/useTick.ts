import { useEffect, useState } from 'react'

/** The current time, updated once per ms: for "in 5 min", "yesterday at 10:00". */
export function useTick(ms = 30_000) {
  const [now, setNow] = useState(Date.now())
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), ms)
    return () => clearInterval(t)
  }, [ms])
  return now
}
