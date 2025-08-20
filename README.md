# My To-Do + Canvas (bundle)

## What’s inside

- `canvas-sync/`
  - `scripts/login.ts`: one-time headed login (handles Duo), saves cookies to `auth/canvas-state.json`
  - `scripts/sync.ts`: pulls courses + assignments via Canvas API (authenticated via saved cookies)
  - `scorer/score-difficulty.ts`: downloads assignment PDFs, extracts text, calls Gemini to score difficulty
- `todo-webapp/`
  - Next.js app with:
    - **Update** button → runs `canvas-sync` sync
    - **Get Difficulty** → runs scorer
    - Sort toggle (Difficulty / Due date)
    - Difficulty chip & details drawer

## One-time setup

```bash
cd canvas-sync
cp .env.example .env
# put your CANVAS_USERNAME, CANVAS_PASSWORD, GEMINI_API_KEY
pnpm i || npm i
pnpm exec playwright install || npx playwright install
pnpm run login    # headed browser opens; approve Duo
```

## Start the webapp

```bash
cd ../todo-webapp
cp .env.example .env   # CANVAS_SYNC_DIR defaults to ../canvas-sync
pnpm i || npm i
pnpm run dev || npm run dev
# open http://localhost:3000
```

## Usage

- Click **Update** → pulls courses & assignments to `canvas-sync/canvas_assignments.json`
- Click **Get Difficulty** → downloads PDFs, extracts text, calls Gemini; updates the same JSON
- Toggle sort between **Difficulty** and **Due date**
- Click a row to see **rationale, skills, risky pages**

## Notes

- Auth cookies saved at `canvas-sync/auth/canvas-state.json` are reused for both sync and scoring. If they expire, re-run `pnpm run login` once.
- The scorer normalizes Canvas links to `/api/v1/files/:id?download=1` and de-dupes file IDs.
- PDF text: `pdf-parse` first, `pdfjs-dist` (legacy) fallback.
