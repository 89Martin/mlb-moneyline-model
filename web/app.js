/* MLB Moneyline Bet Cards — client logic.
   Model win-probabilities come precomputed in data/slate.json. The odds math
   (de-vig Pinnacle -> blend with model -> edge -> quarter-Kelly) runs here so it
   updates live as you type, using the same params the Python engine used. */

const state = { slate: null, params: null, bankroll: 1000, date: null,
                index: null, kellyFraction: 0.25, stakeMode: "kelly",
                flatUnit: 20, minEdge: 0.03, greenOnly: false,
                pitchers: {}, pitcherLabel: new Map(), engine: null, overrides: {} };

/* ---------- odds math (mirrors engine/model.py) ---------- */
const americanToProb = o => (o == null || (o > -100 && o < 100)) ? null : (o > 0 ? 100 / (o + 100) : (-o) / (-o + 100));
const americanToDecimal = o => (o == null || (o > -100 && o < 100)) ? null : 1 + (o > 0 ? o / 100 : 100 / -o);
function probToAmerican(p){
  if(!p || p <= 0 || p >= 1) return null;
  return p > 0.5 ? Math.round(-100 * p / (1 - p)) : Math.round(100 * (1 - p) / p);
}
function devigTwoWay(home, away){
  const ph = americanToProb(home), pa = americanToProb(away);
  if(ph == null || pa == null) return [null, null];
  const t = ph + pa; if(t <= 0) return [null, null]; return [ph / t, pa / t];
}
function blendWithMarket(pModel, pMarket, w){
  return pMarket == null ? pModel : w * pModel + (1 - w) * pMarket;
}
function kellyStake(prob, best, bankroll, P){
  const dec = americanToDecimal(best);
  if(dec == null || prob == null) return [0, 0];
  const b = dec - 1; if(b <= 0) return [0, 0];
  const full = (b * prob - (1 - prob)) / b;
  if(full <= 0) return [0, 0];
  const frac = Math.min(full * P.kelly_fraction, P.max_stake_frac);
  return [Math.round(bankroll * frac * 100) / 100, frac];
}
const fmtOdds = o => o == null ? "—" : (o > 0 ? "+" + o : "" + o);
const pct = x => (x * 100).toFixed(1) + "%";

/* ---------- persistence ---------- */
const oddsKey = () => "mlb_odds_" + state.date;
function loadOdds(){ try { return JSON.parse(localStorage.getItem(oddsKey())) || {}; } catch { return {}; } }
function saveOdds(o){ localStorage.setItem(oddsKey(), JSON.stringify(o)); }
function loadBankroll(){ const v = parseFloat(localStorage.getItem("mlb_bankroll")); return isNaN(v) ? 1000 : v; }

/* ---------- parse a typed american-odds value ---------- */
function parseOdds(str){
  if(str == null) return null;
  const s = ("" + str).trim().replace(/\s/g, "");
  if(s === "" || s === "+" || s === "-") return null;
  const n = Number(s);
  return isNaN(n) ? null : n;
}

/* ---------- win-prob recompute (mirrors engine, for starter overrides) ---------- */
function erf(x){                                  // Abramowitz & Stegun 7.1.26
  const s = x < 0 ? -1 : 1; x = Math.abs(x);
  const t = 1 / (1 + 0.3275911 * x);
  const y = 1 - (((((1.061405429*t - 1.453152027)*t) + 1.421413741)*t - 0.284496736)*t + 0.254829592)*t*Math.exp(-x*x);
  return s * y;
}
function computeWinProb(inp, aRa, hRa){
  const E = state.engine;
  const staff = (sp, bp) => (E.sp_innings*sp + E.bp_innings*E.bullpen_adj*bp) / (E.sp_innings + E.bp_innings);
  const hStaff = staff(hRa, inp.home_bp_era), aStaff = staff(aRa, inp.away_bp_era);
  const er = (woba, oppStaff) => E.lg_rg * Math.pow(woba/E.lg_woba, E.off_exponent)
             * (oppStaff/E.lg_era) * (inp.park_factor/100) * inp.wx_mult;
  const erHome = er(inp.home_woba, aStaff), erAway = er(inp.away_woba, hStaff);
  const margin = (erHome + E.hfa_runs) - erAway;
  const pHome = 0.5 * (1 + erf(margin / (E.margin_sigma * Math.SQRT2)));
  return {p_home: pHome, p_away: 1 - pHome,
          er_home: Math.round(erHome*100)/100, er_away: Math.round(erAway*100)/100};
}
function effectiveModel(game){
  const ov = state.overrides[game.gamePk];
  if(!ov || (ov.away == null && ov.home == null) || !game.inputs) return game.model;
  const inp = game.inputs;
  const aRa = (ov.away != null && state.pitchers[ov.away]) ? state.pitchers[ov.away].ra9 : inp.away_sp_ra9;
  const hRa = (ov.home != null && state.pitchers[ov.home]) ? state.pitchers[ov.home].ra9 : inp.home_sp_ra9;
  return computeWinProb(inp, aRa, hRa);
}
function effectiveSp(game, side){
  const ov = state.overrides[game.gamePk];
  const id = ov && ov[side];
  if(id != null && state.pitchers[id]){
    const p = state.pitchers[id];
    return {name: p.name, ra9: p.ra9, fip: p.fip, xera: p.xera, overridden: true};
  }
  return Object.assign({}, game[side + "_sp"], {overridden: false});
}

