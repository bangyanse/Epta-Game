'use strict';
/* =========================================================================
   EPTA — KODE RAJA — PvP networking (PeerJS, P2P, no server) + UI wiring
   ========================================================================= */

const G = {
  peer:null, conn:null,
  mode:'pvp',
  isHost:false, mySide:null,
  phase:'lobby',
  boardPieces:{},
  walls:{},
  placedTypesBySide:{p1:[], p2:[]},
  guardOrderBySide:{p1:null, p2:null},
  placementSeq: Array.from({length:10}, (_,i)=> i%2===0 ? 'p1':'p2'),
  placementIndex:0,
  armedPlaceType:null,
  markasCell:{p1:null, p2:null},
  initialArcherCell:{p1:null, p2:null},
  round:1,
  turnsLeft:{p1:7, p2:7},
  activeSide:'p1',
  illegalPoints:{p1:0, p2:0},
  sharedAtasVal:6, sharedBawahVal:6,
  comboSeed:null,
  comboCycle:0,
  myPickedValue:6,
  myReadyValue:false, peerReadyValue:false,
  myTopSplit:null, myBottomSplit:null,
  myReadySplit:false, peerReadySplit:false,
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
  wallActionMode:null,
  selectedWallSrc:null,
  reviveMode:false,
  forcedShiftQueue:[],
  roundReadyMe:false, roundReadyPeer:false,
  pendingTopChoice:null, pendingBottomChoice:null,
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
        case 'select':
          tone(520, 0.055, 'triangle', 0.05);
          break;
        case 'move':
          tone(290, 0.09, 'sine', 0.08, 0, 420);
          break;
        case 'revive':
          tone(440, 0.11, 'triangle', 0.07, 0);
          tone(660, 0.14, 'triangle', 0.07, 0.08);
          break;
        case 'wall':
          tone(190, 0.11, 'square', 0.045, 0, 125);
          break;
        case 'shift':
          tone(360, 0.08, 'sawtooth', 0.045, 0, 250);
          break;
        case 'invalid':
          tone(175, 0.13, 'sawtooth', 0.055, 0, 130);
          break;
        case 'win':
          tone(523.25, 0.14, 'triangle', 0.08, 0);
          tone(659.25, 0.14, 'triangle', 0.08, 0.1);
          tone(783.99, 0.24, 'triangle', 0.09, 0.2);
          break;
      }
    }
  };
})();

function playSfx(kind){
  SFX.play(kind);
}

function recordMoveTrail(src, dest){
  const path = (typeof getPathCells === 'function') ? getPathCells(src, dest) : [dest];
  G.trailCells = path;
  G.lastMoveEdge = { from: src, to: dest, path };
}

function ensureComboSeed(){
  if (!G.comboSeed){
    G.comboSeed = `epta-6-6-${Date.now()}-${Math.floor(Math.random()*1e6)}`;
  }
  return G.comboSeed;
}

function applySharedCombo(cycleIdx=0){
  G.comboCycle = cycleIdx;
  const seed = ensureComboSeed();
  const vals = generateSharedComboValues(seed, cycleIdx);
  G.myPool = vals.map(v=>({value:v, used:false}));
  if (G.mode === 'bot' && typeof Bot !== 'undefined'){
    Bot.comboCycle = cycleIdx;
    Bot.pool = vals.map(v=>({value:v, used:false}));
  }
  return vals;
}

