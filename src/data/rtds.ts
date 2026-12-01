/**
 * Reading Polymarket's Real-Time Data Socket, shared by the dev server's recorder
 * (server/chainlink.ts) and the browser's live feed (src/data/chainlink.ts).
 */

export const RTDS_URL = 'wss://ws-live-data.polymarket.com'

/** One price out of a socket message. */
export interface ChainlinkTick {
  symbol: string
  /** Milliseconds since the epoch. */
  ms: number
  value: number
}

const finite = (v: unknown): number | null => {
  const n = typeof v === 'string' ? Number(v) : v
  return typeof n === 'number' && Number.isFinite(n) ? n : null
}

/**
 * The prices in one socket message: an update carries one, the first message of a subscription a
 * minute of them (under topic `crypto_prices`, oddly). Anything else (PONG, blanks) gives none.
 */
export function parseRtds(text: string): ChainlinkTick[] {
  if (!text || text[0] !== '{') return []
  let msg: { topic?: unknown; payload?: { symbol?: unknown; value?: unknown; timestamp?: unknown; data?: unknown } }
  try {
    msg = JSON.parse(text)
  } catch {
    return []
  }
  const p = msg.payload
  const symbol = typeof p?.symbol === 'string' ? p.symbol.toLowerCase() : null
  if (!p || !symbol || !symbol.includes('/')) return []
  if (Array.isArray(p.data)) {
    const out: ChainlinkTick[] = []
    for (const row of p.data as { timestamp?: unknown; value?: unknown }[]) {
      const ms = finite(row?.timestamp)
      const value = finite(row?.value)
      if (ms !== null && value !== null && value > 0) out.push({ symbol, ms, value })
    }
    return out
  }
  if (msg.topic !== 'crypto_prices_chainlink') return []
  const ms = finite(p.timestamp)
  const value = finite(p.value)
  return ms !== null && value !== null && value > 0 ? [{ symbol, ms, value }] : []
}

/**
 * The socket's refusal, if this message is one: Polymarket answers a subscription it no longer
 * serves with `{"statusCode":400,"body":{"message":"Price topics moved to PolyBolt..."}}`, then
 * says nothing more. Retrying straight away cannot help, so callers back off and say why.
 */
export function rtdsRefusal(text: string): string | null {
  if (!text || text[0] !== '{' || !text.includes('statusCode')) return null
  try {
    const msg = JSON.parse(text) as { statusCode?: unknown; body?: { message?: unknown } }
    if (typeof msg.statusCode !== 'number' || msg.statusCode < 400) return null
    return typeof msg.body?.message === 'string' ? msg.body.message : `refused (${msg.statusCode})`
  } catch {
    return null
  }
}

/** How long to wait before asking again after a refusal. */
export const RTDS_REFUSED_RETRY_MS = 10 * 60_000
