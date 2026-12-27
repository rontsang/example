"""
PyTorch PPO Trainer for the Canadian Retirement Tax Optimizer.
Features:
  - Tabulated Expert Dataset (`artifacts/expert_table.npz`) so deterministic expert labels
    and value targets are computed once and reused instantly without recalculating.
  - Tabulated Benchmark Results (`artifacts/benchmark_table.json`) to track convergence.
  - Actor + Critic Warm-Start + Imitation-Anchored PPO on GPU (`cuda`) or CPU.
  - Exports `policy.onnx` for ONNX Runtime server inference.
"""
from __future__ import annotations

import argparse
import json
from pathlib import Path
import time
from typing import Optional, Tuple
import numpy as np
import torch
import torch.nn as nn
import torch.optim as optim

try:
    import tax_env_rs as env_backend
    USING_RUST = True
except ImportError:
    from . import env_fallback as env_backend  # type: ignore
    USING_RUST = False


OBS_DIM = 20
NUM_ACTIONS = 16
ARTIFACTS_DIR = Path(__file__).resolve().parent / "artifacts"
DEFAULT_EXPERT_TABLE = ARTIFACTS_DIR / "expert_table.npz"
DEFAULT_BENCHMARK_TABLE = ARTIFACTS_DIR / "benchmark_table.json"


class ActorCriticPolicy(nn.Module):
    def __init__(self, obs_dim: int = OBS_DIM, num_actions: int = NUM_ACTIONS, hidden_dim: int = 128):
        super().__init__()
        self.actor = nn.Sequential(
            nn.Linear(obs_dim, hidden_dim),
            nn.Tanh(),
            nn.Linear(hidden_dim, hidden_dim),
            nn.Tanh(),
            nn.Linear(hidden_dim, num_actions),
        )
        self.critic = nn.Sequential(
            nn.Linear(obs_dim, hidden_dim),
            nn.Tanh(),
            nn.Linear(hidden_dim, hidden_dim),
            nn.Tanh(),
            nn.Linear(hidden_dim, 1),
        )

    def get_logits_and_value(self, obs: torch.Tensor, mask: torch.Tensor):
        raw_logits = self.actor(obs)
        masked_logits = raw_logits.masked_fill(mask < 0.5, -1e9)
        value = self.critic(obs).squeeze(-1)
        return masked_logits, value


class OnnxExportWrapper(nn.Module):
    """Exports only the inference Actor with action masking + softmax probabilities."""

    def __init__(self, actor: nn.Module):
        super().__init__()
        self.actor = actor

    def forward(self, obs: torch.Tensor, mask: torch.Tensor) -> torch.Tensor:
        raw_logits = self.actor(obs)
        masked_logits = raw_logits + (mask - 1.0) * 1e9
        return torch.softmax(masked_logits, dim=-1)


def export_policy_to_onnx(model: ActorCriticPolicy, output_path: Path) -> Path:
    output_path.parent.mkdir(parents=True, exist_ok=True)
    wrapper = OnnxExportWrapper(model.actor).cpu().eval()
    dummy_obs = torch.zeros(1, OBS_DIM, dtype=torch.float32)
    dummy_mask = torch.ones(1, NUM_ACTIONS, dtype=torch.float32)

    torch.onnx.export(
        wrapper,
        (dummy_obs, dummy_mask),
        str(output_path),
        input_names=["obs", "mask"],
        output_names=["action_probs"],
        dynamic_axes={
            "obs": {0: "batch"},
            "mask": {0: "batch"},
            "action_probs": {0: "batch"},
        },
        opset_version=17,
    )
    return output_path


