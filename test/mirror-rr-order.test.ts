import { describe, it, expect, beforeAll } from "vitest";
import fs from "node:fs"; import path from "node:path";
import Database from "better-sqlite3";
import { Mirror } from "../src/mirror.js";

// rrIntervalsRange's same-second tiebreak across the three rrInterval schemas the mirror can hold.
// The headline case is Forge's compact layout: rrInterval becomes WITHOUT ROWID, and the old
// `ORDER BY ts, rowid` was a hard "no such column: rowid" on every hrv_series call.
const dir = path.join(process.cwd(), "test/.tmp/mirror-rr-order");

function build(name: string, ddl: string, rows: Array<[number, number, number, number | null]>): string {
  const p = path.join(dir, `${name}.sqlite`);
  fs.rmSync(p, { force: true });
  const db = new Database(p);
  db.exec(ddl);
  const hasOrd = ddl.includes("ord ");
  const ins = db.prepare(hasOrd
    ? "INSERT INTO rrInterval (deviceId, ts, rrMs, seq, ord) VALUES ('w', ?, ?, ?, ?)"
    : "INSERT INTO rrInterval (deviceId, ts, rrMs, seq) VALUES ('w', ?, ?, ?)");
  for (const [ts, rrMs, seq, ord] of rows) hasOrd ? ins.run(ts, rrMs, seq, ord) : ins.run(ts, rrMs, seq);
  db.close();
  return p;
}

const read = (p: string) => {
  const m = new Mirror(p);
  try { return m.rrIntervalsRange({ fromTs: 0, toTs: 100, limit: 100 }).map((r) => r.rrMs); }
  finally { m.close(); }
};

// Three beats in one second, emitted 850, 800, 820 (inserted in that order too).
const BEATS: Array<[number, number, number, number | null]> = [[10, 850, 0, 0], [10, 800, 0, 1], [10, 820, 0, 2], [11, 900, 0, 0]];

beforeAll(() => { fs.mkdirSync(dir, { recursive: true }); });

describe("rrIntervalsRange tiebreak", () => {
  it("rowid table without ord: arrival (rowid) order, as before", () => {
    const p = build("legacy", `CREATE TABLE rrInterval (deviceId TEXT, ts INTEGER, rrMs INTEGER, seq INTEGER DEFAULT 0,
      synced INTEGER DEFAULT 0, PRIMARY KEY(deviceId, ts, rrMs, seq));`, BEATS);
    expect(read(p)).toEqual([850, 800, 820, 900]);
  });

  it("WITHOUT ROWID table with ord (Forge's compact layout): emission order, no rowid error", () => {
    // Inserted value-sorted, so neither physical nor insertion order matches emission order.
    const rows = [...BEATS].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    const p = build("forge", `CREATE TABLE rrInterval (deviceId TEXT NOT NULL, ts INTEGER NOT NULL, rrMs INTEGER NOT NULL,
      seq INTEGER NOT NULL DEFAULT 0, synced INTEGER NOT NULL DEFAULT 0, ord INTEGER, srcChannel INTEGER, transport INTEGER,
      PRIMARY KEY(deviceId, ts, rrMs, seq)) WITHOUT ROWID;`, rows);
    expect(read(p)).toEqual([850, 800, 820, 900]);
  });

  it("WITHOUT ROWID table with pre-v30 NULL ord: falls through to the app's (rrMs, seq) order", () => {
    const p = build("forge-null-ord", `CREATE TABLE rrInterval (deviceId TEXT NOT NULL, ts INTEGER NOT NULL, rrMs INTEGER NOT NULL,
      seq INTEGER NOT NULL DEFAULT 0, ord INTEGER, PRIMARY KEY(deviceId, ts, rrMs, seq)) WITHOUT ROWID;`,
      BEATS.map(([ts, rr, seq]) => [ts, rr, seq, null]));
    expect(read(p)).toEqual([800, 820, 850, 900]);
  });

  it("rowid table with ord: ord first, rowid only among equal ord", () => {
    const p = build("v30", `CREATE TABLE rrInterval (deviceId TEXT, ts INTEGER, rrMs INTEGER, seq INTEGER DEFAULT 0,
      synced INTEGER DEFAULT 0, ord INTEGER, PRIMARY KEY(deviceId, ts, rrMs, seq));`,
      [[10, 800, 0, 1], [10, 850, 0, 0], [10, 820, 0, 2], [11, 900, 0, 0]]);
    expect(read(p)).toEqual([850, 800, 820, 900]);
  });
});
