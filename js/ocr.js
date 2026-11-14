// Lecture d'une photo de reçu sur l'appareil (Tesseract.js intégré à l'app, rien n'est envoyé ailleurs).
import { cleanOcrLines, rowsWithBoxes, consensus, settle } from './ocrclean.js';
import { parseReceiptText, expectedSum } from './pdfparse.js';

const base = new URL('../vendor/tesseract/', import.meta.url).href;
let libPromise = null;

function loadLib() {
  if (window.Tesseract) return Promise.resolve(window.Tesseract);
  if (!libPromise) {
    libPromise = new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = base + 'tesseract.min.js';
      s.onload = () => resolve(window.Tesseract);
      s.onerror = () => { libPromise = null; reject(new Error('moteur de lecture introuvable')); };
      document.head.appendChild(s);
    });
  }
  return libPromise;
}

// Prépare la photo : mise à l'échelle, niveaux de gris, puis correction de l'éclairage
// (ombre du téléphone, papier froissé) en divisant chaque pixel par la luminosité locale du papier.
export const DEFAULTS = { maxW: 1600, minW: 0, norm: true, block: 24 };
// Lectures successives à des échelles différentes : la suivante n'a lieu que si la somme des lignes
// ne concorde pas encore avec le sous-total imprimé. Leurs résultats sont réunis par vote, ligne par ligne.
// Deux lectures au plus : sur le banc d'essai, une troisième n'apportait rien et coûtait un tiers de temps en plus.
const PASSES = [{ maxW: 1600 }, { maxW: 2200, minW: 1400 }];

async function prepare(file, opts) {
  const o = { ...DEFAULTS, ...opts };
  const bmp = await createImageBitmap(file, { imageOrientation: 'from-image' });
  // Les petites photos sont agrandies : Tesseract lit mieux des caractères d'au moins 25 px de haut.
  const scale = bmp.width < o.minW ? o.minW / bmp.width : Math.min(1, o.maxW / bmp.width);
  const c = document.createElement('canvas');
  const w = (c.width = Math.round(bmp.width * scale));
  const h = (c.height = Math.round(bmp.height * scale));
  const g = c.getContext('2d', { willReadFrequently: true });
  g.imageSmoothingQuality = 'high';
  g.drawImage(bmp, 0, 0, w, h);
  bmp.close?.();
  const img = g.getImageData(0, 0, w, h);
  const d = img.data;
  const Y = new Uint8ClampedArray(w * h);
  for (let i = 0, j = 0; j < Y.length; i += 4, j++) Y[j] = (d[i] * 77 + d[i + 1] * 150 + d[i + 2] * 29) >> 8;
  const out = o.norm ? flatten(Y, w, h, o.block) : stretch(Y);
  for (let i = 0, j = 0; j < out.length; i += 4, j++) d[i] = d[i + 1] = d[i + 2] = out[j];
  g.putImageData(img, 0, 0);
  c.scale = scale;
  return c;
}

function stretch(Y) {
  let lo = 255, hi = 0;
  for (const v of Y) { if (v < lo) lo = v; if (v > hi) hi = v; }
  const span = Math.max(1, hi - lo);
  return Y.map((v) => ((v - lo) * 255) / span);
}

