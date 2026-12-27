"""
Pure-Python / NumPy exact mirror of the Rust `tax_env_rs` PyO3 crate.
Used as:
  1. Automatic fallback when `tax_env_rs` has not been compiled yet.
  2. Reference oracle in `test_rust_parity.py` to verify numerical parity with Rust.
"""
from __future__ import annotations

from dataclasses import dataclass
from functools import lru_cache
from typing import Dict, List, Optional, Tuple
import numpy as np

OBS_DIM = 20
NUM_ACTIONS = 16

ACTION_SIMPLEX: List[Tuple[float, float, float]] = [
    (1.0, 0.0, 0.0),
    (0.0, 1.0, 0.0),
    (0.0, 0.0, 1.0),
    (0.75, 0.25, 0.0),
    (0.5, 0.5, 0.0),
    (0.25, 0.75, 0.0),
    (0.75, 0.0, 0.25),
    (0.5, 0.0, 0.5),
    (0.25, 0.0, 0.75),
    (0.0, 0.75, 0.25),
    (0.0, 0.5, 0.5),
    (0.0, 0.25, 0.75),
    (0.34, 0.33, 0.33),
    (0.5, 0.25, 0.25),
    (0.25, 0.5, 0.25),
    (0.25, 0.25, 0.5),
]

PROVINCES: List[str] = [
    "Ontario",
    "Alberta",
    "British Columbia",
    "Manitoba",
    "Saskatchewan",
    "Quebec",
    "New Brunswick",
    "Nova Scotia",
    "Prince Edward Island",
    "Newfoundland and Labrador",
    "Yukon",
    "Northwest Territories",
    "Nunavut",
]

FEDERAL_BASIC_AMOUNT = 15705.0
FEDERAL_DIV_CREDIT_RATE = 0.150198

CRA_RRIF_FACTORS_71_PLUS: Dict[int, float] = {
    71: 0.0528, 72: 0.0540, 73: 0.0553, 74: 0.0567, 75: 0.0582,
    76: 0.0598, 77: 0.0617, 78: 0.0636, 79: 0.0658, 80: 0.0682,
    81: 0.0708, 82: 0.0738, 83: 0.0771, 84: 0.0808, 85: 0.0851,
    86: 0.0899, 87: 0.0955, 88: 0.1021, 89: 0.1099, 90: 0.1192,
    91: 0.1306, 92: 0.1449, 93: 0.1634, 94: 0.1879,
}

REAL_FEDERAL_BRACKETS = [
    (0.0, 57375.0, 0.145),
    (57375.0, 114750.0, 0.205),
    (114750.0, 177882.0, 0.26),
    (177882.0, 253414.0, 0.29),
    (253414.0, None, 0.33),
]

PROVINCIAL_TAX_DATA: Dict[str, Tuple[float, List[Tuple[float, Optional[float], float]], float]] = {
    "Ontario": (11865.0, [(0.0, 52886.0, 0.0505), (52886.0, 105775.0, 0.0915), (105775.0, 150000.0, 0.1116), (150000.0, 220000.0, 0.1216), (220000.0, None, 0.1316)], 0.05702),
    "Alberta": (21885.0, [(0.0, 148269.0, 0.10), (148269.0, 177922.0, 0.12), (177922.0, 237230.0, 0.13), (237230.0, 355845.0, 0.14), (355845.0, None, 0.15)], 0.0812),
    "British Columbia": (12580.0, [(0.0, 47549.0, 0.0506), (47549.0, 95098.0, 0.077), (95098.0, 109130.0, 0.105), (109130.0, 132506.0, 0.1229), (132506.0, 181394.0, 0.147), (181394.0, 252752.0, 0.168), (252752.0, None, 0.205)], 0.0596),
    "Manitoba": (15780.0, [(0.0, 47000.0, 0.108), (47000.0, 100000.0, 0.1275), (100000.0, None, 0.174)], 0.08),
    "Saskatchewan": (18491.0, [(0.0, 52057.0, 0.105), (52057.0, 148734.0, 0.125), (148734.0, None, 0.145)], 0.11),
    "Quebec": (18056.0, [(0.0, 51780.0, 0.14), (51780.0, 103545.0, 0.19), (103545.0, 126280.0, 0.24), (126280.0, None, 0.2575)], 0.117),
    "New Brunswick": (13083.0, [(0.0, 49835.0, 0.094), (49835.0, 99672.0, 0.14), (99672.0, 185064.0, 0.16), (185064.0, None, 0.195)], 0.053),
    "Nova Scotia": (11481.0, [(0.0, 29590.0, 0.0879), (29590.0, 59180.0, 0.1495), (59180.0, 93000.0, 0.1667), (93000.0, 150000.0, 0.175), (150000.0, None, 0.21)], 0.0885),
    "Prince Edward Island": (13500.0, [(0.0, 32656.0, 0.0965), (32656.0, 64313.0, 0.1363), (64313.0, 105000.0, 0.1665), (105000.0, 140000.0, 0.18), (140000.0, None, 0.1875)], 0.105),
    "Newfoundland and Labrador": (10826.0, [(0.0, 43198.0, 0.087), (43198.0, 86395.0, 0.145), (86395.0, 154244.0, 0.158), (154244.0, 215943.0, 0.173), (215943.0, None, 0.183)], 0.054),
    "Yukon": (15000.0, [(0.0, 57375.0, 0.064), (57375.0, 114750.0, 0.09), (114750.0, 177882.0, 0.109), (177882.0, 253414.0, 0.128), (253414.0, None, 0.15)], 0.0602),
    "Northwest Territories": (17373.0, [(0.0, 50597.0, 0.059), (50597.0, 101198.0, 0.086), (101198.0, 164525.0, 0.122), (164525.0, None, 0.1405)], 0.115),
    "Nunavut": (18767.0, [(0.0, 50789.0, 0.04), (50789.0, 101577.0, 0.07), (101577.0, 165129.0, 0.09), (165129.0, None, 0.115)], 0.0285),
}