function renderPublicTrace(){
  const el = document.getElementById('tracePanel');
  el.innerHTML =
    `<div><b style="color:var(--red);">[Merah]</b> ${G.publicTrace.p1.join(', ')}</div>` +
    `<div><b style="color:var(--blue);">[Biru]</b> ${G.publicTrace.p2.join(', ')}</div>`;
}
function log(text){
  const el = document.getElementById('logPanel');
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
  const label = sideLabel(G.mySide);
  document.getElementById('statusBar').textContent =
    `Kamu: ${label} · Ronde ${G.round} · Domino 6|6 (Kombinasi #${G.comboCycle+1}) · `+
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
  const iceServers = [...DEDICATED_ICE_SERVERS, ...FALLBACK_ICE_SERVERS];
  return { debug: 2, config: { iceServers } };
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
      warnBox.innerHTML = `⚠️ ${label} tidak kunjung berhasil dalam ${ms/1000} detik.<br>
        Lihat baris "Diagnostik teknis" di bawah ini:<br>
        • Kalau <b>jenis kandidat</b> cuma "host" saja (tidak ada srflx/relay) → jaringan salah satu pihak memblokir WebRTC total.<br>
        • Kalau ada "srflx"/"relay" tapi status ICE tetap "checking" atau "failed" → NAT kedua pihak sama-sama ketat, butuh server TURN yang lebih andal.<br>
        Coba: refresh dan ulangi, atau pindah salah satu ke jaringan lain.`;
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
    document.getElementById('connStatus').textContent = 'Teman terhubung! Mengacak kombinasi 6 & 6...';
    attachIceDiagnostics(c);
    c.on('open', () => {
      c.send({ type: 'syncSeed', seed: G.comboSeed });
      startCardSelectPhase();
    });
  });
  G.peer.on('error', e => {
    if (e.type === 'unavailable-id'){
      errBox.style.display = 'block';
      errBox.textContent = `Kode room "${customCode}" sudah dipakai orang lain. Coba kode lain, atau kosongkan untuk kode acak.`;
      return;
    }
    const el = document.getElementById('connStatus');
    el.style.display='block';
    el.textContent = 'Gagal membuat room: '+e.type+'. Coba refresh halaman dan ulangi.';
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
    el.textContent = 'Gagal terhubung: '+e.type+'. Cek lagi kode room-nya, atau minta temanmu buat room baru.';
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
    document.getElementById('connStatus').textContent = 'Terhubung! Menyiapkan kombinasi 6 & 6...';
    if (G.isHost) G.conn.send({ type: 'syncSeed', seed: G.comboSeed });
    startCardSelectPhase();
  });
  G.conn.on('data', handleMessage);
  G.conn.on('close', () => { banner('Koneksi dengan lawan terputus.'); });
  G.conn.on('error', e => {
    const el = document.getElementById('connStatus');
    el.style.display='block';
    el.textContent = 'Kesalahan koneksi: '+(e.type||e.message||e)+'. Coba refresh dan ulangi.';
  });
}

function startCardSelectPhase(){
  if (G.phase !== 'lobby') return;
  G.sharedAtasVal = 6;
  G.sharedBawahVal = 6;
  G.phase = 'comboRoll';
  document.getElementById('lobby').style.display = 'none';
  document.getElementById('cardSelectArea').style.display = 'block';
  renderComboRollUI();
}

function renderComboRollUI(){
  const vals = applySharedCombo(0);
  const topDiv = document.getElementById('topSelectUI');
  topDiv.innerHTML =
    `<b>Kartu Domino: 6 &amp; 6</b><br>` +
    `<small class="hint">Kedua pemain memakai nilai <b>6</b> dan <b>6</b> dengan kombinasi acak yang <b>sama</b>.</small>` +
    `<div class="split-options"><div class="split-opt chosen">Kombinasi Awal (Sama): [ ${vals.join(', ')} ]</div></div>`;

  document.getElementById('bottomSelectUI').innerHTML =
    `<small class="hint">Setelah semua kombinasi habis, kombinasi akan diacak ulang otomatis.</small>`;

  const btn = document.getElementById('btnLockCard');
  btn.textContent = 'Mulai Bermain';
  btn.disabled = false;
  btn.onclick = () => {
    playSfx('select');
    G.myReadyValue = true;
    G.myReadySplit = true;
    btn.disabled = true;
    document.getElementById('cardReadyStatus').textContent = 'Siap! Menunggu lawan memulai...';
    send({ type: 'readyStart', side: G.mySide, seed: G.comboSeed });
    if (G.mode === 'bot'){
      G.peerReadyValue = true;
      G.peerReadySplit = true;
    }
    checkBothReadyStart();
  };
}

function checkBothReadyStart(){
  if (G.myReadyValue && G.peerReadyValue && G.myReadySplit && G.peerReadySplit){
    document.getElementById('cardSelectArea').style.display = 'none';
    startPlacementPhase();
  }
}

