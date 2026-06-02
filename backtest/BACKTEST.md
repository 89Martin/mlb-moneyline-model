# Backtest results — 2025 season (Opening Day → 2025-08-16)

Sample: **1,817 games**. Odds = historical closing moneylines (multiple books)
from the free SBR-scraped dataset; "best price" = best across books, market
anchor = consensus no-vig. Weather was unavailable for past dates (live only).

Two framings, to bracket the truth honestly:

| | **2024 ratings** (strict out-of-sample floor) | **2025 ratings** (mild-leakage ceiling) |
|---|---|---|
| Model Brier | 0.2443 | **0.2389** |
| Market Brier | 0.2417 | 0.2417 |
| Model accuracy | 55.1% | 57.6% |
| Market accuracy | 56.5% | 56.5% |
| Bets (edge ≥2%) | 1,025 | 1,057 |
| Win rate | 43.3% | 50.8% |
| ROI on stake | **+2.1%** | +16.6% |
| Bankroll $1k → | $1,306 (+30.6%) | $11,090 (+1009%) |
| Max drawdown | $479 | $1,566 |

## Honest read

- **Calibration is genuinely good** in both — predicted home-win deciles line up
  with actual outcomes. The engine is not miscalibrated.
- **Out-of-sample (2024 ratings) is the believable floor:** marginally *below*
  the closing market on pure accuracy (expected — it's using year-old ratings),
  but still **+2.1% ROI** betting best-price underdogs. Low-single-digit ROI is
  what real, good moneyline models achieve.
- **The 2025 +16.6% / +1009% is NOT bankable.** Using full-season stats to
  "predict" games within that season is look-ahead bias; it inflates results.
  It only proves the engine *has real signal* (it beats the market's Brier when
  given current data).
- **The live model sits between**, and closer to the floor early in a season,
  improving as current-season data accumulates point-in-time.
- Some of the ROI is **line-shopping** (best price vs consensus), which the user
  genuinely captures by entering the best available number — but it means not
  all "edge" is model skill.
- **Variance is real:** ~30–48% drawdowns even at quarter-Kelly.

## Takeaway
The engine is well-calibrated and roughly market-competitive, with a small,
realistic out-of-sample edge once line-shopping is included. Expect
low-single-digit ROI live — treat anything resembling the ceiling as fantasy.