def build_or_load_expert_table(
    num_samples: int = 3000,
    seed: int = 42,
    table_path: Path = DEFAULT_EXPERT_TABLE,
    gamma: float = 0.985,
) -> Tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray]:
    """
    Loads tabulated expert (obs, mask, action, value_target) from disk if available,
    otherwise computes and saves `expert_table.npz` so we never recalculate over and over.
    """
    table_path.parent.mkdir(parents=True, exist_ok=True)
    obs_list = []
    mask_list = []
    act_list = []
    val_list = []

    if table_path.exists():
        data = np.load(table_path)
        if data["obs"].shape[1] == OBS_DIM:
            existing_n = len(data["obs"])
            if existing_n >= num_samples:
                print(
                    f"[Expert Table] Loaded {num_samples}/{existing_n} cached rows from {table_path.name}",
                    flush=True,
                )
                return (
                    data["obs"][:num_samples],
                    data["mask"][:num_samples],
                    data["act"][:num_samples],
                    data["val"][:num_samples],
                )
            obs_list = list(data["obs"])
            mask_list = list(data["mask"])
            act_list = list(data["act"])
            val_list = list(data["val"])
            print(
                f"[Expert Table] Reusing {existing_n} cached rows from {table_path.name}, generating {num_samples - existing_n} more...",
                flush=True,
            )

    from .env_fallback import PROVINCES, SingleTaxEnv, solve_deterministic

    t0 = time.perf_counter()
    env = SingleTaxEnv(seed=seed + 999 + len(obs_list), domain_randomize=True, stochastic=True)

    while len(obs_list) < num_samples:
        env.randomize_config()
        if env.rng.random() < 0.35:
            # Focus 35% of expert table rows on typical middle-class retirement portfolios ($350k-$900k)
            env.tfsa = float(env.rng.uniform(50_000.0, 200_000.0))
            env.rrsp = float(env.rng.uniform(150_000.0, 600_000.0))
            env.marg_principal = float(env.rng.uniform(40_000.0, 250_000.0))
            env.marg_cap_gains = float(env.rng.uniform(0.0, env.marg_principal * 0.5))
            env.spending = float(env.rng.uniform(40_000.0, 75_000.0))
            env.province_idx = int(env.rng.choice([0, 1, 2, 5]))  # ON, AB, BC, QC
        for _ in range(env.max_years):
            obs = env.observe()
            mask = env.valid_action_mask()
            prov = PROVINCES[env.province_idx]
            rem_years = max(1, env.max_years - env.year)
            act, life_rem, tax_rem = solve_deterministic(
                tfsa=env.tfsa,
                rrsp=env.rrsp,
                marg_principal=env.marg_principal,
                marg_cap_gains=env.marg_cap_gains,
                spending_per_year=env.spending,
                income=env.income,
                mean_return=env.mean_return,
                dividend_yield=env.dividend_yield,
                inflation_rate=env.inflation_rate,
                province=prov,
                max_years=rem_years,
                use_table=True,
                tfsa_mean=env.tfsa_mean,
                rrsp_mean=env.rrsp_mean,
                marg_mean=env.marg_mean,
            )
            if mask[act] < 0.5:
                act = int(np.argmax(mask))

            # Approximate discounted return from remaining lifespan
            approx_val = (1.0 - (gamma ** max(1.0, life_rem))) / (1.0 - gamma)
            obs_list.append(obs)
            mask_list.append(mask)
            act_list.append(act)
            val_list.append(np.float32(approx_val))

            if len(obs_list) >= num_samples:
                break

            _, done, _, _ = env.step_with_action(act)
            if done or env.rng.random() < 0.20:
                break

    obs_arr = np.stack(obs_list).astype(np.float32)
    mask_arr = np.stack(mask_list).astype(np.float32)
    act_arr = np.array(act_list, dtype=np.int64)
    val_arr = np.array(val_list, dtype=np.float32)

    np.savez_compressed(table_path, obs=obs_arr, mask=mask_arr, act=act_arr, val=val_arr)
    print(
        f"[Expert Table] Built & saved {len(obs_arr)} rows to {table_path.name} in {time.perf_counter() - t0:.2f}s",
        flush=True,
    )
    return obs_arr, mask_arr, act_arr, val_arr


def warm_start_bc(
    model: ActorCriticPolicy,
    device: torch.device,
    num_samples: int = 3000,
    seed: int = 42,
    table_path: Path = DEFAULT_EXPERT_TABLE,
) -> Optional[Tuple[torch.Tensor, torch.Tensor, torch.Tensor]]:
    if num_samples <= 0:
        return None

    t0 = time.perf_counter()
    obs_np, mask_np, act_np, val_np = build_or_load_expert_table(
        num_samples=num_samples, seed=seed, table_path=table_path
    )
    obs_t = torch.from_numpy(obs_np).to(device)
    mask_t = torch.from_numpy(mask_np).to(device)
    act_t = torch.from_numpy(act_np).to(device)
    val_t = torch.from_numpy(val_np).to(device)

    opt = optim.Adam(model.parameters(), lr=2e-3)
    ce_loss_fn = nn.CrossEntropyLoss()
    mse_loss_fn = nn.MSELoss()

    batch_sz = 256
    n = len(obs_np)
    for _ in range(120):
        perm = torch.randperm(n, device=device)
        for i in range(0, n, batch_sz):
            idx = perm[i : i + batch_sz]
            logits, v_pred = model.get_logits_and_value(obs_t[idx], mask_t[idx])
            loss_a = ce_loss_fn(logits, act_t[idx])
            loss_v = mse_loss_fn(v_pred, val_t[idx])
            loss = loss_a + 0.05 * loss_v
            opt.zero_grad()
            loss.backward()
            opt.step()

    with torch.no_grad():
        logits, v_pred = model.get_logits_and_value(obs_t, mask_t)
        final_ce = ce_loss_fn(logits, act_t).item()
        acc = (logits.argmax(dim=-1) == act_t).float().mean().item()

    print(
        f"[BC Warm-Start] samples={num_samples} | final_ce_loss={final_ce:.4f} | "
        f"acc={acc*100:.1f}% | elapsed={time.perf_counter() - t0:.2f}s",
        flush=True,
    )
    return obs_t, mask_t, act_t


