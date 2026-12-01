/**
 * CF Benchmarks' Real-Time Index (BRTI for bitcoin, and its ETH/SOL/XRP siblings) as chart
 * products: `BRTI:BTC-USD` and the like. It is the price Polymarket US's crypto rounds settle on
 * (docs.polymarket.us/faqs/crypto-faqs), published there without a key, one price a second.
 * History and the live second both come through the server (server/brti.ts); the live price is
 * asked for every second, as Polymarket US's docs suggest for a live display.
 */
import type { BrtiCandlesReply } from '../../server/brti'
import type { Candle, Product } from './types'

export const BRTI_PREFIX = 'BRTI:'

/** The coins Polymarket US publishes an index for, in Coinbase's spelling after the prefix. */
export const BRTI_PRODUCTS = ['BRTI:BTC-USD', 'BRTI:ETH-USD', 'BRTI:SOL-USD', 'BRTI:XRP-USD'] as const

const PRECISION: Record<string, number> = { BTC: 2, ETH: 2, SOL: 4, XRP: 5 }

export const isBrti = (id: string) => id.startsWith(BRTI_PREFIX)
/** `BRTI:ETH-USD` → `eth`, the gateway's spelling. */
export const brtiAsset = (id: string) => id.slice(BRTI_PREFIX.length).split('-')[0].toLowerCase()

export function brtiProduct(id: string): Product {
  const [base, quote] = id.slice(BRTI_PREFIX.length).split('-')
  return { id, base, quote, ticker: `${base}${quote}.BRTI`, precision: PRECISION[base] ?? 2 }
}

/** Index candles of `granularity` seconds with their open in [start, end], oldest first. */
export async function fetchBrtiCandles(product: string, granularity: number, start: number, end: number): Promise<Candle[]> {
  const params = new URLSearchParams({ asset: brtiAsset(product), granularity: String(granularity), start: String(start), end: String(end) })
  const res = await fetch(`/api/brti/candles?${params}`, { cache: 'no-store' })
  if (!res.ok) throw new Error(`BRTI history ${res.status}`)
  return ((await res.json()) as BrtiCandlesReply).candles
}

/** One index price as the chart takes it: `ms` doubles as a rising id. */
export interface BrtiPrice {
  product: string
  price: number
  /** Seconds since the epoch. */
  time: number
  ms: number
}

type Listener = (p: BrtiPrice) => void

export const BRTI_POLL_MS = 1000
/** Seconds asked for again on each poll, in case one came late. */
const OVERLAP = 3
/** Further behind than this (a sleeping tab), the charts reload instead of being fed second by second. */
const CATCH_UP_SECONDS = 120
/** Failed polls in a row before the feed counts as down (and catches the charts up when back). */
const DOWN_AFTER = 3

/** Every second, the newest index prices of the coins being charted. */
class BrtiFeed {
  private listeners = new Map<string, Set<Listener>>()
  private reconnectListeners = new Set<() => void>()
  /** The newest second passed on per product. */
  private last = new Map<string, number>()
  private timer: ReturnType<typeof setTimeout> | undefined
  private polling = false
  private misses = 0

  subscribe(product: string, fn: Listener): () => void {
    let set = this.listeners.get(product)
    if (!set) this.listeners.set(product, (set = new Set()))
    set.add(fn)
    this.schedule(0)
    return () => {
      const s = this.listeners.get(product)
      if (!s) return
      s.delete(fn)
      if (s.size) return
      this.listeners.delete(product)
      this.last.delete(product)
      if (!this.listeners.size) {
        clearTimeout(this.timer)
        this.timer = undefined
      }
    }
  }

  /** Called when prices come back after the feed was down or a tab slept, to fill the gap. */
  onReconnect(fn: () => void): () => void {
    this.reconnectListeners.add(fn)
    return () => this.reconnectListeners.delete(fn)
  }

  /** Passes on the prices newer than the last one per product; returns whether the charts need a reload. */
  deliver(product: string, candles: Candle[], nowSec: number): boolean {
    const set = this.listeners.get(product)
    if (!set) return false
    const last = this.last.get(product)
    for (const c of candles) {
      if (c.time <= (this.last.get(product) ?? -Infinity)) continue
      this.last.set(product, c.time)
      const p: BrtiPrice = { product, price: c.close, time: c.time, ms: c.time * 1000 }
      for (const fn of set) fn(p)
    }
    return last !== undefined && nowSec - last > CATCH_UP_SECONDS
  }

  private schedule(wait: number) {
    if (this.timer !== undefined || this.polling || !this.listeners.size) return
    this.timer = setTimeout(() => {
      this.timer = undefined
      void this.poll()
    }, wait)
  }

  private async poll() {
    this.polling = true
    const now = Math.floor(Date.now() / 1000)
    let reload = false
    let failed = false
    await Promise.all(
      [...this.listeners.keys()].map(async (product) => {
        const last = this.last.get(product)
        const from = Math.max(now - CATCH_UP_SECONDS, (last ?? now - OVERLAP) - OVERLAP)
        try {
          const candles = await fetchBrtiCandles(product, 1, from, now)
          if (this.deliver(product, candles, now)) reload = true
        } catch {
          failed = true
        }
      }),
    )
    this.polling = false
    if (failed) this.misses++
    else {
      if (this.misses >= DOWN_AFTER) reload = true
      this.misses = 0
    }
    if (reload) for (const fn of this.reconnectListeners) fn()
    // Back off while the server or Polymarket US is not answering.
    this.schedule(failed ? Math.min(15_000, BRTI_POLL_MS * 2 ** this.misses) : BRTI_POLL_MS)
  }
}

export const brtiFeed = new BrtiFeed()
