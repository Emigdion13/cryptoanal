import { describe, expect, it } from 'vitest'
import { nextServerState, SERVER_MISSES } from './connection'

describe('nextServerState', () => {
  it('waits for misses in a row before calling the server lost', () => {
    expect(nextServerState('ok', false, 1)).toBe('ok')
    expect(nextServerState('ok', false, SERVER_MISSES)).toBe('lost')
  })

  it('says the server is back once it answers after being lost', () => {
    expect(nextServerState('lost', true, 0)).toBe('back')
    expect(nextServerState('back', true, 0)).toBe('back')
    expect(nextServerState('ok', true, 0)).toBe('ok')
  })

  it('goes from back to lost if it drops again', () => {
    expect(nextServerState('back', false, SERVER_MISSES)).toBe('lost')
  })
})
