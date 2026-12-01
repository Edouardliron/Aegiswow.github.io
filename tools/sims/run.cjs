// Simulation du DPS de chaque fiche joueur avec WowSims (www.wowsims.com/forever), comme le site le ferait à la main.
// Lancé par .github/workflows/sims.yml. Écrit data/sims.json, que la page joueur du site affiche.
// Une fiche n'est re-simulée que si son équipement, ses talents ou sa spé ont changé.
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const crypto = require('crypto');
const { chromium } = require('playwright');

const FICHES_API_URL = 'https://script.google.com/macros/s/AKfycbwdancAJmlgj02di9IZP6_Fsn3fw5zE2Kti6hjyoi19Na9w2e7UP0pelgM4fYYzpX7R/exec?action=chars';
const OUT = path.join(__dirname, '..', '..', 'data', 'sims.json');
const ITERATIONS = 3000;
const MAX_PER_RUN = parseInt(process.env.MAX_SIMS || '60', 10);

// Arbres de talents dans l'ordre de WowSims, et la page de sim de chaque arbre (null : soins, pas de sim DPS)
const TREES = {
  WARRIOR: [['Armes', 'warrior/dps'], ['Fureur', 'warrior/dps'], ['Protection', 'warrior/protection']],
  PALADIN: [['Sacré', null], ['Protection', 'paladin/protection'], ['Vindicte', 'paladin/retribution']],
  HUNTER: [['Maîtrise des bêtes', 'hunter/dps'], ['Précision', 'hunter/dps'], ['Survie', 'hunter/dps']],
  ROGUE: [['Assassinat', 'rogue/dps'], ['Combat', 'rogue/dps'], ['Finesse', 'rogue/dps']],
  PRIEST: [['Discipline', null], ['Sacré', null], ['Ombre', 'priest/dps']],
  SHAMAN: [['Élémentaire', 'shaman/elemental'], ['Amélioration', 'shaman/enhancement'], ['Restauration', null]],
  MAGE: [['Arcanes', 'mage/dps'], ['Feu', 'mage/dps'], ['Givre', 'mage/dps']],
  WARLOCK: [['Affliction', 'warlock/dps'], ['Démonologie', 'warlock/dps'], ['Destruction', 'warlock/dps']],
  DRUID: [['Équilibre', 'druid/balance'], ['Combat farouche', 'druid/feralcat'], ['Restauration', null]],
};
// Sans talents lus : la spé DPS la plus courante de la classe
const DEFAULT_TREE = { WARRIOR: 1, PALADIN: 2, HUNTER: 1, ROGUE: 1, PRIEST: 2, SHAMAN: 1, MAGE: 2, WARLOCK: 2, DRUID: 1 };

function norm(s) { return String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim(); }

function treePoints(str) {
  return String(str || '').split('-').slice(0, 3).map(t => [...t].reduce((n, d) => n + (+d || 0), 0));
}

function pickTree(f) {
  const s = f.talents && f.talents.s;
  if (s) {
    const pts = treePoints(s);
    while (pts.length < 3) pts.push(0);
    const max = Math.max(...pts);
    if (max > 0) return { tree: pts.indexOf(max), talents: s };
  }
  return { tree: DEFAULT_TREE[f.class] ?? 0, talents: null };
}

// Lien WowSims : IndividualSimSettings { player { equipment, talents_string } } en protobuf, compressé (zlib), base64
const varint = n => { const o = []; n = Number(n); while (n > 127) { o.push((n & 127) | 128); n = Math.floor(n / 128); } o.push(n); return o; };
const lenField = (f, bytes) => [...varint(f * 8 + 2), ...varint(bytes.length), ...bytes];
const intField = (f, v) => (v ? [...varint(f * 8), ...varint(v)] : []);
const SLOT_ORDER = [1, 2, 3, 15, 5, 9, 10, 6, 7, 8, 11, 12, 13, 14, 16, 17, 18];
function simHash(f, talents) {
  const bySlot = {};
  (f.gear || []).forEach(g => { bySlot[g.s] = g; });
  const items = SLOT_ORDER.flatMap(s => { const g = bySlot[s] || {}; return lenField(1, [...intField(1, g.id), ...intField(2, g.rs), ...intField(3, g.e)]); });
  const player = [...lenField(3, items), ...(talents ? lenField(39, [...Buffer.from(talents, 'utf8')]) : [])];
  return zlib.deflateSync(Buffer.from(lenField(3, player))).toString('base64');
}

