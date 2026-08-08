'use strict';
/* =========================================================================
   EPTA — KODE RAJA — core game logic (REVISI BESAR v2)
   Perubahan besar dari versi sebelumnya:
   - Kartu: tiap pecahan sekarang 1-4 (bukan 1-3 lagi).
   - Raja -> PANGLIMA (PL): bebas gerak lurus ke seluruh papan (gak berubah dari
     versi lama selain nama), placement wajib baris ujung. Target ganda:
     (a) menang kalau berhasil menempati petak Markas MUSUH,
     (b) kalah instan kalau posisinya sendiri kena garis bersih Pemanah musuh.
   - Panglima (lama, SR) -> PEMANAH (PM): gerak TETAP lurus doang, tapi
     "jangkauan eliminasi"-nya sekarang baris/kolom/DIAGONAL (kayak Menteri di
     catur buat ngecek doang, bukan buat gerak). Menang instan kalau di akhir
     Operasi (jatah gerak abis dipake) Pemanah berhasil sejajar bersih ke
     Panglima musuh.
   - Pasak -> PRAJURIT (PJ): sekarang 2 per pemain, BISA GERAK (lurus + diagonal
     1-langkah, beda dari bidak lain). Tugas: ngepung Penjaga musuh di 2 sisi
     yang BUKAN arah blokade-nya (jatah gerak juga harus abis dulu baru dicek).
     Prajurit bisa dimakan Panglima musuh biasa (landing di petak yang sama).
   - Markas: 1 petak per pemain, wajib di baris ujung sendiri, ditandai pas
     setup. Gak boleh ditempatin bidak SENDIRI (bidak apa pun milik musuh
     boleh). Menang kalau Panglima sendiri berhasil nginjek Markas musuh.
   - Celah Wajib (2 varian): (1) gak boleh nutup SEMUA garis (8 arah, lurus+
     diagonal) dari Panglima sendiri pake bidak/Zona Blokade sendiri; (2) gak
     boleh nutup SEMUA jalur masuk (4 arah lurus) ke Markas sendiri pake
     bidak/Zona Blokade sendiri. Dua-duanya ilegal & kena Poin Ilegal.
   - Poin Ilegal: expose Panglima sendiri ke garis Pemanah musuh, ATAU
     ngelanggar Celah Wajib manapun -> gerakan dibatalkan, jatah gerak
     Operasi itu harus diulang, +1 Poin Ilegal (numpuk sepanjang game, gak
     direset tiap ronde). 2 Poin Ilegal = kalah.
   - Pagar Pasak (fence Raja lawan) DIHAPUS TOTAL (nempel di sifat Pasak lama
     yang immovable; Prajurit sekarang mobile & fungsinya beda).
   ========================================================================= */

const ROWS = ['A','B','C','D','E','F','G'];
const COLS = 7; // lebar papan (kolom 1..7) -- diubah dari 6 jadi 7 (papan sekarang 7x7).

// Tabel Referensi Jatah Gerak (Bab VI.3) — direvisi balik ke rentang 1-4 (bukan
// 1-3). Atas: 4 pecahan, total = 2 x Nilai Sisi Atas. Bawah: 3 pecahan, total =
// Nilai Sisi Bawah.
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

// Jenis bidak baru (kode singkat dipakai di board state & pool jenis placement)
const PIECE_TYPES = ['PL','PM','PH','PV','PJ','PJ']; // PJ muncul 2x -> 2 Prajurit per sisi

function cellId(r,c){ return `${ROWS[r]}${c}`; }
function rOf(cell){ return ROWS.indexOf(cell[0]); }
function cOf(cell){ return parseInt(cell.slice(1)); }
function inBoard(r,c){ return r>=0 && r<ROWS.length && c>=1 && c<=COLS; }

function zoneOfRow(r){
  if (r<=2) return 'p1';       // A,B,C = Merah
  if (r===3) return 'neutral'; // D
  return 'p2';                 // E,F,G = Biru
}
function backRowOf(side){ return side==='p1' ? 0 : ROWS.length-1; }

// ---------- Movement / geometry helpers (operate on a plain {cellId:{type,side}} board) ----------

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
// Jarak gerak LURUS doang (horizontal ATAU vertikal). Dipakai sbg basis gerak
// SEMUA bidak; Prajurit dapet tambahan 1-langkah diagonal secara terpisah
// (lihat moveCostForPiece).
function moveCost(src,dest){
  let rStart=rOf(src), cStart=cOf(src), rEnd=rOf(dest), cEnd=cOf(dest);
  const dr = rEnd-rStart, dc = cEnd-cStart;
  if (dr===0 && dc===0) return -1;
  if (dr===0 || dc===0) return Math.abs(dr)+Math.abs(dc);
  return -1;
}
// Biaya gerak spesifik per jenis bidak: bidak biasa cuma lurus; Prajurit (PJ)
// tambahan boleh 1-langkah diagonal (cost dianggap 1).
function moveCostForPiece(pieceType, src, dest){
  const straight = moveCost(src,dest);
  if (straight>=1) return straight;
  if (pieceType==='PJ'){
    const dr = rOf(dest)-rOf(src), dc = cOf(dest)-cOf(src);
    if (Math.abs(dr)===1 && Math.abs(dc)===1) return 1;
  }
  return -1;
}
// Zona Blokade: apakah cellId sedang diradiasi Zona Blokade oleh Penjaga milik `side`
function checkAuraBlockade(board, targetCell, side){
  const tr = rOf(targetCell), tc = cOf(targetCell);
  for (const key in board){
    const p = board[key];
    if (p.side !== side) continue;
    const pr = rOf(key), pc = cOf(key);
    if (p.type==='PH' && pr===tr && Math.abs(pc-tc)===1) return true;
    if (p.type==='PV' && pc===tc && Math.abs(pr-tr)===1) return true;
  }
  return false;
}

