// Découpe le texte d'un reçu ou d'une commande en ligne (PDF) en lignes d'achat.
// Fonction pure, testée dans tests/pdfparse.test.mjs. Aucun service externe.

const MOIS_FR = { janv: 1, janvier: 1, fev: 2, fevr: 2, fevrier: 2, mars: 3, avr: 4, avril: 4, mai: 5, juin: 6, juil: 7, juillet: 7, aout: 8, sept: 9, septembre: 9, oct: 10, octobre: 10, nov: 11, novembre: 11, dec: 12, decembre: 12 };
const MOIS_EN = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

const STORES = [
  [/lufa/i, 'Fermes Lufa'], [/super\s?c\b/i, 'Super C'], [/\bmaxi\b/i, 'Maxi'], [/\biga\b/i, 'IGA'],
  [/provi[gq]/i, 'Provigo'], [/\bmetro\b/i, 'Metro'], [/adonis/i, 'Adonis'], [/costco/i, 'Costco'],
  [/walmart/i, 'Walmart'], [/jean coutu/i, 'Jean Coutu'], [/pharmaprix/i, 'Pharmaprix'], [/marché tau|tau\b/i, 'Marché Tau'],
];

const MONEY = /(-?\d{1,4}(?:[  ]?\d{3})*[,.]\d{2})\s*\$?/g;
const PAID = /(visa|mastercard|master card|amex|interac|d[ée]bit|cr[ée]dit|comptant|cash|paiement|montant pay)/i;
const SKIP = /(type de trans|\bcompte\b|nombre d.articles|approuv|autoris|sous[- ]?total|^total|\btotal\b|\btps\b|\btvq\b|\bhst\b|\bgst\b|\bqst\b|taxe|\btax\b|livraison|frais|pourboire|paiement|visa|mastercard|amex|interac|débit|crédit|credit|solde|monnaie|change\b|économi|points?\b|consigne|subtotal|delivery|shipping|\btip\b|montant|balance|remboursement|carte cadeau|n° de commande|commande n|order #)/i;
// « TPS 0,20 », « *TVQ », « F=T.P.S 5% 3.98 @ 5.000% 0.20 » (Maxi, Provigo)
// Un ou deux caractères parasites peuvent précéder sur une photo (« E F=T.P.S 5X 3.98 @ 5.000% 0,20 ») ;
// le taux imprimé (5,000 % ou 9,975 %) signe aussi une ligne de taxe.
const TAX_LINE = /^(?:\S{1,2}\s+)?\W*(?:[A-Z]\s*=\s*)?(?:t\.?p\.?s|t\.?v\.?q|tvh|tax(?:e|es)?|hst|gst|qst|pst)\b|@\s*(?:5[.,]000|9[.,]975)\s*%/i;
const DISCOUNT = /(rabais|escompte|promo|coupon|discount|réduction|reduction|économie|prix des membres|prix membre|membre)/i;

const num = (s) => parseFloat(String(s).replace(/[  ]/g, '').replace(',', '.'));
const norm = (s) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
const pad = (n) => String(n).padStart(2, '0');

export function findDate(text) {
  let m = text.match(/\b(20\d{2})-(\d{2})-(\d{2})\b/);
  if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  const t = norm(text);
  m = t.match(/\b(\d{1,2})(?:er)?\s+(janv|janvier|fevr|fevrier|fev|mars|avr|avril|mai|juin|juil|juillet|aout|sept|septembre|oct|octobre|nov|novembre|dec|decembre)\.?\s+(20\d{2})\b/);
  if (m) return `${m[3]}-${pad(MOIS_FR[m[2]])}-${pad(m[1])}`;
  m = t.match(/\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s+(\d{1,2}),?\s+(20\d{2})\b/);
  if (m) return `${m[3]}-${pad(MOIS_EN.indexOf(m[1]) + 1)}-${pad(m[2])}`;
  m = text.match(/\b(\d{2})\/(\d{2})\/(20\d{2})\b/); // JJ/MM/AAAA, l'usage au Québec
  if (m) return `${m[3]}-${m[2]}-${m[1]}`;
  m = text.match(/\b(20\d{2})\/(\d{2})\/(\d{2})\b/);
  if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  // Année sur deux chiffres : « 26/11/14 09:11 » (AA/MM/JJ, caisses Maxi et Provigo) ou « 14/11/26 » (JJ/MM/AA).
  // On garde la lecture qui donne une date valide, pas dans le futur et la plus récente.
  const now = new Date();
  const today = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
  let best = null;
  for (const d of text.matchAll(/(?<![\d/])(\d{2})\/(\d{2})\/(\d{2})(?![\d/])/g)) {
    for (const [y, mo, da] of [[d[1], d[2], d[3]], [d[3], d[2], d[1]]]) {
      if (+mo < 1 || +mo > 12 || +da < 1 || +da > 31) continue;
      const iso = `20${y}-${mo}-${da}`;
      if (iso <= today && iso >= '2015-01-01' && (!best || iso > best)) best = iso;
    }
  }
  return best;
}

export function findStore(text) {
  for (const [re, name] of STORES) if (re.test(text)) return name;
  return '';
}

function sizeOf(name) {
  const m = name.match(/(\d+(?:[,.]\d+)?)\s?(kg|g|ml|l)\b/i);
  return m ? `${m[1].replace('.', ',')} ${m[2].toLowerCase() === 'l' ? 'L' : m[2].toLowerCase()}` : '';
}

function clean(name) {
  return name
    .replace(/\s+/g, ' ')
    .replace(/^[\s•·*\-–—]+/, '')
    .replace(/[\s:–—\-]+$/, '')
    .trim();
}

// Format des factures Fermes Lufa :
// « Nom [Producteur] (Biologique)  375g 3,50 $  [383g 3,57 $ 0,07 $] »
// poids et prix commandés, puis, si le poids réel diffère, poids réel, prix révisé et ajustement.
const Q = '(\\d+(?:[,.]\\d+)?)\\s?(kg|g|ml|l)';
const P = '(-?\\d+[,.]\\d{2})\\s*\\$';
const LUFA_LINE = new RegExp(`^(.*?)\\s+${Q}\\s+${P}(?:\\s+${Q}\\s+${P}\\s+${P})?\\s*$`, 'i');

function parseLufa(lines) {
  const out = [];
  for (const rawLine of lines) {
    const raw = rawLine.replace(/\s+/g, ' ').trim();
    const m = raw.match(LUFA_LINE);
    if (!m) continue;
    let [, label, q1, u1, p1, q2, u2, p2] = m;
    if (/livraison|frais de|delivery/i.test(label)) continue;
    const bio = /\(biologique\)/i.test(label);
    const base = clean(label.replace(/\[[^\]]*\]/g, '').replace(/\((?:biologique|\*+[^)]*)\)/gi, ''));
    const name = base + (bio && !/biolog|\bbio\b/i.test(base) ? ' bio' : '');
    const qty = q2 ? q2 : q1;
    const unit = (q2 ? u2 : u1).toLowerCase();
    out.push({
      raw, name, qty: 1, amount: num(p2 || p1), unit: 'unité',
      size: `${qty.replace('.', ',')} ${unit === 'l' ? 'L' : unit}`,
      producer: (label.match(/\[([^\]]+)\]/) || [])[1] || '',
    });
  }
  return out;
}

