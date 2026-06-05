"""
Per-game prediction: combine the data layer + model into model win
probabilities (pre-odds), then optionally fold in entered odds.

Season aggregates (team hitting/pitching, Savant) are passed in as a prefetched
`bundle` so the backtest can load them once and reuse across hundreds of games.
"""

from engine import data, model, teams


def load_bundle(year):
    """Prefetch the season-level data the engine needs."""
    return {
        "year": year,
        "hitting": data.fetch_team_hitting(year),
        "pitching": data.fetch_team_pitching(year),
        "savant_pit": data.fetch_savant_pitchers(year),
    }


def _team_woba(bundle, tid, lg_woba):
    t = bundle["hitting"]["teams"].get(str(tid))
    return t["woba"] if t and t.get("woba") else lg_woba


def _team_era(bundle, tid, lg_era):
    t = bundle["pitching"]["teams"].get(str(tid))
    return t["era"] if t and t.get("era") else lg_era


def model_win_probs(game, bundle, use_weather=True, p=model.PARAMS):
    """Return model probabilities + a transparency detail dict for one game."""
    year = bundle["year"]
    lg_woba = bundle["hitting"]["lg_woba"]
    lg_rg = bundle["hitting"]["lg_rg"]
    lg_era = bundle["pitching"]["lg_era"]

    home = teams.team(game["home_id"])
    away = teams.team(game["away_id"])
    park = home["park_factor"] if home else 100

    # starters
    h_sp_line = data.fetch_pitcher_season(game["home_sp_id"], year) if game.get("home_sp_id") else {}
    a_sp_line = data.fetch_pitcher_season(game["away_sp_id"], year) if game.get("away_sp_id") else {}
    h_sp_sav = bundle["savant_pit"].get(str(game.get("home_sp_id")))
    a_sp_sav = bundle["savant_pit"].get(str(game.get("away_sp_id")))
    h_sp_ra9, h_sp_detail = model.starter_ra9(h_sp_line, h_sp_sav, lg_era, p)
    a_sp_ra9, a_sp_detail = model.starter_ra9(a_sp_line, a_sp_sav, lg_era, p)

    # staff = starter + bullpen
    h_bp_era = _team_era(bundle, game["home_id"], lg_era)
    a_bp_era = _team_era(bundle, game["away_id"], lg_era)
    h_staff = model.staff_ra9(h_sp_ra9, h_bp_era, p)
    a_staff = model.staff_ra9(a_sp_ra9, a_bp_era, p)

    # weather (open/retractable parks)
    wx_mult, wx_detail = 1.0, {"applied": False}
    if use_weather and home:
        date_str = (game.get("gameTime") or "")[:10] or None
        if date_str:
            try:
                wx = data.fetch_weather(home["lat"], home["lon"], date_str)
                wx_mult, wx_detail = model.weather_multiplier(wx, home["azimuth"], home["roof"], p)
            except Exception:
                pass

    h_woba = _team_woba(bundle, game["home_id"], lg_woba)
    a_woba = _team_woba(bundle, game["away_id"], lg_woba)

    er_home = model.expected_runs(h_woba, lg_woba, lg_rg, a_staff, lg_era, park, wx_mult, p)
    er_away = model.expected_runs(a_woba, lg_woba, lg_rg, h_staff, lg_era, park, wx_mult, p)

    p_home = model.win_prob_from_runs(er_home, er_away, p)
    return {
        "p_home": p_home,
        "p_away": 1 - p_home,
        "er_home": round(er_home, 2),
        "er_away": round(er_away, 2),
        "detail": {
            "home_sp": {"name": game.get("home_sp_name"), "ra9": round(h_sp_ra9, 2), **h_sp_detail},
            "away_sp": {"name": game.get("away_sp_name"), "ra9": round(a_sp_ra9, 2), **a_sp_detail},
            "home_staff_ra9": round(h_staff, 2),
            "away_staff_ra9": round(a_staff, 2),
            "home_woba": h_woba, "away_woba": a_woba,
            "home_bp_era": round(h_bp_era, 3), "away_bp_era": round(a_bp_era, 3),
            "home_sp_ra9": round(h_sp_ra9, 3), "away_sp_ra9": round(a_sp_ra9, 3),
            "park_factor": park, "wx_mult": round(wx_mult, 4), "weather": wx_detail,
        },
    }


def evaluate_game(game, bundle, odds=None, bankroll=1000, use_weather=True, p=model.PARAMS):
    """Full evaluation: model probs blended with Pinnacle + staking per side.

    `odds` (optional): {
        'home_best','away_best','home_pinnacle','away_pinnacle' (american)
    }
    """
    mp = model_win_probs(game, bundle, use_weather, p)
    odds = odds or {}

    ph_pin, pa_pin = model.devig_two_way(odds.get("home_pinnacle"), odds.get("away_pinnacle"))
    p_home_final = model.blend_with_market(mp["p_home"], ph_pin, p)
    p_away_final = 1 - p_home_final
    if ph_pin is not None:
        # keep the two sides consistent after blending
        pa_pin = 1 - ph_pin

    home_eval = model.evaluate_side(p_home_final, ph_pin, odds.get("home_best"), bankroll, p)
    away_eval = model.evaluate_side(p_away_final, pa_pin, odds.get("away_best"), bankroll, p)

    return {
        "model": {"p_home": round(mp["p_home"], 4), "p_away": round(mp["p_away"], 4),
                  "er_home": mp["er_home"], "er_away": mp["er_away"]},
        "home": home_eval,
        "away": away_eval,
        "detail": mp["detail"],
    }