def train_ppo(
    total_updates: int = 120,
    num_envs: int = 32,
    rollout_steps: int = 64,
    lr: float = 3e-4,
    gamma: float = 0.985,
    gae_lambda: float = 0.95,
    clip_eps: float = 0.2,
    epochs: int = 4,
    minibatch_size: int = 256,
    seed: int = 42,
    stochastic: bool = True,
    bc_samples: int = 0,
    onnx_out: Path = ARTIFACTS_DIR / "policy.onnx",
) -> dict:
    torch.manual_seed(seed)
    np.random.seed(seed)

    device = torch.device("cuda" if torch.cuda.is_available() else "cpu")
    vec_env = env_backend.VecTaxEnv(
        num_envs=num_envs,
        seed=seed,
        domain_randomize=True,
        stochastic=stochastic,
    )

    model = ActorCriticPolicy().to(device)
    expert_tensors = None
    if bc_samples > 0:
        expert_tensors = warm_start_bc(model, device, num_samples=bc_samples, seed=seed)

    optimizer = optim.Adam(model.parameters(), lr=lr, eps=1e-5)
    ce_loss_fn = nn.CrossEntropyLoss()

    obs_np, mask_np = vec_env.reset()
    t0 = time.perf_counter()
    reward_history = []

    for update in range(1, total_updates + 1):
        b_obs = np.zeros((rollout_steps, num_envs, OBS_DIM), dtype=np.float32)
        b_mask = np.zeros((rollout_steps, num_envs, NUM_ACTIONS), dtype=np.float32)
        b_actions = np.zeros((rollout_steps, num_envs), dtype=np.int64)
        b_logprobs = np.zeros((rollout_steps, num_envs), dtype=np.float32)
        b_rewards = np.zeros((rollout_steps, num_envs), dtype=np.float32)
        b_dones = np.zeros((rollout_steps, num_envs), dtype=np.float32)
        b_values = np.zeros((rollout_steps, num_envs), dtype=np.float32)

        for step in range(rollout_steps):
            b_obs[step] = obs_np
            b_mask[step] = mask_np

            with torch.no_grad():
                obs_t = torch.from_numpy(obs_np).to(device)
                mask_t = torch.from_numpy(mask_np).to(device)
                logits, val = model.get_logits_and_value(obs_t, mask_t)
                dist = torch.distributions.Categorical(logits=logits)
                act = dist.sample()
                logp = dist.log_prob(act)

            act_np = act.cpu().numpy()
            next_obs, next_mask, rew_np, done_np = vec_env.step(act_np)

            b_actions[step] = act_np
            b_logprobs[step] = logp.cpu().numpy()
            b_rewards[step] = rew_np
            b_dones[step] = done_np.astype(np.float32)
            b_values[step] = val.cpu().numpy()

            obs_np, mask_np = next_obs, next_mask

        with torch.no_grad():
            next_val = model.critic(torch.from_numpy(obs_np).to(device)).squeeze(-1).cpu().numpy()

        # GAE Advantage computation
        b_advantages = np.zeros_like(b_rewards)
        lastgaelam = np.zeros(num_envs, dtype=np.float32)
        for t in reversed(range(rollout_steps)):
            if t == rollout_steps - 1:
                nextnonterminal = 1.0 - b_dones[t]
                nextvalues = next_val
            else:
                nextnonterminal = 1.0 - b_dones[t]
                nextvalues = b_values[t + 1]
            delta = b_rewards[t] + gamma * nextvalues * nextnonterminal - b_values[t]
            lastgaelam = delta + gamma * gae_lambda * nextnonterminal * lastgaelam
            b_advantages[t] = lastgaelam
        b_returns = b_advantages + b_values

        flat_obs = torch.from_numpy(b_obs.reshape(-1, OBS_DIM)).to(device)
        flat_mask = torch.from_numpy(b_mask.reshape(-1, NUM_ACTIONS)).to(device)
        flat_actions = torch.from_numpy(b_actions.reshape(-1)).to(device)
        flat_logprobs = torch.from_numpy(b_logprobs.reshape(-1)).to(device)
        flat_advantages = torch.from_numpy(b_advantages.reshape(-1)).to(device)
        flat_returns = torch.from_numpy(b_returns.reshape(-1)).to(device)

        batch_size = rollout_steps * num_envs
        inds = np.arange(batch_size)

        for _ in range(epochs):
            np.random.shuffle(inds)
            for start in range(0, batch_size, minibatch_size):
                mb = inds[start : start + minibatch_size]
                logits, new_val = model.get_logits_and_value(flat_obs[mb], flat_mask[mb])
                dist = torch.distributions.Categorical(logits=logits)
                new_logp = dist.log_prob(flat_actions[mb])
                entropy = dist.entropy().mean()

                ratio = torch.exp(new_logp - flat_logprobs[mb])
                mb_adv = flat_advantages[mb]
                mb_adv = (mb_adv - mb_adv.mean()) / (mb_adv.std() + 1e-8)

                pg_loss1 = -mb_adv * ratio
                pg_loss2 = -mb_adv * torch.clamp(ratio, 1.0 - clip_eps, 1.0 + clip_eps)
                pg_loss = torch.max(pg_loss1, pg_loss2).mean()
                v_loss = 0.5 * ((new_val - flat_returns[mb]) ** 2).mean()

                loss = pg_loss - 0.01 * entropy + 0.5 * v_loss

                # Warm-start anchored with expert tax-bracket decisions, then anneal bc_anchor to 0
                # so PPO breaks free to optimize stochastic survival + after-tax legacy.
                if expert_tensors is not None:
                    progress = (update - 1) / max(1, total_updates - 1)
                    bc_weight = max(0.0, 0.5 * (1.0 - progress / 0.6))
                    pg_weight = 1.0 - 0.5 * max(0.0, 1.0 - progress / 0.6)
                    if bc_weight > 0.0:
                        ex_obs, ex_mask, ex_act = expert_tensors
                        ex_idx = torch.randint(0, len(ex_obs), (min(256, len(ex_obs)),), device=device)
                        ex_logits, _ = model.get_logits_and_value(ex_obs[ex_idx], ex_mask[ex_idx])
                        bc_anchor = ce_loss_fn(ex_logits, ex_act[ex_idx])
                        loss = pg_weight * pg_loss - 0.01 * entropy + 0.5 * v_loss + bc_weight * bc_anchor

                optimizer.zero_grad()
                loss.backward()
                nn.utils.clip_grad_norm_(model.parameters(), 0.5)
                optimizer.step()

        mean_step_rew = float(b_rewards.mean())
        reward_history.append(mean_step_rew)

        if update % 20 == 0 or update == total_updates:
            elapsed = time.perf_counter() - t0
            steps_done = update * batch_size
            print(
                f"[Update {update:3d}/{total_updates}] "
                f"steps={steps_done:,} ({steps_done/max(elapsed, 1e-6):,.0f} steps/s) | "
                f"mean_step_reward={mean_step_rew:.4f} | backend={'Rust' if USING_RUST else 'Python'} | device={device}",
                flush=True,
            )

    exported_path = export_policy_to_onnx(model, onnx_out)
    return {
        "onnx_path": str(exported_path),
        "using_rust": USING_RUST,
        "device": str(device),
        "final_mean_step_reward": reward_history[-1] if reward_history else 0.0,
        "total_steps": total_updates * rollout_steps * num_envs,
    }


