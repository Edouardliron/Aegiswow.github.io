/**
 * Fiches joueurs – à ajouter dans le projet Google Apps Script du site
 * (celui dont l'URL est dans API_URL, dans index.html).
 *
 * 1. Crée un nouveau fichier « fiches.gs » dans le projet et colle tout ce fichier.
 * 2. Dans ta fonction doGet(e) existante, ajoute AVANT les autres actions :
 *
 *      if (e.parameter.action === 'chars') return fichesListe_();
 *
 * 3. Dans ta fonction doPost(e) existante, juste après avoir lu le corps
 *    (const body = JSON.parse(e.postData.contents);), ajoute :
 *
 *      if (body.action === 'importChar') return fichesImport_(body);
 *
 * 4. Déployer > Gérer les déploiements > crayon > Version : « Nouvelle version » > Déployer.
 *    (L'URL reste la même.)
 *
 * Un onglet « Fiches » est créé automatiquement dans le Google Sheet au premier import.
 */

const FICHES_ONGLET = 'Fiches';
// Le Google Sheet du roster (utilisé si le script n'est pas rattaché à un Sheet)
const FICHES_SHEET_ID = '1CO0nsyUv2X836ffYWFqKURE1xf2HqppDrDFO_kJxor0';
function fichesClasseur_() {
  return SpreadsheetApp.getActiveSpreadsheet() || SpreadsheetApp.openById(FICHES_SHEET_ID);
}
const FICHES_PREFIXE = 'AEGIS1:';
const FICHES_MAX_CELLULE = 49000; // limite Google Sheets : 50 000 caractères par cellule

function fichesJson_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

function fichesOnglet_() {
  const ss = fichesClasseur_();
  let sh = ss.getSheetByName(FICHES_ONGLET);
  if (!sh) {
    sh = ss.insertSheet(FICHES_ONGLET);
    sh.appendRow(['Nom', 'Royaume', 'Mis à jour', 'Fiche (JSON)', 'Recettes (JSON)']);
    sh.setFrozenRows(1);
  }
  return sh;
}

function fichesDecode_(code) {
  code = String(code || '').trim().replace(/\s+/g, '');
  if (code.indexOf(FICHES_PREFIXE) !== 0) throw new Error("Ce n'est pas un code Aegis (il doit commencer par AEGIS1:).");
  const texte = Utilities.newBlob(Utilities.base64Decode(code.slice(FICHES_PREFIXE.length))).getDataAsString('UTF-8');
  const p = JSON.parse(texte);
  if (!p || !p.name || !p.class) throw new Error('Code incomplet : nom ou classe manquant.');
  return p;
}

function fichesImport_(body) {
  let p;
  try { p = fichesDecode_(body.code); }
  catch (err) { return fichesJson_({ ok: false, error: 'Code illisible. ' + err.message }); }

  const recettes = p.recipes && !Array.isArray(p.recipes) ? p.recipes : {};
  delete p.recipes;
  let recettesTxt = JSON.stringify(recettes);
  if (recettesTxt.length > FICHES_MAX_CELLULE) recettesTxt = '{}';
  const ficheTxt = JSON.stringify(p).slice(0, FICHES_MAX_CELLULE);

  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    const sh = fichesOnglet_();
    const noms = sh.getRange(1, 1, Math.max(sh.getLastRow(), 1), 2).getValues();
    const cle = (String(p.name) + '|' + String(p.realm || '')).toLowerCase();
    let ligne = -1;
    for (let i = 1; i < noms.length; i++) {
      if ((String(noms[i][0]) + '|' + String(noms[i][1])).toLowerCase() === cle) { ligne = i + 1; break; }
    }
    const valeurs = [[p.name, p.realm || '', new Date(), ficheTxt, recettesTxt]];
    if (ligne > 0) sh.getRange(ligne, 1, 1, 5).setValues(valeurs);
    else sh.appendRow(valeurs[0]);
  } finally {
    lock.releaseLock();
  }

  const nbRecettes = Object.keys(recettes).reduce((n, k) => n + (recettes[k] || []).length, 0);
  return fichesJson_({ ok: true, name: p.name, gear: (p.gear || []).length, profs: (p.profs || []).length, recipes: nbRecettes });
}

function fichesListe_() {
  const sh = fichesClasseur_().getSheetByName(FICHES_ONGLET);
  if (!sh || sh.getLastRow() < 2) return fichesJson_([]);
  const rows = sh.getRange(2, 1, sh.getLastRow() - 1, 5).getValues();
  const out = [];
  rows.forEach(r => {
    try {
      const p = JSON.parse(r[3]);
      p.recipes = r[4] ? JSON.parse(r[4]) : {};
      p.updated = r[2] instanceof Date ? r[2].toISOString() : String(r[2]);
      out.push(p);
    } catch (err) { /* ligne abîmée : ignorée */ }
  });
  return fichesJson_(out);
}