def _calc_bracket_tax(
    taxable_income: float,
    brackets: List[Tuple[float, Optional[float], float]],
    grossed_up_dividends: float,
    div_credit_rate: float,
    basic_personal_amount: float = 0.0,
    cum_inflation: float = 1.0,
) -> float:
    idx = max(1.0, cum_inflation)
    tax = 0.0
    for lower, upper, rate in brackets:
        lb = lower * idx
        ub = upper * idx if upper is not None else None
        if lb > taxable_income:
            break
        if ub is not None and ub < taxable_income:
            tax += (ub - lb) * rate
        else:
            tax += (taxable_income - lb) * rate
    lowest_rate = brackets[0][2] if brackets else 0.0
    bpa_credit = basic_personal_amount * idx * lowest_rate
    return max(0.0, tax - bpa_credit - grossed_up_dividends * div_credit_rate)


@lru_cache(maxsize=65536)
def _cached_post_tax(amount_q: int, province: str, div_q: int) -> float:
    return calculate_post_tax_amount(float(amount_q), province, float(div_q), 1.0)


def calculate_post_tax_amount(
    amount: float,
    province: str = "Ontario",
    grossed_up_dividends: float = 0.0,
    cum_inflation: float = 1.0,
) -> float:
    idx = max(1.0, cum_inflation)
    prov_basic, prov_brackets, prov_dtc = PROVINCIAL_TAX_DATA.get(province, PROVINCIAL_TAX_DATA["Ontario"])
    tax_prov = _calc_bracket_tax(amount, prov_brackets, grossed_up_dividends, prov_dtc, prov_basic, idx)
    # Ontario Surtax (Form ON428: 20% over $5,554 + 36% over $7,108, indexed by CPI)
    if province == "Ontario" and tax_prov > 0.0:
        t1 = 5554.0 * idx
        t2 = 7108.0 * idx
        if tax_prov > t1:
            tax_prov += 0.20 * (tax_prov - t1)
        if tax_prov > t2:
            tax_prov += 0.36 * (tax_prov - t2)
    tax_fed = _calc_bracket_tax(amount, REAL_FEDERAL_BRACKETS, grossed_up_dividends, FEDERAL_DIV_CREDIT_RATE, FEDERAL_BASIC_AMOUNT, idx)
    # Quebec 16.5% statutory federal tax abatement
    if province == "Quebec":
        tax_fed *= 0.835
    return amount - tax_prov - tax_fed


@lru_cache(maxsize=65536)
def _cached_pre_tax_withdrawals(
    post_tax_q: int,
    income_q: int,
    div_yield_q: int,
    province: str,
    marg_p_q: int,
    marg_cg_q: int,
    target_pcts: Tuple[float, float, float],
) -> Tuple[float, float, float]:
    return _get_pre_tax_withdrawals_exact(
        float(post_tax_q),
        float(income_q),
        div_yield_q / 10000.0,
        province,
        float(marg_p_q),
        float(marg_cg_q),
        target_pcts,
    )


def get_pre_tax_withdrawals(
    post_tax_needed: float,
    income: float,
    dividend_yield: float,
    province: str,
    marg_principal: float,
    marg_cap_gains: float,
    target_pcts: Tuple[float, float, float],
) -> Tuple[float, float, float]:
    return _get_pre_tax_withdrawals_exact(
        post_tax_needed,
        income,
        dividend_yield,
        province,
        marg_principal,
        marg_cap_gains,
        target_pcts,
    )


