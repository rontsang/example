# nest egg tax & rl optimizer

client-side canadian retirement tax optimizer with reinforcement learning, dynamic mpc, and asset-location strategy simulation.

---

## architecture

### what the system solves

- optimizes annual withdrawals across tfsa, rrsp, and non-reg accounts
- models federal + 13 provincial tax brackets, dividend credits, and 50% capital gains
- tests plans under random market volatility and asset-location buckets
- compares rrsp-to-tfsa shifting and crash guardrails to reduce variance

### system components

| layer | technology | role |
| :--- | :--- | :--- |
| frontend ui | angular 17 + chart.js | burndown, density cloud, annual use & playbook |
| deterministic solver | typescript (`local-optimizer.service.ts`) | recursive multi-stage shrinking-window search |
| rl inference (web) | embedded 20-feature mlp | zero-latency browser policy (`20->128->128->16`) |
| ml training backend | rust (`pyo3`/`rayon`) + pytorch ppo | vectorized rollouts on rtx 3050 + onnx export |
| api server | fastapi + onnx runtime | stochastic, dynamic mpc & compare endpoints |

---

## tax & portfolio physics

### account tax treatments

| account | tax on withdrawal | growth treatment | ideal asset role |
| :--- | :--- | :--- | :--- |
| tfsa | 0% tax-free | compounds tax-free | high-growth equities (8% / 16% vol) |
| rrsp | 100% ordinary income | tax-deferred | safe bonds / fixed income (4% / 4% vol) |
| non-reg | 50% of capital gain | dividend tax credit | core equities (6.5% / 12% vol) |

### annual simulation loop

- draws correlated equity shock and low-correlation bond shock yearly
- updates non-reg capital gains; losses reduce gains before cost basis
- runs reverse-tax solver (`get_pre_tax_withdrawals`) to hit after-tax spend
- refreshes $7,000 tfsa room plus prior-year withdrawals on jan 1

---

## optimization engines

### three optimization levels

| method | adapts yearly | models volatility | strengths |
| :--- | :--- | :--- | :--- |
| static deterministic | no (year-0 plan) | no (0% vol) | sub-1% tax precision under steady returns |
| dynamic mpc | yes (yearly) | no (future 0% vol) | exact balance-reactive re-optimization |
| stochastic rl (ppo) | yes (20 features) | yes (random crashes) | millisecond inference + risk-aware buffering |

### when rl beats static deterministic

- pros: under uniform lockstep returns, static deterministic is within 0.15% of optimal
- pros: with safe rrsp bonds vs. volatile tfsa equities, adaptive policies avoid selling crashed stocks
- cons: 16-action grids lose ~0.1% precision vs. continuous search over 60+ years
- cons: dynamic mpc needs quantized tabulation to stay fast across 1,000 paths

---

## strategy playbook

### levers to cut variance & boost confidence

- unbiased asset-location search: tests all 6 permutations of equities, core, and safe bonds across tfsa, rrsp, and non-reg (never assumes where high-risk belongs)
- crash bucket draw: automatically spends from whichever account holds the lowest-volatility bucket in down years
- rrsp-to-tfsa shift: fills low tax bracket (~$52.9k) from rrsp and moves surplus into tfsa
- crash spending trim: cuts discretionary spend 10% during -12%+ equity drops

### evaluated playbook strategies

| strategy | asset mix | account shift | crash trim | primary benefit |
| :--- | :--- | :--- | :--- | :--- |
| #1 discovered + shift | best of 6 permutations | up to $7k+/yr | 10% in crash | highest confidence, discovered per user |
| #1 discovered location | best of 6 permutations | none | none | optimal tax + volatility placement |
| lowest-variance location | min-spread permutation | none | none | tightest outcome spread (±σ yrs) |
| uniform baseline | uniform input | none | none | reference benchmark |
| all-conservative / all-equity | 100% bonds / 100% eq | none | none | variance floor vs. p90 upside bounds |

---

## ml pipeline & verification

### tabulated training & inference stack

- `expert_table.npz` caches 3,500+ deterministic state-action rows on disk
- behavior cloning warm-start (74.7% acc) precedes 163k-step ppo on rtx 3050
- quantized lru table (`$500` buckets) accelerates dynamic mpc lookups
- sha-256 api cache + `benchmark_table.json` powers `get /optimize/table`

### verification & generalization

- 21 / 21 pytest checks passing across all 13 provinces, onnx, and fastapi
- out-of-distribution generalization within 0.3% of mpc on unseen provinces
- beats mpc on unseen high-volatility newfoundland (+0.25 yr) and yukon
- angular dark-mode webapp compiles cleanly (`ng build` exit 0) on port 4201