// Fond estimé par blocs (maximum local = papier), lissé, puis interpolé : le texte devient noir sur blanc uniforme.
export function flatten(Y, w, h, B) {
  const bw = Math.ceil(w / B), bh = Math.ceil(h / B);
  let bg = new Float32Array(bw * bh);
  for (let by = 0; by < bh; by++) for (let bx = 0; bx < bw; bx++) {
    // 2e plus grande valeur d'un échantillon : résiste aux reflets ponctuels
    let m1 = 0, m2 = 0;
    for (let y = by * B; y < Math.min(h, by * B + B); y += 2) for (let x = bx * B; x < Math.min(w, bx * B + B); x += 2) {
      const v = Y[y * w + x];
      if (v > m1) { m2 = m1; m1 = v; } else if (v > m2) m2 = v;
    }
    bg[by * bw + bx] = m2;
  }
  // Maximum 3×3 (un bloc couvert de texte prend le papier voisin), puis deux flous 3×3.
  const pass = (src, f) => {
    const dst = new Float32Array(src.length);
    for (let y = 0; y < bh; y++) for (let x = 0; x < bw; x++) {
      let acc = f === 'max' ? 0 : 0, n = 0;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const yy = y + dy, xx = x + dx;
        if (yy < 0 || xx < 0 || yy >= bh || xx >= bw) continue;
        const v = src[yy * bw + xx];
        if (f === 'max') acc = Math.max(acc, v); else { acc += v; n++; }
      }
      dst[y * bw + x] = f === 'max' ? acc : acc / n;
    }
    return dst;
  };
  bg = pass(pass(pass(bg, 'max'), 'avg'), 'avg');
  // Niveau du papier : une zone bien plus sombre que lui (table, fond) devient blanche.
  const sorted = Float32Array.from(bg).sort();
  const paper = sorted[Math.floor(sorted.length * 0.9)] || 255;
  const out = new Uint8ClampedArray(w * h);
  for (let y = 0; y < h; y++) {
    const fy = Math.min(bh - 1, Math.max(0, y / B - 0.5)), y0 = Math.floor(fy), y1 = Math.min(bh - 1, y0 + 1), ty = fy - y0;
    for (let x = 0; x < w; x++) {
      const fx = Math.min(bw - 1, Math.max(0, x / B - 0.5)), x0 = Math.floor(fx), x1 = Math.min(bw - 1, x0 + 1), tx = fx - x0;
      const b = (bg[y0 * bw + x0] * (1 - tx) + bg[y0 * bw + x1] * tx) * (1 - ty) + (bg[y1 * bw + x0] * (1 - tx) + bg[y1 * bw + x1] * tx) * ty;
      if (b < paper * 0.35) { out[y * w + x] = 255; continue; }
      const r = Y[y * w + x] / Math.max(1, b); // 1 = papier, < 1 = encre
      out[y * w + x] = r >= 0.92 ? 255 : Math.max(0, (r - 0.35) / 0.57) * 255;
    }
  }
  return out;
}

/** Somme des lignes comparée au sous-total (ou au total) du reçu : plus le score est haut, meilleure est la lecture. */
export function scoreRead(lines) {
  const p = parseReceiptText(lines);
  const sum = p.lines.reduce((a, l) => a + l.amount, 0);
  const target = expectedSum(p);
  const gap = target ? Math.abs(sum - target) : null;
  return { score: p.lines.length - (gap == null ? 0 : Math.min(10, gap)), exact: gap != null && gap <= 0.05 };
}

// Le moteur reste chargé quelques minutes : la photo suivante (ou la deuxième moitié d'un long reçu) part aussitôt.
let engine = null; // { worker, timer, onProgress }
const IDLE_MS = 3 * 60 * 1000;

async function getEngine() {
  if (engine) { clearTimeout(engine.timer); return engine; }
  const T = await loadLib();
  const e = { worker: null, timer: null, onProgress: () => {} };
  e.worker = await T.createWorker('fra', 1, {
    workerPath: base + 'worker.min.js',
    corePath: base,
    langPath: base,
    gzip: true,
    logger: (m) => { if (m.status === 'recognizing text') e.onProgress(m.progress); },
  });
  engine = e;
  return e;
}

function release() {
  if (!engine) return;
  const e = engine;
  clearTimeout(e.timer);
  e.timer = setTimeout(() => { if (engine === e) engine = null; e.worker.terminate(); }, IDLE_MS);
}

/** Charge le moteur d'avance (à l'ouverture de l'écran d'ajout) : la première photo n'attend plus. */
export function warmUp() {
  return getEngine().then(release).catch(() => {});
}

/**
 * Lit une photo de reçu. Retourne les lignes de texte prêtes pour parseReceiptText.
 * onProgress(fraction, numéro de lecture) ; les lectures suivantes n'ont lieu que si la somme ne boucle pas.
 * Propriété `info` du résultat : { passes, exact, fixed } (nombre de lectures, somme qui boucle, montants corrigés).
 */
