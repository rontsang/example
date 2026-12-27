use rand::rngs::SmallRng;
use rand::{Rng, SeedableRng};
use rand_distr::Normal;

use crate::tax::{calculate_post_tax_amount, get_pre_tax_withdrawals};

pub const OBS_DIM: usize = 14;
pub const NUM_ACTIONS: usize = 16;

pub const ACTION_SIMPLEX: [[f64; 3]; NUM_ACTIONS] = [
    [1.0, 0.0, 0.0],
    [0.0, 1.0, 0.0],
    [0.0, 0.0, 1.0],
    [0.75, 0.25, 0.0],
    [0.5, 0.5, 0.0],
    [0.25, 0.75, 0.0],
    [0.75, 0.0, 0.25],
    [0.5, 0.0, 0.5],
    [0.25, 0.0, 0.75],
    [0.0, 0.75, 0.25],
    [0.0, 0.5, 0.5],
    [0.0, 0.25, 0.75],
    [0.34, 0.33, 0.33],
    [0.5, 0.25, 0.25],
    [0.25, 0.5, 0.25],
    [0.25, 0.25, 0.5],
];

pub const PROVINCES: &[&str] = &[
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
];

#[derive(Clone, Debug)]
pub struct PortfolioConfig {
    pub tfsa: f64,
    pub rrsp: f64,
    pub marg_principal: f64,
    pub marg_cap_gains: f64,
    pub spending_per_year: f64,
    pub income: f64,
    pub mean_return: f64,
    pub std_dev: f64,
    pub dividend_yield: f64,
    pub inflation_rate: f64,
    pub province_idx: usize,
    pub max_years: usize,
    pub stochastic: bool,
}

impl Default for PortfolioConfig {
    fn default() -> Self {
        Self {
            tfsa: 100_000.0,
            rrsp: 300_000.0,
            marg_principal: 150_000.0,
            marg_cap_gains: 50_000.0,
            spending_per_year: 55_000.0,
            income: 0.0,
            mean_return: 0.06,
            std_dev: 0.12,
            dividend_yield: 0.02,
            inflation_rate: 0.02,
            province_idx: 0,
            max_years: 80,
            stochastic: true,
        }
    }
}

pub struct SingleTaxEnv {
    pub tfsa: f64,
    pub rrsp: f64,
    pub marg_principal: f64,
    pub marg_cap_gains: f64,
    pub spending: f64,
    pub income: f64,
    pub mean_return: f64,
    pub std_dev: f64,
    pub dividend_yield: f64,
    pub inflation_rate: f64,
    pub province_idx: usize,
    pub max_years: usize,
    pub stochastic: bool,
    pub domain_randomize: bool,
    pub year: usize,
    pub last_return: f64,
    pub rng: SmallRng,
}

impl SingleTaxEnv {
    pub fn new(seed: u64, domain_randomize: bool, stochastic: bool) -> Self {
        let mut env = Self {
            tfsa: 100_000.0,
            rrsp: 300_000.0,
            marg_principal: 150_000.0,
            marg_cap_gains: 50_000.0,
            spending: 55_000.0,
            income: 0.0,
            mean_return: 0.06,
            std_dev: if stochastic { 0.12 } else { 0.0 },
            dividend_yield: 0.02,
            inflation_rate: 0.02,
            province_idx: 0,
            max_years: 80,
            stochastic,
            domain_randomize,
            year: 0,
            last_return: 0.06,
            rng: SmallRng::seed_from_u64(seed),
        };
        if domain_randomize {
            env.randomize_config();
        }
        env
    }

    pub fn set_config(&mut self, cfg: &PortfolioConfig) {
        self.tfsa = cfg.tfsa;
        self.rrsp = cfg.rrsp;
        self.marg_principal = cfg.marg_principal;
        self.marg_cap_gains = cfg.marg_cap_gains;
        self.spending = cfg.spending_per_year;
        self.income = cfg.income;
        self.mean_return = cfg.mean_return;
        self.std_dev = if cfg.stochastic { cfg.std_dev } else { 0.0 };
        self.dividend_yield = cfg.dividend_yield;
        self.inflation_rate = cfg.inflation_rate;
        self.province_idx = cfg.province_idx.min(PROVINCES.len() - 1);
        self.max_years = cfg.max_years;
        self.stochastic = cfg.stochastic;
        self.year = 0;
        self.last_return = cfg.mean_return;
    }

