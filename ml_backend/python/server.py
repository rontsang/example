"""
FastAPI + ONNX Runtime Inference Server for Nest Egg Tax Optimizer.
Supports BOTH:
  - Stochastic RL Policy optimization (ONNX Runtime)
  - Non-Stochastic Deterministic optimization
  - Head-to-head comparison endpoint
"""
from __future__ import annotations

import hashlib
import json
import os
from pathlib import Path
from typing import Any, Dict, List, Optional

from fastapi import FastAPI, HTTPException
from pydantic import BaseModel, Field
import numpy as np
import onnxruntime as ort

try:
    import tax_env_rs as env_backend
    USING_RUST = True
except ImportError:
    from . import env_fallback as env_backend  # type: ignore
    USING_RUST = False

from .env_fallback import ACTION_SIMPLEX, PortfolioConfig, SingleTaxEnv

DEFAULT_ONNX_PATH = Path(
    os.environ.get(
        "TAX_POLICY_ONNX",
        str(Path(__file__).resolve().parent / "artifacts" / "policy.onnx"),
    )
)


class PortfolioRequest(BaseModel):
    tfsa: float = Field(100_000.0, ge=0.0)
    rrsp: float = Field(300_000.0, ge=0.0)
    marg_principal: float = Field(150_000.0, ge=0.0)
    marg_cap_gains: float = Field(50_000.0, ge=0.0)
    spending_per_year: float = Field(55_000.0, gt=0.0)
    income: float = Field(0.0, ge=0.0)
    mean_return: float = Field(0.06, ge=-0.2, le=0.5)
    std_dev: float = Field(0.12, ge=0.0, le=0.5)
    dividend_yield: float = Field(0.02, ge=0.0, le=0.2)
    inflation_rate: float = Field(0.02, ge=0.0, le=0.2)
    province: str = "Ontario"
    max_years: int = Field(80, ge=10, le=100)
    target_years: int = Field(30, ge=1, le=100)
    num_eval_paths: int = Field(200, ge=10, le=2000)


class StochasticResponse(BaseModel):
    method: str = "rl_ppo_onnx"
    recommended_year1_allocation: List[float]
    avg_lifespan: float
    p10_lifespan: float
    p50_lifespan: float
    p90_lifespan: float
    success_rate: float
    avg_lifetime_taxes: float


class DeterministicResponse(BaseModel):
    method: str = "deterministic_grid"
    recommended_allocation: List[float]
    lifespan_years: float
    lifetime_taxes: float


class DynamicMpcResponse(BaseModel):
    method: str = "dynamic_mpc"
    recommended_year1_allocation: List[float]
    avg_lifespan: float
    p10_lifespan: float
    p50_lifespan: float
    p90_lifespan: float
    success_rate: float
    avg_lifetime_taxes: float


class CompareResponse(BaseModel):
    stochastic_rl: StochasticResponse
    dynamic_mpc: DynamicMpcResponse
    deterministic: DeterministicResponse
    backend: str


class OnnxPolicyRunner:
    def __init__(self, onnx_path: Path):
        self.onnx_path = onnx_path
        self.session: Optional[ort.InferenceSession] = None
        if onnx_path.exists():
            self.session = ort.InferenceSession(
                str(onnx_path), providers=["CPUExecutionProvider"]
            )

    def predict_action(self, obs: np.ndarray, mask: np.ndarray) -> int:
        if self.session is None:
            raise RuntimeError(f"ONNX model not loaded from {self.onnx_path}")
        probs = self.session.run(
            ["action_probs"],
            {
                "obs": obs.reshape(1, -1).astype(np.float32),
                "mask": mask.reshape(1, -1).astype(np.float32),
            },
        )[0][0]
        return int(np.argmax(probs))

    def predict_top_k(self, obs: np.ndarray, mask: np.ndarray, k: int = 3) -> List[int]:
        if self.session is None:
            raise RuntimeError(f"ONNX model not loaded from {self.onnx_path}")
        probs = self.session.run(
            ["action_probs"],
            {
                "obs": obs.reshape(1, -1).astype(np.float32),
                "mask": mask.reshape(1, -1).astype(np.float32),
            },
        )[0][0]
        valid = [i for i in range(len(probs)) if mask[i] >= 0.5]
        valid.sort(key=lambda i: float(probs[i]), reverse=True)
        return valid[: max(1, k)]