function checkBothValueReady(){ checkBothReadyStart(); }
function checkBothSplitReady(){ checkBothReadyStart(); }

// ---------------------------------------------------------------- PLACEMENT PHASE
function startPlacementPhase(){
  G.phase = 'setupPlacement';
  if (!G.myPool.length) applySharedCombo(0);
  document.getElementById('gameArea').style.display = 'flex';
  renderBoard();
  renderPlacementControls();
  log(`${pieceSymbol('PL')}0START`);
}

function currentPlacementSide(){ return G.placementSeq[G.placementIndex]; }

const PLACEMENT_ORDER = ['MARKAS','PL','PM','PG','PJ'];
function placementStepKind(side){
  return PLACEMENT_ORDER[G.placedTypesBySide[side].length];
}

function renderPlacementControls(){
  statusBar();
  const side = currentPlacementSide();
  const mine = side === G.mySide;
  const kind = placementStepKind(side);
  const stepLabel = {
    MARKAS:'menandai petak Markas',
    PL:'menempatkan Panglima',
    PM:'menempatkan Pemanah',
    PG:'menempatkan Penjaga',
    PJ:'menempatkan Prajurit',
  }[kind];
  banner(mine ? `Giliran Anda ${stepLabel}.` : `Menunggu ${sideLabel(side)} ${stepLabel}...`);
  const box = document.getElementById('phaseControls');
  box.innerHTML='';
  document.getElementById('phaseTitle').textContent = 'Persiapan Awal — Penempatan 4 Bidak & Markas';
  if (G.mode==='bot' && side===Bot.side && G.phase==='setupPlacement'){
    setTimeout(()=>safeBotCall(()=>Bot.takePlacementTurn()), 450);
  }
  if (!mine) return;

  if (kind==='MARKAS'){
    const p = document.createElement('div');
    p.innerHTML = '<small class="hint">Klik petak KOSONG di baris ujung Anda sendiri untuk jadi Markas.</small>';
    box.appendChild(p);
    return;
  }

  G.armedPlaceType = kind;
  const desc = kind==='PG'
    ? 'Klik petak kosong di zona Anda untuk menempatkan Penjaga (gerak diagonal; menjaga H/V sekitar; berhenti di dekat musuh memaksa musuh geser 1 petak).'
    : (kind==='PM'
      ? 'Klik petak kosong di baris ujung Anda untuk menempatkan Pemanah (gerak 8 arah 1 petak = 1 poin; tembak lurus H/V tepat 3 petak membunuh Panglima lawan).'
      : (kind==='PJ'
        ? 'Klik petak kosong di zona Anda untuk menempatkan Prajurit (gerak 8 arah; apit Pemanah lawan 2 sisi termasuk tepi map; maks 1 Benteng/pemain).'
        : `Klik petak kosong di zona Anda untuk menempatkan ${pieceName(kind)}.`));
  const p = document.createElement('div');
  p.innerHTML = `<small class="hint">${desc}</small>`;
  box.appendChild(p);
}

