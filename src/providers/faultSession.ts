import type { FaultRates, FaultType } from "./faultInjector.js";
import { createRng } from "./faultInjector.js";

function pickFault(rng: () => number, rates: FaultRates): FaultType | null {
  const entries = Object.entries(rates).filter(
    ([, v]) => (v ?? 0) > 0,
  ) as [FaultType, number][];
  for (const [fault, rate] of entries) {
    if (rng() < rate) return fault;
  }
  return null;
}

/** Shared fault sequence for paired naive/hardened runs (same seed → same call sequence). */
export class FaultSession {
  private callIndex = 0;

  constructor(
    readonly seed: number,
    readonly rates: FaultRates,
  ) {}

  nextFault(): FaultType | null {
    const rng = createRng(this.seed + this.callIndex * 9973);
    this.callIndex += 1;
    return pickFault(rng, this.rates);
  }

  reset(): void {
    this.callIndex = 0;
  }

  getCallIndex(): number {
    return this.callIndex;
  }
}

export function deriveCaseSeed(globalSeed: number, caseId: string, repeat: number): number {
  let h = globalSeed >>> 0;
  const key = `${caseId}#${repeat}`;
  for (let i = 0; i < key.length; i++) {
    h ^= key.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}