def _get_pre_tax_withdrawals_exact(
    post_tax_needed: float,
    income: float,
    dividend_yield: float,
    province: str,
    marg_principal: float,
    marg_cap_gains: float,
    target_pcts: Tuple[float, float, float],
) -> Tuple[float, float, float]:
    target_tfsa_pct, target_rrsp_pct, target_marg_pct = target_pcts
    total_non_taxable = target_rrsp_pct + target_marg_pct
    marg_total = marg_principal + marg_cap_gains
    ratio_cg2p = (marg_cap_gains / marg_total) if marg_total > 0.0 else 0.0
    ratio_cg = 0.50

    dividends = marg_total * dividend_yield
    grossed_up_dividends = dividends * 1.38

    pre_tax_rrsp = (post_tax_needed - income - dividends) * target_rrsp_pct
    pre_tax_marg = (post_tax_needed - income - dividends) * target_marg_pct
    pre_tax_tfsa = (post_tax_needed - income - dividends) * target_tfsa_pct

    if total_non_taxable != 0.0:
        tolerance = 50.0
        diff_total = float("inf")
        iterations = 0
        while abs(diff_total) > tolerance and iterations < 50:
            iterations += 1
            taxable_rrsp = pre_tax_rrsp
            taxable_margin = pre_tax_marg * ratio_cg2p * ratio_cg
            pre_tax_total = income + taxable_rrsp + taxable_margin + grossed_up_dividends
            post_tax_total = calculate_post_tax_amount(pre_tax_total, province, grossed_up_dividends)
            effective_rate = (1.0 - post_tax_total / pre_tax_total) if pre_tax_total != 0.0 else 0.0

            effective_income = income * (1.0 - effective_rate)
            effective_rrsp = pre_tax_rrsp * (1.0 - effective_rate)
            effective_marg = (
                pre_tax_marg * (1.0 - ratio_cg2p)
                + pre_tax_marg * ratio_cg2p * (1.0 - ratio_cg)
                + pre_tax_marg * ratio_cg2p * (ratio_cg * (1.0 - effective_rate))
            )
            effective_dividends = dividends - grossed_up_dividends * effective_rate
            effective_tfsa = pre_tax_tfsa if target_tfsa_pct != 0.0 else 0.0

            diff_total = (
                post_tax_needed
                - effective_income
                - effective_rrsp
                - effective_marg
                - effective_tfsa
                - effective_dividends
            )
            new_guess_total = pre_tax_rrsp + pre_tax_marg + pre_tax_tfsa + diff_total
            pre_tax_rrsp = new_guess_total * target_rrsp_pct
            pre_tax_marg = new_guess_total * target_marg_pct
            pre_tax_tfsa = new_guess_total * target_tfsa_pct
    else:
        pre_tax_total = income + grossed_up_dividends
        post_tax_total = calculate_post_tax_amount(pre_tax_total, province, grossed_up_dividends)
        effective_rate = (1.0 - post_tax_total / pre_tax_total) if pre_tax_total != 0.0 else 0.0
        effective_income = income * (1.0 - effective_rate)
        effective_dividends = dividends - grossed_up_dividends * effective_rate
        pre_tax_tfsa = post_tax_needed - effective_income - effective_dividends

    return (max(0.0, pre_tax_tfsa), max(0.0, pre_tax_rrsp), max(0.0, pre_tax_marg))


@dataclass
class PortfolioConfig:
    tfsa: float = 100_000.0
    rrsp: float = 300_000.0
    marg_principal: float = 150_000.0
    marg_cap_gains: float = 50_000.0
    spending_per_year: float = 55_000.0
    income: float = 0.0
    mean_return: float = 0.06
    std_dev: float = 0.12
    tfsa_mean: Optional[float] = None
    tfsa_std: Optional[float] = None
    rrsp_mean: Optional[float] = None
    rrsp_std: Optional[float] = None
    marg_mean: Optional[float] = None
    marg_std: Optional[float] = None
    dividend_yield: float = 0.02
    inflation_rate: float = 0.02
    province: str = "Ontario"
    max_years: int = 80
    stochastic: bool = True