function setOverride(game, side, id){
  const o = state.overrides[game.gamePk] || {};
  o[side] = id; state.overrides[game.gamePk] = o; saveOverrides();
}
function clearOverride(game, side){
  const o = state.overrides[game.gamePk]; if(!o) return;
  delete o[side];
  if(o.away == null && o.home == null) delete state.overrides[game.gamePk];
  saveOverrides();
}
function saveOverrides(){ localStorage.setItem("mlb_sp_" + state.date, JSON.stringify(state.overrides)); }

/* ---------- render ---------- */
function spInner(sp){
  const bits = [`RA9 <span class="v">${sp.ra9 ?? "—"}</span>`];
  if(sp.fip != null) bits.push(`FIP <span class="v">${sp.fip}</span>`);
  if(sp.xera != null) bits.push(`xERA <span class="v">${sp.xera}</span>`);
  return `<b><span class="spname">${sp.name}</span>` +
         `<button class="spedit" title="Set the starting pitcher">✎</button>` +
         `${sp.overridden ? '<button class="sprevert" title="Revert to listed starter">↺</button>' : ''}</b>` +
         `<span class="rp">${sp.overridden ? '<span class="manualtag">manual</span> · ' : ''}${bits.join(" · ")}</span>`;
}

function renderSp(root, game, side, editing){
  const cell = root.querySelector("." + side + "-sp");
  if(editing){
    cell.innerHTML = `<input class="spinput" list="pitcher-list" placeholder="Type pitcher name…" autocomplete="off" />` +
                     `<button class="spcancel" title="Cancel">✕</button>`;
    const input = cell.querySelector(".spinput");
    setTimeout(() => input.focus(), 0);
    const commit = () => {
      const id = state.pitcherLabel.get(input.value.trim());
      if(id != null) setOverride(game, side, id);
      renderModel(game, root); recompute(game, root); refreshEmptyState();
    };
    input.addEventListener("change", commit);
    input.addEventListener("keydown", e => {
      if(e.key === "Enter") commit();
      else if(e.key === "Escape") renderSp(root, game, side, false);
    });
    cell.querySelector(".spcancel").addEventListener("click", () => renderSp(root, game, side, false));
    return;
  }
  cell.innerHTML = spInner(effectiveSp(game, side));
  cell.querySelector(".spedit").addEventListener("click", () => renderSp(root, game, side, true));
  const rev = cell.querySelector(".sprevert");
  if(rev) rev.addEventListener("click", () => {
    clearOverride(game, side);
    renderModel(game, root); recompute(game, root); refreshEmptyState();
  });
}

function renderModel(game, root){
  const m = effectiveModel(game), a = game.away, h = game.home;
  root.querySelector(".away-fill").style.width = (m.p_away * 100) + "%";
  root.querySelector(".home-fill").style.width = (m.p_home * 100) + "%";
  root.querySelector(".awayp").textContent = `${a.abbr} ${pct(m.p_away)}`;
  root.querySelector(".homep").textContent = `${pct(m.p_home)} ${h.abbr}`;
  let env = `proj ${m.er_away}–${m.er_home}`;
  if(game.weather && game.weather.applied && game.weather.temp_f != null)
    env += ` · ${Math.round(game.weather.temp_f)}°`;
  root.querySelector(".env").textContent = env;
  renderSp(root, game, "away", false);
  renderSp(root, game, "home", false);
}