function onCellClickPlacement(cell){
  const side = currentPlacementSide();
  if (side !== G.mySide) return;
  const kind = placementStepKind(side);
  const totalSteps = G.placementSeq.length;

  if (kind==='MARKAS'){
    const r = rOf(cell);
    if (r !== backRowOf(G.mySide)){ flashInvalid(cell); warnInline('Markas wajib di baris ujung sendiri.'); playSfx('invalid'); return; }
    if (G.boardPieces[cell]){ flashInvalid(cell); warnInline('Petak sudah terisi bidak.'); playSfx('invalid'); return; }
    G.markasCell[G.mySide] = cell;
    G.placedTypesBySide[G.mySide].push('MARKAS');
    G.placementIndex++;
    playSfx('select');
    send({type:'markMarkas', side:G.mySide, cell});
    log(`🏰0${cell}`);
    renderBoard();
    if (G.placementIndex >= totalSteps) startBattlePhase(); else renderPlacementControls();
    return;
  }

  const type = kind;
  const r = rOf(cell);
  const zone = zoneOfRow(r);
  const isBackRow = r===backRowOf(G.mySide);
  if (zone !== G.mySide){ flashInvalid(cell); warnInline('Hanya boleh menempatkan di zona pertahanan sendiri.'); playSfx('invalid'); return; }
  if (G.boardPieces[cell]){ flashInvalid(cell); warnInline('Petak sudah terisi.'); playSfx('invalid'); return; }
  if (cell === G.markasCell[G.mySide]){ flashInvalid(cell); warnInline('Petak itu sudah menjadi Markas Anda.'); playSfx('invalid'); return; }
  if ((type==='PL' || type==='PM') && !isBackRow){
    flashInvalid(cell); warnInline(`${pieceName(type)} wajib di baris paling ujung.`); playSfx('invalid'); return;
  }
  if (type==='PG' || type==='PJ'){
    const testBoard = {...G.boardPieces, [cell]: {type, side:G.mySide}};
    if (wouldSealOwnPanglima(testBoard, G.mySide, G.walls)){
      flashInvalid(cell);
      warnInline('Dilarang: menutup total semua garis ke Panglima sendiri.');
      playSfx('invalid');
      return;
    }
  }

  G.boardPieces[cell] = { type, side: G.mySide };
  G.lastAnimatedCell = cell;
  if (type==='PM') G.initialArcherCell[G.mySide] = cell;
  G.placedTypesBySide[G.mySide].push(type);
  G.armedPlaceType = null;
  G.placementIndex++;
  playSfx('move');
  send({type:'place', side:G.mySide, pieceType:type, cell});
  logShortMove(type, 0, cell);
  renderBoard();
  if (G.placementIndex >= totalSteps){
    startBattlePhase();
  } else {
    renderPlacementControls();
  }
}