// Petak Aman: kalau Panglima lagi di salah satu 9 petak ini, dia kebal total
// dari eliminasi Pemanah (bidak lain bebas nempatin petak ini, efeknya
// eksklusif buat Panglima doang).
const SAFE_CELLS = new Set(['B2','B4','B6','D2','D4','D6','F2','F4','F6']);

// Jarak LURUS doang (row sama ATAU kolom sama) -- Pemanah gak lagi bisa
// diagonal sama sekali. null kalau gak sejajar lurus.
function straightDistance(a,b){
  const dr = rOf(b)-rOf(a), dc = cOf(b)-cOf(a);
  if (dr===0 && dc===0) return 0;
  if (dr===0) return Math.abs(dc);
  if (dc===0) return Math.abs(dr);
  return null;
}

// Garis pandang Pemanah dianggap bersih & valid kalau: (a) sejajar LURUS (row
// atau kolom sama, gak diagonal), (b) jaraknya maksimal 3 petak, (c) Panglima
// (toCell) TIDAK lagi di Petak Aman, (d) TIDAK ada bidak apa pun di petak
// antara, (e) TIDAK ada Zona Blokade milik `defenderSide` di petak antara.
function lineOfSightClear(board, fromCell, toCell, defenderSide){
  const dist = straightDistance(fromCell, toCell);
  if (dist===null || dist<1 || dist>3) return false;
  if (SAFE_CELLS.has(toCell)) return false;
  if (isPathBlockedByAnyPiece(board, fromCell, toCell)) return false;
  const cells = getPathCells(fromCell, toCell);
  for (let i=0;i<cells.length-1;i++){ // kecualikan toCell sendiri
    if (checkAuraBlockade(board, cells[i], defenderSide)) return false;
  }
  return true;
}

// Apakah ADA Pemanah milik `attackerSide` yang punya garis pandang bersih ke
// Panglima milik sisi lawannya? Dipakai 2 arah: (1) cek kemenangan (attacker=
// sisi yang baru jalan), (2) cek blunder (attacker=musuh, ngecek Panglima sisi
// yang baru jalan sendiri kena apa enggak).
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

// ---------- Celah Wajib (2 varian) ----------

// Satu arah (dr,dc) dari `fromCell` dianggap "tertutup" oleh `side` HANYA
// berdasarkan petak yang PALING DEKET (jarak 1) di arah itu: kalau petak itu
// keisi bidak ATAU Zona Blokade MILIK `side` SENDIRI, arah itu tertutup TOTAL
// -- soalnya bidak/aura di petak terdekat itu otomatis nutup transit ke semua
// petak yang lebih jauh di belakangnya juga (satu petak makan-jalan ke petak
// setelahnya, transitif), jadi petak yg lebih jauh gak relevan dicek lagi.
// Kalau petak terdekat itu KOSONG atau keisi bidak LAWAN, arah itu dianggap
// ada celah yang sah (posisi lawan bisa berubah kapan saja, itu bukan
// tanggung jawab pemilik baris). Dipakai baik utk 8 arah (Panglima) maupun 4
// arah (Markas).
function raySealedByOwn(board, fromCell, dr, dc, side){
  const r = rOf(fromCell)+dr, c = cOf(fromCell)+dc;
  if (!inBoard(r,c)) return true; // arah ini gak punya petak sama sekali -- gak bisa jadi "celah", anggap tertutup
  const cell = cellId(r,c);
  const occ = board[cell];
  return (occ && occ.side===side) || checkAuraBlockade(board, cell, side);
}
const DIRS8 = [[0,1],[0,-1],[1,0],[-1,0],[1,1],[1,-1],[-1,1],[-1,-1]];
const DIRS4 = [[0,1],[0,-1],[1,0],[-1,0]];

// Celah Wajib #1: Panglima sendiri gak boleh ditutup TOTAL (4 arah LURUS --
// bukan 8 lagi, soalnya Pemanah udah gak bisa nyerang diagonal sama sekali)
// oleh bidak/Zona Blokade sendiri -- harus nyisain minimal 1 arah kebuka.
function wouldSealOwnPanglima(board, side){
  const entry = Object.entries(board).find(([c,p])=>p.side===side && p.type==='PL');
  if (!entry) return false;
  return DIRS4.every(([dr,dc])=>raySealedByOwn(board, entry[0], dr, dc, side));
}

