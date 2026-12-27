"""
Joint PPO Trainer: Withdrawal Strategy + Dynamic Equity/Bond Allocation
Conditioned on user's safety floor & funded ratio.

Reuses real Canadian tax math from env_fallback.py (provincial brackets,
BPA credit, Ontario surtax, Quebec abatement, CPP/OAS/clawback, RRIF 71+).

Exports:
  - ml_backend/python/artifacts/joint_policy.onnx
  - demo-client/src/app/services/pretrained-joint-rl-weights.ts
"""

from __future__ import annotations

import json
import math
import os
import sys
import time
from pathlib import Path
from typing import List, Tuple

import numpy as np
import torch
import torch.nn as nn
import torch.nn.functional as F
from torch.distributions import Categorical

HERE = Path(__file__).resolve().parent
if str(HERE) not in sys.path:
    sys.path.insert(0, str(HERE))

from env_fallback import (
    CRA_RRIF_FACTORS_71_PLUS,
    calculate_post_tax_amount,
    get_pre_tax_withdrawals,
)

JOINT_OBS_DIM = 12
WITHDRAWAL_ORDERS: List[Tuple[str, Tuple[float, float, float]]] = [
    ("RRSP-First", (0.05, 0.80, 0.15)),
    ("Bracket-Smooth", (0.20, 0.40, 0.40)),
    ("OAS-Shield", (0.30, 0.15, 0.55)),
]
EQUITY_TIERS: List[float] = [1.00, 0.80, 0.60, 0.40, 0.20]
JOINT_NUM_ACTIONS = len(WITHDRAWAL_ORDERS) * len(EQUITY_TIERS)  # 15

PROVINCES = ["Ontario", "British Columbia", "Alberta", "Quebec"]


