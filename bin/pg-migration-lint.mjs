#!/usr/bin/env node
import fs from "node:fs";
import { lintMigrationSQL } from "../src/linter.mjs";

const args = process.argv.slice(2);
const asJson = args.includes("--json");
const noTimeoutWarn = args.includes("--no-timeout-warn");
const fileArg = args.find((a) => !a.startsWith("-"));

const sql = fileArg ? fs.readFileSync(fileArg, "utf8") : fs.readFileSync(0, "utf8");
const report = lintMigrationSQL(sql, { requireTimeouts: !noTimeoutWarn });

if (asJson) {
  console.log(JSON.stringify(report, null, 2));
} else {
  console.log(
    `pg-migration-lint: ${report.safe ? "PASS" : "FAIL"} (${report.statementCount} statements, ${report.errorCount} errors, ${report.warnCount} warnings)`
  );
  for (const f of report.findings) {
    console.log(`  [${f.severity.toUpperCase()}] ${f.ruleId} (line ${f.line}, ${f.lock}): ${f.title}`);
    console.log(`    Fix: ${f.safeRewrite.replace(/\n/g, " | ")}`);
  }
}

process.exit(report.safe ? 0 : 1);
