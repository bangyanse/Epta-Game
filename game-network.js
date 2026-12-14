'use strict';
/* =========================================================================
   EPTA — KODE RAJA — PvP networking (PeerJS, P2P, no server) + UI wiring
   ========================================================================= */

const FIXED_SETUP = {
  p1: { archer: 'A3', markas: 'A4', panglima: 'A5' },
  p2: { panglima: 'G3', markas: 'G4', archer: 'G5' },
};
const EXTRA_PLACEMENT_ORDER = ['PG', 'PJ', 'BN'];

const G = {
  peer:null, conn:null,
  mode:'pvp',
  isHost:false, mySide:null,
  phase:'lobby',
  boardPieces:{},
  walls:{},
  placedExtraBySide:{p1:[], p2:[]},
  placementSeq: Array.from({length:6}, (_,i)=> i%2===0 ? 'p1':'p2'),
  placementIndex:0,
  armedPlaceType:null,
  markasCell:{p1:null, p2:null},
  initialArcherCell:{p1:null, p2:null},
  round:1,
  turnsLeft:{p1:7, p2:7},
  activeSide:'p1',
  illegalPoints:{p1:0, p2:0},
  comboSeed:null,
  comboCycle:0,
  myReadyStart:false, peerReadyStart:false,
  myPool:[],
  publicTrace:{p1:[], p2:[]},
  selectedCell:null,
  lockedPieceCell:null,
  remainingSteps:0,
  activePoolIdx:null,
  boardBeforeOperation:null,
  wallsBeforeOperation:null,
  opMoveCount:0,
  opLastPieceType:null,
  opLastDestCell:null,
  lastAnimatedCell:null,
  trailCells:[],
  lastMoveEdge:null,
  soundMuted:false,
  roundWallMoverSide:null,
  forcedShiftQueue:[],
  gameEnded:false,
};
function otherSide(s){ return s==='p1' ? 'p2' : 'p1'; }
function sideLabel(s){ return s==='p1' ? 'Merah' : 'Biru'; }
function isBoardRotatedForMe(){ return G.mySide === 'p1'; }
if (typeof window !== 'undefined') window.G = G;

const SFX = (() => {
  let ctx = null;
  function getCtx(){
    if (G.soundMuted) return null;
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return null;
    if (!ctx) ctx = new AudioCtx();
    if (ctx.state === 'suspended') ctx.resume().catch(()=>{});
    return ctx;
  }
  function tone(freq, duration=0.09, type='sine', gainPeak=0.08, delay=0, endFreq=null){
    const c = getCtx();
    if (!c) return;
    const now = c.currentTime + delay;
    const osc = c.createOscillator();
    const gain = c.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, now);
    if (endFreq) osc.frequency.exponentialRampToValueAtTime(endFreq, now + duration);
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(gainPeak, now + 0.012);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + duration);
    osc.connect(gain);
    gain.connect(c.destination);
    osc.start(now);
    osc.stop(now + duration + 0.02);
  }
  return {
    play(kind){
      switch(kind){
        case 'select': tone(520, 0.055, 'triangle', 0.05); break;
        case 'move': tone(290, 0.09, 'sine', 0.08, 0, 420); break;
        case 'wall': tone(190, 0.11, 'square', 0.045, 0, 125); break;
        case 'shift': tone(360, 0.08, 'sawtooth', 0.045, 0, 250); break;
        case 'invalid': tone(175, 0.13, 'sawtooth', 0.055, 0, 130); break;
        case 'win':
          tone(523.25, 0.14, 'triangle', 0.08, 0);
          tone(659.25, 0.14, 'triangle', 0.08, 0.1);
          tone(783.99, 0.24, 'triangle', 0.09, 0.2);
          break;
      }
    }
  };
})();

function playSfx(kind){ SFX.play(kind); }

function recordMoveTrail(src, dest){
  const path = (typeof getPathCells === 'function') ? getPathCells(src, dest) : [dest];
  G.trailCells = path;
  G.lastMoveEdge = { from: src, to: dest, path };
}

function ensureComboSeed(){
  if (!G.comboSeed){
    G.comboSeed = `epta-18-${Date.now()}-${Math.floor(Math.random()*1e6)}`;
  }
  return G.comboSeed;
}

function applySharedCombo(cycleIdx=0){
  G.comboCycle = cycleIdx;
  const seed = ensureComboSeed();
  const vals = generateCombo18Values(seed, cycleIdx);
  G.myPool = vals.map(v=>({value:v, used:false}));
  if (G.mode === 'bot' && typeof Bot !== 'undefined'){
    Bot.comboCycle = cycleIdx;
    Bot.pool = vals.map(v=>({value:v, used:false}));
  }
  return vals;
}

function renderPublicTrace(){
  const el = document.getElementById('tracePanel');
  if (!el) return;
  el.innerHTML =
    `<div><b style="color:var(--red);">[Merah]</b> ${G.publicTrace.p1.join(', ')}</div>` +
    `<div><b style="color:var(--blue);">[Biru]</b> ${G.publicTrace.p2.join(', ')}</div>`;
}
function log(text){
  const el = document.getElementById('logPanel');
  if (!el) return;
  const d = document.createElement('div');
  d.textContent = text;
  el.appendChild(d);
  el.scrollTop = el.scrollHeight;
}
function logShortMove(pieceType, stepCount, destCell){
  log(`${pieceSymbol(pieceType)}${stepCount}${destCell}`);
}
function banner(text){ document.getElementById('banner').textContent = text; }
function statusBar(){
  const label = sideLabel(G.mySide) || '-';
  document.getElementById('statusBar').textContent =
    `Kamu: ${label} · Ronde ${G.round} · Kombinasi 18 (${TURNS_PER_ROUND} gerak · Siklus #${G.comboCycle+1}) · `+
    `Poin Ilegal — Merah:${G.illegalPoints.p1}/2 Biru:${G.illegalPoints.p2}/2`;
}
function send(msg){
  if (G.mode === 'bot'){ Bot.onHumanMessage(msg); return; }
  if (G.conn && G.conn.open) G.conn.send(msg);
}
function showOverlay(html){
  document.getElementById('overlayBox').innerHTML = html;
  document.getElementById('overlay').style.display = 'flex';
}
function hideOverlay(){ document.getElementById('overlay').style.display = 'none'; }