class JointRetirementEnv:
    """Fast real-tax Canadian retirement env with dynamic equity/bond control."""

    def __init__(self, seed: int = 42):
        self.rng = np.random.default_rng(seed)
        self.reset()

    def reset(self) -> np.ndarray:
        self.province = PROVINCES[int(self.rng.integers(0, len(PROVINCES)))]
        total = float(self.rng.uniform(500_000.0, 5_000_000.0))
        w = self.rng.dirichlet([1.0, 1.2, 1.8])
        self.tfsa = total * float(w[0])
        self.rrsp = total * float(w[1])
        marg_tot = total * float(w[2])
        cg_frac = float(self.rng.uniform(0.10, 0.50))
        self.marg_p = marg_tot * (1.0 - cg_frac)
        self.marg_cg = marg_tot * cg_frac
        self.init_total = total

        self.start_age = int(self.rng.integers(32, 66))
        self.horizon = int(self.rng.integers(15, 52))
        self.age = self.start_age
        self.year = 0

        # Withdrawal rates from 1.5% to 6.5%
        wr = float(self.rng.uniform(0.015, 0.065))
        self.spend = max(35_000.0, total * wr)
        self.income = float(self.rng.uniform(0.0, min(90_000.0, self.spend * 0.65)))
        self.cum_inf = 1.0
        self.last_eq_ret = 0.08
        self.regime = 0  # 0 = normal, 1 = bear/crash cluster

        # 50% unconstrained (best median), 50% floor-constrained
        if self.rng.random() < 0.50:
            self.has_floor = False
            self.safety_floor = 0.0
        else:
            self.has_floor = True
            self.safety_floor = total * float(self.rng.uniform(0.30, 0.75))

        return self.observe()

    def total(self) -> float:
        return self.tfsa + self.rrsp + self.marg_p + self.marg_cg

    def observe(self) -> np.ndarray:
        tot = max(1.0, self.total())
        real_tot = tot / max(1e-6, self.cum_inf)
        tfsa_s = self.tfsa / tot
        rrsp_s = self.rrsp / tot
        marg_s = (self.marg_p + self.marg_cg) / tot
        age_n = np.clip((self.age - 30.0) / 70.0, 0.0, 1.0)
        rem_n = np.clip((self.horizon - self.year) / 55.0, 0.0, 1.0)
        spend_rate_n = np.clip((self.spend / tot) / 0.12, 0.0, 1.0)
        has_floor_f = 1.0 if self.has_floor else 0.0
        if self.has_floor and self.safety_floor > 0.0:
            # 0.0 at floor, 1.0 at >= 2.5x floor, negative if below floor
            cushion = np.clip((real_tot - self.safety_floor) / (1.5 * self.safety_floor), -1.0, 1.0)
        else:
            cushion = 1.0
        last_ret_n = np.clip(self.last_eq_ret / 0.40, -1.0, 1.0)
        inf_n = np.clip((self.cum_inf - 1.0) / 3.0, 0.0, 1.0)
        inc_ratio_n = np.clip(self.income / max(1.0, self.spend), 0.0, 1.0)
        oas_flag = 1.0 if self.age >= 65 else 0.0
        return np.array(
            [
                tfsa_s,
                rrsp_s,
                marg_s,
                age_n,
                rem_n,
                spend_rate_n,
                has_floor_f,
                cushion,
                last_ret_n,
                inf_n,
                inc_ratio_n,
                oas_flag,
            ],
            dtype=np.float32,
        )

    def _sample_market(self) -> Tuple[float, float, float]:
        # Regime-switching correlated historical-calibrated returns (equity, bond, cpi)
        if self.regime == 0:
            if self.rng.random() < 0.12:
                self.regime = 1
        else:
            if self.rng.random() < 0.42:
                self.regime = 0

        if self.regime == 0:
            eq = float(self.rng.normal(0.115, 0.145))
            bond = float(self.rng.normal(0.042, 0.052))
            cpi = float(np.clip(self.rng.normal(0.024, 0.011), 0.002, 0.07))
        else:
            eq = float(self.rng.normal(-0.145, 0.195))
            bond = float(self.rng.normal(0.055, 0.068))
            cpi = float(np.clip(self.rng.normal(0.032, 0.018), 0.002, 0.095))
        eq = float(np.clip(eq, -0.52, 0.45))
        bond = float(np.clip(bond, -0.18, 0.22))
        return eq, bond, cpi

    def step(self, action: int) -> Tuple[np.ndarray, float, bool]:
        w_idx = action // len(EQUITY_TIERS)
        e_idx = action % len(EQUITY_TIERS)
        w_tfsa, w_rrsp, w_marg = WITHDRAWAL_ORDERS[w_idx][1]
        eq_wt = EQUITY_TIERS[e_idx]
        bond_wt = 1.0 - eq_wt

        # CPP / OAS indexed income at 65+
        cpp_oas = (10_500.0 + 8_500.0) * self.cum_inf if self.age >= 65 else 0.0
        eff_income = self.income + cpp_oas
        eff_spend = self.spend

        # Normalize withdrawal split across non-empty accounts
        av = np.array(
            [1.0 if self.tfsa > 1.0 else 0.0, 1.0 if self.rrsp > 1.0 else 0.0, 1.0 if (self.marg_p + self.marg_cg) > 1.0 else 0.0]
        )
        ws = np.array([w_tfsa, w_rrsp, w_marg]) * av
        if ws.sum() <= 1e-6:
            return self.observe(), -5.0, True
        ws = ws / ws.sum()

        marg_tot = self.marg_p + self.marg_cg
        cg_ratio = (self.marg_cg / marg_tot) if marg_tot > 1.0 else 0.0
        div_yield = 0.016 * eq_wt + 0.032 * bond_wt
        div_amt = marg_tot * div_yield

        # Use real Canadian tax math from env_fallback.py
        req_t, req_r, req_m = get_pre_tax_withdrawals(
            eff_spend,
            eff_income,
            div_yield,
            self.province,
            self.marg_p,
            self.marg_cg,
            (float(ws[0]), float(ws[1]), float(ws[2])),
        )

        # Enforce mandatory CRA RRIF minimums at 71+
        if self.age >= 71 and self.rrsp > 1.0:
            rrif_factor = CRA_RRIF_FACTORS_71_PLUS.get(min(95, self.age), 0.20)
            req_r = max(req_r, self.rrsp * rrif_factor)

        draw_t = min(self.tfsa, req_t)
        draw_r = min(self.rrsp, req_r)
        draw_m = min(marg_tot, req_m)
        taxable_m = draw_m * cg_ratio * 0.5
        pre_tax_tot = eff_income + draw_r + taxable_m + div_amt
        post_tax_tot = calculate_post_tax_amount(pre_tax_tot, self.province, 0.0)
        taxes_paid = max(0.0, pre_tax_tot - post_tax_tot)

        # OAS clawback above indexed $90,997
        oas_clawback = 0.0
        if self.age >= 65 and pre_tax_tot > 90_997.0 * self.cum_inf:
            oas_clawback = min(8_500.0 * self.cum_inf, 0.15 * (pre_tax_tot - 90_997.0 * self.cum_inf))
            taxes_paid += oas_clawback

        self.tfsa -= draw_t
        self.rrsp -= draw_r
        if marg_tot > 1.0 and draw_m > 0.0:
            p_frac = self.marg_p / marg_tot
            self.marg_p = max(0.0, self.marg_p - draw_m * p_frac)
            self.marg_cg = max(0.0, self.marg_cg - draw_m * (1.0 - p_frac))

        # Market step with dynamic equity/bond blend
        prev_real_tot = self.total() / max(1e-6, self.cum_inf)
        eq_ret, bond_ret, cpi = self._sample_market()
        self.last_eq_ret = eq_ret
        port_ret = eq_wt * eq_ret + bond_wt * bond_ret
        marg_price_ret = port_ret - div_yield

        self.tfsa = max(0.0, self.tfsa * (1.0 + port_ret))
        self.rrsp = max(0.0, self.rrsp * (1.0 + port_ret))
        marg_after = max(0.0, self.marg_p + self.marg_cg)
        new_marg = marg_after * (1.0 + marg_price_ret)
        delta_m = new_marg - marg_after
        if delta_m >= 0.0:
            self.marg_cg += delta_m
        else:
            red_cg = min(self.marg_cg, -delta_m)
            self.marg_cg -= red_cg
            self.marg_p = max(0.0, self.marg_p - (-delta_m - red_cg))

        # CPI step
        self.spend *= 1.0 + cpi
        self.income *= 1.0 + cpi
        self.cum_inf *= 1.0 + cpi
        self.year += 1
        self.age += 1

        end_tot = self.total()
        real_tot = end_tot / max(1e-6, self.cum_inf)

        # Reward: survival + real compounding + low tax drag + state-dependent floor protection
        tax_drag = min(1.0, taxes_paid / max(1.0, eff_spend))
        real_growth_step = math.log(max(0.5, min(1.6, real_tot / max(1.0, prev_real_tot))))
        reward = 0.18 + 0.90 * real_growth_step - 0.15 * tax_drag

        if self.has_floor and self.safety_floor > 0.0:
            if real_tot < self.safety_floor:
                shortfall = (self.safety_floor - real_tot) / self.safety_floor
                # Steep penalty when below the floor so RL de-risks dynamically in crashes
                reward -= 0.95 * shortfall + 0.18
            elif real_tot < self.safety_floor * 1.25:
                # Gentle caution taper near floor
                reward -= 0.06 * (1.0 - (real_tot - self.safety_floor) / (0.25 * self.safety_floor))

        done = False
        if end_tot <= 500.0:
            reward -= 6.0
            done = True
        elif self.year >= self.horizon:
            # Strong smooth log1p real terminal wealth bonus (rewards staying aggressive when safe!)
            real_ratio = max(0.0, real_tot / max(1.0, self.init_total))
            reward += 2.5 * math.log1p(real_ratio)
            done = True

        return self.observe(), float(reward), done


