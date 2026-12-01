/**
 * Is a variant's click rate really different from the still's?
 *
 * Each visitor is one trial: assigned to one arm (sticky), and either clicked at least once or
 * did not. That makes each arm a binomial sample, and the test is the two-proportion z-test
 * with a pooled standard error, two-sided, each variant against the still.
 *
 * Testing k variants against the same control k times inflates false wins, so alpha is split
 * across them (Bonferroni: 0.05 / k). The normal approximation needs enough data: below
 * MIN_VISITORS per arm, or fewer than MIN_EVENTS clicks and MIN_EVENTS non-clicks in either arm,
 * the verdict is "too few" rather than a p-value nobody should trust.
 */

export const ALPHA = 0.05;
export const MIN_VISITORS = 100;
export const MIN_EVENTS = 5;

export interface ArmCounts {
  visitors: number;
  clickers: number;
}

export type Verdict = "too-few" | "better" | "worse" | "no-difference";

export interface Comparison {
  /** Variant rate minus control rate. */
  difference: number;
  z: number | null;
  p: number | null;
  /** The alpha after splitting it across the comparisons. */
  alpha: number;
  verdict: Verdict;
  reason: string;
}

export function rate(a: ArmCounts): number {
  return a.visitors === 0 ? 0 : a.clickers / a.visitors;
}

/** Two-sided two-proportion z-test with a pooled standard error. */
export function twoProportionZ(a: ArmCounts, b: ArmCounts): { z: number; p: number } {
  if (a.visitors === 0 || b.visitors === 0) throw new Error("Both arms need visitors.");
  for (const x of [a, b]) {
    if (x.clickers < 0 || x.clickers > x.visitors) throw new Error("Clickers must be between 0 and visitors.");
  }
  const p1 = rate(a);
  const p2 = rate(b);
  const pooled = (a.clickers + b.clickers) / (a.visitors + b.visitors);
  const se = Math.sqrt(pooled * (1 - pooled) * (1 / a.visitors + 1 / b.visitors));
  if (se === 0) return { z: 0, p: 1 };
  const z = (p2 - p1) / se;
  return { z, p: 2 * (1 - normalCdf(Math.abs(z))) };
}

export function compare(control: ArmCounts, variant: ArmCounts, comparisons: number, alpha = ALPHA): Comparison {
  const k = Math.max(1, comparisons);
  const adjusted = alpha / k;
  const difference = rate(variant) - rate(control);
  for (const [name, arm] of [["The still", control], ["This variant", variant]] as const) {
    if (arm.visitors < MIN_VISITORS) {
      return { difference, z: null, p: null, alpha: adjusted, verdict: "too-few", reason: `${name} has ${arm.visitors} ${arm.visitors === 1 ? "visitor" : "visitors"}; wait for ${MIN_VISITORS}.` };
    }
    if (arm.clickers < MIN_EVENTS || arm.visitors - arm.clickers < MIN_EVENTS) {
      return { difference, z: null, p: null, alpha: adjusted, verdict: "too-few", reason: `${name} needs at least ${MIN_EVENTS} clicks and ${MIN_EVENTS} visitors who did not click.` };
    }
  }
  const { z, p } = twoProportionZ(control, variant);
  if (p >= adjusted) {
    return { difference, z, p, alpha: adjusted, verdict: "no-difference", reason: `p = ${p.toFixed(3)}, not below ${round(adjusted)}.` };
  }
  return { difference, z, p, alpha: adjusted, verdict: difference > 0 ? "better" : "worse", reason: `p = ${p.toFixed(4)}, below ${round(adjusted)}.` };
}

/** Standard normal CDF, from the error function (Abramowitz and Stegun 7.1.26, error under 1.5e-7). */
export function normalCdf(x: number): number {
  return 0.5 * (1 + erf(x / Math.SQRT2));
}

function erf(x: number): number {
  const sign = x < 0 ? -1 : 1;
  const t = 1 / (1 + 0.3275911 * Math.abs(x));
  const y = 1 - ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-x * x);
  return sign * y;
}

function round(n: number): number {
  return Math.round(n * 10_000) / 10_000;
}
