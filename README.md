# MLB Moneyline Model — Bet Cards

A self-refreshing web app for finding moneyline value. Open the bookmark, see
today's matchups as **Bet Cards**, type in the best available + Pinnacle prices,
and get a model edge and a quarter-Kelly stake recommendation.

## How it works

```
Each morning (GitHub Actions)        Your browser (GitHub Pages)
─────────────────────────────        ────────────────────────────
pull schedule + probable starters    load today's slate.json
pull pitcher xERA / FIP (Statcast)   show a Bet Card per game
pull team wOBA, bullpen, park, wx →  you type best + Pinnacle odds
run win-probability engine           → de-vig, blend, edge, ¼-Kelly stake
write web/data/slate.json            (entries saved on your device)
publish web/ to Pages
```

The **only daily input is the two odds** per game you care about — everything
else is automatic.

## The engine

Win probability is built from expected runs for each side:

- **Pitching (heaviest weight):** each starter rated by a blend of Statcast
  **xERA** and computed **FIP**, regressed to league by sample size; combined
  with the bullpen over a starter/relief innings split.
- **Offense:** team **wOBA** (computed from official component stats),
  normalized to the league and applied with run convexity.
- **Environment:** park run factors, plus temperature/wind carry for open-air
  parks (Open-Meteo).
- **Market:** the run differential (+ home field) maps to a win probability,
  which is then **blended with the de-vigged Pinnacle line** to temper model
  overconfidence. Edge is measured vs. Pinnacle; bets are flagged at ≥ 2% edge
  and staked with quarter-Kelly, capped at 5% of bankroll.

All tunable knobs live in [`engine/model.py`](engine/model.py) `PARAMS`.

## Data sources

| Need | Source | Notes |
|------|--------|-------|
| Schedule, probable starters, rest, traditional stats | MLB Stats API | official, no key |
| xERA, xwOBA, hard-hit%, barrels | Baseball Savant (Statcast) | official CSV |
| FIP, team wOBA | computed from the above | no extra source |
| Weather | Open-Meteo | free, no key |
| Odds (best + Pinnacle) | entered by you | — |

FanGraphs (wRC+/xFIP) is intentionally **not** in the critical path — its
scrape endpoint is blocked, so the engine stands entirely on official sources +
quantities we compute, with graceful fallback if any source hiccups.

## Local use

```bash
python -m venv .venv && .venv/Scripts/pip install -r requirements.txt
python scripts/build_slate.py            # writes web/data/slate.json
python -m http.server 8765 --directory web   # open http://127.0.0.1:8765
```

## Backtesting

`backtest/run_backtest.py` validates the engine on 2025 against historical
closing odds (out-of-sample). It is **not** part of the shipped app. See
[`backtest/`](backtest/).

## Hosting

Pushed to GitHub, the workflow in `.github/workflows/build-slate.yml` rebuilds
and republishes the slate twice each morning. Enable **Settings → Pages →
Build and deployment → GitHub Actions**, and the bookmark works from anywhere,
phone included.
