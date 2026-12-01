import { useEffect, useState } from 'react'
import { BRTI_PRODUCTS, brtiProduct, isBrti } from './brti'
import { CHAINLINK_PRODUCTS, chainlinkProduct, isChainlink } from './chainlink'
import { FALLBACK_NAMES, fetchCurrencyNames, fetchProducts, productFromId } from './coinbase'
import type { Product } from './types'

export interface Catalog {
  products: Product[]
  byId: Map<string, Product>
  names: Record<string, string>
}

let cached: Promise<Catalog> | null = null

function loadCatalog(): Promise<Catalog> {
  cached ??= Promise.all([fetchProducts(), fetchCurrencyNames().catch(() => FALLBACK_NAMES)]).then(
    ([coinbase, names]) => {
      // Settlement prices first, so searching BTC finds them with Coinbase's: CF Benchmarks' index
      // (Polymarket US, Kalshi), then Chainlink (polymarket.com).
      const products = [...BRTI_PRODUCTS.map(brtiProduct), ...CHAINLINK_PRODUCTS.map(chainlinkProduct), ...coinbase]
      return { products, byId: new Map(products.map((p) => [p.id, p])), names }
    },
  )
  cached.catch(() => (cached = null))
  return cached
}

const EMPTY: Catalog = { products: [], byId: new Map(), names: FALLBACK_NAMES }

/** Every tradable Coinbase product, with currency names. Empty until it loads. */
export function useCatalog(): Catalog {
  const [catalog, setCatalog] = useState<Catalog>(EMPTY)
  useEffect(() => {
    let alive = true
    loadCatalog()
      .then((c) => alive && setCatalog(c))
      .catch(() => {})
    return () => {
      alive = false
    }
  }, [])
  return catalog
}

export function getProduct(catalog: Catalog, id: string): Product {
  return catalog.byId.get(id) ?? productFromId(id)
}

/** "Bitcoin / U.S. Dollar" */
export function describe(catalog: Catalog, p: Product): string {
  const name = `${catalog.names[p.base] ?? p.base} / ${catalog.names[p.quote] ?? p.quote}`
  if (isBrti(p.id)) return `${name} (CF Benchmarks index)`
  return isChainlink(p.id) ? `${name} (Chainlink)` : name
}

/** Where a product's prices come from, for the legend. */
export function sourceOf(p: Product): string {
  if (isBrti(p.id)) return 'CF Benchmarks · Polymarket US'
  return isChainlink(p.id) ? 'Chainlink · Polymarket' : 'Coinbase'
}
