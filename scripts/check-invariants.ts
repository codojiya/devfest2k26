import "dotenv/config";
import dotenv from "dotenv";
import path from "path";
import fs from "fs";
import { getPool } from "../lib/db";
import { isValidTicket } from "../lib/housie";
import type { TicketGrid } from "../lib/types";

const envLocalPath = path.resolve(process.cwd(), ".env.local");
if (fs.existsSync(envLocalPath)) {
  dotenv.config({ path: envLocalPath, override: false });
}

async function main() {
  const connectionString =
    process.env.TEST_DATABASE_URL || process.env.DATABASE_URL;
  const pool = getPool(connectionString);
  const failures: string[] = [];

  try {
    // 1. One winner per prize per session
    const dupPrizes = await pool.query(
      `SELECT session_id, prize_code, COUNT(*) AS cnt
       FROM prize_winners
       GROUP BY session_id, prize_code
       HAVING COUNT(*) > 1`
    );
    if ((dupPrizes.rowCount ?? 0) > 0) {
      failures.push(`Duplicate prize_code winners found: ${JSON.stringify(dupPrizes.rows)}`);
    }

    // 2. One prize per participant per session
    const dupParticipantPrizes = await pool.query(
      `SELECT session_id, participant_id, COUNT(*) AS cnt
       FROM prize_winners
       GROUP BY session_id, participant_id
       HAVING COUNT(*) > 1`
    );
    if ((dupParticipantPrizes.rowCount ?? 0) > 0) {
      failures.push(
        `Participant won multiple prizes: ${JSON.stringify(dupParticipantPrizes.rows)}`
      );
    }

    // 3. One round_winner per round
    const dupRoundWinners = await pool.query(
      `SELECT round_id, COUNT(*) AS cnt
       FROM round_winner
       GROUP BY round_id
       HAVING COUNT(*) > 1`
    );
    if ((dupRoundWinners.rowCount ?? 0) > 0) {
      failures.push(`Multiple round_winner rows: ${JSON.stringify(dupRoundWinners.rows)}`);
    }

    // 4. Every round with a round_winner has status = 'matched'
    const unmatchedWinners = await pool.query(
      `SELECT rw.round_id, r.status
       FROM round_winner rw
       JOIN tech_rounds r ON r.id = rw.round_id
       WHERE r.status <> 'matched'`
    );
    if ((unmatchedWinners.rowCount ?? 0) > 0) {
      failures.push(
        `Round has winner but status != matched: ${JSON.stringify(unmatchedWinners.rows)}`
      );
    }

    // 5. No ticket with premarked_count > 4 or < 0, and all grids valid
    const badPremarked = await pool.query(
      `SELECT id, premarked_count FROM tickets WHERE premarked_count > 4 OR premarked_count < 0`
    );
    if ((badPremarked.rowCount ?? 0) > 0) {
      failures.push(`Invalid premarked_count: ${JSON.stringify(badPremarked.rows)}`);
    }

    const ticketsRes = await pool.query<{ id: string; grid: TicketGrid }>(
      `SELECT id, grid FROM tickets`
    );
    for (const row of ticketsRes.rows) {
      if (!isValidTicket(row.grid)) {
        failures.push(`Invalid ticket grid structure: ${row.id}`);
        break;
      }
    }

    if (failures.length > 0) {
      console.error("INVARIANT CHECK FAILED:");
      for (const f of failures) console.error(" -", f);
      process.exit(1);
    }

    console.log(
      `INVARIANT CHECK PASSED (${ticketsRes.rowCount} tickets verified, 0 violations)`
    );
  } finally {
    await pool.end();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