/**
 * @param {string[]} lines lignes de texte du document, dans l'ordre de lecture
 * @returns {{date: string|null, store: string, total: number|null, subtotal: number|null, taxes: number, paid: number|null, lines: Array}}
 *   subtotal, total, taxes, paid : montants imprimés au bas du reçu, quand ils sont lisibles
 */
export function parseReceiptText(lines) {
  const text = lines.join('\n');
  const out = { date: findDate(text), store: findStore(text), total: null, subtotal: null, taxes: 0, paid: null, lines: [] };
  if (out.store === 'Fermes Lufa') {
    out.lines = parseLufa(lines);
    const t = text.match(/\bTOTAL\s+(\d+[,.]\d{2})\s*\$/);
    out.total = t ? num(t[1]) : null;
    if (out.lines.length) return out;
  }
  let section = '';
  let ended = false; // vrai après le sous-total ou le total, quand des articles les précèdent
  for (const rawLine of lines) {
    const raw = rawLine.replace(/\s+/g, ' ').trim();
    if (!raw) continue;
    const sec = raw.match(/^\[Section\]\s*(.*)$/);
    if (sec) { section = sec[1]; continue; }
    const prices = [...raw.matchAll(MONEY)];
    if (!prices.length) continue;
    const last = prices[prices.length - 1];
    // Le montant de la ligne est le dernier prix en fin de ligne.
    // Après le montant, seuls des codes de taxe sont admis (« 4,99 FP », « 2,49 T », « 3,99 * »).
    if (!/^[\s$]*(?:[A-Z*]{0,4}|CAD\$?)\s*$/.test(raw.slice(last.index + last[0].length))) continue;
    const amount = num(last[1]);
    // « SOUS-TOTAL », « TOTAL » (et leurs lectures approximatives sur photo : « sOUS- TOTA », « TOTA »).
    if (/(?:sous|sub|[a-z]?ous)[\s-]*tota/i.test(raw)) { out.subtotal = Math.abs(amount); ended = out.lines.length > 0; continue; }
    if (/^\W*tota[l1i]?\b/i.test(raw) || /\btotal\b/i.test(raw) && !/sous/i.test(raw)) {
      out.total = Math.abs(amount);
      ended = out.lines.length > 0;
      continue;
    }
    if (DISCOUNT.test(raw) || amount < 0) {
      const prev = out.lines[out.lines.length - 1];
      // Un rabais égal ou supérieur au prix est une mauvaise lecture : on ne l'applique pas.
      if (prev && Math.abs(amount) < prev.amount) {
        const before = prev.amount;
        prev.amount = Math.round((prev.amount - Math.abs(amount)) * 100) / 100;
        prev.regularPrice = Math.round((before / prev.qty) * 100) / 100;
      }
      continue;
    }
    if (TAX_LINE.test(raw)) { out.taxes = Math.round((out.taxes + Math.abs(amount)) * 100) / 100; continue; }
    if (PAID.test(raw)) { out.paid = Math.abs(amount); continue; } // montant payé : sert de contrôle si le total est illisible
    if (SKIP.test(raw)) continue;
    // Après le total d'un reçu, il n'y a plus d'articles : paiement, points, numéros de transaction.
    if (ended) continue;

    // Colonnes en fin de ligne : [quantité] [prix unitaire] montant ; le nom est tout ce qui précède.
    let end = last.index;
    let qty = 1;
    if (prices.length >= 2) {
      const prev = prices[prices.length - 2];
      if (!raw.slice(prev.index + prev[0].length, last.index).trim()) {
        end = prev.index;
        const qcol = raw.slice(0, end).match(/\s(\d{1,3})\s*$/);
        if (qcol) { qty = Number(qcol[1]); end = qcol.index; }
      }
    }
    let name = raw.slice(0, end);
    // « 2 x Pommes » ou « Pommes x2 »
    let qm = name.match(/^\s*(\d{1,3})\s*[x×]\s+/i);
    if (qm) { qty = Number(qm[1]); name = name.slice(qm[0].length); }
    qm = name.match(/\s[x×]\s?(\d{1,3})\s*$/i);
    if (qm) { qty = Number(qm[1]); name = name.slice(0, qm.index); }
    // « 0,532 kg @ 4,99 $/kg »
    const kg = raw.match(/(\d+[,.]\d{1,3})\s?kg\s*(?:@|à|x)/i);
    if (kg) {
      qty = num(kg[1]);
      name = name.replace(kg[0], '').replace(/\d+[,.]\d{2}\s*\$?\s*\/\s*kg/i, '');
    }

    name = clean(name);
    if (name.length < 2 || /^\d+$/.test(name)) continue;
    out.lines.push({ raw, name, qty, amount, size: sizeOf(name), unit: kg ? 'kg' : 'unité', ...(section ? { section } : {}) });
  }
  return out;
}

