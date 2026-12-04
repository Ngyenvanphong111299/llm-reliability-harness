/** FNV-1a 32-bit hash for deterministic mock behavior. */
export function fnv1a32(input: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

export function hashToUnit(seed: string): number {
  return fnv1a32(seed) / 0xffffffff;
}