class SingleTaxEnv:
    def __init__(self, seed: int = 42, domain_randomize: bool = True, stochastic: bool = True):
        self.rng = np.random.default_rng(seed)
        self.domain_randomize = domain_randomize
        self.stochastic = stochastic
        self.max_years = 80
        self.tfsa = 100_000.0
        self.rrsp = 300_000.0
        self.marg_principal = 150_000.0
        self.marg_cap_gains = 50_000.0
        self.spending = 55_000.0
        self.income = 0.0
        self.mean_return = 0.06
        self.std_dev = 0.12 if stochastic else 0.0
        self.tfsa_mean = 0.06
        self.tfsa_std = self.std_dev
        self.rrsp_mean = 0.06
        self.rrsp_std = self.std_dev
        self.marg_mean = 0.06
        self.marg_std = self.std_dev
        self.dividend_yield = 0.02
        self.inflation_rate = 0.02
        self.province_idx = 0
        self.year = 0
        self.last_return = 0.06
        if domain_randomize:
            self.randomize_config()

    def set_config(self, cfg: PortfolioConfig) -> None:
        self.tfsa = cfg.tfsa
        self.rrsp = cfg.rrsp
        self.marg_principal = cfg.marg_principal
        self.marg_cap_gains = cfg.marg_cap_gains
        self.spending = cfg.spending_per_year
        self.income = cfg.income
        self.mean_return = cfg.mean_return
        self.std_dev = cfg.std_dev if cfg.stochastic else 0.0
        self.tfsa_mean = cfg.tfsa_mean if cfg.tfsa_mean is not None else cfg.mean_return
        self.rrsp_mean = cfg.rrsp_mean if cfg.rrsp_mean is not None else cfg.mean_return
        self.marg_mean = cfg.marg_mean if cfg.marg_mean is not None else cfg.mean_return
        self.tfsa_std = (cfg.tfsa_std if cfg.tfsa_std is not None else cfg.std_dev) if cfg.stochastic else 0.0
        self.rrsp_std = (cfg.rrsp_std if cfg.rrsp_std is not None else cfg.std_dev) if cfg.stochastic else 0.0
        self.marg_std = (cfg.marg_std if cfg.marg_std is not None else cfg.std_dev) if cfg.stochastic else 0.0
        self.dividend_yield = cfg.dividend_yield
        self.inflation_rate = cfg.inflation_rate
        self.province_idx = PROVINCES.index(cfg.province) if cfg.province in PROVINCES else 0
        self.max_years = cfg.max_years
        self.stochastic = cfg.stochastic
        self.year = 0
        self.last_return = self.tfsa_mean
        self.enable_canadian_benefits = False
        self.start_age = 60
        self.cum_inflation = 1.0

    def randomize_config(self) -> None:
        total_wealth = float(self.rng.uniform(200_000.0, 2_500_000.0))
        weights = self.rng.uniform(0.05, 1.0, size=3)
        weights /= weights.sum()
        self.tfsa = total_wealth * float(weights[0])
        self.rrsp = total_wealth * float(weights[1])
        marg_total = total_wealth * float(weights[2])
        cg_frac = float(self.rng.uniform(0.0, 0.6))
        self.marg_cap_gains = marg_total * cg_frac
        self.marg_principal = marg_total - self.marg_cap_gains

        withdraw_rate = float(self.rng.uniform(0.03, 0.09))
        self.spending = max(20_000.0, total_wealth * withdraw_rate)
        r_inc = self.rng.random()
        if r_inc < 0.35:
            self.income = 0.0
        elif r_inc < 0.75:
            self.income = float(self.rng.uniform(10_000.0, 50_000.0))
        else:
            # High-income cases so RL experiences OAS clawback & top marginal brackets
            self.income = float(self.rng.uniform(60_000.0, 130_000.0))
        self.start_age = int(self.rng.integers(45, 69))
        self.cum_inflation = 1.0
        self.enable_canadian_benefits = True
        self.mean_return = float(self.rng.uniform(0.03, 0.09))
        self.std_dev = float(self.rng.uniform(0.04, 0.20)) if self.stochastic else 0.0

        # 50% Uniform lockstep, 50% Asymmetric Asset Location (Safe Bucket vs Equity Growth Bucket)
        if self.rng.random() < 0.5:
            self.tfsa_mean = self.mean_return
            self.rrsp_mean = self.mean_return
            self.marg_mean = self.mean_return
            self.tfsa_std = self.std_dev
            self.rrsp_std = self.std_dev
            self.marg_std = self.std_dev
        else:
            eq_mean = float(self.rng.uniform(0.065, 0.095))
            safe_mean = float(self.rng.uniform(0.025, 0.048))
            mid_mean = float(self.rng.uniform(0.045, 0.075))
            eq_std = float(self.rng.uniform(0.13, 0.20)) if self.stochastic else 0.0
            safe_std = float(self.rng.uniform(0.01, 0.05)) if self.stochastic else 0.0
            mid_std = float(self.rng.uniform(0.08, 0.14)) if self.stochastic else 0.0
            # Classic Canadian asset location (Equity TFSA, Safe RRSP, Core Margin) or swapped
            if self.rng.random() < 0.7:
                self.tfsa_mean, self.tfsa_std = eq_mean, eq_std
                self.rrsp_mean, self.rrsp_std = safe_mean, safe_std
                self.marg_mean, self.marg_std = mid_mean, mid_std
            else:
                self.tfsa_mean, self.tfsa_std = safe_mean, safe_std
                self.rrsp_mean, self.rrsp_std = eq_mean, eq_std
                self.marg_mean, self.marg_std = mid_mean, mid_std
            self.mean_return = (self.tfsa_mean + self.rrsp_mean + self.marg_mean) / 3.0
            self.std_dev = max(self.tfsa_std, self.rrsp_std, self.marg_std)

        self.dividend_yield = float(self.rng.uniform(0.0, 0.04))
        self.inflation_rate = float(self.rng.uniform(0.01, 0.035))
        self.province_idx = int(self.rng.integers(0, len(PROVINCES)))
        self.year = 0
        self.last_return = self.tfsa_mean

    def valid_action_mask(self) -> np.ndarray:
        has_tfsa = self.tfsa > 0.01
        has_rrsp = self.rrsp > 0.01
        has_marg = (self.marg_principal + self.marg_cap_gains) > 0.01
        mask = np.zeros(NUM_ACTIONS, dtype=np.float32)
        for i, (pt, pr, pm) in enumerate(ACTION_SIMPLEX):
            active_sum = (pt if has_tfsa else 0.0) + (pr if has_rrsp else 0.0) + (pm if has_marg else 0.0)
            uses_inactive = (not has_tfsa and pt > 0.0) or (not has_rrsp and pr > 0.0) or (not has_marg and pm > 0.0)
            if active_sum > 0.0 and not uses_inactive:
                mask[i] = 1.0
        if mask.sum() == 0:
            mask[:] = 1.0
        return mask

    def observe(self) -> np.ndarray:
        marg = self.marg_principal + self.marg_cap_gains
        total = max(1.0, self.tfsa + self.rrsp + marg)
        runway = min(1.0, max(0.0, total / max(1.0, self.spending * 30.0)))
        marg_cg_ratio = min(1.0, max(0.0, self.marg_cap_gains / marg)) if marg > 0.0 else 0.0
        if self.stochastic and self.std_dev > 0.01:
            z_ret = max(-3.0, min(3.0, (self.last_return - self.mean_return) / self.std_dev)) / 3.0
        else:
            z_ret = 0.0
        time_frac = min(1.0, max(0.0, self.year / max(1, self.max_years)))
        return np.array(
            [
                self.tfsa / total,
                self.rrsp / total,
                marg / total,
                runway,
                marg_cg_ratio,
                z_ret,
                time_frac,
                min(1.0, max(0.0, self.mean_return / 0.15)),
                min(1.0, max(0.0, self.std_dev / 0.30)),
                min(1.0, max(0.0, self.inflation_rate / 0.10)),
                min(1.0, max(0.0, self.dividend_yield / 0.10)),
                self.province_idx / (len(PROVINCES) - 1),
                min(1.0, max(0.0, self.spending / 150_000.0)),
                min(1.0, max(0.0, self.income / 100_000.0)),
                min(1.0, max(0.0, self.tfsa_mean / 0.15)),
                min(1.0, max(0.0, self.rrsp_mean / 0.15)),
                min(1.0, max(0.0, self.marg_mean / 0.15)),
                min(1.0, max(0.0, self.tfsa_std / 0.30)),
                min(1.0, max(0.0, self.rrsp_std / 0.30)),
                min(1.0, max(0.0, self.marg_std / 0.30)),
            ],
            dtype=np.float32,
        )

    def _normalize_pct(self, raw: Tuple[float, float, float]) -> Tuple[float, float, float]:
        marg = self.marg_principal + self.marg_cap_gains
        bals = [self.tfsa, self.rrsp, marg]
        m = [raw[i] if bals[i] > 0.01 else 0.0 for i in range(3)]
        s = sum(m)
        if s <= 1e-6:
            cnt = sum(1 for b in bals if b > 0.01)
            if cnt == 0:
                return (0.0, 0.0, 0.0)
            return tuple(1.0 / cnt if b > 0.01 else 0.0 for b in bals)  # type: ignore
        return (m[0] / s, m[1] / s, m[2] / s)

    def step_with_action(
        self, action_idx: int, forced_return: Optional[float] = None
    ) -> Tuple[float, bool, float, float]:
        if forced_return is not None:
            r_tfsa = forced_return
            r_rrsp = forced_return
            r_marg = forced_return
            annual_return = forced_return
        elif self.stochastic and max(self.tfsa_std, self.rrsp_std, self.marg_std, self.std_dev) > 0.0:
            z_mkt = float(self.rng.normal(0.0, 1.0))
            z_bond = float(self.rng.normal(0.0, 1.0))
            uniform = (
                abs(self.tfsa_mean - self.rrsp_mean) < 1e-6
                and abs(self.tfsa_mean - self.marg_mean) < 1e-6
                and abs(self.tfsa_std - self.rrsp_std) < 1e-6
                and abs(self.tfsa_std - self.marg_std) < 1e-6
            )
            if uniform:
                annual_return = float(np.clip(self.mean_return + self.std_dev * z_mkt, -0.60, 0.80))
                r_tfsa = r_rrsp = r_marg = annual_return
            else:
                r_tfsa = float(np.clip(self.tfsa_mean + self.tfsa_std * z_mkt, -0.60, 0.80))
                r_marg = float(np.clip(self.marg_mean + self.marg_std * z_mkt, -0.60, 0.80))
                # Safe/bond account has low correlation with equity shocks
                z_r = 0.25 * z_mkt + 0.9682 * z_bond if self.rrsp_std < max(self.tfsa_std, self.marg_std) * 0.6 else z_mkt
                r_rrsp = float(np.clip(self.rrsp_mean + self.rrsp_std * z_r, -0.60, 0.80))
                annual_return = r_tfsa if self.tfsa_std >= self.rrsp_std else r_rrsp
        else:
            r_tfsa = self.tfsa_mean
            r_rrsp = self.rrsp_mean
            r_marg = self.marg_mean
            annual_return = self.mean_return

        if self.tfsa > 0.0:
            self.tfsa = max(0.0, self.tfsa * (1.0 + r_tfsa))
        if self.rrsp > 0.0:
            self.rrsp = max(0.0, self.rrsp * (1.0 + r_rrsp))
        marg_old = self.marg_principal + self.marg_cap_gains
        if marg_old > 0.0:
            eff_marg_growth = r_marg - self.dividend_yield
            new_total = max(0.0, marg_old * (1.0 + eff_marg_growth))
            if new_total <= self.marg_principal:
                self.marg_principal = new_total
                self.marg_cap_gains = 0.0
            else:
                self.marg_cap_gains = new_total - self.marg_principal
            self.marg_principal += new_total * self.dividend_yield

        total_port = self.tfsa + self.rrsp + self.marg_principal + self.marg_cap_gains
        if total_port <= 0.01:
            self.last_return = annual_return
            self.year += 1
            return (0.0, True, 0.0, 0.0)

        pct = self._normalize_pct(ACTION_SIMPLEX[min(action_idx, NUM_ACTIONS - 1)])
        province = PROVINCES[self.province_idx]
        pre_tax = get_pre_tax_withdrawals(
            self.spending,
            self.income,
            self.dividend_yield,
            province,
            self.marg_principal,
            self.marg_cap_gains,
            pct,
        )

        actual_tfsa = min(self.tfsa, pre_tax[0])
        self.tfsa -= actual_tfsa
        actual_rrsp = min(self.rrsp, pre_tax[1])
        self.rrsp -= actual_rrsp

        marg_total = self.marg_principal + self.marg_cap_gains
        actual_marg = min(marg_total, pre_tax[2])
        actual_marg_cg = 0.0
        if marg_total > 0.0 and actual_marg > 0.0:
            cg_share = self.marg_cap_gains / marg_total
            actual_marg_cg = actual_marg * cg_share
            self.marg_cap_gains = max(0.0, self.marg_cap_gains - actual_marg_cg)
            self.marg_principal = max(0.0, self.marg_principal - (actual_marg - actual_marg_cg))

        target_total = pre_tax[0] + pre_tax[1] + pre_tax[2]
        actual_total = actual_tfsa + actual_rrsp + actual_marg
        extra_rrsp = 0.0
        extra_marg_cg = 0.0

        if target_total > 1.0 and actual_total < target_total - 1.0:
            shortfall = target_total - actual_total
            m_bal = self.marg_principal + self.marg_cap_gains
            if shortfall > 0.01 and m_bal > 0.01:
                extra = min(m_bal, shortfall)
                cg_share = self.marg_cap_gains / m_bal
                extra_marg_cg = extra * cg_share
                self.marg_cap_gains = max(0.0, self.marg_cap_gains - extra_marg_cg)
                self.marg_principal = max(0.0, self.marg_principal - (extra - extra_marg_cg))
                actual_total += extra
                shortfall -= extra
            if shortfall > 0.01 and self.tfsa > 0.01:
                extra = min(self.tfsa, shortfall)
                self.tfsa -= extra
                actual_total += extra
                shortfall -= extra
            if shortfall > 0.01 and self.rrsp > 0.01:
                extra_rrsp = min(self.rrsp, shortfall / 0.78)
                self.rrsp -= extra_rrsp
                actual_total += extra_rrsp * 0.78

        # Optional statutory Canadian retirement rules (active during domain-randomized PPO training)
        forced_rrif = 0.0
        gross_cpp = 0.0
        gross_oas = 0.0
        cur_age = getattr(self, "start_age", 60) + self.year
        cum_inf = getattr(self, "cum_inflation", 1.0)
        if getattr(self, "enable_canadian_benefits", False):
            if cur_age >= 65:
                gross_cpp = 16375.0 * cum_inf
                gross_oas = 8600.0 * (1.10 if cur_age >= 75 else 1.0) * cum_inf
            if cur_age >= 71 and self.rrsp > 0.01:
                rrif_rate = 0.20 if cur_age >= 95 else CRA_RRIF_FACTORS_71_PLUS.get(int(cur_age), 0.20)
                forced_rrif = min(self.rrsp, self.rrsp * rrif_rate)
                self.rrsp = max(0.0, self.rrsp - forced_rrif)

        marg_dividends = marg_total * self.dividend_yield
        grossed_up_div = marg_dividends * 1.38
        taxable_income = (
            self.income
            + gross_cpp
            + gross_oas
            + forced_rrif
            + actual_rrsp
            + extra_rrsp
            + (actual_marg_cg + extra_marg_cg) * 0.50
            + grossed_up_div
        )
        post_tax = calculate_post_tax_amount(taxable_income, province, grossed_up_div, cum_inf)
        oas_clawback = 0.0
        if gross_oas > 0.0:
            threshold = 90997.0 * cum_inf
            if taxable_income > threshold:
                oas_clawback = min(gross_oas, 0.15 * (taxable_income - threshold))
        taxes_paid = max(0.0, taxable_income - post_tax) + oas_clawback

        # Reinvest unspent after-tax cashflow (surplus income + CPP/OAS + forced RRIF + dividends)
        # into Non-Reg ACB so forced RRIF cash never vanishes during training.
        if getattr(self, "enable_canadian_benefits", False):
            net_cash_in_hand = (
                self.income
                + gross_cpp
                + gross_oas
                + marg_dividends
                + actual_tfsa
                + actual_rrsp
                + extra_rrsp
                + forced_rrif
                + actual_marg
                - taxes_paid
            )
            surplus_cash = net_cash_in_hand - self.spending
            if surplus_cash > 1.0:
                self.marg_principal += surplus_cash

        tax_penalty = (0.025 if getattr(self, "enable_canadian_benefits", False) else 0.008) * (
            taxes_paid / max(1.0, self.spending)
        )
        self.last_return = annual_return
        self.year += 1
        if self.inflation_rate > 0.0:
            self.spending *= 1.0 + self.inflation_rate
            self.cum_inflation = cum_inf * (1.0 + self.inflation_rate)

        if target_total > 1.0 and actual_total < target_total - 1.0:
            frac = min(0.99, max(0.0, actual_total / target_total))
            return (float(frac - tax_penalty), True, frac, taxes_paid)

        reward = 1.0 - tax_penalty
        done = self.year >= self.max_years
        if done:
            # Score terminal estate on an after-tax basis (RRSP faces terminal deemed-disposition tax,
            # Non-Reg capital gains are 50% included, TFSA is 100% tax-free) using a smooth log1p bonus
            # so PPO keeps optimizing legacy even for large portfolios instead of saturating.
            after_tax_legacy = (
                self.tfsa
                + self.rrsp * 0.55
                + self.marg_principal
                + self.marg_cap_gains * 0.78
            )
            reward += 0.6 * float(np.log1p(max(0.0, after_tax_legacy) / max(1.0, self.spending * 5.0)))

        return (float(reward), done, 1.0, taxes_paid)


