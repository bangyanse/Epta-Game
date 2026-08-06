'use strict';
/* =========================================================================
   EPTA — KODE RAJA — PvP networking (PeerJS, P2P, no server) + UI wiring
   ========================================================================= */

const G = {
  peer:null, conn:null,
  mode:'pvp',                          // 'pvp' or 'bot'
  isHost:false, mySide:null,          // 'p1' (Merah, guest) or 'p2' (Biru, host)
  phase:'lobby',
  boardPieces:{},
  // Urutan penempatan: 6 bidak (PIECE_TYPES) + 1 Markas per sisi = 7 aksi/sisi,
  // gantian Merah-Biru selalu (7x2 = 14 aksi total).
  placedTypesBySide:{p1:[], p2:[]},
  placementSeq: Array.from({length:14}, (_,i)=> i%2===0 ? 'p1':'p2'),
  placementIndex:0,
  armedPlaceType:null,
  markasCell:{p1:null, p2:null},
  round:1,
  turnsLeft:{p1:7, p2:7},
  activeSide:'p1',
  illegalPoints:{p1:0, p2:0},
  // Nilai Sisi Atas/Bawah publik (Merah pilih Atas, Biru pilih Bawah, bareng & buta,
  // terbuka begitu keduanya kunci). Kombinasi/split spesifik tetap PRIVAT per pemain,
  // dipilih di fase kedua (splitSelect) setelah nilai kebuka.
  sharedAtasVal:null, sharedBawahVal:null,
  myPickedValue:null,
  myReadyValue:false, peerReadyValue:false,
  myTopSplit:null, myBottomSplit:null,
  myReadySplit:false, peerReadySplit:false,
  myPool:[],
  publicTrace:{p1:[], p2:[]},
  selectedCell:null,
  remainingSteps:0,
  activePoolIdx:null,
  boardBeforeOperation:null,
  roundReadyMe:false, roundReadyPeer:false,
  pendingTopChoice:null, pendingBottomChoice:null,
  gameEnded:false,
};
function otherSide(s){ return s==='p1' ? 'p2' : 'p1'; }
function sideLabel(s){ return s==='p1' ? 'Merah' : 'Biru'; }
if (typeof window !== 'undefined') window.G = G;

// ---------------------------------------------------------------- utilities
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
function banner(text){ document.getElementById('banner').textContent = text; }
function statusBar(){
  const label = sideLabel(G.mySide);
  document.getElementById('statusBar').textContent =
    `Kamu: ${label} · Ronde ${G.round} · Jatah Operasi tersisa — Merah:${G.turnsLeft.p1} Biru:${G.turnsLeft.p2} · `+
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

// Feedback visual untuk aksi ilegal — flash merah di petak, tanpa toast/alert (tidak perlu klik OK)
function flashInvalid(cellId){
  const el = document.getElementById('cell-'+cellId);
  if (!el) return;
  el.classList.remove('invalid-flash');
  void el.offsetWidth; // restart animasi
  el.classList.add('invalid-flash');
  setTimeout(()=>el.classList.remove('invalid-flash'), 600);
}
function warnInline(text){
  const el = document.getElementById('inlineWarn');
  if (!el) return;
  el.textContent = text;
  el.style.opacity = '1';
  clearTimeout(warnInline._t);
  warnInline._t = setTimeout(()=>{ el.style.opacity='0'; }, 1800);
}

// ---------------------------------------------------------------- lobby / connection

// Kredensial TURN dedicated (akun Metered.ca "domchess", free trial 500MB/bulan).
// Plan free/trial cuma bisa pakai host "standard.relay.metered.ca" (bukan "global").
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
  // Dedicated (kuota sendiri, lebih andal) diprioritaskan; publik jadi cadangan kalau kuota habis.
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
      line.style.cssText = 'font-size:.72rem;color:var(--muted);margin-top:8px;line-height:1.5;';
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
  // PeerJS ID: alfanumerik + minus, dibatasi panjang agar rapi dibagikan
  return raw.toLowerCase().replace(/[^a-z0-9-]/g,'-').replace(/-+/g,'-').replace(/^-|-$/g,'').slice(0,40);
}

document.getElementById('btnHost').onclick = async () => {
  G.isHost = true; G.mySide = 'p2';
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
    document.getElementById('connStatus').textContent = 'Teman terhubung! Menyiapkan Kartu Domino...';
    attachIceDiagnostics(c);
    startCardSelectPhase();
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
  G.isHost = true; // tidak relevan untuk bot, tapi dipakai beberapa kondisi UI lama
  G.mySide = humanSide;
  Bot.setSide(humanSide==='p1' ? 'p2' : 'p1');
  document.getElementById('lobby').style.display = 'none';
  Bot.init();
  startCardSelectPhase();
}
document.getElementById('btnPlayBotRed').onclick = () => startBotGame('p1');
document.getElementById('btnPlayBotBlue').onclick = () => startBotGame('p2');

