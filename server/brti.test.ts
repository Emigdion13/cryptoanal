import { describe, expect, it } from 'vitest'
import { BrtiSource, bucketFor, createBrtiApi, foldCandles } from './brti'

const raw = (timestamp: number, close: number, tickCount = 1) => ({
  timestamp,
  open: String(close),
  high: String(close + 1),
  low: String(close - 1),
  close: String(close),
  tickCount,
})

describe('bucketFor', () => {
  it('takes the widest gateway bucket that divides the granularity', () => {
    expect(bucketFor(1)).toEqual([1, '1S'])
    expect(bucketFor(60)).toEqual([60, '1M'])
    expect(bucketFor(21600)).toEqual([3600, '1H'])
    expect(bucketFor(86400)).toEqual([86400, '1D'])
    expect(bucketFor(120)).toEqual([60, '1M'])
  })
})

describe('foldCandles', () => {
  it('folds narrower buckets into the asked width and drops gap-filled ones', () => {
    const out = foldCandles([raw(3600, 10), raw(7200, 12), raw(10800, 11, 0), raw(21600, 20)], 21600, 0, 21600)
    expect(out).toEqual([
      { time: 0, open: 10, high: 13, low: 9, close: 12, volume: 0 },
      { time: 21600, open: 20, high: 21, low: 19, close: 20, volume: 0 },
    ])
  })

  it('keeps only candles opening in the range', () => {
    expect(foldCandles([raw(59, 1), raw(60, 2), raw(120, 3)], 60, 60, 60).map((c) => c.time)).toEqual([60])
  })
})

describe('BrtiSource', () => {
  function gateway(status = 200) {
    const calls: string[] = []
    const fetcher = async (url: string) => {
      calls.push(url)
      const q = new URL(url).searchParams
      const from = Number(q.get('from'))
      const body = { series: [{ asset: { symbol: q.get('assets')!.split(':')[1] }, candles: [raw(from, 100), raw(from + 1, 101)] }] }
      return new Response(JSON.stringify(body), { status })
    }
    return { calls, fetcher }
  }

  it('asks the gateway for a page at most and shares a read made within the second', async () => {
    const { calls, fetcher } = gateway()
    let now = 1_000_000
    const source = new BrtiSource(fetcher, () => now)
    const reply = await source.candles('btc', 1, 1000, 2000)
    expect(reply.candles.map((c) => c.close)).toEqual([100, 101])
    const q = new URL(calls[0]).searchParams
    expect(q.get('assets')).toBe('crypto:btc')
    expect(q.get('bucket')).toBe('ASSET_PRICE_BUCKET_1S')
    expect(Number(q.get('from'))).toBe(2000 - 299)
    await source.candles('btc', 1, 1000, 2000)
    expect(calls).toHaveLength(1)
    now += 1000
    await source.candles('btc', 1, 1000, 2000)
    expect(calls).toHaveLength(2)
  })

  it('refuses coins without an index', () => {
    const source = new BrtiSource(gateway().fetcher)
    expect(() => source.candles('doge', 60, 1, 2)).toThrow(/doge/)
  })

  it('serves /api/brti/candles', async () => {
    const api = createBrtiApi(new BrtiSource(gateway().fetcher))
    const res = { statusCode: 200, headers: {} as Record<string, string>, body: '', setHeader(k: string, v: string) { this.headers[k] = v }, end(b: string) { this.body = b } }
    const handled = await api({ url: '/api/brti/candles?asset=BTC&granularity=60&start=600&end=600', method: 'GET' } as never, res as never)
    expect(handled).toBe(true)
    expect(res.statusCode).toBe(200)
    expect(JSON.parse(res.body).candles).toHaveLength(1)
    expect(await api({ url: '/api/other', method: 'GET' } as never, res as never)).toBe(false)
  })
})