class VecTaxEnv:
    def __init__(self, num_envs: int, seed: int = 42, domain_randomize: bool = True, stochastic: bool = True):
        self.envs = [
            SingleTaxEnv(seed=seed + i, domain_randomize=domain_randomize, stochastic=stochastic)
            for i in range(num_envs)
        ]

    def reset(self) -> Tuple[np.ndarray, np.ndarray]:
        obs_list = []
        mask_list = []
        for env in self.envs:
            if env.domain_randomize:
                env.randomize_config()
            else:
                env.year = 0
                env.last_return = env.mean_return
            obs_list.append(env.observe())
            mask_list.append(env.valid_action_mask())
        return np.stack(obs_list), np.stack(mask_list)

    def step(self, actions: np.ndarray) -> Tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray]:
        n = len(self.envs)
        obs = np.zeros((n, OBS_DIM), dtype=np.float32)
        masks = np.zeros((n, NUM_ACTIONS), dtype=np.float32)
        rewards = np.zeros(n, dtype=np.float32)
        dones = np.zeros(n, dtype=bool)
        for i, env in enumerate(self.envs):
            r, d, _, _ = env.step_with_action(int(actions[i]), None)
            if d and env.domain_randomize:
                env.randomize_config()
            obs[i] = env.observe()
            masks[i] = env.valid_action_mask()
            rewards[i] = r
            dones[i] = d
        return obs, masks, rewards, dones