function flashInvalid(cellId){
  const el = document.getElementById('cell-'+cellId);
  if (!el) return;
  el.classList.remove('invalid-flash');
  void el.offsetWidth;
  el.classList.add('invalid-flash');
  setTimeout(()=>el.classList.remove('invalid-flash'), 600);
}
function warnInline(text){
  const el = document.getElementById('inlineWarn');
  if (!el) return;
  el.textContent = text;
  el.style.opacity = '1';
  clearTimeout(warnInline._t);
  warnInline._t = setTimeout(()=>{ el.style.opacity='0'; }, 2500);
}

function goHome(){
  try { if (G.conn) G.conn.close(); } catch(e){}
  try { if (G.peer) G.peer.destroy(); } catch(e){}
  location.reload();
}

function surrenderMatch(){
  if (!G.mySide || G.gameEnded || G.phase === 'lobby') return;
  const loser = G.mySide;
  const winner = otherSide(loser);
  send({ type: 'surrender', side: loser });
  endGame(winner, `${sideLabel(loser)} menyerah.`);
}

const METERED_USERNAME   = '1329f5dcef2360add71e2266';
const METERED_CREDENTIAL = 'XIUmIhfq0t/7TIhf';

const DEDICATED_ICE_SERVERS = [
  { urls: 'stun:stun.relay.metered.ca:80' },
  { urls: 'turn:standard.relay.metered.ca:80', username: METERED_USERNAME, credential: METERED_CREDENTIAL },
  { urls: 'turn:standard.relay.metered.ca:80?transport=tcp', username: METERED_USERNAME, credential: METERED_CREDENTIAL },
  { urls: 'turn:standard.relay.metered.ca:443', username: METERED_USERNAME, credential: METERED_CREDENTIAL },
  { urls: 'turns:standard.relay.metered.ca:443?transport=tcp', username: METERED_USERNAME, credential: METERED_CREDENTIAL },
];

const FALLBACK_ICE_SERVERS = [
  { urls: 'stun:stun.l.google.com:19302' },
  { urls: 'stun:stun1.l.google.com:19302' },
  { urls: 'stun:freestun.net:3478' },
  { urls: 'turn:freestun.net:3478', username: 'free', credential: 'free' },
  { urls: 'turn:openrelay.metered.ca:80', username: 'openrelayproject', credential: 'openrelayproject' },
  { urls: 'turn:openrelay.metered.ca:443', username: 'openrelayproject', credential: 'openrelayproject' },
  { urls: 'turn:openrelay.metered.ca:443?transport=tcp', username: 'openrelayproject', credential: 'openrelayproject' },
];

async function buildIceConfig(){
  return { debug: 2, config: { iceServers: [...DEDICATED_ICE_SERVERS, ...FALLBACK_ICE_SERVERS] } };
}

function connectTimeoutGuard(label, ms=20000){
  return setTimeout(()=>{
    if (G.phase==='lobby'){
      const el = document.getElementById('connStatus');
      el.style.display='block';
      let warnBox = document.getElementById('connWarnBox');
      if (!warnBox){
        warnBox = document.createElement('div');
        warnBox.id = 'connWarnBox';
        el.insertBefore(warnBox, el.firstChild);
      }
      warnBox.innerHTML = `⚠️ ${label} tidak kunjung berhasil dalam ${ms/1000} detik.<br>Coba refresh dan ulangi, atau ganti jaringan salah satu pihak.`;
    }
  }, ms);
}

function attachIceDiagnostics(conn){
  const candidateTypes = new Set();
  function ensureLine(){
    let line = document.getElementById('iceDiagLine');
    if (!line){
      line = document.createElement('div');
      line.id = 'iceDiagLine';
      line.style.cssText = 'font-size:.72rem;color:var(--ink-muted);margin-top:8px;line-height:1.5;';
      document.getElementById('connStatus').appendChild(line);
    }
    return line;
  }
  function update(){
    const pc = conn.peerConnection;
    if (!pc) return;
    ensureLine().textContent =
      `Diagnostik teknis — status ICE: ${pc.iceConnectionState} · pengumpulan kandidat: ${pc.iceGatheringState} · jenis kandidat ditemukan: ${[...candidateTypes].join(', ') || '(belum ada)'}`;
  }
  (function poll(){
    const pc = conn.peerConnection;
    if (!pc){ setTimeout(poll, 200); return; }
    pc.addEventListener('iceconnectionstatechange', update);
    pc.addEventListener('icegatheringstatechange', update);
    pc.addEventListener('icecandidate', e => {
      if (e.candidate && e.candidate.candidate){
        const parts = e.candidate.candidate.split(' ');
        const i = parts.indexOf('typ');
        if (i>=0) candidateTypes.add(parts[i+1]);
      }
      update();
    });
    update();
  })();
}

function sanitizeRoomCode(raw){
  return raw.toLowerCase().replace(/[^a-z0-9-]/g,'-').replace(/-+/g,'-').replace(/^-|-$/g,'').slice(0,40);
}

document.getElementById('btnHost').onclick = async () => {
  G.isHost = true; G.mySide = 'p2';
  ensureComboSeed();
  const errBox = document.getElementById('hostErrorBox');
  errBox.style.display = 'none';
  const rawCode = document.getElementById('customRoomCode').value.trim();
  const customCode = rawCode ? sanitizeRoomCode(rawCode) : null;
  if (rawCode && !customCode){
    errBox.style.display = 'block';
    errBox.textContent = 'Kode room tidak valid — pakai huruf/angka/tanda minus saja.';
    return;
  }
  document.getElementById('btnHost').disabled = true;
  document.getElementById('btnHost').textContent = 'Menyiapkan koneksi...';
  const iceConfig = await buildIceConfig();
  document.getElementById('btnHost').textContent = 'Buat Room Baru';
  document.getElementById('btnHost').disabled = false;
  G.peer = customCode ? new Peer(customCode, iceConfig) : new Peer(iceConfig);
  const guard = connectTimeoutGuard('Menunggu teman join');
  G.peer.on('open', id => {
    document.getElementById('hostCodeBox').style.display = 'block';
    document.getElementById('hostCodeDisplay').value = id;
  });
  G.peer.on('connection', c => {
    clearTimeout(guard);
    G.conn = c;
    wireConn();
    document.getElementById('connStatus').style.display='block';
    document.getElementById('connStatus').textContent = 'Teman terhubung! Menyiapkan Kombinasi 18...';
    attachIceDiagnostics(c);
    c.on('open', () => {
      c.send({ type: 'syncSeed', seed: G.comboSeed });
      startCardSelectPhase();
    });
  });
  G.peer.on('error', e => {
    if (e.type === 'unavailable-id'){
      errBox.style.display = 'block';
      errBox.textContent = `Kode room "${customCode}" sudah dipakai orang lain.`;
      return;
    }
    const el = document.getElementById('connStatus');
    el.style.display='block';
    el.textContent = 'Gagal membuat room: '+e.type;
  });
};

