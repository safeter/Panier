// Remet en forme le texte brut d'une photo de reçu (OCR) avant le découpage en lignes d'achat.
// Fonction pure, testée dans tests/ocrclean.test.mjs.
//
// Ce que font les reçus d'épicerie québécois (Provigo, Maxi, IGA, Metro, Super C) :
//  - code-barres ou code PLU devant le nom : « 06038301714 MANDARIN FM MRJ 6.25 », « 4011 BANANES »
//  - code de taxe collé au nom (MRJ, FP, T…) ;
//  - quantité, poids ou offre sur la ligne suivante, avec le montant :
//      « COURONNE BROCOLI MRJ » puis « 2 @ $2.00      4.00 »
//      « BANANES » puis « 1.475 kg @ $1.96/kg      2.89 »
//      « SN CHED MRBRE LG » puis « $5.99 ch ou 2/$11.00 KB » puis « 2 @ 2/$11.00      11.00 »
//  - l'OCR confond « @ » avec 6, & ou a, et « $ » avec S, s, 5 ou 8.
// Le montant d'une ligne « quantité @ prix » est recalculé ; s'il ne concorde pas avec le montant lu,
// le calcul l'emporte (deux nombres lus valent mieux qu'un).

const MONEY = '\\d{1,4}[,.]\\d{2}';
const DOLLAR = '[$Ss58]?';
const AT = '(?:@|©|®|&|«|6|a|e)';
// « @ » est parfois lu 6, 8, a ou e : accepté seulement devant une offre (« 3/ ») ou un prix (« $1.96 », « s1.96 »).
const QTY_START = /^\d+(?:[,.]\d{1,3})?\s*(?:k[gq9a]|lb)?\s*(?:[@©®&«]|[68ae]\s+(?=\d+\s*\/|[$Ss]\s?\d))/i;
// Ligne de quantité : « 2 @ … », « 1.475 kg @ … », « 3 6 3/84.98 » (6 = @ mal lu)
const QTY_LINE = new RegExp(`^(\\d+(?:[,.]\\d{1,3})?)\\s*(k[gq9a]|lb)?\\s*${AT}\\s*(.*)$`, 'i');
const INFO_LINE = /\bch\.?\s+ou\b|\bchacun\b|\bea\b\s+or|prix\s+r[ée]g|^[$Ss]?\s*\d+[,.]\d{2}\s*(?:ch|ea)\b|\b[l1I][mn]t\b\s*\d|\blimite\b/i; // « $5.99 ch ou 2/$11.00 »
const SECTION = /^\d{1,3}\s*-\s*([A-ZÉÈÀÇ][A-ZÉÈÀÇ '&-]{3,})\s*$/;
const SECTION_GLUED = new RegExp(`^\\d{2,3}\\s*-\\s*([A-ZÉÈÀÇ]{5,}(?: (?:ET|DE|DU|DES|ET LES) [A-ZÉÈÀÇ]{4,}| [A-ZÉÈÀÇ]{5,})?)\\S*\\s+(.*\\b${MONEY}\\s*[A-Z*]{0,4}\\W*)$`);
// Montant en fin de ligne, suivi au plus d'un code de taxe ; « 3,25% » (lait) n'est pas un montant.
const PRICE_END = new RegExp(`(-?${MONEY})\\s*\\$?\\s*[A-Z*]{0,4}[^\\w%]*$`);
const ONLY_PRICE = new RegExp(`^${DOLLAR}(-?${MONEY})\\s*[A-Z*]{0,4}\\W*$`);

const num = (s) => parseFloat(String(s).replace(',', '.'));
const fmt = (n) => n.toFixed(2).replace('.', ',');
const round = (n) => Math.round(n * 100) / 100;

/** Nettoyage caractère par caractère d'une ligne. */
export function cleanLine(l) {
  return l
    .replace(/(\d)\s*[«»]\s*(?=[$Ss]?\d)/g, '$1 @ ')                 // « 4 «7,77 » : @ lu comme un guillemet
    .replace(/[|¦_~`"“”‘’»«…—]+/g, ' ')
    .replace(/(\d)\s*[,.]\s+(\d{2})\b/g, '$1,$2')               // « 4, 99 » -> « 4,99 »
    .replace(/(\d)\s+[,.](\d{2})\b/g, '$1,$2')                  // « 4 ,99 » -> « 4,99 »
    .replace(/(\d[,.])[OoD](\d)/g, '$10$2').replace(/(\d[,.]\d)[OoD]\b/g, '$10') // « 4,O9 » -> « 4,09 »
    .replace(/(\d)\s?S\b/g, '$1 $')                             // « 4,99 S » -> « 4,99 $ »
    .replace(/\s+/g, ' ')
    .trim();
}

/** Retire codes-barres, codes PLU, codes de taxe et débris en tête de ligne. */
export function cleanName(s) {
  return s
    .replace(/^[^A-Za-z0-9À-ÿ(]+/, '')
    .replace(/^\S{1,2}\s+(?=\(?\d{4,})/, '')                   // débris « sc », « È » devant un code
    .replace(/^\(\d{1,2}\)\s*/, '')                              // « (2)0333… »
    .replace(/^\d{4,14}\s+(?=\S*[A-Za-zÀ-ÿ])/, '')              // code-barres ou PLU
    .replace(/^(?=\S*\d{6})\S{7,16}\s+(?=\S*[A-Za-zÀ-ÿ])/, '')   // code-barres avec un caractère mal lu (« 0603831374} »)
    // Code de taxe Provigo/Maxi (MRJ, lu aussi MRy, MRI, MRU, HRJ, MK), seulement en fin de libellé ou devant le prix :
    // « PEPSI MAX » garde son nom.
    .replace(/\s+[MH][RK][A-Za-z1]?\.?(?=\s+-?\d+[,.]\d{2}\b|\s*$)/g, '')
    .replace(/\s+(?:KB|FP[A-Z]?|HMRJ|FPMRJ)\b/g, '')
    // Débris en fin de libellé (bout de prix mal lu, pli du papier) : « CAROTT MINI à à » → « CAROTT MINI »
    .replace(/(?:\s+(?!(?:kg|g|ml|l|lb|un)\b)(?:[a-zà-ÿ]{1,2}|[^\sA-Za-z0-9À-ÿ%$*]+))+$/, '')
    .replace(/[\s.,:;'\-–]+$/, '')
    .trim();
}

function dealAmount(rest, qty, weighed) {
  // Retourne les montants calculables d'après l'offre, et le montant imprimé en fin de ligne s'il y en a un.
  const cands = [];
  let used = 0;
  const alt = (p) => { // « $4.98 » lu « 84.98 » ou « 54.98 » : on garde aussi la version sans le 1er chiffre
    const out = [num(p)];
    if (/^[58]\d/.test(p)) out.push(num(p.slice(1)));
    return out;
  };
  let m = rest.match(new RegExp(`^\\s*(\\d+)\\s*/\\s*${DOLLAR}\\s*(${MONEY})`));
  if (m) {
    for (const p of alt(m[2])) cands.push(round((qty / Number(m[1])) * p));
    used = m[0].length;
  } else if ((m = rest.match(new RegExp(`^\\s*${DOLLAR}\\s*(${MONEY})\\s*(?:\\/\\s*k\\S*|ch|ea)?`, 'i')))) {
    for (const p of alt(m[1])) cands.push(round(qty * p));
    used = m[0].length;
  }
  const tail = rest.slice(used);
  const pm = tail.match(PRICE_END);
  const printed = pm ? num(pm[1]) : null;
  return { cands, printed, weighed };
}

function pickAmount({ cands, printed }) {
  if (!cands.length) return printed;
  if (printed != null) {
    if (cands.some((c) => Math.abs(c - printed) <= 0.02)) return printed;
    return cands.reduce((a, b) => (Math.abs(b - printed) < Math.abs(a - printed) ? b : a));
  }
  return cands[0];
}

/**
 * @param {string} text sortie brute de l'OCR
 * @returns {string[]} lignes au format attendu par parseReceiptText
 *   (« 2 x NOM 4,00 », « NOM 1,475 kg @ 1,96 $/kg 2,89 », « NOM 6,25 », « [Section] FRUITS ET LEGUMES »)
 */
export function cleanOcrLines(text) {
  const raw = String(text || '').split(/\r?\n/).map((l, i) => ({ l: cleanLine(l), i })).filter((x) => x.l.length > 1);
  const out = [];
  const src = []; // pour chaque ligne produite, les numéros des lignes d'origine (pour retrouver leur image)
  let pending = null; // ligne de produit sans prix, en attente de sa ligne de quantité
  const push = (t, ids) => { out.push(t); src.push(ids); };
  const flush = () => { if (pending) push(pending.name, pending.ids); pending = null; };

  for (const { l: line, i } of raw) {
    const sec = line.match(SECTION);
    if (sec) { flush(); push(`[Section] ${sec[1].trim()}`, [i]); continue; }
    // Papier froissé : le titre de rayon et la ligne du produit suivant lus sur une même ligne.
    const glued = line.match(SECTION_GLUED);
    if (glued) {
      flush();
      push(`[Section] ${glued[1].trim()}`, [i]);
      push(cleanName(glued[2]), [i]);
      continue;
    }

    if (TAX_ONLY.test(line)) { if (pending) pending.ids.push(i); continue; } // code de taxe passé à la ligne (« FPMRJ »)
    if (INFO_LINE.test(line)) { if (pending) pending.ids.push(i); continue; } // « $5.99 ch ou 2/$11.00 » : le montant vient à la ligne suivante

    const q = pending && line.match(QTY_LINE);
    if (q) {
      const qty = num(q[1]);
      const weighed = !!q[2];
      const amount = pickAmount(dealAmount(q[3], qty, weighed));
      if (amount != null && amount > 0 && amount < 1000) {
        const name = cleanName(pending.name);
        if (weighed) {
          const unit = q[3].match(new RegExp(`${DOLLAR}\\s*(${MONEY})`));
          push(`${name} ${String(qty).replace('.', ',')} kg @ ${unit ? fmt(num(unit[1])) : ''} $/kg ${fmt(amount)}`, [...pending.ids, i]);
        } else {
          push(`${qty > 1 ? `${qty} x ` : ''}${name} ${fmt(amount)}`, [...pending.ids, i]);
        }
        pending = null;
        continue;
      }
    }

    const op = pending && line.match(ONLY_PRICE);
    if (op) { push(`${cleanName(pending.name)} ${op[1]}`, [...pending.ids, i]); pending = null; continue; }

    const hasPrice = PRICE_END.test(line);
    // Débris sans lettres ni prix (pli du papier, ombre) : on garde le produit en attente.
    if (pending && !hasPrice && (line.match(/[A-Za-z0-9À-ÿ]/g) || []).length < 5) continue;
    flush();
    const name = cleanName(line);
    if (hasPrice) { push(/[A-Za-zÀ-ÿ]{2}/.test(name) ? name : line, [i]); continue; }
    // Ligne sans prix : nom de produit possible si elle contient des lettres
    if (/[A-Za-zÀ-ÿ]{3}/.test(name)) pending = { name, ids: [i] }; else push(line, [i]);
  }
  flush();
  Object.defineProperty(out, 'src', { value: src }); // non énumérable : le résultat reste un simple tableau de textes
  return out;
}

/**
 * Reconstitue les lignes du reçu à partir des fragments lus un à un (mode « texte épars » de Tesseract).
 *
 * 1. Les fragments sont regroupés en lignes en suivant la pente d'ensemble du texte.
 * 2. Les prix de la colonne de droite sont traités à part : sur un reçu courbé, froissé ou photographié de biais,
 *    ils peuvent se trouver une ligne entière plus haut ou plus bas que leur produit. Ils sont attribués dans
 *    l'ordre, de haut en bas, aux lignes qui attendent un prix (un produit, une ligne « 2 @ … »), jamais de
 *    préférence à un titre de rayon ou à un code de taxe isolé (voir assignPrices).
 *
 * @param {{text:string, x0:number, y0:number, x1:number, y1:number, slope?:number}[]} frags
 * @returns {{text:string, x0:number, y0:number, x1:number, y1:number, xc:number, yc:number, slope:number, h:number,
 *   price?: {xc:number, yc:number}}[]}
 *   lignes de haut en bas ; (xc, yc) et slope décrivent la droite qui suit la ligne ; h : hauteur médiane du texte ;
 *   price : position du prix attribué, quand il vient de la colonne de droite.
 */
export function rowsWithBoxes(frags, opts = {}) {
  const all = frags
    .map((f) => ({ ...f, text: f.text.replace(/\s+/g, ' ').trim(), h: f.y1 - f.y0, cy: (f.y0 + f.y1) / 2 }))
    .filter((f) => f.text && f.h > 0);
  if (!all.length) return [];
  const hs = all.map((f) => f.h).sort((a, b) => a - b);
  const H = hs[Math.floor(hs.length / 2)];
  const slopes = all.filter((f) => f.x1 - f.x0 > 6 * H && Number.isFinite(f.slope)).map((f) => f.slope).sort((a, b) => a - b);
  const base = slopes.length ? slopes[Math.floor(slopes.length / 2)] : 0;
  // Pente d'ensemble : médiane des lignes de base des fragments assez longs pour qu'elle se mesure.
  const S = base;

  // Colonne des prix : fragments faits d'un seul montant, alignés à droite (au moins trois pour parler de colonne).
  const lone = all.filter((f) => COLUMN_PRICE.test(cleanLine(f.text)));
  let column = [];
  let right = Infinity; // bord droit de la colonne des prix, donc du texte du reçu
  if (opts.column !== false && lone.length >= 3) {
    const xs = lone.map((f) => f.x1).sort((a, b) => a - b);
    right = xs[Math.floor(xs.length / 2)];
    const width = Math.max(...all.map((f) => f.x1)) - Math.min(...all.map((f) => f.x0));
    column = lone.filter((f) => Math.abs(f.x1 - right) < Math.max(2 * H, width * 0.06));
    if (column.length < 3) { column = []; right = Infinity; }
  }
  const inColumn = new Set(column);
  // Ce qui est à droite de la colonne des prix n'est pas sur le reçu (table, objets, reflets).
  const F = all.filter((f) => !inColumn.has(f) && f.x0 < right + 2 * H);

  const headOf = (r) => r.reduce((a, b) => (b.x1 - b.x0 > a.x1 - a.x0 ? b : a));
  const groups = [];
  for (const f of [...F].sort((a, b) => a.x0 - b.x0)) {
    let best = null, bestD = Infinity;
    for (const r of groups) {
      const last = r[r.length - 1];
      if (last.x1 > f.x0 + H) continue; // chevauchement : pas sur la même ligne
      const predicted = last.cy + S * ((f.x0 + f.x1) / 2 - (last.x0 + last.x1) / 2);
      const d = Math.abs(f.cy - predicted);
      if (d < bestD) { bestD = d; best = r; }
    }
    if (best && bestD < 0.6 * H) best.push(f); else groups.push([f]);
  }
  const rows = groups
    .sort((a, b) => a[0].cy - b[0].cy)
    .map((r) => {
      const head = headOf(r);
      return {
        text: r.map((f) => f.text).join(' '),
        x0: Math.min(...r.map((f) => f.x0)), x1: Math.max(...r.map((f) => f.x1)),
        y0: Math.min(...r.map((f) => f.y0)), y1: Math.max(...r.map((f) => f.y1)),
        xc: (head.x0 + head.x1) / 2, yc: head.cy, slope: S, h: H,
      };
    });
  if (!column.length) return rows;

  const prices = column.sort((a, b) => a.cy - b.cy).map((f) => ({ text: f.text, xc: (f.x0 + f.x1) / 2, yc: f.cy, x0: f.x0, x1: f.x1, y0: f.y0, y1: f.y1 }));
  const gaps = rows.slice(1).map((r, i) => r.yc - rows[i].yc).filter((d) => d > H * 0.6 && d < H * 3).sort((a, b) => a - b);
  const pitch = gaps.length ? gaps[Math.floor(gaps.length / 2)] : H * 1.5;
  const pairs = assignPrices(rows, prices, pitch);
  const taken = new Set();
  for (const [i, j] of pairs) {
    const r = rows[i], p = prices[j];
    taken.add(j);
    r.text = `${r.text} ${p.text}`;
    r.price = { xc: p.xc, yc: p.yc };
    r.x1 = Math.max(r.x1, p.x1);
  }
  // Prix resté seul : gardé comme ligne à part (il peut compléter la ligne précédente, voir cleanOcrLines).
  prices.forEach((p, j) => {
    if (!taken.has(j)) rows.push({ text: p.text, x0: p.x0, x1: p.x1, y0: p.y0, y1: p.y1, xc: p.xc, yc: p.yc, slope: S, h: H });
  });
  const colX = Math.min(...prices.map((p) => p.x0));
  rows.forEach((r) => { r.colX = colX; r.colX1 = right; });
  return rows.sort((a, b) => (a.yc + a.slope * (colX - a.xc)) - (b.yc + b.slope * (colX - b.xc)));
}

const COLUMN_PRICE = new RegExp(`^[$]?-?${MONEY}-?\\s*[A-Z*]{0,3}$`);
const TAX_ONLY = /^(?:[FPH]{0,2}M[RA][A-Za-z1]?|FP[A-Z]{0,3}|[FPTGHQ]{1,2})$/;

/** Ce qu'une ligne du reçu attend de la colonne des prix. */
export function rowKind(text, nextText = '') {
  const t = cleanLine(text);
  if (/^\d{1,3}\s*-\s*[A-ZÉÈÀÇ]{3,}/.test(t)) return 'section';   // « 22-PRODUITS LAITIERS »
  if (INFO_LINE.test(t)) return 'info';                             // « $5.99 ch ou 2/$11.00 »
  // « 2 @ $2.00 », « 1.475 kg @ $1.96/kg » : le prix unitaire n'est pas le montant ; il manque tant qu'un
  // deuxième montant ne suit pas.
  if (QTY_START.test(t)) return (t.replace(QTY_START, '').match(new RegExp(MONEY, 'g')) || []).length >= 2 ? 'priced' : 'qty';
  if (PRICE_END.test(t)) return 'priced';                          // a déjà son montant
  if (TAX_ONLY.test(t) || ((t.match(/[A-Za-zÀ-ÿ]/g) || []).length < 3 && !/\d{6}/.test(t))) return 'junk';
  // Produit dont la quantité ou le poids suit : c'est cette ligne-là qui porte le montant.
  const n = cleanLine(nextText);
  if (n && (QTY_START.test(n) || INFO_LINE.test(n))) return 'head';
  return 'product';
}

/**
 * Attribue les prix de la colonne de droite aux lignes, dans l'ordre (programmation dynamique).
 * Coût : écart vertical (en interlignes, au carré), prix laissé seul, ligne de produit laissée sans prix,
 * prix donné à une ligne qui n'en attend pas (titre de rayon, code de taxe, ligne qui a déjà son montant).
 * @returns {[number, number][]} paires [ligne, prix]
 */
export function assignPrices(rows, prices, pitch) {
  const n = rows.length, m = prices.length;
  if (!n || !m) return [];
  const delta = (i, j) => prices[j].yc - (rows[i].yc + rows[i].slope * (prices[j].xc - rows[i].xc));
  // Décalage d'ensemble entre la colonne et le texte (cadres de hauteurs différentes) : médiane des écarts au plus proche.
  const nearest = prices.map((_, j) => rows.reduce((a, _r, i) => (Math.abs(delta(i, j)) < Math.abs(a) ? delta(i, j) : a), Infinity)).sort((a, b) => a - b);
  const bias = nearest[Math.floor(nearest.length / 2)];
  const kinds = rows.map((r, i) => rowKind(r.text, rows[i + 1]?.text));
  const TAKE = { product: 0, qty: 0, head: 1.2, section: 3, info: 3, junk: 3, priced: 4 };
  const NEED = { product: 1.5, qty: 1.5, head: 0, section: 0, info: 0, junk: 0, priced: 0 };
  const LONE = 2.5;
  const INF = 1e9;
  const solve = (biasAt) => {
    const dp = Array.from({ length: n + 1 }, () => new Float64Array(m + 1).fill(INF));
    const from = Array.from({ length: n + 1 }, () => new Uint8Array(m + 1));
    dp[0][0] = 0;
    for (let i = 0; i <= n; i++) for (let j = 0; j <= m; j++) {
      const c = dp[i][j];
      if (c >= INF) continue;
      if (i < n && c + NEED[kinds[i]] < dp[i + 1][j]) { dp[i + 1][j] = c + NEED[kinds[i]]; from[i + 1][j] = 1; }
      if (j < m && c + LONE < dp[i][j + 1]) { dp[i][j + 1] = c + LONE; from[i][j + 1] = 2; }
      if (i < n && j < m) {
        const d = (delta(i, j) - biasAt(i)) / pitch;
        if (Math.abs(d) <= 1.7) {
          const v = c + TAKE[kinds[i]] + d * d;
          if (v < dp[i + 1][j + 1]) { dp[i + 1][j + 1] = v; from[i + 1][j + 1] = 3; }
        }
      }
    }
    const pairs = [];
    for (let i = n, j = m; i > 0 || j > 0;) {
      const f = from[i][j];
      if (f === 3) { pairs.push([i - 1, j - 1]); i--; j--; } else if (f === 1) i--; else j--;
    }
    return pairs.reverse();
  };
  // 1er passage avec le décalage d'ensemble ; 2e avec le décalage local observé (papier courbé : la colonne des
  // prix glisse peu à peu, parfois d'une ligne entière, et ce glissement est le même pour les lignes voisines).
  const first = solve(() => bias);
  const local = rows.map((_, i) => {
    const near = first.filter(([pi]) => Math.abs(pi - i) <= 5).map(([pi, pj]) => delta(pi, pj)).sort((a, b) => a - b);
    return near.length >= 2 ? near[Math.floor(near.length / 2)] : bias;
  });
  return solve((i) => local[i]);
}

/** Même reconstitution, texte seul. */
export function rowsFromFragments(frags) {
  return rowsWithBoxes(frags).map((r) => r.text);
}

// ---------- Plusieurs lectures de la même photo : vote ligne par ligne, puis contrôle par le sous-total ----------

const TAIL_PRICE = new RegExp(`(-?${MONEY})(\\s*\\$?\\s*[A-Z*]{0,4}\\W*)$`);
const JUNK_TAIL_PRICE = new RegExp(`(-?${MONEY})(?:\\s+[^\\s\\d]{1,3}){1,3}\\W*$`);
const normPrice = (p) => p.replace('.', ',');

function lev(a, b) {
  if (a === b) return 0;
  const prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let last = prev[0];
    prev[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const tmp = prev[j];
      prev[j] = Math.min(prev[j] + 1, prev[j - 1] + 1, last + (a[i - 1] === b[j - 1] ? 0 : 1));
      last = tmp;
    }
  }
  return prev[b.length];
}

/** Distance entre deux libellés, de 0 (identiques) à 1, sans tenir compte de la casse ni des espaces. */
export function nameDistance(a, b) {
  const x = a.toLowerCase().replace(/[^a-z0-9à-ÿ]+/g, '');
  const y = b.toLowerCase().replace(/[^a-z0-9à-ÿ]+/g, '');
  if (!x.length && !y.length) return 0;
  return lev(x, y) / Math.max(x.length, y.length);
}

/**
 * Une même ligne du reçu, lue plusieurs fois (échelles différentes, ligne redressée) : texte retenu et autres
 * montants possibles. Le montant est celui lu le plus souvent ; le libellé, la lecture la plus proche des autres.
 * @param {string[]} cands lectures de la ligne (les premières priment à égalité)
 * @returns {{text: string, alts: string[]}} alts : variantes de la ligne avec un autre montant
 */
export function consensus(cands) {
  const C = cands.map(cleanLine).filter(Boolean).map((t) => {
    const m = t.match(TAIL_PRICE);
    if (m) return { t, body: t.slice(0, m.index).trim(), price: normPrice(m[1]), tail: m[2] };
    // Montant suivi de débris (« 1.79 EE EF », « 6.49 x es pce ») : au plus trois bouts de 3 caractères, sans chiffre.
    const j = t.match(JUNK_TAIL_PRICE);
    return j ? { t, body: t.slice(0, j.index).trim(), price: normPrice(j[1]), tail: '' } : { t, body: t, price: null, tail: '' };
  });
  if (!C.length) return { text: '', alts: [] };
  const votes = new Map();
  for (const c of C) if (c.price) votes.set(c.price, (votes.get(c.price) || 0) + 1);
  const ranked = [...votes.entries()].sort((a, b) => b[1] - a[1]);
  const priced = C.filter((c) => c.price).length;
  // Un prix manqué est courant (pli, ombre), un prix inventé est rare : un seul prix lu suffit. Si moins de la
  // moitié des lectures le voient, la ligne sans prix reste une variante que le contrôle du sous-total peut préférer.
  const price = ranked.length ? ranked[0][0] : null;
  // Libellé : la lecture la plus proche de toutes les autres ; à égalité ou à deux lectures, la plus propre
  // (un reçu est en majuscules et en chiffres : minuscules isolées et signes sont des débris de lecture).
  const tidy = (t) => (t.match(/[A-ZÀ-Ý0-9]/g) || []).length - 2 * (t.match(/[^A-ZÀ-Ý0-9\s.,%&'’/()@$-]/g) || []).length;
  const bodies = C.filter((c) => /[A-Za-zÀ-ÿ0-9]{2}/.test(c.body)).length ? C.filter((c) => /[A-Za-zÀ-ÿ0-9]{2}/.test(c.body)) : C;
  let body = bodies[0];
  if (bodies.length === 2) body = tidy(bodies[1].body) > tidy(bodies[0].body) ? bodies[1] : bodies[0];
  else if (bodies.length > 2) {
    let bestD = Infinity;
    for (const c of bodies) {
      const d = bodies.reduce((a, o) => a + nameDistance(c.body, o.body), 0) - tidy(c.body) * 0.004;
      if (d < bestD - 1e-9) { bestD = d; body = c; }
    }
  }
  const compose = (p) => (p ? `${body.body} ${p}${C.find((c) => c.price === p)?.tail || ''}`.trim() : body.body);
  const alts = ranked.map(([p]) => p).filter((p) => p !== price).map(compose);
  if (price && priced * 2 < C.length) alts.push(compose(null));
  return { text: compose(price), alts };
}

/**
 * Corrige les montants douteux à l'aide du sous-total imprimé : parmi les lignes dont les lectures ne s'accordent
 * pas, cherche le ou les deux remplacements qui font boucler la somme. `score(lines)` retourne {score, exact}.
 * @param {{text: string, alts: string[]}[]} rows
 * @returns {{lines: string[], exact: boolean, score: number, fixed: number}}
 */
export function settle(rows, score, clean = cleanOcrLines) {
  const texts = rows.map((r) => r.text);
  const evalTexts = (t) => { const lines = clean(t.join('\n')); return { lines, ...score(lines) }; };
  let best = { ...evalTexts(texts), fixed: 0 };
  if (best.exact) return best;
  const swaps = [];
  rows.forEach((r, i) => r.alts.forEach((a) => swaps.push([i, a])));
  let budget = 400;
  for (let a = 0; a < swaps.length && budget > 0; a++) {
    const t1 = texts.slice();
    t1[swaps[a][0]] = swaps[a][1];
    const e1 = evalTexts(t1); budget--;
    if (e1.exact) return { ...e1, fixed: 1 };
  }
  for (let a = 0; a < swaps.length && budget > 0; a++) {
    for (let b = a + 1; b < swaps.length && budget > 0; b++) {
      if (swaps[a][0] === swaps[b][0]) continue;
      const t2 = texts.slice();
      t2[swaps[a][0]] = swaps[a][1];
      t2[swaps[b][0]] = swaps[b][1];
      const e2 = evalTexts(t2); budget--;
      if (e2.exact) return { ...e2, fixed: 2 };
    }
  }
  return best;
}
