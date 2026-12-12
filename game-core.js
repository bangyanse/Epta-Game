'use strict';
/* =========================================================================
   EPTA — KODE RAJA — core game logic (FULL REVISI v10)
   - Domino 6 & 6: kombinasi diacak bersama (kedua pemain sama), di-reset
     otomatis begitu semua angka kombinasi habis.
   - Petak Aman (SAFE_CELLS): B4, D2, D4, D6, F4.
   - Pemanah (PM): gerak 8 arah (1 poin = 1 petak); menang jika tepat 3 petak
     (2 petak kosong di antara) dari Panglima musuh secara lurus H/V tanpa
     halangan. Bisa di-revive di petak kosong di samping Panglima sendiri.
   - Prajurit (PJ): gerak 8 arah (1 poin = 1 petak); membunuh Pemanah musuh
     jika mengapit/mengerubuti dari 2 sisi berlawanan (termasuk tepi map).
     Benteng (BN) maksimal 1 per pemain: 1 poin taruh/pindah, gratis hapus.
   - Penjaga (PG): gerak diagonal saja; menjaga H/V sekitar; jika berhenti
     dan ada bidak musuh di petak jagaannya, bidak musuh wajib geser 1 petak.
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

const PIECE_TYPES = ['PL','PM','PG','PJ'];
const ALL_DIRS8 = [[0,1],[0,-1],[1,0],[-1,0],[1,1],[1,-1],[-1,1],[-1,-1]];
const ORTHO_DIRS4 = [[0,1],[0,-1],[1,0],[-1,0]];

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

function countWallsForSide(walls, side){
  if (!walls) return 0;
  return Object.values(walls).filter(w=> w && w.side === side).length;
}

function isPathBlockedByAnyPiece(board, src, dest, walls=null){
  let rStart=rOf(src), cStart=cOf(src), rEnd=rOf(dest), cEnd=cOf(dest);
  let stepR = rEnd>rStart?1:rEnd<rStart?-1:0;
  let stepC = cEnd>cStart?1:cEnd<cStart?-1:0;
  let r=rStart+stepR, c=cStart+stepC;
  while(r!==rEnd || c!==cEnd){
    const id = cellId(r,c);
    if (board[id] || (walls && walls[id])) return true;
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

  if (pieceType==='PM' || pieceType==='PJ'){
    if (Math.abs(dr)<=1 && Math.abs(dc)<=1 && (dr!==0 || dc!==0)) return 1;
    return -1;
  }

  const straight = moveCost(src,dest);
  if (straight>=1) return straight;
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

function getGuardProtectedCells(board, side){
  const protectedSet = new Set();
  for (const key in board){
    const p = board[key];
    if (p.side !== side || p.type !== 'PG') continue;
    const r = rOf(key), c = cOf(key);
    ORTHO_DIRS4.forEach(([dr,dc])=>{
      const nr = r+dr, nc = c+dc;
      if (inBoard(nr,nc)) protectedSet.add(cellId(nr,nc));
    });
  }
  return [...protectedSet];
}

const SAFE_CELLS = new Set(['B4','D2','D4','D6','F4']);

function straightDistance(a,b){
  const dr = rOf(b)-rOf(a), dc = cOf(b)-cOf(a);
  if (dr===0 && dc===0) return 0;
  if (dr===0) return Math.abs(dc);
  if (dc===0) return Math.abs(dr);
  return null;
}

// Menang jika Pemanah berada tepat 3 petak (2 petak kosong di antara) dari Panglima lawan
// secara lurus horizontal/vertikal (bukan diagonal) tanpa halangan apapun.
function lineOfSightClear(board, fromCell, toCell, defenderSide, walls=null){
  const dr = Math.abs(rOf(toCell) - rOf(fromCell));
  const dc = Math.abs(cOf(toCell) - cOf(fromCell));
  const isOrtho = (dr===0 && dc===3) || (dc===0 && dr===3);
  if (!isOrtho) return false;
  if (SAFE_CELLS.has(toCell)) return false;
  if (isPathBlockedByAnyPiece(board, fromCell, toCell, walls)) return false;
  return true;
}

function pemanahHasLineToEnemyPanglima(board, attackerSide, walls=null){
  const defenderSide = attackerSide==='p1' ? 'p2' : 'p1';
  const archers = Object.entries(board).filter(([c,p])=>p.side===attackerSide && p.type==='PM');
  const plEntry = Object.entries(board).find(([c,p])=>p.side===defenderSide && p.type==='PL');
  if (!plEntry) return null;
  const targetCell = plEntry[0];
  for (const [ac] of archers){
    if (lineOfSightClear(board, ac, targetCell, defenderSide, walls)) return { archerCell:ac, targetCell };
  }
  return null;
}

function raySealedByOwn(board, fromCell, dr, dc, side, walls=null){
  const r = rOf(fromCell)+dr, c = cOf(fromCell)+dc;
  if (!inBoard(r,c)) return true;
  const cell = cellId(r,c);
  if (walls && walls[cell]) return true;
  const occ = board[cell];
  return (occ && occ.side===side) || checkAuraBlockade(board, cell, side);
}

function wouldSealOwnPanglima(board, side, walls=null){
  const entry = Object.entries(board).find(([c,p])=>p.side===side && p.type==='PL');
  if (!entry) return false;
  return ORTHO_DIRS4.every(([dr,dc])=>raySealedByOwn(board, entry[0], dr, dc, side, walls));
}

function wouldSealOwnMarkas(board, side, markasCell, walls=null){
  if (!markasCell) return false;
  return ORTHO_DIRS4.every(([dr,dc])=>raySealedByOwn(board, markasCell, dr, dc, side, walls));
}

// Prajurit membunuh Pemanah musuh jika mengerubuti dari 2 sisi berlawanan
// (kiri-kanan atau atas-bawah, termasuk tepi pembatas map; bukan diagonal).
function findPincerCapturedArchers(board, attackerSide, walls=null){
  const defenderSide = attackerSide==='p1' ? 'p2' : 'p1';
  const eliminated = [];
  const isMyPJ = (pp)=> pp && pp.side===attackerSide && pp.type==='PJ';
  for (const cell in board){
    const p = board[cell];
    if (p.side!==defenderSide || p.type!=='PM') continue;
    const r = rOf(cell), c = cOf(cell);
    const pairs = [
      [[r-1,c],[r+1,c]],
      [[r,c-1],[r,c+1]],
    ];
    const captured = pairs.some(([[r1,c1],[r2,c2]])=>{
      const in1 = inBoard(r1,c1), in2 = inBoard(r2,c2);
      const side1Ok = !in1 ? true : (isMyPJ(board[cellId(r1,c1)]) || Boolean(walls && walls[cellId(r1,c1)]));
      const side2Ok = !in2 ? true : (isMyPJ(board[cellId(r2,c2)]) || Boolean(walls && walls[cellId(r2,c2)]));
      return side1Ok && side2Ok;
    });
    if (captured) eliminated.push(cell);
  }
  return eliminated;
}

function findEnemyPiecesInGuardZone(board, guardSide){
  const enemySide = guardSide==='p1' ? 'p2' : 'p1';
  const targets = [];
  for (const cell in board){
    const p = board[cell];
    if (!p || p.side !== enemySide) continue;
    if (checkAuraBlockade(board, cell, guardSide)){
      targets.push({ cell, piece: p });
    }
  }
  return targets;
}

function forcedShiftTargetsForPiece(board, pieceCell, markasCell=null, walls=null){
  const piece = board[pieceCell];
  if (!piece) return [];
  const r0 = rOf(pieceCell), c0 = cOf(pieceCell);
  const ownMarkas = markasCell && markasCell[piece.side];
  const out = [];
  ALL_DIRS8.forEach(([dr,dc])=>{
    const nr = r0+dr, nc = c0+dc;
    if (!inBoard(nr,nc)) return;
    const dest = cellId(nr,nc);
    if (board[dest]) return;
    if (walls && walls[dest]) return;
    if (ownMarkas && dest === ownMarkas) return;
    out.push(dest);
  });
  return out;
}

// Petak kosong di samping Panglima sendiri (8 arah) untuk revive Pemanah
function availableArcherReviveCellsNearPanglima(board, side, markasCell=null, walls=null){
  const plEntry = Object.entries(board).find(([c,p])=> p && p.side===side && p.type==='PL');
  if (!plEntry) return [];
  const pr = rOf(plEntry[0]), pc = cOf(plEntry[0]);
  const ownMarkas = markasCell && markasCell[side];
  const out = [];
  ALL_DIRS8.forEach(([dr,dc])=>{
    const nr = pr + dr, nc = pc + dc;
    if (!inBoard(nr, nc)) return;
    const dest = cellId(nr, nc);
    if (board[dest]) return;
    if (walls && walls[dest]) return;
    if (ownMarkas && dest === ownMarkas) return;
    out.push(dest);
  });
  return out;
}

function validateMove(board, side, srcCell, destCell, markasCell=null, poolValue=null, walls=null){
  const piece = board[srcCell];
  if (!piece || piece.side!==side) return {ok:false, reason:'Bukan bidak Anda.'};

  const cost = moveCostForPiece(piece.type, srcCell, destCell);
  if (cost<=0) return {ok:false, reason:'Gerakan tidak valid untuk bidak ini.'};

  if (walls && walls[destCell]){
    return {ok:false, reason:'Petak tujuan terhalang benteng.'};
  }

  if (isPathBlockedByAnyPiece(board, srcCell, destCell, walls)){
    return {ok:false, reason:'Lintasan terhalang bidak lain atau benteng.'};
  }

  const ownMarkas = markasCell && markasCell[side];
  if (ownMarkas && destCell===ownMarkas){
    return {ok:false, reason:'Markas sendiri tidak boleh ditempati bidak sendiri (numpang lewat boleh).'};
  }

  const destPiece = board[destCell];
  if (destPiece){
    if (destPiece.side===side) return {ok:false, reason:'Petak tujuan sudah ditempati bidak sendiri.'};
    return {ok:false, reason:'Gak ada bidak yang boleh menempati petak lawan.'};
  }

  return {ok:true, cost};
}

function movesForPiece(board, side, srcCell, maxSteps, markasCell=null, poolValue=null, walls=null){
  const piece = board[srcCell];
  if (!piece) return [];

  const out = [];
  const r0 = rOf(srcCell), c0 = cOf(srcCell);
  const N = ROWS.length;

  if (piece.type === 'PM' || piece.type === 'PJ'){
    if (maxSteps >= 1){
      ALL_DIRS8.forEach(([dr,dc])=>{
        const nr = r0+dr, nc = c0+dc;
        if (!inBoard(nr,nc)) return;
        const dest = cellId(nr,nc);
        const chk = validateMove(board, side, srcCell, dest, markasCell, poolValue, walls);
        if (chk.ok) out.push({dest, cost:1});
      });
    }
    return out;
  }

  if (piece.type === 'PG'){
    if (maxSteps >= 1){
      const diagSpots = [[r0-1,c0-1],[r0-1,c0+1],[r0+1,c0-1],[r0+1,c0+1]].filter(([r,c])=>inBoard(r,c));
      diagSpots.forEach(([r,c])=>{
        const dest = cellId(r,c);
        const chk = validateMove(board, side, srcCell, dest, markasCell, poolValue, walls);
        if (chk.ok) out.push({dest, cost:1});
      });
    }
    return out;
  }

  for (let c=1;c<=COLS;c++){
    if (c===c0) continue;
    const dest = cellId(r0,c);
    const cost = moveCostForPiece(piece.type, srcCell, dest);
    if (cost>=1 && cost<=maxSteps){
      const chk = validateMove(board, side, srcCell, dest, markasCell, poolValue, walls);
      if (chk.ok) out.push({dest, cost});
    }
  }
  for (let r=0;r<N;r++){
    if (r===r0) continue;
    const dest = cellId(r,c0);
    const cost = moveCostForPiece(piece.type, srcCell, dest);
    if (cost>=1 && cost<=maxSteps){
      const chk = validateMove(board, side, srcCell, dest, markasCell, poolValue, walls);
      if (chk.ok) out.push({dest, cost});
    }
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
    PJ: `<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">
          <line x1="12" y1="2" x2="12" y2="14"/>
          <path d="M7 14h10l-2 6h-6z"/>
        </svg>`,
    BN: `<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
          <rect x="4" y="6" width="16" height="12" rx="2"/>
          <line x1="4" y1="12" x2="20" y2="12"/>
          <line x1="12" y1="6" x2="12" y2="12"/>
        </svg>`,
  };
  return icons[type] || '?';
}
function pieceName(type){
  return { PL:'Panglima', PM:'Pemanah', PG:'Penjaga', PJ:'Prajurit', BN:'Benteng' }[type] || type;
}
