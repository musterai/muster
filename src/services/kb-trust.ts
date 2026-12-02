// File: src/services/kb-trust.ts
//
// How much to trust a fact when ranking answers (docs/design/kb-quality-layer.md
// section 4). Facts can stay true for years, so age never counts against a
// fact. Confirmation counts for it: a fact confirmed at least once ranks above
// an otherwise equal unconfirmed one, a recent confirmation adds more and that
// extra halves every year, and citing a source adds a little.
//
// The factor is an integer in thousandths (1000 = 1.0x) so it can multiply the
// integer relevance score in SQL and keep cursor paging exact. It is computed
// in SQL against the request's time: the recency bonus is a step ladder whose
// steps are ISO timestamps bound as parameters, which works unchanged on
// SQLite and PostgreSQL (neither needs a power function).
//
// These weights are the approved starting point; tune them here, on real data.

export const KB_TRUST = {
  /** Fixed boost for a fact confirmed at least once. */
  confirmedMilli: 200,
  /** Extra boost for a confirmation today; halves every `halfLifeDays`. */
  recentMaxMilli: 200,
  halfLifeDays: 365,
  /** Boost for citing at least one source. */
  sourceMilli: 50,
  /** Upper bound of the factor. */
  capMilli: 1500,
} as const;

/** Bump when the expression changes: it is part of cursor scopes. */
export const KB_TRUST_VERSION = 1;

/** Ages (in days) at which the recency bonus steps down. */
const LADDER_DAYS = [30, 91, 182, 365, 547, 730, 1095, 1460];

export interface TrustLadderStep { since: string; bonusMilli: number }

/**
 * The recency steps for `now`: a confirmation at or after `since` earns
 * `bonusMilli`, the value the half-life gives at that step's age.
 */
export function trustLadder(now: Date = new Date()): TrustLadderStep[] {
  return LADDER_DAYS.map((days) => ({
    since: new Date(now.getTime() - days * 86_400_000).toISOString(),
    bonusMilli: Math.round(KB_TRUST.recentMaxMilli * 0.5 ** (days / KB_TRUST.halfLifeDays)),
  }));
}

/** Trust factor of one fact, in thousandths. Mirrors the SQL below. */
export function trustMilli(
  fact: { last_confirmed_at?: string | null; source_count?: number | null },
  now: Date = new Date(),
): number {
  let value = 1000;
  if (fact.last_confirmed_at) {
    value += KB_TRUST.confirmedMilli;
    const step = trustLadder(now).find((s) => fact.last_confirmed_at! >= s.since);
    if (step) value += step.bonusMilli;
  }
  if ((fact.source_count ?? 0) > 0) value += KB_TRUST.sourceMilli;
  return Math.min(value, KB_TRUST.capMilli);
}

/**
 * SQL for the trust factor of fact alias `f`, appending its parameters to
 * `params` in order. The result is an integer between 1000 and the cap.
 */
export function trustMilliSql(params: unknown[], now: Date = new Date(), alias = 'f'): string {
  const steps = trustLadder(now);
  // Each use of the sum binds its own copy of the ladder parameters.
  const sum = () => {
    const ladder = steps.map((step) => {
      params.push(step.since);
      return `WHEN ${alias}.last_confirmed_at >= ? THEN ${step.bonusMilli}`;
    }).join(' ');
    return `(1000
    + CASE WHEN ${alias}.last_confirmed_at IS NOT NULL THEN ${KB_TRUST.confirmedMilli} ELSE 0 END
    + CASE ${ladder} ELSE 0 END
    + CASE WHEN EXISTS (SELECT 1 FROM kb_fact_source trust_src WHERE trust_src.fact_id = ${alias}.id) THEN ${KB_TRUST.sourceMilli} ELSE 0 END)`;
  };
  const condition = sum();
  const capped = String(KB_TRUST.capMilli);
  const value = sum();
  return `(CASE WHEN ${condition} > ${capped} THEN ${capped} ELSE ${value} END)`;
}