export async function photoToLines(file, onProgress = () => {}, opts = {}) {
  const e = await getEngine();
  try {
    const plan = opts.single || opts.raw ? [{ ...opts }] : PASSES.slice(0, opts.maxPasses || PASSES.length).map((p) => ({ ...opts, ...p }));
    const groups = []; // lignes du reçu, de haut en bas : { xc, yc, slope, h, x0, x1, cands: [lectures] } en pixels de la photo
    let best = null;
    let view = null; // image nettoyée de la 1re lecture : sert aux vignettes de vérification
    for (let pass = 0; pass < plan.length; pass++) {
      // Chaque lecture a deux étapes (repérage, puis relecture des lignes redressées) : une seule barre de progression.
      let stage = 0;
      e.onProgress = (p) => onProgress(stage ? 0.6 + p * 0.4 : p * 0.6, pass + 1);
      const { rows, canvas } = await readOnce(e.worker, file, plan[pass], () => { stage = 1; });
      if (opts.raw) return rows.map((r) => r.cands.at(-1));
      view = view || canvas;
      mergeRows(groups, rows);
      const res = settle(groups.map((g) => consensus(g.cands)), scoreRead);
      if (!best || res.exact || res.score >= best.score) {
        best = { ...res, passes: pass + 1, boxes: (res.lines.src || []).map((ids) => lineBox(ids.map((i) => groups[i]).filter(Boolean), groups)) };
      }
      if (res.exact) break;
    }
    const lines = best ? [...best.lines] : [];
    const info = best ? { passes: best.passes, exact: best.exact, fixed: best.fixed } : { passes: 0, exact: false, fixed: 0 };
    Object.defineProperty(lines, 'info', { value: info });
    Object.defineProperty(lines, 'crops', { value: best && view && opts.crops !== false ? makeCrops(view, lines, best.boxes) : [] });
    return lines;
  } catch (err) {
    // Moteur en panne (mémoire, onglet mis en veille) : on repart d'un moteur neuf la prochaine fois.
    if (engine === e) { engine = null; e.worker.terminate().catch(() => {}); }
    throw err;
  } finally {
    e.onProgress = () => {};
    release();
  }
}

/** Réunit les lignes d'une nouvelle lecture à celles déjà connues (même hauteur sur la photo, à la pente près). */
const yAt = (g, x) => g.yc + g.slope * (x - g.xc);
function mergeRows(groups, rows) {
  for (const r of rows) {
    let hit = null, hitD = Infinity;
    for (const g of groups) {
      // Écart vertical mesuré aux deux points d'ancrage : une pente mal estimée d'un côté ne fait pas rater la ligne.
      const d = Math.min(Math.abs(yAt(g, r.xc) - r.yc), Math.abs(yAt(r, g.xc) - g.yc));
      if (d < hitD) { hitD = d; hit = g; }
    }
    if (hit && hitD < 0.6 * Math.min(hit.h, r.h)) {
      hit.cands.push(...r.cands);
      hit.x0 = Math.min(hit.x0, r.x0);
      hit.x1 = Math.max(hit.x1, r.x1);
    } else groups.push({ ...r, cands: [...r.cands] });
  }
  groups.sort((a, b) => a.yc - b.yc);
}

/** Rectangle de la photo qui contient une ligne d'achat (une ou plusieurs lignes du reçu), sur toute la largeur du texte. */
function lineBox(own, all) {
  if (!own.length) return null;
  const pct = (xs, q) => xs.slice().sort((a, b) => a - b)[Math.min(xs.length - 1, Math.floor(xs.length * q))];
  const X0 = pct(all.map((g) => g.x0), 0.05);
  const X1 = pct(all.map((g) => g.x1), 0.95);
  const ys = own.flatMap((g) => [yAt(g, X0) - g.h * 1.15, yAt(g, X0) + g.h * 1.15, yAt(g, X1) - g.h * 1.15, yAt(g, X1) + g.h * 1.15]);
  return { x0: X0 - own[0].h, x1: X1 + own[0].h, y0: Math.min(...ys), y1: Math.max(...ys) };
}

/** Vignette de chaque ligne d'achat, découpée dans l'image nettoyée : pour comparer au reçu sans le ressortir. */
function makeCrops(view, lines, boxes) {
  const k = view.scale;
  const c = document.createElement('canvas');
  const g = c.getContext('2d');
  return lines.map((text, i) => {
    const b = boxes[i];
    if (!b || text.startsWith('[Section]') || i > 120) return null;
    const x = Math.max(0, b.x0 * k), y = Math.max(0, b.y0 * k);
    const w = Math.min(view.width, b.x1 * k) - x, h = Math.min(view.height, b.y1 * k) - y;
    if (w < 20 || h < 8 || h > view.height / 4) return null;
    const f = Math.min(1, 720 / w);
    c.width = Math.round(w * f);
    c.height = Math.round(h * f);
    g.drawImage(view, x, y, w, h, 0, 0, c.width, c.height);
    return c.toDataURL('image/jpeg', 0.55);
  });
}

