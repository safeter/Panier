import test from 'node:test';
import assert from 'node:assert/strict';
import { cleanOcrLines, cleanName, rowsFromFragments } from '../js/ocrclean.js';
import { parseReceiptText, guessCategory } from '../js/pdfparse.js';

test('répare les prix mal lus', () => {
  const l = cleanOcrLines('LAIT 2% 4, 99 S\nPAIN | 3 ,49\nBEURRE 5,O9\n\n_\n');
  assert.deepEqual(l, ['LAIT 2% 4,99 $', 'PAIN 3,49', 'BEURRE 5,09']);
});

test('le texte nettoyé passe dans le parseur de reçus', () => {
  const lines = cleanOcrLines('SUPER C\n2024-05-03\nBANANES 2,19 FP\nFROMAGE CHEDDAR 6, 49\nTOTAL 8,68');
  const r = parseReceiptText(lines);
  assert.equal(r.store, 'Super C');
  assert.equal(r.date, '2024-05-03');
  assert.equal(r.lines.length, 2);
  assert.equal(r.lines[1].amount, 6.49);
});

test('codes-barres, PLU et codes de taxe retirés du nom', () => {
  assert.equal(cleanName('06038301714 MANDARIN FM MRJ'), 'MANDARIN FM');
  assert.equal(cleanName('sc 065633134665 GENM CEREALES MRy'), 'GENM CEREALES');
  assert.equal(cleanName('(2)03338370278 COURONNE BROCOLI MRI'), 'COURONNE BROCOLI');
  assert.equal(cleanName('4011 BANANES'), 'BANANES');
});

// Texte tel que lu sur une vraie photo de reçu Provigo (erreurs de l'OCR comprises).
const PROVIGO = `Provigo
PGO ST-LAURENT (#5290)
21-EPICERIE
06563313465 GENM CEREALES MRJ 7.00
Prix des membres MRJ -1,00
CHEERIOS 100 Pts
22-PRODUITS LAITIERS
05680052108 OIKO NAT XTR CRE MRJ 7.50
06038315209 SN CHED MRBRE LG MRJ
$5.99 ch ou 2/811.00 KB
2 @ 2/$11.00
27-FRUITS ET LEGUMES
(2)03338370278 COURONNE BROCOLI MRI
2 & $2.00 » 4.00
3488 MANGUE ROUGE MRJ
$1.80 ch ou 3/$4.98 KB
3 6 3/84.98 4,38
4011 BANANES MRJ
1.475 ka 6 s1.96/k10 22.60,
35-CHARCUTERIE
77033302401 FSAN HUMM NX PIN MRJ 4.00
SOUS-TOTAL 40.37
TOTAL 40.37`;

test('reçu Provigo : quantités et poids sur la ligne suivante, offres, rabais membre', () => {
  const r = parseReceiptText(cleanOcrLines(PROVIGO));
  assert.equal(r.store, 'Provigo');
  assert.deepEqual(r.lines.map((l) => [l.name, l.qty, l.amount]), [
    ['GENM CEREALES', 1, 6],
    ['OIKO NAT XTR CRE', 1, 7.5],
    ['SN CHED MRBRE LG', 2, 11],      // 2 @ 2/11,00 : montant recalculé, le montant imprimé manquait
    ['COURONNE BROCOLI', 2, 4],
    ['MANGUE ROUGE', 3, 4.98],        // « 3/84.98 » et « 4,38 » mal lus : 3 @ 3/4,98 donne 4,98
    ['BANANES', 1.475, 2.89],         // 1,475 kg × 1,96 = 2,89 (montant lu « 22.60 »)
    ['FSAN HUMM NX PIN', 1, 4],
  ]);
  assert.equal(r.subtotal, 40.37);
  assert.equal(r.lines.reduce((a, l) => a + l.amount, 0).toFixed(2), '40.37');
  assert.equal(r.lines[0].regularPrice, 7);
  assert.equal(guessCategory(r.lines[1].name, r.lines[1].section), 'laitiers');
  assert.equal(guessCategory(r.lines[6].name, r.lines[6].section), 'viande');
});

test('un rabais plus grand que le prix (mauvaise lecture) n’est pas appliqué', () => {
  const r = parseReceiptText(['CEREALES 1.00', 'Prix des membres -1,00']);
  assert.equal(r.lines[0].amount, 1);
});

test('lignes courbes : le prix à droite rejoint son produit', () => {
  // Reçu froissé : la ligne descend de 0,05 px par px ; les prix sont 30 px plus bas que le début du nom.
  const frag = (text, x0, y0, w) => ({ text, x0, y0, x1: x0 + w, y1: y0 + 30, slope: 0.05 });
  const rows = rowsFromFragments([
    frag('LAIT 2% 2L', 100, 100, 400), frag('5,49', 700, 130, 80),
    frag('PAIN BLANC', 100, 150, 400), frag('3,29', 700, 180, 80),
    frag('OEUFS', 100, 200, 200), frag('4,79', 700, 230, 80),
  ]);
  assert.deepEqual(rows, ['LAIT 2% 2L 5,49', 'PAIN BLANC 3,29', 'OEUFS 4,79']);
});

test('texte vide', () => assert.deepEqual(cleanOcrLines(''), []));

// ---------- Plusieurs lectures de la même photo ----------
import { consensus, settle, nameDistance, rowsWithBoxes } from '../js/ocrclean.js';
import { expectedSum } from '../js/pdfparse.js';

