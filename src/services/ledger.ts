import { desc, eq, inArray, sql } from 'drizzle-orm';

import { db, schema } from '@/db/client';
import { emptyCounts, isPrayer, PRAYERS, type Prayer, type PrayerCounts } from '@/domain/prayers';
import { validateEdit, type EditProblem } from '@/domain/history';
import { planPendingAdjustments, type PendingDrafts, type PendingPlan } from '@/domain/pendingCounts';
import { remainingFor, sumByPrayer, totalOwed, type LedgerInput } from '@/domain/stats';

import { SETTING_KEYS, setBool, touchLocalChange } from './settings';

export interface LedgerSummary extends LedgerInput {
  remaining: PrayerCounts;
  totalOwed: number;
  totalRemaining: number;
}

export function loadSummary(reader: Pick<typeof db, 'select'> = db): LedgerSummary {
  const owedRows = reader.select().from(schema.prayerDebt).all();
  const owed = sumByPrayer(owedRows.map((r) => ({ prayer: r.prayer, value: r.totalOwed })));

  const adjRows = reader
    .select({ prayer: schema.adjustments.prayer, value: sql<number>`sum(${schema.adjustments.delta})` })
    .from(schema.adjustments)
    .groupBy(schema.adjustments.prayer)
    .all();
  const adjustments = sumByPrayer(adjRows.map((r) => ({ prayer: r.prayer, value: Number(r.value) })));

  const doneRows = reader
    .select({ prayer: schema.completions.prayer, value: sql<number>`sum(${schema.completions.count})` })
    .from(schema.completions)
    .groupBy(schema.completions.prayer)
    .all();
  const completed = sumByPrayer(doneRows.map((r) => ({ prayer: r.prayer, value: Number(r.value) })));

  const input: LedgerInput = { owed, adjustments, completed };
  const remaining = remainingFor(input);
  const totalRemaining = PRAYERS.reduce((s, p) => s + remaining[p], 0);
  return { ...input, remaining, totalOwed: totalOwed(input), totalRemaining };
}

/** Save the initial estimate and mark onboarding as done. Replaces any previous debt. */
export function saveInitialDebt(counts: PrayerCounts): void {
  db.transaction((tx) => {
    tx.delete(schema.prayerDebt).run();
    for (const p of PRAYERS) {
      tx.insert(schema.prayerDebt).values({ prayer: p, totalOwed: Math.max(0, Math.floor(counts[p])) }).run();
    }
  });
  setBool(SETTING_KEYS.onboarded, true);
  touchLocalChange();
}

/** Log completed prayers. Count is capped at what is still remaining. Returns how many were logged. */
export function logCompletion(prayer: Prayer, count = 1, at = Date.now()): number {
  const { remaining } = loadSummary();
  const n = Math.min(Math.max(0, Math.floor(count)), remaining[prayer]);
  if (n <= 0) return 0;
  db.insert(schema.completions).values({ prayer, count: n, completedAt: at }).run();
  touchLocalChange();
  return n;
}

/** Log one of every prayer that still has something remaining. */
export function logFullDay(at = Date.now()): number {
  let logged = 0;
  db.transaction(() => {
    const { remaining } = loadSummary();
    for (const p of PRAYERS) {
      if (remaining[p] > 0) {
        db.insert(schema.completions).values({ prayer: p, count: 1, completedAt: at }).run();
        logged += 1;
      }
    }
  });
  if (logged > 0) touchLocalChange();
  return logged;
}

/** Remove the most recent completion. Returns the removed row, if any. */
export function undoLast() {
  const last = db.select().from(schema.completions).orderBy(desc(schema.completions.id)).limit(1).get();
  if (!last) return null;
  db.delete(schema.completions).where(eq(schema.completions.id, last.id)).run();
  touchLocalChange();
  return last;
}

export function listCompletions(limit = 300) {
  return db
    .select()
    .from(schema.completions)
    .orderBy(desc(schema.completions.completedAt), desc(schema.completions.id))
    .limit(limit)
    .all();
}

export function deleteCompletion(id: number): void {
  deleteCompletions([id]);
}

export function deleteCompletions(ids: number[]): void {
  if (ids.length === 0) return;
  db.delete(schema.completions).where(inArray(schema.completions.id, ids)).run();
  touchLocalChange();
}

export function countCompletions(): number {
  return Number(db.select({ n: sql<number>`count(*)` }).from(schema.completions).get()?.n ?? 0);
}

/** Record requested pending counts as one batch; original estimates and completions stay intact. */
export function savePendingCounts(drafts: PendingDrafts): PendingPlan {
  return db.transaction((tx) => {
    const plan = planPendingAdjustments(loadSummary(tx), drafts);
    if (!plan.ok || plan.changes.length === 0) return plan;

    const createdAt = Date.now();
    tx.insert(schema.adjustments)
      .values(plan.changes.map(({ prayer, delta }) => ({ prayer, delta, reason: 'Manual edit', createdAt })))
      .run();
    tx.insert(schema.settings)
      .values({ key: SETTING_KEYS.lastLocalChangeAt, value: String(createdAt) })
      .onConflictDoUpdate({ target: schema.settings.key, set: { value: String(createdAt) } })
      .run();
    return plan;
  });
}

export function resetAll(): void {
  db.transaction((tx) => {
    tx.delete(schema.completions).run();
    tx.delete(schema.adjustments).run();
    tx.delete(schema.prayerDebt).run();
  });
  setBool(SETTING_KEYS.onboarded, false);
  touchLocalChange();
}

export function completionTimestamps(): { completedAt: number; count: number }[] {
  return db
    .select({ completedAt: schema.completions.completedAt, count: schema.completions.count })
    .from(schema.completions)
    .all();
}

export { emptyCounts };

export type UpdateResult = { ok: true } | { ok: false; reason: EditProblem | 'missing' };

/** Change an entry's count and/or time. Counts are checked against what is still owed. */
export function updateCompletion(id: number, patch: { count: number; completedAt: number }): UpdateResult {
  const row = db.select().from(schema.completions).where(eq(schema.completions.id, id)).get();
  if (!row) return { ok: false, reason: 'missing' };
  const remaining = isPrayer(row.prayer) ? loadSummary().remaining[row.prayer] : 0;
  const problem = validateEdit({
    currentCount: row.count,
    remaining,
    newCount: patch.count,
    newAt: patch.completedAt,
    now: Date.now(),
  });
  if (problem) return { ok: false, reason: problem };
  db.update(schema.completions)
    .set({ count: patch.count, completedAt: patch.completedAt })
    .where(eq(schema.completions.id, id))
    .run();
  touchLocalChange();
  return { ok: true };
}

/** Every completion, for export. */
export function listAllCompletions() {
  return db.select().from(schema.completions).all();
}
