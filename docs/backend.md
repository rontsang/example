# ☕ Backend Architecture (Retired Reference)

> [!WARNING]
> **RETROSPECTIVE & REGRESSION ONLY - NOT RUNTIME ACTIVE**
> The Spring Boot Java backend is **fully retired** from normal application execution. All active solver logic and simulations run client-side in the browser. This documentation and codebase are retained strictly for historical reference, regression verification, and parity testing via the `compare_results.py` validation runner.

---

## 1. Codebase Structure

The retired backend source files are located under `demo/src/main/java/com/example/demo/`:

```
demo/src/main/java/com/example/demo/
├── DemoApplication.java          # Spring Boot main entry point (historical)
├── Controller.java               # REST controller exposing endpoints (historical)
├── FinanceUtility.java           # Math helpers (years until depletion)
├── service/                      # Reference business services
│   ├── TaxCalculationService.java # Bracket loading & tax solvers
│   ├── TaxMinimizationService.java # Permutation optimizer search
│   └── TaxSimulationService.java # Forward simulation burndown
├── repository/                   # Optional JPA repositories
│   └── TaxBracketRepository.java
└── model/                        # Reference models and DTOs
    ├── TaxBracket.java           # Bracket database entity
    ├── FormData.java             # User input serializer
    ├── UserTestFormData.java     # Test strategy inputs
    └── BurndownTimeEvent.java    # Annual state event data DTO
```

---

## 2. Parity Testing and Verification

To ensure that client-side calculation optimizations do not diverge from the original mathematical models, we use:
- **`compare_results.py`**: A python script that spins up the Java and Python backend servers, fires standard scenarios, and cross-checks the results to guarantee calculation parity.
