'use strict';
/* =========================================================================
   EPTA — Bot AI (heuristik + deduksi), untuk mode "Main Lawan Bot"
   Bot selalu bermain sebagai Biru (p2), manusia selalu Merah (p1).
   Tidak lewat P2P — berjalan di context JS yang sama dengan game-network.js,
   jadi aksi bot cukup memanggil handleMessage()/advanceTurn() langsung,
   persis seolah pesan itu datang dari jaringan.

   Perilaku bot:
   1. Bertahan  — mendeteksi ancaman Panglima lawan ke Raja sendiri (segaris,
      jarak <=4, lintasan bersih) dan memprioritaskan menghalangi lintasan
      atau memindah Raja keluar dari segaris, di atas semua pertimbangan lain.
   2. Menyerang — mendekatkan & mensejajarkan Panglima ke Raja lawan, dengan
      bonus ekstra kalau lintasan tembak sudah bersih (siap eksekusi giliran
      berikutnya).
   3. Bongkar Kode — deduksi dari Catatan Perang Merah tiap ronde, dipersempit
      lintas ronde. Menebak pasti kalau kandidat tinggal 1; kalau tinggal 2 dan
      masih py 2 kesempatan tebak, mengambil risiko terukur di akhir ronde.
   4. Wajib bergerak — begitu 1 Jatah Gerak dipilih, bot WAJIB memakainya utk
      melangkah (dicarikan gerakan pelengkap kalau nilainya tak habis oleh 1
      bidak saja), kecuali dipakai utk Bongkar Kode. Bot tidak pernah
      "melewati" gilirannya begitu saja.
   ========================================================================= */

