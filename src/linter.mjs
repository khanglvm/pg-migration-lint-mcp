/**
 * Zero-dependency PostgreSQL zero-downtime migration lock linter & safe rewrite advisor.
 * Splits SQL migration scripts cleanly (handling single quotes, dollar quotes, line and nested
 * block comments) and checks 14 production PostgreSQL lock-hazard rules (PG001-PG014).
 */

export const RULES = [
  { id: "PG001", severity: "error", lock: "SHARE", title: "CREATE INDEX without CONCURRENTLY blocks all table writes" },
  { id: "PG002", severity: "error", lock: "ACCESS EXCLUSIVE", title: "DROP INDEX without CONCURRENTLY blocks reads and writes" },
  { id: "PG003", severity: "error", lock: "RUNTIME_ERROR", title: "CONCURRENTLY index command inside explicit BEGIN/COMMIT block fails (SQLSTATE 25001)" },
  { id: "PG004", severity: "error", lock: "ACCESS EXCLUSIVE", title: "ADD CONSTRAINT (CHECK or FOREIGN KEY) without NOT VALID scans full table under lock" },
  { id: "PG005", severity: "error", lock: "ACCESS EXCLUSIVE", title: "SET NOT NULL scans entire table under ACCESS EXCLUSIVE lock without prior CHECK NOT NULL" },
  { id: "PG006", severity: "error", lock: "ACCESS EXCLUSIVE", title: "ALTER COLUMN TYPE can rewrite the entire table under ACCESS EXCLUSIVE lock" },
  { id: "PG007", severity: "error", lock: "ACCESS EXCLUSIVE", title: "ADD COLUMN with volatile DEFAULT forces a full table rewrite" },
  { id: "PG008", severity: "error", lock: "ACCESS EXCLUSIVE", title: "ADD PRIMARY KEY or UNIQUE constraint without USING INDEX builds index under ACCESS EXCLUSIVE lock" },
  { id: "PG009", severity: "warn", lock: "QUEUE_AMPLIFICATION", title: "Missing SET lock_timeout before DDL risks blocking every queued read/write query" },
  { id: "PG010", severity: "warn", lock: "RUNAWAY_DDL", title: "Missing SET statement_timeout before DDL migration" },
  { id: "PG011", severity: "error", lock: "ACCESS EXCLUSIVE", title: "TRUNCATE acquires ACCESS EXCLUSIVE lock and wipes rows" },
  { id: "PG012", severity: "error", lock: "ACCESS EXCLUSIVE", title: "VACUUM FULL or CLUSTER rewrites the entire table under ACCESS EXCLUSIVE lock" },
  { id: "PG013", severity: "warn", lock: "ACCESS EXCLUSIVE", title: "RENAME TABLE / RENAME COLUMN breaks older app instances during rolling deployments" },
  { id: "PG014", severity: "warn", lock: "ACCESS EXCLUSIVE", title: "DROP COLUMN breaks running app queries still referencing the column before deploy completes" },
];