document.getElementById('btnJoin').onclick = async () => {
  const code = document.getElementById('joinCodeInput').value.trim();
  const joinErr = document.getElementById('joinErrorBox');
  joinErr.style.display = 'none';
  if (!code){ joinErr.style.display='block'; joinErr.textContent='Masukkan kode room dulu.'; return; }
  G.isHost = false; G.mySide = 'p1';
  document.getElementById('btnJoin').disabled = true;
  document.getElementById('btnJoin').textContent = 'Menyiapkan koneksi...';
  const iceConfig = await buildIceConfig();
  document.getElementById('btnJoin').textContent = 'Gabung';
  document.getElementById('btnJoin').disabled = false;
  G.peer = new Peer(iceConfig);
  const guard = connectTimeoutGuard('Menghubungkan ke room');
  G.peer.on('open', () => {
    G.conn = G.peer.connect(code, { reliable: true });
    wireConn(guard);
    document.getElementById('connStatus').style.display='block';
    document.getElementById('connStatus').textContent = 'Menghubungkan ke room...';
    attachIceDiagnostics(G.conn);
  });
  G.peer.on('error', e => {
    clearTimeout(guard);
    const el = document.getElementById('connStatus');
    el.style.display='block';
    el.textContent = 'Gagal terhubung: '+e.type;
  });
};

function startBotGame(humanSide){
  G.mode = 'bot';
  G.isHost = true;
  G.mySide = humanSide;
  Bot.setSide(humanSide==='p1' ? 'p2' : 'p1');
  ensureComboSeed();
  document.getElementById('lobby').style.display = 'none';
  Bot.init();
  startCardSelectPhase();
}
document.getElementById('btnPlayBotRed').onclick = () => startBotGame('p1');
document.getElementById('btnPlayBotBlue').onclick = () => startBotGame('p2');

function wireConn(guard){
  G.conn.on('open', () => {
    if (guard) clearTimeout(guard);
    document.getElementById('connStatus').textContent = 'Terhubung! Menyiapkan Kombinasi 18...';
    if (G.isHost) G.conn.send({ type: 'syncSeed', seed: G.comboSeed });
    startCardSelectPhase();
  });
  G.conn.on('data', handleMessage);
  G.conn.on('close', () => { banner('Koneksi dengan lawan terputus.'); });
  G.conn.on('error', e => {
    const el = document.getElementById('connStatus');
    el.style.display='block';
    el.textContent = 'Kesalahan koneksi: '+(e.type||e.message||e);
  });
}

function initFixedInitialPieces(){
  G.boardPieces = {};
  G.walls = {};
  G.markasCell = { p1: FIXED_SETUP.p1.markas, p2: FIXED_SETUP.p2.markas };
  G.initialArcherCell = { p1: FIXED_SETUP.p1.archer, p2: FIXED_SETUP.p2.archer };

  G.boardPieces[FIXED_SETUP.p1.archer] = { type: 'PM', side: 'p1' };
  G.boardPieces[FIXED_SETUP.p1.panglima] = { type: 'PL', side: 'p1' };
  G.boardPieces[FIXED_SETUP.p2.panglima] = { type: 'PL', side: 'p2' };
  G.boardPieces[FIXED_SETUP.p2.archer] = { type: 'PM', side: 'p2' };
}

function startCardSelectPhase(){
  if (G.phase !== 'lobby') return;
  G.phase = 'comboRoll';
  document.getElementById('lobby').style.display = 'none';
  document.getElementById('cardSelectArea').style.display = 'block';
  renderComboRollUI();
}

function renderComboRollUI(){
  const vals = applySharedCombo(0);
  const topDiv = document.getElementById('topSelectUI');
  topDiv.innerHTML =
    `<b>Kombinasi 18 (Total 18 Poin / 7 Jatah Gerak)</b><br>` +
    `<small class="hint">Kedua pemain mendapat set angka kombinasi yang <b>sama</b> dengan total 18 poin dalam 7 jatah gerak.</small>` +
    `<div class="split-options"><div class="split-opt chosen">Kombinasi 18: [ ${vals.join(', ')} ] (Total: ${vals.reduce((a,b)=>a+b,0)})</div></div>`;

  document.getElementById('bottomSelectUI').innerHTML =
    `<small class="hint">Posisi awal tetap: Merah (A3 PM, A4 Markas, A5 PL) · Biru (G3 PL, G4 Markas, G5 PM).</small>`;

  const btn = document.getElementById('btnLockCard');
  btn.textContent = 'Mulai Bermain';
  btn.disabled = false;
  btn.onclick = () => {
    playSfx('select');
    G.myReadyStart = true;
    btn.disabled = true;
    document.getElementById('cardReadyStatus').textContent = 'Siap! Menunggu lawan memulai...';
    send({ type: 'readyStart', side: G.mySide, seed: G.comboSeed });
    if (G.mode === 'bot'){
      G.peerReadyStart = true;
    }
    checkBothReadyStart();
  };
}

function checkBothReadyStart(){
  if (G.myReadyStart && G.peerReadyStart){
    document.getElementById('cardSelectArea').style.display = 'none';
    startPlacementPhase();
  }
}

