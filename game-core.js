'use strict';
/* =========================================================================
   EPTA — KODE RAJA — core game logic (REVISI v6)
   - Pemanah (PM): HANYA boleh bergerak jika opsi Jatah Gerak bernilai 1
     (tidak bisa pakai 2 atau angka lain). Gerak lurus 1-2 petak, biaya 1.
   - Kartu Domino selalu 6 & 6; kombinasi diacak bersama di awal (kedua
     pemain sama), lalu di-reset & diacak ulang begitu semua opsi habis.
   - Penjaga (PG): 1 per sisi; menjaga petak horizontal & vertikal sekitar
     (jarak 1), hanya bisa jalan diagonal 1 petak.
   ========================================================================= */

const ROWS = ['A','B','C','D','E','F','G'];
const COLS = 7;

const DB_ATAS = {
  4: [[4,2,1,1],[3,3,1,1],[3,2,2,1],[2,2,2,2]],
  5: [[4,4,1,1],[4,3,2,1],[4,2,2,2],[3,3,3,1],[3,3,2,2]],
  6: [[4,4,3,1],[4,4,2,2],[4,3,3,2],[3,3,3,3]],
};
const DB_BAWAH = {
  4: [[2,1,1]],
  5: [[3,1,1],[2,2,1]],
  6: [[4,1,1],[3,2,1],[2,2,2]],
};

const PIECE_TYPES = ['PL','PM','PG','PJ','PJ'];

function cellId(r,c){ return `${ROWS[r]}${c}`; }
function rOf(cell){ return ROWS.indexOf(cell[0]); }
function cOf(cell){ return parseInt(cell.slice(1)); }
function inBoard(r,c){ return r>=0 && r<ROWS.length && c>=1 && c<=COLS; }

function zoneOfRow(r){
  if (r<=2) return 'p1';
  if (r===3) return 'neutral';
  return 'p2';
}
function backRowOf(side){ return side==='p1' ? 0 : ROWS.length-1; }