// Catégorie IPC proposée d'après le nom (à vérifier par l'utilisateur ; « autres » par défaut).
const CAT_WORDS = [
  ['poisson', /saumon|thon|sardine|maquereau|truite|morue|aiglefin|crevette|p[ée]toncle|moule|homard|poisson|tilapia|pangasius/],
  ['viande', /porc|b[œo]euf|poulet|dinde|agneau|veau|saucisse|jambon|bacon|salami|charcuterie|steak|bifteck|c[ôo]te|haut de cuisse|poitrine|viande|mortadelle|p[âa]t[ée] de foie/],
  ['laitiers', /fromage|cheddar|mozzarella|feta|brie|parmesan|lait\b|lait |yogourt|yaourt|kéfir|kefir|beurre(?! d.arachide)|cr[èe]me(?! glac)|[œo]ufs?\b|ricotta|burrata/],
  ['boulangerie', /pain|baguette|bagel|croissant|muffin|tortilla|pita|brioche|tagliatelle|spaghetti|linguine|lasagne|p[âa]tes|nouille|ramen|riz|farine|c[ée]r[ée]ale|gruau|avoine|craquelin|biscuit|tostada|couscous|quinoa|orge/],
  ['fruits', /pomme(?! de terre)|poire|banane|orange|cl[ée]mentine|mandarine|citron|lime|pamplemousse|fraise|framboise|bleuet|m[ûu]re|canneberge|raisin|cerise(?!s? de terre)|p[êe]che|prune|abricot|mangue|ananas|kiwi|melon|past[èe]que|grenade|avocat|datte|figue|noix|amande|pistache|noisette|compote|jus/],
  ['legumes', /tomate|laitue|chou|bok choy|kale|[ée]pinard|roquette|oignon|[ée]chalote|ail\b|carotte|navet|rutabaga|panais|betterave|radis|c[ée]leri|concombre|courgette|courge|citrouille|aubergine|poivron|piment|brocoli|asperge|haricot|pois|lentille|f[èe]ve|ma[ïi]s|patate|pomme de terre|champignon|poireau|fenouil|herbe|basilic|persil|coriandre|menthe|ciboulette|aneth|thym|germe|pousse|micro-?pousse|olive|cornichon/],
];