const VOLATILE_DEFAULT_RE = /\b(now|clock_timestamp|timeofday|random|gen_random_uuid|uuid_generate_v[14]|nextval|txid_current)\s*\(/i;

/**
 * Strip comments cleanly while keeping line numbers, and split into individual statements.
 */
export function splitMigrationStatements(sql) {
  const statements = [];
  const n = sql.length;
  let i = 0;
  let line = 1;
  let stmtStartLine = 1;
  let buf = "";

  const flush = () => {
    const cleaned = buf.trim();
    if (cleaned) {
      statements.push({ sql: cleaned, line: stmtStartLine });
    }
    buf = "";
  };

  while (i < n) {
    const ch = sql[i];
    if (!buf.trim() && !/\s/.test(ch)) {
      stmtStartLine = line;
    }

    if (ch === "\n") {
      line++;
      buf += ch;
      i++;
      continue;
    }

    // Line comment --
    if (ch === "-" && sql[i + 1] === "-") {
      i += 2;
      while (i < n && sql[i] !== "\n") i++;
      continue;
    }

    // Nested block comment /* ... */
    if (ch === "/" && sql[i + 1] === "*") {
      let depth = 1;
      i += 2;
      while (i < n && depth > 0) {
        if (sql[i] === "\n") line++;
        if (sql[i] === "/" && sql[i + 1] === "*") {
          depth++;
          i += 2;
        } else if (sql[i] === "*" && sql[i + 1] === "/") {
          depth--;
          i += 2;
        } else {
          i++;
        }
      }
      buf += " ";
      continue;
    }

    // Single-quoted literal
    if (ch === "'") {
      buf += ch;
      i++;
      while (i < n) {
        const c = sql[i];
        if (c === "\n") line++;
        buf += c;
        i++;
        if (c === "'") {
          if (sql[i] === "'") {
            buf += sql[i++];
          } else {
            break;
          }
        }
      }
      continue;
    }

    // Dollar-quoted literal $tag$...$tag$
    if (ch === "$") {
      const m = sql.slice(i).match(/^\$([A-Za-z_][A-Za-z0-9_]*)?\$/);
      if (m) {
        const delim = m[0];
        const endIdx = sql.indexOf(delim, i + delim.length);
        if (endIdx !== -1) {
          const chunk = sql.slice(i, endIdx + delim.length);
          for (const c of chunk) if (c === "\n") line++;
          buf += chunk;
          i = endIdx + delim.length;
          continue;
        }
      }
    }

    if (ch === ";") {
      flush();
      i++;
      continue;
    }

    buf += ch;
    i++;
  }
  flush();
  return statements;
}

export function lintMigrationSQL(sql, options = {}) {
  const { requireTimeouts = true } = options;
  const statements = splitMigrationStatements(sql);
  const findings = [];

  let inTransaction = false;
  let hasLockTimeout = false;
  let hasStatementTimeout = false;
  let hasDDL = false;

  const push = (ruleId, stmt, detail, safeRewrite) => {
    const meta = RULES.find((r) => r.id === ruleId);
    findings.push({
      ruleId,
      severity: meta.severity,
      lock: meta.lock,
      line: stmt.line,
      title: meta.title,
      detail,
      statement: stmt.sql.replace(/\s+/g, " ").slice(0, 180),
      safeRewrite,
    });
  };

  for (const stmt of statements) {
    const s = stmt.sql.replace(/\s+/g, " ").trim();

    if (/^(BEGIN|START\s+TRANSACTION)\b/i.test(s)) {
      inTransaction = true;
      continue;
    }
    if (/^(COMMIT|END|ROLLBACK)\b/i.test(s)) {
      inTransaction = false;
      continue;
    }
    if (/^SET\s+(LOCAL\s+|SESSION\s+)?lock_timeout\b/i.test(s)) {
      hasLockTimeout = true;
      continue;
    }
    if (/^SET\s+(LOCAL\s+|SESSION\s+)?statement_timeout\b/i.test(s)) {
      hasStatementTimeout = true;
      continue;
    }

    if (/^(ALTER\s+TABLE|CREATE\s+(UNIQUE\s+)?INDEX|DROP\s+(TABLE|INDEX)|TRUNCATE|VACUUM\s+FULL|CLUSTER)\b/i.test(s)) {
      hasDDL = true;
    }

    // PG001 & PG003: CREATE INDEX
    if (/^CREATE\s+(UNIQUE\s+)?INDEX\b/i.test(s)) {
      const isConcurrent = /\bCONCURRENTLY\b/i.test(s);
      if (!isConcurrent) {
        const rewrite = s.replace(/^CREATE\s+(UNIQUE\s+)?INDEX\b/i, (m) => `${m} CONCURRENTLY`);
        push(
          "PG001",
          stmt,
          "CREATE INDEX acquires a SHARE lock for the full build duration, blocking INSERT/UPDATE/DELETE.",
          `${rewrite};`
        );
      } else if (inTransaction) {
        push(
          "PG003",
          stmt,
          "CREATE INDEX CONCURRENTLY cannot execute inside an explicit BEGIN/COMMIT block.",
          "Move CREATE INDEX CONCURRENTLY into its own non-transactional migration step."
        );
      }
    }

    // PG002 & PG003: DROP INDEX
    if (/^DROP\s+INDEX\b/i.test(s)) {
      const isConcurrent = /\bCONCURRENTLY\b/i.test(s);
      if (!isConcurrent) {
        const rewrite = s.replace(/^DROP\s+INDEX\b/i, "DROP INDEX CONCURRENTLY");
        push(
          "PG002",
          stmt,
          "DROP INDEX acquires ACCESS EXCLUSIVE lock, blocking both reads and writes.",
          `${rewrite};`
        );
      } else if (inTransaction) {
        push(
          "PG003",
          stmt,
          "DROP INDEX CONCURRENTLY cannot execute inside an explicit BEGIN/COMMIT block.",
          "Move DROP INDEX CONCURRENTLY outside the transaction block."
        );
      }
    }

    // ALTER TABLE checks
    if (/^ALTER\s+TABLE\b/i.test(s)) {
      const tblMatch = s.match(/^ALTER\s+TABLE\s+(?:IF\s+EXISTS\s+)?(?:ONLY\s+)?([A-Za-z0-9_."]+)/i);
      const tbl = tblMatch ? tblMatch[1] : "target_table";

      // PG004: ADD CONSTRAINT CHECK / FOREIGN KEY without NOT VALID
      if (/\bADD\s+CONSTRAINT\b/i.test(s) && /\b(CHECK|FOREIGN\s+KEY)\b/i.test(s) && !/\bNOT\s+VALID\b/i.test(s)) {
        const cMatch = s.match(/\bADD\s+CONSTRAINT\s+([A-Za-z0-9_"]+)/i);
        const cname = cMatch ? cMatch[1] : "chk_name";
        push(
          "PG004",
          stmt,
          "Validating a CHECK or FOREIGN KEY constraint inline scans the full table under an exclusive lock.",
          `${s} NOT VALID;\nALTER TABLE ${tbl} VALIDATE CONSTRAINT ${cname};`
        );
      }

      // PG008: ADD PRIMARY KEY / UNIQUE without USING INDEX
      if (/\bADD\s+(CONSTRAINT\s+[A-Za-z0-9_"]+\s+)?(PRIMARY\s+KEY|UNIQUE)\b/i.test(s) && !/\bUSING\s+INDEX\b/i.test(s)) {
        push(
          "PG008",
          stmt,
          "Adding a PRIMARY KEY or UNIQUE constraint without USING INDEX builds the backing index while holding ACCESS EXCLUSIVE.",
          `CREATE UNIQUE INDEX CONCURRENTLY idx_${tbl.replace(/[^a-z0-9_]/gi, "")}_uniq ON ${tbl} (...);\nALTER TABLE ${tbl} ADD CONSTRAINT ... UNIQUE USING INDEX idx_${tbl.replace(/[^a-z0-9_]/gi, "")}_uniq;`
        );
      }

      // PG005: SET NOT NULL
      if (/\bSET\s+NOT\s+NULL\b/i.test(s)) {
        const colMatch = s.match(/\bALTER\s+(?:COLUMN\s+)?([A-Za-z0-9_"]+)\s+SET\s+NOT\s+NULL/i);
        const col = colMatch ? colMatch[1] : "col";
        push(
          "PG005",
          stmt,
          `SET NOT NULL on ${tbl}.${col} performs a full table scan under ACCESS EXCLUSIVE lock unless backed by a validated CHECK (${col} IS NOT NULL).`,
          `ALTER TABLE ${tbl} ADD CONSTRAINT ${tbl.replace(/[^a-z0-9_]/gi, "")}_${col.replace(/[^a-z0-9_]/gi, "")}_nn CHECK (${col} IS NOT NULL) NOT VALID;\nALTER TABLE ${tbl} VALIDATE CONSTRAINT ${tbl.replace(/[^a-z0-9_]/gi, "")}_${col.replace(/[^a-z0-9_]/gi, "")}_nn;`
        );
      }

      // PG006: ALTER COLUMN TYPE
      if (/\bALTER\s+(?:COLUMN\s+)?[A-Za-z0-9_"]+\s+(?:SET\s+DATA\s+)?TYPE\b/i.test(s)) {
        push(
          "PG006",
          stmt,
          "Changing a column data type frequently triggers a full table rewrite and index rebuild under ACCESS EXCLUSIVE lock.",
          `Use expand/contract: ADD COLUMN new_col <new_type>, dual-write/backfill in batches, validate constraints, then swap in application code.`
        );
      }

      // PG007: ADD COLUMN with volatile DEFAULT
      if (/\bADD\s+(?:COLUMN\s+)?/i.test(s) && /\bDEFAULT\b/i.test(s) && VOLATILE_DEFAULT_RE.test(s)) {
        push(
          "PG007",
          stmt,
          "A volatile DEFAULT expression (e.g. gen_random_uuid(), random(), clock_timestamp()) prevents PostgreSQL's fast metadata-only ADD COLUMN and rewrites the table.",
          `ADD COLUMN nullable without volatile DEFAULT, SET DEFAULT for new rows, backfill existing rows in batches, then add NOT NULL via NOT VALID CHECK constraint.`
        );
      }

      // PG013: RENAME TABLE / RENAME COLUMN
      if (/\bRENAME\s+(COLUMN|TO)\b/i.test(s)) {
        push(
          "PG013",
          stmt,
          "Renaming tables or columns breaks running application pods that still query the old identifier during rolling deploys.",
          "Use expand/contract: add new column/view, dual-write, deploy readers to new name, drop old object in a follow-up release."
        );
      }

      // PG014: DROP COLUMN
      if (/\bDROP\s+COLUMN\b/i.test(s)) {
        push(
          "PG014",
          stmt,
          "Dropping a column while older app code still runs SELECT * or references the column causes immediate query errors.",
          "Remove all application references and deploy first; drop the column only in a subsequent migration."
        );
      }
    }

    // PG011: TRUNCATE
    if (/^TRUNCATE\b/i.test(s)) {
      push(
        "PG011",
        stmt,
        "TRUNCATE takes an ACCESS EXCLUSIVE lock on the table and immediately deletes all rows.",
        "Delete rows in small batched DELETE transactions with sleeps, or swap a shadow table."
      );
    }

    // PG012: VACUUM FULL / CLUSTER
    if (/^(VACUUM\s+FULL|CLUSTER)\b/i.test(s)) {
      push(
        "PG012",
        stmt,
        "VACUUM FULL and CLUSTER rewrite the entire relation while holding ACCESS EXCLUSIVE lock.",
        "Use regular VACUUM or online repacking tools (e.g. pg_repack) instead of VACUUM FULL / CLUSTER."
      );
    }
  }

  if (requireTimeouts && hasDDL) {
    const firstStmt = statements[0] || { sql: "", line: 1 };
    if (!hasLockTimeout) {
      push(
        "PG009",
        firstStmt,
        "No SET lock_timeout detected before DDL. A blocked ALTER TABLE queues every incoming SELECT/UPDATE behind it.",
        "SET lock_timeout = '2s';"
      );
    }
    if (!hasStatementTimeout) {
      push(
        "PG010",
        firstStmt,
        "No SET statement_timeout detected before DDL migration.",
        "SET statement_timeout = '30s';"
      );
    }
  }

  const errorCount = findings.filter((f) => f.severity === "error").length;
  const warnCount = findings.filter((f) => f.severity === "warn").length;

  return {
    safe: errorCount === 0,
    statementCount: statements.length,
    errorCount,
    warnCount,
    hasLockTimeout,
    hasStatementTimeout,
    findings,
  };
}