const Bot = {
  side: 'p2', enemySide: 'p1', // default (Bot=Biru); game-network.js panggil setSide() kalau manusia pilih main sebagai Biru
  bawahVal: null,
  pool: [],

  setSide(side){
    this.side = side;
    this.enemySide = side==='p1' ? 'p2' : 'p1';
  },

  init(){
    // Bot bertanggung jawab milih nilai publik utk sisi yg JADI JATAHNYA: Merah(p1)=Atas,
    // Biru(p2)=Bawah -- ini aturan berdasarkan WARNA, independen dari siapa manusia/bot.
    const val = this.pickOwnPublicValue();
    if (this.side==='p1') G.sharedAtasVal = val; else G.sharedBawahVal = val;
    G.peerReadyValue = true; // bot langsung "siap" nilai -- dipilih BUTA sebelum lihat pilihan manusia
  },

  pickOwnPublicValue(){
    // Gak ada lagi alasan strategis buat ngindarin nilai tertentu (dulu ngindarin 6/6
    // biar gak gampang ketebak lawan) -- nilai udah publik dari awal, gak ada yang ditebak.
    const vals = [4,5,6];
    return vals[Math.floor(Math.random()*vals.length)];
  },

  // Begitu nilai publik Atas & Bawah udah diketahui bersama, bot bikin kombinasi PRIVAT
  // sendiri (gak disinkron/direveal ke manusia -- cukup tanda "siap" doang), persis kayak
  // manusia milih di renderSplitSelectUI().
  pickOwnSplit(){
    const topOptions = DB_ATAS[G.sharedAtasVal];
    const bottomOptions = DB_BAWAH[G.sharedBawahVal];
    const topSplit = [...topOptions[Math.floor(Math.random()*topOptions.length)]];
    const bottomSplit = [...bottomOptions[Math.floor(Math.random()*bottomOptions.length)]];
    this.pool = [...topSplit, ...bottomSplit].map(v=>({value:v, used:false}));
  },

  // ---------------- pesan dari klien manusia (menggantikan peran koneksi P2P) ----------------
  onHumanMessage(msg){
    if (msg.type === 'valueReady'){
      // Manusia mengunci nilai sisinya sendiri (Atas kalau dia Merah, Bawah kalau dia
      // Biru). Nilai punya bot (sisi satunya) udah dikunci duluan (buta) di init().
      // Sekarang keduanya udah diketahui -- bot langsung bikin kombinasi privatnya
      // sendiri & tandai siap di fase split juga.
      if (msg.side==='p1') G.sharedAtasVal = msg.value; else G.sharedBawahVal = msg.value;
      this.pickOwnSplit();
      G.peerReadySplit = true;
      checkBothValueReady();
    }
    // place/move/advanceTurn/pasakBatchMove/roundReady/splitReady: bot urus sendiri
    // langsung lewat handleMessage()/fungsi lain, gak lewat jalur onHumanMessage ini.
  },

  // ---------------- penempatan bidak & markas ----------------
  // Urutan TETAP: Markas -> Panglima -> Pemanah -> Penjaga -> Prajurit -> Penjaga -> Prajurit.
  takePlacementTurn(){
    if (G.phase!=='setupPlacement' || currentPlacementSide()!==this.side) return;
    const kind = placementStepKind(this.side);
    if (kind==='MARKAS'){
      const cell = this.pickMarkasCell();
      if (!cell) return;
      handleMessage({type:'markMarkas', side:this.side, cell});
      return;
    }
    let type;
    if (kind==='GUARD1'){ type = Math.random()<0.5 ? 'PH' : 'PV'; }
    else if (kind==='GUARD2'){ type = G.guardOrderBySide[this.side]==='PH' ? 'PV' : 'PH'; }
    else { type = kind; } // 'PL' | 'PM' | 'PJ'
    const cell = this.pickPlacementCell(type);
    if (!cell) return;
    handleMessage({type:'place', side:this.side, pieceType:type, cell});
  },

  pickMarkasCell(){
    const backRow = backRowOf(this.side);
    const empties = [];
    for (let c=1;c<=COLS;c++){ const cell=cellId(backRow,c); if (!G.boardPieces[cell]) empties.push(cell); }
    return shuffle(empties)[0] || null;
  },

  pickPlacementCell(type){
    const isEmpty = (cell)=>!G.boardPieces[cell] && cell!==G.markasCell[this.side];
    const isSafe = (cell)=>{
      if (type!=='PH' && type!=='PV' && type!=='PJ') return true;
      const testBoard = {...G.boardPieces, [cell]: {type, side:this.side}};
      return !wouldSealOwnPanglima(testBoard, this.side);
    };
    const backRow = backRowOf(this.side);
    const midRow = this.side==='p1' ? 1 : ROWS.length-2;
    const frontRow = this.side==='p1' ? 2 : 4;

    if (type==='PL' || type==='PM'){
      // Panglima & Pemanah wajib mulai di baris ujung sendiri (Markas udah lebih dulu
      // makan 1 petak di sana, jadi otomatis kelewatan lewat isEmpty()).
      for (const c of shuffle(Array.from({length:COLS},(_,i)=>i+1))){ const cell=cellId(backRow,c); if (isEmpty(cell)) return cell; }
    }
    // Penjaga/Prajurit: sebar di zona sendiri dekat Panglima, tetap wajib Celah Wajib.
    const plEntry = Object.entries(G.boardPieces).find(([c,p])=>p.side===this.side&&p.type==='PL');
    const preferred = [];
    if (plEntry){
      const kc = cOf(plEntry[0]);
      preferred.push(cellId(midRow, kc), cellId(frontRow, kc));
    }
    const all = [];
    const rowRange = this.side==='p1' ? [0, frontRow] : [frontRow, backRow];
    for (let r=Math.min(...rowRange); r<=Math.max(...rowRange); r++) for (let c=1;c<=COLS;c++) all.push(cellId(r,c));
    for (const cell of shuffle([...preferred, ...all])){
      if (isEmpty(cell) && isSafe(cell)) return cell;
    }
    for (const cell of shuffle(all)) if (isEmpty(cell)) return cell;
    return null;
  },

  // ---------------- transisi ronde ----------------
  handleRoundTransition(){
    // Opsional (gak wajib) — bot kadang ganti kombinasi, kadang tetap. Prajurit
    // gak lagi direposisi paksa tiap ronde (sudah mobile penuh dari awal, sama
    // kayak bidak lain).
    if (Math.random() < 0.5) this.pickOwnSplit();
    else this.pool = this.pool.map(s=>({...s, used:false}));
    G.roundReadyPeer = true;
    checkBothRoundReady();
  },

  ensurePoolForCurrentRound(){
    if (this.pool.length && this.pool.every(s=>s.used)){
      this.pool = this.pool.map(s=>({...s, used:false}));
    }
  },

  // ---------------- ancaman/peluang lewat garis Pemanah ----------------
  // Apakah Panglima MILIK BOT sekarang dalam bahaya (Pemanah musuh punya garis
  // pandang bersih ke Panglima Bot)? Reuse fungsi murni dari game-core.js.
  findThreatToOwnPanglima(board){
    board = board || G.boardPieces;
    return pemanahHasLineToEnemyPanglima(board, this.enemySide);
  },

  // ---------------- eksekusi 1 Operasi (dgn dukungan Poin Ilegal) ----------------
  beginOperation(idx){
    this.activePoolIdx = idx;
    this.boardBeforeOperation = (()=>{ const c={}; for(const k in G.boardPieces) c[k]={...G.boardPieces[k]}; return c; })();
  },
  applyMove(src, dest, cost){
    handleMessage({type:'move', side:this.side, src, dest});
  },
  finalizeOperation(){
    if (G.gameEnded) return;
    const mySide = this.side, enemySide = this.enemySide;
    const selfBlunder = pemanahHasLineToEnemyPanglima(G.boardPieces, enemySide);
    const sealPL = wouldSealOwnPanglima(G.boardPieces, mySide);
    const sealMK = wouldSealOwnMarkas(G.boardPieces, mySide, G.markasCell[mySide]);
    if (selfBlunder || sealPL || sealMK){
      const reason = selfBlunder ? 'blunder — Panglima kena garis Pemanah lawan'
        : (sealPL ? 'melanggar Celah Wajib (Panglima)' : 'melanggar Celah Wajib (Markas)');
      this.revertOperation(reason);
      return;
    }
    const win = pemanahHasLineToEnemyPanglima(G.boardPieces, mySide);
    if (win){
      this.pool[this.activePoolIdx].used = true;
      this.activePoolIdx = null;
      renderBoard();
      endGame(mySide, 'Pemanah berhasil sejajar bersih ke Panglima lawan — Eliminasi!');
      return;
    }
    const capturedArchers = findPincerCapturedArchers(G.boardPieces, mySide);
    if (capturedArchers.length){
      capturedArchers.forEach(ac=>{
        log(`[${sideLabel(mySide)}] Pemanah lawan di ${ac} tereliminasi (dikepung Prajurit)!`);
        delete G.boardPieces[ac];
      });
      renderBoard();
    }
    const usedVal = this.pool[this.activePoolIdx].value;
    this.pool[this.activePoolIdx].used = true;
    this.activePoolIdx = null;
    advanceTurn(mySide, usedVal);
  },
  revertOperation(reasonText){
    G.boardPieces = this.boardBeforeOperation;
    G.illegalPoints[this.side] = (G.illegalPoints[this.side]||0) + 1;
    const pts = G.illegalPoints[this.side];
    log(`[Ilegal] ${sideLabel(this.side)} (Bot): ${reasonText}. Jatah gerak diulang. Poin Ilegal: ${pts}/2.`);
    renderBoard();
    if (pts>=2){
      endGame(this.enemySide, `${sideLabel(this.side)} kena Poin Ilegal ke-2 — kalah otomatis.`);
      return;
    }
    setTimeout(()=>safeBotCall(()=>this.retryOperation()), 300);
  },
  retryOperation(){
    const idx = this.activePoolIdx;
    const threat = this.findThreatToOwnPanglima();
    const first = this.chooseBestMove(threat, idx);
    if (!first){
      this.pool[idx].used = true;
      this.activePoolIdx = null;
      advanceTurn(this.side, this.pool[idx].value);
      return;
    }
    this.applyMove(first.src, first.dest, first.cost);
    if (G.gameEnded) return;
    let leftover = first.value - first.cost;
    if (leftover > 0){
      const second = first.secondMove || this.findMoveForBudget(leftover, this.findThreatToOwnPanglima(), first.dest, G.boardPieces);
      if (second){
        this.applyMove(second.src, second.dest, second.cost);
        if (G.gameEnded) return;
      }
    }
    this.finalizeOperation();
  },

  // ---------------- giliran bertempur ----------------
  takeBattleTurn(){
    if (G.phase!=='battle' || G.activeSide!==this.side) return;
    this.ensurePoolForCurrentRound();

    const threat = this.findThreatToOwnPanglima();
    if (threat){
      const rescue = this.findBestNeutralizingMove();
      if (rescue){
        this.beginOperation(rescue.poolIdx);
        this.applyMove(rescue.src, rescue.dest, rescue.cost);
        if (G.gameEnded) return;
        let leftover = rescue.value - rescue.cost;
        if (leftover > 0){
          const second = this.findMoveForBudget(leftover, this.findThreatToOwnPanglima(), rescue.dest, G.boardPieces);
          if (second){
            this.applyMove(second.src, second.dest, second.cost);
            if (G.gameEnded) return;
          }
        }
        this.finalizeOperation();
        return;
      }
      // Tak ada gerakan yang bisa menyelamatkan Panglima -- lanjut sbg usaha terbaik terakhir.
    }
    this.executeBestAvailableMove();
  },

  // Cari SEMUA kemungkinan gerakan yang membuat Panglima sendiri TIDAK LAGI kena garis
  // Pemanah musuh, lalu pilih yang terbaik. Ini gerbang wajib (hard gate), bukan sekadar
  // bonus skor.
  findBestNeutralizingMove(){
    const ownPieces = Object.entries(G.boardPieces).filter(([c,p])=>p.side===this.side);
    let best = null;
    this.pool.forEach((slot, idx)=>{
      if (slot.used) return;
      ownPieces.forEach(([cell,piece])=>{
        const moves = movesForPiece(G.boardPieces, this.side, cell, slot.value, G.markasCell);
        moves.forEach(m=>{
          const simulated = {...G.boardPieces};
          delete simulated[cell];
          simulated[m.dest] = piece;
          if (pemanahHasLineToEnemyPanglima(simulated, this.enemySide)) return; // masih/tetap bahaya
          const score = this.evaluateMove(this.side, G.boardPieces, cell, piece, m, null);
          if (!best || score > best.score){
            best = { src:cell, dest:m.dest, poolIdx:idx, value:slot.value, cost:m.cost, score };
          }
        });
      });
    });
    return best;
  },

  executeBestAvailableMove(){
    const threat = this.findThreatToOwnPanglima();
    const first = this.chooseBestMove(threat);
    if (!first){
      const freeIdx = this.pool.findIndex(s=>!s.used);
      if (freeIdx>=0){
        this.pool[freeIdx].used = true;
        log(`[${sideLabel(this.side)}/Bot] tidak menemukan gerakan legal sama sekali — Jatah Gerak tetap dianggap terpakai.`);
        advanceTurn(this.side, this.pool[freeIdx].value);
      } else {
        advanceTurn(this.side, null);
      }
      return;
    }
    this.beginOperation(first.poolIdx);
    this.applyMove(first.src, first.dest, first.cost);
    if (G.gameEnded) return;

    let leftover = first.value - first.cost;
    if (leftover > 0){
      const second = first.secondMove || this.findMoveForBudget(leftover, this.findThreatToOwnPanglima(), first.dest, G.boardPieces);
      if (second){
        this.applyMove(second.src, second.dest, second.cost);
        if (G.gameEnded) return;
      }
    }
    this.finalizeOperation();
  },

  // Nilai maksimum satu Jatah Gerak tunggal (lihat DB_ATAS/DB_BAWAH — sekarang rentang
  // 1-4). Dipakai buat membatasi enumerasi & sbg batas jarak ancaman.
  MAX_SINGLE_MOVE_VALUE: 4,
  LOOKAHEAD_BEAM_WIDTH: 10,
  LOOKAHEAD_WEIGHT: 0.6,

  // Cari gerakan terbaik utk SISA langkah (leftover) dari Jatah Gerak yg sedang dipakai.
  findMoveForBudget(maxSteps, threat, excludeSrc, board){
    board = board || G.boardPieces;
    const ownPieces = Object.entries(board).filter(([c,p])=>p.side===this.side && c!==excludeSrc);
    let best = null;
    ownPieces.forEach(([cell,piece])=>{
      const moves = movesForPiece(board, this.side, cell, maxSteps, G.markasCell);
      moves.forEach(m=>{
        const score = this.evaluateMove(this.side, board, cell, piece, m, threat);
        if (!best || score > best.score) best = { src:cell, dest:m.dest, cost:m.cost, score };
      });
    });
    return best;
  },

  // Kandidat gerakan pertama utk Operasi ini. `restrictToIdx` (opsional) membatasi
  // pencarian ke SATU slot pool tertentu saja -- dipakai saat mengulang Operasi
  // pasca Poin Ilegal (jatah gerak yg sama, bukan pilih slot baru).
  chooseBestMove(threat, restrictToIdx=null){
    const ownPieces = Object.entries(G.boardPieces).filter(([c,p])=>p.side===this.side);
    const candidates = [];
    this.pool.forEach((slot, idx)=>{
      if (slot.used) return;
      if (restrictToIdx!==null && idx!==restrictToIdx) return;
      ownPieces.forEach(([cell,piece])=>{
        const moves = movesForPiece(G.boardPieces, this.side, cell, slot.value, G.markasCell);
        moves.forEach(m=>{
          const score = this.evaluateMove(this.side, G.boardPieces, cell, piece, m, threat);
          candidates.push({ src:cell, dest:m.dest, poolIdx:idx, value:slot.value, cost:m.cost, score,
            isMarkasWin: piece.type==='PL' && m.dest===G.markasCell[this.enemySide] });
        });
      });
    });
    if (!candidates.length) return null;

    // Kemenangan instan (Panglima nginjek Markas musuh) selalu langsung diambil.
    const instantWin = candidates.find(c=>c.isMarkasWin);
    if (instantWin) return instantWin;

    candidates.sort((a,b)=>b.score-a.score);
    const beam = candidates.slice(0, this.LOOKAHEAD_BEAM_WIDTH);

    let best = null;
    beam.forEach(cand=>{
      const evaluated = this.evaluateCandidateWithLookahead(cand);
      if (!best || evaluated.finalScore > best.finalScore) best = evaluated;
    });
    return best || beam[0];
  },

  // Simulasikan kandidat + gerakan pelengkap (kalau ada sisa nilai), lalu estimasi
  // balasan TERBAIK lawan. Kalau balasan lawan bisa langsung menang (Markas atau
  // sejajar Pemanah), kandidat ini DIVETO.
  evaluateCandidateWithLookahead(cand){
    const boardAfterFirst = {...G.boardPieces};
    const movingPiece = boardAfterFirst[cand.src];
    delete boardAfterFirst[cand.src];
    boardAfterFirst[cand.dest] = movingPiece;

    let comboScore = cand.score;
    let secondMove = null;
    const leftover = cand.value - cand.cost;
    if (leftover > 0){
      const threatAfterFirst = pemanahHasLineToEnemyPanglima(boardAfterFirst, this.enemySide);
      const second = this.findMoveForBudget(leftover, threatAfterFirst, cand.dest, boardAfterFirst);
      if (second){
        secondMove = second;
        comboScore += second.score;
        const movingPiece2 = boardAfterFirst[second.src];
        delete boardAfterFirst[second.src];
        boardAfterFirst[second.dest] = movingPiece2;
      }
    }

    // Veto keras: jangan sampai Operasi ini berakhir dgn Panglima sendiri kena garis
    // Pemanah musuh, atau Celah Wajib kelanggar (akan di-revert & kena Poin Ilegal).
    const selfBlunder = pemanahHasLineToEnemyPanglima(boardAfterFirst, this.enemySide);
    const sealPL = wouldSealOwnPanglima(boardAfterFirst, this.side);
    const sealMK = wouldSealOwnMarkas(boardAfterFirst, this.side, G.markasCell[this.side]);
    if (selfBlunder || sealPL || sealMK){
      return { ...cand, secondMove, finalScore: -Infinity };
    }

    const reply = this.estimateBestReply(boardAfterFirst, this.enemySide);
    const finalScore = reply.isWin ? -Infinity : comboScore - this.LOOKAHEAD_WEIGHT*Math.max(0, reply.score);
    return { ...cand, secondMove, finalScore };
  },

  // Estimasi balasan TERBAIK yg mungkin diambil `side` di papan `board`.
  estimateBestReply(board, side){
    const pieces = Object.entries(board).filter(([c,p])=>p.side===side);
    let best = { score: -Infinity, isWin:false };
    pieces.forEach(([cell,piece])=>{
      const moves = movesForPiece(board, side, cell, this.MAX_SINGLE_MOVE_VALUE, G.markasCell);
      moves.forEach(m=>{
        const score = this.evaluateMove(side, board, cell, piece, m, null);
        const isWin = piece.type==='PL' && m.dest===G.markasCell[side==='p1'?'p2':'p1'];
        if (score > best.score) best = { score, isWin, src:cell, dest:m.dest };
      });
    });
    return best;
  },

  // Evaluasi generik utk `move` (dari `src`, bidak `piece`) di papan `board`, dari
  // sudut pandang `mySide`. Semua akses papan lewat parameter `board` (bukan
  // G.boardPieces langsung) supaya valid dipakai atas papan hipotetis/simulasi.
  evaluateMove(mySide, board, src, piece, move, threat){
    const enemySide = mySide==='p1' ? 'p2' : 'p1';
    const enemyPlEntry = Object.entries(board).find(([c,p])=>p.side===enemySide&&p.type==='PL');
    const ownPlEntry = Object.entries(board).find(([c,p])=>p.side===mySide&&p.type==='PL');
    let score = Math.random()*3; // jitter kecil biar variatif antar game

    if (piece.type==='PL' && move.dest===G.markasCell[enemySide]) return 1e7; // menang instan

    // --- Keamanan universal: jangan biarkan gerakan ini expose Panglima sendiri ---
    if (ownPlEntry){
      const simulated = {...board};
      delete simulated[src];
      simulated[move.dest] = piece;
      if (pemanahHasLineToEnemyPanglima(simulated, enemySide)) score -= 3000;
    }

    // --- Bertahan: prioritas kalau Panglima sendiri sedang terancam ---
    if (threat){
      const blocksPath = isBetweenOnLine(threat.archerCell, move.dest, threat.targetCell);
      if (blocksPath) score += 800;
      if (piece.type==='PL'){
        const simulated = {...board}; delete simulated[src]; simulated[move.dest]=piece;
        if (!pemanahHasLineToEnemyPanglima(simulated, enemySide)) score += 700; // Panglima kabur dari garis
      }
    }

    // --- Menyerang lewat Pemanah: dekatkan & sejajarkan LURUS (row/kolom sama,
    // gak diagonal) ke Panglima musuh, maks 3 petak ---
    if (piece.type==='PM' && enemyPlEntry){
      const pCell = enemyPlEntry[0];
      const dBefore = manhattan(src, pCell);
      const dAfter = manhattan(move.dest, pCell);
      score += (dBefore-dAfter)*10;
      const dist = straightDistance(move.dest, pCell);
      if (dist!==null && dist<=3){
        score += 25;
        const boardAfter = {...board}; delete boardAfter[src]; boardAfter[move.dest] = piece;
        if (lineOfSightClear(boardAfter, move.dest, pCell, enemySide)) score += 60; // siap eksekusi giliran depan
      }
    }
    // --- Panglima: kalau gak lagi terancam, condong maju ke Markas musuh, manfaatin
    // Petak Aman, & hindari bahaya Pemanah ---
    if (piece.type==='PL' && ownPlEntry){
      if (SAFE_CELLS.has(move.dest)) score += 120; // nilai strategis "kamp aman"
      if (!threat){
        const enemyMarkas = G.markasCell[enemySide];
        if (enemyMarkas){
          const dBefore = manhattan(src, enemyMarkas);
          const dAfter = manhattan(move.dest, enemyMarkas);
          score += (dBefore-dAfter)*8;
        }
        score -= this.panglimaDangerScore(board, move.dest, enemySide);
      }
    }
    // --- Penjaga: condong menjaga area dekat Panglima sendiri ---
    if ((piece.type==='PH'||piece.type==='PV') && ownPlEntry){
      const dNow = manhattan(move.dest, ownPlEntry[0]);
      score += Math.max(0, 6-dNow);
    }
    // --- Prajurit: cari posisi kepung ke Pemanah musuh. Kalau Pemanah lagi di
    // baris/kolom ujung, salah satu sisi otomatis "tembok" -- cukup 1 Prajurit di
    // sisi yg masih di papan buat trigger, jadi posisi itu dinilai lebih tinggi. ---
    if (piece.type==='PJ'){
      Object.entries(board).forEach(([ac,ap])=>{
        if (ap.side!==enemySide || ap.type!=='PM') return;
        const ar=rOf(ac), acC=cOf(ac);
        const pairs = [ [[ar-1,acC],[ar+1,acC]], [[ar,acC-1],[ar,acC+1]] ];
        pairs.forEach(([[r1,c1],[r2,c2]])=>{
          const in1=inBoard(r1,c1), in2=inBoard(r2,c2);
          if (in1 && move.dest===cellId(r1,c1)) score += (in2 ? 40 : 70); // sisi tembok = lebih gampang, lebih diprioritasin
          if (in2 && move.dest===cellId(r2,c2)) score += (in1 ? 40 : 70);
        });
      });
      const simulated = {...board}; delete simulated[src]; simulated[move.dest]=piece;
      if (findPincerCapturedArchers(simulated, mySide).length) score += 500; // langsung menuntaskan kepungan
    }
    return score;
  },

  panglimaDangerScore(board, cell, enemySide){
    if (SAFE_CELLS.has(cell)) return 0; // kebal total di Petak Aman
    const enemyArchers = Object.entries(board).filter(([c,p])=>p.side===enemySide&&p.type==='PM');
    let danger = 0;
    enemyArchers.forEach(([ac])=>{
      const d = straightDistance(ac, cell);
      if (d!==null && d<=3) danger += 25;
    });
    return danger;
  },

};

