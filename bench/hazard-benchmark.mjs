#!/usr/bin/env node
import { performance } from "node:perf_hooks";
import { lintMigrationSQL } from "../src/linter.mjs";

const HAZARDS = [
  ["PG001", "CREATE INDEX idx_orders_user ON orders (user_id);"],
  ["PG001", "CREATE UNIQUE INDEX idx_users_email ON users (email);"],
  ["PG002", "DROP INDEX idx_orders_user;"],
  ["PG003", "BEGIN; CREATE INDEX CONCURRENTLY idx_a ON orders (id); COMMIT;"],
  ["PG003", "BEGIN; DROP INDEX CONCURRENTLY idx_a; COMMIT;"],
  ["PG004", "ALTER TABLE orders ADD CONSTRAINT chk_pos CHECK (amount > 0);"],
  ["PG004", "ALTER TABLE orders ADD CONSTRAINT fk_user FOREIGN KEY (user_id) REFERENCES users(id);"],
  ["PG005", "ALTER TABLE users ALTER COLUMN email SET NOT NULL;"],
  ["PG006", "ALTER TABLE orders ALTER COLUMN amount TYPE bigint;"],
  ["PG006", "ALTER TABLE users ALTER COLUMN phone SET DATA TYPE varchar(64);"],
  ["PG007", "ALTER TABLE events ADD COLUMN id2 uuid NOT NULL DEFAULT gen_random_uuid();"],
  ["PG007", "ALTER TABLE events ADD COLUMN ts timestamptz NOT NULL DEFAULT clock_timestamp();"],
  ["PG008", "ALTER TABLE users ADD PRIMARY KEY (id);"],
  ["PG008", "ALTER TABLE users ADD CONSTRAINT uq_email UNIQUE (email);"],
  ["PG009", "ALTER TABLE orders ADD COLUMN tag text;"],
  ["PG010", "ALTER TABLE orders ADD COLUMN tag text;"],
  ["PG011", "TRUNCATE TABLE sessions;"],
  ["PG012", "VACUUM FULL orders;"],
  ["PG012", "CLUSTER orders USING idx_orders_created;"],
  ["PG013", "ALTER TABLE orders RENAME COLUMN total TO total_cents;"],
  ["PG014", "ALTER TABLE orders DROP COLUMN legacy_id;"],
];

const SAFE = [
  "SET lock_timeout = '2s'; SET statement_timeout = '30s'; CREATE INDEX CONCURRENTLY idx_o ON orders(user_id);",
  "SET lock_timeout = '2s'; SET statement_timeout = '30s'; DROP INDEX CONCURRENTLY IF EXISTS idx_old;",
  "SET lock_timeout = '2s'; SET statement_timeout = '30s'; ALTER TABLE orders ADD CONSTRAINT chk_pos CHECK (amount > 0) NOT VALID; ALTER TABLE orders VALIDATE CONSTRAINT chk_pos;",
  "SET lock_timeout = '2s'; SET statement_timeout = '30s'; ALTER TABLE orders ADD COLUMN status text NOT NULL DEFAULT 'pending';",
  "SET lock_timeout = '2s'; SET statement_timeout = '30s'; ALTER TABLE users ADD CONSTRAINT uq_email UNIQUE USING INDEX idx_users_email;",
  "SET lock_timeout = '2s'; SET statement_timeout = '30s'; -- CREATE INDEX idx_comment ON orders(id);\nSELECT 1;",
];

let caught = 0;
for (const [rule, sql] of HAZARDS) {
  const prefix = rule === "PG009" || rule === "PG010" ? "" : "SET lock_timeout='2s'; SET statement_timeout='30s'; ";
  const res = lintMigrationSQL(prefix + sql);
  if (res.findings.some((f) => f.ruleId === rule)) caught++;
}

let falsePositives = 0;
for (const sql of SAFE) {
  const res = lintMigrationSQL(sql);
  if (res.findings.length > 0) falsePositives++;
}

const iters = 500;
const t0 = performance.now();
for (let i = 0; i < iters; i++) {
  for (const [, sql] of HAZARDS) lintMigrationSQL(sql);
  for (const sql of SAFE) lintMigrationSQL(sql);
}
const avgUs = ((performance.now() - t0) * 1000) / (iters * (HAZARDS.length + SAFE.length));

console.log(`Hazards caught: ${caught}/${HAZARDS.length} (${((caught / HAZARDS.length) * 100).toFixed(1)}%)`);
console.log(`False positives on safe migrations: ${falsePositives}/${SAFE.length}`);
console.log(`Average latency: ${avgUs.toFixed(1)} us/migration`);
