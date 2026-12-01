import { describe, expect, it } from 'vitest'
import { parseRtds, rtdsRefusal } from './rtds'

describe('rtdsRefusal', () => {
  it("reads Polymarket's refusal of a moved topic", () => {
    const moved = JSON.stringify({ body: { message: 'Price topics moved to PolyBolt (wss://ws-live-v2.polymarket.com/ws)' }, statusCode: 400 })
    expect(rtdsRefusal(moved + '\n')).toMatch(/moved to PolyBolt/)
    expect(parseRtds(moved)).toEqual([])
  })

  it('leaves prices and keepalives alone', () => {
    expect(rtdsRefusal(JSON.stringify({ topic: 'crypto_prices_chainlink', payload: { symbol: 'btc/usd', timestamp: 1, value: 1 } }))).toBeNull()
    expect(rtdsRefusal('PONG')).toBeNull()
    expect(rtdsRefusal(JSON.stringify({ statusCode: 200 }))).toBeNull()
  })
})