class JointActorCritic(nn.Module):
    def __init__(self, obs_dim: int = JOINT_OBS_DIM, act_dim: int = JOINT_NUM_ACTIONS, hidden: int = 128):
        super().__init__()
        self.actor = nn.Sequential(
            nn.Linear(obs_dim, hidden),
            nn.Tanh(),
            nn.Linear(hidden, hidden),
            nn.Tanh(),
            nn.Linear(hidden, act_dim),
        )
        self.critic = nn.Sequential(
            nn.Linear(obs_dim, hidden),
            nn.Tanh(),
            nn.Linear(hidden, hidden),
            nn.Tanh(),
            nn.Linear(hidden, 1),
        )

    def forward(self, x: torch.Tensor) -> Tuple[torch.Tensor, torch.Tensor]:
        return self.actor(x), self.critic(x)


def export_ts_weights(model: JointActorCritic, out_path: Path) -> None:
    actor_layers = []
    for mod in model.actor:
        if isinstance(mod, nn.Linear):
            actor_layers.append(
                {
                    "w": [[round(float(v), 5) for v in row] for row in mod.weight.detach().cpu().numpy()],
                    "b": [round(float(v), 5) for v in mod.bias.detach().cpu().numpy()],
                }
            )
    payload = {
        "obsDim": JOINT_OBS_DIM,
        "actDim": JOINT_NUM_ACTIONS,
        "withdrawalOrders": [name for name, _ in WITHDRAWAL_ORDERS],
        "equityTiers": EQUITY_TIERS,
        "layers": actor_layers,
    }
    ts = (
        "// Auto-generated by ml_backend/python/train_joint_ppo.py — do not edit manually.\n"
        "export interface JointRlWeights {\n"
        "  obsDim: number;\n"
        "  actDim: number;\n"
        "  withdrawalOrders: string[];\n"
        "  equityTiers: number[];\n"
        "  layers: { w: number[][]; b: number[] }[];\n"
        "}\n\n"
        f"export const PRETRAINED_JOINT_RL_WEIGHTS: JointRlWeights = {json.dumps(payload)};\n\n"
        "export function predictJointRlAction(obs: number[]): {\n"
        "  actionIdx: number;\n"
        "  withdrawalOrder: string;\n"
        "  equityWeight: number;\n"
        "  probs: number[];\n"
        "} {\n"
        "  let x = obs.slice(0, PRETRAINED_JOINT_RL_WEIGHTS.obsDim);\n"
        "  const layers = PRETRAINED_JOINT_RL_WEIGHTS.layers;\n"
        "  for (let li = 0; li < layers.length; li++) {\n"
        "    const { w, b } = layers[li];\n"
        "    const out = new Array<number>(b.length);\n"
        "    for (let i = 0; i < b.length; i++) {\n"
        "      let s = b[i];\n"
        "      const row = w[i];\n"
        "      for (let j = 0; j < x.length; j++) s += row[j] * x[j];\n"
        "      out[i] = li < layers.length - 1 ? Math.tanh(s) : s;\n"
        "    }\n"
        "    x = out;\n"
        "  }\n"
        "  const maxLogit = Math.max(...x);\n"
        "  const exps = x.map(v => Math.exp(v - maxLogit));\n"
        "  const sumE = exps.reduce((a, b) => a + b, 0) || 1;\n"
        "  const probs = exps.map(e => e / sumE);\n"
        "  let best = 0;\n"
        "  for (let i = 1; i < probs.length; i++) if (probs[i] > probs[best]) best = i;\n"
        "  const nEq = PRETRAINED_JOINT_RL_WEIGHTS.equityTiers.length;\n"
        "  return {\n"
        "    actionIdx: best,\n"
        "    withdrawalOrder: PRETRAINED_JOINT_RL_WEIGHTS.withdrawalOrders[Math.floor(best / nEq)],\n"
        "    equityWeight: PRETRAINED_JOINT_RL_WEIGHTS.equityTiers[best % nEq],\n"
        "    probs\n"
        "  };\n"
        "}\n"
    )
    out_path.write_text(ts, encoding="utf-8")