function startPlacementPhase(){
  G.phase = 'setupPlacement';
  if (!G.myPool.length) applySharedCombo(0);
  initFixedInitialPieces();
  G.placedExtraBySide = { p1:[], p2:[] };
  G.placementIndex = 0;
  document.getElementById('gameArea').style.display = 'flex';
  renderBoard();
  renderPlacementControls();
  log(`${pieceSymbol('PL')}0START`);
}

function currentPlacementSide(){ return G.placementSeq[G.placementIndex]; }

function placementStepKind(side){
  return EXTRA_PLACEMENT_ORDER[G.placedExtraBySide[side].length];
}

function renderPlacementControls(){
  statusBar();
  const side = currentPlacementSide();
  const mine = side === G.mySide;
  const kind = placementStepKind(side);
  banner(mine
    ? `Giliran Anda menempatkan ${pieceName(kind)} (${kind}) di zona sendiri.`
    : `Menunggu ${sideLabel(side)} menempatkan ${pieceName(kind)} (${kind})...`);
  const box = document.getElementById('phaseControls');
  box.innerHTML='';
  document.getElementById('phaseTitle').textContent = 'Penempatan Awal (PG → PJ → BN)';
  if (G.mode==='bot' && side===Bot.side && G.phase==='setupPlacement'){
    setTimeout(()=>safeBotCall(()=>Bot.takePlacementTurn()), 450);
  }
  if (!mine) return;

  G.armedPlaceType = kind;
  const desc = kind==='PG'
    ? 'Klik petak kosong di zona Anda untuk menempatkan Penjaga (gerak diagonal; menjaga H/V sekitar; berhenti di dekat musuh memaksa musuh geser 1 petak).'
    : (kind==='PJ'
      ? 'Klik petak kosong di zona Anda untuk menempatkan Prajurit (gerak lurus H/V 1 petak; apit Pemanah lawan 2 sisi termasuk tepi map).'
      : 'Klik petak kosong di zona Anda untuk menempatkan Benteng (tidak bisa dipindah/dihapus saat gerak poin; dipindah di awal ronde baru).');
  const p = document.createElement('div');
  p.innerHTML = `<small class="hint">${desc}</small>`;
  box.appendChild(p);
}

function onCellClickPlacement(cell){
  const side = currentPlacementSide();
  if (side !== G.mySide) return;
  const kind = placementStepKind(side);
  const totalSteps = G.placementSeq.length;

  const r = rOf(cell);
  const zone = zoneOfRow(r);
  if (kind !== 'BN' && zone !== G.mySide){
    flashInvalid(cell);
    warnInline('Hanya boleh menempatkan di zona pertahanan sendiri.');
    playSfx('invalid');
    return;
  }
  if (G.boardPieces[cell] || G.walls[cell]){
    flashInvalid(cell);
    warnInline('Petak sudah terisi.');
    playSfx('invalid');
    return;
  }
  if (cell === G.markasCell.p1 || cell === G.markasCell.p2){
    flashInvalid(cell);
    warnInline('Petak itu adalah Markas.');
    playSfx('invalid');
    return;
  }

  if (kind === 'BN'){
    G.walls[cell] = { side: G.mySide };
    G.lastAnimatedCell = cell;
    G.trailCells = [cell];
    G.lastMoveEdge = { from: null, to: cell, path: [cell] };
    playSfx('wall');
  } else {
    if (kind === 'PG'){
      const testBoard = {...G.boardPieces, [cell]: {type: kind, side: G.mySide}};
      if (wouldSealOwnPanglima(testBoard, G.mySide, G.walls)){
        flashInvalid(cell);
        warnInline('Dilarang: menutup total semua garis ke Panglima sendiri.');
        playSfx('invalid');
        return;
      }
    }
    G.boardPieces[cell] = { type: kind, side: G.mySide };
    G.lastAnimatedCell = cell;
    playSfx('move');
  }

  G.placedExtraBySide[G.mySide].push(kind);
  G.armedPlaceType = null;
  G.placementIndex++;
  send({ type:'place', side:G.mySide, pieceType:kind, cell });
  logShortMove(kind, 0, cell);
  renderBoard();

  if (G.placementIndex >= totalSteps){
    startBattlePhase();
  } else {
    renderPlacementControls();
  }
}

// ---------------------------------------------------------------- BATTLE PHASE
function startBattlePhase(){
  G.phase = 'battle';
  G.activeSide = 'p1';
  renderAll();
  maybeTriggerBotBattleTurn();
}

function renderAll(){
  renderBoard();
  renderPool();
  renderBattleControls();
  statusBar();
  renderPublicTrace();
}

function snapshotBoard(){
  const copy = {};
  for (const k in G.boardPieces) copy[k] = {...G.boardPieces[k]};
  return copy;
}
function snapshotWalls(){
  const copy = {};
  for (const k in G.walls) copy[k] = {...G.walls[k]};
  return copy;
}
function beginOperation(idx){
  G.activePoolIdx = idx;
  G.remainingSteps = G.myPool[idx].value;
  G.selectedCell = null;
  G.lockedPieceCell = null;
  G.forcedShiftQueue = [];
  G.opMoveCount = 0;
  G.opLastPieceType = null;
  G.opLastDestCell = null;
  G.boardBeforeOperation = snapshotBoard();
  G.wallsBeforeOperation = snapshotWalls();
  playSfx('select');
  renderAll();
}

function renderPool(){
  const panel = document.getElementById('poolPanel');
  panel.innerHTML='';
  G.myPool.forEach((slot, idx)=>{
    const b = document.createElement('button');
    b.className = 'poolBtn' + (slot.used?' used':'') + (G.activePoolIdx===idx?' active':'');
    b.textContent = slot.value;
    b.disabled = slot.used || G.phase!=='battle' || G.activeSide!==G.mySide || G.remainingSteps>0 || G.forcedShiftQueue.length>0;
    b.onclick = ()=> beginOperation(idx);
    panel.appendChild(b);
  });
}

function activePoolValue(){
  if (G.activePoolIdx===null || G.activePoolIdx===undefined) return null;
  return G.myPool[G.activePoolIdx]?.value ?? null;
}