function buildCard(game, savedOdds){
  const tpl = document.getElementById("card-tpl").content.cloneNode(true);
  const root = tpl.querySelector(".card");
  const a = game.away, h = game.home;
  root.style.setProperty("--awayc", a.primary);
  root.style.setProperty("--homec", h.primary);
  root.dataset.pk = game.gamePk;

  const aw = root.querySelector(".team.away"), hm = root.querySelector(".team.home");
  aw.querySelector(".logo").src = a.logo; aw.querySelector(".abbr").textContent = a.abbr;
  aw.querySelector(".full").textContent = a.short;
  hm.querySelector(".logo").src = h.logo; hm.querySelector(".abbr").textContent = h.abbr;
  hm.querySelector(".full").textContent = h.short;

  const t = game.gameTime ? new Date(game.gameTime).toLocaleTimeString([], {hour:"numeric", minute:"2-digit"}) : "";
  root.querySelector(".gtime").textContent = t;

  renderModel(game, root);          // prob bar, win%, projection, starter lines

  // labels w/ color dots
  const al = root.querySelector(".away-label"), hl = root.querySelector(".home-label");
  al.innerHTML = `<span class="dot" style="background:${a.primary}"></span>${a.abbr}`;
  hl.innerHTML = `<span class="dot" style="background:${h.primary}"></span>${h.abbr}`;

  // restore saved odds
  const fields = ["away-best","away-pin","home-best","home-pin"];
  fields.forEach(f => {
    const el = root.querySelector("." + f);
    if(savedOdds && savedOdds[f] != null) el.value = savedOdds[f];
    el.addEventListener("input", () => onOddsChange(game, root));
  });

  recompute(game, root);
  return root;
}

function onOddsChange(game, root){
  const all = loadOdds();
  const o = {};
  ["away-best","away-pin","home-best","home-pin"].forEach(f => { o[f] = root.querySelector("." + f).value; });
  all[game.gamePk] = o;
  saveOdds(all);
  recompute(game, root);          // updates this card's score + its own visibility
  refreshEmptyState();            // a card may have just (un)qualified for Green only
}

function applyGreenFilter(){
  for(const c of document.querySelectorAll(".card"))
    c.style.display = (!state.greenOnly || c.dataset.scoreColor === "green") ? "" : "none";
  refreshEmptyState();
}

function refreshEmptyState(){
  const visible = [...document.querySelectorAll(".card")].filter(c => c.style.display !== "none").length;
  let msg = document.getElementById("filter-empty");
  if(state.greenOnly && visible === 0){
    if(!msg){
      msg = document.createElement("div");
      msg.id = "filter-empty"; msg.className = "empty";
      document.getElementById("cards").appendChild(msg);
    }
    msg.textContent = "No green-score plays yet. Enter odds to grade games, or turn off “Green only”.";
  } else if(msg){
    msg.remove();
  }
}

/* Bet Score 0-100: edge-driven, with a confidence haircut when the edge is
   model-only (no sharp confirmation) or a starter is TBD. Tuned so the backtest
   sweet spot (~3% edge) lands at the green threshold. */
function betScore(edge, basis, tbd){
  if(edge == null) return null;
  let s = 45 + 900 * edge;                 // 0%→45, 3%→72, 5%→90, -2%→27
  s = Math.max(3, Math.min(97, s));
  if(basis === "model") s *= 0.88;         // not sharp-confirmed -> caution
  if(tbd) s *= 0.85;                        // unknown starter -> lower confidence
  return Math.round(Math.max(0, Math.min(100, s)));
}
const scoreColor = s => s >= 67 ? "green" : (s >= 40 ? "yellow" : "red");