@lru_cache(maxsize=32768)
def _solve_deterministic_tabulated(
    tfsa_bucket: int,
    rrsp_bucket: int,
    marg_p_bucket: int,
    marg_cg_bucket: int,
    spending_bucket: int,
    income_bucket: int,
    mean_ret_bp: int,
    tfsa_ret_bp: int,
    rrsp_ret_bp: int,
    marg_ret_bp: int,
    div_bp: int,
    inf_bp: int,
    province: str,
    max_years: int,
) -> Tuple[int, float, float]:
    return _solve_deterministic_uncached(
        tfsa=float(tfsa_bucket * 500),
        rrsp=float(rrsp_bucket * 500),
        marg_principal=float(marg_p_bucket * 500),
        marg_cap_gains=float(marg_cg_bucket * 500),
        spending_per_year=max(1000.0, float(spending_bucket * 250)),
        income=float(income_bucket * 250),
        mean_return=mean_ret_bp / 10000.0,
        dividend_yield=div_bp / 10000.0,
        inflation_rate=inf_bp / 10000.0,
        province=province,
        max_years=max_years,
        tfsa_mean=tfsa_ret_bp / 10000.0,
        rrsp_mean=rrsp_ret_bp / 10000.0,
        marg_mean=marg_ret_bp / 10000.0,
    )


