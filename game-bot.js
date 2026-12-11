'use strict';
const Bot = {
  side: 'p2', enemySide: 'p1',
  bawahVal: 6,
  pool: [],
  comboCycle: 0,

  setSide(side){
    this.side = side;
    this.enemySide = side==='p1' ? 'p2' : 'p1';
  },

  init(){
    G.sharedAtasVal = 6;
    G.sharedBawahVal = 6;
    const seed = ensureComboSeed();
    this.comboCycle = 0;
    this.pool = generateSharedComboValues(seed, this.comboCycle).map(v=>({value:v, used:false}));
    G.peerReadyValue = true;
    G.peerReadySplit = true;
  },

  onHumanMessage(msg){
    if (msg.type === 'readyStart' && msg.seed){
      G.comboSeed = msg.seed;
      this.pool = generateSharedComboValues(G.comboSeed, this.comboCycle).map(v=>({value:v, used:false}));
      G.peerReadyValue = true;
      G.peerReadySplit = true;
      checkBothReadyStart();
    }
  },

  takePlacementTurn(){
    if (G.phase!=='setupPlacement' || currentPlacementSide()!==this.side) return;
    const kind = placementStepKind(this.side);
    if (kind==='MARKAS'){
      const cell = this.pickMarkasCell();
      if (!cell) return;
      handleMessage({type:'markMarkas', side:this.side, cell});
      return;
    }
    const cell = this.pickPlacementCell(kind);
    if (!cell) return;
    handleMessage({type:'place', side:this.side, pieceType:kind, cell});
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
      if (type!=='PG' && type!=='PJ') return true;
      const testBoard = {...G.boardPieces, [cell]: {type, side:this.side}};
      return !wouldSealOwnPanglima(testBoard, this.side);
    };
    const backRow = backRowOf(this.side);
    const midRow = this.side==='p1' ? 1 : ROWS.length-2;
    const frontRow = this.side==='p1' ? 2 : 4;

    if (type==='PL' || type==='PM'){
      for (const c of shuffle(Array.from({length:COLS},(_,i)=>i+1))){ const cell=cellId(backRow,c); if (isEmpty(cell)) return cell; }
    }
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

  handleRoundTransition(){
    if (!this.pool.length || this.pool.every(s=>s.used)){
      this.ensurePoolForCurrentRound();
    }
    G.roundReadyPeer = true;
    checkBothRoundReady();
  },

  ensurePoolForCurrentRound(){
    if (!this.pool.length || this.pool.every(s=>s.used)){
      this.comboCycle = Math.max(this.comboCycle, G.comboCycle || 0);
      this.pool = generateSharedComboValues(ensureComboSeed(), this.comboCycle).map(v=>({value:v, used:false}));
    }
  },

  findThreatToOwnPanglima(board){
    board = board || G.boardPieces;
    return pemanahHasLineToEnemyPanglima(board, this.enemySide);
  },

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
      this.ensurePoolForCurrentRound();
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
    this.ensurePoolForCurrentRound();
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
    const poolVal = this.pool[idx]?.value ?? null;
    const threat = this.findThreatToOwnPanglima();
    const first = this.chooseBestMove(threat, idx);
    if (!first){
      this.pool[idx].used = true;
      this.activePoolIdx = null;
      this.ensurePoolForCurrentRound();
      advanceTurn(this.side, poolVal);
      return;
    }
    this.applyMove(first.src, first.dest, first.cost);
    if (G.gameEnded) return;
    let leftover = first.value - first.cost;
    if (leftover > 0){
      const second = first.secondMove || this.findMoveForBudget(leftover, this.findThreatToOwnPanglima(), first.dest, G.boardPieces, poolVal);
      if (second){
        this.applyMove(second.src, second.dest, second.cost);
        if (G.gameEnded) return;
      }
    }
    this.finalizeOperation();
  },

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
          const second = this.findMoveForBudget(leftover, this.findThreatToOwnPanglima(), rescue.dest, G.boardPieces, rescue.value);
          if (second){
            this.applyMove(second.src, second.dest, second.cost);
            if (G.gameEnded) return;
          }
        }
        this.finalizeOperation();
        return;
      }
    }
    this.executeBestAvailableMove();
  },

  findBestNeutralizingMove(){
    const ownPieces = Object.entries(G.boardPieces).filter(([c,p])=>p.side===this.side);
    let best = null;
    this.pool.forEach((slot, idx)=>{
      if (slot.used) return;
      ownPieces.forEach(([cell,piece])=>{
        const moves = movesForPiece(G.boardPieces, this.side, cell, slot.value, G.markasCell, slot.value);
        moves.forEach(m=>{
          const simulated = {...G.boardPieces};
          delete simulated[cell];
          simulated[m.dest] = piece;
          if (pemanahHasLineToEnemyPanglima(simulated, this.enemySide)) return;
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
        this.ensurePoolForCurrentRound();
        log(`[${sideLabel(this.side)}/Bot] tidak menemukan gerakan legal sama sekali — Jatah Gerak tetap dianggap terpakai.`);
        advanceTurn(this.side, this.pool[freeIdx]?.value ?? null);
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
      const second = first.secondMove || this.findMoveForBudget(leftover, this.findThreatToOwnPanglima(), first.dest, G.boardPieces, first.value);
      if (second){
        this.applyMove(second.src, second.dest, second.cost);
        if (G.gameEnded) return;
      }
    }
    this.finalizeOperation();
  },

  MAX_SINGLE_MOVE_VALUE: 4,
  LOOKAHEAD_BEAM_WIDTH: 10,
  LOOKAHEAD_WEIGHT: 0.6,

  findMoveForBudget(maxSteps, threat, excludeSrc, board, poolValue=null){
    board = board || G.boardPieces;
    const ownPieces = Object.entries(board).filter(([c,p])=>p.side===this.side && c!==excludeSrc);
    let best = null;
    ownPieces.forEach(([cell,piece])=>{
      const moves = movesForPiece(board, this.side, cell, maxSteps, G.markasCell, poolValue);
      moves.forEach(m=>{
        const score = this.evaluateMove(this.side, board, cell, piece, m, threat);
        if (!best || score > best.score) best = { src:cell, dest:m.dest, cost:m.cost, score };
      });
    });
    return best;
  },

  chooseBestMove(threat, restrictToIdx=null){
    const ownPieces = Object.entries(G.boardPieces).filter(([c,p])=>p.side===this.side);
    const candidates = [];
    this.pool.forEach((slot, idx)=>{
      if (slot.used) return;
      if (restrictToIdx!==null && idx!==restrictToIdx) return;
      ownPieces.forEach(([cell,piece])=>{
        const moves = movesForPiece(G.boardPieces, this.side, cell, slot.value, G.markasCell, slot.value);
        moves.forEach(m=>{
          const score = this.evaluateMove(this.side, G.boardPieces, cell, piece, m, threat);
          candidates.push({ src:cell, dest:m.dest, poolIdx:idx, value:slot.value, cost:m.cost, score,
            isMarkasWin: piece.type==='PL' && m.dest===G.markasCell[this.enemySide] });
        });
      });
    });
    if (!candidates.length) return null;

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
      const second = this.findMoveForBudget(leftover, threatAfterFirst, cand.dest, boardAfterFirst, cand.value);
      if (second){
        secondMove = second;
        comboScore += second.score;
        const movingPiece2 = boardAfterFirst[second.src];
        delete boardAfterFirst[second.src];
        boardAfterFirst[second.dest] = movingPiece2;
      }
    }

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

  estimateBestReply(board, side){
    const pieces = Object.entries(board).filter(([c,p])=>p.side===side);
    let best = { score: -Infinity, isWin:false };
    pieces.forEach(([cell,piece])=>{
      const moves = movesForPiece(board, side, cell, this.MAX_SINGLE_MOVE_VALUE, G.markasCell, 1);
      moves.forEach(m=>{
        const score = this.evaluateMove(side, board, cell, piece, m, null);
        const isWin = piece.type==='PL' && m.dest===G.markasCell[side==='p1'?'p2':'p1'];
        if (score > best.score) best = { score, isWin, src:cell, dest:m.dest };
      });
    });
    return best;
  },

  evaluateMove(mySide, board, src, piece, move, threat){
    const enemySide = mySide==='p1' ? 'p2' : 'p1';
    const enemyPlEntry = Object.entries(board).find(([c,p])=>p.side===enemySide&&p.type==='PL');
    const ownPlEntry = Object.entries(board).find(([c,p])=>p.side===mySide&&p.type==='PL');
    let score = Math.random()*3;

    if (piece.type==='PL' && move.dest===G.markasCell[enemySide]) return 1e7;

    if (ownPlEntry){
      const simulated = {...board};
      delete simulated[src];
      simulated[move.dest] = piece;
      if (pemanahHasLineToEnemyPanglima(simulated, enemySide)) score -= 3000;
    }

    if (threat){
      const blocksPath = isBetweenOnLine(threat.archerCell, move.dest, threat.targetCell);
      if (blocksPath) score += 800;
      if (piece.type==='PL'){
        const simulated = {...board}; delete simulated[src]; simulated[move.dest]=piece;
        if (!pemanahHasLineToEnemyPanglima(simulated, enemySide)) score += 700;
      }
    }

    if (piece.type==='PM' && enemyPlEntry){
      const pCell = enemyPlEntry[0];
      const dBefore = manhattan(src, pCell);
      const dAfter = manhattan(move.dest, pCell);
      score += (dBefore-dAfter)*10;
      const dist = straightDistance(move.dest, pCell);
      if (dist!==null && dist<=3){
        score += 25;
        const boardAfter = {...board}; delete boardAfter[src]; boardAfter[move.dest] = piece;
        if (lineOfSightClear(boardAfter, move.dest, pCell, enemySide)) score += 60;
      }
    }

    if (piece.type==='PL' && ownPlEntry){
      if (SAFE_CELLS.has(move.dest)) score += 120;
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

    if ((piece.type==='PG' || piece.type==='PH' || piece.type==='PV') && ownPlEntry){
      const dNow = manhattan(move.dest, ownPlEntry[0]);
      score += Math.max(0, 6-dNow);
    }

    if (piece.type==='PJ'){
      Object.entries(board).forEach(([ac,ap])=>{
        if (ap.side!==enemySide || ap.type!=='PM') return;
        const ar=rOf(ac), acC=cOf(ac);
        const pairs = [ [[ar-1,acC],[ar+1,acC]], [[ar,acC-1],[ar,acC+1]] ];
        pairs.forEach(([[r1,c1],[r2,c2]])=>{
          const in1=inBoard(r1,c1), in2=inBoard(r2,c2);
          if (in1 && move.dest===cellId(r1,c1)) score += (in2 ? 40 : 70);
          if (in2 && move.dest===cellId(r2,c2)) score += (in1 ? 40 : 70);
        });
      });
      const simulated = {...board}; delete simulated[src]; simulated[move.dest]=piece;
      if (findPincerCapturedArchers(simulated, mySide).length) score += 500;
    }
    return score;
  },

  panglimaDangerScore(board, cell, enemySide){
    if (SAFE_CELLS.has(cell)) return 0;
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
  if (Math.abs(ra-rb)===Math.abs(ca-cb)){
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
