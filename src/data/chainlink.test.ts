import { afterEach, describe, expect, it, vi } from 'vitest'
import { ChainlinkCache } from './cache'
import { chainlinkFeed, chainlinkProduct, rtdsSymbol, underlying } from './chainlink'
import { productFromId } from './coinbase'

describe('Chainlink products', () => {
  it('name the coin and its socket symbol', () => {
    expect(underlying('CL:BTC-USD')).toBe('BTC-USD')
    expect(underlying('BTC-USD')).toBe('BTC-USD')
    expect(rtdsSymbol('CL:ETH-USD')).toBe('eth/usd')
    expect(chainlinkProduct('CL:BTC-USD')).toEqual({ id: 'CL:BTC-USD', base: 'BTC', quote: 'USD', ticker: 'BTCUSD.CL', precision: 2 })
    expect(productFromId('CL:SOL-USD').base).toBe('SOL')
  })
})

describe('chainlinkFeed', () => {
  it('passes each price on once, newest only', () => {
    // No socket in tests: listeners are added straight to the feed's map through subscribe's bookkeeping.
    const seen: number[] = []
    const feed = chainlinkFeed as unknown as { listeners: Map<string, Set<(p: { ms: number }) => void>>; dispatch: (t: string) => void }
    feed.listeners.set('btc/usd', new Set([(p) => seen.push(p.ms)]))
    const up = (ms: number) => JSON.stringify({ topic: 'crypto_prices_chainlink', type: 'update', payload: { symbol: 'btc/usd', timestamp: ms, value: 1 } })
    feed.dispatch(JSON.stringify({ topic: 'crypto_prices', type: 'subscribe', payload: { symbol: 'btc/usd', data: [{ timestamp: 1000, value: 1 }, { timestamp: 2000, value: 1 }] } }))
    feed.dispatch(up(2000))
    feed.dispatch(up(3000))
    feed.dispatch(JSON.stringify({ topic: 'crypto_prices', type: 'subscribe', payload: { symbol: 'btc/usd', data: [{ timestamp: 2000, value: 1 }, { timestamp: 3000, value: 1 }, { timestamp: 4000, value: 1 }] } }))
    feed.dispatch(up(1_000_000).replace('btc/usd', 'eth/usd'))
    expect(seen).toEqual([1000, 2000, 3000, 4000])
    feed.listeners.delete('btc/usd')
  })
})

describe('chainlinkFeed socket', () => {
  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  class FakeSocket {
    static OPEN = 1
    static all: FakeSocket[] = []
    readyState = 0
    sent: string[] = []
    onopen: (() => void) | null = null
    onmessage: ((e: { data: string }) => void) | null = null
    onclose: (() => void) | null = null
    onerror: (() => void) | null = null
    constructor(public url: string) {
      FakeSocket.all.push(this)
    }
    send(text: string) {
      this.sent.push(text)
    }
    open() {
      this.readyState = 1
      this.onopen?.()
    }
    say(text: string) {
      this.onmessage?.({ data: text })
    }
    close() {
      if (this.readyState === 3) return
      this.readyState = 3
      this.onclose?.()
    }
  }
  const price = (ms: number) => JSON.stringify({ topic: 'crypto_prices_chainlink', type: 'update', payload: { symbol: 'btc/usd', timestamp: ms, value: 1 } })
  const refusal = JSON.stringify({ body: { message: 'Price topics moved to PolyBolt' }, statusCode: 400 })

  it("backs off on Polymarket's refusal, says why, and only catches charts up once prices come back", () => {
    vi.useFakeTimers()
    vi.stubGlobal('WebSocket', FakeSocket)
    FakeSocket.all = []
    const caughtUp: number[] = []
    const offReconnect = chainlinkFeed.onReconnect(() => caughtUp.push(Date.now()))
    const off = chainlinkFeed.subscribe('CL:BTC-USD', () => {})
    const first = FakeSocket.all[0]
    first.open()
    first.say(price(Date.now()))
    expect(chainlinkFeed.problem()).toBeNull()

    // The socket drops, the next one is refused: no fast retry, no chart catch-up, a reason.
    first.close()
    vi.advanceTimersByTime(1000)
    const second = FakeSocket.all[1]
    second.open()
    second.say(refusal)
    expect(second.readyState).toBe(3)
    expect(chainlinkFeed.problem()).toMatch(/PolyBolt/)
    expect(caughtUp).toEqual([])
    vi.advanceTimersByTime(60_000)
    expect(FakeSocket.all).toHaveLength(2)

    // Ten minutes on it asks again; a socket that opens but stays silent still catches nothing up.
    vi.advanceTimersByTime(10 * 60_000)
    const third = FakeSocket.all[2]
    third.open()
    expect(caughtUp).toEqual([])
    third.say(price(Date.now()))
    expect(caughtUp).toHaveLength(1)
    expect(chainlinkFeed.problem()).toBeNull()

    off()
    offReconnect()
  })
})

describe('ChainlinkCache', () => {
  afterEach(() => vi.unstubAllGlobals())

  /** A recording of one price a minute from `earliest` to `now`, with a hole. */
  function serve(earliest: number, hole: [number, number]) {
    const calls: string[] = []
    vi.stubGlobal('fetch', async (url: string) => {
      calls.push(url)
      const q = new URL(url, 'http://x').searchParams
      const g = Number(q.get('granularity'))
      const start = Number(q.get('start'))
      const end = Number(q.get('end'))
      const candles = []
      for (let t = Math.ceil(Math.max(start, earliest) / g) * g; t <= end; t += g)
        if (t < hole[0] || t >= hole[1]) candles.push({ time: t, open: 1, high: 1, low: 1, close: 1, volume: 1 })
      return new Response(JSON.stringify({ symbol: 'btc/usd', candles, earliest, lastTick: end * 1000, connected: true }))
    })
    return calls
  }

  it('pages back over holes and stops where the recording starts', async () => {
    const now = Math.floor(Date.now() / 1000 / 60) * 60
    const earliest = now - 2000 * 60
    serve(earliest, [now - 599 * 60, now - 299 * 60])
    const cache = new ChainlinkCache('CL:BTC-USD', 60)
    await cache.loadLatest()
    expect(cache.candles).toHaveLength(300)
    expect(cache.exhausted).toBe(false)
    // The next page lies wholly in the hole: still more history behind it.
    await cache.loadOlder(1)
    expect(cache.candles).toHaveLength(300)
    expect(cache.exhausted).toBe(false)
    await cache.ensureFrom(earliest - 3600)
    expect(cache.exhausted).toBe(true)
    expect(cache.oldest).toBe(earliest)
    expect(cache.candles).toHaveLength(2001 - 300)
  })

  it('skips live prices the page already holds', async () => {
    const now = Math.floor(Date.now() / 1000 / 60) * 60
    serve(now - 3600, [0, 0])
    const cache = new ChainlinkCache('CL:BTC-USD', 60)
    await cache.loadLatest()
    const last = cache.candles.at(-1)!
    expect(cache.applyTrade(2, 1, now + 1, now * 1000)).toBe(true)
    expect(last.close).toBe(1)
    expect(cache.applyTrade(2, 1, now + 1, now * 1000 + 1000)).toBe(true)
    expect(last.close).toBe(2)
  })
})
