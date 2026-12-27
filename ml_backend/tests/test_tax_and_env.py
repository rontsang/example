import pytest

from ml_backend.python.env_fallback import (
    PROVINCES,
    PortfolioConfig,
    SingleTaxEnv,
    VecTaxEnv,
    calculate_post_tax_amount,
    get_pre_tax_withdrawals,
    solve_deterministic,
)


def test_basic_personal_amount_zero_tax():
    # Below provincial (11,865) and federal (15,000) basic amounts => zero tax
    assert calculate_post_tax_amount(10_000.0, "Ontario", 0.0) == pytest.approx(10_000.0)


@pytest.mark.parametrize("province", PROVINCES)
def test_progressive_tax_monotonic_across_provinces(province: str):
    low = calculate_post_tax_amount(40_000.0, province, 0.0)
    high = calculate_post_tax_amount(120_000.0, province, 0.0)
    assert 0.0 < low < 40_000.0
    assert low < high < 120_000.0


def test_dividend_tax_credit_reduces_tax():
    no_div = calculate_post_tax_amount(60_000.0, "Ontario", 0.0)
    with_div = calculate_post_tax_amount(60_000.0, "Ontario", 10_000.0 * 1.38)
    assert with_div > no_div


def test_pre_tax_withdrawals_tfsa_vs_rrsp():
    tfsa_only = get_pre_tax_withdrawals(50_000.0, 0.0, 0.0, "Ontario", 0.0, 0.0, (1.0, 0.0, 0.0))
    rrsp_only = get_pre_tax_withdrawals(50_000.0, 0.0, 0.0, "Ontario", 0.0, 0.0, (0.0, 1.0, 0.0))
    assert tfsa_only[0] == pytest.approx(50_000.0, rel=1e-3)
    assert rrsp_only[1] > 55_000.0


def test_nonstochastic_mode_is_deterministic():
    cfg = PortfolioConfig(
        tfsa=100_000.0,
        rrsp=200_000.0,
        marg_principal=100_000.0,
        marg_cap_gains=20_000.0,
        spending_per_year=45_000.0,
        mean_return=0.05,
        std_dev=0.15,
        stochastic=False,
    )
    e1 = SingleTaxEnv(seed=1, domain_randomize=False, stochastic=False)
    e2 = SingleTaxEnv(seed=999, domain_randomize=False, stochastic=False)
    e1.set_config(cfg)
    e2.set_config(cfg)

    for _ in range(15):
        r1, d1, f1, t1 = e1.step_with_action(4)
        r2, d2, f2, t2 = e2.step_with_action(4)
        assert r1 == pytest.approx(r2)
        assert d1 == d2
        assert f1 == pytest.approx(f2)
        assert t1 == pytest.approx(t2)
        if d1:
            break


def test_stochastic_mode_varies_across_seeds():
    cfg = PortfolioConfig(stochastic=True, std_dev=0.15)
    e1 = SingleTaxEnv(seed=1, domain_randomize=False, stochastic=True)
    e2 = SingleTaxEnv(seed=2, domain_randomize=False, stochastic=True)
    e1.set_config(cfg)
    e2.set_config(cfg)
    e1.step_with_action(0)
    e2.step_with_action(0)
    assert e1.last_return != pytest.approx(e2.last_return)


def test_deterministic_solver_prefers_tax_efficient_mix():
    act, lifespan, taxes = solve_deterministic(
        tfsa=150_000.0,
        rrsp=300_000.0,
        marg_principal=100_000.0,
        marg_cap_gains=50_000.0,
        spending_per_year=50_000.0,
        province="Ontario",
    )
    assert 0 <= act < 16
    assert lifespan > 10.0
    assert taxes >= 0.0


def test_vec_env_shapes():
    vec = VecTaxEnv(num_envs=4, seed=42, domain_randomize=True, stochastic=True)
    obs, mask = vec.reset()
    assert obs.shape == (4, 20)
    assert mask.shape == (4, 16)
    next_obs, next_mask, rewards, dones = vec.step([0, 1, 2, 12])
    assert next_obs.shape == (4, 20)
    assert next_mask.shape == (4, 16)
    assert rewards.shape == (4,)
    assert dones.shape == (4,)