def solve_deterministic(
    tfsa: float,
    rrsp: float,
    marg_principal: float,
    marg_cap_gains: float,
    spending_per_year: float,
    income: float = 0.0,
    mean_return: float = 0.06,
    dividend_yield: float = 0.02,
    inflation_rate: float = 0.02,
    province: str = "Ontario",
    max_years: int = 80,
    use_table: bool = True,
    tfsa_mean: Optional[float] = None,
    rrsp_mean: Optional[float] = None,
    marg_mean: Optional[float] = None,
) -> Tuple[int, float, float]:
    tm = tfsa_mean if tfsa_mean is not None else mean_return
    rm = rrsp_mean if rrsp_mean is not None else mean_return
    mm = marg_mean if marg_mean is not None else mean_return
    if use_table:
        return _solve_deterministic_tabulated(
            round(tfsa / 500.0),
            round(rrsp / 500.0),
            round(marg_principal / 500.0),
            round(marg_cap_gains / 500.0),
            round(spending_per_year / 250.0),
            round(income / 250.0),
            round(mean_return * 10000),
            round(tm * 10000),
            round(rm * 10000),
            round(mm * 10000),
            round(dividend_yield * 10000),
            round(inflation_rate * 10000),
            province,
            max_years,
        )
    return _solve_deterministic_uncached(
        tfsa, rrsp, marg_principal, marg_cap_gains, spending_per_year,
        income, mean_return, dividend_yield, inflation_rate, province, max_years,
        tm, rm, mm,
    )