function recompute(game, root){
  const P = Object.assign({}, state.params, {kelly_fraction: state.kellyFraction});
  const m = effectiveModel(game), BR = state.bankroll;
  const aBest = parseOdds(root.querySelector(".away-best").value);
  const aPin  = parseOdds(root.querySelector(".away-pin").value);
  const hBest = parseOdds(root.querySelector(".home-best").value);
  const hPin  = parseOdds(root.querySelector(".home-pin").value);

  const haveSharp = (aPin != null && hPin != null);
  const [hPinNov, aPinNov] = haveSharp ? devigTwoWay(hPin, aPin) : [null, null];
  const haveBothBest = (aBest != null && hBest != null);
  const [hBestNov, aBestNov] = haveBothBest ? devigTwoWay(hBest, aBest) : [null, null];

  // Blend toward the market only when a sharp (Pinnacle) line is present;
  // otherwise use the pure model so the "model edge" is genuinely the model's.
  const pHome = haveSharp ? blendWithMarket(m.p_home, hPinNov, P.market_blend) : m.p_home;
  const pAway = 1 - pHome;
  const basis = haveSharp ? "sharp" : "model";
  const tbd = (game.away_sp.name === "TBD" || game.home_sp.name === "TBD");

  // market probability a side's edge is measured against:
  //   sharp  -> Pinnacle no-vig   (most reliable)
  //   both best -> best no-vig    (soft-market proxy when no sharp yet)
  //   one best  -> that price's implied (vig-included, conservative)
  function mkt(side){
    if(haveSharp)    return side === "home" ? hPinNov : aPinNov;
    if(haveBothBest) return side === "home" ? hBestNov : aBestNov;
    return americanToProb(side === "home" ? hBest : aBest);
  }

  const sides = [
    {key:"away", p:pAway, best:aBest, team:game.away, edgeEl:root.querySelector(".away-edge")},
    {key:"home", p:pHome, best:hBest, team:game.home, edgeEl:root.querySelector(".home-edge")},
  ];

  let bestPlay = null, scored = null;
  for(const s of sides){
    const mp = mkt(s.key);
    s.edge = (mp == null) ? null : s.p - mp;
    const el = s.edgeEl;
    el.classList.remove("pos", "neg");           // keep the .{side}-edge locator class
    if(s.edge == null){ el.textContent = "—"; }
    else {
      el.textContent = (s.edge >= 0 ? "+" : "") + (s.edge * 100).toFixed(1) + "%";
      el.classList.add(s.edge > 0 ? "pos" : "neg");
    }
    if(s.edge != null && (!scored || s.edge > scored.edge)) scored = s;
    if(s.edge != null && s.edge >= state.minEdge && s.best != null){
      let stake, frac;
      if(state.stakeMode === "flat"){
        stake = Math.min(state.flatUnit, BR);    // fixed unit per qualifying play
        frac = BR > 0 ? stake / BR : 0;
      } else {
        [stake, frac] = kellyStake(s.p, s.best, BR, P);
      }
      if(stake > 0 && (!bestPlay || s.edge > bestPlay.edge))
        bestPlay = {side:s, stake, frac};
    }
  }

  // Bet Score badge (on the recommended side, else the best available side)
  const badge = root.querySelector(".betscore");
  const scoreSide = bestPlay ? bestPlay.side : scored;
  if(scoreSide && scoreSide.edge != null){
    const sc = betScore(scoreSide.edge, basis, tbd);
    badge.hidden = false;
    badge.className = "betscore score-" + scoreColor(sc);
    badge.innerHTML = `<span class="sclabel">Bet score</span><span class="scnum">${sc}</span>`;
    badge.title = `${sc}/100 · ${basis === "sharp" ? "edge vs Pinnacle (sharp)" : "model edge vs price (no sharp line)"}` +
                  `${tbd ? " · starter TBD" : ""}`;
    root.dataset.scoreColor = scoreColor(sc);
  } else {
    badge.hidden = true;
    root.dataset.scoreColor = "none";
  }
  // honor the "Green only" filter for this card
  root.style.display = (!state.greenOnly || root.dataset.scoreColor === "green") ? "" : "none";

  const rec = root.querySelector(".rec");
  const vsLabel = basis === "sharp" ? "vs Pinnacle" : "vs price";
  if(bestPlay){
    const s = bestPlay.side;
    const units = (bestPlay.stake / (BR * 0.01)).toFixed(1);
    rec.className = "rec play";
    rec.innerHTML = `<span class="tag">Bet</span>
      <span><b>${s.team.abbr}</b> ${fmtOdds(s.best)} —
      <span class="stake">$${bestPlay.stake.toFixed(2)}</span>
      <span class="units">(${units}u · ${pct(s.p)} win · edge +${(s.edge*100).toFixed(1)}% ${vsLabel})</span></span>`;
    root.classList.add("is-bet");
  } else {
    rec.className = "rec";
    root.classList.remove("is-bet");
    const fairA = probToAmerican(pAway), fairH = probToAmerican(pHome);
    if(scored && scored.edge != null){
      rec.innerHTML = `<span>No qualifying edge (need ≥ ${(state.minEdge*100).toFixed(0)}%; best ${(scored.edge >= 0 ? "+" : "")}${(scored.edge*100).toFixed(1)}% ${vsLabel}).
         Fair: ${game.away.abbr} ${fmtOdds(fairA)} / ${game.home.abbr} ${fmtOdds(fairH)}</span>`;
    } else {
      rec.innerHTML = `<span>Fair line: ${game.away.abbr} ${fmtOdds(fairA)} / ${game.home.abbr} ${fmtOdds(fairH)}.
         Enter best odds for the model edge; add Pinnacle for the sharp edge.</span>`;
    }
  }
}