const score = (lines) => {
  const p = parseReceiptText(lines);
  const sum = p.lines.reduce((a, l) => a + l.amount, 0);
  const target = expectedSum(p);
  const gap = target ? Math.abs(sum - target) : null;
  return { score: p.lines.length - (gap == null ? 0 : Math.min(10, gap)), exact: gap != null && gap <= 0.05 };
};

test('vote : le montant lu le plus souvent, le libellé le plus proche des autres', () => {
  const c = consensus(['GENM CEREALES MRJ 1.00', 'GENM CEREALES MRJ 7.00', 'GEMM CEREALFS 7,00', 'GENM CEREALES MRJ 7.00']);
  assert.equal(c.text, 'GENM CEREALES MRJ 7,00');
  assert.deepEqual(c.alts, ['GENM CEREALES MRJ 1,00']);
});

test('vote : un prix vu par une seule lecture est gardé, la ligne sans prix reste une variante', () => {
  const c = consensus(['CAROTT MINI 340G', 'CAROTT MINI 340G', 'CAROTT MINI 3406 1.49', 'CAROTT MINI 340G']);
  assert.equal(c.text, 'CAROTT MINI 340G 1,49');
  assert.deepEqual(c.alts, ['CAROTT MINI 340G']);
});

test('contrôle par le sous-total : le montant mal lu est remplacé par l’autre lecture', () => {
  const rows = [
    { text: 'LAIT 2L 5,49', alts: [] },
    { text: 'CEREALES 1,00', alts: ['CEREALES 7,00'] }, // 7 lu « 1 » deux fois sur trois
    { text: 'PAIN 3,29', alts: ['PAIN 8,29'] },
    { text: 'SOUS-TOTAL 15,78', alts: [] },
  ];
  const r = settle(rows, score);
  assert.equal(r.exact, true);
  assert.equal(r.fixed, 1);
  assert.deepEqual(parseReceiptText(r.lines).lines.map((l) => l.amount), [5.49, 7, 3.29]);
});

test('contrôle par le sous-total : sans combinaison exacte, la lecture majoritaire est gardée telle quelle', () => {
  const rows = [{ text: 'LAIT 2L 5,49', alts: ['LAIT 2L 6,49'] }, { text: 'SOUS-TOTAL 99,00', alts: [] }];
  const r = settle(rows, score);
  assert.equal(r.exact, false);
  assert.equal(r.fixed, 0);
  assert.equal(r.lines[0], 'LAIT 2L 5,49');
});

test('somme attendue : sous-total, sinon total ou montant payé moins les taxes', () => {
  assert.equal(expectedSum(parseReceiptText(['PAIN 3,00', 'SOUS-TOTAL 3,00', 'TOTAL 3,45'])), 3);
  assert.equal(expectedSum(parseReceiptText(['PAIN 3,00 T', 'TPS 0,15', 'TVQ 0,30', 'TOTAL 3,45'])), 3);
  assert.equal(expectedSum(parseReceiptText(['PAIN 3,00', 'Compte: MASTERCARD 3,00 CAD$'])), 3);
  assert.equal(expectedSum(parseReceiptText(['PAIN 3,00'])), null);
});

test('après le total, plus aucune ligne n’est un article ; « TOTA » mal lu reste un total', () => {
  const r = parseReceiptText(['LAIT 5,49', 'SOUS -TOTA 5,49', 'TOTA 5,49', 'NISA 5,49', 'Type de Trans. : , 5,49']);
  assert.deepEqual(r.lines.map((l) => l.name), ['LAIT']);
  assert.equal(r.subtotal, 5.49);
  assert.equal(r.total, 5.49);
});

test('un total en tête de document (facture en ligne) n’arrête pas la lecture des articles', () => {
  const r = parseReceiptText(['Total 12,00 $', 'Pommes 5,00 $', 'Poires 7,00 $']);
  assert.equal(r.lines.length, 2);
});

test('titre de rayon collé à la ligne du produit suivant', () => {
  const l = cleanOcrLines('33-BOULANGERIE LB MICH MULT TRA MRJ 6.75');
  assert.deepEqual([...l], ['[Section] BOULANGERIE', 'LB MICH MULT TRA 6.75']);
  const r = parseReceiptText(l);
  assert.equal(guessCategory(r.lines[0].name, r.lines[0].section), 'boulangerie');
});

test('lignes d’origine suivies jusqu’à la ligne produite (pour l’image de vérification)', () => {
  const l = cleanOcrLines('4011 BANANES MRJ\n1.475 kg @ $1.96/kg 2.89\nLAIT 5,49');
  assert.deepEqual(l.src, [[0, 1], [2]]);
});

test('libellés proches : distance entre 0 et 1', () => {
  assert.ok(nameDistance('OIKO NAT-XIR CRE', 'oiko-nat-xtr-cre') < 0.15);
  assert.ok(nameDistance('BANANES', 'CAROTTES') > 0.5);
});

test('géométrie des lignes : ancre, pente et étendue', () => {
  const rows = rowsWithBoxes([
    { text: 'LAIT 2% 2L', x0: 100, y0: 100, x1: 500, y1: 130, slope: 0.05 },
    { text: '5,49', x0: 700, y0: 130, x1: 780, y1: 160, slope: 0.05 },
  ]);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].text, 'LAIT 2% 2L 5,49');
  assert.deepEqual([rows[0].x0, rows[0].x1, rows[0].xc, rows[0].yc], [100, 780, 300, 115]);
});
