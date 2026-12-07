import readline from "node:readline";
import { lintMigrationSQL, RULES } from "./linter.mjs";

const PROTOCOL_VERSION = "2024-11-05";
const SERVER_INFO = { name: "pg-migration-lint-mcp", version: "1.0.0" };

const TOOLS = [
  {
    name: "pg_lint_migration",
    description:
      "Analyze a PostgreSQL SQL migration script for production lock hazards (PG001-PG014), reporting lock levels and safe zero-downtime expand/contract rewrites.",
    inputSchema: {
      type: "object",
      properties: {
        sql: { type: "string", description: "SQL migration script contents." },
        requireTimeouts: { type: "boolean", description: "Warn if SET lock_timeout / SET statement_timeout are missing (default true)." },
      },
      required: ["sql"],
    },
  },
  {
    name: "pg_list_lock_rules",
    description: "List all 14 PostgreSQL zero-downtime migration lock-hazard rules supported by pg-migration-lint-mcp.",
    inputSchema: { type: "object", properties: {} },
  },
];

export function createMcpHandler() {
  return async function handleMessage(msg) {
    if (!msg || typeof msg !== "object") return null;
    const { id, method, params = {} } = msg;
    if (method === "notifications/initialized" || method === "notifications/cancelled") return null;

    if (method === "initialize") {
      return {
        jsonrpc: "2.0",
        id,
        result: { protocolVersion: PROTOCOL_VERSION, capabilities: { tools: {} }, serverInfo: SERVER_INFO },
      };
    }
    if (method === "ping") return { jsonrpc: "2.0", id, result: {} };
    if (method === "tools/list") return { jsonrpc: "2.0", id, result: { tools: TOOLS } };

    if (method === "tools/call") {
      const { name, arguments: args = {} } = params;
      if (name === "pg_lint_migration") {
        const res = lintMigrationSQL(String(args.sql || ""), {
          requireTimeouts: args.requireTimeouts !== false,
        });
        return {
          jsonrpc: "2.0",
          id,
          result: {
            content: [{ type: "text", text: JSON.stringify(res, null, 2) }],
            isError: false,
          },
        };
      }
      if (name === "pg_list_lock_rules") {
        return {
          jsonrpc: "2.0",
          id,
          result: {
            content: [{ type: "text", text: JSON.stringify({ rules: RULES }, null, 2) }],
            isError: false,
          },
        };
      }
      return { jsonrpc: "2.0", id, error: { code: -32601, message: `Unknown tool: ${name}` } };
    }

    return { jsonrpc: "2.0", id, error: { code: -32601, message: `Method not found: ${method}` } };
  };
}

export function startStdioServer() {
  const handle = createMcpHandler();
  const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
  rl.on("line", async (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    let parsed;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }) + "\n");
      return;
    }
    const resp = await handle(parsed);
    if (resp) process.stdout.write(JSON.stringify(resp) + "\n");
  });
}