const KELLY_LABEL = {"1":"Full", "0.5":"½", "0.25":"¼", "0.125":"⅛"};

function localTodayStr(){
  const n = new Date();
  return `${n.getFullYear()}-${String(n.getMonth()+1).padStart(2,"0")}-${String(n.getDate()).padStart(2,"0")}`;
}

async function loadSlate(dateStr){
  const wrap = document.getElementById("cards");
  wrap.innerHTML = `<div class="empty">Loading ${dateStr}…</div>`;
  try {
    const res = await fetch(`data/slate-${dateStr}.json?` + Date.now());
    if(!res.ok) throw new Error(res.status);
    state.slate = await res.json();
  } catch(e){
    wrap.innerHTML = `<div class="empty">Couldn't load the slate for ${dateStr}.<br>${e}</div>`;
    return;
  }
  state.params = state.slate.params;
  state.date = state.slate.date;
  const lg = state.slate.league || {};
  state.engine = Object.assign({}, state.params,
    {lg_woba: lg.woba, lg_rg: lg.rg, lg_era: lg.era});
  try { state.overrides = JSON.parse(localStorage.getItem("mlb_sp_" + state.date)) || {}; }
  catch { state.overrides = {}; }
  document.getElementById("date-select").value = dateStr;
  renderHeader();
  renderAll();
}

function renderHeader(){
  const d = new Date(state.date + "T12:00:00");
  const isToday = state.date === localTodayStr();
  document.getElementById("slate-date").textContent =
    (isToday ? "Today · " : "") +
    d.toLocaleDateString([], {weekday:"long", month:"long", day:"numeric", year:"numeric"});
  const gen = new Date(state.slate.generated_at);
  document.getElementById("meta").innerHTML =
    `${state.slate.games.length} games · ratings ${state.slate.season}<br>updated ${gen.toLocaleString()}`;
  const stakeDesc = state.stakeMode === "flat"
    ? `flat $${state.flatUnit}/play`
    : `${KELLY_LABEL[String(state.kellyFraction)] || state.kellyFraction+"×"}-Kelly capped ${(state.params.max_stake_frac*100).toFixed(0)}%`;
  document.getElementById("footnote").innerHTML =
    `Model blends with Pinnacle no-vig (${Math.round(state.params.market_blend*100)}/${Math.round((1-state.params.market_blend)*100)}) ·
     bets flagged at ≥ ${(state.minEdge*100).toFixed(0)}% edge · ${stakeDesc} ·
     backtest sweet spot ≈ 3% edge (~44% win, underdog-heavy) · entries saved on this device.`;
}

function stepDate(delta){
  const dates = state.index.dates.map(x => x.date);
  const i = dates.indexOf(state.date);
  const j = i + delta;
  if(j >= 0 && j < dates.length) loadSlate(dates[j]);
}

