import { PRAYERS, type Prayer, type PrayerCounts } from './prayers';
import type { LedgerInput } from './stats';

export type PendingDrafts = Partial<Record<Prayer, { text: string; expected: number }>>;

export type PendingPlan =
  | { ok: true; changes: { prayer: Prayer; delta: number }[]; totalRemaining: number }
  | { ok: false; reason: 'invalid' | 'stale' | 'too-large'; prayer: Prayer };

/** Parse ASCII digits after the input layer normalizes localized digits. */
export function parsePendingCount(text: string): number | null {
  if (!/^[0-9]+$/.test(text)) return null;
  const count = Number(text);
  return Number.isSafeInteger(count) ? count : null;
}

export function planPendingAdjustments(
  input: LedgerInput & { remaining: PrayerCounts },
  drafts: PendingDrafts,
): PendingPlan {
  const changes: { prayer: Prayer; delta: number }[] = [];
  let totalRemaining = 0;
  let totalOwed = 0;

  for (const prayer of PRAYERS) {
    const saved = input.remaining[prayer];
    const draft = drafts[prayer];
    const target = draft ? parsePendingCount(draft.text) : saved;
    if (target === null) return { ok: false, reason: 'invalid', prayer };

    let owed = input.owed[prayer] + input.adjustments[prayer];
    if (target !== saved) {
      if (draft?.expected !== saved) return { ok: false, reason: 'stale', prayer };
      // Displayed zero can mask a negative raw balance (e.g. after editing earlier history).
      // Calculate the delta against the raw balance so saving a positive target reaches it exactly.
      const raw = owed - input.completed[prayer];
      const delta = target - raw;
      owed = target + input.completed[prayer];
      if (![raw, delta, owed].every(Number.isSafeInteger)) return { ok: false, reason: 'too-large', prayer };
      changes.push({ prayer, delta });
    }

    totalRemaining += target;
    totalOwed += Math.max(0, owed);
    if (![totalRemaining, totalOwed].every(Number.isSafeInteger)) return { ok: false, reason: 'too-large', prayer };
  }

  return { ok: true, changes, totalRemaining };
}
