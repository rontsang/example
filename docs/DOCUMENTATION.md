# Nest Egg Optimizer - System Documentation

The **Nest Egg Optimizer** is a client-side application designed to model, simulate, and optimize retirement portfolio withdrawals. It helps users determine the most tax-efficient sequence and ratio of withdrawals from various account types (Tax-Free, Tax-Deferred, and Taxable) to maximize the longevity of their retirement nest egg.

---

## 🗺️ Repository Layout

The repository contains the following components:

- **`demo-client/`**: The active Angular frontend client. **This contains the entire simulation, tax calculation, and optimization engine running locally in the browser.**
- **`demo/`**: Spring Boot (Java 17) backend service. **Kept for regression reference and parity testing only.**
- **`demo-python/`**: Python reference implementation. **Kept for regression reference and parity testing only.**
- **`start-frontend.ps1`**: PowerShell script to install dependencies and run the Angular frontend client.
- **`start-backend.ps1`**: PowerShell script to start the reference Java backend (for test/parity runs).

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
    *   *Monte Carlo*: Shows outcomes under randomly generated strategies.
    *   *Volatility Sim*: Shows the distribution of outcomes under random return rates.
*   **`LocalOptimizerService`** (`src/app/services/local-optimizer.service.ts`): The core client-side calculation engine:
    *   Implements tax bracket computations for Federal and Provincial (Ontario) taxes.
    *   Uses numerical inversion loops (iterative guess/tolerance checks) to determine pre-tax withdrawals matching a post-tax target.
    *   Coordinates the recursive multi-stage grid-search optimal solver.
    *   Simulates manual strategy plans step-by-step.
*   **`ChartComponent`** (`src/app/chart/`): Configures and draws line graphs using Chart.js based on local simulation results.
*   **`SharedDataService`** & **`SharedService`** (`src/app/services/`): Handles state sharing, event emission, and reactive communication between the input form, tabs, and chart canvas.

### 2. Reference Servers (`demo/` and `demo-python/`)
These codebases exist strictly for parity checking:
*   Java/Maven backend runs on port `8081` (optional reference).
*   Python/Uvicorn backend runs on port `8092` (optional reference).
*   **`compare_results.py`** in the root launches both servers in the background, sends identical test payloads to their endpoints (`/submit-form` and `/user-test`), and verifies that their outputs match exactly to prevent calculation regression.

---

## 📈 Optimization Algorithm

The primary goal of the optimizer is to maximize the time before the portfolio depletes. It uses a **recursive multi-stage grid-search** algorithm in TypeScript:

1.  **Permutation Generation**: Generates combinations of withdrawal percentages across accounts. For example, if there are 3 accounts (TFSA, RRSP, Taxable/Margin) and `intervalSize = 2`, it checks permutations of `[0.0, 0.0, 1.0]`, `[0.5, 0.5, 0.0]`, `[0.0, 1.0, 0.0]`, etc., where the sum equals 100%.
2.  **Simulation & Chronological Splitting**: For each percentage permutation:
    *   It simulates the portfolio forward.
    *   Since different accounts deplete at different rates, the first account will eventually hit $0.
    *   The year this first account empties is recorded as `yearsToFirstAccountDepletion`.
    *   If a positive withdrawal is requested from an account that is already empty (balance <= $0.02), it immediately depletes at Year 0.0.
3.  **Recursive Optimization (Next Stage)**:
    *   Once an account depletes, the problem size shrinks (e.g., from 3 accounts to 2).
    *   The program updates the balances of the remaining accounts at the moment of depletion.
    *   It recursively spawns a child node to optimize the remaining portfolio.
    *   The total years to depletion is the sum of the years spent in each stage.
4.  **Local Refinement (Shrinking Window)**:
    *   The optimizer starts with a coarse grid (low `intervalSize`).
    *   It finds the best candidate, centers a smaller search window ("optimization window") around it, increases grid resolution, and repeats. This mimics a gradient-free local search.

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
