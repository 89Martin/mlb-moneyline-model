"""
Backtest the moneyline engine on 2025 (Opening Day -> 2025-08-16, the extent of
the free historical odds dataset).

Two honest framings, selected by --ratings:
  * 2024  -> strict out-of-sample floor (no same-season leakage at all)
  * 2025  -> mild-leakage ceiling (one game is ~3% of a starter's season)
The live model (point-in-time current-season data) should sit between them.

Reports:
  * model calibration/accuracy vs the closing market as benchmark (pure model prob)
  * a quarter-Kelly betting sim: flag edges vs consensus no-vig, bet best price,
    settle on actual results, track ROI / units / bankroll path.

NOT shipped in the live model -- this is validation only.
"""

import argparse
import datetime as dt
import json
import math
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import warnings; warnings.filterwarnings("ignore")

from engine import data, model, predict, teams

ODDS_PATH = os.path.join(os.path.dirname(os.path.abspath(__file__)), "mlb_odds_dataset.json")


def load_odds_index():
    with open(ODDS_PATH, "r", encoding="utf-8") as f:
        raw = json.load(f)
    # index: date -> list of {home_id, away_id, books:[(h,a)...], home_score, away_score}
    idx = {}
    for date_str, games in raw.items():
        if not str(date_str).startswith("2025"):
            continue
        rows = []
        for g in games:
            gi = g.get("gameView") or g
            home = gi.get("homeTeam", {})
            away = gi.get("awayTeam", {})
            hid = _resolve(home)
            aid = _resolve(away)
            if not hid or not aid:
                continue
            books = []
            for ml in (g.get("odds", {}) or {}).get("moneyline", []):
                cur = ml.get("currentLine") or {}
                h, a = cur.get("homeOdds"), cur.get("awayOdds")
                if h is not None and a is not None:
                    books.append((h, a))
            if not books:
                continue
            rows.append({
                "home_id": hid, "away_id": aid, "books": books,
                "home_score": gi.get("homeTeamScore"),
                "away_score": gi.get("awayTeamScore"),
            })
        idx[date_str] = rows
    return idx


_EXTRA = {"oak": 133, "ath": 133, "athletics": 133, "az": 109, "ari": 109,
          "wsh": 120, "was": 120, "sd": 135, "sf": 137, "tb": 139, "kc": 118,
          "cws": 145, "chw": 145, "wsox": 145}


def _resolve(team_obj):
    for key in ("shortName", "nickname", "fullName", "displayName", "name"):
        v = team_obj.get(key)
        tid = teams.id_from_name(v) if v else None
        if tid:
            return tid
        if v and v.strip().lower() in _EXTRA:
            return _EXTRA[v.strip().lower()]
    return None


def best_and_consensus(books):
    """Best available odds per side (line shopping) + consensus no-vig probs."""
    # drop malformed lines (american odds must be <= -100 or >= +100)
    books = [(h, a) for (h, a) in books
             if not (-100 < h < 100) and not (-100 < a < 100)]
    if not books:
        return None, None, None
    home_best = max(b[0] for b in books)  # most favorable home price (max american)
    away_best = max(b[1] for b in books)
    # consensus no-vig: average each book's no-vig home prob
    ph = []
    for h, a in books:
        nv_h, _ = model.devig_two_way(h, a)
        if nv_h is not None:
            ph.append(nv_h)
    cons_home = sum(ph) / len(ph) if ph else None
    return home_best, away_best, cons_home


def match(sched_games, odds_rows):
    """Pair schedule games (starters+scores) with odds rows by team ids."""
    by_pair = {}
    for r in odds_rows:
        by_pair.setdefault((r["home_id"], r["away_id"]), []).append(r)
    pairs = []
    for g in sched_games:
        key = (g["home_id"], g["away_id"])
        cands = by_pair.get(key)
        if cands:
            pairs.append((g, cands.pop(0)))
    return pairs