def train(total_steps: int = 294_912, n_envs: int = 32, rollout: int = 64) -> None:
    device = torch.device("cuda" if torch.cuda.is_available() else "cpu")
    print(f"[joint-ppo] Training on {device} for {total_steps:,} steps ({n_envs} envs x {rollout} rollout)...")
    envs = [JointRetirementEnv(seed=100 + i) for i in range(n_envs)]
    obs = np.stack([e.reset() for e in envs])

    model = JointActorCritic(JOINT_OBS_DIM, JOINT_NUM_ACTIONS, hidden=128).to(device)
    optimizer = torch.optim.Adam(model.parameters(), lr=3e-4, eps=1e-5)

    gamma = 0.99
    gae_lambda = 0.95
    clip_coef = 0.2
    ent_coef = 0.015
    vf_coef = 0.5
    n_updates = max(1, total_steps // (n_envs * rollout))
    t0 = time.time()

    b_obs = np.zeros((rollout, n_envs, JOINT_OBS_DIM), dtype=np.float32)
    b_act = np.zeros((rollout, n_envs), dtype=np.int64)
    b_logp = np.zeros((rollout, n_envs), dtype=np.float32)
    b_rew = np.zeros((rollout, n_envs), dtype=np.float32)
    b_done = np.zeros((rollout, n_envs), dtype=np.float32)
    b_val = np.zeros((rollout, n_envs), dtype=np.float32)

    ep_rewards: List[float] = []
    cur_ep_r = np.zeros(n_envs, dtype=np.float32)

    for upd in range(1, n_updates + 1):
        for t in range(rollout):
            b_obs[t] = obs
            with torch.no_grad():
                logits, val = model(torch.from_numpy(obs).to(device))
                dist = Categorical(logits=logits)
                act = dist.sample()
                logp = dist.log_prob(act)
            a_np = act.cpu().numpy()
            b_act[t] = a_np
            b_logp[t] = logp.cpu().numpy()
            b_val[t] = val.squeeze(-1).cpu().numpy()

            next_obs = np.zeros_like(obs)
            for i, e in enumerate(envs):
                no, r, d = e.step(int(a_np[i]))
                b_rew[t, i] = r
                b_done[t, i] = 1.0 if d else 0.0
                cur_ep_r[i] += r
                if d:
                    ep_rewards.append(float(cur_ep_r[i]))
                    cur_ep_r[i] = 0.0
                    no = e.reset()
                next_obs[i] = no
            obs = next_obs

        with torch.no_grad():
            _, next_val = model(torch.from_numpy(obs).to(device))
            next_val_np = next_val.squeeze(-1).cpu().numpy()

        adv = np.zeros_like(b_rew)
        last_gae = np.zeros(n_envs, dtype=np.float32)
        for t in reversed(range(rollout)):
            nv = next_val_np if t == rollout - 1 else b_val[t + 1]
            non_term = 1.0 - b_done[t]
            delta = b_rew[t] + gamma * nv * non_term - b_val[t]
            last_gae = delta + gamma * gae_lambda * non_term * last_gae
            adv[t] = last_gae
        ret = adv + b_val

        f_obs = torch.from_numpy(b_obs.reshape(-1, JOINT_OBS_DIM)).to(device)
        f_act = torch.from_numpy(b_act.reshape(-1)).to(device)
        f_logp = torch.from_numpy(b_logp.reshape(-1)).to(device)
        f_adv = torch.from_numpy(adv.reshape(-1)).to(device)
        f_ret = torch.from_numpy(ret.reshape(-1)).to(device)
        f_adv = (f_adv - f_adv.mean()) / (f_adv.std() + 1e-8)

        n_batch = f_obs.shape[0]
        mb_size = 256
        for _ in range(4):
            perm = torch.randperm(n_batch, device=device)
            for s in range(0, n_batch, mb_size):
                idx = perm[s : s + mb_size]
                logits, val = model(f_obs[idx])
                dist = Categorical(logits=logits)
                new_logp = dist.log_prob(f_act[idx])
                ratio = (new_logp - f_logp[idx]).exp()
                p1 = ratio * f_adv[idx]
                p2 = torch.clamp(ratio, 1.0 - clip_coef, 1.0 + clip_coef) * f_adv[idx]
                pg_loss = -torch.min(p1, p2).mean()
                vf_loss = F.mse_loss(val.squeeze(-1), f_ret[idx])
                ent = dist.entropy().mean()
                loss = pg_loss + vf_coef * vf_loss - ent_coef * ent
                optimizer.zero_grad()
                loss.backward()
                nn.utils.clip_grad_norm_(model.parameters(), 0.5)
                optimizer.step()

        if upd % 12 == 0 or upd == n_updates:
            avg_r = np.mean(ep_rewards[-100:]) if ep_rewards else 0.0
            fps = int((upd * n_envs * rollout) / max(1e-3, time.time() - t0))
            print(f"  upd {upd:3d}/{n_updates} | avg_ep_rew={avg_r:6.2f} | {fps:,} steps/s")

    # Sanity-check learned equity weight sensitivity to safety floor cushion
    model.eval()
    def probe(name: str, has_floor: float, cushion: float, last_ret: float) -> None:
        x = torch.tensor([[0.25, 0.25, 0.50, 0.15, 0.70, 0.25, has_floor, cushion, last_ret, 0.1, 0.3, 0.0]], device=device)
        with torch.no_grad():
            logits, _ = model(x)
            act = int(logits.argmax(dim=-1).item())
        w_name = WITHDRAWAL_ORDERS[act // len(EQUITY_TIERS)][0]
        eq_wt = EQUITY_TIERS[act % len(EQUITY_TIERS)]
        print(f"  probe[{name:20s}] -> {w_name:14s} | equity={int(eq_wt * 100)}%")

    probe("no_floor", 0.0, 1.0, 0.10)
    probe("floor_far_above", 1.0, 1.0, 0.10)
    probe("floor_near_crash", 1.0, 0.08, -0.45)
    probe("floor_breached", 1.0, -0.35, -0.50)

    art_dir = HERE / "artifacts"
    art_dir.mkdir(parents=True, exist_ok=True)
    onnx_path = art_dir / "joint_policy.onnx"
    try:
        dummy = torch.zeros(1, JOINT_OBS_DIM, device=device)
        torch.onnx.export(model, dummy, str(onnx_path), input_names=["obs"], output_names=["logits", "value"], opset_version=14)
        print(f"[joint-ppo] Exported ONNX -> {onnx_path}")
    except Exception as exc:
        print(f"[joint-ppo] ONNX export skipped: {exc}")

    ts_out = HERE.parent.parent / "demo-client" / "src" / "app" / "services" / "pretrained-joint-rl-weights.ts"
    export_ts_weights(model, ts_out)
    print(f"[joint-ppo] Exported TS weights -> {ts_out} ({ts_out.stat().st_size:,} bytes)")


if __name__ == "__main__":
    train()