function finishCurrentOperationStep(moverSide, movedPieceType=null){
  if (movedPieceType === 'PG' && G.remainingSteps === 0){
    const trappedEnemies = findEnemyPiecesInGuardZone(G.boardPieces, moverSide);
    if (trappedEnemies.length){
      const usedVal = G.myPool[G.activePoolIdx]?.value ?? null;
      G.forcedShiftQueue = trappedEnemies.map(item=>({
        cell: item.cell,
        piece: item.piece,
        moverSide,
        usedVal,
      }));
      renderAll();
      return;
    }
  }
  finalizeOperationIfDone(moverSide);
}

function renderBattleControls(){
  document.getElementById('phaseTitle').textContent = 'Pertempuran';
  const box = document.getElementById('phaseControls');
  box.innerHTML='';

  if (G.forcedShiftQueue.length > 0){
    const cur = G.forcedShiftQueue[0];
    const isVictimMine = cur.piece.side === G.mySide;
    banner(`Wajib Geser 1 Petak: ${pieceName(cur.piece.type)} (${sideLabel(cur.piece.side)}) di ${cur.cell}.`);
    box.innerHTML = isVictimMine
      ? '<small class="hint">Klik petak tujuan hijau (1 langkah ke arah mana saja).</small>'
      : `<small class="hint">Menunggu ${sideLabel(cur.piece.side)} menggeser bidak di ${cur.cell}...</small>`;
    return;
  }

  const myTurn = G.activeSide === G.mySide;
  if (!myTurn){
    banner(`Menunggu giliran ${sideLabel(G.activeSide)}...`);
    box.innerHTML = '<small class="hint">Bukan giliran Anda.</small>';
    return;
  }
  if (G.remainingSteps>0){
    const val = activePoolValue();
    banner(`Jatah Gerak ${val} · Sisa ${G.remainingSteps}`);
    const bDone = document.createElement('button');
    bDone.type = 'button';
    bDone.className = 'secondary';
    bDone.style.marginTop = '8px';
    bDone.textContent = 'Selesai Operasi';
    bDone.onclick = () => {
      G.remainingSteps = 0;
      G.selectedCell = null;
      G.lockedPieceCell = null;
      finalizeOperationIfDone(G.mySide);
    };
    box.appendChild(bDone);
  } else {
    banner('Pilih Jatah Gerak di Cadangan Taktis.');
    box.innerHTML = '<small class="hint">Klik salah satu angka di kanan bawah.</small>';
  }
}

function onCellClickForcedShift(cell){
  if (!G.forcedShiftQueue.length) return;
  const cur = G.forcedShiftQueue[0];
  if (cur.piece.side !== G.mySide) return;
  const legal = forcedShiftTargetsForPiece(G.boardPieces, cur.cell, G.markasCell, G.walls);
  if (!legal.includes(cell)){
    flashInvalid(cell);
    warnInline('Pilih petak kosong berjarak 1 langkah ke arah mana saja.');
    playSfx('invalid');
    return;
  }
  const src = cur.cell;
  G.boardPieces[cell] = G.boardPieces[src];
  G.lastAnimatedCell = cell;
  delete G.boardPieces[src];
  recordMoveTrail(src, cell);
  playSfx('shift');
  G.forcedShiftQueue.shift();
  send({ type:'forcedShift', side:G.mySide, src, dest:cell });
  logShortMove(cur.piece.type, 1, cell);

  if (G.forcedShiftQueue.length > 0){
    renderAll();
    return;
  }
  finalizeOperationIfDone(cur.moverSide);
}

function onCellClickBattle(cell){
  if (G.forcedShiftQueue.length > 0){
    onCellClickForcedShift(cell);
    return;
  }
  if (G.activeSide !== G.mySide) return;
  if (G.remainingSteps<=0) return;

  const piece = G.boardPieces[cell];

  if (G.lockedPieceCell){
    if (!G.selectedCell && G.boardPieces[G.lockedPieceCell]){
      G.selectedCell = G.lockedPieceCell;
    }
    if (cell === G.selectedCell){
      playSfx('select');
      renderAll();
      return;
    }
    if (piece && piece.side === G.mySide && cell !== G.lockedPieceCell){
      flashInvalid(cell);
      warnInline('Selesaikan dulu langkah bidak yang sedang aktif di operasi ini.');
      playSfx('invalid');
      return;
    }
  } else {
    if (!G.selectedCell){
      if (!piece || piece.side!==G.mySide) return;
      G.selectedCell = cell;
      playSfx('select');
      renderAll();
      return;
    }
    if (cell === G.selectedCell){
      G.selectedCell = null;
      playSfx('select');
      renderAll();
      return;
    }
    if (piece && piece.side === G.mySide){
      G.selectedCell = cell;
      playSfx('select');
      renderAll();
      return;
    }
  }

  const srcBefore = G.selectedCell;
  const check = validateMove(G.boardPieces, G.mySide, srcBefore, cell, G.markasCell, activePoolValue(), G.walls);
  if (!check.ok){
    flashInvalid(cell);
    warnInline(check.reason);
    playSfx('invalid');
    return;
  }
  if (check.cost > G.remainingSteps){
    flashInvalid(cell);
    warnInline('Melebihi sisa poin gerak.');
    playSfx('invalid');
    return;
  }

  const movedType = G.boardPieces[srcBefore].type;
  G.boardPieces[cell] = G.boardPieces[srcBefore];
  G.lastAnimatedCell = cell;
  delete G.boardPieces[srcBefore];
  recordMoveTrail(srcBefore, cell);
  playSfx('move');
  send({type:'move', side:G.mySide, src:srcBefore, dest:cell});

  G.opMoveCount += check.cost;
  G.opLastPieceType = movedType;
  G.opLastDestCell = cell;

  G.remainingSteps -= check.cost;
  G.lockedPieceCell = G.remainingSteps > 0 ? cell : null;
  G.selectedCell = G.remainingSteps > 0 ? cell : null;

  if (movedType==='PL' && cell===G.markasCell[otherSide(G.mySide)]){
    G.lockedPieceCell = null;
    G.selectedCell = null;
    logShortMove(movedType, G.opMoveCount, cell);
    renderBoard();
    return endGame(G.mySide, 'Panglima berhasil menembus Markas lawan!');
  }

  if (G.remainingSteps > 0){
    renderAll();
    return;
  }

  finishCurrentOperationStep(G.mySide, movedType);
}

