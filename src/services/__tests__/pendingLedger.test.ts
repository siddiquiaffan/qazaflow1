/// <reference types="node" />

jest.doMock('expo-sqlite', () => ({}));
jest.doMock('@/db/client', () => {
  // Use real SQLite + the production Drizzle driver. Adapt the three synchronous
  // reads/writes used by the ledger; no React Native runtime required.
  const { DatabaseSync } = jest.requireActual('node:sqlite') as typeof import('node:sqlite');
  const { drizzle } = jest.requireActual('drizzle-orm/expo-sqlite') as typeof import('drizzle-orm/expo-sqlite');
  const { migrate } = jest.requireActual('@/db/migrations') as typeof import('@/db/migrations');
  const tables = jest.requireActual('@/db/schema') as typeof import('@/db/schema');
  const sqlite = new DatabaseSync(':memory:');
  const adapter = {
    execSync: (sql: string) => sqlite.exec(sql),
    getFirstSync: (sql: string) => sqlite.prepare(sql).get(),
    withTransactionSync: (fn: () => void) => {
      sqlite.exec('BEGIN');
      try {
        fn();
        sqlite.exec('COMMIT');
      } catch (error) {
        sqlite.exec('ROLLBACK');
        throw error;
      }
    },
    prepareSync: (sql: string) => ({
      executeSync: (params: import('node:sqlite').SQLInputValue[]) => {
        const statement = sqlite.prepare(sql);
        if (/^\s*(SELECT|PRAGMA)\b/i.test(sql)) {
          return { getAllSync: () => statement.all(...params), getFirstSync: () => statement.get(...params) };
        }
        const result = statement.run(...params);
        return { changes: Number(result.changes), lastInsertRowId: Number(result.lastInsertRowid) };
      },
      executeForRawResultSync: (params: import('node:sqlite').SQLInputValue[]) => {
        const statement = sqlite.prepare(sql);
        return { getAllSync: () => statement.all(...params).map(Object.values) };
      },
    }),
  };
  const client = adapter as unknown as import('expo-sqlite').SQLiteDatabase;
  migrate(client);
  return { db: drizzle(client, { schema: tables }), schema: tables };
});

const { db, schema } = jest.requireMock('@/db/client') as typeof import('@/db/client');
const { loadSummary, savePendingCounts } = jest.requireActual('@/services/ledger') as typeof import('@/services/ledger');
const { getSetting, SETTING_KEYS } = jest.requireActual('@/services/settings') as typeof import('@/services/settings');

function seed() {
  db.insert(schema.prayerDebt).values([{ prayer: 'fajr', totalOwed: 10 }, { prayer: 'isha', totalOwed: 3 }]).run();
  db.insert(schema.completions).values([
    { prayer: 'fajr', count: 2, completedAt: 1000, note: 'preserved' },
    { prayer: 'isha', count: 5, completedAt: 2000 },
  ]).run();
}

beforeEach(() => {
  db.run('DROP TRIGGER IF EXISTS fail_backup_marker');
  db.delete(schema.prayerDebt).run();
  db.delete(schema.adjustments).run();
  db.delete(schema.completions).run();
  db.delete(schema.settings).run();
  seed();
});

it('persists a multi-prayer correction and marks backup data changed without rewriting history', () => {
  const priorHistory = db.select().from(schema.completions).all();
  const priorDebt = db.select().from(schema.prayerDebt).all();
  const plan = savePendingCounts({ fajr: { text: '0', expected: 8 }, isha: { text: '4', expected: 0 } });
  expect(plan.ok).toBe(true);
  expect(loadSummary().remaining).toMatchObject({ fajr: 0, isha: 4 });
  expect(db.select().from(schema.completions).all()).toEqual(priorHistory);
  expect(db.select().from(schema.prayerDebt).all()).toEqual(priorDebt);
  expect(db.select().from(schema.adjustments).all()).toEqual([
    expect.objectContaining({ prayer: 'fajr', delta: -8, reason: 'Manual edit' }),
    expect.objectContaining({ prayer: 'isha', delta: 6, reason: 'Manual edit' }),
  ]);
  expect(Number(getSetting(SETTING_KEYS.lastLocalChangeAt))).toBeGreaterThan(0);
});

it('leaves counts and the backup marker untouched for a stale or unchanged draft', () => {
  expect(savePendingCounts({ fajr: { text: '6', expected: 7 } })).toMatchObject({ ok: false, reason: 'stale' });
  expect(savePendingCounts({ fajr: { text: '8', expected: 8 } })).toMatchObject({ ok: true, changes: [] });
  expect(loadSummary().remaining.fajr).toBe(8);
  expect(getSetting(SETTING_KEYS.lastLocalChangeAt)).toBeNull();
  expect(db.select().from(schema.adjustments).all()).toEqual([]);
});

it('rolls back all adjustments if recording the change for backup fails', () => {
  db.run("CREATE TRIGGER fail_backup_marker BEFORE INSERT ON settings BEGIN SELECT RAISE(ABORT, 'test error'); END");
  expect(() => savePendingCounts({ fajr: { text: '2', expected: 8 }, isha: { text: '4', expected: 0 } })).toThrow();
  expect(loadSummary().remaining).toMatchObject({ fajr: 8, isha: 0 });
  expect(getSetting(SETTING_KEYS.lastLocalChangeAt)).toBeNull();
  expect(db.select().from(schema.adjustments).all()).toEqual([]);
});