/** Une lecture : lignes repérées, avec pour chacune sa lecture directe et sa relecture redressée. */
async function readOnce(worker, file, opts, onSecondStage = () => {}) {
  const canvas = await prepare(file, opts);
  if (opts.debug) window.__ocrCanvas = canvas;
  // 1re étape, mode « texte épars » (11) : chaque fragment est repéré seul, sans supposer des lignes droites ;
  // les lignes sont reconstituées d'après la position des fragments.
  await worker.setParameters({ preserve_interword_spaces: '1', tessedit_pageseg_mode: '11' });
  const { data } = await worker.recognize(canvas, {}, { text: true, blocks: true });
  const frags = [];
  for (const b of data.blocks || []) for (const p of b.paragraphs) for (const l of p.lines) {
    const bl = l.baseline;
    const slope = bl && bl.x1 > bl.x0 ? (bl.y1 - bl.y0) / (bl.x1 - bl.x0) : NaN;
    frags.push({ text: l.text, ...l.bbox, slope });
  }
  const rows = rowsWithBoxes(frags);
  if (!rows.length) return { rows: [], canvas };
  let again = rows.map(() => '');
  // Au-delà de 90 lignes, ce n'est pas un reçu lisible d'un coup (ou c'est du bruit) : pas de relecture.
  if (opts.reread !== false && rows.length <= 90) {
    // 2e étape : chaque ligne est redressée et prolongée sur toute la largeur du reçu, puis l'ensemble est relu
    // comme un texte bien droit. Un prix que la 1re étape n'avait pas vu (pli, ombre) est ainsi retrouvé.
    const sheet = rectify(canvas, rows);
    if (opts.debug) window.__ocrSheet = sheet.canvas;
    onSecondStage();
    await worker.setParameters({ tessedit_pageseg_mode: '6' });
    const second = await worker.recognize(sheet.canvas, {}, { text: true, blocks: true });
    const parts = rows.map(() => []);
    for (const b of second.data.blocks || []) for (const p of b.paragraphs) for (const l of p.lines) {
      const mid = (l.bbox.y0 + l.bbox.y1) / 2;
      const i = Math.floor(mid / sheet.stripH);
      // Seulement le texte au cœur de la bande : les bords peuvent porter un bout de la ligne voisine.
      if (parts[i] && l.text.trim() && Math.abs(mid - (i + 0.5) * sheet.stripH) < sheet.band * 0.6) {
        parts[i].push({ x: l.bbox.x0, text: l.text.replace(/\s+/g, ' ').trim() });
      }
    }
    again = parts.map((ps) => ps.sort((a, b) => a.x - b.x).map((q) => q.text).join(' '));
  }
  const k = canvas.scale;
  return {
    canvas,
    rows: rows.map((r, i) => ({
      xc: r.xc / k, yc: r.yc / k, slope: r.slope, h: r.h / k, x0: r.x0 / k, x1: r.x1 / k,
      cands: [r.text, again[i]].filter(Boolean),
    })),
  };
}

/**
 * Feuille redressée : une bande par ligne, empilées. Chaque bande suit la pente de sa ligne et couvre toute la
 * largeur du texte du reçu ; les petites écritures sont agrandies (Tesseract lit mieux vers 32 px de haut).
 */
function rectify(canvas, rows) {
  const H = rows[0].h;
  const k = Math.max(1, Math.min(2.5, 34 / H));
  const pad = Math.round(H * 0.8);
  const X0 = Math.max(0, Math.min(...rows.map((r) => r.x0)) - pad);
  const X1 = Math.min(canvas.width, Math.max(...rows.map((r) => r.x1)) + pad);
  // Interligne : écart médian entre lignes voisines. La bande ne garde que sa ligne (un demi-interligne de
  // chaque côté), séparée des autres par du blanc : les lignes voisines n'y débordent pas.
  const gaps = rows.slice(1).map((r, i) => r.yc - rows[i].yc).filter((d) => d > H * 0.6 && d < H * 3).sort((a, b) => a - b);
  const pitch = gaps.length ? gaps[Math.floor(gaps.length / 2)] : H * 1.5;
  const band = Math.max(H * 0.6, Math.min(H * 0.95, pitch * 0.55)) * k;
  const stripH = Math.round(band * 2 + H * 0.9 * k);
  const out = document.createElement('canvas');
  out.width = Math.round((X1 - X0) * k);
  out.height = stripH * rows.length;
  const g = out.getContext('2d');
  g.fillStyle = '#fff';
  g.fillRect(0, 0, out.width, out.height);
  g.imageSmoothingQuality = 'high';
  rows.forEach((r, i) => {
    const mid = i * stripH + stripH / 2;
    g.save();
    g.beginPath();
    g.rect(0, mid - band, out.width, band * 2);
    g.clip();
    // Point (x, yc + s·(x − xc)) de la photo → (k·(x − X0), milieu de la bande)
    const s = r.slope;
    g.setTransform(k, -s * k, 0, k, -X0 * k, mid - k * (r.yc - s * r.xc));
    g.drawImage(canvas, 0, 0);
    g.restore();
  });
  return { canvas: out, stripH, band, k, X0 };
}
