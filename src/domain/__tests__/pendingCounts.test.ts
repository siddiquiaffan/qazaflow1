import { parsePendingCount, planPendingAdjustments } from '../pendingCounts';
import { emptyCounts } from '../prayers';
import { remainingFor } from '../stats';
import { toAsciiDigits } from '../../i18n/core';

function balances() {
  const input = {
    owed: { ...emptyCounts(), fajr: 15, zuhr: 30, isha: 9 },
    adjustments: { ...emptyCounts(), fajr: 2, isha: -5 },
    completed: { ...emptyCounts(), fajr: 7, zuhr: 3, isha: 6 },
  };
  return { ...input, remaining: remainingFor(input) };
}

describe('pending count entry', () => {
  it.each(['', ' ', '3.5', '-1', '1e3', 'NaN', '9007199254740992'])('rejects %j', (text) => {
    expect(parsePendingCount(text)).toBeNull();
  });

  it('accepts zero and whole numbers entered as supported localized digits', () => {
    expect(parsePendingCount('000')).toBe(0);
    expect(parsePendingCount(toAsciiDigits('١٢٣'))).toBe(123);
    expect(parsePendingCount(toAsciiDigits('१२३'))).toBe(123);
  });
});

describe('planning pending count corrections', () => {
  it('plans each changed prayer, sets zero correctly, and leaves unchanged rows alone', () => {
    const summary = balances();
    const plan = planPendingAdjustments(summary, {
      fajr: { text: '16', expected: 10 },
      zuhr: { text: '0', expected: 27 },
      isha: { text: '00', expected: 0 },
    });
    expect(plan).toEqual({
      ok: true,
      changes: [{ prayer: 'fajr', delta: 6 }, { prayer: 'zuhr', delta: -27 }],
      totalRemaining: 16,
    });
    const adjustments = { ...summary.adjustments, fajr: 8, zuhr: -27 };
    expect(remainingFor({ ...summary, adjustments })).toEqual({ ...emptyCounts(), fajr: 16 });
    expect(summary.completed).toEqual({ ...emptyCounts(), fajr: 7, zuhr: 3, isha: 6 });
  });

  it('sets a positive target even when old history left the hidden balance negative', () => {
    const summary = balances();
    const plan = planPendingAdjustments(summary, { isha: { text: '4', expected: 0 } });
    expect(plan).toEqual({ ok: true, changes: [{ prayer: 'isha', delta: 6 }], totalRemaining: 41 });
    expect(remainingFor({ ...summary, adjustments: { ...summary.adjustments, isha: 1 } }).isha).toBe(4);
  });

  it('rejects the whole batch if a changed prayer has gone stale', () => {
    expect(planPendingAdjustments(balances(), {
      fajr: { text: '16', expected: 10 },
      zuhr: { text: '22', expected: 28 },
    })).toEqual({ ok: false, reason: 'stale', prayer: 'zuhr' });
  });

  it('creates no writes for an empty draft or when the current count already matches', () => {
    const summary = balances();
    const result = { ok: true, changes: [], totalRemaining: 37 };
    expect(planPendingAdjustments(summary, {})).toEqual(result);
    expect(planPendingAdjustments(summary, { fajr: { text: '10', expected: 12 } })).toEqual(result);
  });

  it('rejects unsafe totals and input counts instead of rounding', () => {
    const summary = balances();
    expect(planPendingAdjustments(summary, { fajr: { text: '1.1', expected: 10 } }))
      .toEqual({ ok: false, reason: 'invalid', prayer: 'fajr' });
    expect(planPendingAdjustments(summary, { fajr: { text: String(Number.MAX_SAFE_INTEGER), expected: 10 } }))
      .toEqual({ ok: false, reason: 'too-large', prayer: 'fajr' });
  });
});
