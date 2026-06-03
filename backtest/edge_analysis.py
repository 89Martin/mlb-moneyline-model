"""
Edge-tier analysis: for flat (1-unit) betting, how do win rate and ROI behave as
the model's edge vs the consensus no-vig line grows? This tells us what edge to
target and what win rate to expect -- and sizes a sensible flat-unit bet.

Uses the same matching as run_backtest, on cached data (fast). Reports per-tier
and cumulative-from-threshold tables for both rating sets (2024 = honest
out-of-sample floor, 2025 = leakage ceiling).
"""

import datetime as dt
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import warnings; warnings.filterwarnings("ignore")

from engine import data, model, predict
import run_backtest as bt

TIERS = [(0.00, 0.01), (0.01, 0.02), (0.02, 0.03), (0.03, 0.05),
         (0.05, 0.08), (0.08, 0.12), (0.12, 1.00)]
THRESHOLDS = [0.01, 0.02, 0.03, 0.04, 0.05, 0.07]


def collect(ratings, start="2025-03-27", end="2025-08-16"):
    odds_idx = bt.load_odds_index()
    bundle = predict.load_bundle(ratings)
    bets = []  # (edge, won, decimal_odds, american)
    s, e = dt.date.fromisoformat(start), dt.date.fromisoformat(end)
    for date_str in bt.daterange(s, e):
        if date_str not in odds_idx:
            continue
        try:
            sched = data.fetch_schedule(date_str)
        except Exception:
            continue
        sched = [g for g in sched if g.get("home_score") is not None]
        for g, od in bt.match(sched, odds_idx[date_str]):
            if od["home_score"] is None:
                continue
            home_win = g["home_score"] > g["away_score"]
            mp = predict.model_win_probs(g, bundle, use_weather=False)
            home_best, away_best, cons_home = bt.best_and_consensus(od["books"])
            if cons_home is None:
                continue
            p_home = model.blend_with_market(mp["p_home"], cons_home)
            for p, nov, price, won in (
                (p_home, cons_home, home_best, home_win),
                (1 - p_home, 1 - cons_home, away_best, not home_win),
            ):
                if price is None:
                    continue
                edge = p - nov
                if edge <= 0:
                    continue
                dec = model.american_to_decimal(price)
                if dec is None:
                    continue
                bets.append((edge, bool(won), dec, price))
    return bets


def tier_table(bets):
    print(f"\n  {'edge tier':>12} | {'bets':>5} | {'win%':>6} | {'avg odds':>8} | {'flat ROI':>9}")
    print("  " + "-" * 56)
    for lo, hi in TIERS:
        sub = [b for b in bets if lo <= b[0] < hi]
        if not sub:
            continue
        n = len(sub)
        wins = sum(1 for b in sub if b[1])
        profit = sum((b[2] - 1) if b[1] else -1 for b in sub)
        avg_am = sum(b[3] for b in sub) / n
        label = f"{lo*100:.0f}-{hi*100:.0f}%" if hi < 1 else f"{lo*100:.0f}%+"
        print(f"  {label:>12} | {n:>5} | {wins/n:>5.1%} | {avg_am:>+8.0f} | {profit/n:>+8.1%}")


def cumulative_table(bets):
    print(f"\n  {'edge >=':>8} | {'bets':>5} | {'win%':>6} | {'flat ROI':>9} | {'profit (u)':>10}")
    print("  " + "-" * 52)
    for th in THRESHOLDS:
        sub = [b for b in bets if b[0] >= th]
        if not sub:
            continue
        n = len(sub)
        wins = sum(1 for b in sub if b[1])
        profit = sum((b[2] - 1) if b[1] else -1 for b in sub)
        print(f"  {th*100:>6.0f}% | {n:>5} | {wins/n:>5.1%} | {profit/n:>+8.1%} | {profit:>+9.1f}")


def run(ratings):
    print("=" * 60)
    print(f"FLAT-BET EDGE ANALYSIS  ratings={ratings}  "
          f"({'out-of-sample floor' if ratings == 2024 else 'leakage ceiling'})")
    print("=" * 60)
    bets = collect(ratings)
    print(f"Total candidate bets (edge>0): {len(bets)}")
    tier_table(bets)
    cumulative_table(bets)


if __name__ == "__main__":
    run(2024)
    print()
    run(2025)
