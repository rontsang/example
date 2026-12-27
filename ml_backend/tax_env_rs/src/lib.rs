mod env;
mod tax;

use numpy::{PyArray1, PyArray2, PyReadonlyArray1};
use pyo3::prelude::*;
use rayon::prelude::*;

use crate::env::{
    SingleTaxEnv, ACTION_SIMPLEX, NUM_ACTIONS, OBS_DIM,
    PROVINCES,
};
use crate::tax::{calculate_post_tax_amount as calc_post_tax_rs, get_pre_tax_withdrawals as get_pre_tax_rs};

#[pyclass]
pub struct VecTaxEnv {
    envs: Vec<SingleTaxEnv>,
}

#[pymethods]
impl VecTaxEnv {
    #[new]
    #[pyo3(signature = (num_envs, seed=42, domain_randomize=true, stochastic=true))]
    fn new(num_envs: usize, seed: u64, domain_randomize: bool, stochastic: bool) -> Self {
        let envs = (0..num_envs)
            .map(|i| SingleTaxEnv::new(seed + i as u64, domain_randomize, stochastic))
            .collect();
        Self { envs }
    }

    fn reset<'py>(&mut self, py: Python<'py>) -> (Bound<'py, PyArray2<f32>>, Bound<'py, PyArray2<f32>>) {
        let n = self.envs.len();
        let results: Vec<([f32; OBS_DIM], [f32; NUM_ACTIONS])> = self
            .envs
            .par_iter_mut()
            .map(|env| {
                if env.domain_randomize {
                    env.randomize_config();
                } else {
                    env.year = 0;
                    env.last_return = env.mean_return;
                }
                (env.observe(), env.valid_action_mask())
            })
            .collect();

        let mut obs_flat = Vec::with_capacity(n * OBS_DIM);
        let mut mask_flat = Vec::with_capacity(n * NUM_ACTIONS);
        for (o, m) in results {
            obs_flat.extend_from_slice(&o);
            mask_flat.extend_from_slice(&m);
        }

        let obs_arr = PyArray2::from_vec2_bound(
            py,
            &obs_flat.chunks(OBS_DIM).map(|c| c.to_vec()).collect::<Vec<_>>(),
        )
        .unwrap();
        let mask_arr = PyArray2::from_vec2_bound(
            py,
            &mask_flat.chunks(NUM_ACTIONS).map(|c| c.to_vec()).collect::<Vec<_>>(),
        )
        .unwrap();
        (obs_arr, mask_arr)
    }

    fn step<'py>(
        &mut self,
        py: Python<'py>,
        actions: PyReadonlyArray1<'py, i64>,
    ) -> (
        Bound<'py, PyArray2<f32>>,
        Bound<'py, PyArray2<f32>>,
        Bound<'py, PyArray1<f32>>,
        Bound<'py, PyArray1<bool>>,
    ) {
        let acts = actions.as_slice().unwrap();
        let n = self.envs.len();

        let results: Vec<([f32; OBS_DIM], [f32; NUM_ACTIONS], f32, bool)> = self
            .envs
            .par_iter_mut()
            .enumerate()
            .map(|(i, env)| {
                let act = acts[i].max(0) as usize;
                let (reward, done, _, _) = env.step_with_action(act, None);
                if done && env.domain_randomize {
                    env.randomize_config();
                }
                (env.observe(), env.valid_action_mask(), reward, done)
            })
            .collect();

        let mut obs_flat = Vec::with_capacity(n * OBS_DIM);
        let mut mask_flat = Vec::with_capacity(n * NUM_ACTIONS);
        let mut rewards = Vec::with_capacity(n);
        let mut dones = Vec::with_capacity(n);

        for (o, m, r, d) in results {
            obs_flat.extend_from_slice(&o);
            mask_flat.extend_from_slice(&m);
            rewards.push(r);
            dones.push(d);
        }

        let obs_arr = PyArray2::from_vec2_bound(
            py,
            &obs_flat.chunks(OBS_DIM).map(|c| c.to_vec()).collect::<Vec<_>>(),
        )
        .unwrap();
        let mask_arr = PyArray2::from_vec2_bound(
            py,
            &mask_flat.chunks(NUM_ACTIONS).map(|c| c.to_vec()).collect::<Vec<_>>(),
        )
        .unwrap();
        let rew_arr = PyArray1::from_vec_bound(py, rewards);
        let done_arr = PyArray1::from_vec_bound(py, dones);
        (obs_arr, mask_arr, rew_arr, done_arr)
    }
}

#[pyfunction]
fn calculate_post_tax_amount(amount: f64, province: &str, grossed_up_dividends: f64) -> f64 {
    calc_post_tax_rs(amount, province, grossed_up_dividends)
}

#[pyfunction]
fn get_pre_tax_withdrawals(
    post_tax_needed: f64,
    income: f64,
    dividend_yield: f64,
    province: &str,
    marg_principal: f64,
    marg_cap_gains: f64,
    target_pcts: [f64; 3],
) -> [f64; 3] {
    get_pre_tax_rs(
        post_tax_needed,
        income,
        dividend_yield,
        province,
        marg_principal,
        marg_cap_gains,
        target_pcts,
    )
}

#[pyfunction]
fn get_action_simplex() -> Vec<[f64; 3]> {
    ACTION_SIMPLEX.to_vec()
}

#[pyfunction]
fn get_provinces() -> Vec<&'static str> {
    PROVINCES.to_vec()
}

#[pyfunction]
#[pyo3(signature = (tfsa, rrsp, marg_principal, marg_cap_gains, spending_per_year, income=0.0, mean_return=0.06, dividend_yield=0.02, inflation_rate=0.02, province="Ontario", max_years=80))]
fn solve_deterministic(
    tfsa: f64,
    rrsp: f64,
    marg_principal: f64,
    marg_cap_gains: f64,
    spending_per_year: f64,
    income: f64,
    mean_return: f64,
    dividend_yield: f64,
    inflation_rate: f64,
    province: &str,
    max_years: usize,
) -> (usize, f64, f64) {
    let prov_idx = PROVINCES.iter().position(|&p| p == province).unwrap_or(0);
    let cfg = crate::env::PortfolioConfig {
        tfsa,
        rrsp,
        marg_principal,
        marg_cap_gains,
        spending_per_year,
        income,
        mean_return,
        std_dev: 0.0,
        dividend_yield,
        inflation_rate,
        province_idx: prov_idx,
        max_years,
        stochastic: false,
    };
    crate::env::solve_deterministic_best_action(&cfg)
}

#[pymodule]
fn tax_env_rs(m: &Bound<'_, PyModule>) -> PyResult<()> {
    m.add_class::<VecTaxEnv>()?;
    m.add_function(wrap_pyfunction!(calculate_post_tax_amount, m)?)?;
    m.add_function(wrap_pyfunction!(get_pre_tax_withdrawals, m)?)?;
    m.add_function(wrap_pyfunction!(get_action_simplex, m)?)?;
    m.add_function(wrap_pyfunction!(get_provinces, m)?)?;
    m.add_function(wrap_pyfunction!(solve_deterministic, m)?)?;
    Ok(())
}
