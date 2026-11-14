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
const AT = '(?:@|©|®|&|6|a|e)';
// Ligne de quantité : « 2 @ … », « 1.475 kg @ … », « 3 6 3/84.98 » (6 = @ mal lu)
const QTY_LINE = new RegExp(`^(\\d+(?:[,.]\\d{1,3})?)\\s*(k[gq9a]|lb)?\\s*${AT}\\s*(.*)$`, 'i');
const INFO_LINE = /\bch\.?\s+ou\b|\bchacun\b|\bea\b\s+or|prix\s+r[ée]g|^[$Ss]?\s*\d+[,.]\d{2}\s*(?:ch|ea)\b/i; // « $5.99 ch ou 2/$11.00 »
const SECTION = /^\d{1,3}\s*-\s*([A-ZÉÈÀÇ][A-ZÉÈÀÇ '&-]{3,})\s*$/;
const SECTION_GLUED = new RegExp(`^\\d{2,3}\\s*-\\s*([A-ZÉÈÀÇ]{5,}(?: (?:ET|DE|DU|DES|ET LES) [A-ZÉÈÀÇ]{4,}| [A-ZÉÈÀÇ]{5,})?)\\S*\\s+(.*\\b${MONEY}\\s*[A-Z*]{0,4}\\W*)$`);
const PRICE_END = new RegExp(`(-?${MONEY})\\s*\\$?\\s*[A-Z*]{0,4}\\W*$`);
const ONLY_PRICE = new RegExp(`^${DOLLAR}(-?${MONEY})\\s*[A-Z*]{0,4}\\W*$`);

const num = (s) => parseFloat(String(s).replace(',', '.'));
const fmt = (n) => n.toFixed(2).replace('.', ',');
const round = (n) => Math.round(n * 100) / 100;

/** Nettoyage caractère par caractère d'une ligne. */
export function cleanLine(l) {
  return l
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
    .replace(/\s+M[RAH][A-Za-z1]?\b\.?/g, '')                    // MRJ, MRy, MRI (taxe Provigo/Maxi)
    .replace(/\s+(?:KB|FP|HMRJ)\b/g, '')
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
 * Un reçu froissé ou photographié de biais a des lignes courbes : le prix, à droite, n'est pas à la même
 * hauteur que le nom, à gauche. On prolonge la pente de chaque ligne pour rattacher le fragment voisin.
 * @param {{text:string, x0:number, y0:number, x1:number, y1:number, slope?:number}[]} frags
 * @returns {{text:string, x0:number, y0:number, x1:number, y1:number, xc:number, yc:number, slope:number, h:number}[]}
 *   lignes de haut en bas ; (xc, yc) et slope décrivent la droite qui suit la ligne ; h : hauteur médiane du texte.
 */
export function rowsWithBoxes(frags) {
  const F = frags
    .map((f) => ({ ...f, text: f.text.replace(/\s+/g, ' ').trim(), h: f.y1 - f.y0, cy: (f.y0 + f.y1) / 2 }))
    .filter((f) => f.text && f.h > 0);
  if (!F.length) return [];
  const hs = F.map((f) => f.h).sort((a, b) => a - b);
  const H = hs[Math.floor(hs.length / 2)];
  const slopes = F.filter((f) => f.x1 - f.x0 > 6 * H && Number.isFinite(f.slope)).map((f) => f.slope).sort((a, b) => a - b);
  const S = slopes.length ? slopes[Math.floor(slopes.length / 2)] : 0;
  const headOf = (r) => r.reduce((a, b) => (b.x1 - b.x0 > a.x1 - a.x0 ? b : a));
  const slopeOf = (r) => {
    const head = headOf(r);
    return head.x1 - head.x0 > 6 * H && Number.isFinite(head.slope) ? (head.slope + S) / 2 : S;
  };
  const rows = [];
  for (const f of [...F].sort((a, b) => a.x0 - b.x0)) {
    let best = null, bestD = Infinity;
    for (const r of rows) {
      const last = r[r.length - 1];
      if (last.x1 > f.x0 + H) continue; // chevauchement : pas sur la même ligne
      const predicted = last.cy + slopeOf(r) * ((f.x0 + f.x1) / 2 - (last.x0 + last.x1) / 2);
      const d = Math.abs(f.cy - predicted);
      if (d < bestD) { bestD = d; best = r; }
    }
    if (best && bestD < 0.6 * H) best.push(f); else rows.push([f]);
  }
  return rows
    .sort((a, b) => a[0].cy - b[0].cy)
    .map((r) => {
      const head = headOf(r);
      return {
        text: r.map((f) => f.text).join(' '),
        x0: Math.min(...r.map((f) => f.x0)), x1: Math.max(...r.map((f) => f.x1)),
        y0: Math.min(...r.map((f) => f.y0)), y1: Math.max(...r.map((f) => f.y1)),
        xc: (head.x0 + head.x1) / 2, yc: head.cy, slope: slopeOf(r), h: H,
      };
    });
}

/** Même reconstitution, texte seul. */
export function rowsFromFragments(frags) {
  return rowsWithBoxes(frags).map((r) => r.text);
}

// ---------- Plusieurs lectures de la même photo : vote ligne par ligne, puis contrôle par le sous-total ----------

const TAIL_PRICE = new RegExp(`(-?${MONEY})(\\s*\\$?\\s*[A-Z*]{0,4}\\W*)$`);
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
    return m ? { t, body: t.slice(0, m.index).trim(), price: normPrice(m[1]), tail: m[2] } : { t, body: t, price: null, tail: '' };
  });
  if (!C.length) return { text: '', alts: [] };
  const votes = new Map();
  for (const c of C) if (c.price) votes.set(c.price, (votes.get(c.price) || 0) + 1);
  const ranked = [...votes.entries()].sort((a, b) => b[1] - a[1]);
  const priced = C.filter((c) => c.price).length;
  // Un prix manqué est courant (pli, ombre), un prix inventé est rare : un seul prix lu suffit. Si moins de la
  // moitié des lectures le voient, la ligne sans prix reste une variante que le contrôle du sous-total peut préférer.
  const price = ranked.length ? ranked[0][0] : null;
  // Libellé : lecture la plus proche de toutes les autres ; à deux lectures, la plus fournie en lettres.
  const letters = (t) => (t.match(/[A-Za-zÀ-ÿ]/g) || []).length;
  const bodies = C.filter((c) => /[A-Za-zÀ-ÿ0-9]{2}/.test(c.body)).length ? C.filter((c) => /[A-Za-zÀ-ÿ0-9]{2}/.test(c.body)) : C;
  let body = bodies[0];
  if (bodies.length === 2) body = letters(bodies[1].body) > letters(bodies[0].body) * 1.15 ? bodies[1] : bodies[0];
  else if (bodies.length > 2) {
    let bestD = Infinity;
    for (const c of bodies) {
      const d = bodies.reduce((a, o) => a + nameDistance(c.body, o.body), 0);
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