function wireConn(guard){
  G.conn.on('open', () => {
    if (guard) clearTimeout(guard);
    document.getElementById('connStatus').textContent = 'Terhubung! Menyiapkan Kartu Domino...';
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

// ---------------------------------------------------------------- VALUE SELECT PHASE (Tahap 2)
// Kartu gak rahasia lagi: Merah (p1) pilih SATU nilai Sisi Atas, Biru (p2) pilih SATU
// nilai Sisi Bawah -- keduanya BARENG & BUTA (gak liat pilihan lawan dulu). Begitu
// KEDUANYA locked-in, nilainya kebuka bareng jadi target bersama yg diketahui dua-duanya.
function startCardSelectPhase(){
  if (G.phase !== 'lobby') return; // avoid double-trigger from both open events
  G.phase = 'valueSelect';
  document.getElementById('lobby').style.display = 'none';
  document.getElementById('cardSelectArea').style.display = 'block';
  renderValueSelectUI();
}

function myValueRole(){ return G.mySide==='p1' ? 'Atas' : 'Bawah'; }
function enemyValueRole(){ return G.mySide==='p1' ? 'Bawah' : 'Atas'; }

function renderValueSelectUI(){
  const role = myValueRole();
  const topDiv = document.getElementById('topSelectUI');
  topDiv.innerHTML = `<b>Pilih nilai Sisi ${role} Anda</b><br><small class="hint">Nilai ini dipakai BERSAMA kedua pemain (gak dirahasiakan begitu keduanya kunci) — lawan sedang memilih Sisi ${enemyValueRole()}-nya sendiri, buta dari pilihan Anda.</small>`;
  const row = document.createElement('div'); row.className='row'; row.style.margin='6px 0';
  [4,5,6].forEach(v=>{
    const b=document.createElement('button'); b.className='secondary'; b.textContent='Sisi '+role+' '+v;
    b.onclick=()=>{ G.myPickedValue=v; renderValueSelectUI(); };
    if (G.myPickedValue===v) b.classList.add('active');
    row.appendChild(b);
  });
  topDiv.appendChild(row);
  document.getElementById('bottomSelectUI').innerHTML = '';
  const btn = document.getElementById('btnLockCard');
  btn.textContent = 'Kunci Nilai';
  btn.disabled = !G.myPickedValue;
  btn.onclick = () => {
    if (G.mySide==='p1') G.sharedAtasVal = G.myPickedValue; else G.sharedBawahVal = G.myPickedValue;
    G.myReadyValue = true;
    btn.disabled = true;
    document.getElementById('cardReadyStatus').textContent = 'Nilai dikunci. Menunggu lawan...';
    send({type:'valueReady', side:G.mySide, value:G.myPickedValue});
    checkBothValueReady();
  };
}

function checkBothValueReady(){
  if (G.myReadyValue && G.peerReadyValue){
    G.phase = 'splitSelect';
    document.getElementById('cardReadyStatus').textContent = '';
    renderSplitSelectUI();
  }
}

// ---------------------------------------------------------------- SPLIT SELECT PHASE
// Nilai Atas/Bawah udah publik (Fase A di atas), tapi kombinasi/split SPESIFIK yang
// dipakai tiap pemain buat pool 7 Jatah Gerak-nya sendiri tetap PRIVAT -- gak perlu
// disinkron/direveal ke lawan, cukup tanda "siap" doang biar kedua pemain mulai
// Penempatan Bidak bareng.
function renderSplitSelectUI(){
  const topDiv = document.getElementById('topSelectUI');
  topDiv.innerHTML = `<b>Kombinasi Sisi Atas Anda</b> (nilai publik: ${G.sharedAtasVal})`;
  const topWrap = document.createElement('div'); topWrap.className='split-options';
  const seenTop = new Set();
  DB_ATAS[G.sharedAtasVal].forEach(raw=>{
    const final = [...raw].sort((a,b)=>a-b);
    const key = final.join(',');
    if (seenTop.has(key)) return; seenTop.add(key);
    const d = document.createElement('div');
    d.className = 'split-opt' + (G.myTopSplit && G.myTopSplit.join(',')===key ? ' chosen':'');
    d.textContent = '[ '+final.join(', ')+' ]';
    d.onclick = ()=>{ G.myTopSplit = final; renderSplitSelectUI(); };
    topWrap.appendChild(d);
  });
  topDiv.appendChild(topWrap);

  const botDiv = document.getElementById('bottomSelectUI');
  botDiv.innerHTML = `<b>Kombinasi Sisi Bawah Anda</b> (nilai publik: ${G.sharedBawahVal})`;
  const botWrap = document.createElement('div'); botWrap.className='split-options';
  DB_BAWAH[G.sharedBawahVal].forEach(raw=>{
    const key = raw.join(',');
    const d = document.createElement('div');
    d.className = 'split-opt' + (G.myBottomSplit && G.myBottomSplit.join(',')===key ? ' chosen':'');
    d.textContent = '[ '+raw.join(', ')+' ]';
    d.onclick = ()=>{ G.myBottomSplit = [...raw]; renderSplitSelectUI(); };
    botWrap.appendChild(d);
  });
  botDiv.appendChild(botWrap);

  const btn = document.getElementById('btnLockCard');
  btn.textContent = 'Kunci Kombinasi';
  btn.disabled = !(G.myTopSplit && G.myBottomSplit);
  btn.onclick = () => {
    G.myPool = [...G.myTopSplit, ...G.myBottomSplit].map(v=>({value:v, used:false}));
    G.myReadySplit = true;
    btn.disabled = true;
    document.getElementById('cardReadyStatus').textContent = 'Kombinasi dikunci. Menunggu lawan...';
    send({type:'splitReady', side:G.mySide}); // gak ngirim isinya -- tetap privat
    checkBothSplitReady();
  };
}

function checkBothSplitReady(){
  if (G.myReadySplit && G.peerReadySplit){
    document.getElementById('cardSelectArea').style.display='none';
    startPlacementPhase();
  }
}

// ---------------------------------------------------------------- PLACEMENT PHASE
function startPlacementPhase(){
  G.phase = 'setupPlacement';
  document.getElementById('gameArea').style.display = 'block';
  renderBoard();
  renderPlacementControls();
  log('=== Fase Penempatan Bidak dimulai (Merah duluan) ===');
}

function currentPlacementSide(){ return G.placementSeq[G.placementIndex]; }
// Sub-fase per sisi: selama 6 bidak (PIECE_TYPES) belum semua ditempatkan -> 'pieces';
// begitu 6 udah ditempatkan tapi Markas belum ditandai -> 'markas'.
function placementSubPhase(side){
  return G.placedTypesBySide[side].length < PIECE_TYPES.length ? 'pieces' : 'markas';
}
function remainingTypesForSide(side){
  const remaining = [...PIECE_TYPES];
  G.placedTypesBySide[side].forEach(t=>{
    const idx = remaining.indexOf(t);
    if (idx>=0) remaining.splice(idx,1);
  });
  return remaining; // multiset, misal ['PJ'] kalau baru 1 dari 2 Prajurit yg ditempatkan
}
function backRowHasEmptyCell(side, board){
  const br = backRowOf(side);
  for (let c=1;c<=COLS;c++){ if (!board[cellId(br,c)]) return true; }
  return false;
}

function renderPlacementControls(){
  statusBar();
  const side = currentPlacementSide();
  const mine = side === G.mySide;
  const sub = placementSubPhase(side);
  banner(mine
    ? (sub==='pieces' ? 'Giliran Anda menempatkan bidak.' : 'Giliran Anda menandai petak Markas.')
    : `Menunggu ${sideLabel(side)} ${sub==='pieces' ? 'menempatkan bidak' : 'menandai Markas'}...`);
  const box = document.getElementById('phaseControls');
  box.innerHTML='';
  document.getElementById('phaseTitle').textContent = 'Persiapan Awal — Penempatan Bidak & Markas';
  if (G.mode==='bot' && side===Bot.side && G.phase==='setupPlacement'){
    setTimeout(()=>safeBotCall(()=>Bot.takePlacementTurn()), 500);
  }
  if (!mine) return;

  if (sub==='markas'){
    const p = document.createElement('div');
    p.innerHTML = '<small class="hint">Klik petak KOSONG di baris ujung Anda sendiri untuk jadi Markas. Markas gak boleh ditempatin bidak sendiri (bidak lawan boleh).</small>';
    box.appendChild(p);
    return;
  }
  const remainingTypes = remainingTypesForSide(G.mySide);
  const uniqueTypes = [...new Set(remainingTypes)];
  const mustBePLFirst = !G.placedTypesBySide[G.mySide].includes('PL');
  const availableNow = mustBePLFirst ? ['PL'] : uniqueTypes;
  const p = document.createElement('div');
  p.innerHTML = '<small class="hint">Pilih jenis bidak, lalu klik petak kosong di zona Anda.</small>';
  box.appendChild(p);
  const row = document.createElement('div'); row.className='row';
  availableNow.forEach(t=>{
    const count = remainingTypes.filter(x=>x===t).length;
    const b = document.createElement('button');
    b.innerHTML = pieceIcon(t)+' '+pieceName(t) + (count>1 ? ` (${count}x)` : '');
    if (G.armedPlaceType===t) b.classList.add('active'); else b.className='secondary';
    b.onclick = ()=>{ G.armedPlaceType=t; renderPlacementControls(); };
    row.appendChild(b);
  });
  box.appendChild(row);
}

function onCellClickPlacement(cell){
  const side = currentPlacementSide();
  if (side !== G.mySide) return;
  const sub = placementSubPhase(side);

  if (sub==='markas'){
    const r = rOf(cell);
    if (r !== backRowOf(G.mySide)){ flashInvalid(cell); warnInline('Markas wajib di baris ujung sendiri.'); return; }
    if (G.boardPieces[cell]){ flashInvalid(cell); warnInline('Petak sudah terisi bidak, gak bisa jadi Markas.'); return; }
    G.markasCell[G.mySide] = cell;
    G.placementIndex++;
    send({type:'markMarkas', side:G.mySide, cell});
    log(`[Setup] ${sideLabel(G.mySide)} menandai Markas di ${cell}.`);
    renderBoard();
    if (G.placementIndex >= 14) startBattlePhase(); else renderPlacementControls();
    return;
  }

  if (!G.armedPlaceType){ warnInline('Pilih jenis bidak dulu di panel kanan.'); return; }
  const r = rOf(cell);
  const zone = zoneOfRow(r);
  const isBackRow = r===backRowOf(G.mySide);
  if (zone !== G.mySide){ flashInvalid(cell); warnInline('Hanya boleh menempatkan di zona pertahanan sendiri.'); return; }
  if (G.boardPieces[cell]){ flashInvalid(cell); warnInline('Petak sudah terisi.'); return; }
  if (G.armedPlaceType==='PL' && !isBackRow){ flashInvalid(cell); warnInline('Panglima wajib di baris paling ujung.'); return; }
  if (G.armedPlaceType==='PM' && !isBackRow){ flashInvalid(cell); warnInline('Pemanah wajib mulai di baris paling ujung (baru bebas bergerak setelahnya).'); return; }
  if (isBackRow && G.armedPlaceType!=='PL' && G.armedPlaceType!=='PM'){
    const testBoard = {...G.boardPieces, [cell]: {type:G.armedPlaceType, side:G.mySide}};
    if (!backRowHasEmptyCell(G.mySide, testBoard)){
      flashInvalid(cell); warnInline('Sisakan minimal 1 petak kosong di baris ujung Anda untuk Markas.'); return;
    }
  }
  if (G.armedPlaceType==='PH' || G.armedPlaceType==='PV' || G.armedPlaceType==='PJ'){
    const testBoard = {...G.boardPieces, [cell]: {type:G.armedPlaceType, side:G.mySide}};
    if (wouldSealOwnPanglima(testBoard, G.mySide)){
      flashInvalid(cell);
      warnInline('Dilarang oleh aturan Celah Wajib: ini akan menutup total semua garis ke Panglima sendiri.');
      return;
    }
  }

  const type = G.armedPlaceType;
  G.boardPieces[cell] = { type, side: G.mySide };
  G.placedTypesBySide[G.mySide].push(type);
  G.armedPlaceType = null;
  G.placementIndex++;
  send({type:'place', side:G.mySide, pieceType:type, cell});
  log(`[Setup] ${sideLabel(G.mySide)} menempatkan ${pieceName(type)} di ${cell}.`);
  renderBoard();
  if (G.placementIndex >= 14){
    startBattlePhase();
  } else {
    renderPlacementControls();
  }
}

// ---------------------------------------------------------------- BATTLE PHASE
function startBattlePhase(){
  G.phase='battle';
  G.activeSide='p1';
  log('=== Ronde 1 dimulai — Merah jalan duluan ===');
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
function beginOperation(idx){
  G.activePoolIdx = idx;
  G.remainingSteps = G.myPool[idx].value;
  G.selectedCell = null;
  G.boardBeforeOperation = snapshotBoard();
  renderAll();
}

function renderPool(){
  const panel = document.getElementById('poolPanel');
  panel.innerHTML='';
  G.myPool.forEach((slot, idx)=>{
    const b = document.createElement('button');
    b.className = 'poolBtn' + (slot.used?' used':'') + (G.activePoolIdx===idx?' active':'');
    b.textContent = slot.value;
    b.disabled = slot.used || G.phase!=='battle' || G.activeSide!==G.mySide || G.remainingSteps>0;
    b.onclick = ()=> beginOperation(idx);
    panel.appendChild(b);
  });
}

function renderBattleControls(){
  document.getElementById('phaseTitle').textContent = 'Pertempuran';
  const box = document.getElementById('phaseControls');
  box.innerHTML='';
  const myTurn = G.activeSide === G.mySide;
  if (!myTurn){
    banner(`Menunggu giliran ${G.activeSide==='p1'?'Merah':'Biru'}...`);
    box.innerHTML = '<small class="hint">Bukan giliran Anda.</small>';
  } else if (G.remainingSteps>0){
    banner(`Jatah Gerak ${G.myPool[G.activePoolIdx].value} aktif (sisa ${G.remainingSteps}). Klik bidak Anda lalu klik petak tujuan.`);
    box.innerHTML = '<small class="hint">Anda wajib menghabiskan seluruh nilai Jatah Gerak ini untuk melangkah (tidak boleh dilewati).</small>';
  } else {
    banner('Operasi Anda: pilih satu Jatah Gerak di panel Cadangan Taktis untuk mulai melangkah.');
    box.innerHTML = '<small class="hint">Pilih Jatah Gerak di bawah dulu.</small>';
  }
}

function onCellClickBattle(cell){
  if (G.activeSide !== G.mySide) return;
  if (G.remainingSteps<=0) return; // must pick a pool number first
  const piece = G.boardPieces[cell];
  if (!G.selectedCell){
    if (!piece || piece.side!==G.mySide) return;
    G.selectedCell = cell;
    renderAll();
    return;
  }
  if (cell === G.selectedCell){ G.selectedCell=null; renderAll(); return; }

  const check = validateMove(G.boardPieces, G.mySide, G.selectedCell, cell, G.markasCell);
  if (!check.ok){ flashInvalid(cell); warnInline(check.reason); return; }
  if (check.cost > G.remainingSteps){ flashInvalid(cell); warnInline('Jarak ini melebihi sisa alokasi Jatah Gerak Anda saat ini.'); return; }

  const movedType = G.boardPieces[G.selectedCell].type;
  const capturedPiece = G.boardPieces[cell];
  G.boardPieces[cell] = G.boardPieces[G.selectedCell];
  delete G.boardPieces[G.selectedCell];
  send({type:'move', side:G.mySide, src:G.selectedCell, dest:cell});
  if (capturedPiece) log(`[${sideLabel(G.mySide)}] ${pieceName(movedType)} memakan Prajurit lawan di ${cell}!`);
  else log(`[${sideLabel(G.mySide)}] ${pieceName(movedType)} bergeser ke ${cell}.`);

  G.remainingSteps -= check.cost;
  G.selectedCell = null;

  // --- Trigger LANGSUNG (gak nunggu jatah gerak abis): Panglima nginjek Markas musuh ---
  if (movedType==='PL' && cell===G.markasCell[otherSide(G.mySide)]){
    renderBoard();
    return endGame(G.mySide, 'Panglima berhasil menembus Markas lawan!');
  }

  if (G.remainingSteps===0){
    finalizeOperationIfDone(G.mySide);
  } else {
    renderAll();
  }
}

// Dipanggil begitu jatah gerak 1 Operasi abis dipakai (bisa lintas beberapa
// langkah/bidak). Urutan cek: (1) ilegal (blunder Panglima sendiri kena garis
// Pemanah musuh, ATAU Celah Wajib Panglima/Markas) -> undo + Poin Ilegal;
// (2) menang (Pemanah sejajar bersih ke Panglima musuh); (3) Penjaga musuh
// yang baru kena kepung 2 Prajurit -> eliminasi; baru lanjut giliran.
function finalizeOperationIfDone(mySide){
  const enemySide = otherSide(mySide);
  const selfBlunder = pemanahHasLineToEnemyPanglima(G.boardPieces, enemySide);
  const sealPL = wouldSealOwnPanglima(G.boardPieces, mySide);
  const sealMK = wouldSealOwnMarkas(G.boardPieces, mySide, G.markasCell[mySide]);
  if (selfBlunder || sealPL || sealMK){
    const reason = selfBlunder
      ? 'Panglima Anda berakhir kena garis bersih Pemanah lawan (blunder).'
      : (sealPL
        ? 'Melanggar Celah Wajib: menutup total semua garis ke Panglima sendiri.'
        : 'Melanggar Celah Wajib: menutup total akses ke Markas sendiri.');
    revertOperation(mySide, reason);
    return;
  }
  const win = pemanahHasLineToEnemyPanglima(G.boardPieces, mySide);
  if (win){
    G.myPool[G.activePoolIdx].used = true;
    G.activePoolIdx = null;
    renderBoard();
    send({type:'operationWin', side:mySide});
    endGame(mySide, 'Pemanah berhasil sejajar bersih ke Panglima lawan — Eliminasi!');
    return;
  }
  const capturedGuards = findPincerCapturedGuards(G.boardPieces, mySide);
  if (capturedGuards.length){
    capturedGuards.forEach(gc=>{
      log(`[${sideLabel(mySide)}] Penjaga lawan di ${gc} tereliminasi (dikepung 2 Prajurit)!`);
      delete G.boardPieces[gc];
    });
    send({type:'guardsEliminated', side:mySide, cells:capturedGuards});
  }
  const usedVal = G.myPool[G.activePoolIdx].value;
  G.myPool[G.activePoolIdx].used = true;
  G.activePoolIdx = null;
  finishMyTurn(usedVal);
}

function revertOperation(mySide, reasonText){
  G.boardPieces = G.boardBeforeOperation;
  G.illegalPoints[mySide] = (G.illegalPoints[mySide]||0) + 1;
  const pts = G.illegalPoints[mySide];
  log(`[Ilegal] ${sideLabel(mySide)}: ${reasonText} Jatah gerak diulang. Poin Ilegal: ${pts}/2.`);
  send({type:'illegalRevert', side:mySide, board:G.boardBeforeOperation, illegalPoints:pts, reason:reasonText});
  if (pts>=2){
    renderBoard();
    endGame(otherSide(mySide), `${sideLabel(mySide)} kena Poin Ilegal ke-2 — kalah otomatis.`);
    return;
  }
  G.remainingSteps = G.myPool[G.activePoolIdx].value;
  G.selectedCell = null;
  warnInline(reasonText + ' Ulangi Operasi ini (Poin Ilegal '+pts+'/2).');
  renderAll();
}

function finishMyTurn(usedValue){
  advanceTurn(G.mySide, usedValue);
  send({type:'advanceTurn', side:G.mySide, value:usedValue});
}

// Panggil ini SETIAP KALI giliran battle siap dieksekusi seseorang (awal Ronde,
// abis Operasi orang lain selesai, dll) -- memastikan Bot gak pernah "diem" nunggu
// trigger yang gak pernah datang, termasuk pas dia kebagian jalan PERTAMA di suatu Ronde.
function maybeTriggerBotBattleTurn(){
  if (G.mode==='bot' && G.phase==='battle' && G.activeSide===Bot.side){
    setTimeout(()=>safeBotCall(()=>Bot.takeBattleTurn()), 650);
  }
}

// Pengaman: kalau logika Bot ngelempar error tak terduga (kondisi papan yg gak
// kepikiran), jangan biarkan Bot "diem" selamanya -- catat di log & Catatan
// Perang, lalu coba ulang beberapa saat kemudian.
function safeBotCall(fn){
  try {
    fn();
  } catch (e) {
    console.error('[Bot error]', e);
    log(`[Bot] Terjadi kendala internal (${e.message||e}) -- mencoba lagi...`);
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

// ---------------------------------------------------------------- MESSAGE HANDLER
function handleMessage(msg){
  switch(msg.type){
    case 'valueReady':
      G.peerReadyValue = true;
      if (msg.side==='p1') G.sharedAtasVal = msg.value; else G.sharedBawahVal = msg.value;
      document.getElementById('cardReadyStatus').textContent = G.myReadyValue ? 'Kedua pemain siap!' : 'Lawan sudah siap, giliranmu memilih nilai.';
      checkBothValueReady();
      break;

    case 'splitReady':
      G.peerReadySplit = true;
      document.getElementById('cardReadyStatus').textContent = G.myReadySplit ? 'Kedua pemain siap!' : 'Lawan sudah siap, giliranmu mengunci kombinasi.';
      checkBothSplitReady();
      break;

    case 'place':
      G.boardPieces[msg.cell] = { type: msg.pieceType, side: msg.side };
      G.placedTypesBySide[msg.side].push(msg.pieceType);
      G.placementIndex++;
      log(`[Setup] ${sideLabel(msg.side)} menempatkan ${pieceName(msg.pieceType)} di ${msg.cell}.`);
      if (G.placementIndex >= 14) startBattlePhase();
      else renderPlacementControls();
      renderBoard();
      break;

    case 'markMarkas':
      G.markasCell[msg.side] = msg.cell;
      G.placementIndex++;
      log(`[Setup] ${sideLabel(msg.side)} menandai Markas di ${msg.cell}.`);
      if (G.placementIndex >= 14) startBattlePhase();
      else renderPlacementControls();
      renderBoard();
      break;

    case 'move': {
      const capturedPiece = G.boardPieces[msg.dest];
      G.boardPieces[msg.dest] = G.boardPieces[msg.src];
      delete G.boardPieces[msg.src];
      const movedType = G.boardPieces[msg.dest].type;
      if (capturedPiece) log(`[${sideLabel(msg.side)}] ${pieceName(movedType)} memakan Prajurit lawan di ${msg.dest}!`);
      else log(`[${sideLabel(msg.side)}] ${pieceName(movedType)} bergeser ke ${msg.dest}.`);
      if (movedType==='PL' && msg.dest===G.markasCell[otherSide(msg.side)]){
        renderBoard();
        endGame(msg.side, 'Panglima berhasil menembus Markas lawan!');
        return;
      }
      renderBoard();
      break;
    }

    case 'operationWin':
      renderBoard();
      endGame(msg.side, 'Pemanah berhasil sejajar bersih ke Panglima lawan — Eliminasi!');
      break;

    case 'guardsEliminated':
      msg.cells.forEach(cell=>{
        delete G.boardPieces[cell];
        log(`[${sideLabel(msg.side)}] Penjaga lawan di ${cell} tereliminasi (dikepung 2 Prajurit)!`);
      });
      renderBoard();
      break;

    case 'illegalRevert':
      G.boardPieces = msg.board;
      G.illegalPoints[msg.side] = msg.illegalPoints;
      log(`[Ilegal] ${sideLabel(msg.side)}: ${msg.reason} Poin Ilegal: ${msg.illegalPoints}/2.`);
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

// ---------------------------------------------------------------- ROUND TRANSITION
function startRoundTransition(){
  G.phase = 'roundTransition';
  G.roundReadyMe = false; G.roundReadyPeer = false;
  G.pendingTopChoice = null; G.pendingBottomChoice = null;
  document.getElementById('phaseTitle').textContent = 'Transisi Ronde';
  const box = document.getElementById('phaseControls');
  let readyLabel;
  if (G.round === 1){
    banner('Ronde 1 selesai! Boleh ganti kombinasi Jatah Gerak (opsional).');
    readyLabel = 'Siap Lanjut Ronde 2';
  } else if (G.round === 2){
    banner('Ronde 2 selesai tanpa pemenang! Bersiap ke Ronde 3 (Sudden Death) — boleh ganti kombinasi (opsional).');
    readyLabel = 'Siap Lanjut Ronde 3 (Sudden Death)';
  } else {
    endGame('draw', 'Kuota Ronde 3 habis tanpa pemenang.');
    return;
  }
  box.innerHTML = `<div id="resplitUI" style="margin-bottom:10px;"></div><button id="btnRoundReady">${readyLabel}</button>`;
  renderResplitUI();
  document.getElementById('btnRoundReady').onclick = () => {
    if (G.pendingTopChoice) G.myTopSplit = G.pendingTopChoice;
    if (G.pendingBottomChoice) G.myBottomSplit = G.pendingBottomChoice;
    G.pendingTopChoice = null; G.pendingBottomChoice = null;
    G.roundReadyMe = true;
    document.getElementById('btnRoundReady').disabled = true;
    send({type:'roundReady'});
    checkBothRoundReady();
  };
  if (G.mode==='bot'){
    setTimeout(()=>safeBotCall(()=>Bot.handleRoundTransition()), 400);
  }
}

// Kombinasi split boleh diganti (OPSIONAL, gak wajib) tiap transisi ronde, buat kedua
// sisi (Atas & Bawah). Nilai publik (sharedAtasVal/sharedBawahVal) gak pernah berubah —
// yang bisa diganti cuma SUSUNAN split-nya sendiri, dan itu tetap privat (gak dikirim
// ke lawan, cuma dipakai lokal buat bangun ulang G.myPool pas ronde baru dimulai).
function renderResplitUI(){
  const div = document.getElementById('resplitUI');
  div.innerHTML = '<b>Ganti Kombinasi? (opsional — biarkan kalau mau tetap)</b>';

  const topWrap = document.createElement('div'); topWrap.style.cssText='margin-top:6px;';
  const topHint = document.createElement('small'); topHint.className='hint';
  topHint.textContent = `Sisi Atas (nilai tetap ${G.sharedAtasVal}) — sekarang: [ ${G.myTopSplit.join(', ')} ]`;
  topWrap.appendChild(topHint);
  const topOpts = document.createElement('div'); topOpts.className='split-options';
  const seenTop = new Set();
  DB_ATAS[G.sharedAtasVal].forEach(raw=>{
    const final = [...raw].sort((a,b)=>a-b);
    const key = final.join(',');
    if (seenTop.has(key)) return; seenTop.add(key);
    const current = (G.pendingTopChoice || G.myTopSplit).join(',') === key;
    const d = document.createElement('div');
    d.className = 'split-opt' + (current ? ' chosen':'');
    d.textContent = '[ '+final.join(', ')+' ]';
    d.onclick = ()=>{ G.pendingTopChoice = final; renderResplitUI(); };
    topOpts.appendChild(d);
  });
  topWrap.appendChild(topOpts);
  div.appendChild(topWrap);

  const botWrap = document.createElement('div'); botWrap.style.cssText='margin-top:10px;';
  const botHint = document.createElement('small'); botHint.className='hint';
  botHint.textContent = `Sisi Bawah (nilai tetap ${G.sharedBawahVal}) — sekarang: [ ${G.myBottomSplit.join(', ')} ]`;
  botWrap.appendChild(botHint);
  const botOpts = document.createElement('div'); botOpts.className='split-options';
  DB_BAWAH[G.sharedBawahVal].forEach(raw=>{
    const key = raw.join(',');
    const current = (G.pendingBottomChoice || G.myBottomSplit).join(',') === key;
    const d = document.createElement('div');
    d.className = 'split-opt' + (current ? ' chosen':'');
    d.textContent = '[ '+raw.join(', ')+' ]';
    d.onclick = ()=>{ G.pendingBottomChoice = [...raw]; renderResplitUI(); };
    botOpts.appendChild(d);
  });
  botWrap.appendChild(botOpts);
  div.appendChild(botWrap);
}

function checkBothRoundReady(){
  if (G.roundReadyMe && G.roundReadyPeer){
    if (G.round===1){
      G.round = 2;
      log('=== Ronde 2 dimulai — Merah jalan duluan ===');
    } else if (G.round===2){
      G.round = 3;
      log('=== Ronde 3 (Sudden Death) dimulai — Merah jalan duluan ===');
    }
    G.turnsLeft = {p1:7, p2:7};
    G.myPool = [...G.myTopSplit, ...G.myBottomSplit].map(v=>({value:v, used:false}));
    G.activeSide = 'p1';
    G.phase = 'battle';
    G.remainingSteps = 0; G.activePoolIdx = null; G.selectedCell = null;
    renderAll();
    maybeTriggerBotBattleTurn();
  }
}

// ---------------------------------------------------------------- WIN / DRAW
function endGame(winnerSide, reasonText){
  if (G.gameEnded) return;
  G.gameEnded = true;
  G.phase = 'gameOver';
  let title;
  if (winnerSide==='draw') title = 'SERI / REMIS';
  else title = (winnerSide===G.mySide) ? 'ANDA MENANG!' : 'ANDA KALAH';
  showOverlay(`
    <h2 style="margin-top:0;color:${winnerSide==='draw'?'var(--gold)':(winnerSide===G.mySide?'#5ee08a':'var(--red)')}">${title}</h2>
    <p>${reasonText}</p>
    <button class="secondary" onclick="location.reload()">Main Lagi (Reload)</button>
  `);
  log(`=== PERTANDINGAN SELESAI: ${reasonText} ===`);
}

function computeLegalTargets(){
  if (!G.selectedCell || G.remainingSteps<=0 || G.phase!=='battle') return [];
  return movesForPiece(G.boardPieces, G.mySide, G.selectedCell, G.remainingSteps, G.markasCell).map(m=>m.dest);
}

// ---------------------------------------------------------------- BOARD RENDERING
function renderBoard(){
  const board = document.getElementById('board');
  board.innerHTML='';
  const legalTargets = new Set(computeLegalTargets());
  for (let r=0;r<ROWS.length;r++){
    for (let c=1;c<=COLS;c++){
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

      const piece = G.boardPieces[id];
      if (piece){
        const span = document.createElement('span');
        span.className = `piece piece-${piece.side} shape-${piece.type}`;
        const ico = document.createElement('span'); ico.className='ico'; ico.innerHTML = pieceIcon(piece.type);
        const lbl = document.createElement('span'); lbl.className='lbl'; lbl.textContent = piece.type;
        span.appendChild(ico); span.appendChild(lbl);
        div.appendChild(span);
      }
      if (G.selectedCell===id) div.classList.add('selected');
      if (legalTargets.has(id)) div.classList.add('legal-target');

      const clickable = (G.phase==='setupPlacement' && currentPlacementSide()===G.mySide) ||
                         (G.phase==='battle' && G.activeSide===G.mySide);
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
}
