# Manual Testing & Smoke Checklist

## 1. Automated Verification

Run all unit and integration tests (uses `TEST_DATABASE_URL` if set, otherwise `DATABASE_URL`):
```bash
npm test
```

Run production build and linter:
```bash
npm run lint
npm run build
```

Run the 500-phone load simulation against a running `next start` server:
```bash
npm run start
# In another terminal:
npm run simulate
npm run check-invariants
```

## 2. Manual Phone Smoke Test (via Tunnel)

1. Start the production server locally:
   ```bash
   npm run build
   npm run start
   ```
2. Expose `localhost:3000` with a tunnel (e.g., `npx cloudflared tunnel --url http://localhost:3000` or `ngrok http 3000`).
3. Open the tunnel URL on a real mobile phone:
   - Verify the single-color background, Growsphere logo, white card, and Join button fit cleanly on mobile (no horizontal scroll).
   - Enter your name and tap **Join**. Refresh the page and confirm you stay logged in and land directly in the Lobby.
4. On your laptop, open `/devkanojiya` and log in with `ADMIN_KEY`.
   - Verify `/admin` returns 404.
   - Verify `/screen` in another tab shows the QR code and live participant count.
5. **Part A**:
   - Click **Part A** -> **Start Part A Round**.
   - Assign your phone as contestant -> **Start Timer**.
   - Confirm your phone shows the secret word and meaning (no guess box).
   - Open a second browser/incognito phone, join, and verify it shows the guess input + Match button (no word). Submit the word and confirm it wins immediately and freezes the timer.
6. **Part B**:
   - Click **Part B** -> **Start Part B Round**, assign the second phone as player, **Start Timer**.
   - Confirm the player sees only the guess box, while your first phone sees the word + meaning + live guess feed.
   - Confirm `/screen` does NOT show the secret word.
7. **Part C (Housie)**:
   - Click **Part C**. Confirm the phone shows "Generating your ticket..." for ~3s and then displays a 3x9 ticket.
   - Click **Call Next Number** a few times. Confirm numbers auto-mark on the ticket.
   - Test **Undo Last** and confirm the last number unmarks.
