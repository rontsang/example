# Nest Egg Optimizer - System Documentation

The **Nest Egg Optimizer** is a client-side application designed to model, simulate, and optimize retirement portfolio withdrawals. It helps users determine the most tax-efficient sequence and ratio of withdrawals from various account types (Tax-Free, Tax-Deferred, and Taxable) to maximize the longevity of their retirement nest egg.

---

## 🗺️ Repository Layout

The repository contains the following components:

- **`demo-client/`**: The active Angular frontend client. **This contains the entire simulation, tax calculation, and optimization engine running locally in the browser.**
- **`start-frontend.ps1`**: PowerShell script to install dependencies and run the Angular frontend client.
- **`obsolete/`**: Contains legacy backend reference implementations (Java Spring Boot, Python) and parity checking scripts that are no longer actively used.

---

## ⚙️ Architecture & Components

> [!IMPORTANT]
> **No Java/Python Backend is required for normal application runtime.** 
> All mathematical solver logic, tax calculations, grid searches, and simulations are run fully locally in the browser using the TypeScript port in [LocalOptimizerService](file:///c:/Users/rntsa/Documents/GitHub/example/demo-client/src/app/services/local-optimizer.service.ts).

```mermaid
graph TD
    User([User]) <--> Frontend[Angular Frontend: demo-client]
    Frontend --> LocalOptimizer[LocalOptimizerService]
    LocalOptimizer --> TaxCalculation[Local Tax/Withdrawal calculations]
```

### 1. Angular Frontend (`demo-client/`)

The Angular client runs all math, optimization, and visualizations.

*   **`UserInputComponent`** (`src/app/userinput/`): Collects retirement assets (TFSA, RRSP, Margin account principal/gains), annual income, interest rate, and required annual spending. When values change, it triggers the local optimizer and updates the chart.
*   **`DisplaywindowComponent`** (`src/app/displaywindow/`): A tabbed container switching between:
    *   *Optimal Strategy*: Showcases the recommended optimized withdrawal ratio (e.g. TFSA 30%, RRSP 70%) and displays the portfolio burndown chart.
    *   *Test Strategy*: Visualizes manual strategy testing.
    *   *Monte Carlo*: Shows outcomes under randomly generated strategies (coming soon).
    *   *Volatility Sim*: Shows the distribution of outcomes under random return rates.
*   **`LocalOptimizerService`** (`src/app/services/local-optimizer.service.ts`): The core client-side calculation engine:
    *   Implements tax bracket computations for Federal and Provincial (Ontario) taxes.
    *   Uses numerical inversion loops (iterative guess/tolerance checks) to determine pre-tax withdrawals matching a post-tax target.
    *   Coordinates the recursive multi-stage grid-search optimal solver.
    *   Simulates manual strategy plans step-by-step.
*   **`ChartComponent`** (`src/app/chart/`): Configures and draws line graphs using Chart.js based on local simulation results.
*   **`SharedDataService`** & **`SharedService`** (`src/app/services/`): Handles state sharing, event emission, and reactive communication between the input form, tabs, and chart canvas.

### 2. Historical Reference Servers (`obsolete/`)
Earlier versions of this tool used a backend engine for optimizations. These have been entirely replaced by the local TypeScript engine to ensure blazing fast calculations directly in the browser without network latency. The codebases exist strictly for historical parity reference:
*   Java/Maven backend (`demo/`)
*   Python/Uvicorn backend (`demo-python/`)

---

## 📊 Simulation Report & Performance

To validate the efficiency of the optimizer's withdrawal strategy, a massive 5,000-scenario Monte Carlo benchmark (`test-report.js`) was run. The benchmark pits the optimized sequential withdrawal strategy against 100 randomly generated withdrawal sequences across thousands of randomly generated retirement portfolios (spanning $10K to $4M+ in assets, varying inflation 1-4%, varying returns 3-8%, and across all Canadian provinces).

**Results:**
*   **Total Valid Scenarios:** 5,000
*   **Average Win Rate vs Random Strategies:** 99.83%
*   **Average Lifespan Extension:** +0.60 years
*   **Average Additional Dollars Saved:** $96,241
*   **Maximum Lifespan Extension Observed:** +50.73 years
*   **Maximum Dollars Saved Observed:** $9,950,033

These results demonstrate that the exact mathematical optimization of progressive tax brackets consistently outperforms random manual withdrawal strategies, almost universally guaranteeing longer portfolio survival.

---

## 📈 Optimization Algorithm

The primary goal of the optimizer is to maximize the longevity of the retirement nest egg (the time before the portfolio fully depletes). It accomplishes this through a **multi-stage recursive grid-search algorithm**, combined with exact continuous-time simulation and iterative tax approximation.

### 1. Reverse-Tax Iterative Approximation
Users specify their required **after-tax** spending. Because Canada's tax system uses progressive marginal brackets (and includes non-refundable dividend tax credits and 50% capital gains inclusion rates), it is impossible to calculate pre-tax withdrawals analytically in a single step. 
* To solve this, the engine uses an iterative numerical solver (`getPreTaxWithdrawals`).
* It starts with a rough pre-tax guess, computes the exact federal and provincial taxes, and evaluates the resulting post-tax net income.
* It measures the difference (error) against the user's target spend, adjusts the pre-tax guess, and iterates until the error is within a tight $50 tolerance.

### 2. Chronological Stage Splitting (The Node Tree)
The optimization problem is divided into chronological "stages". A stage is defined as a period where a specific set of accounts is active and non-empty.
* The system evaluates various withdrawal ratios (e.g., 30% from TFSA, 70% from RRSP).
* Using continuous-time compound interest math (`findFirstAccountDepletionStepByStep`), it calculates the exact fractional year when the *first* account in the current mix will hit $0.
* Once that account depletes, the current stage ends. The engine records the `yearsToFirstAccountDepletion`, updates the remaining balances, and spawns a **child ScenarioNode** to optimize the remaining accounts.
* The total portfolio lifespan is the sum of the years survived across all sequential stages.

### 3. Permutation Grid Search
At each stage, the algorithm needs to decide the best withdrawal ratio. It generates a grid of permutations summing to 100%. 
* For example, with 3 accounts and a coarse grid interval, it generates combinations like `[1.0, 0.0, 0.0]`, `[0.8, 0.2, 0.0]`, etc.
* It simulates the portfolio forward for *every* permutation to find which ratio yields the longest survival time for the current stage plus all subsequent child stages.

### 4. Local Refinement & Shrinking Window Search
To achieve high precision without the explosive computational cost of a massive grid, the engine uses a gradient-free local refinement strategy:
1.  **Coarse Pass**: It first evaluates the entire problem space using a broad, coarse grid (e.g., 20% increments).
2.  **Center & Shrink**: It identifies the best-performing permutation (e.g., 40% TFSA, 60% RRSP). It then defines a smaller "optimization window" tightly centered around this winner (e.g., ±10%).
3.  **High-Resolution Pass**: It runs the grid search again *only* within this shrunken window, using a finer resolution.
4.  This process recursively zooms in over several iterations, homing in on the absolute mathematical optimum with sub-percentage precision in a fraction of the time.

---

## 💵 Tax Logic & Account Types

The system simulates three main types of accounts, each with distinct tax treatments:

| Account Type | Description | Tax Treatment on Withdrawal |
| :--- | :--- | :--- |
| **TFSA (Tax-Free Savings Account)** | Tax-free savings vehicle. | 100% Tax-Free. Withdrawals do not affect taxable income. |
| **RRSP (Registered Retirement Savings Plan)** | Tax-deferred retirement plan. | 100% Taxable. Treated as regular earned income. |
| **MARG (Margin / Non-Registered Taxable)** | Taxable brokerage account. | Capital gains are partially taxable. Only `capitalGainsTaxablePercentage` (default 50%) of the gain portion is included in taxable income. Principal is returned tax-free. |

### Tax Calculation Method
Taxes are computed at the federal level and provincial level:
*   **Provincial Basic Personal Amount**: $11,865 (Ontario)
*   **Federal Basic Personal Amount**: $15,000 (Canada)
*   Income below basic personal amounts is not taxed.
*   The system splits taxable income and applies progressive marginal rates.
*   **Reverse Tax Calculation**: Because the user specifies the *after-tax* spending they need, the system must perform a reverse search to figure out how much *pre-tax* dollars to take out to yield that spending after tax. This is accomplished in `LocalOptimizerService` through an iterative approximation loop.

---

## 🚀 Running the Application

### 1. Prerequisites
Ensure you have installed:
*   Node.js (LTS version recommended) & npm

### 2. Start the Application
Execute the PowerShell script at the root directory:
```powershell
./start-frontend.ps1
```
This script runs `npm install` (if `node_modules` is missing) and starts the Angular dev server on `http://localhost:4200`. The entire app calculates and updates fully locally in your browser.

---

## 📝 Recent UI & UX Enhancements

The following key UX decisions and behavioral logic updates were recently implemented:

1. **Lazy Currency Input Sanitization**: Form inputs utilizing the `appCurrencyFormat` directive no longer enforce immediate string formatting (e.g. inserting commas and `$`) on every keystroke. This allows users to freely edit substrings (like deleting the first digit of `20000` to type `3`). Non-numeric characters are still stripped instantly, but the full visual formatting is deferred until the input loses focus (`blur`). It also auto-collapses erroneous multiple leading zeros (e.g., `0000` -> `0`).
2. **Dynamic Histogram Scaling (Monte Carlo)**: The Monte Carlo results chart dynamically scales its bin (bucket) sizes depending on the variance in simulation outcomes. It searches for optimal bucket spans (1 month, 6 months, 1 year, 5 years, etc.) to guarantee that no more than 25 total bins are ever drawn on screen, ensuring data remains legible whether the simulations span 5 years or 100 years.
3. **Persistent Hover State**: The interaction configuration for the primary graph now deliberately ignores `mouseout` and `mouseleave` events. Consequently, when the user moves their cursor off the canvas, the highlighted dots, vertical hover line, and accompanying data grid "freeze" and persist on the screen for the last year inspected, rather than jarringly clearing out.
4. **Isolated Tooltip Context**: The tooltip popup on the Monte Carlo histogram exclusively surfaces the frequency count of the *random* simulation data (Dataset 0), ignoring the mathematically optimized path marker to reduce visual clutter.
5. **Infinite Money Handling ("Too Rich" Guardrail)**: If the user's balances and parameters denote a scenario where they will mathematically never run out of money, the application sets a `tooHighIncome` flag. 
    * The Monte Carlo and Volatility Simulation tabs remain accessible to run stress tests.
    * If the simulations uniformly confirm the portfolio is infinite (e.g., maxing out the internal caps), the UI explicitly hides the charts to prevent rendering nonsensical multi-century lines, displaying a custom banner instead: *"You're rich! Based on the inputs, you never run out of money."*
    * The statistical aggregations (Average, Best, Worst outcome) gracefully default to displaying **100+ Years**.
