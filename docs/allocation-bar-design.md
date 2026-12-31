# Design Doc: Portfolio Allocation Bar

**Status:** Draft (v1)  
**Owner:** NorthRunway UI  
**Files:** [`rl-optimizer.component.html`](../demo-client/src/app/rl-optimizer/rl-optimizer.component.html), [`rl-optimizer.component.css`](../demo-client/src/app/rl-optimizer/rl-optimizer.component.css), [`rl-optimizer.component.ts`](../demo-client/src/app/rl-optimizer/rl-optimizer.component.ts) (`buildHoldingsBar`)

---

## 1. Defects Observed

From live screenshot (`TFSA 21% VEQT | RRSP 18% VOO | Non-Reg 60% VCN | CASH 1%`):

1. **False Proportions (`CASH 1%` renders ~8× too wide):** `.holdings-bar-seg` sets `min-width: 58px` to keep inline text readable. This forces `CASH 1%` to consume ~8% of the track and compresses `Non-Reg 60%` down to ~50%.
2. **Stepped / Abrupt Jumps on Hover:** Widths update with discrete rounded integers (`Math.round`) and instant snaps instead of smooth transitions.
3. **Rounding Drift:** Calling `Math.round()` independently on each segment can produce totals of `99%` or `101%`.
4. **Cluttered Inline Text & Contrast:** Long strings (`Non-Reg 60% VCN`) with `text-shadow` sit awkwardly inside narrow/bright segments, making small slices unreadable.

---

## 2. Root Cause

In [`rl-optimizer.component.css`](../demo-client/src/app/rl-optimizer/rl-optimizer.component.css):

```css
.holdings-bar-seg {
  min-width: 58px; /* <-- breaks proportionality for any slice < ~7% */
}
```

In [`rl-optimizer.component.ts`](../demo-client/src/app/rl-optimizer/rl-optimizer.component.ts) (`buildHoldingsBar`):

```ts
pct: Math.round((val / sum) * 100) // <-- independent rounding drifts from 100%
```

---

## 3. Proposed Canonical Spec

### 3.1 Strictly Proportional Visual Bar (Zero Text Inside)

- Track height: **`10px`** (clean fintech aesthetic, matching Stripe / Wealthsimple / Kubera).
- `border-radius: 5px`, subtle `gap: 2px`, smooth `transition: width 180ms ease-out`.
- **No `min-width: 58px`** — use `min-width: 2px` only so `0.5%`–`1%` slices remain visibly crisp without inflating width.
- **Zero text inside bar segments** — eliminates overflow, truncation, and text-shadow noise permanently.

### 3.2 Exact `100%` Largest-Remainder Rounding

Compute exact fractional shares (`rawPct = (val / sum) * 100`), floor each, then distribute the remaining `100 - sum(floored)` integer points to the segments with the largest fractional remainders.

- Guarantees displayed percentages **always sum to exact `100%`**.
- Pass **unrounded `widthPct`** to `[style.width.%]` so bar transitions are **silky continuous** (no integer stepping).

### 3.3 Clean Color-Matched Legend Row Below

Render a single horizontal legend strip aligned with the bar edges:

```text
● TFSA     21%  VEQT     ● RRSP    18%  VOO     ● Non-Reg  60%  VCN     ● CASH   1%
```

Each item displays:
- `8px` rounded swatch matching the bar color
- Account name (`TFSA`, `RRSP`, `Non-Reg`, `CASH`)
- Exact integer `%` (`tabular-nums`)
- Ticker in muted monospace (`VEQT`, `VOO`, `VCN`)

### 3.4 Subtle Nordic Frost Palette

| Account | Color |
|---------|-------|
| TFSA | `#5e81ac` (Nord Frost Blue) |
| RRSP | `#b48ead` (Nord Aurora Purple) |
| Non-Reg | `#a3be8c` (Nord Aurora Green) |
| CASH | `#ebcb8b` (Nord Aurora Sand) |

---

## 4. Alternatives Considered

| Option | Pros | Cons | Verdict |
|--------|------|------|---------|
| **A. Pure proportional bar + external legend** (Recommended) | Exact true proportions even at `1%`, zero clipping, smooth continuous widths, super readable | Adds ~20px vertical height below bar | **Recommended** |
| **B. Keep inline text, drop `min-width`** | Zero extra height | Text collides/clips on any segment `< 12%` | Rejected |
| **C. Keep `min-width: 58px` with tooltip** | Labels always fit | Visually **lies** about asset weights (`1%` looks like `8%`) | Rejected |

---

## 5. Acceptance Criteria

- [ ] `CASH 1%` occupies literally **`~1%`** of track width (never inflated to `58px`).
- [ ] `Non-Reg 60%` occupies literally **`~60%`** of track width.
- [ ] Displayed percentages **always sum to exact `100%`**.
- [ ] Hovering across ages smoothly animates segment widths with zero snapping/stepping.
- [ ] Bar edges align **flush (`0px` delta)** with the chart readout strip above it.