    pub fn randomize_config(&mut self) {
        let total_wealth: f64 = self.rng.gen_range(200_000.0..2_500_000.0);
        let w1: f64 = self.rng.gen_range(0.05..1.0);
        let w2: f64 = self.rng.gen_range(0.05..1.0);
        let w3: f64 = self.rng.gen_range(0.05..1.0);
        let w_sum = w1 + w2 + w3;

        self.tfsa = total_wealth * (w1 / w_sum);
        self.rrsp = total_wealth * (w2 / w_sum);
        let marg_total = total_wealth * (w3 / w_sum);
        let cg_frac: f64 = self.rng.gen_range(0.0..0.6);
        self.marg_cap_gains = marg_total * cg_frac;
        self.marg_principal = marg_total - self.marg_cap_gains;

        let withdraw_rate: f64 = self.rng.gen_range(0.03..0.09);
        self.spending = (total_wealth * withdraw_rate).max(20_000.0);
        self.income = if self.rng.gen_bool(0.4) {
            self.rng.gen_range(5_000.0..25_000.0)
        } else {
            0.0
        };
        self.mean_return = self.rng.gen_range(0.03..0.09);
        self.std_dev = if self.stochastic {
            self.rng.gen_range(0.04..0.20)
        } else {
            0.0
        };
        self.dividend_yield = self.rng.gen_range(0.0..0.04);
        self.inflation_rate = self.rng.gen_range(0.01..0.035);
        self.province_idx = self.rng.gen_range(0..PROVINCES.len());
        self.year = 0;
        self.last_return = self.mean_return;
    }

    pub fn valid_action_mask(&self) -> [f32; NUM_ACTIONS] {
        let has_tfsa = self.tfsa > 0.01;
        let has_rrsp = self.rrsp > 0.01;
        let has_marg = (self.marg_principal + self.marg_cap_gains) > 0.01;

        let mut mask = [0.0_f32; NUM_ACTIONS];
        let mut any = false;
        for i in 0..NUM_ACTIONS {
            let [pt, pr, pm] = ACTION_SIMPLEX[i];
            let active_sum = (if has_tfsa { pt } else { 0.0 })
                + (if has_rrsp { pr } else { 0.0 })
                + (if has_marg { pm } else { 0.0 });
            let uses_inactive = (!has_tfsa && pt > 0.0)
                || (!has_rrsp && pr > 0.0)
                || (!has_marg && pm > 0.0);
            if active_sum > 0.0 && !uses_inactive {
                mask[i] = 1.0;
                any = true;
            }
        }
        if !any {
            mask = [1.0_f32; NUM_ACTIONS];
        }
        mask
    }

    pub fn observe(&self) -> [f32; OBS_DIM] {
        let marg = self.marg_principal + self.marg_cap_gains;
        let total = (self.tfsa + self.rrsp + marg).max(1.0);
        let runway = (total / (self.spending * 30.0).max(1.0)).clamp(0.0, 1.0);
        let marg_cg_ratio = if marg > 0.0 {
            (self.marg_cap_gains / marg).clamp(0.0, 1.0)
        } else {
            0.0
        };
        let z_ret = if self.stochastic && self.std_dev > 0.01 {
            ((self.last_return - self.mean_return) / self.std_dev).clamp(-3.0, 3.0) / 3.0
        } else {
            0.0
        };
        let time_frac = (self.year as f64 / self.max_years.max(1) as f64).clamp(0.0, 1.0);

        [
            (self.tfsa / total) as f32,
            (self.rrsp / total) as f32,
            (marg / total) as f32,
            runway as f32,
            marg_cg_ratio as f32,
            z_ret as f32,
            time_frac as f32,
            (self.mean_return / 0.15).clamp(0.0, 1.0) as f32,
            (self.std_dev / 0.30).clamp(0.0, 1.0) as f32,
            (self.inflation_rate / 0.10).clamp(0.0, 1.0) as f32,
            (self.dividend_yield / 0.10).clamp(0.0, 1.0) as f32,
            (self.province_idx as f64 / (PROVINCES.len() - 1) as f64) as f32,
            (self.spending / 150_000.0).clamp(0.0, 1.0) as f32,
            (self.income / 100_000.0).clamp(0.0, 1.0) as f32,
        ]
    }

