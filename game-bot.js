'use strict';

const Bot = {
  side: 'p2', enemySide: 'p1',
  bawahVal: null,
  pool: [],

  setSide(side){
    this.side = side;
    this.enemySide = side==='p1' ? 'p2' : 'p1';
  },

  init(){
    const val = this.pickOwnPublicValue();
    if (this.side==='p1') G.sharedAtasVal = val; else G.sharedBawahVal = val;
    G.peerReadyValue = true;
  },

  pickOwnPublicValue(){
    const vals = [4,5,6];
    return vals[Math.floor(Math.random()*vals.length)];
  },

  pickOwnSplit(){
    const topOptions = DB_ATAS[G.sharedAtasVal];
    const bottomOptions = DB_BAWAH[G.sharedBawahVal];
    const topSplit = [...topOptions[Math.floor(Math.random()*topOptions.length)]];
    const bottomSplit = [...bottomOptions[Math.floor(Math.random()*bottomOptions.length)]];
    this.pool = [...topSplit, ...bottomSplit].map(v=>({value:v, used:false}));
  },

  onHumanMessage(msg){
    if (msg.type === 'valueReady'){
      if (msg.side==='p1') G.sharedAtasVal = msg.value; else G.sharedBawahVal = msg.value;
      this.pickOwnSplit();
      G.peerReadySplit = true;
      checkBothValueReady();
    }
  },

  takePlacementTurn(){
    if (G.phase!=='setupPlacement' || currentPlacementSide()!==this.side) return;
    const sub = placementSubPhase(this.side);
    if (sub==='markas'){
      const cell = this.pickMarkasCell();
      if (!cell) return;
      handleMessage({type:'markMarkas', side:this.side, cell});
      return;
    }
    const remaining = remainingTypesForSide(this.side);
    const mustBePLFirst = !G.placedTypesBySide[this.side].includes('PL');
    const type = mustBePLFirst ? 'PL' : remaining[Math.floor(Math.random()*remaining.length)];
    const cell = this.pickPlacementCell(type);
    if (!cell) return;
    handleMessage({type:'place', side:this.side, pieceType:type, cell});
  },

  pickMarkasCell(){
    const backRow = backRowOf(this.side);
    const empties = [];
    for (let c=1;c<=COLS;c++){ const cell=cellId(backRow,c); if (!G.boardPieces[cell]) empties.push(cell); }
    return empties[Math.floor(Math.random()*empties.length)] || null;
  },

  pickPlacementCell(type){
    const isEmpty = (cell)=>!G.boardPieces[cell];
    const isSafe = (cell)=>{
      if (type!=='PH' && type!=='PV' && type!=='PJ') return true;
      const testBoard = {...G.boardPieces, [cell]: {type, side:this.side}};
      return !wouldSealOwnPanglima(testBoard, this.side);
    };
    const backRow = backRowOf(this.side);
    const midRow = this.side==='p1' ? 1 : ROWS.length-2;
    const frontRow = this.side==='p1' ? 2 : 4;
    const leavesMarkasRoom = (cell)=>{
      if (rOf(cell)!==backRow) return true;
      const testBoard = {...G.boardPieces, [cell]: {type, side:this.side}};
      return backRowHasEmptyCell(this.side, testBoard);
    };

    const shuffleArr = (arr) => [...arr].sort(() => Math.random() - 0.5);

    if (type==='PL' || type==='PM'){
      for (const c of shuffleArr(Array.from({length:COLS},(_,i)=>i+1))){ const cell=cellId(backRow,c); if (isEmpty(cell)) return cell; }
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
    for (const cell of shuffleArr([...preferred, ...all])){
      if (isEmpty(cell) && isSafe(cell) && leavesMarkasRoom(cell)) return cell;
    }
    for (const cell of shuffleArr(all)) if (isEmpty(cell) && leavesMarkasRoom(cell)) return cell;
    for (const cell of shuffleArr(all)) if (isEmpty(cell)) return cell;
    return null;
  },

  handleRoundTransition(){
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
      renderBoard();
      endGame(mySide, 'Pemanah berhasil sejajar bersih ke Panglima lawan — Eliminasi!');
      return;
    }
    const capturedGuards = findPincerCapturedGuards(G.boardPieces, mySide);
    if (capturedGuards.length){
      capturedGuards.forEach(gc=>{
        log(`[${sideLabel(mySide)}] Penjaga lawan di ${gc} tereliminasi (dikepung 2 Prajurit)!`);
        delete G.boardPieces[gc];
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
    }
    this.executeBestAvailableMove();
  },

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

  MAX_SINGLE_MOVE_VALUE: 4,
  LOOKAHEAD_BEAM_WIDTH: 10,
  LOOKAHEAD_WEIGHT: 0.6,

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
      const second = this.findMoveForBudget(leftover, threatAfterFirst, cand.dest, boardAfterFirst);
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

  evaluateMove(side, board, src, piece, move, threat){
    let score = 0;
    const enemyMarkas = G.markasCell[otherSide(side)];
    if (piece.type === 'PL' && move.dest === enemyMarkas) return 10000;

    const targetPiece = board[move.dest];
    if (targetPiece && targetPiece.side !== side){
      if (targetPiece.type === 'PJ') score += 120;
    }

    if (piece.type === 'PL'){
      const rDest = rOf(move.dest), cDest = cOf(move.dest);
      const rTarget = rOf(enemyMarkas), cTarget = cOf(enemyMarkas);
      const dist = Math.abs(rDest - rTarget) + Math.abs(cDest - cTarget);
      score += (14 - dist) * 10;
    }

    if (piece.type === 'PM'){
      const enemyPL = Object.entries(board).find(([c,p])=>p.side!==side && p.type==='PL');
      if (enemyPL){
        const simBoard = {...board};
        delete simBoard[src];
        simBoard[move.dest] = piece;
        if (lineOfSightClear(simBoard, move.dest, enemyPL[0], otherSide(side))){
          score += 500;
        }
      }
    }
    return score;
  },

  estimateBestReply(board, side){
    const ownPieces = Object.entries(board).filter(([c,p])=>p.side===side);
    let maxScore = -100;
    let isWin = false;
    ownPieces.forEach(([cell, piece]) => {
      const moves = movesForPiece(board, side, cell, 4, G.markasCell);
      moves.forEach(m => {
        if (piece.type==='PL' && m.dest===G.markasCell[otherSide(side)]) isWin = true;
        const sc = this.evaluateMove(side, board, cell, piece, m, null);
        if (sc > maxScore) maxScore = sc;
      });
    });
    return { score: maxScore, isWin };
  }
};