// ---------------------------------------------------------------- BATTLE PHASE
function startBattlePhase(){
  G.phase='battle';
  G.activeSide='p1';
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
  G.reviveMode = false;
  G.wallActionMode = null;
  G.selectedWallSrc = null;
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

function hasOwnSoldierOnBoard(side){
  return Object.values(G.boardPieces).some(p=>p && p.side===side && p.type==='PJ');
}

function hasOwnArcherOnBoard(side){
  return Object.values(G.boardPieces).some(p=>p && p.side===side && p.type==='PM');
}

function getReviveSpotsForMyPanglima(){
  return availableArcherReviveCellsNearPanglima(G.boardPieces, G.mySide, G.markasCell, G.walls);
}

function toggleReviveMode(){
  if (G.activeSide !== G.mySide || G.activePoolIdx === null) return;
  if (G.lockedPieceCell){
    warnInline('Tidak bisa revive setelah bidak mulai melangkah di operasi ini.');
    playSfx('invalid');
    return;
  }
  if (hasOwnArcherOnBoard(G.mySide)){
    warnInline('Pemanah Anda masih hidup di papan.');
    playSfx('invalid');
    return;
  }
  const spots = getReviveSpotsForMyPanglima();
  if (!spots.length){
    warnInline('Tidak ada petak kosong di samping Panglima Anda untuk revive Pemanah.');
    playSfx('invalid');
    return;
  }
  G.reviveMode = !G.reviveMode;
  G.wallActionMode = null;
  G.selectedWallSrc = null;
  G.selectedCell = null;
  playSfx('select');
  renderAll();
}

function completeArcherReviveAt(cell){
  const spots = getReviveSpotsForMyPanglima();
  if (!spots.includes(cell)){
    flashInvalid(cell);
    warnInline('Revive Pemanah harus di petak kosong tepat di samping Panglima sendiri.');
    playSfx('invalid');
    return;
  }
  const usedVal = activePoolValue();
  G.boardPieces[cell] = { type:'PM', side:G.mySide };
  G.lastAnimatedCell = cell;
  G.trailCells = [cell];
  G.lastMoveEdge = { from: null, to: cell, path: [cell] };
  G.reviveMode = false;
  G.remainingSteps = 0;
  G.selectedCell = null;
  G.lockedPieceCell = null;
  playSfx('revive');
  send({ type:'archerRevive', side:G.mySide, cell });
  logShortMove('PM', usedVal, cell);
  finalizeOperationIfDone(G.mySide);
}

function setWallMode(mode){
  G.reviveMode = false;
  G.wallActionMode = (G.wallActionMode === mode) ? null : mode;
  G.selectedWallSrc = null;
  if (G.wallActionMode) G.selectedCell = null;
  else if (G.lockedPieceCell) G.selectedCell = G.lockedPieceCell;
  playSfx('select');
  renderAll();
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
    banner(`Menunggu giliran ${G.activeSide==='p1'?'Merah':'Biru'}...`);
    box.innerHTML = '<small class="hint">Bukan giliran Anda.</small>';
    return;
  }
  if (G.remainingSteps>0){
    const val = activePoolValue();
    const modeNote = G.reviveMode
      ? ' [Revive PM]'
      : (G.wallActionMode==='placeWall'
        ? ' [Taruh BN -1]'
        : (G.wallActionMode==='moveWallSrc' || G.wallActionMode==='moveWallDest'
          ? ' [Pindah BN -1]'
          : (G.wallActionMode==='removeWall' ? ' [Hapus BN 0]' : '')));
    banner(`Jatah Gerak ${val} · Sisa ${G.remainingSteps}${modeNote}`);

    if (!hasOwnArcherOnBoard(G.mySide) && !G.lockedPieceCell){
      const spots = getReviveSpotsForMyPanglima();
      const bRevive = document.createElement('button');
      bRevive.type = 'button';
      bRevive.className = 'secondary' + (G.reviveMode ? ' active' : '');
      bRevive.style.marginTop = '8px';
      bRevive.textContent = G.reviveMode
        ? 'Batal Revive'
        : `Revive Pemanah (Pakai ${val} → Ganti Giliran)`;
      bRevive.disabled = spots.length === 0;
      bRevive.onclick = () => toggleReviveMode();
      box.appendChild(bRevive);
    }

    if (hasOwnSoldierOnBoard(G.mySide)){
      const myWallCount = countWallsForSide(G.walls, G.mySide);
      const row = document.createElement('div');
      row.className = 'row';
      row.style.marginTop = '8px';

      const bPlace = document.createElement('button');
      bPlace.type = 'button';
      bPlace.className = 'secondary' + (G.wallActionMode==='placeWall'?' active':'');
      bPlace.textContent = `Taruh BN (${myWallCount}/1)`;
      bPlace.disabled = G.remainingSteps < 1 || myWallCount >= 1;
      bPlace.onclick = () => setWallMode('placeWall');

      const bMove = document.createElement('button');
      bMove.type = 'button';
      bMove.className = 'secondary' + ((G.wallActionMode==='moveWallSrc'||G.wallActionMode==='moveWallDest')?' active':'');
      bMove.textContent = 'Pindah BN';
      bMove.disabled = G.remainingSteps < 1 || myWallCount < 1;
      bMove.onclick = () => setWallMode('moveWallSrc');

      const bDel = document.createElement('button');
      bDel.type = 'button';
      bDel.className = 'secondary' + (G.wallActionMode==='removeWall'?' active':'');
      bDel.textContent = 'Hapus BN';
      bDel.disabled = myWallCount < 1;
      bDel.onclick = () => setWallMode('removeWall');

      row.appendChild(bPlace);
      row.appendChild(bMove);
      row.appendChild(bDel);
      box.appendChild(row);
    }

    const bDone = document.createElement('button');
    bDone.type = 'button';
    bDone.className = 'secondary';
    bDone.style.marginTop = '8px';
    bDone.textContent = 'Selesai Operasi';
    bDone.onclick = () => {
      G.remainingSteps = 0;
      G.selectedCell = null;
      G.lockedPieceCell = null;
      G.reviveMode = false;
      G.wallActionMode = null;
      G.selectedWallSrc = null;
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

function onCellClickWallAction(cell){
  if (G.wallActionMode === 'placeWall'){
    if (countWallsForSide(G.walls, G.mySide) >= 1){
      flashInvalid(cell);
      warnInline('Maksimal 1 Benteng per pemain.');
      playSfx('invalid');
      return;
    }
    if (G.remainingSteps < 1){ warnInline('Butuh minimal 1 poin gerak.'); playSfx('invalid'); return; }
    if (G.boardPieces[cell] || G.walls[cell]){ flashInvalid(cell); warnInline('Petak harus kosong.'); playSfx('invalid'); return; }
    if (G.markasCell[G.mySide] === cell){ flashInvalid(cell); warnInline('Tidak boleh di Markas sendiri.'); playSfx('invalid'); return; }
    G.walls[cell] = { side: G.mySide };
    G.lastAnimatedCell = cell;
    G.trailCells = [cell];
    G.lastMoveEdge = { from: null, to: cell, path: [cell] };
    G.remainingSteps -= 1;
    G.wallActionMode = null;
    if (G.remainingSteps > 0 && G.lockedPieceCell) G.selectedCell = G.lockedPieceCell;
    playSfx('wall');
    send({ type:'wallPlace', side:G.mySide, cell });
    logShortMove('BN', 1, cell);
    if (G.remainingSteps === 0) finalizeOperationIfDone(G.mySide);
    else renderAll();
    return;
  }

  if (G.wallActionMode === 'moveWallSrc'){
    if (G.remainingSteps < 1){ warnInline('Butuh minimal 1 poin gerak.'); playSfx('invalid'); return; }
    if (!G.walls[cell]){ flashInvalid(cell); warnInline('Pilih petak Benteng.'); playSfx('invalid'); return; }
    G.selectedWallSrc = cell;
    G.wallActionMode = 'moveWallDest';
    playSfx('select');
    renderAll();
    return;
  }

  if (G.wallActionMode === 'moveWallDest'){
    if (cell === G.selectedWallSrc){ G.wallActionMode = 'moveWallSrc'; G.selectedWallSrc = null; playSfx('select'); renderAll(); return; }
    if (G.boardPieces[cell] || G.walls[cell]){ flashInvalid(cell); warnInline('Petak tujuan harus kosong.'); playSfx('invalid'); return; }
    if (G.markasCell[G.mySide] === cell){ flashInvalid(cell); warnInline('Tidak boleh di Markas sendiri.'); playSfx('invalid'); return; }
    const wInfo = G.walls[G.selectedWallSrc];
    const from = G.selectedWallSrc;
    delete G.walls[from];
    G.walls[cell] = wInfo;
    G.lastAnimatedCell = cell;
    recordMoveTrail(from, cell);
    G.selectedWallSrc = null;
    G.wallActionMode = null;
    G.remainingSteps -= 1;
    if (G.remainingSteps > 0 && G.lockedPieceCell) G.selectedCell = G.lockedPieceCell;
    playSfx('wall');
    send({ type:'wallMove', side:G.mySide, src:from, dest:cell });
    logShortMove('BN', 1, cell);
    if (G.remainingSteps === 0) finalizeOperationIfDone(G.mySide);
    else renderAll();
    return;
  }

  if (G.wallActionMode === 'removeWall'){
    if (!G.walls[cell]){ flashInvalid(cell); warnInline('Pilih petak Benteng.'); playSfx('invalid'); return; }
    delete G.walls[cell];
    G.trailCells = [cell];
    G.lastMoveEdge = { from: null, to: cell, path: [cell] };
    G.wallActionMode = null;
    if (G.remainingSteps > 0 && G.lockedPieceCell) G.selectedCell = G.lockedPieceCell;
    playSfx('wall');
    send({ type:'wallRemove', side:G.mySide, cell });
    logShortMove('BN', 0, cell);
    renderAll();
  }
}

function onCellClickBattle(cell){
  if (G.forcedShiftQueue.length > 0){
    onCellClickForcedShift(cell);
    return;
  }
  if (G.activeSide !== G.mySide) return;
  if (G.remainingSteps<=0) return;

  if (G.reviveMode){
    completeArcherReviveAt(cell);
    return;
  }

  if (G.wallActionMode){
    onCellClickWallAction(cell);
    return;
  }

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
  const sealMK = wouldSealOwnMarkas(G.boardPieces, mySide, G.markasCell[mySide], G.walls);
  if (selfBlunder || sealPL || sealMK){
    const reason = selfBlunder
      ? 'Panglima berada tepat 3 petak lurus dari Pemanah lawan.'
      : (sealPL ? 'Menutup total akses Panglima sendiri.' : 'Menutup total akses Markas sendiri.');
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
  G.reviveMode = false;
  G.wallActionMode = null;
  G.selectedWallSrc = null;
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
  G.reviveMode = false;
  G.wallActionMode = null;
  G.selectedWallSrc = null;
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
    startRoundTransition();
  } else {
    renderAll();
    maybeTriggerBotBattleTurn();
  }
}

function respawnFallenArchersForNewRound(){
  ['p1','p2'].forEach(side=>{
    const hasArcher = Object.values(G.boardPieces).some(p=>p.side===side && p.type==='PM');
    if (hasArcher) return;
    const backRow = backRowOf(side);
    const candidates = [];
    if (G.initialArcherCell[side]) candidates.push(G.initialArcherCell[side]);
    for (let c=1;c<=COLS;c++){
      const cell = cellId(backRow, c);
      if (!candidates.includes(cell)) candidates.push(cell);
    }
    const spawnCell = candidates.find(cell=> !G.boardPieces[cell] && !G.walls[cell] && cell!==G.markasCell[side]);
    if (spawnCell){
      G.boardPieces[spawnCell] = { type:'PM', side };
      G.lastAnimatedCell = spawnCell;
      logShortMove('PM', 0, spawnCell);
    }
  });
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
      G.peerReadyValue = true;
      G.peerReadySplit = true;
      document.getElementById('cardReadyStatus').textContent = G.myReadyValue ? 'Kedua pemain siap!' : 'Lawan sudah siap, klik Mulai Bermain.';
      checkBothReadyStart();
      break;

    case 'valueReady':
      G.peerReadyValue = true;
      checkBothValueReady();
      break;

    case 'splitReady':
      G.peerReadySplit = true;
      checkBothSplitReady();
      break;

    case 'place':
      G.boardPieces[msg.cell] = { type: msg.pieceType, side: msg.side };
      G.lastAnimatedCell = msg.cell;
      if (msg.pieceType==='PM') G.initialArcherCell[msg.side] = msg.cell;
      if ((msg.pieceType==='PH' || msg.pieceType==='PV' || msg.pieceType==='PG') && !G.guardOrderBySide[msg.side]){
        G.guardOrderBySide[msg.side] = msg.pieceType;
      }
      G.placedTypesBySide[msg.side].push(msg.pieceType);
      G.placementIndex++;
      playSfx('move');
      logShortMove(msg.pieceType, 0, msg.cell);
      if (G.placementIndex >= G.placementSeq.length) startBattlePhase();
      else renderPlacementControls();
      renderBoard();
      break;

    case 'markMarkas':
      G.markasCell[msg.side] = msg.cell;
      G.placedTypesBySide[msg.side].push('MARKAS');
      G.placementIndex++;
      log(`🏰0${msg.cell}`);
      if (G.placementIndex >= G.placementSeq.length) startBattlePhase();
      else renderPlacementControls();
      renderBoard();
      break;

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

    case 'archerRevive':
      G.boardPieces[msg.cell] = { type:'PM', side:msg.side };
      G.lastAnimatedCell = msg.cell;
      G.trailCells = [msg.cell];
      G.lastMoveEdge = { from: null, to: msg.cell, path: [msg.cell] };
      playSfx('revive');
      logShortMove('PM', 1, msg.cell);
      renderBoard();
      break;

    case 'wallPlace':
      G.walls[msg.cell] = { side: msg.side };
      G.lastAnimatedCell = msg.cell;
      G.trailCells = [msg.cell];
      G.lastMoveEdge = { from: null, to: msg.cell, path: [msg.cell] };
      playSfx('wall');
      logShortMove('BN', 1, msg.cell);
      renderBoard();
      break;

    case 'wallMove':
      G.walls[msg.dest] = G.walls[msg.src] || { side: msg.side };
      delete G.walls[msg.src];
      G.lastAnimatedCell = msg.dest;
      recordMoveTrail(msg.src, msg.dest);
      playSfx('wall');
      logShortMove('BN', 1, msg.dest);
      renderBoard();
      break;

    case 'wallRemove':
      delete G.walls[msg.cell];
      G.trailCells = [msg.cell];
      playSfx('wall');
      logShortMove('BN', 0, msg.cell);
      renderBoard();
      break;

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

    case 'roundReady':
      G.roundReadyPeer = true;
      checkBothRoundReady();
      break;

    case 'gameOverAck':
      break;
  }
}

function startRoundTransition(){
  G.phase = 'roundTransition';
  G.roundReadyMe = false; G.roundReadyPeer = false;
  document.getElementById('phaseTitle').textContent = 'Transisi Ronde';
  const box = document.getElementById('phaseControls');
  let readyLabel;
  if (G.round === 1){
    banner('Ronde 1 selesai! Lanjut Ronde 2.');
    readyLabel = 'Siap Lanjut Ronde 2';
  } else if (G.round === 2){
    banner('Ronde 2 selesai! Lanjut Ronde 3 (Sudden Death).');
    readyLabel = 'Siap Lanjut Ronde 3';
  } else {
    endGame('draw', 'Kuota Ronde 3 habis tanpa pemenang.');
    return;
  }
  box.innerHTML = `<button id="btnRoundReady">${readyLabel}</button>`;
  document.getElementById('btnRoundReady').onclick = () => {
    G.roundReadyMe = true;
    document.getElementById('btnRoundReady').disabled = true;
    send({type:'roundReady'});
    checkBothRoundReady();
  };
  if (G.mode==='bot'){
    setTimeout(()=>safeBotCall(()=>Bot.handleRoundTransition()), 400);
  }
}

function checkBothRoundReady(){
  if (G.roundReadyMe && G.roundReadyPeer){
    if (G.round===1){
      G.round = 2;
    } else if (G.round===2){
      G.round = 3;
    }
    respawnFallenArchersForNewRound();
    G.turnsLeft = {p1:7, p2:7};
    if (!G.myPool.length || G.myPool.every(s=>s.used)){
      applySharedCombo(G.comboCycle + 1);
    }
    G.activeSide = 'p1';
    G.phase = 'battle';
    G.remainingSteps = 0; G.activePoolIdx = null; G.selectedCell = null; G.lockedPieceCell = null;
    G.reviveMode = false; G.wallActionMode = null; G.selectedWallSrc = null; G.forcedShiftQueue = [];
    renderAll();
    maybeTriggerBotBattleTurn();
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
    <button class="secondary" onclick="location.reload()">Main Lagi (Reload)</button>
  `);
}

function computeLegalTargets(){
  if (G.phase!=='battle') return [];
  if (G.forcedShiftQueue.length > 0){
    const cur = G.forcedShiftQueue[0];
    if (cur.piece.side === G.mySide){
      return forcedShiftTargetsForPiece(G.boardPieces, cur.cell, G.markasCell, G.walls);
    }
    return [];
  }
  if (G.reviveMode){
    return getReviveSpotsForMyPanglima();
  }
  const activeSrc = G.selectedCell || G.lockedPieceCell;
  if (!activeSrc || G.remainingSteps<=0 || G.wallActionMode) return [];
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

  for (const r of rowIndices){
    for (const c of colIndices){
      const id = cellId(r,c);
      const div = document.createElement('div');
      div.className = 'cell zone-'+zoneOfRow(r);
      const tSide = tunnelSideForCell(r,c);
      if (tSide) div.classList.add('tunnel-'+tSide);
      if (G.markasCell.p1===id) div.classList.add('markas-p1');
      if (G.markasCell.p2===id) div.classList.add('markas-p2');
      if (SAFE_CELLS.has(id)) div.classList.add('safe-cell');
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

      if (G.selectedCell===id || G.selectedWallSrc===id) div.classList.add('selected');
      if (legalTargets.has(id)) div.classList.add('legal-target');

      const isForcedMine = G.forcedShiftQueue.length > 0 && G.forcedShiftQueue[0].piece.side === G.mySide;
      const clickable = (G.phase==='setupPlacement' && currentPlacementSide()===G.mySide) ||
                         (G.phase==='battle' && (isForcedMine || G.activeSide===G.mySide));
      if (clickable){
        div.classList.add('clickable');
        div.onclick = () => {
          if (G.phase==='setupPlacement') onCellClickPlacement(id);
          else if (G.phase==='battle') onCellClickBattle(id);
        };
      }
      board.appendChild(div);
    }
  }
  G.lastAnimatedCell = null;
}
