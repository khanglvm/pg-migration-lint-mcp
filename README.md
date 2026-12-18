# pg-migration-lint-mcp
[![Indexed on TensorBlock MCP Index](https://mcp-index.tensorblock.co/v1/servers/github-khanglvm-pg-migration-lint-mcp-4591b6b6/badge.svg)](https://www.tensorblock.co/mcp/servers/github-khanglvm-pg-migration-lint-mcp-4591b6b6)


Zero-dependency PostgreSQL migration lock linter, safe expand/contract rewrite advisor, and Model Context Protocol (MCP) server. Runs as a CI command-line tool or stdio MCP server on Node.js 20+ with no external npm packages.

## Quick start

Prerequisites: Node.js 20 or newer.

1. Clone the repository:

```bash
git clone https://github.com/khanglvm/pg-migration-lint-mcp.git
cd pg-migration-lint-mcp
```

2. Run the unit tests and the 21-hazard benchmark:

```bash
npm test
npm run bench
```

Measured on Node.js v24.21.0: `5/5` tests passing, `21/21 (100.0%)` lock hazards caught, `0/6` false positives on safe migrations, `1.9 us/migration` average latency.

3. Lint any SQL migration file or stdin in CI:

```bash
node ./bin/pg-migration-lint.mjs migrations/0042_add_user_index.sql
# JSON output for GitHub Actions / CI gates:
cat migrations/0042_add_user_index.sql | node ./bin/pg-migration-lint.mjs --json
```

The CLI exits with code `0` when zero `error`-severity lock hazards are found and `1` otherwise.

## Rules checked (`PG001`-`PG014`)

| Rule | Severity | PostgreSQL lock / risk | Safe alternative |
| --- | --- | --- | --- |
| `PG001` | error | `SHARE` (`CREATE INDEX`) | `CREATE INDEX CONCURRENTLY` |
| `PG002` | error | `ACCESS EXCLUSIVE` (`DROP INDEX`) | `DROP INDEX CONCURRENTLY` |
| `PG003` | error | Runtime error (`SQLSTATE 25001`) | Run `CONCURRENTLY` outside explicit `BEGIN/COMMIT` |
| `PG004` | error | `ACCESS EXCLUSIVE` (`ADD CONSTRAINT CHECK/FK`) | `ADD CONSTRAINT ... NOT VALID` then `VALIDATE CONSTRAINT` |
| `PG005` | error | `ACCESS EXCLUSIVE` (`SET NOT NULL`) | Validated `CHECK (col IS NOT NULL) NOT VALID` first |
| `PG006` | error | `ACCESS EXCLUSIVE` (`ALTER COLUMN TYPE`) | Expand/backfill/swap column migration |
| `PG007` | error | `ACCESS EXCLUSIVE` (volatile `DEFAULT`) | Nullable column, batch backfill, then `NOT VALID` check |
| `PG008` | error | `ACCESS EXCLUSIVE` (`ADD PRIMARY KEY/UNIQUE`) | Build unique index concurrently, then `USING INDEX` |
| `PG009` | warn | Lock queue amplification | Prepend `SET lock_timeout = '2s';` |
| `PG010` | warn | Unbounded DDL runtime | Prepend `SET statement_timeout = '30s';` |
| `PG011` | error | `ACCESS EXCLUSIVE` (`TRUNCATE`) | Batched `DELETE` or shadow-table swap |
| `PG012` | error | `ACCESS EXCLUSIVE` (`VACUUM FULL`/`CLUSTER`) | Regular `VACUUM` or online repacking (`pg_repack`) |
| `PG013` | warn | Rolling deploy breakage (`RENAME`) | Expand/contract dual-read transition |
| `PG014` | warn | Rolling deploy breakage (`DROP COLUMN`) | Remove app references in an earlier deploy |

## MCP client configuration

Add to Claude Desktop, Cursor, or any stdio MCP host so coding agents lint generated DDL before proposing migrations:

```json
{
  "mcpServers": {
    "pg-migration-lint": {
      "command": "node",
      "args": ["/absolute/path/to/pg-migration-lint-mcp/bin/pg-migration-lint-mcp.mjs"]
    }
  }
}
```

Tools exposed: `pg_lint_migration` and `pg_list_lock_rules`.

## Glama MCP server listing

Inspect this server on [Glama MCP Servers](https://glama.ai/mcp/servers/khanglvm/pg-migration-lint-mcp) to browse its tools, check its quality score, or test it online with [MCP Inspector](https://glama.ai/mcp/inspector).

## License

MIT. See [LICENSE](LICENSE).

---

### More developer and creator kits
- **[pg-readonly-guard-mcp](https://github.com/khanglvm/pg-readonly-guard-mcp)** - Zero-dependency 5-layer read-only PostgreSQL MCP server and SQL guardrail (32/32 bypasses blocked at 1.6 us/query)
- **[DevCraft Studio Bundle ($45)](https://whop.com/khang-le/devcraft-studio-bundle-soniclaunch-pro-shaderloop-pro/)** - SonicLaunch Pro + ShaderLoop Pro combined
- **[3D Creator Studio Bundle ($59)](https://whop.com/khang-le/3d-creator-studio-bundle-studiolume-terrakit-formaprops/)** - StudioLume Pro + TerraKit Pro + FormaProps Pro together
- **[ClipVault Free Starter ($0)](https://whop.com/khang-le/clipvault-free-starter-48khz-editing-sfx-music-pack/)** - Free MIT 48 kHz editing SFX and music beds starter pack
