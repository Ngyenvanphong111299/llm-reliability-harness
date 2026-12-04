export interface IdempotencyStore {
  get(key: string): Promise<string | undefined>;
  set(key: string, value: string): Promise<void>;
}

export class InMemoryIdempotencyStore implements IdempotencyStore {
  private map = new Map<string, string>();

  async get(key: string): Promise<string | undefined> {
    return this.map.get(key);
  }

  async set(key: string, value: string): Promise<void> {
    this.map.set(key, value);
  }

  clear(): void {
    this.map.clear();
  }
}

export async function withIdempotency<T extends string>(
  store: IdempotencyStore,
  key: string,
  fn: () => Promise<T>,
): Promise<T> {
  const existing = await store.get(key);
  if (existing !== undefined) {
    return existing as T;
  }
  const result = await fn();
  await store.set(key, result);
  return result;
}