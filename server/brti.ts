/**
 * `GET /api/brti/candles?asset=btc&granularity=60&start=…&end=…`: CF Benchmarks' Real-Time Index
 * (BRTI, and its ETH/SOL/XRP siblings), the price Polymarket US's crypto rounds settle on, as
 * candles for the `BRTI:` chart products (src/data/brti.ts).
 *
 * Polymarket US publishes it without a key: GET gateway.polymarket.us/v1/asset-prices/history
 * (docs.polymarket.us/api-reference/asset-prices/overview), one price a second, buckets of
 * 1s/5s/15s/1m/5m/15m/1h/1d, at most 3600 candles a read. Read here rather than in the browser
 * so every chart and tab shares one cache, and the page needs no cross-origin access.
 */
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Plugin } from 'vite'

const GATEWAY = 'https://gateway.polymarket.us/v1/asset-prices/history'
/** Coins with a reference index on Polymarket US (DOGE and others answer 404). */
export const BRTI_ASSETS = ['btc', 'eth', 'sol', 'xrp'] as const
/** The gateway's candle widths, in seconds, and their names. */
const BUCKETS: [number, string][] = [
  [1, '1S'],
  [5, '5S'],
  [15, '15S'],
  [60, '1M'],
  [300, '5M'],
  [900, '15M'],
  [3600, '1H'],
  [86400, '1D'],
]
const MAX_CANDLES = 3600
/** Candles asked for at most per read, as Coinbase answers. */
export const BRTI_PAGE = 300
/** The same read within this long is answered from memory (every chart polls the live second). */
const CACHE_MS = 700

export interface BrtiCandle {
  time: number
  open: number
  high: number
  low: number
  close: number
  /** An index has no volume. */
  volume: 0
}

export interface BrtiCandlesReply {
  asset: string
  candles: BrtiCandle[]
}

/** The widest gateway bucket that divides `granularity` evenly. */
export function bucketFor(granularity: number): [number, string] {
  let best = BUCKETS[0]
  for (const b of BUCKETS) if (b[0] <= granularity && granularity % b[0] === 0) best = b
  return best
}

interface RawCandle {
  timestamp?: unknown
  open?: unknown
  high?: unknown
  low?: unknown
  close?: unknown
  tickCount?: unknown
}

/**
 * The gateway's candles folded into `granularity`-second candles opening in [start, end].
 * Gap-filled buckets (`tickCount: 0`, the last price carried forward) are left out.
 */
export function foldCandles(raw: RawCandle[], granularity: number, start: number, end: number): BrtiCandle[] {
  const out: BrtiCandle[] = []
  for (const r of raw) {
    const t = Number(r.timestamp)
    const [o, h, l, c] = [r.open, r.high, r.low, r.close].map(Number)
    if (!Number.isFinite(t) || !(Number(r.tickCount) > 0) || ![o, h, l, c].every((v) => Number.isFinite(v) && v > 0)) continue
    const time = Math.floor(t / granularity) * granularity
    if (time < start || time > end) continue
    const last = out[out.length - 1]
    if (last && last.time === time) {
      if (h > last.high) last.high = h
      if (l < last.low) last.low = l
      last.close = c
    } else if (!last || time > last.time) out.push({ time, open: o, high: h, low: l, close: c, volume: 0 })
  }
  return out
}

export class BrtiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message)
  }
}

type Fetcher = (url: string, init?: RequestInit) => Promise<Response>

export class BrtiSource {
  private cache = new Map<string, { at: number; value: Promise<BrtiCandlesReply> }>()
  private fetcher: Fetcher
  private now: () => number

  constructor(fetcher: Fetcher = fetch, now: () => number = Date.now) {
    this.fetcher = fetcher
    this.now = now
  }

  candles(asset: string, granularity: number, start: number, end: number): Promise<BrtiCandlesReply> {
    if (!(BRTI_ASSETS as readonly string[]).includes(asset)) throw new BrtiError(404, `No reference index for ${asset}.`)
    if (!(granularity >= 1) || !Number.isInteger(granularity)) throw new BrtiError(400, 'granularity must be whole seconds.')
    if (!(start > 0) || !(end >= start)) throw new BrtiError(400, 'start and end must be unix seconds, start first.')
    // A page at most, the newest of the range, as Coinbase answers.
    const from = Math.max(start, end - (BRTI_PAGE - 1) * granularity)
    const key = `${asset}|${granularity}|${from}|${end}`
    const now = this.now()
    const hit = this.cache.get(key)
    if (hit && now - hit.at < CACHE_MS) return hit.value
    const value = this.read(asset, granularity, from, end)
    this.cache.set(key, { at: now, value })
    value.catch(() => this.cache.delete(key))
    for (const [k, v] of this.cache) if (now - v.at >= CACHE_MS) this.cache.delete(k)
    return value
  }

  private async read(asset: string, granularity: number, from: number, end: number): Promise<BrtiCandlesReply> {
    const [width, name] = bucketFor(granularity)
    // Through the end of the last candle, within the gateway's 3600 a read.
    const to = Math.min(end + granularity - 1, from + MAX_CANDLES * width - 1)
    const params = new URLSearchParams({ assets: `crypto:${asset}`, from: String(from), to: String(to), bucket: `ASSET_PRICE_BUCKET_${name}` })
    let res: Response | null = null
    for (let attempt = 0; attempt < 3; attempt++) {
      res = await this.fetcher(`${GATEWAY}?${params}`, { signal: AbortSignal.timeout(8000), headers: { Accept: 'application/json' } })
      if (res.status !== 429 && res.status < 500) break
      // Polymarket US asks for at least a second's pause after a 429.
      await new Promise((r) => setTimeout(r, 1000 * 2 ** attempt))
    }
    if (!res || !res.ok) throw new BrtiError(502, `Polymarket US answered ${res?.status ?? 'nothing'} for ${asset} prices.`)
    const body = (await res.json()) as { series?: { asset?: { symbol?: unknown }; candles?: RawCandle[] }[] }
    const series = body.series?.find((s) => s.asset?.symbol === asset)
    return { asset, candles: foldCandles(series?.candles ?? [], granularity, from, end) }
  }
}

export function createBrtiApi(source = new BrtiSource()) {
  return async (req: IncomingMessage, res: ServerResponse): Promise<boolean> => {
    const url = new URL(req.url ?? '/', 'http://localhost')
    if (url.pathname !== '/api/brti/candles') return false
    res.setHeader('Content-Type', 'application/json')
    res.setHeader('Cache-Control', 'no-store')
    try {
      if (req.method !== 'GET') throw new BrtiError(405, 'GET only.')
      const q = url.searchParams
      const reply = await source.candles((q.get('asset') ?? '').toLowerCase(), Number(q.get('granularity')), Number(q.get('start')), Number(q.get('end')))
      res.end(JSON.stringify(reply))
    } catch (error) {
      res.statusCode = error instanceof BrtiError ? error.status : 502
      res.end(JSON.stringify({ message: error instanceof Error ? error.message : String(error) }))
    }
    return true
  }
}

export function brtiPlugin(): Plugin {
  let api: ReturnType<typeof createBrtiApi> | null = null
  const use = (req: IncomingMessage, res: ServerResponse, next: () => void) => {
    if (!req.url?.startsWith('/api/brti/')) return next()
    api ??= createBrtiApi()
    api(req, res).then((handled) => handled || next(), next)
  }
  return {
    name: 'cryptoanal-brti',
    configureServer(server) {
      server.middlewares.use(use)
    },
    configurePreviewServer(server) {
      server.middlewares.use(use)
    },
  }
}