function shuffle(arr){
  const a = [...arr];
  for (let i=a.length-1;i>0;i--){
    const j = Math.floor(Math.random()*(i+1));
    [a[i],a[j]] = [a[j],a[i]];
  }
  return a;
}
function manhattan(cellA, cellB){
  return Math.abs(rOf(cellA)-rOf(cellB)) + Math.abs(cOf(cellA)-cOf(cellB));
}
function isBetweenOnLine(a, mid, b){
  const ra=rOf(a), ca=cOf(a), rm=rOf(mid), cm=cOf(mid), rb=rOf(b), cb=cOf(b);
  if (ra===rb){
    if (rm!==ra) return false;
    return (cm>Math.min(ca,cb) && cm<Math.max(ca,cb));
  }
  if (ca===cb){
    if (cm!==ca) return false;
    return (rm>Math.min(ra,rb) && rm<Math.max(ra,rb));
  }
  if (Math.abs(ra-rb)===Math.abs(ca-cb)){ // diagonal murni
    const stepR = rb>ra?1:-1, stepC = cb>ca?1:-1;
    let r=ra+stepR, c=ca+stepC;
    while (r!==rb || c!==cb){
      if (r===rm && c===cm) return true;
      r+=stepR; c+=stepC;
    }
  }
  return false;
}
if (typeof window !== 'undefined') window.Bot = Bot;
