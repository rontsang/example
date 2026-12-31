# Design Doc: Outcome Distribution Bell Curve

**Status:** Draft (v1)  
**Owner:** NorthRunway UI  
**Component:** [`RlOptimizerComponent`](../demo-client/src/app/rl-optimizer/rl-optimizer.component.ts) (`computeDynamicBellCurve`)  
**Template:** [`rl-optimizer.component.html`](../demo-client/src/app/rl-optimizer/rl-optimizer.component.html)

---

## 1. Problem Statement

The Outcome Distribution bell curve beneath the hero chart needs to simultaneously communicate:

1. **Uncertainty growth & skew over time** — early ages should read tighter and more peaked; later ages should visibly widen, flatten, and shift right as wealth compounds.
2. **Exact percentile alignment** — every dot on the curve, its `%` label below, and its `$` value above must align unmistakably.
3. **Active `TAIL` slider parity** — switching `TAIL` (`0.1%`, `1%`, `2.5%`, `5%`, `10%`, `25%`) must update both the heatmap and the bell curve without clipping the curve into a vertical cliff.
4. **Color parity with the heatmap** — the `50%` median peak must always be bright gold, fading outward through cyan → blue → indigo → crimson at the active tail.

### Current Defect (Age 54, `TAIL: 0.1%`)

- On the right side (`50%`, `90%`, `97.5%`), the top `$` labels sit **straight above** their dots (`|labelX - dotX| = 0`).
- On the left side (`0.1%`, `1%`, `2.5%`, `10%`), the top `$` labels drift **rightward with angled leader lines** even though there is unused horizontal space to the left of `0.1%`.
- **Root cause:** The collision solver runs **left-to-right from index `0`**, using a hardcoded `minGap = 78px` (wider than the actual `~46px` text width of `$1.82M`). Whenever `0.1%` and `1%` are close, the solver pushes `1%`, `2.5%`, and `10%` *rightward* into empty space instead of pushing the outer tail *leftward* away from the anchored `50%` median.

---

## 2. History of Attempts & Lessons Learned

| Iteration | Change | Outcome / Defect |
|-----------|--------|------------------|
| v0 | Static symmetric Gaussian with evenly spaced labels | Misleading — Age 34 looked identical to Age 80. |
| v1 | Global log-dollar axis + fixed SVG gradient (`0%–100%`) | Early ages shifted left; peak turned **purple/red** instead of gold. |
| v2 | Peak-centered gradient + hard-clip at `selTail.z` | Peak stayed gold, but left tail ended in a **vertical cliff** at `2.5%`. |
| v3 | Smooth tapered tail (`leftTailZ >= 3.25`) + HTML flex legend row | Smooth curve, but evenly spaced HTML legend drifted from curve dots. |
| v4 | `$` labels above, `%` labels below, `sigPx >= 46px` floor | Much cleaner & readable even at Age 40, **but left-to-right `78px` solver still skews left-side `$` labels rightward at Age 54**. |

---

## 3. Proposed Canonical Spec

### 3.1 Coordinate System

- `viewBox="0 0 640 90"`
- Inner curve group translated by `(0, 18)` so top `$` labels sit at `y = -6` and bottom `%` labels sit at `y = 68`.
- `baseY = 54`, plot horizontal bounds `[minX = 14, maxX = 626]`.

### 3.2 Asymmetric Gaussian Shape & Adaptive Width

For each hovered age:

```text
rawSigL = (xOf(P50) - xOf(P10)) / 1.2816
rawSigR = (xOf(P90) - xOf(P50)) / 1.2816
sigPxL  = clamp(46, 110, 46 + rawSigL * 0.72)
sigPxR  = clamp(46, 130, 46 + rawSigR * 0.85)
peakX   = clamp(minPeak, maxPeak, 210 + logNorm(P50) * 240)
amp     = 48 - 14 * spreadRatio
```

- **Smooth tail taper (no cliffs):** `curveLeftX = max(minX, peakX - max(selTail.z + 1.0, 3.25) * sigPxL)`, `curveRightX = min(maxX, peakX + 3.05 * sigPxR)`.
- **Gradient parity:** Linear gradient uses `gradientUnits="userSpaceOnUse"` with stops bound directly to `peakX` (gold), `peakX ± 1.25σ` (blue/cyan), and `max(curveLeftX, peakX - selTail.z * sigPxL)` (crimson tail).

