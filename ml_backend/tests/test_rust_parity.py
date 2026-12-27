import pytest
import numpy as np

tax_env_rs = pytest.importorskip("tax_env_rs")

from ml_backend.python.env_fallback import (
    PROVINCES,
    calculate_post_tax_amount as py_post_tax,
    get_pre_tax_withdrawals as py_pre_tax,
    solve_deterministic as py_solve_det,
)


@pytest.mark.parametrize("province", PROVINCES)
def test_rust_python_tax_parity(province: str):
    for amount in [10_000.0, 45_000.0, 95_000.0, 210_000.0]:
        for div in [0.0, 5_000.0]:
            rs_val = tax_env_rs.calculate_post_tax_amount(amount, province, div)
            py_val = py_post_tax(amount, province, div)
            assert rs_val == pytest.approx(py_val, rel=1e-9, abs=1e-6)


def test_rust_python_pre_tax_parity():
    rs_w = tax_env_rs.get_pre_tax_withdrawals(
        60_000.0, 10_000.0, 0.02, "Ontario", 120_000.0, 40_000.0, [0.3, 0.4, 0.3]
    )
    py_w = py_pre_tax(
        60_000.0, 10_000.0, 0.02, "Ontario", 120_000.0, 40_000.0, (0.3, 0.4, 0.3)
    )
    assert np.allclose(rs_w, py_w, rtol=1e-6, atol=1e-4)


def test_rust_python_deterministic_solver_parity():
    rs_res = tax_env_rs.solve_deterministic(
        100_000.0, 300_000.0, 150_000.0, 50_000.0, 55_000.0, 0.0, 0.06, 0.02, 0.02, "Ontario", 80
    )
    py_res = py_solve_det(
        100_000.0, 300_000.0, 150_000.0, 50_000.0, 55_000.0, 0.0, 0.06, 0.02, 0.02, "Ontario", 80
    )
    assert rs_res[0] == py_res[0]
    assert rs_res[1] == pytest.approx(py_res[1], rel=1e-6)