function checkAndReshufflePoolIfExhausted(){
  if (G.myPool.length && G.myPool.every(s=>s.used)){
    const nextCycle = G.comboCycle + 1;
    const newVals = applySharedCombo(nextCycle);
    log(`🔄${nextCycle+1}[${newVals.join(',')}]`);
  }
}

function finalizeOperationIfDone(mySide){
  if (G.opLastPieceType && G.opLastDestCell){
    logShortMove(G.opLastPieceType, G.opMoveCount, G.opLastDestCell);
  }
  const enemySide = otherSide(mySide);
  const selfBlunder = pemanahHasLineToEnemyPanglima(G.boardPieces, enemySide, G.walls);
  const sealPL = wouldSealOwnPanglima(G.boardPieces, mySide, G.walls);
  if (selfBlunder || sealPL){
    const reason = selfBlunder
      ? 'Panglima berada tepat 3 petak lurus dari Pemanah lawan.'
      : 'Menutup total akses Panglima sendiri.';
    revertOperation(mySide, reason);
    return;
  }
  const win = pemanahHasLineToEnemyPanglima(G.boardPieces, mySide, G.walls);
  if (win){
    G.myPool[G.activePoolIdx].used = true;
    G.activePoolIdx = null;
    G.lockedPieceCell = null;
    checkAndReshufflePoolIfExhausted();
    renderBoard();
    send({type:'operationWin', side:mySide});
    endGame(mySide, 'Pemanah berada tepat 3 petak lurus dari Panglima lawan!');
    return;
  }
  const capturedArchers = findPincerCapturedArchers(G.boardPieces, mySide, G.walls);
  if (capturedArchers.length){
    capturedArchers.forEach(ac=>{
      log(`❌1${ac}`);
      delete G.boardPieces[ac];
    });
    send({type:'guardsEliminated', side:mySide, cells:capturedArchers});
  }
  const usedVal = G.myPool[G.activePoolIdx].value;
  G.myPool[G.activePoolIdx].used = true;
  G.activePoolIdx = null;
  G.lockedPieceCell = null;
  G.opMoveCount = 0;
  G.opLastPieceType = null;
  G.opLastDestCell = null;
  checkAndReshufflePoolIfExhausted();
  finishMyTurn(usedVal);
}

function revertOperation(mySide, reasonText){
  G.boardPieces = G.boardBeforeOperation;
  G.walls = G.wallsBeforeOperation || {};
  G.forcedShiftQueue = [];
  G.lockedPieceCell = null;
  G.opMoveCount = 0;
  G.opLastPieceType = null;
  G.opLastDestCell = null;
  G.illegalPoints[mySide] = (G.illegalPoints[mySide]||0) + 1;
  const pts = G.illegalPoints[mySide];
  playSfx('invalid');
  log(`⚠️${pts}${G.markasCell[mySide] || 'A1'}`);
  send({type:'illegalRevert', side:mySide, board:G.boardBeforeOperation, walls:G.wallsBeforeOperation, illegalPoints:pts, reason:reasonText});
  if (pts>=2){
    renderBoard();
    endGame(otherSide(mySide), `${sideLabel(mySide)} kena Poin Ilegal ke-2 — kalah otomatis.`);
    return;
  }
  G.remainingSteps = G.myPool[G.activePoolIdx].value;
  G.selectedCell = null;
  warnInline(reasonText + ' Ulangi operasi ('+pts+'/2).');
  renderAll();
}

function finishMyTurn(usedValue){
  advanceTurn(G.mySide, usedValue);
  send({type:'advanceTurn', side:G.mySide, value:usedValue});
}

function maybeTriggerBotBattleTurn(){
  if (G.mode==='bot' && G.phase==='battle' && G.activeSide===Bot.side){
    setTimeout(()=>safeBotCall(()=>Bot.takeBattleTurn()), 550);
  }
}

function safeBotCall(fn){
  try {
    fn();
  } catch (e) {
    console.error('[Bot error]', e);
    setTimeout(()=>safeBotCall(fn), 800);
  }
}

function advanceTurn(sideThatActed, usedValue){
  if (usedValue!==undefined && usedValue!==null){
    G.publicTrace[sideThatActed].push(usedValue);
    renderPublicTrace();
  }
  G.turnsLeft[sideThatActed] = Math.max(0, G.turnsLeft[sideThatActed]-1);
  G.activeSide = sideThatActed==='p1' ? 'p2' : 'p1';
  if (G.turnsLeft.p1<=0 && G.turnsLeft.p2<=0){
    startRoundWallPhase();
  } else {
    renderAll();
    maybeTriggerBotBattleTurn();
  }
}

function respawnFallenArchersForNewRound(){
  ['p1','p2'].forEach(side=>{
    const hasArcher = Object.values(G.boardPieces).some(p=>p.side===side && p.type==='PM');
    if (hasArcher) return;
    const candidates = [G.initialArcherCell[side]];
    const backRow = backRowOf(side);
    for (let c=1;c<=COLS;c++){
      const cell = cellId(backRow, c);
      if (!candidates.includes(cell)) candidates.push(cell);
    }
    const spawnCell = candidates.find(cell=> cell && !G.boardPieces[cell] && !G.walls[cell] && cell!==G.markasCell[side]);
    if (spawnCell){
      G.boardPieces[spawnCell] = { type:'PM', side };
      G.lastAnimatedCell = spawnCell;
      logShortMove('PM', 0, spawnCell);
    }
  });
}

function startRoundWallPhase(){
  if (G.gameEnded) return;
  if (G.round >= 3){
    endGame('draw', 'Kuota Ronde 3 habis tanpa pemenang.');
    return;
  }
  G.round = G.round + 1;
  respawnFallenArchersForNewRound();
  G.phase = 'roundWallMove';
  G.roundWallMoverSide = 'p1';
  G.selectedCell = null;
  G.lockedPieceCell = null;
  G.remainingSteps = 0;
  G.activePoolIdx = null;
  G.forcedShiftQueue = [];
  renderAll();
  if (G.mode === 'bot' && G.roundWallMoverSide === Bot.side){
    setTimeout(()=>safeBotCall(()=>Bot.takeRoundWallMove()), 500);
  }
}