### 3.3 Median-Anchored Two-Sided Label Solver (Fixes Age 54 Drift)

Instead of sweeping left-to-right from index `0`, **anchor on the `50%` median** and resolve collisions **outward** on each side:

```ts
// Estimated rendered width per dollar string at 11px Roboto Mono
const estW = (s: string) => s.length * 6.8 + 8; // e.g. "$1.82M" -> ~49px, "$10.22M" -> ~56px

// 1. Start every label centered directly on its exact dotX
for (const m of markers) m.labelX = m.dotX;

// 2. Push LEFT of median outward leftward only when overlapping
for (let i = medIdx - 1; i >= 0; i--) {
  const minSep = (estW(markers[i].text) + estW(markers[i + 1].text)) / 2;
  if (markers[i + 1].labelX - markers[i].labelX < minSep) {
    markers[i].labelX = markers[i + 1].labelX - minSep;
  }
}

// 3. Push RIGHT of median outward rightward only when overlapping
for (let i = medIdx + 1; i < markers.length; i++) {
  const minSep = (estW(markers[i - 1].text) + estW(markers[i].text)) / 2;
  if (markers[i].labelX - markers[i - 1].labelX < minSep) {
    markers[i].labelX = markers[i - 1].labelX + minSep;
  }
}

// 4. Only if an edge label overflows [28, 612], shift the chain minimally inward
```

**Why this works:**
- At **Age 54**, `50%`, `90%`, `97.5%`, and `10%` stay **100% vertical** (`labelX === dotX`).
- Only `0.1%` / `1%` / `2.5%` nudge outward into the empty space on the left — **never** dragging `10%` rightward away from its dot.
- Using actual text width (`~49–56px` instead of hardcoded `78px`) eliminates unnecessary offsets completely.

### 3.4 Bottom `%` Axis

- Uses the same **median-anchored outward solver** with `minSep = 32px` (or `pct.length * 5.8 + 6`).
- Guarantees zero touching (`0.1%` vs `1%` vs `2.5%`) even at Age 34–36.

### 3.5 Active `TAIL` Filtering

Stops are filtered by `s.pctNum >= 50 || s.pctNum >= selTail.pct - 0.001`:

| `TAIL` Setting | Displayed Stops |
|----------------|-----------------|
| `0.1%` | `0.1% · 1% · 2.5% · 10% · 50% · 90% · 97.5%` |
| `1%` | `1% · 2.5% · 10% · 50% · 90% · 97.5%` |
| `2.5%` | `2.5% · 10% · 50% · 90% · 97.5%` |
| `5%` | `5% · 10% · 50% · 90% · 97.5%` (with interpolated `5%` stop optional) |
| `10%` | `10% · 50% · 90% · 97.5%` |

---

## 4. Alternatives Considered

| Option | Pros | Cons | Verdict |
|--------|------|------|---------|
| **A. Median-anchored SVG bell + width-aware solver** (Recommended) | Preserves smooth curve, exact heatmap colors, true dot positions, zero overlap, minimal angled connectors | Tiny outward nudge on `0.1%`/`1%` at narrow early ages | **Recommended** |
| **B. True histogram / bar chart of simulated paths** | 100% empirical (no Gaussian assumption) | Jagged/noisy below ~1,000 paths; harder to read tail percentiles at a glance | Future enhancement once MC hits 2,000+ paths |
| **C. Fixed horizontal spacing (dots move, labels stay fixed)** | Zero label collision logic | Breaks visual alignment (`|labelX - dotX|` grows large) | Rejected |

---

## 5. Acceptance Criteria (Visual Test Matrix)

- [ ] `Age 34` (`TAIL: 0.1%`): Zero overlapping `$` or `%` labels; gold peak centered at `50%`.
- [ ] `Age 40` (`TAIL: 0.1%`): All 7 `%` labels distinct; smooth taper on both sides.
- [ ] `Age 54` (`TAIL: 0.1%`): `10%`, `50%`, `90%`, `97.5%` connectors strictly vertical (`|labelX - dotX| ≤ 1px`); `0.1%`/`1%` expand into left margin only.
- [ ] `Age 80` (`TAIL: 2.5%`): Wide skewed distribution; `2.5%` is the leftmost stop; no `0.1%` or `1%` shown.
- [ ] Hovering updates curve shape, colors, and values in sync with `TAIL` slider changes.