def _solve_deterministic_uncached(
    tfsa: float,
    rrsp: float,
    marg_principal: float,
    marg_cap_gains: float,
    spending_per_year: float,
    income: float = 0.0,
    mean_return: float = 0.06,
    dividend_yield: float = 0.02,
    inflation_rate: float = 0.02,
    province: str = "Ontario",
    max_years: int = 80,
    tfsa_mean: Optional[float] = None,
    rrsp_mean: Optional[float] = None,
    marg_mean: Optional[float] = None,
) -> Tuple[int, float, float]:
    best_action = 0
    best_lifespan = -1.0
    best_taxes = float("inf")
    cfg = PortfolioConfig(
        tfsa=tfsa,
        rrsp=rrsp,
        marg_principal=marg_principal,
        marg_cap_gains=marg_cap_gains,
        spending_per_year=spending_per_year,
        income=income,
        mean_return=mean_return,
        std_dev=0.0,
        tfsa_mean=tfsa_mean,
        rrsp_mean=rrsp_mean,
        marg_mean=marg_mean,
        dividend_yield=dividend_yield,
        inflation_rate=inflation_rate,
        province=province,
        max_years=max_years,
        stochastic=False,
    )
    init_env = SingleTaxEnv(seed=0, domain_randomize=False, stochastic=False)
    init_env.set_config(cfg)
    valid_mask = init_env.valid_action_mask()

    for action_idx in range(NUM_ACTIONS):
        if valid_mask[action_idx] < 0.5:
            continue
        env = SingleTaxEnv(seed=0, domain_randomize=False, stochastic=False)
        env.set_config(cfg)
        lifespan = 0.0
        taxes = 0.0
        for _ in range(max_years):
            _, done, frac, tax = env.step_with_action(action_idx, forced_return=None)
            lifespan += frac
            taxes += tax
            if done:
                break
        if lifespan > best_lifespan + 1e-6 or (abs(lifespan - best_lifespan) <= 1e-6 and taxes < best_taxes):
            best_lifespan = lifespan
            best_taxes = taxes
            best_action = action_idx
    return best_action, best_lifespan, best_taxes
