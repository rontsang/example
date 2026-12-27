# Nest Egg Optimizer - Documentation Hub

Welcome to the **Nest Egg Optimizer** documentation. This system helps users determine the most tax-efficient sequence and ratio of withdrawals from various account types (Tax-Free, Tax-Deferred, and Taxable) to maximize the longevity of their retirement nest egg.

Select a section below to explore the architecture, algorithm, and UI behavior in detail:

---

### 🗺️ System Guides

- **[🔢 Optimization Algorithm](algorithm.html)**  
  A detailed breakdown of the recursive multi-stage local grid search algorithm used to find the longest-lasting portfolio withdrawal sequence.

- **[💵 Tax Calculations & Solver](tax-details.html)**  
  A detailed breakdown of Canadian progressive tax rules, dividend tax credits, and the numerical inversion solver used for reverse tax calculations.

- **[🛠️ Frontend Architecture](frontend.html)**  
  An overview of the Angular client, state synchronization, input binding, custom up/down spinner capsules, and local solver modules.

- **[☕ Backend Architecture (Retired)](backend.html)**  
  Details on the retired Spring Boot backend service, kept strictly for calculation verification and regression parity testing.

- **[🎨 UI Behaviors & Styling](ui-behavior.html)**  
  A guide to the responsive grid breakpoints, resize observers, range slider track extensions, and chart year-clamp behaviors.

- **[🔮 Future Roadmap & TODOs](todo.html)**  
  Exploring advanced features on the roadmap, including stochastic optimization (Markov Chain Monte Carlo) and Reinforcement Learning (Q-learning MDP models).

---

## 🚀 Repository Layout

The repository contains the following components:

- **`demo-client/`**: Angular frontend client. Contains the entire local simulation, tax calculation, and optimization engine running locally in the browser.
- **`demo/`**: Retired Spring Boot (Java 17) backend service, kept for reference and verification.
- **`demo-python/`**: Retired Python backend service, kept for reference and verification.
- **`start-frontend.ps1`**: PowerShell script to install dependencies and run the Angular frontend client.
- **`docs/`**: Markdown documentation files hosted on GitHub Pages.