// Rayons imprimés sur certains reçus (« 22-PRODUITS LAITIERS », « 35-CHARCUTERIE ») : indice de catégorie.
const SECTION_CAT = [
  [/laiti|fromage|cr[eé]merie/i, 'laitiers'], [/charcut|viande|boucher|volaille/i, 'viande'], [/poisson|mer\b/i, 'poisson'],
  [/boulang|p[aâ]tiss|pain/i, 'boulangerie'],
];

export function guessCategory(name, section = '') {
  const n = name.toLowerCase();
  for (const [cat, re] of CAT_WORDS) if (re.test(n)) return cat;
  for (const [re, cat] of SECTION_CAT) if (re.test(section)) return cat;
  return 'autres';
}

/**
 * Montant auquel la somme des lignes doit arriver : le sous-total imprimé, sinon le total (ou le montant payé)
 * moins les taxes. null si rien n'est lisible au bas du reçu.
 * Quand `sum` est donné et que ces montants ne s'accordent pas entre eux (un sous-total mal lu sur une photo),
 * celui qui est le plus proche de la somme des lignes est retenu.
 */
export function expectedSum(parsed, sum = null) {
  const net = (t) => (t != null ? Math.round((t - (parsed.taxes || 0)) * 100) / 100 : null);
  const cands = [parsed.subtotal, net(parsed.total), net(parsed.paid)].filter((v) => v != null && v > 0);
  if (!cands.length) return null;
  if (sum == null) return cands[0];
  return cands.reduce((a, b) => (Math.abs(b - sum) < Math.abs(a - sum) ? b : a));
}