/* ---------- boot ---------- */
async function init(){
  // bankroll
  const brInput = document.getElementById("bankroll");
  state.bankroll = loadBankroll();
  brInput.value = state.bankroll;
  brInput.addEventListener("input", () => {
    const v = parseFloat(brInput.value); state.bankroll = isNaN(v) ? 0 : v;
    localStorage.setItem("mlb_bankroll", state.bankroll);
    renderAll();
  });

  // staking mode (Kelly fraction or flat units) + flat unit size
  const flatWrap = document.getElementById("flatunit-wrap");
  const flatInput = document.getElementById("flat-unit");
  const sSel = document.getElementById("stake-select");
  const savedStake = localStorage.getItem("mlb_stake") || "0.25";
  const fSaved = parseFloat(localStorage.getItem("mlb_flat_unit"));
  state.flatUnit = isNaN(fSaved) ? 20 : fSaved;
  flatInput.value = state.flatUnit;

  function applyStake(val){
    if(val === "flat"){ state.stakeMode = "flat"; flatWrap.hidden = false; }
    else { state.stakeMode = "kelly"; state.kellyFraction = parseFloat(val); flatWrap.hidden = true; }
  }
  sSel.value = savedStake;
  applyStake(savedStake);
  sSel.addEventListener("change", () => {
    localStorage.setItem("mlb_stake", sSel.value);
    applyStake(sSel.value);
    renderHeader(); renderAll();
  });
  flatInput.addEventListener("input", () => {
    const v = parseFloat(flatInput.value); state.flatUnit = isNaN(v) ? 0 : v;
    localStorage.setItem("mlb_flat_unit", state.flatUnit);
    renderHeader(); renderAll();
  });

  // edge target (min edge to flag a bet) — default 3% per backtest
  const eSel = document.getElementById("edge-select");
  const eSaved = parseFloat(localStorage.getItem("mlb_minedge"));
  state.minEdge = isNaN(eSaved) ? 0.03 : eSaved;
  eSel.value = String(state.minEdge);
  eSel.addEventListener("change", () => {
    state.minEdge = parseFloat(eSel.value);
    localStorage.setItem("mlb_minedge", state.minEdge);
    renderHeader(); renderAll();
  });

  // "Green only" filter — show only cards with a green Bet Score
  const gChk = document.getElementById("green-only");
  state.greenOnly = localStorage.getItem("mlb_greenonly") === "1";
  gChk.checked = state.greenOnly;
  gChk.addEventListener("change", () => {
    state.greenOnly = gChk.checked;
    localStorage.setItem("mlb_greenonly", state.greenOnly ? "1" : "0");
    applyGreenFilter();
  });

  // pitcher pool for manual starter overrides (best-effort; non-fatal)
  try {
    const res = await fetch("data/pitchers.json?" + Date.now());
    state.pitchers = await res.json();
    const dl = document.getElementById("pitcher-list");
    const frag = document.createDocumentFragment();
    for(const id in state.pitchers){
      const p = state.pitchers[id];
      const label = `${p.name}${p.abbr ? " (" + p.abbr + ")" : ""}`;
      state.pitcherLabel.set(label, id);
      const o = document.createElement("option"); o.value = label; frag.appendChild(o);
    }
    if(dl) dl.appendChild(frag);
  } catch(e){ /* override picker just won't have suggestions */ }

  // index (available dates) + date picker
  try {
    const res = await fetch("data/index.json?" + Date.now());
    state.index = await res.json();
  } catch(e){
    document.getElementById("cards").innerHTML =
      `<div class="empty">Couldn't load the schedule index.<br>${e}</div>`;
    return;
  }
  const dSel = document.getElementById("date-select");
  dSel.innerHTML = "";
  const lt = localTodayStr();
  for(const d of state.index.dates){
    const o = document.createElement("option");
    const dd = new Date(d.date + "T12:00:00");
    o.value = d.date;
    o.textContent = (d.date === lt ? "Today · " : "") +
      dd.toLocaleDateString([], {weekday:"short", month:"short", day:"numeric"}) +
      `  (${d.games})`;
    dSel.appendChild(o);
  }
  dSel.addEventListener("change", () => loadSlate(dSel.value));
  document.getElementById("date-prev").addEventListener("click", () => stepDate(-1));
  document.getElementById("date-next").addEventListener("click", () => stepDate(1));

  // Auto-open on the *device's* today (not the build's date, which can lag a
  // day behind). Fall back to the latest available date on/before today.
  const now = new Date();
  const localToday = `${now.getFullYear()}-${String(now.getMonth()+1).padStart(2,"0")}-${String(now.getDate()).padStart(2,"0")}`;
  const available = state.index.dates.map(d => d.date);
  let target = localToday;
  if(!available.includes(target)){
    const past = available.filter(d => d <= localToday);
    target = past.length ? past[past.length - 1]
           : (available.includes(state.index.today) ? state.index.today : available[0]);
  }
  await loadSlate(target);
}

function renderAll(){
  if(!state.slate) return;
  const wrap = document.getElementById("cards");
  wrap.innerHTML = "";
  const saved = loadOdds();
  if(!state.slate.games.length){
    wrap.innerHTML = `<div class="empty">No games scheduled for this date.</div>`; return;
  }
  for(const g of state.slate.games) wrap.appendChild(buildCard(g, saved[g.gamePk]));
  refreshEmptyState();
}

init();