// Celah Wajib #2: Markas sendiri gak boleh ditutup TOTAL (4 arah lurus, karena
// Panglima cuma gerak lurus) oleh bidak/Zona Blokade sendiri.
function wouldSealOwnMarkas(board, side, markasCell){
  if (!markasCell) return false;
  return DIRS4.every(([dr,dc])=>raySealedByOwn(board, markasCell, dr, dc, side));
}

// ---------- Prajurit vs Pemanah (pengepungan) ----------

// Cek semua Pemanah milik `defenderSide` yang sekarang terkepung Prajurit
// milik `attackerSide`. Pemanah gak punya arah blokade sendiri (beda dari
// Penjaga), jadi dicek 2 pasang sisi berlawanan (atas-bawah ATAU kiri-kanan):
// kalau kedua sisi pasangan itu DI DALAM papan, butuh 2 Prajurit (satu di tiap
// sisi). Kalau Pemanah lagi di baris/kolom ujung, salah satu sisi pasangan itu
// otomatis DI LUAR papan -- tembok papan dianggap gantiin Prajurit yang
// kedua, jadi CUKUP 1 Prajurit di sisi yang masih di dalam papan buat trigger
// eliminasi. Mengembalikan array cellId Pemanah yang harus dieliminasi.
// Panggil ini SETELAH jatah gerak Operasi attackerSide abis dipakai.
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
      if (in1 && !in2) return isMyPJ(board[cellId(r1,c1)]); // sisi ke-2 = tembok papan
      if (!in1 && in2) return isMyPJ(board[cellId(r2,c2)]); // sisi ke-1 = tembok papan
      return false;
    });
    if (captured) eliminated.push(cell);
  }
  return eliminated;
}

// ---------- Full legality check untuk satu langkah gerak ----------
// Catatan: cek "hasil akhir ilegal" (blunder expose Panglima sendiri / Celah
// Wajib) TIDAK dilakukan di sini -- itu dicek di level Operasi (network/bot),
// karena harus nunggu jatah gerak abis dulu & butuh mekanisme Poin Ilegal +
// undo. Fungsi ini cuma mengecek legalitas MEKANIS satu langkah.
// `markasCell` (opsional) = {p1,p2} -- kalau dikasih, Markas MILIK SENDIRI
// (markasCell[side]) gak boleh jadi tempat MENDARAT bidak sendiri (numpang
// lewat/transit tetap boleh).
function validateMove(board, side, srcCell, destCell, markasCell=null){
  const piece = board[srcCell];
  if (!piece || piece.side!==side) return {ok:false, reason:'Bukan bidak Anda.'};

  const cost = moveCostForPiece(piece.type, srcCell, destCell);
  if (cost<=0) return {ok:false, reason:'Gerakan tidak valid untuk bidak ini.'};

  if (isPathBlockedByAnyPiece(board, srcCell, destCell)){
    return {ok:false, reason:'Lintasan terhalang bidak lain.'};
  }

  const pathCells = getPathCells(srcCell, destCell); // termasuk destCell di elemen terakhir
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

// Enumerate semua tujuan legal (mekanis) buat bidak di srcCell, cost 1..maxSteps.
function movesForPiece(board, side, srcCell, maxSteps, markasCell=null){
  const piece = board[srcCell];
  if (!piece) return [];
  const out = [];
  const r0 = rOf(srcCell), c0 = cOf(srcCell);
  const N = ROWS.length;
  for (let c=1;c<=COLS;c++){
    if (c===c0) continue;
    const dest = cellId(r0,c);
    const cost = moveCostForPiece(piece.type, srcCell, dest);
    if (cost>=1 && cost<=maxSteps){
      const chk = validateMove(board, side, srcCell, dest, markasCell);
      if (chk.ok) out.push({dest, cost});
    }
  }
  for (let r=0;r<N;r++){
    if (r===r0) continue;
    const dest = cellId(r,c0);
    const cost = moveCostForPiece(piece.type, srcCell, dest);
    if (cost>=1 && cost<=maxSteps){
      const chk = validateMove(board, side, srcCell, dest, markasCell);
      if (chk.ok) out.push({dest, cost});
    }
  }
  if (piece.type==='PJ' && maxSteps>=1){
    const diagSpots = [[r0-1,c0-1],[r0-1,c0+1],[r0+1,c0-1],[r0+1,c0+1]].filter(([r,c])=>inBoard(r,c));
    diagSpots.forEach(([r,c])=>{
      const dest = cellId(r,c);
      const chk = validateMove(board, side, srcCell, dest, markasCell);
      if (chk.ok) out.push({dest, cost:1});
    });
  }
  return out;
}

// Dipakai untuk render visual & AI — menandai wilayah gerak bebas Panglima tiap sisi.
function tunnelSideForCell(r,c){
  const z = zoneOfRow(r);
  return (z==='p1' || z==='p2') ? z : null;
}

// Ikon SVG minimalis per bidak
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
  return { PL:'Panglima', PM:'Pemanah', PH:'Penjaga Sayap', PV:'Penjaga Poros', PJ:'Prajurit' }[type] || type;
}
