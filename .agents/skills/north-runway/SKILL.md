---
name: north-runway
description: Source-of-truth engineering guide, architecture rules, and Notion sync workflow for NorthRunway (Canadian Retirement Strategy Optimizer). Load whenever developing, debugging, testing, or documenting NorthRunway or syncing docs with Notion.
---

# NorthRunway — Project Skill & Single Source of Truth

- **Project Name:** NorthRunway (formerly `nestegg.org`)
- **Repository Root:** `demo-client/` (Angular 17 frontend) + `ml_backend/` (Rust/PyO3 + PyTorch PPO + ONNX FastAPI)
- **Canonical Notion Project Home:** [NorthRunway — Project Home & Source of Truth](https://app.notion.com/p/442c68ac4d29814a961fcde553fa09e9?pvs=204)
- **Notion Page ID:** `442c68ac-4d29-814a-961f-cde553fa09e9`
- **Local Repo Mirror:** `docs/NORTHRUNWAY_SOURCE_OF_TRUTH.md`

## Non-Negotiable Rules & Invariants
1. **Dev Server Port `4201`:** Always start the Angular dev server with `.\start-frontend.ps1 -Port 4201` (`http://localhost:4201/`). **Never use port `4200`** (reserved for the chess app).
2. **Unbiased Asset Location:** Never hardcode high-risk assets in TFSA or bonds in RRSP; optimizers must search permutations and discover the best placement from real data.
3. **Real Historical Data Default:** Default simulation uses `1985–2024` Modern Global Cycle Vanguard ETF returns + Statistics Canada CPI (`9.2%` return / `2.5%` inflation / `3.1%` dividend baseline).
4. **Show Best Only:** Run all strategies under the hood, but display **only the single winning strategy** by default (runner-ups behind a toggle).
5. **UI Structure:**
   - Top bar has **only 2 sections**: **Optimizer** (`Stochastic` default | `Deterministic` | `Self`) and **Projections** (`Burndown` | `Goal & Safety` for Stochastic; `Burndown` | `Volatility` | `Monte Carlo` for Deterministic/Self).
   - Left sidebar holds all inputs in elevated cards (`You` w/ `Single/Married` toggle, `Accounts`, `Assumptions` [Deterministic only], `Goals & Safety`).
   - **Legacy & Giving** slider only renders when money doesn't run out and the user clicks **Optimize Legacy & Giving**.
   - **Run History** saves silently to `localStorage` (`northrunway_run_history_v1`) with no clutter bar.
   - Burndown chart defaults to smooth **Median + Top 5% (P97.5) + Bottom 5% (P2.5)** bands, auto-switches to **Log Scale** above `$10M`, and draws left-aligned goal age pills (`$3M Comfort`, `$5M No-Worry`, `$10M Generational`).
6. **Life Expectancy Default:** `80` (project to Age 80 by default, not Age 100 or 134).

## Key Files
- `demo-client/src/app/services/vanguard-etfs.ts` — 40-yr `1985–2024` Vanguard ETFs & Canada CPI
- `demo-client/src/app/services/canadian-retirement-rules.ts` — CRA RRIF 71+, CPP/OAS, 15% OAS clawback, CVaR-10%, Pareto Frontier, In-Kind Charity Terminal Estate solver
- `demo-client/src/app/services/north-runway-engines.ts` — Real/Nominal dollars, Guyton-Klinger guardrails, Markov Regime-Switching bootstrap, Tax-Loss Harvesting, Couple Pension Splitting, CPP/OAS optimizer, Max Safe Spend solver, Backward Induction SDP
- `demo-client/src/app/services/rl-optimizer.service.ts` — Core stochastic simulation, Goal/Legacy optimizers, density cloud (`p025..p975`), MPC & RL (`policy.onnx`)
- `demo-client/src/app/services/run-history.service.ts` — Silent `localStorage` run history (max 100 unique runs)

## Verification Commands
```powershell
# Frontend unit tests (18 tests)
cd demo-client
npx tsc tests/north-runway-engines.test.ts tests/canadian-retirement-rules.test.ts --module commonjs --target es2022 --moduleResolution node --esModuleInterop --outDir .test-out
node .test-out/tests/north-runway-engines.test.js
node .test-out/tests/canadian-retirement-rules.test.js
Remove-Item -Recurse -Force .test-out

# ML backend tests
python -m pytest ml_backend/tests -v

# Dev server (always port 4201)
.\start-frontend.ps1 -Port 4201
```

## One-Source-of-Truth Sync Protocol (Repo ↔ Notion)
To prevent drift between GitHub and Notion on any machine:
1. **On a new computer:** `git clone` automatically brings `.agents/skills/north-runway/SKILL.md` and `docs/NORTHRUNWAY_SOURCE_OF_TRUTH.md`. Connect the Notion MCP plugin once and your agent immediately has full access to page `442c68ac-4d29-814a-961f-cde553fa09e9`.
2. **After completing a major feature or decision:** Ask the agent to *"sync NorthRunway docs & Notion"*. The agent MUST:
   - Update `docs/NORTHRUNWAY_SOURCE_OF_TRUTH.md` and this `SKILL.md` if any invariant/file changed.
   - Fetch Notion page `442c68ac-4d29-814a-961f-cde553fa09e9` and update it via `notion-update-page` to match `docs/NORTHRUNWAY_SOURCE_OF_TRUTH.md` verbatim.
   - Treat `docs/NORTHRUNWAY_SOURCE_OF_TRUTH.md` (git) as authoritative for code/test facts and the Notion page as authoritative for roadmap tasks & notes.

## Commit & Screenshot Protocol
1. **One Change = One Commit:** Keep git history atomic — make a separate, focused commit for each discrete feature, bug fix, or UI tweak rather than bundling unrelated changes together.
2. **Screenshot on Every Commit:** Before committing UI changes, capture a fresh screenshot of `http://localhost:4201/` into `docs/screenshots/<YYYY-MM-DD>_<short-slug>.png` (or overwrite `docs/screenshots/latest.png` + timestamped copy) and include it in the commit so visual regressions are immediately traceable in git history.


### Design Note: Left-Only Scrolling (Desktop)
- **Right Pane Is Never Scrollable (`min-width: 1025px`):** The outer viewport (`html`, `body`, `app-root`) and the right-hand output pane (`.output-wrapper`, `app-displaywindow`, tab cards) must **never** scroll or display a vertical scrollbar on desktop. Always size right-side chart cards to fit inside `calc(100vh - 50px)`.
- **Left Sidebar Only:** Only `.input-col-pane` scrolls independently (with hidden scrollbar styling) so the user can browse all input cards while keeping the charts pinned in view.

### Design Note: Chart Reference Labels (Always Left of Y-Axis)
- **Strict Left-of-Axis Placement:** All horizontal reference-line labels (Goals, Safety Floor, Max DD / Bottom n% case) **must** be rendered strictly to the **left** of the Y-axis (`area.left - 8`, `textAlign: 'right'`), **never** inside the plot area. Use two compact stacked lines when a label is long so it stays readable without clipping.
