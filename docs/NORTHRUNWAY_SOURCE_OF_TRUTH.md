# NorthRunway — Project Home & Source of Truth

> **Canonical Notion Page:** https://app.notion.com/p/442c68ac4d29814a961fcde553fa09e9?pvs=204 (`442c68ac-4d29-814a-961f-cde553fa09e9`)
> **Agent Skill:** [`.agents/skills/north-runway/SKILL.md`](../.agents/skills/north-runway/SKILL.md)
> **Keep in sync:** When code architecture, rules, or roadmap changes, update both this file and the Notion page together.

## Overview & Goals
- **App Name:** NorthRunway (formerly `nestegg.org`)
- **Primary Engine:** Real historical Canadian Vanguard ETFs (`1985–2024` Modern Global Cycle, 40 yrs) + Statistics Canada CPI + CRA Tax/RRIF/CPP/OAS rules + Markov Regime-Switching Monte Carlo.
- **Core Goal:** Automatically tell the user *how to invest and withdraw* across **TFSA / RRSP / Non-Reg** to hit milestones (`$3M Comfort`, `$5M No-Worry`, `$10M Generational`), never drop below principal in the worst 10% (`P10 ≥ Principal`), and optimize end-of-life legacy (People ↔ Charity ratio).
- **Dev Server Port:** Always run on port **`4201`** (`.\start-frontend.ps1 -Port 4201`) — port `4200` is reserved for the chess app.

## Architecture & File Map
| Area | File | Responsibility |
| :--- | :--- | :--- |
| Market Data | `demo-client/src/app/services/vanguard-etfs.ts` | 40-yr `1985–2024` CAD returns (`VFV`, `VCN`, `VEQT` w/ MSCI EAFE, `VGRO`, `VBAL`, `VCNS`, yield-normalized `VAB`/`VSC`) + Canada CPI + `HISTORICAL_WINDOWS` |
| CRA & Estate Rules | `demo-client/src/app/services/canadian-retirement-rules.ts` | Statutory RRIF 71+ minimums, CPP (`60/65/70`), OAS (`65/70` + age-75 `+10%`), 15% OAS clawback, `CVaR-10%`, Max Drawdown, Pareto Frontier, Terminal Estate In-Kind Charity Solver |
| Quant Engines | `demo-client/src/app/services/north-runway-engines.ts` | Real/Nominal dollars, Guyton-Klinger guardrails, Markov Regime-Switching bootstrap, Tax-Loss Harvesting, Couple Pension Splitting (ITA s. 60.03), CPP/OAS optimizer, Max Safe Spend solver, Backward Induction SDP |
| Optimizer Core | `demo-client/src/app/services/rl-optimizer.service.ts` | Unbiased ETF permutation search, Dynamic Milestone Glidepath, Goal-Based optimizer, Legacy Estate optimizer, Density Cloud (`P2.5 / P10 / P25 / P50 / P75 / P90 / P97.5`), MPC & RL (`policy.onnx`) |
| Run History | `demo-client/src/app/services/run-history.service.ts` | Silently saves up to 100 unique runs to `localStorage` (`northrunway_run_history_v1`) |
| Left Sidebar UI | `demo-client/src/app/userinput/` | Grouped dark fintech cards: **You** (`Single/Married`, Province, Age, Life Exp `80`, Income, Spend), **Accounts**, **Assumptions** (Deterministic only), **Goals & Safety** (`Target`, `By Year`, `P10 ≥ Principal`) |
| Right Pane UI | `demo-client/src/app/chart/` & `demo-client/src/app/rl-optimizer/` | Single top bar: **Optimizer** (`Stochastic` default / `Deterministic` / `Self`) + **Projections** (`Burndown` / `Goal & Safety` or `Volatility` / `Monte Carlo`); Auto-Plan ETF strip; `Today's $ / Future $` toggle; Auto-log smooth 95% fan chart with left-aligned goal age pills |
| ML Backend | `ml_backend/` | Rust (`PyO3`/`rayon`) + PyTorch PPO (RTX 3050 CUDA) → `policy.onnx` FastAPI server |

## Key Design Decisions
- **1985–2024 Default Window:** Avoids pre-1985 stagflation, the 2000 dot-com peak, and the 2010 GFC bottom. Weighted default baseline: `9.2%` return / `2.5%` inflation / `3.1%` dividend yield.
- **Unbiased Asset Location:** Never hardcode high-risk assets in TFSA or bonds in RRSP; the optimizer searches all permutations.
- **Show Best Only:** Always run all strategies under the hood, but display only the single winning strategy by default (runner-ups behind a toggle).
- **RL vs. Dynamic MPC:** Dynamic MPC matches or beats RL with zero training overhead and exact bracket math; RL (`policy.onnx`) is kept as a fast benchmark/accelerator.
- **Surplus Handling (`Legacy & Giving`):** Only appears when money doesn't run out and user presses the green **Optimize Legacy & Giving** button.
- **Chart Clarity:** Auto-switches to logarithmic scale above `$10M` with clean ticks (`$1M/$2M/$3M/$5M/$10M/$20M/$50M`), smooth `Median + Top 5% (P97.5) + Bottom 5% (P2.5)` bands, and left-aligned milestone age pills (`$3M Comfort`, `$5M No-Worry`, `$10M Generational`).

## Verified Tests
- `demo-client/tests/north-runway-engines.test.ts` — **8/8 passing**
- `demo-client/tests/canadian-retirement-rules.test.ts` — **10/10 passing**
- `ml_backend/tests/` (`pytest`) — **21 passed, 1 skipped** (`rustc`/`cargo` not installed on PATH)

## Roadmap / Open Tasks
- [x] Real `1985–2024` global Vanguard ETFs + Canada CPI
- [x] Worst-10% Principal Guard (`P10 ≥ Starting Principal`) + Pareto Efficient Frontier
- [x] CRA RRIF 71+, CPP/OAS timing optimizer, 15% OAS clawback
- [x] Legacy & Charitable Bequest Optimizer (in-kind 0% CG + death credit routing)
- [x] Max Safe Spend (Rigid vs. Guyton-Klinger), Markov Regime-Switching, Couple Splitting, Backward Induction SDP
- [x] Rebrand to **NorthRunway** + clean sidebar & single-nav-bar UX
- [ ] Add interactive **Surplus Goal** picker (`Spend More` / `Min Volatility` / `Pass More On`) on the surplus screen
- [ ] Add full two-spouse balance inputs (separate TFSA/RRSP/ACB) when `Married` is selected
- [ ] Add optional real backend SQLite/API sync for `RunHistoryService` across browsers/devices
