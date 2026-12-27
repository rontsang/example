import asyncio
from pathlib import Path
import httpx
import numpy as np
import onnxruntime as ort

from ml_backend.python.server import create_app
from ml_backend.python.train_ppo import train_ppo


def test_ppo_training_onnx_export_and_server(tmp_path: Path):
    onnx_path = tmp_path / "policy.onnx"
    summary = train_ppo(
        total_updates=4,
        num_envs=8,
        rollout_steps=16,
        minibatch_size=64,
        stochastic=True,
        onnx_out=onnx_path,
    )
    assert onnx_path.exists()
    assert summary["total_steps"] == 4 * 8 * 16

    # Verify ONNX Runtime inference produces valid masked probability distribution
    sess = ort.InferenceSession(str(onnx_path), providers=["CPUExecutionProvider"])
    obs = np.zeros((2, 20), dtype=np.float32)
    mask = np.ones((2, 16), dtype=np.float32)
    mask[0, 5:] = 0.0  # mask out actions 5..15 for row 0
    probs = sess.run(["action_probs"], {"obs": obs, "mask": mask})[0]
    assert probs.shape == (2, 16)
    assert np.allclose(probs.sum(axis=-1), 1.0, atol=1e-5)
    assert np.allclose(probs[0, 5:], 0.0, atol=1e-6)

    # Verify FastAPI server endpoints (both stochastic & non-stochastic)
    app = create_app(onnx_path=onnx_path)
    payload = {
        "tfsa": 120000,
        "rrsp": 320000,
        "marg_principal": 140000,
        "marg_cap_gains": 40000,
        "spending_per_year": 55000,
        "mean_return": 0.06,
        "std_dev": 0.12,
        "province": "Ontario",
        "num_eval_paths": 25,
    }

    async def _check_api():
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://testserver") as client:
            health = await client.get("/health")
            assert health.status_code == 200
            assert health.json()["onnx_loaded"] is True

            det_res = await client.post("/optimize/deterministic", json=payload)
            assert det_res.status_code == 200
            assert det_res.json()["lifespan_years"] > 5.0

            stoch_res = await client.post("/optimize/stochastic", json=payload)
            assert stoch_res.status_code == 200
            assert stoch_res.json()["avg_lifespan"] > 5.0

            mpc_res = await client.post("/optimize/dynamic_mpc", json=payload)
            assert mpc_res.status_code == 200
            assert mpc_res.json()["avg_lifespan"] > 5.0

            cmp_res = await client.post("/optimize/compare", json=payload)
            assert cmp_res.status_code == 200
            body = cmp_res.json()
            assert "stochastic_rl" in body and "dynamic_mpc" in body and "deterministic" in body

    asyncio.run(_check_api())
