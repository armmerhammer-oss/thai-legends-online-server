#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";

const confirmed = process.argv.includes("--confirm-wipe-season1");
if (!confirmed) {
  console.error("Refusing to wipe Season 1 staging data without --confirm-wipe-season1");
  process.exit(1);
}

const dataDir = path.resolve(process.env.DATA_DIR || path.join(process.cwd(), "data"));
const targets = [
  "accounts.json",
  "server_state.json",
  "gm_audit.json",
  "economy_state.json",
];

let removed = 0;
for (const file of targets) {
  const full = path.join(dataDir, file);
  if (fs.existsSync(full)) {
    fs.rmSync(full, { force: true });
    removed += 1;
  }
}

const databaseUrl = String(process.env.DATABASE_URL || "").trim();
if (databaseUrl) {
  try {
    const pg = await import("pg");
    const Pool = pg.default?.Pool || pg.Pool;
    const pool = new Pool({ connectionString: databaseUrl });
    await pool.query(`
      TRUNCATE TABLE
        economy_ledger,
        server_events_claims,
        codex_entries,
        mailbox_items,
        direct_trades,
        market_listings,
        item_instances,
        characters,
        account_server_entitlements,
        accounts
      RESTART IDENTITY CASCADE;
    `);
    await pool.end();
    console.log("PostgreSQL Season 1 tables truncated cleanly.");
  } catch (err) {
    console.error(`PostgreSQL wipe failed: ${err.message}`);
    process.exit(1);
  }
}

console.log(`Season 1 wipe complete. Removed ${removed} local state file(s) from ${dataDir}.`);