    fn normalize_pct(&self, raw: [f64; 3]) -> [f64; 3] {
        let marg = self.marg_principal + self.marg_cap_gains;
        let bals = [self.tfsa, self.rrsp, marg];
        let mut m = [
            if bals[0] > 0.01 { raw[0] } else { 0.0 },
            if bals[1] > 0.01 { raw[1] } else { 0.0 },
            if bals[2] > 0.01 { raw[2] } else { 0.0 },
        ];
        let s: f64 = m.iter().sum();
        if s <= 1e-6 {
            let cnt = bals.iter().filter(|&&b| b > 0.01).count();
            if cnt == 0 {
                return [0.0, 0.0, 0.0];
            }
            return [
                if bals[0] > 0.01 { 1.0 / cnt as f64 } else { 0.0 },
                if bals[1] > 0.01 { 1.0 / cnt as f64 } else { 0.0 },
                if bals[2] > 0.01 { 1.0 / cnt as f64 } else { 0.0 },
            ];
        }
        m[0] /= s;
        m[1] /= s;
        m[2] /= s;
        m
    }

    /// Returns (reward, done, survived_fraction, taxes_paid)
    pub fn step_with_action(&mut self, action_idx: usize, forced_return: Option<f64>) -> (f32, bool, f64, f64) {
        let annual_return = match forced_return {
            Some(r) => r,
            None => {
                if self.stochastic && self.std_dev > 0.0 {
                    let normal = Normal::new(self.mean_return, self.std_dev).unwrap();
                    self.rng.sample(normal).clamp(-0.60, 0.80)
                } else {
                    self.mean_return
                }
            }
        };

        let eff_growth = annual_return - self.dividend_yield;
        if self.tfsa > 0.0 {
            self.tfsa = (self.tfsa * (1.0 + eff_growth) * (1.0 + self.dividend_yield)).max(0.0);
        }
        if self.rrsp > 0.0 {
            self.rrsp = (self.rrsp * (1.0 + eff_growth) * (1.0 + self.dividend_yield)).max(0.0);
        }
        let marg_old = self.marg_principal + self.marg_cap_gains;
        if marg_old > 0.0 {
            let new_total = (marg_old * (1.0 + eff_growth)).max(0.0);
            if new_total <= self.marg_principal {
                self.marg_principal = new_total;
                self.marg_cap_gains = 0.0;
            } else {
                self.marg_cap_gains = new_total - self.marg_principal;
            }
            self.marg_principal += new_total * self.dividend_yield;
        }

        let total_port = self.tfsa + self.rrsp + self.marg_principal + self.marg_cap_gains;
        if total_port <= 0.01 {
            self.last_return = annual_return;
            self.year += 1;
            return (0.0, true, 0.0, 0.0);
        }

        let pct = self.normalize_pct(ACTION_SIMPLEX[action_idx.min(NUM_ACTIONS - 1)]);
        let province = PROVINCES[self.province_idx];
        let pre_tax = get_pre_tax_withdrawals(
            self.spending,
            self.income,
            self.dividend_yield,
            province,
            self.marg_principal,
            self.marg_cap_gains,
            pct,
        );

        let actual_tfsa = self.tfsa.min(pre_tax[0]);
        self.tfsa -= actual_tfsa;

        let actual_rrsp = self.rrsp.min(pre_tax[1]);
        self.rrsp -= actual_rrsp;

        let marg_total = self.marg_principal + self.marg_cap_gains;
        let actual_marg = marg_total.min(pre_tax[2]);
        let mut actual_marg_cg = 0.0;
        if marg_total > 0.0 && actual_marg > 0.0 {
            let cg_share = self.marg_cap_gains / marg_total;
            actual_marg_cg = actual_marg * cg_share;
            self.marg_cap_gains = (self.marg_cap_gains - actual_marg_cg).max(0.0);
            self.marg_principal = (self.marg_principal - (actual_marg - actual_marg_cg)).max(0.0);
        }

        let target_total = pre_tax[0] + pre_tax[1] + pre_tax[2];
        let mut actual_total = actual_tfsa + actual_rrsp + actual_marg;
        let mut extra_rrsp = 0.0;
        let mut extra_marg_cg = 0.0;

        if target_total > 1.0 && actual_total < target_total - 1.0 {
            let mut shortfall = target_total - actual_total;

            let m_bal = self.marg_principal + self.marg_cap_gains;
            if shortfall > 0.01 && m_bal > 0.01 {
                let extra = m_bal.min(shortfall);
                let cg_share = self.marg_cap_gains / m_bal;
                extra_marg_cg = extra * cg_share;
                self.marg_cap_gains = (self.marg_cap_gains - extra_marg_cg).max(0.0);
                self.marg_principal = (self.marg_principal - (extra - extra_marg_cg)).max(0.0);
                actual_total += extra;
                shortfall -= extra;
            }
            if shortfall > 0.01 && self.tfsa > 0.01 {
                let extra = self.tfsa.min(shortfall);
                self.tfsa -= extra;
                actual_total += extra;
                shortfall -= extra;
            }
            if shortfall > 0.01 && self.rrsp > 0.01 {
                extra_rrsp = self.rrsp.min(shortfall / 0.78);
                self.rrsp -= extra_rrsp;
                let net_added = extra_rrsp * 0.78;
                actual_total += net_added;
            }
        }

        let grossed_up_div = marg_total * self.dividend_yield * 1.38;
        let taxable_income = self.income
            + actual_rrsp
            + extra_rrsp
            + (actual_marg_cg + extra_marg_cg) * 0.50
            + grossed_up_div;
        let post_tax = calculate_post_tax_amount(taxable_income, province, grossed_up_div);
        let taxes_paid = (taxable_income - post_tax).max(0.0);

        let tax_penalty = 0.008 * (taxes_paid / self.spending.max(1.0));
        self.last_return = annual_return;
        self.year += 1;
        if self.inflation_rate > 0.0 {
            self.spending *= 1.0 + self.inflation_rate;
        }

        if target_total > 1.0 && actual_total < target_total - 1.0 {
            let frac = (actual_total / target_total).clamp(0.0, 0.99);
            let reward = (frac - tax_penalty) as f32;
            return (reward, true, frac, taxes_paid);
        }

        let mut reward = 1.0 - tax_penalty;
        let done = self.year >= self.max_years;
        if done {
            let rem = self.tfsa + self.rrsp + self.marg_principal + self.marg_cap_gains;
            reward += 0.25 * (rem / (self.spending * 10.0).max(1.0)).min(5.0);
        }

        (reward as f32, done, 1.0, taxes_paid)
    }
}

