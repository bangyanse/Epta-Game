'use strict';
/* =========================================================================
   EPTA — KODE RAJA — core game logic (REVISI KOMBINASI 18 & BN RONDE)
   ========================================================================= */

const ROWS = ['A','B','C','D','E','F','G'];
const COLS = 7;

const TOTAL_ROUND_POINTS = 18;
const TURNS_PER_ROUND = 7;

const PIECE_TYPES = ['PL','PM','PG','PJ','BN'];
const ALL_DIRS8 = [[0,1],[0,-1],[1,0],[-1,0],[1,1],[1,-1],[-1,1],[-1,-1]];
const ORTHO_DIRS4 = [[0,1],[0,-1],[1,0],[-1,0]];
const DIAG_DIRS4 = [[1,1],[1,-1],[-1,1],[-1,-1]];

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

function generateCombo18Values(seedStr, cycleIdx=0){
  const rng = mulberry32(`${seedStr}::combo-18-7::${cycleIdx}`);
  const arr = [1, 1, 1, 1, 1, 1, 1];
  let rem = TOTAL_ROUND_POINTS - TURNS_PER_ROUND;
  while (rem > 0){
    const idx = Math.floor(rng() * TURNS_PER_ROUND);
    if (arr[idx] < 6){
      arr[idx] += 1;
      rem -= 1;
    }
  }
  arr.sort((a, b) => b - a);
  return arr;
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
  }
  return false;
}