function onCellClickRoundWallMove(cell){
  if (G.phase !== 'roundWallMove' || G.gameEnded) return;
  if (G.roundWallMoverSide !== G.mySide){
    warnInline(`Tunggu ${sideLabel(G.roundWallMoverSide)} memindahkan Benteng dulu.`);
    return;
  }
  const srcWallCell = findWallCellForSide(G.walls, G.mySide);
  if (!srcWallCell){
    advanceRoundWallMover();
    return;
  }
  if (cell === srcWallCell){
    flashInvalid(cell);
    warnInline('Wajib memindahkan Benteng ke petak lain.');
    playSfx('invalid');
    return;
  }
  if (G.boardPieces[cell] || G.walls[cell] || cell === G.markasCell.p1 || cell === G.markasCell.p2){
    flashInvalid(cell);
    warnInline('Petak tujuan harus kosong dan bukan Markas.');
    playSfx('invalid');
    return;
  }

  const wInfo = G.walls[srcWallCell];
  delete G.walls[srcWallCell];
  G.walls[cell] = wInfo;
  G.lastAnimatedCell = cell;
  recordMoveTrail(srcWallCell, cell);
  playSfx('wall');
  send({ type:'roundWallMove', side:G.mySide, src:srcWallCell, dest:cell });
  logShortMove('BN', 1, cell);
  advanceRoundWallMover();
}

function advanceRoundWallMover(){
  if (G.gameEnded) return;
  if (G.roundWallMoverSide === 'p1'){
    G.roundWallMoverSide = 'p2';
    renderAll();
    if (G.mode === 'bot' && G.roundWallMoverSide === Bot.side){
      setTimeout(()=>safeBotCall(()=>Bot.takeRoundWallMove()), 500);
    }
    return;
  }

  G.roundWallMoverSide = null;
  G.turnsLeft = { p1: TURNS_PER_ROUND, p2: TURNS_PER_ROUND };
  if (!G.myPool.length || G.myPool.every(s=>s.used)){
    applySharedCombo(G.comboCycle + 1);
  }
  G.activeSide = 'p1';
  G.phase = 'battle';
  renderAll();
  maybeTriggerBotBattleTurn();
}

function handleMessage(msg){
  switch(msg.type){
    case 'syncSeed':
      if (msg.seed){
        G.comboSeed = msg.seed;
        applySharedCombo(G.comboCycle || 0);
        if (G.phase === 'comboRoll') renderComboRollUI();
      }
      break;

    case 'readyStart':
      if (msg.seed && !G.isHost){
        G.comboSeed = msg.seed;
        applySharedCombo(0);
      }
      G.peerReadyStart = true;
      document.getElementById('cardReadyStatus').textContent = G.myReadyStart ? 'Kedua pemain siap!' : 'Lawan sudah siap, klik Mulai Bermain.';
      checkBothReadyStart();
      break;

    case 'place':
      if (msg.pieceType === 'BN'){
        G.walls[msg.cell] = { side: msg.side };
        G.lastAnimatedCell = msg.cell;
        G.trailCells = [msg.cell];
        G.lastMoveEdge = { from: null, to: msg.cell, path: [msg.cell] };
        playSfx('wall');
      } else {
        G.boardPieces[msg.cell] = { type: msg.pieceType, side: msg.side };
        G.lastAnimatedCell = msg.cell;
        playSfx('move');
      }
      G.placedExtraBySide[msg.side].push(msg.pieceType);
      G.placementIndex++;
      logShortMove(msg.pieceType, 0, msg.cell);
      if (G.placementIndex >= G.placementSeq.length) startBattlePhase();
      else renderPlacementControls();
      renderBoard();
      break;

    case 'roundWallMove': {
      const wInfo = G.walls[msg.src] || { side: msg.side };
      delete G.walls[msg.src];
      G.walls[msg.dest] = wInfo;
      G.lastAnimatedCell = msg.dest;
      recordMoveTrail(msg.src, msg.dest);
      playSfx('wall');
      logShortMove('BN', 1, msg.dest);
      renderBoard();
      advanceRoundWallMover();
      break;
    }

    case 'move': {
      G.boardPieces[msg.dest] = G.boardPieces[msg.src];
      G.lastAnimatedCell = msg.dest;
      delete G.boardPieces[msg.src];
      recordMoveTrail(msg.src, msg.dest);
      playSfx('move');
      const movedType = G.boardPieces[msg.dest].type;
      const dist = moveCostForPiece(movedType, msg.src, msg.dest);
      logShortMove(movedType, dist > 0 ? dist : 1, msg.dest);
      if (movedType==='PL' && msg.dest===G.markasCell[otherSide(msg.side)]){
        renderBoard();
        endGame(msg.side, 'Panglima berhasil menembus Markas lawan!');
        return;
      }
      renderBoard();
      break;
    }

    case 'forcedShift': {
      G.boardPieces[msg.dest] = G.boardPieces[msg.src];
      const shiftedPiece = G.boardPieces[msg.dest];
      delete G.boardPieces[msg.src];
      G.lastAnimatedCell = msg.dest;
      recordMoveTrail(msg.src, msg.dest);
      playSfx('shift');
      logShortMove(shiftedPiece.type, 1, msg.dest);
      renderBoard();
      break;
    }

    case 'operationWin':
      renderBoard();
      endGame(msg.side, 'Pemanah berada tepat 3 petak lurus dari Panglima lawan!');
      break;

    case 'guardsEliminated':
      msg.cells.forEach(cell=>{
        delete G.boardPieces[cell];
        log(`❌1${cell}`);
      });
      renderBoard();
      break;

    case 'illegalRevert':
      G.boardPieces = msg.board;
      if (msg.walls) G.walls = msg.walls;
      G.illegalPoints[msg.side] = msg.illegalPoints;
      playSfx('invalid');
      log(`⚠️${msg.illegalPoints}${G.markasCell[msg.side] || 'A1'}`);
      renderBoard();
      if (msg.illegalPoints>=2){
        endGame(otherSide(msg.side), `${sideLabel(msg.side)} kena Poin Ilegal ke-2 — kalah otomatis.`);
      }
      break;

    case 'advanceTurn':
      advanceTurn(msg.side, msg.value);
      break;

    case 'surrender':
      endGame(otherSide(msg.side), `${sideLabel(msg.side)} menyerah.`);
      break;
  }
}

