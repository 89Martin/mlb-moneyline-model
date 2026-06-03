/* MLB Moneyline Bet Cards — client logic.
   Model win-probabilities come precomputed in data/slate.json. The odds math
   (de-vig Pinnacle -> blend with model -> edge -> quarter-Kelly) runs here so it
   updates live as you type, using the same params the Python engine used. */

const state = { slate: null, params: null, bankroll: 1000, date: null,
                index: null, kellyFraction: 0.25, stakeMode: "kelly",
                flatUnit: 20, minEdge: 0.03 };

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

/* ---------- render ---------- */
function spLine(sp){
  const bits = [`RA9 <span class="v">${sp.ra9 ?? "—"}</span>`];
  if(sp.fip != null) bits.push(`FIP <span class="v">${sp.fip}</span>`);
  if(sp.xera != null) bits.push(`xERA <span class="v">${sp.xera}</span>`);
  return `<b>${sp.name}</b><span class="rp">${bits.join(" · ")}</span>`;
}

function buildCard(game, savedOdds){
  const tpl = document.getElementById("card-tpl").content.cloneNode(true);
  const root = tpl.querySelector(".card");
  const a = game.away, h = game.home, m = game.model;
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

  root.querySelector(".away-sp").innerHTML = spLine(game.away_sp);
  root.querySelector(".home-sp").innerHTML = spLine(game.home_sp);

  root.querySelector(".away-fill").style.width = (m.p_away * 100) + "%";
  root.querySelector(".home-fill").style.width = (m.p_home * 100) + "%";
  root.querySelector(".awayp").textContent = `${a.abbr} ${pct(m.p_away)}`;
  root.querySelector(".homep").textContent = `${pct(m.p_home)} ${h.abbr}`;
  let env = `proj ${m.er_away}–${m.er_home}`;
  if(game.weather && game.weather.applied && game.weather.temp_f != null)
    env += ` · ${Math.round(game.weather.temp_f)}°`;
  root.querySelector(".env").textContent = env;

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
  recompute(game, root);
}

function recompute(game, root){
  const P = Object.assign({}, state.params, {kelly_fraction: state.kellyFraction});
  const m = game.model, BR = state.bankroll;
  const aBest = parseOdds(root.querySelector(".away-best").value);
  const aPin  = parseOdds(root.querySelector(".away-pin").value);
  const hBest = parseOdds(root.querySelector(".home-best").value);
  const hPin  = parseOdds(root.querySelector(".home-pin").value);

  const [hNov, aNov] = devigTwoWay(hPin, aPin);   // null unless both Pinnacle sides entered
  const pHome = blendWithMarket(m.p_home, hNov, P.market_blend);
  const pAway = 1 - pHome;

  const sides = [
    {key:"away", p:pAway, nov:aNov, best:aBest, team:game.away,
     edgeEl:root.querySelector(".away-edge")},
    {key:"home", p:pHome, nov:hNov, best:hBest, team:game.home,
     edgeEl:root.querySelector(".home-edge")},
  ];

  let bestPlay = null;
  for(const s of sides){
    s.edge = s.nov == null ? null : s.p - s.nov;
    const el = s.edgeEl;
    el.classList.remove("pos", "neg");           // keep the .{side}-edge locator class
    if(s.edge == null){ el.textContent = "—"; }
    else {
      el.textContent = (s.edge >= 0 ? "+" : "") + (s.edge * 100).toFixed(1) + "%";
      el.classList.add(s.edge > 0 ? "pos" : "neg");
    }
    if(s.edge != null && s.edge >= state.minEdge && s.best != null){
      let stake, frac;
      if(state.stakeMode === "flat"){
        stake = Math.min(state.flatUnit, BR);   // fixed unit per qualifying play
        frac = BR > 0 ? stake / BR : 0;
      } else {
        [stake, frac] = kellyStake(s.p, s.best, BR, P);
      }
      if(stake > 0 && (!bestPlay || s.edge > bestPlay.edge))
        bestPlay = {side:s, stake, frac};
    }
  }

  const rec = root.querySelector(".rec");
  if(bestPlay){
    const s = bestPlay.side;
    const units = (bestPlay.stake / (BR * 0.01)).toFixed(1);
    rec.className = "rec play";
    rec.innerHTML = `<span class="tag">Bet</span>
      <span><b>${s.team.abbr}</b> ${fmtOdds(s.best)} —
      <span class="stake">$${bestPlay.stake.toFixed(2)}</span>
      <span class="units">(${units}u · ${pct(s.p)} win · edge +${(s.edge*100).toFixed(1)}%)</span></span>`;
    root.classList.add("is-bet");
  } else {
    rec.className = "rec";
    root.classList.remove("is-bet");
    const fairA = probToAmerican(pAway), fairH = probToAmerican(pHome);
    const haveAnyPin = [aPin, hPin].some(x => x != null);
    rec.innerHTML = haveAnyPin
      ? `<span>No qualifying edge (need ≥ ${(state.minEdge*100).toFixed(0)}% vs Pinnacle).
         Fair: ${game.away.abbr} ${fmtOdds(fairA)} / ${game.home.abbr} ${fmtOdds(fairH)}</span>`
      : `<span>Fair line: ${game.away.abbr} ${fmtOdds(fairA)} / ${game.home.abbr} ${fmtOdds(fairH)}.
         Enter both Pinnacle prices for an edge.</span>`;
  }
}

const KELLY_LABEL = {"1":"Full", "0.5":"½", "0.25":"¼", "0.125":"⅛"};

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
  document.getElementById("date-select").value = dateStr;
  renderHeader();
  renderAll();
}

function renderHeader(){
  const d = new Date(state.date + "T12:00:00");
  const isToday = state.index && state.date === state.index.today;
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
  for(const d of state.index.dates){
    const o = document.createElement("option");
    const dd = new Date(d.date + "T12:00:00");
    o.value = d.date;
    o.textContent = (d.date === state.index.today ? "Today · " : "") +
      dd.toLocaleDateString([], {weekday:"short", month:"short", day:"numeric"}) +
      `  (${d.games})`;
    dSel.appendChild(o);
  }
  dSel.addEventListener("change", () => loadSlate(dSel.value));
  document.getElementById("date-prev").addEventListener("click", () => stepDate(-1));
  document.getElementById("date-next").addEventListener("click", () => stepDate(1));

  await loadSlate(state.index.today);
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
}

init();
