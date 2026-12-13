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
    } else if (msg.type === 'forcedShift'){
      if (G.forcedShiftQueue.length > 0 && G.forcedShiftQueue[0].piece.side === this.side){
        const cur = G.forcedShiftQueue[0];
        const targets = forcedShiftTargetsForPiece(G.boardPieces, cur.cell, G.markasCell, G.walls);
        if (targets.length){
          const dest = targets[0];
          const src = cur.cell;
          G.boardPieces[dest] = G.boardPieces[src];
          delete G.boardPieces[src];
          G.lastAnimatedCell = dest;
          recordMoveTrail(src, dest);
          playSfx('shift');
          G.forcedShiftQueue.shift();
          logShortMove(cur.piece.type, 1, dest);
          renderBoard();
          if (G.forcedShiftQueue.length === 0){
            finalizeOperationIfDone(cur.moverSide);
          } else {
            renderAll();
          }
        }
      }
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
    const isEmpty = (cell)=>!G.boardPieces[cell] && !G.walls[cell] && cell!==G.markasCell[this.side];
    const isSafe = (cell)=>{
      if (type!=='PG' && type!=='PJ') return true;
      const testBoard = {...G.boardPieces, [cell]: {type, side:this.side}};
      return !wouldSealOwnPanglima(testBoard, this.side, G.walls);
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
    return pemanahHasLineToEnemyPanglima(board, this.enemySide, G.walls);
  },

  beginOperation(idx){
    this.activePoolIdx = idx;
    this.boardBeforeOperation = (()=>{ const c={}; for(const k in G.boardPieces) c[k]={...G.boardPieces[k]}; return c; })();
    this.wallsBeforeOperation = (()=>{ const c={}; for(const k in G.walls) c[k]={...G.walls[k]}; return c; })();
  },

  applyMove(src, dest){
    handleMessage({type:'move', side:this.side, src, dest});
  },

  executeChainSteps(startSrc, startDest, poolIdx, maxSteps){
    const slotVal = this.pool[poolIdx].value;
    let curCell = startDest;
    let spent = moveCostForPiece(G.boardPieces[startSrc]?.type || 'PL', startSrc, startDest);
    if (spent <= 0) spent = 1;

    this.applyMove(startSrc, startDest);
    if (G.gameEnded) return;

    while (spent < slotVal){
      const movedPiece = G.boardPieces[curCell];
      if (!movedPiece) break;
      const rem = slotVal - spent;
      const nextMoves = movesForPiece(G.boardPieces, this.side, curCell, rem, G.markasCell, slotVal, G.walls);
      if (!nextMoves.length) break;

      const threat = this.findThreatToOwnPanglima();
      let bestNext = null;
      for (const m of nextMoves){
        const sim = {...G.boardPieces};
        delete sim[curCell];
        sim[m.dest] = movedPiece;
        if (pemanahHasLineToEnemyPanglima(sim, this.enemySide, G.walls)) continue;
        if (wouldSealOwnPanglima(sim, this.side, G.walls)) continue;
        const sc = this.evaluateMove(this.side, G.boardPieces, curCell, movedPiece, m, threat);
        if (!bestNext || sc > bestNext.score) bestNext = { dest: m.dest, cost: m.cost, score: sc };
      }
      if (!bestNext) break;

      const prevCell = curCell;
      curCell = bestNext.dest;
      spent += bestNext.cost;
      this.applyMove(prevCell, curCell);
      if (G.gameEnded) return;
    }

    if (G.boardPieces[curCell]?.type === 'PG') this.resolveBotForcedShifts();
    this.finalizeOperation();
  },

  resolveBotForcedShifts(){
    const trapped = findEnemyPiecesInGuardZone(G.boardPieces, this.side);
    trapped.forEach(item=>{
      const targets = forcedShiftTargetsForPiece(G.boardPieces, item.cell, G.markasCell, G.walls);
      if (targets.length){
        const dest = targets[0];
        G.boardPieces[dest] = G.boardPieces[item.cell];
        delete G.boardPieces[item.cell];
        G.lastAnimatedCell = dest;
        handleMessage({ type:'forcedShift', side:item.piece.side, src:item.cell, dest });
      }
    });
  },

  tryReviveOwnArcher(){
    const hasArcher = Object.values(G.boardPieces).some(p=>p && p.side===this.side && p.type==='PM');
    if (hasArcher) return false;
    const spots = availableArcherReviveCellsNearPanglima(G.boardPieces, this.side, G.markasCell, G.walls);
    if (!spots.length) return false;
    const freeIdx = this.pool.findIndex(s=>!s.used);
    if (freeIdx < 0) return false;

    const chosenSpot = shuffle(spots)[0];
    this.beginOperation(freeIdx);
    G.boardPieces[chosenSpot] = { type:'PM', side:this.side };
    G.lastAnimatedCell = chosenSpot;
    handleMessage({ type:'archerRevive', side:this.side, cell:chosenSpot });
    this.finalizeOperation();
    return true;
  },

  finalizeOperation(){
    if (G.gameEnded) return;
    const mySide = this.side, enemySide = this.enemySide;
    const selfBlunder = pemanahHasLineToEnemyPanglima(G.boardPieces, enemySide, G.walls);
    const sealPL = wouldSealOwnPanglima(G.boardPieces, mySide, G.walls);
    const sealMK = wouldSealOwnMarkas(G.boardPieces, mySide, G.markasCell[mySide], G.walls);
    if (selfBlunder || sealPL || sealMK){
      const reason = selfBlunder ? 'blunder — Panglima kena garis Pemanah lawan'
        : (sealPL ? 'melanggar Celah Wajib (Panglima)' : 'melanggar Celah Wajib (Markas)');
      this.revertOperation(reason);
      return;
    }
    const win = pemanahHasLineToEnemyPanglima(G.boardPieces, mySide, G.walls);
    if (win){
      this.pool[this.activePoolIdx].used = true;
      this.activePoolIdx = null;
      this.ensurePoolForCurrentRound();
      renderBoard();
      endGame(mySide, 'Pemanah berada tepat 3 petak lurus dari Panglima lawan!');
      return;
    }
    const capturedArchers = findPincerCapturedArchers(G.boardPieces, mySide, G.walls);
    if (capturedArchers.length){
      capturedArchers.forEach(ac=>{
        log(`❌1${ac}`);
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
    G.walls = this.wallsBeforeOperation || {};
    G.illegalPoints[this.side] = (G.illegalPoints[this.side]||0) + 1;
    const pts = G.illegalPoints[this.side];
    log(`⚠️${pts}${G.markasCell[this.side] || 'A1'}`);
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
    this.executeChainSteps(first.src, first.dest, idx, poolVal);
  },

  takeBattleTurn(){
    if (G.phase!=='battle' || G.activeSide!==this.side) return;
    this.ensurePoolForCurrentRound();

    const threat = this.findThreatToOwnPanglima();
    if (threat){
      const rescue = this.findBestNeutralizingMove();
      if (rescue){
        this.beginOperation(rescue.poolIdx);
        this.executeChainSteps(rescue.src, rescue.dest, rescue.poolIdx, rescue.value);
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
        const moves = movesForPiece(G.boardPieces, this.side, cell, slot.value, G.markasCell, slot.value, G.walls);
        moves.forEach(m=>{
          const simulated = {...G.boardPieces};
          delete simulated[cell];
          simulated[m.dest] = piece;
          if (pemanahHasLineToEnemyPanglima(simulated, this.enemySide, G.walls)) return;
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
      if (this.tryReviveOwnArcher()) return;
      const freeIdx = this.pool.findIndex(s=>!s.used);
      if (freeIdx>=0){
        this.pool[freeIdx].used = true;
        this.ensurePoolForCurrentRound();
        advanceTurn(this.side, this.pool[freeIdx]?.value ?? null);
      } else {
        advanceTurn(this.side, null);
      }
      return;
    }
    this.beginOperation(first.poolIdx);
    this.executeChainSteps(first.src, first.dest, first.poolIdx, first.value);
  },

  MAX_SINGLE_MOVE_VALUE: 4,
  LOOKAHEAD_BEAM_WIDTH: 10,
  LOOKAHEAD_WEIGHT: 0.6,

  chooseBestMove(threat, restrictToIdx=null){
    const ownPieces = Object.entries(G.boardPieces).filter(([c,p])=>p.side===this.side);
    const candidates = [];
    this.pool.forEach((slot, idx)=>{
      if (slot.used) return;
      if (restrictToIdx!==null && idx!==restrictToIdx) return;
      ownPieces.forEach(([cell,piece])=>{
        const moves = movesForPiece(G.boardPieces, this.side, cell, slot.value, G.markasCell, slot.value, G.walls);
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

    const selfBlunder = pemanahHasLineToEnemyPanglima(boardAfterFirst, this.enemySide, G.walls);
    const sealPL = wouldSealOwnPanglima(boardAfterFirst, this.side, G.walls);
    const sealMK = wouldSealOwnMarkas(boardAfterFirst, this.side, G.markasCell[this.side], G.walls);
    if (selfBlunder || sealPL || sealMK){
      return { ...cand, finalScore: -Infinity };
    }

    const reply = this.estimateBestReply(boardAfterFirst, this.enemySide);
    const finalScore = reply.isWin ? -Infinity : cand.score - this.LOOKAHEAD_WEIGHT*Math.max(0, reply.score);
    return { ...cand, finalScore };
  },

  estimateBestReply(board, side){
    const pieces = Object.entries(board).filter(([c,p])=>p.side===side);
    let best = { score: -Infinity, isWin:false };
    pieces.forEach(([cell,piece])=>{
      const moves = movesForPiece(board, side, cell, this.MAX_SINGLE_MOVE_VALUE, G.markasCell, this.MAX_SINGLE_MOVE_VALUE, G.walls);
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
      if (pemanahHasLineToEnemyPanglima(simulated, enemySide, G.walls)) score -= 3000;
    }

    if (threat){
      const blocksPath = isBetweenOnLine(threat.archerCell, move.dest, threat.targetCell);
      if (blocksPath) score += 800;
      if (piece.type==='PL'){
        const simulated = {...board}; delete simulated[src]; simulated[move.dest]=piece;
        if (!pemanahHasLineToEnemyPanglima(simulated, enemySide, G.walls)) score += 700;
      }
    }

    if (piece.type==='PM' && enemyPlEntry){
      const pCell = enemyPlEntry[0];
      const dBefore = manhattan(src, pCell);
      const dAfter = manhattan(move.dest, pCell);
      score += (dBefore-dAfter)*10;
      const boardAfter = {...board}; delete boardAfter[src]; boardAfter[move.dest] = piece;
      if (lineOfSightClear(boardAfter, move.dest, pCell, enemySide, G.walls)) score += 10000;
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
      }
    }

    if (piece.type==='PG' && ownPlEntry){
      const dNow = manhattan(move.dest, ownPlEntry[0]);
      score += Math.max(0, 6-dNow);
    }

    if (piece.type==='PJ'){
      Object.entries(board).forEach(([ac,ap])=>{
        if (ap.side!==enemySide || ap.type!=='PM') return;
        const dBefore = manhattan(src, ac);
        const dAfter = manhattan(move.dest, ac);
        score += (dBefore - dAfter) * 14;
      });
      const simulated = {...board}; delete simulated[src]; simulated[move.dest]=piece;
      if (findPincerCapturedArchers(simulated, mySide, G.walls).length) score += 900;
    }
    return score;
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
  return false;
}
if (typeof window !== 'undefined') window.Bot = Bot;