/// Non-stochastic (deterministic) grid-search solver over constant action simplex
pub fn solve_deterministic_best_action(cfg: &PortfolioConfig) -> (usize, f64, f64) {
    let mut best_action = 0usize;
    let mut best_lifespan = -1.0_f64;
    let mut best_taxes = f64::INFINITY;

    let mut det_cfg = cfg.clone();
    det_cfg.stochastic = false;
    det_cfg.std_dev = 0.0;

    let mut init_env = SingleTaxEnv::new(0, false, false);
    init_env.set_config(&det_cfg);
    let valid_mask = init_env.valid_action_mask();

    for action_idx in 0..NUM_ACTIONS {
        if valid_mask[action_idx] < 0.5 {
            continue;
        }
        let mut env = SingleTaxEnv::new(0, false, false);
        env.set_config(&det_cfg);

        let mut lifespan = 0.0;
        let mut total_taxes = 0.0;
        for _ in 0..det_cfg.max_years {
            let (_, done, frac, taxes) = env.step_with_action(action_idx, Some(det_cfg.mean_return));
            lifespan += frac;
            total_taxes += taxes;
            if done {
                break;
            }
        }
        if lifespan > best_lifespan + 1e-6
            || ((lifespan - best_lifespan).abs() <= 1e-6 && total_taxes < best_taxes)
        {
            best_lifespan = lifespan;
            best_taxes = total_taxes;
            best_action = action_idx;
        }
    }

    (best_action, best_lifespan, best_taxes)
}