def evaluate_and_tabulate(
    onnx_path: Path = ARTIFACTS_DIR / "policy.onnx",
    table_out: Path = DEFAULT_BENCHMARK_TABLE,
    num_eval_paths: int = 100,
) -> dict:
    """
    Evaluates Stochastic RL (`policy.onnx`), Dynamic MPC (cached via lookup table),
    and Static Deterministic across a suite of test portfolios, and saves the tabulated
    results to `artifacts/benchmark_table.json` so they don't have to be recalculated.
    """
    import asyncio
    import httpx
    from .server import create_app

    app = create_app(onnx_path=onnx_path)
    scenarios = [
        {
            "name": "Balanced Ontario ($600k total, $55k spend, 6% mean, 12% vol)",
            "payload": {
                "tfsa": 100000,
                "rrsp": 350000,
                "marg_principal": 150000,
                "marg_cap_gains": 50000,
                "spending_per_year": 55000,
                "mean_return": 0.06,
                "std_dev": 0.12,
                "province": "Ontario",
                "num_eval_paths": num_eval_paths,
                "target_years": 25,
            },
        },
        {
            "name": "High RRSP BC ($700k total, $60k spend, 5.5% mean, 14% vol)",
            "payload": {
                "tfsa": 80000,
                "rrsp": 500000,
                "marg_principal": 120000,
                "marg_cap_gains": 40000,
                "spending_per_year": 60000,
                "mean_return": 0.055,
                "std_dev": 0.14,
                "province": "British Columbia",
                "num_eval_paths": num_eval_paths,
                "target_years": 25,
            },
        },
        {
            "name": "Margin-Heavy, $0 Cap Gains ($630k total, $60k spend, Ontario)",
            "payload": {
                "tfsa": 50000,
                "rrsp": 80000,
                "marg_principal": 500000,
                "marg_cap_gains": 0,
                "spending_per_year": 60000,
                "income": 0,
                "mean_return": 0.06,
                "std_dev": 0.12,
                "province": "Ontario",
                "num_eval_paths": num_eval_paths,
                "target_years": 20,
            },
        },
        {
            "name": "High External Income ($85k pension, $110k spend, Quebec)",
            "payload": {
                "tfsa": 200000,
                "rrsp": 300000,
                "marg_principal": 200000,
                "marg_cap_gains": 20000,
                "spending_per_year": 110000,
                "income": 85000,
                "mean_return": 0.06,
                "std_dev": 0.12,
                "province": "Quebec",
                "num_eval_paths": num_eval_paths,
                "target_years": 20,
            },
        },
        {
            "name": "Small RRSP + Big TFSA ($400k TFSA, $60k RRSP, BC)",
            "payload": {
                "tfsa": 400000,
                "rrsp": 60000,
                "marg_principal": 50000,
                "marg_cap_gains": 10000,
                "spending_per_year": 50000,
                "income": 0,
                "mean_return": 0.06,
                "std_dev": 0.12,
                "province": "British Columbia",
                "num_eval_paths": num_eval_paths,
                "target_years": 20,
            },
        },
        {
            "name": "Non-Stochastic Sanity Check (0% vol, Ontario)",
            "payload": {
                "tfsa": 100000,
                "rrsp": 350000,
                "marg_principal": 150000,
                "marg_cap_gains": 50000,
                "spending_per_year": 55000,
                "mean_return": 0.06,
                "std_dev": 0.0,
                "province": "Ontario",
                "num_eval_paths": 10,
                "target_years": 20,
            },
        },
    ]

    async def _run():
        transport = httpx.ASGITransport(app=app)
        results = []
        async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
            for sc in scenarios:
                res = await client.post("/optimize/compare", json=sc["payload"])
                body = res.json()
                results.append({"scenario": sc["name"], **body})
        return results

    rows = asyncio.run(_run())
    table_out.parent.mkdir(parents=True, exist_ok=True)
    table_out.write_text(json.dumps(rows, indent=2), encoding="utf-8")
    return {"benchmark_table_path": str(table_out), "scenarios": rows}


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--updates", type=int, default=120)
    parser.add_argument("--envs", type=int, default=32)
    parser.add_argument("--steps", type=int, default=64)
    parser.add_argument("--nonstochastic", action="store_true")
    parser.add_argument("--bc-samples", type=int, default=3000)
    parser.add_argument("--tabulate", action="store_true")
    parser.add_argument(
        "--out",
        type=Path,
        default=ARTIFACTS_DIR / "policy.onnx",
    )
    args = parser.parse_args()
    summary = train_ppo(
        total_updates=args.updates,
        num_envs=args.envs,
        rollout_steps=args.steps,
        stochastic=not args.nonstochastic,
        bc_samples=args.bc_samples,
        onnx_out=args.out,
    )
    print("Training complete:", summary, flush=True)
    if args.tabulate:
        tab = evaluate_and_tabulate(onnx_path=args.out)
        print(json.dumps(tab, indent=2), flush=True)
