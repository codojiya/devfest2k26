import "dotenv/config";
import dotenv from "dotenv";
import fs from "fs";
import path from "path";
import { getPool } from "../lib/db";
import { ensureTicketPool } from "../lib/game-db";
import { SEED_WORDS } from "../lib/seed-words";

// Load .env.local if present (Next.js convention)
const envLocalPath = path.resolve(process.cwd(), ".env.local");
if (fs.existsSync(envLocalPath)) {
  dotenv.config({ path: envLocalPath, override: false });
}

export async function runMigrations(connectionString?: string): Promise<void> {
  const pool = getPool(connectionString);
  const migrationsDir = path.resolve(process.cwd(), "db", "migrations");
  const files = fs
    .readdirSync(migrationsDir)
    .filter((f) => f.endsWith(".sql"))
    .sort();

  for (const file of files) {
    const sql = fs.readFileSync(path.join(migrationsDir, file), "utf8");
    await pool.query(sql);
    console.log(`[migrate] applied ${file}`);
  }

  // Seed tech_words idempotently
  for (const word of SEED_WORDS) {
    await pool.query(
      `INSERT INTO tech_words (term, meaning, aliases, category, difficulty)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (term) DO UPDATE SET
         meaning = EXCLUDED.meaning,
         aliases = EXCLUDED.aliases,
         category = EXCLUDED.category,
         difficulty = EXCLUDED.difficulty`,
      [word.term, word.meaning, word.aliases, word.category, word.difficulty]
    );
  }
  console.log(`[migrate] seeded ${SEED_WORDS.length} tech_words`);

  // Ensure at least one open session exists if sessions table is empty
  const existing = await pool.query<{ id: string }>(`SELECT id FROM sessions LIMIT 1`);
  let sessionId = existing.rows[0]?.id;
  if (!sessionId) {
    const ins = await pool.query<{ id: string }>(
      `INSERT INTO sessions (status, stage, version) VALUES ('open', 'lobby', 1) RETURNING id`
    );
    sessionId = ins.rows[0].id;
    console.log(`[migrate] created initial open session`);
  }
  await ensureTicketPool(sessionId, 400);
  console.log(`[migrate] ensured 400-ticket pool for session ${sessionId}`);
}

async function main() {
  try {
    await runMigrations();
    const pool = getPool();
    await pool.end();
    process.exit(0);
  } catch (err) {
    console.error("[migrate] failed:", err);
    process.exit(1);
  }
}

if (require.main === module) {
  main();
}
