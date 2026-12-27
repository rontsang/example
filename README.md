# Nest Egg Optimizer

A client-side retirement portfolio withdrawal simulator and tax optimizer. It models federal and provincial progressive taxes, investment growth, inflation, and Canadian-specific dividend tax credits to help users plan tax-efficient retirement decumulation.

---

## 🏗️ System Architecture

> [!IMPORTANT]
> **This application runs 100% locally in the browser.**
> All mathematical optimization searches, tax gross-up solvers, and portfolio simulations are executed in client-side TypeScript. No Java or Python backend is required to run the application.

- **`demo-client/`**: The active Angular 17 frontend application containing the entire calculation engine in TypeScript.
- **`obsolete/`**: Contains legacy backend reference implementations (Java Spring Boot, Python) that are no longer used.

---

## 🚀 How to Run the Application

### Prerequisites
- [Node.js](https://nodejs.org/) (LTS recommended) and npm.

### Quick Start
Run the following PowerShell command in the repository root:
```powershell
./start-frontend.ps1
```
This script will install dependencies (if missing) and launch the local Angular development server.

Open the application at:
- **`http://localhost:4200`**

---

## 📂 Codebase Orientation

All active development is done inside `demo-client/src/app/`:
- **TypeScript Optimization Engine**: [local-optimizer.service.ts](file:///c:/Users/rntsa/Documents/GitHub/example/demo-client/src/app/services/local-optimizer.service.ts)
- **Assumptions Input Form**: [userinput.component.ts](file:///c:/Users/rntsa/Documents/GitHub/example/demo-client/src/app/userinput/userinput.component.ts)
- **Optimal Chart view**: [chart.component.ts](file:///c:/Users/rntsa/Documents/GitHub/example/demo-client/src/app/chart/chart.component.ts)
- **Manual Test Strategy**: [self-test-chart.component.ts](file:///c:/Users/rntsa/Documents/GitHub/example/demo-client/src/app/self-test-chart/self-test-chart.component.ts)
- **Monte Carlo Component**: [random-strats.component.ts](file:///c:/Users/rntsa/Documents/GitHub/example/demo-client/src/app/random-strats/random-strats.component.ts)
- **Shared State Management**: [SharedService.ts](file:///c:/Users/rntsa/Documents/GitHub/example/demo-client/src/app/services/SharedService.ts) and [SharedDataService.ts](file:///c:/Users/rntsa/Documents/GitHub/example/demo-client/src/app/services/SharedDataService.ts)

---

## 🔍 Regression & Parity Verification
We maintain parity between our client-side TypeScript engine and the reference Java/Python backends.
- **`compare_results.py`**: A validation script that sends identical test payloads to the reference backends and compares their output structure and values with the frontend to ensure mathematical parity and prevent logic regressions.