function mulberry32(seedStr){
  let h = 2166136261 >>> 0;
  const s = String(seedStr);
  for (let i = 0; i < s.length; i++){
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  let a = h >>> 0;
  return function(){
    a |= 0;
    a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Acak kombinasi dari set 6 & 6 (gabungan DB_ATAS[6] + DB_BAWAH[6]) secara sinkron
function generateSharedComboValues(seedStr, cycleIdx=0){
  const rng = mulberry32(`${seedStr}::6-6-cycle::${cycleIdx}`);
  const topList = DB_ATAS[6];
  const botList = DB_BAWAH[6];
  const topPick = topList[Math.floor(rng() * topList.length)];
  const botPick = botList[Math.floor(rng() * botList.length)];
  const combined = [...topPick, ...botPick];
  for (let i = combined.length - 1; i > 0; i--){
    const j = Math.floor(rng() * (i + 1));
    [combined[i], combined[j]] = [combined[j], combined[i]];
  }
  return combined;
}

function isPathBlockedByAnyPiece(board, src, dest){
  let rStart=rOf(src), cStart=cOf(src), rEnd=rOf(dest), cEnd=cOf(dest);
  let stepR = rEnd>rStart?1:rEnd<rStart?-1:0;
  let stepC = cEnd>cStart?1:cEnd<cStart?-1:0;
  let r=rStart+stepR, c=cStart+stepC;
  while(r!==rEnd || c!==cEnd){
    if (board[cellId(r,c)]) return true;
    r+=stepR; c+=stepC;
  }
  return false;
}
function getPathCells(src,dest){
  let rStart=rOf(src), cStart=cOf(src), rEnd=rOf(dest), cEnd=cOf(dest);
  let stepR = rEnd>rStart?1:rEnd<rStart?-1:0;
  let stepC = cEnd>cStart?1:cEnd<cStart?-1:0;
  let r=rStart, c=cStart, cells=[];
  while(r!==rEnd || c!==cEnd){
    r+=stepR; c+=stepC;
    cells.push(cellId(r,c));
  }
  return cells;
}

function moveCost(src,dest){
  let rStart=rOf(src), cStart=cOf(src), rEnd=rOf(dest), cEnd=cOf(dest);
  const dr = rEnd-rStart, dc = cEnd-cStart;
  if (dr===0 && dc===0) return -1;
  if (dr===0 || dc===0) return Math.abs(dr)+Math.abs(dc);
  return -1;
}

function moveCostForPiece(pieceType, src, dest){
  const dr = rOf(dest)-rOf(src), dc = cOf(dest)-cOf(src);
  if (dr===0 && dc===0) return -1;

  if (pieceType==='PG'){
    if (Math.abs(dr)===1 && Math.abs(dc)===1) return 1;
    return -1;
  }

  const straight = moveCost(src,dest);
  if (pieceType==='PM'){
    if (straight>=1 && straight<=2) return 1;
    return -1;
  }

  if (straight>=1) return straight;
  if (pieceType==='PJ'){
    if (Math.abs(dr)===1 && Math.abs(dc)===1) return 1;
  }
  return -1;
}

function checkAuraBlockade(board, targetCell, side){
  const tr = rOf(targetCell), tc = cOf(targetCell);
  for (const key in board){
    const p = board[key];
    if (p.side !== side) continue;
    const pr = rOf(key), pc = cOf(key);
    if (p.type==='PG'){
      const sameRowAdj = pr===tr && Math.abs(pc-tc)===1;
      const sameColAdj = pc===tc && Math.abs(pr-tr)===1;
      if (sameRowAdj || sameColAdj) return true;
    }
    if (p.type==='PH' && pr===tr && Math.abs(pc-tc)===1) return true;
    if (p.type==='PV' && pc===tc && Math.abs(pr-tr)===1) return true;
  }
  return false;
}

const SAFE_CELLS = new Set(['B2','B4','B6','D2','D4','D6','F2','F4','F6']);

function straightDistance(a,b){
  const dr = rOf(b)-rOf(a), dc = cOf(b)-cOf(a);
  if (dr===0 && dc===0) return 0;
  if (dr===0) return Math.abs(dc);
  if (dc===0) return Math.abs(dr);
  return null;
}

function lineOfSightClear(board, fromCell, toCell, defenderSide){
  const dist = straightDistance(fromCell, toCell);
  if (dist===null || dist<1 || dist>3) return false;
  if (SAFE_CELLS.has(toCell)) return false;
  if (isPathBlockedByAnyPiece(board, fromCell, toCell)) return false;
  const cells = getPathCells(fromCell, toCell);
  for (let i=0;i<cells.length-1;i++){
    if (checkAuraBlockade(board, cells[i], defenderSide)) return false;
  }
  return true;
}

function pemanahHasLineToEnemyPanglima(board, attackerSide){
  const defenderSide = attackerSide==='p1' ? 'p2' : 'p1';
  const archers = Object.entries(board).filter(([c,p])=>p.side===attackerSide && p.type==='PM');
  const plEntry = Object.entries(board).find(([c,p])=>p.side===defenderSide && p.type==='PL');
  if (!plEntry) return null;
  const targetCell = plEntry[0];
  for (const [ac] of archers){
    if (lineOfSightClear(board, ac, targetCell, defenderSide)) return { archerCell:ac, targetCell };
  }
  return null;
}

function raySealedByOwn(board, fromCell, dr, dc, side){
  const r = rOf(fromCell)+dr, c = cOf(fromCell)+dc;
  if (!inBoard(r,c)) return true;
  const cell = cellId(r,c);
  const occ = board[cell];
  return (occ && occ.side===side) || checkAuraBlockade(board, cell, side);
}
const DIRS4 = [[0,1],[0,-1],[1,0],[-1,0]];

function wouldSealOwnPanglima(board, side){
  const entry = Object.entries(board).find(([c,p])=>p.side===side && p.type==='PL');
  if (!entry) return false;
  return DIRS4.every(([dr,dc])=>raySealedByOwn(board, entry[0], dr, dc, side));
}

function wouldSealOwnMarkas(board, side, markasCell){
  if (!markasCell) return false;
  return DIRS4.every(([dr,dc])=>raySealedByOwn(board, markasCell, dr, dc, side));
}

function findPincerCapturedArchers(board, attackerSide){
  const defenderSide = attackerSide==='p1' ? 'p2' : 'p1';
  const eliminated = [];
  const isMyPJ = (pp)=> pp && pp.side===attackerSide && pp.type==='PJ';
  for (const cell in board){
    const p = board[cell];
    if (p.side!==defenderSide || p.type!=='PM') continue;
    const r = rOf(cell), c = cOf(cell);
    const pairs = [ [[r-1,c],[r+1,c]], [[r,c-1],[r,c+1]] ];
    const captured = pairs.some(([[r1,c1],[r2,c2]])=>{
      const in1 = inBoard(r1,c1), in2 = inBoard(r2,c2);
      if (in1 && in2) return isMyPJ(board[cellId(r1,c1)]) && isMyPJ(board[cellId(r2,c2)]);
      if (in1 && !in2) return isMyPJ(board[cellId(r1,c1)]);
      if (!in1 && in2) return isMyPJ(board[cellId(r2,c2)]);
      return false;
    });
    if (captured) eliminated.push(cell);
  }
  return eliminated;
}

// Pemanah (PM) HANYA boleh digerakkan bila opsi Jatah Gerak (`poolValue`) === 1.
function validateMove(board, side, srcCell, destCell, markasCell=null, poolValue=null){
  const piece = board[srcCell];
  if (!piece || piece.side!==side) return {ok:false, reason:'Bukan bidak Anda.'};

  if (piece.type==='PM'){
    if (Number(poolValue)!==1){
      return {ok:false, reason:'Pemanah hanya bisa memakai Jatah Gerak "1" (tidak bisa pakai "2").'};
    }
    const straight = moveCost(srcCell, destCell);
    if (straight<1 || straight>2){
      return {ok:false, reason:'Pemanah hanya bisa gerak lurus 1–2 petak.'};
    }
  }

  const cost = moveCostForPiece(piece.type, srcCell, destCell);
  if (cost<=0) return {ok:false, reason:'Gerakan tidak valid untuk bidak ini.'};

  if (isPathBlockedByAnyPiece(board, srcCell, destCell)){
    return {ok:false, reason:'Lintasan terhalang bidak lain.'};
  }

  const pathCells = getPathCells(srcCell, destCell);
  const ownMarkas = markasCell && markasCell[side];
  if (ownMarkas && destCell===ownMarkas){
    return {ok:false, reason:'Markas sendiri tidak boleh ditempati bidak sendiri (numpang lewat boleh).'};
  }

  const enemy = side==='p1'?'p2':'p1';
  const destPiece = board[destCell];

  if (destPiece){
    if (destPiece.side===side) return {ok:false, reason:'Petak tujuan sudah ditempati bidak sendiri.'};
    return {ok:false, reason:'Gak ada bidak yang boleh menempati petak lawan (satu-satunya cara eliminasi adalah lewat Pemanah atau pengepungan Prajurit).'};
  }

  for (const pc of pathCells){
    if (checkAuraBlockade(board, pc, enemy)){
      return {ok:false, reason:`Terblokir Zona Blokade lawan di ${pc}.`};
    }
  }

  return {ok:true, cost};
}

function movesForPiece(board, side, srcCell, maxSteps, markasCell=null, poolValue=null){
  const piece = board[srcCell];
  if (!piece) return [];
  if (piece.type==='PM' && Number(poolValue)!==1){
    return [];
  }

  const out = [];
  const r0 = rOf(srcCell), c0 = cOf(srcCell);
  const N = ROWS.length;

  if (piece.type!=='PG'){
    for (let c=1;c<=COLS;c++){
      if (c===c0) continue;
      const dest = cellId(r0,c);
      const straight = moveCost(srcCell, dest);
      if (piece.type==='PM'){
        if (straight>=1 && straight<=2 && maxSteps>=1){
          const chk = validateMove(board, side, srcCell, dest, markasCell, poolValue);
          if (chk.ok) out.push({dest, cost:1});
        }
      } else {
        const cost = moveCostForPiece(piece.type, srcCell, dest);
        if (cost>=1 && cost<=maxSteps){
          const chk = validateMove(board, side, srcCell, dest, markasCell, poolValue);
          if (chk.ok) out.push({dest, cost});
        }
      }
    }
    for (let r=0;r<N;r++){
      if (r===r0) continue;
      const dest = cellId(r,c0);
      const straight = moveCost(srcCell, dest);
      if (piece.type==='PM'){
        if (straight>=1 && straight<=2 && maxSteps>=1){
          const chk = validateMove(board, side, srcCell, dest, markasCell, poolValue);
          if (chk.ok) out.push({dest, cost:1});
        }
      } else {
        const cost = moveCostForPiece(piece.type, srcCell, dest);
        if (cost>=1 && cost<=maxSteps){
          const chk = validateMove(board, side, srcCell, dest, markasCell, poolValue);
          if (chk.ok) out.push({dest, cost});
        }
      }
    }
  }

  if ((piece.type==='PJ' || piece.type==='PG') && maxSteps>=1){
    const diagSpots = [[r0-1,c0-1],[r0-1,c0+1],[r0+1,c0-1],[r0+1,c0+1]].filter(([r,c])=>inBoard(r,c));
    diagSpots.forEach(([r,c])=>{
      const dest = cellId(r,c);
      const chk = validateMove(board, side, srcCell, dest, markasCell, poolValue);
      if (chk.ok) out.push({dest, cost:1});
    });
  }
  return out;
}

function tunnelSideForCell(r,c){
  const z = zoneOfRow(r);
  return (z==='p1' || z==='p2') ? z : null;
}

function pieceIcon(type){
  const icons = {
    PL: `<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">
          <path d="M4 18h16M4 18l-1.3-9.5L7.5 12l4.5-7.5 4.5 7.5 4.8-3.5L20 18"/>
          <circle cx="4" cy="8" r="1.3" fill="currentColor" stroke="none"/>
          <circle cx="12" cy="4" r="1.3" fill="currentColor" stroke="none"/>
          <circle cx="20" cy="8" r="1.3" fill="currentColor" stroke="none"/>
        </svg>`,
    PM: `<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">
          <path d="M5 3c0 8 3 13 3 18M5 3c5 3 8 8 8 9s-3 6-8 9"/>
          <line x1="6" y1="12" x2="20" y2="12"/>
          <path d="M20 12l-4-3M20 12l-4 3"/>
        </svg>`,
    PG: `<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">
          <path d="M12 3l7 3v6c0 5-3.2 8.2-7 9.5-3.8-1.3-7-4.5-7-9.5V6l7-3z"/>
          <path d="M12 8v8M8 12h8"/>
        </svg>`,
    PV: `<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">
          <line x1="12" y1="3" x2="12" y2="21"/>
          <path d="M12 3l-3.2 3.2M12 3l3.2 3.2"/>
          <path d="M12 21l-3.2-3.2M12 21l3.2-3.2"/>
        </svg>`,
    PH: `<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">
          <line x1="3" y1="12" x2="21" y2="12"/>
          <path d="M3 12l3.2-3.2M3 12l3.2 3.2"/>
          <path d="M21 12l-3.2-3.2M21 12l-3.2 3.2"/>
        </svg>`,
    PJ: `<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">
          <line x1="12" y1="2" x2="12" y2="14"/>
          <path d="M7 14h10l-2 6h-6z"/>
        </svg>`,
  };
  return icons[type] || '?';
}
function pieceName(type){
  return { PL:'Panglima', PM:'Pemanah', PG:'Penjaga', PH:'Penjaga Sayap', PV:'Penjaga Poros', PJ:'Prajurit' }[type] || type;
}