def daterange(start, end):
    d = start
    while d <= end:
        yield d.isoformat()
        d += dt.timedelta(days=1)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--ratings", type=int, default=2024, help="season used for ratings")
    ap.add_argument("--bankroll", type=float, default=1000.0)
    ap.add_argument("--start", default="2025-03-27")
    ap.add_argument("--end", default="2025-08-16")
    args = ap.parse_args()

    print(f"Loading odds dataset...", flush=True)
    odds_idx = load_odds_index()
    print(f"Loading {args.ratings} ratings bundle...", flush=True)
    bundle = predict.load_bundle(args.ratings)

    # accumulators
    games = 0
    brier_m = brier_k = 0.0
    ll_m = 0.0
    correct_m = correct_k = 0
    cal_bins = {i: [0, 0] for i in range(10)}  # model prob decile -> [n, wins]

    # betting sim
    bankroll = args.bankroll
    start_bankroll = bankroll
    n_bets = won_bets = 0
    staked = returned = 0.0
    peak = bankroll; max_dd = 0.0

    start = dt.date.fromisoformat(args.start)
    end = dt.date.fromisoformat(args.end)
    for date_str in daterange(start, end):
        if date_str not in odds_idx:
            continue
        try:
            sched = data.fetch_schedule(date_str)
        except Exception:
            continue
        sched = [g for g in sched if g.get("home_score") is not None
                 and g.get("away_score") is not None]
        for g, od in match(sched, odds_idx[date_str]):
            if g["home_score"] is None or od["home_score"] is None:
                continue
            home_win = 1 if g["home_score"] > g["away_score"] else 0

            # ---- pure model calibration ----
            mp = predict.model_win_probs(g, bundle, use_weather=False)
            p_home = mp["p_home"]
            brier_m += (p_home - home_win) ** 2
            ll_m += -(home_win * math.log(max(p_home, 1e-9)) +
                      (1 - home_win) * math.log(max(1 - p_home, 1e-9)))
            correct_m += 1 if (p_home >= 0.5) == (home_win == 1) else 0
            b = min(int(p_home * 10), 9)
            cal_bins[b][0] += 1; cal_bins[b][1] += home_win

            # ---- market benchmark ----
            home_best, away_best, cons_home = best_and_consensus(od["books"])
            if cons_home is not None:
                brier_k += (cons_home - home_win) ** 2
                correct_k += 1 if (cons_home >= 0.5) == (home_win == 1) else 0

            games += 1

            # ---- betting sim (blended prob vs consensus no-vig) ----
            if cons_home is None:
                continue
            p_final_home = model.blend_with_market(p_home, cons_home)
            # home side
            for side, pf, pcons, price, won in (
                ("home", p_final_home, cons_home, home_best, home_win == 1),
                ("away", 1 - p_final_home, 1 - cons_home, away_best, home_win == 0),
            ):
                edge = pf - pcons
                if edge < model.PARAMS["min_edge"]:
                    continue
                stake, frac = model.kelly_stake(pf, price, bankroll)
                if stake <= 0:
                    continue
                n_bets += 1
                staked += stake
                bankroll -= stake
                if won:
                    dec = model.american_to_decimal(price)
                    payout = stake * dec
                    bankroll += payout
                    returned += payout
                    won_bets += 1
                peak = max(peak, bankroll)
                max_dd = max(max_dd, peak - bankroll)

    # ---------------- report ----------------
    print("\n" + "=" * 64)
    print(f"BACKTEST  ratings={args.ratings}  {args.start}..{args.end}")
    print("=" * 64)
    print(f"Games scored: {games}")
    if games:
        print(f"\n-- Predictive accuracy (pure model vs closing market) --")
        print(f"  Model  Brier: {brier_m/games:.4f} | LogLoss: {ll_m/games:.4f} | "
              f"Acc: {correct_m/games:.1%}")
        print(f"  Market Brier: {brier_k/games:.4f} | "
              f"                 Acc: {correct_k/games:.1%}")
        print(f"  (lower Brier/LogLoss = better; market is the benchmark to beat)")
        print(f"\n-- Calibration (model home-win prob decile -> actual) --")
        for i in range(10):
            n, w = cal_bins[i]
            if n:
                print(f"  {i*10:>2}-{i*10+10:>3}%: predicted~{i*10+5:>2}%  "
                      f"actual {w/n:>5.1%}  (n={n})")
    print(f"\n-- Quarter-Kelly betting sim (edge>={model.PARAMS['min_edge']:.0%} "
          f"vs consensus no-vig, best price) --")
    print(f"  Bets placed: {n_bets}")
    if n_bets:
        print(f"  Win rate:    {won_bets/n_bets:.1%}")
        print(f"  Total staked:{staked:>12,.2f}")
        print(f"  Net profit:  {bankroll-start_bankroll:>12,.2f}")
        print(f"  ROI on stake:{(bankroll-start_bankroll)/staked:>11.2%}")
        print(f"  Bankroll:    {start_bankroll:,.0f} -> {bankroll:,.2f} "
              f"({(bankroll/start_bankroll-1):+.1%})")
        print(f"  Max drawdown:{max_dd:>12,.2f}")
    print("=" * 64)


if __name__ == "__main__":
    main()