async function simulate(browser, url) {
  const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
  try {
    await page.goto(url, { waitUntil: 'networkidle', timeout: 120000 });
    await page.keyboard.press('Escape');
    await page.evaluate(() => document.querySelectorAll('[data-testid=tour]').forEach(e => e.remove()));
    const it = page.locator('#simui-iterations');
    await it.fill(String(ITERATIONS)); await it.press('Enter'); await it.blur();
    await page.waitForTimeout(500);
    await page.evaluate(() => document.querySelectorAll('[data-testid=tour]').forEach(e => e.remove()));
    await page.getByTestId('dps-action').evaluate(b => b.click());
    await page.waitForTimeout(1500);
    await page.getByTestId('results-sim-time-remaining').waitFor({ state: 'detached', timeout: 300000 });
    await page.waitForTimeout(500);
    const txt = (await page.getByTestId('topline-result-avg').first().innerText()).replace(/[^\d.]/g, '');
    const dps = parseFloat(txt);
    if (!isFinite(dps) || dps <= 0) throw new Error('résultat illisible : ' + txt);
    return Math.round(dps * 10) / 10;
  } finally {
    await page.close();
  }
}

(async () => {
  const res = await fetch(FICHES_API_URL, { redirect: 'follow' });
  const fiches = await res.json();
  if (!Array.isArray(fiches)) throw new Error('Fiches illisibles : ' + JSON.stringify(fiches).slice(0, 200));

  let old = {};
  try { old = JSON.parse(fs.readFileSync(OUT, 'utf8')).players || {}; } catch (e) { /* premier passage */ }
  const players = {};
  const todo = [];
  for (const f of fiches) {
    if (!f || !f.name || !TREES[f.class]) continue;
    const key = norm(f.name);
    const { tree, talents } = pickTree(f);
    const [specLabel, simPage] = TREES[f.class][tree];
    if (!simPage) { players[key] = { name: f.name, heal: true, spec: specLabel }; continue; }
    const hash = simHash(f, talents);
    const url = `https://www.wowsims.com/forever/${simPage}/?i=${talents ? 'gt' : 'g'}#${hash}`;
    const sig = crypto.createHash('sha1').update(url).digest('hex').slice(0, 16);
    const prev = old[key];
    if (prev && prev.sig === sig && prev.dps) { players[key] = prev; continue; }
    players[key] = { ...(prev && prev.dps ? { dps: prev.dps, at: prev.at, stale: true } : {}), name: f.name, spec: specLabel, page: simPage, talents: talents ? 'perso' : 'défaut' };
    todo.push({ key, url, sig });
  }

  console.log(`${fiches.length} fiche(s), ${todo.length} à simuler.`);
  if (todo.length) {
    const browser = await chromium.launch();
    try {
      for (const job of todo.slice(0, MAX_PER_RUN)) {
        const p = players[job.key];
        try {
          const t0 = Date.now();
          const dps = await simulate(browser, job.url);
          Object.assign(p, { dps, sig: job.sig, iterations: ITERATIONS, at: new Date().toISOString() });
          delete p.stale; delete p.error;
          console.log(`✔ ${p.name} (${p.spec}) : ${dps} DPS en ${Math.round((Date.now() - t0) / 1000)} s`);
        } catch (e) {
          p.error = String(e.message || e).slice(0, 200);
          console.log(`✖ ${p.name} : ${p.error}`);
        }
      }
    } finally {
      await browser.close();
    }
  }

  const out = { updated: new Date().toISOString(), iterations: ITERATIONS, players };
  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  fs.writeFileSync(OUT, JSON.stringify(out, null, 1) + '\n');
})().catch(e => { console.error(e); process.exit(1); });