def _refine_rl_action(env: SingleTaxEnv, runner: OnnxPolicyRunner, top_k: int = 3) -> int:
    """
    Neural-Guided Local Sweep:
    Uses the RL policy (`policy.onnx`) to propose the top-k withdrawal splits, expands
    their immediate simplex neighbors (L1 <= 0.5), and scores only those few local
    candidates through the exact deterministic tax engine (including after-tax legacy
    and provincial/federal brackets). Faster than a full grid search while snapping to
    exact tax-bracket optimality.
    """
    obs = env.observe()
    mask = env.valid_action_mask()
    seeds = runner.predict_top_k(obs, mask, k=top_k)
    if len(seeds) == 0:
        return 0

    candidates = set(seeds)
    for s in seeds:
        sa = ACTION_SIMPLEX[s]
        for idx, cand in enumerate(ACTION_SIMPLEX):
            if mask[idx] < 0.5:
                continue
            l1 = abs(sa[0] - cand[0]) + abs(sa[1] - cand[1]) + abs(sa[2] - cand[2])
            if l1 <= 0.501:
                candidates.add(idx)

    best_act = seeds[0]
    best_score = -1e18
    for act in candidates:
        sim = SingleTaxEnv(seed=0, domain_randomize=False, stochastic=False)
        sim.tfsa = env.tfsa
        sim.rrsp = env.rrsp
        sim.marg_principal = env.marg_principal
        sim.marg_cap_gains = env.marg_cap_gains
        sim.spending = env.spending
        sim.income = env.income
        sim.mean_return = env.mean_return
        sim.std_dev = 0.0
        sim.tfsa_mean = env.tfsa_mean
        sim.rrsp_mean = env.rrsp_mean
        sim.marg_mean = env.marg_mean
        sim.tfsa_std = 0.0
        sim.rrsp_std = 0.0
        sim.marg_std = 0.0
        sim.dividend_yield = env.dividend_yield
        sim.inflation_rate = env.inflation_rate
        sim.province_idx = env.province_idx
        sim.max_years = env.max_years
        sim.year = env.year

        life = 0.0
        taxes = 0.0
        for _ in range(max(1, sim.max_years - sim.year)):
            _, done, frac, tax = sim.step_with_action(act, forced_return=sim.mean_return)
            life += frac
            taxes += tax
            if done:
                break
        after_tax_end = (
            sim.tfsa
            + sim.rrsp * 0.55
            + sim.marg_principal
            + sim.marg_cap_gains * 0.78
        )
        score = life * 1e6 + after_tax_end - taxes * 0.20
        if score > best_score:
            best_score = score
            best_act = act
    return best_act


