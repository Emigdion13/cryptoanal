import { describe, expect, it } from 'vitest'
import { brtiAsset, brtiFeed, brtiProduct, isBrti } from './brti'
import { underlying } from './chainlink'
import { productFromId } from './coinbase'

describe('BRTI products', () => {
  it('name the coin, its index and its Coinbase product', () => {
    expect(isBrti('BRTI:BTC-USD')).toBe(true)
    expect(isBrti('BTC-USD')).toBe(false)
    expect(brtiAsset('BRTI:ETH-USD')).toBe('eth')
    expect(brtiProduct('BRTI:XRP-USD')).toEqual({ id: 'BRTI:XRP-USD', base: 'XRP', quote: 'USD', ticker: 'XRPUSD.BRTI', precision: 5 })
    expect(productFromId('BRTI:SOL-USD').ticker).toBe('SOLUSD.BRTI')
    expect(underlying('BRTI:BTC-USD')).toBe('BTC-USD')
    expect(underlying('CL:BTC-USD')).toBe('BTC-USD')
  })
})

describe('brtiFeed', () => {
  it('passes each second on once, and asks for a reload after a long gap', () => {
    const seen: number[] = []
    const feed = brtiFeed as unknown as {
      listeners: Map<string, Set<(p: { time: number; price: number }) => void>>
      deliver: (product: string, candles: { time: number; close: number }[], now: number) => boolean
      last: Map<string, number>
    }
    feed.listeners.set('BRTI:BTC-USD', new Set([(p) => seen.push(p.time)]))
    const c = (time: number) => ({ time, close: 1 })
    expect(feed.deliver('BRTI:BTC-USD', [c(10), c(11)], 11)).toBe(false)
    expect(feed.deliver('BRTI:BTC-USD', [c(10), c(11), c(12)], 12)).toBe(false)
    expect(seen).toEqual([10, 11, 12])
    // A tab that slept: the gap is reported so the charts reload.
    expect(feed.deliver('BRTI:BTC-USD', [c(500)], 500)).toBe(true)
    feed.listeners.delete('BRTI:BTC-USD')
    feed.last.delete('BRTI:BTC-USD')
  })
})
