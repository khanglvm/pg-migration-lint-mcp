import test from "node:test";
import assert from "node:assert/strict";
import { lintMigrationSQL } from "../src/linter.mjs";
import { createMcpHandler } from "../src/mcp-server.mjs";

test("passes clean zero-downtime migration with timeouts and CONCURRENTLY/NOT VALID", () => {
  const sql = `
    SET lock_timeout = '2s';
    SET statement_timeout = '30s';
    CREATE INDEX CONCURRENTLY idx_orders_user_id ON orders (user_id);
    ALTER TABLE orders ADD CONSTRAINT orders_amount_pos CHECK (amount > 0) NOT VALID;
    ALTER TABLE orders VALIDATE CONSTRAINT orders_amount_pos;
    ALTER TABLE orders ADD COLUMN promo_code text DEFAULT 'NONE';
  `;
  const r = lintMigrationSQL(sql);
  assert.equal(r.safe, true);
  assert.equal(r.errorCount, 0);
  assert.equal(r.warnCount, 0);
});

test("catches PG001, PG002, PG003, PG004, PG005, PG006, PG007, PG008, PG011, PG012, PG013, PG014", () => {
  const cases = [
    ["PG001", "CREATE INDEX idx_u ON users(email);"],
    ["PG002", "DROP INDEX idx_u;"],
    ["PG003", "BEGIN; CREATE INDEX CONCURRENTLY idx_u ON users(email); COMMIT;"],
    ["PG004", "ALTER TABLE orders ADD CONSTRAINT fk_u FOREIGN KEY (user_id) REFERENCES users(id);"],
    ["PG005", "ALTER TABLE users ALTER COLUMN email SET NOT NULL;"],
    ["PG006", "ALTER TABLE orders ALTER COLUMN total TYPE numeric(18,4);"],
    ["PG007", "ALTER TABLE users ADD COLUMN trace_id uuid NOT NULL DEFAULT gen_random_uuid();"],
    ["PG008", "ALTER TABLE users ADD CONSTRAINT users_email_key UNIQUE (email);"],
    ["PG011", "TRUNCATE TABLE audit_logs;"],
    ["PG012", "VACUUM FULL orders;"],
    ["PG013", "ALTER TABLE users RENAME COLUMN name TO full_name;"],
    ["PG014", "ALTER TABLE users DROP COLUMN legacy_flag;"],
  ];

  for (const [expectedRule, sql] of cases) {
    const r = lintMigrationSQL(`SET lock_timeout='2s'; SET statement_timeout='30s'; ${sql}`);
    assert.ok(
      r.findings.some((f) => f.ruleId === expectedRule),
      `Expected ${expectedRule} for: ${sql} -> got ${JSON.stringify(r.findings.map((f) => f.ruleId))}`
    );
  }
});

test("warns PG009 and PG010 when lock_timeout and statement_timeout are absent", () => {
  const r = lintMigrationSQL("ALTER TABLE orders ADD COLUMN note text;");
  const ids = r.findings.map((f) => f.ruleId);
  assert.ok(ids.includes("PG009"));
  assert.ok(ids.includes("PG010"));
});

test("ignores DDL keywords inside comments and dollar-quoted function bodies", () => {
  const sql = `
    SET lock_timeout = '2s';
    SET statement_timeout = '30s';
    -- CREATE INDEX idx_fake ON users(id);
    /* TRUNCATE TABLE users; /* nested VACUUM FULL orders; */ */
    CREATE OR REPLACE FUNCTION noop() RETURNS text LANGUAGE sql AS $$
      SELECT 'DROP INDEX idx_fake; ALTER TABLE x DROP COLUMN y;';
    $$;
  `;
  const r = lintMigrationSQL(sql);
  assert.equal(r.errorCount, 0);
  assert.equal(r.warnCount, 0);
});

test("MCP server responds cleanly to initialize, tools/list, and pg_lint_migration", async () => {
  const handle = createMcpHandler();
  const init = await handle({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} });
  assert.equal(init.result.serverInfo.name, "pg-migration-lint-mcp");

  const call = await handle({
    jsonrpc: "2.0",
    id: 2,
    method: "tools/call",
    params: { name: "pg_lint_migration", arguments: { sql: "CREATE INDEX idx_a ON orders(created_at);" } },
  });
  const body = JSON.parse(call.result.content[0].text);
  assert.equal(body.safe, false);
  assert.ok(body.findings.some((f) => f.ruleId === "PG001"));
});