function isPathBlockedByAnyPiece(board, src, dest, walls=null, movingSide=null){
  const enemySide = movingSide ? (movingSide==='p1' ? 'p2' : 'p1') : null;
  let rStart=rOf(src), cStart=cOf(src), rEnd=rOf(dest), cEnd=cOf(dest);
  let stepR = rEnd>rStart?1:rEnd<rStart?-1:0;
  let stepC = cEnd>cStart?1:cEnd<cStart?-1:0;
  let r=rStart+stepR, c=cStart+stepC;
  while(r!==rEnd || c!==cEnd){
    const id = cellId(r,c);
    if (board[id] || (walls && walls[id])) return true;
    if (enemySide && checkAuraBlockade(board, id, enemySide)) return true;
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
  const dr = rOf(dest) - rOf(src);
  const dc = cOf(dest) - cOf(src);
  const adr = Math.abs(dr);
  const adc = Math.abs(dc);
  if (adr === 0 && adc === 0) return -1;

  if (pieceType === 'PG'){
    if (adr === adc && adr >= 1) return adr;
    return -1;
  }

  if (pieceType === 'PM'){
    const isOrtho = (adr === 0 || adc === 0);
    const isDiag = (adr === adc);
    if (isOrtho || isDiag) return Math.max(adr, adc);
    return -1;
  }

  if (pieceType === 'PJ' || pieceType === 'PL'){
    if (adr === 0 || adc === 0) return adr + adc;
    return -1;
  }

  return -1;
}

function lineOfSightClear(board, fromCell, toCell, walls=null){
  const dr = Math.abs(rOf(toCell) - rOf(fromCell));
  const dc = Math.abs(cOf(toCell) - cOf(fromCell));
  const isOrtho = (dr===0 && dc===3) || (dc===0 && dr===3);
  if (!isOrtho) return false;
  if (isPathBlockedByAnyPiece(board, fromCell, toCell, walls, null)) return false;
  return true;
}

function pemanahHasLineToEnemyPanglima(board, attackerSide, walls=null){
  const defenderSide = attackerSide==='p1' ? 'p2' : 'p1';
  const archers = Object.entries(board).filter(([c,p])=>p.side===attackerSide && p.type==='PM');
  const plEntry = Object.entries(board).find(([c,p])=>p.side===defenderSide && p.type==='PL');
  if (!plEntry) return null;
  const targetCell = plEntry[0];
  for (const [ac] of archers){
    if (lineOfSightClear(board, ac, targetCell, walls)) return { archerCell:ac, targetCell };
  }
  return null;
}

function raySealedByOwn(board, fromCell, dr, dc, side, walls=null){
  const r = rOf(fromCell)+dr, c = cOf(fromCell)+dc;
  if (!inBoard(r,c)) return true;
  const cell = cellId(r,c);
  if (walls && walls[cell] && walls[cell].side===side) return true;
  const occ = board[cell];
  return (occ && occ.side===side) || checkAuraBlockade(board, cell, side);
}

function wouldSealOwnPanglima(board, side, walls=null){
  const entry = Object.entries(board).find(([c,p])=>p.side===side && p.type==='PL');
  if (!entry) return false;
  return ORTHO_DIRS4.every(([dr,dc])=>raySealedByOwn(board, entry[0], dr, dc, side, walls));
}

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

function findWallCellForSide(walls, side){
  if (!walls) return null;
  for (const cell in walls){
    if (walls[cell] && walls[cell].side === side) return cell;
  }
  return null;
}

function validateMove(board, side, srcCell, destCell, markasCell=null, poolValue=null, walls=null){
  const piece = board[srcCell];
  if (!piece || piece.side!==side) return {ok:false, reason:'Bukan bidak Anda.'};

  const cost = moveCostForPiece(piece.type, srcCell, destCell);
  if (cost<=0) return {ok:false, reason:'Gerakan tidak valid untuk bidak ini.'};

  const enemySide = side==='p1' ? 'p2' : 'p1';
  if (checkAuraBlockade(board, destCell, enemySide)){
    return {ok:false, reason:'Petak tujuan berada di zona jagaan Penjaga lawan (atas/bawah/kiri/kanan).'};
  }

  if (walls && walls[destCell]){
    return {ok:false, reason:'Petak tujuan terhalang benteng.'};
  }

  if (isPathBlockedByAnyPiece(board, srcCell, destCell, walls, side)){
    return {ok:false, reason:'Lintasan terhalang bidak lain, benteng, atau zona Penjaga lawan.'};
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
  if (!piece || maxSteps < 1) return [];

  const dirs = piece.type === 'PM'
    ? ALL_DIRS8
    : (piece.type === 'PG' ? DIAG_DIRS4 : ORTHO_DIRS4);

  const out = [];
  const r0 = rOf(srcCell);
  const c0 = cOf(srcCell);

  for (const [dr, dc] of dirs){
    for (let step = 1; step <= maxSteps; step++){
      const nr = r0 + dr * step;
      const nc = c0 + dc * step;
      if (!inBoard(nr, nc)) break;
      const dest = cellId(nr, nc);
      const chk = validateMove(board, side, srcCell, dest, markasCell, poolValue, walls);
      if (!chk.ok) break;
      out.push({ dest, cost: chk.cost });
    }
  }
  return out;
}

function tunnelSideForCell(r,c){
  const z = zoneOfRow(r);
  return (z==='p1' || z==='p2') ? z : null;
}

function pieceSymbol(type){
  return { PL:'👑', PM:'🏹', PG:'🛡️', PJ:'⚔️', BN:'🧱' }[type] || '•';
}

function pieceIcon(type){
  const icons = {
    PL: `<svg viewBox="0 0 28 28" width="24" height="24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
          <path d="M5 20h18l1.5-10.5-5.5 3.8L14 5l-5 8.3-5.5-3.8L5 20z" fill="currentColor" fill-opacity="0.14"/>
          <path d="M5 22.5h18"/>
          <circle cx="14" cy="4.2" r="1.4" fill="currentColor" stroke="none"/>
        </svg>`,
    PM: `<svg viewBox="0 0 28 28" width="24" height="24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
          <path d="M7 4.5c5.8 2.4 9.5 6.8 9.5 9.5s-3.7 7.1-9.5 9.5"/>
          <path d="M7 4.5v19"/>
          <line x1="7" y1="14" x2="23.5" y2="14"/>
          <path d="M23.5 14l-4-3.5M23.5 14l-4 3.5"/>
        </svg>`,
    PG: `<svg viewBox="0 0 28 28" width="24" height="24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
          <path d="M14 3.5l8.5 3.6v6.8c0 5.6-3.8 9.4-8.5 10.8-4.7-1.4-8.5-5.2-8.5-10.8V7.1L14 3.5z" fill="currentColor" fill-opacity="0.14"/>
          <path d="M14 9v10M9 14h10"/>
        </svg>`,
    PJ: `<svg viewBox="0 0 28 28" width="24" height="24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
          <path d="M14 3.5l3.2 4.2-3.2 10.3-3.2-10.3L14 3.5z" fill="currentColor" fill-opacity="0.16"/>
          <line x1="8.5" y1="18" x2="19.5" y2="18"/>
          <line x1="14" y1="18" x2="14" y2="24.5"/>
        </svg>`,
    BN: `<svg viewBox="0 0 28 28" width="24" height="24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
          <path d="M4.5 8h4v3h3.5V8h4v3h3.5V8h4v15.5h-19V8z" fill="currentColor" fill-opacity="0.16"/>
          <line x1="4.5" y1="15.5" x2="23.5" y2="15.5"/>
          <line x1="14" y1="15.5" x2="14" y2="23.5"/>
        </svg>`,
  };
  return icons[type] || '?';
}
function pieceName(type){
  return { PL:'Panglima', PM:'Pemanah', PG:'Penjaga', PJ:'Prajurit', BN:'Benteng' }[type] || type;
}
