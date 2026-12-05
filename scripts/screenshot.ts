import "dotenv/config";
import dotenv from "dotenv";
import fs from "fs";
import path from "path";
import { chromium } from "playwright";

const envLocalPath = path.resolve(process.cwd(), ".env.local");
if (fs.existsSync(envLocalPath)) {
  dotenv.config({ path: envLocalPath, override: false });
}

const BASE_URL = process.env.BASE_URL || "http://localhost:3000";
const ADMIN_KEY = process.env.ADMIN_KEY;

async function main() {
  if (!ADMIN_KEY) throw new Error("ADMIN_KEY is required");
  const outDir = path.resolve(process.cwd(), "reports", "screens");
  fs.mkdirSync(outDir, { recursive: true });

  const browser = await chromium.launch();
  try {
    // 1. Verify /admin returns 404
    const ctxCheck = await browser.newContext();
    const pCheck = await ctxCheck.newPage();
    const admin404 = await pCheck.goto(`${BASE_URL}/admin`);
    if (admin404?.status() !== 404) {
      throw new Error(`Expected /admin to return 404, got ${admin404?.status()}`);
    }
    console.log("Verified /admin returns 404");
    await ctxCheck.close();

    // 2. Admin context (360px mobile)
    const adminCtx = await browser.newContext({
      viewport: { width: 360, height: 800 },
    });
    const adminPage = await adminCtx.newPage();
    await adminPage.goto(`${BASE_URL}/devkanojiya`);
    await adminPage.fill('input[type="password"]', ADMIN_KEY);
    await adminPage.click('button[type="submit"]');
    await adminPage.waitForSelector('button:has-text("Part A")');

    // Reset game
    await adminPage.click('button:has-text("New Game / Reset")');
    await adminPage.click('button:has-text("Confirm Reset")');
    await adminPage.waitForTimeout(500);

    // 3. Audience context (360px mobile)
    const audCtx = await browser.newContext({
      viewport: { width: 360, height: 800 },
    });
    const audPage = await audCtx.newPage();
    await audPage.goto(`${BASE_URL}/`);
    await audPage.waitForSelector('input[placeholder="Enter your name"]');
    await audPage.screenshot({ path: path.join(outDir, "01-join.png") });

    // Join as audience player
    await audPage.fill('input[placeholder="Enter your name"]', "Rohan");
    await audPage.click('button:has-text("Join")');
    await audPage.waitForSelector('text="Waiting for the game to start"');
    await audPage.screenshot({ path: path.join(outDir, "02-lobby.png") });

    // 4. Part A: Start round & capture audience + admin
    await adminPage.click('button:has-text("Part A")');
    await adminPage.click('button:has-text("Start Part A Round")');
    await adminPage.waitForSelector('button:has-text("Start Timer")');
    await adminPage.click('button:has-text("Start Timer")');
    await adminPage.waitForTimeout(400);
    await adminPage.screenshot({ path: path.join(outDir, "06-admin.png") });

    await audPage.waitForSelector('text="PART A: EXPLAIN"', { timeout: 10000 });
    await audPage.screenshot({ path: path.join(outDir, "03-part-a.png") });

    // 5. Part B: Switch to Part B
    await adminPage.click('button:has-text("Part B")');
    await adminPage.click('button:has-text("Start Part B Round")');
    await adminPage.waitForSelector('button:has-text("Start Timer")');
    await adminPage.click('button:has-text("Start Timer")');
    await audPage.waitForSelector('text="PART B: GUESS"', { timeout: 10000 });
    await audPage.screenshot({ path: path.join(outDir, "04-part-b.png") });

    // 6. Part C: Switch to Part C & call a number
    await adminPage.click('button:has-text("Part C")');
    await adminPage.waitForSelector('button:has-text("Call Next Number")');
    await adminPage.click('button:has-text("Call Next Number")');
    await audPage.waitForSelector('text="PART C: HOUSIE"', { timeout: 10000 });
    await audPage.waitForSelector(".grid.grid-cols-9", { timeout: 10000 });
    await audPage.screenshot({ path: path.join(outDir, "05-part-c.png") });

    // 7. Stage display /screen (360px & 1280px)
    const stageCtx = await browser.newContext({
      viewport: { width: 1280, height: 720 },
    });
    const stagePage = await stageCtx.newPage();
    await stagePage.goto(`${BASE_URL}/screen`);
    await stagePage.waitForSelector('text="Part C: Housie"', { timeout: 10000 });
    await stagePage.screenshot({ path: path.join(outDir, "07-stage.png") });

    console.log(`Saved screenshots to ${outDir}`);
  } finally {
    await browser.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