function endGame(winnerSide, reasonText){
  if (G.gameEnded) return;
  G.gameEnded = true;
  G.phase = 'gameOver';
  if (winnerSide === G.mySide) playSfx('win');
  let title;
  if (winnerSide==='draw') title = 'SERI / REMIS';
  else title = (winnerSide===G.mySide) ? 'ANDA MENANG!' : 'ANDA KALAH';
  showOverlay(`
    <h2 style="margin-top:0;color:${winnerSide==='draw'?'var(--gold)':(winnerSide===G.mySide?'var(--green)':'var(--red)')}">${title}</h2>
    <p>${reasonText}</p>
    <button class="secondary" onclick="goHome()">Kembali ke Lobby</button>
  `);
}

function computeLegalTargets(){
  if (G.phase === 'roundWallMove' && G.roundWallMoverSide === G.mySide){
    const srcWallCell = findWallCellForSide(G.walls, G.mySide);
    const out = [];
    for (let r=0;r<ROWS.length;r++){
      for (let c=1;c<=COLS;c++){
        const id = cellId(r,c);
        if (id !== srcWallCell && !G.boardPieces[id] && !G.walls[id] && id !== G.markasCell.p1 && id !== G.markasCell.p2){
          out.push(id);
        }
      }
    }
    return out;
  }
  if (G.phase!=='battle') return [];
  if (G.forcedShiftQueue.length > 0){
    const cur = G.forcedShiftQueue[0];
    if (cur.piece.side === G.mySide){
      return forcedShiftTargetsForPiece(G.boardPieces, cur.cell, G.markasCell, G.walls);
    }
    return [];
  }
  const activeSrc = G.selectedCell || G.lockedPieceCell;
  if (!activeSrc || G.remainingSteps<=0) return [];
  return movesForPiece(G.boardPieces, G.mySide, activeSrc, G.remainingSteps, G.markasCell, activePoolValue(), G.walls).map(m=>m.dest);
}

function renderBoard(){
  const board = document.getElementById('board');
  board.innerHTML='';
  const legalTargets = new Set(computeLegalTargets());
  const rotate = isBoardRotatedForMe();

  const rowIndices = rotate
    ? Array.from({length: ROWS.length}, (_, i) => ROWS.length - 1 - i)
    : Array.from({length: ROWS.length}, (_, i) => i);
  const colIndices = rotate
    ? Array.from({length: COLS}, (_, i) => COLS - i)
    : Array.from({length: COLS}, (_, i) => i + 1);

  const wallSrcHighlight = (G.phase === 'roundWallMove' && G.roundWallMoverSide === G.mySide)
    ? findWallCellForSide(G.walls, G.mySide)
    : null;

  for (const r of rowIndices){
    for (const c of colIndices){
      const id = cellId(r,c);
      const div = document.createElement('div');
      div.className = 'cell zone-'+zoneOfRow(r);
      const tSide = tunnelSideForCell(r,c);
      if (tSide) div.classList.add('tunnel-'+tSide);
      if (G.markasCell.p1===id) div.classList.add('markas-p1');
      if (G.markasCell.p2===id) div.classList.add('markas-p2');
      div.id = 'cell-'+id;
      const coord = document.createElement('span'); coord.className='coord'; coord.textContent=id;
      div.appendChild(coord);

      const trailIdx = G.trailCells ? G.trailCells.indexOf(id) : -1;
      if (trailIdx !== -1){
        div.classList.add('trail-step');
        if (trailIdx === G.trailCells.length - 1){
          div.classList.add('trail-dest');
        }
        const badge = document.createElement('span');
        badge.className = 'trail-badge';
        badge.textContent = (G.lastMoveEdge && G.lastMoveEdge.from && trailIdx === G.trailCells.length - 1)
          ? `${G.lastMoveEdge.from}→${id}`
          : `${trailIdx + 1}`;
        div.appendChild(badge);
      }

      const wall = G.walls[id];
      const piece = G.boardPieces[id];
      const shouldPop = G.lastAnimatedCell === id;

      if (wall){
        const wSpan = document.createElement('span');
        wSpan.className = `token token-${wall.side||'p1'} kind-BN` + (shouldPop ? ' pop-in' : '');
        const ico = document.createElement('span'); ico.className='ico'; ico.innerHTML = pieceIcon('BN');
        const lbl = document.createElement('span'); lbl.className='lbl'; lbl.textContent = 'BN';
        wSpan.appendChild(ico); wSpan.appendChild(lbl);
        div.appendChild(wSpan);
      } else if (piece){
        const span = document.createElement('span');
        span.className = `token token-${piece.side} kind-${piece.type}` + (shouldPop ? ' pop-in' : '');
        const ico = document.createElement('span'); ico.className='ico'; ico.innerHTML = pieceIcon(piece.type);
        const lbl = document.createElement('span'); lbl.className='lbl'; lbl.textContent = piece.type;
        span.appendChild(ico); span.appendChild(lbl);
        div.appendChild(span);
      }

      if (G.selectedCell===id || wallSrcHighlight===id) div.classList.add('selected');
      if (legalTargets.has(id)) div.classList.add('legal-target');

      const isForcedMine = G.forcedShiftQueue.length > 0 && G.forcedShiftQueue[0].piece.side === G.mySide;
      const isRoundWallMine = G.phase === 'roundWallMove' && G.roundWallMoverSide === G.mySide;
      const clickable = (G.phase==='setupPlacement' && currentPlacementSide()===G.mySide) ||
                         (G.phase==='battle' && (isForcedMine || G.activeSide===G.mySide)) ||
                         isRoundWallMine;
      if (clickable){
        div.classList.add('clickable');
        div.onclick = () => {
          if (G.phase==='setupPlacement') onCellClickPlacement(id);
          else if (G.phase==='battle') onCellClickBattle(id);
          else if (G.phase==='roundWallMove') onCellClickRoundWallMove(id);
        };
      }
      board.appendChild(div);
    }
  }
  G.lastAnimatedCell = null;
}
