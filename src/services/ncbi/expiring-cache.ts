/**
 * @fileoverview The in-process cache every service uses: least recently used out first, with an age limit and an optional total weight.
 * @module services/ncbi/expiring-cache
 */

export interface ExpiringCacheOptions<V> {
  maxAgeMs: number;
  maxEntries: number;
  /** Limits the sum of `weigh` over all entries, such as samples or values held. */
  weight?: { max: number; weigh: (value: V) => number };
}

export class ExpiringCache<V> {
  /** Oldest use first: a read moves its entry to the end. */
  readonly #entries = new Map<string, { value: V; expiresAt: number; weight: number }>();
  readonly #options: ExpiringCacheOptions<V>;
  #totalWeight = 0;

  constructor(options: ExpiringCacheOptions<V>) {
    this.#options = options;
  }

  get(key: string): V | undefined {
    const entry = this.#entries.get(key);
    if (!entry) return;
    this.#remove(key);
    if (entry.expiresAt <= Date.now()) return;
    this.#insert(key, entry);
    return entry.value;
  }

  /** Keeps `value`, dropping the least recently used entries past either limit. A value over the weight limit alone is not kept. */
  set(key: string, value: V): void {
    const { maxAgeMs, maxEntries, weight: limit } = this.#options;
    const weight = limit?.weigh(value) ?? 0;
    this.#remove(key);
    if (limit && weight > limit.max) return;
    this.#insert(key, { value, expiresAt: Date.now() + maxAgeMs, weight });
    for (const oldest of this.#entries.keys()) {
      if (this.#entries.size <= maxEntries && this.#totalWeight <= (limit?.max ?? 0)) break;
      this.#remove(oldest);
    }
  }

  #insert(key: string, entry: { value: V; expiresAt: number; weight: number }): void {
    this.#entries.set(key, entry);
    this.#totalWeight += entry.weight;
  }

  #remove(key: string): void {
    const entry = this.#entries.get(key);
    if (!entry) return;
    this.#entries.delete(key);
    this.#totalWeight -= entry.weight;
  }
}