def create_app(onnx_path: Path = DEFAULT_ONNX_PATH) -> FastAPI:
    app = FastAPI(title="Nest Egg RL + Deterministic Tax Optimizer API", version="1.0.0")
    runner = OnnxPolicyRunner(onnx_path)
    cache_table: Dict[str, Any] = {}
    benchmark_file = onnx_path.parent / "benchmark_table.json"

    def _req_key(prefix: str, req: PortfolioRequest) -> str:
        raw = f"{prefix}:{req.model_dump_json()}"
        return hashlib.sha256(raw.encode("utf-8")).hexdigest()[:24]

    @app.get("/health")
    def health():
        return {
            "status": "ok",
            "onnx_loaded": runner.session is not None,
            "onnx_path": str(runner.onnx_path),
            "backend": "rust_pyo3" if USING_RUST else "python_fallback",
            "cached_entries": len(cache_table),
        }

    @app.get("/optimize/table")
    def get_tabulated_results():
        precomputed = []
        if benchmark_file.exists():
            try:
                precomputed = json.loads(benchmark_file.read_text(encoding="utf-8"))
            except Exception:
                precomputed = []
        return {
            "precomputed_benchmarks": precomputed,
            "runtime_cache_size": len(cache_table),
        }

    @app.post("/optimize/deterministic", response_model=DeterministicResponse)
    def optimize_deterministic(req: PortfolioRequest):
        action_idx, lifespan, taxes = env_backend.solve_deterministic(
            tfsa=req.tfsa,
            rrsp=req.rrsp,
            marg_principal=req.marg_principal,
            marg_cap_gains=req.marg_cap_gains,
            spending_per_year=req.spending_per_year,
            income=req.income,
            mean_return=req.mean_return,
            dividend_yield=req.dividend_yield,
            inflation_rate=req.inflation_rate,
            province=req.province,
            max_years=req.max_years,
        )
        return DeterministicResponse(
            recommended_allocation=list(ACTION_SIMPLEX[action_idx]),
            lifespan_years=float(lifespan),
            lifetime_taxes=float(taxes),
        )

    @app.post("/optimize/stochastic", response_model=StochasticResponse)
    def optimize_stochastic(req: PortfolioRequest):
        if runner.session is None:
            raise HTTPException(
                status_code=503,
                detail=f"ONNX model not found at {runner.onnx_path}. Run train_ppo.py first.",
            )

        cfg = PortfolioConfig(
            tfsa=req.tfsa,
            rrsp=req.rrsp,
            marg_principal=req.marg_principal,
            marg_cap_gains=req.marg_cap_gains,
            spending_per_year=req.spending_per_year,
            income=req.income,
            mean_return=req.mean_return,
            std_dev=req.std_dev,
            dividend_yield=req.dividend_yield,
            inflation_rate=req.inflation_rate,
            province=req.province,
            max_years=req.max_years,
            stochastic=True,
        )

        # Year-1 recommendation (RL + finer local tax-bracket sweep)
        init_env = SingleTaxEnv(seed=0, domain_randomize=False, stochastic=True)
        init_env.set_config(cfg)
        y1_action = _refine_rl_action(init_env, runner, top_k=3)

        lifespans = []
        taxes_list = []
        for i in range(req.num_eval_paths):
            env = SingleTaxEnv(seed=1000 + i, domain_randomize=False, stochastic=True)
            env.set_config(cfg)
            life = 0.0
            tax_sum = 0.0
            for _ in range(req.max_years):
                act = _refine_rl_action(env, runner, top_k=3)
                _, done, frac, tax = env.step_with_action(act)
                life += frac
                tax_sum += tax
                if done:
                    break
            lifespans.append(life)
            taxes_list.append(tax_sum)

        arr = np.sort(np.array(lifespans, dtype=np.float64))
        return StochasticResponse(
            method="rl_ppo_onnx_refined",
            recommended_year1_allocation=list(ACTION_SIMPLEX[y1_action]),
            avg_lifespan=float(arr.mean()),
            p10_lifespan=float(np.percentile(arr, 10)),
            p50_lifespan=float(np.percentile(arr, 50)),
            p90_lifespan=float(np.percentile(arr, 90)),
            success_rate=float((arr >= req.target_years).mean()),
            avg_lifetime_taxes=float(np.mean(taxes_list)),
        )

    @app.post("/optimize/dynamic_mpc", response_model=DynamicMpcResponse)
    def optimize_dynamic_mpc(req: PortfolioRequest):
        """Year-by-year receding-horizon deterministic re-optimization (MPC)."""
        cfg = PortfolioConfig(
            tfsa=req.tfsa,
            rrsp=req.rrsp,
            marg_principal=req.marg_principal,
            marg_cap_gains=req.marg_cap_gains,
            spending_per_year=req.spending_per_year,
            income=req.income,
            mean_return=req.mean_return,
            std_dev=req.std_dev,
            dividend_yield=req.dividend_yield,
            inflation_rate=req.inflation_rate,
            province=req.province,
            max_years=req.max_years,
            stochastic=True,
        )

        y1_action, _, _ = env_backend.solve_deterministic(
            tfsa=req.tfsa,
            rrsp=req.rrsp,
            marg_principal=req.marg_principal,
            marg_cap_gains=req.marg_cap_gains,
            spending_per_year=req.spending_per_year,
            income=req.income,
            mean_return=req.mean_return,
            dividend_yield=req.dividend_yield,
            inflation_rate=req.inflation_rate,
            province=req.province,
            max_years=req.max_years,
        )

        lifespans = []
        taxes_list = []
        for i in range(req.num_eval_paths):
            env = SingleTaxEnv(seed=1000 + i, domain_randomize=False, stochastic=True)
            env.set_config(cfg)
            life = 0.0
            tax_sum = 0.0
            for year in range(req.max_years):
                rem_years = max(1, req.max_years - year)
                act, _, _ = env_backend.solve_deterministic(
                    tfsa=env.tfsa,
                    rrsp=env.rrsp,
                    marg_principal=env.marg_principal,
                    marg_cap_gains=env.marg_cap_gains,
                    spending_per_year=env.spending,
                    income=env.income,
                    mean_return=env.mean_return,
                    dividend_yield=env.dividend_yield,
                    inflation_rate=env.inflation_rate,
                    province=req.province,
                    max_years=rem_years,
                )
                _, done, frac, tax = env.step_with_action(act)
                life += frac
                tax_sum += tax
                if done:
                    break
            lifespans.append(life)
            taxes_list.append(tax_sum)

        arr = np.sort(np.array(lifespans, dtype=np.float64))
        return DynamicMpcResponse(
            recommended_year1_allocation=list(ACTION_SIMPLEX[y1_action]),
            avg_lifespan=float(arr.mean()),
            p10_lifespan=float(np.percentile(arr, 10)),
            p50_lifespan=float(np.percentile(arr, 50)),
            p90_lifespan=float(np.percentile(arr, 90)),
            success_rate=float((arr >= req.target_years).mean()),
            avg_lifetime_taxes=float(np.mean(taxes_list)),
        )

    @app.post("/optimize/compare", response_model=CompareResponse)
    def optimize_compare(req: PortfolioRequest):
        key = _req_key("compare", req)
        if key in cache_table:
            return cache_table[key]
        res = CompareResponse(
            stochastic_rl=optimize_stochastic(req),
            dynamic_mpc=optimize_dynamic_mpc(req),
            deterministic=optimize_deterministic(req),
            backend="rust_pyo3" if USING_RUST else "python_fallback",
        )
        cache_table[key] = res
        return res

    return app


app = create_app()
