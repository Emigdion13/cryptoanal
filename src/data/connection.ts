import { useEffect, useState } from 'react'
import { chainlinkFeed } from './chainlink'
import { feed } from './socket'

/**
 * Whether the page is still being fed: the CryptoAnal server (`npm run preview` / `npm run dev`)
 * that answers every `/api/...` call, and Coinbase's price socket. Without either the page keeps
 * showing its last values, which looks like a frozen app; this lets it say so instead.
 */
export type ServerState = 'ok' | 'lost' | 'back'

/** Misses in a row before the server counts as lost (one slow answer is not a dead server). */
export const SERVER_MISSES = 2
export const SERVER_POLL_MS = 5_000
const SERVER_POLL_HIDDEN_MS = 15_000
const SERVER_TIMEOUT_MS = 4_000
/** The socket's own watchdog replaces a silent socket after 30s; past this, reconnecting is failing. */
export const FEED_SILENT_MS = 45_000

export function nextServerState(prev: ServerState, answered: boolean, misses: number): ServerState {
  if (!answered) return misses >= SERVER_MISSES ? 'lost' : prev
  return prev === 'lost' ? 'back' : prev
}

async function serverAnswers(): Promise<boolean> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), SERVER_TIMEOUT_MS)
  try {
    const res = await fetch('/', { method: 'HEAD', cache: 'no-store', signal: controller.signal })
    return res.ok
  } catch {
    return false
  } finally {
    clearTimeout(timer)
  }
}

/** The server's state, checked every few seconds; `dismiss` clears the "back" notice. */
export function useServerState(): { state: ServerState; dismiss: () => void } {
  const [state, setState] = useState<ServerState>('ok')
  useEffect(() => {
    let misses = 0
    let stopped = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const check = async () => {
      const answered = await serverAnswers()
      if (stopped) return
      misses = answered ? 0 : misses + 1
      setState((prev) => nextServerState(prev, answered, misses))
      timer = setTimeout(check, document.hidden ? SERVER_POLL_HIDDEN_MS : SERVER_POLL_MS)
    }
    timer = setTimeout(check, SERVER_POLL_MS)
    return () => {
      stopped = true
      clearTimeout(timer)
    }
  }, [])
  return { state, dismiss: () => setState('ok') }
}

/** True while Coinbase's price socket has said nothing for `FEED_SILENT_MS`. */
export function useFeedSilent(): boolean {
  const [silent, setSilent] = useState(false)
  useEffect(() => {
    const t = setInterval(() => setSilent(feed.silentFor(Date.now()) > FEED_SILENT_MS), 5_000)
    return () => clearInterval(t)
  }, [])
  return silent
}

/** Why the Chainlink charts aren't live (Polymarket refusing the feed), or null. */
export function useChainlinkProblem(): string | null {
  const [problem, setProblem] = useState<string | null>(null)
  useEffect(() => {
    const t = setInterval(() => setProblem(chainlinkFeed.problem()), 3_000)
    return () => clearInterval(t)
  }, [])
  return problem
}
