/**
 * Raids – lecture des rapports Warcraft Logs pour l'onglet « Raid » du site.
 * Les clés Warcraft Logs restent ici, côté serveur : elles ne sont jamais visibles sur le site.
 *
 * INSTALLATION
 * 1. Sur https://www.warcraftlogs.com/api/clients/ : « Create Client », nom « Aegis »,
 *    URL de redirection : https://edouardliron.github.io/Aegiswow.github.io/ (non utilisée), ne PAS cocher « Public Client ».
 *    Note le Client ID et le Client Secret.
 * 2. Dans le projet Apps Script : Paramètres du projet (roue dentée) > Propriétés du script > ajoute :
 *      WCL_CLIENT_ID      = ton Client ID
 *      WCL_CLIENT_SECRET  = ton Client Secret
 *      WCL_API            = https://forever.warcraftlogs.com/api/v2/client   (vos logs WoW Forever sont sur forever.warcraftlogs.com)
 *    Et, pour lister automatiquement les raids de la guilde (facultatif) :
 *      WCL_GUILD_NAME     = Aegis
 *      WCL_GUILD_SERVER   = nom-du-serveur-en-minuscules-avec-tirets (comme dans l'adresse de la guilde sur Warcraft Logs)
 *      WCL_GUILD_REGION   = EU
 *    Sans guilde configurée, le site lit les codes de rapport dans l'onglet « Raids » du Google Sheet
 *    (colonne A : code du rapport, ex. aBcD1234EfGh5678 ou l'adresse complète du rapport).
 * 3. Crée un fichier « raids.gs » dans le projet et colle ce fichier.
 * 4. Dans doGet(e), ajoute avant les autres actions :
 *
 *      if (e.parameter.action === 'raids') return raidsListe_();
 *      if (e.parameter.action === 'raid') return raidDetail_(e.parameter.code);
 *      if (e.parameter.action === 'analyse') return raidAnalyse_(e.parameter.code, e.parameter.fights);
 *
 * 5. Déployer > Gérer les déploiements > crayon > Nouvelle version > Déployer.
 * 6. Pour vérifier : lance la fonction raidsTest (liste des raids) ou analyseTest (analyse d'un log)
 *    dans l'éditeur et lis le journal d'exécution.
 */

const RAIDS_TOKEN_URL = 'https://www.warcraftlogs.com/oauth/token';
const RAIDS_CACHE_S = 6 * 3600;          // détail d'un raid gardé 6 h
const RAIDS_LIST_CACHE_S = 10 * 60;      // liste des raids rafraîchie toutes les 10 min
const RAIDS_MIN_PRESENCE = 0.6;          // MVP / classement : présent sur au moins 60 % des boss tués

function raidsProp_(k) { return PropertiesService.getScriptProperties().getProperty(k) || ''; }
function raidsJson_(o) { return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON); }

function raidsToken_() {
  const cache = CacheService.getScriptCache();
  const hit = cache.get('wcl_token');
  if (hit) return hit;
  const id = raidsProp_('WCL_CLIENT_ID'), secret = raidsProp_('WCL_CLIENT_SECRET');
  if (!id || !secret) throw new Error('Clés Warcraft Logs absentes (WCL_CLIENT_ID / WCL_CLIENT_SECRET).');
  const res = UrlFetchApp.fetch(RAIDS_TOKEN_URL, {
    method: 'post', payload: { grant_type: 'client_credentials' }, muteHttpExceptions: true,
    headers: { Authorization: 'Basic ' + Utilities.base64Encode(id + ':' + secret) },
  });
  if (res.getResponseCode() !== 200) throw new Error('Connexion à Warcraft Logs refusée (' + res.getResponseCode() + ').');
  const tok = JSON.parse(res.getContentText());
  cache.put('wcl_token', tok.access_token, Math.min(21000, Math.max(60, (tok.expires_in || 3600) - 300)));
  return tok.access_token;
}

function raidsQuery_(query, variables) {
  const api = raidsProp_('WCL_API') || 'https://www.warcraftlogs.com/api/v2/client';
  const res = UrlFetchApp.fetch(api, {
    method: 'post', contentType: 'application/json', muteHttpExceptions: true,
    headers: { Authorization: 'Bearer ' + raidsToken_() },
    payload: JSON.stringify({ query: query, variables: variables || {} }),
  });
  const body = JSON.parse(res.getContentText() || '{}');
  if (body.errors && body.errors.length) throw new Error('Warcraft Logs : ' + body.errors[0].message);
  if (res.getResponseCode() !== 200) throw new Error('Warcraft Logs : erreur ' + res.getResponseCode());
  return body.data;
}

function raidsCode_(v) {
  const m = String(v || '').match(/reports\/([A-Za-z0-9]{16})/) || String(v || '').trim().match(/^([A-Za-z0-9]{16})$/);
  return m ? m[1] : null;
}

function raidsSiteUrl_() {
  return (raidsProp_('WCL_API') || 'https://www.warcraftlogs.com/api/v2/client').replace(/\/api\/v2\/.*$/, '');
}

const RAIDS_REPORT_FIELDS = 'code title startTime endTime zone { name } fights(killType: Encounters) { encounterID kill }';

function raidsResume_(r) {
  const boss = {};
  (r.fights || []).forEach(f => { boss[f.encounterID] = boss[f.encounterID] || !!f.kill; });
  const ids = Object.keys(boss);
  return {
    code: r.code, title: r.title, start: r.startTime, end: r.endTime, zone: r.zone ? r.zone.name : '',
    kills: ids.filter(k => boss[k]).length, bosses: ids.length, tries: (r.fights || []).length,
    url: raidsSiteUrl_() + '/reports/' + r.code,
  };
}

function raidsListe_() {
  try {
    const cache = CacheService.getScriptCache();
    const hit = cache.get('wcl_list');
    if (hit) return ContentService.createTextOutput(hit).setMimeType(ContentService.MimeType.JSON);

    let reports = [];
    const guild = raidsProp_('WCL_GUILD_NAME');
    if (guild) {
      const d = raidsQuery_(
        'query($n:String,$s:String,$r:String){ reportData { reports(guildName:$n, guildServerSlug:$s, guildServerRegion:$r, limit:25) { data { ' + RAIDS_REPORT_FIELDS + ' } } } }',
        { n: guild, s: raidsProp_('WCL_GUILD_SERVER'), r: raidsProp_('WCL_GUILD_REGION') || 'EU' });
      reports = d.reportData.reports.data || [];
    } else {
      const ss = SpreadsheetApp.getActiveSpreadsheet() || SpreadsheetApp.openById(typeof FICHES_SHEET_ID !== 'undefined' ? FICHES_SHEET_ID : '');
      const sh = ss.getSheetByName('Raids');
      if (!sh) {
        const n = ss.insertSheet('Raids');
        n.appendRow(['Code ou lien du rapport Warcraft Logs']);
        return raidsJson_({ ok: true, raids: [], hint: "Ajoute les liens de tes rapports Warcraft Logs dans l'onglet « Raids » du Google Sheet." });
      }
      const codes = sh.getRange(1, 1, Math.max(sh.getLastRow(), 1), 1).getValues().map(r => raidsCode_(r[0])).filter(Boolean).slice(-25);
      if (codes.length) {
        const q = 'query{ reportData { ' + codes.map((c, i) => 'r' + i + ': report(code:"' + c + '") { ' + RAIDS_REPORT_FIELDS + ' }').join(' ') + ' } }';
        const d = raidsQuery_(q);
        reports = codes.map((c, i) => d.reportData['r' + i]).filter(Boolean);
      }
    }
    const raids = reports.filter(r => (r.fights || []).length).map(raidsResume_).sort((a, b) => b.start - a.start);
    const out = JSON.stringify({ ok: true, raids: raids });
    cache.put('wcl_list', out, RAIDS_LIST_CACHE_S);
    return ContentService.createTextOutput(out).setMimeType(ContentService.MimeType.JSON);
  } catch (err) {
    return raidsJson_({ ok: false, error: err.message });
  }
}

function raidsEntries_(table) {
  const t = table && (table.data || table);
  return (t && t.entries) || [];
}

function raidDetail_(codeParam) {
  const code = raidsCode_(codeParam);
  if (!code) return raidsJson_({ ok: false, error: 'Code de rapport invalide.' });
  const cache = CacheService.getScriptCache();
  const hit = cache.get('wcl_raid_' + code);
  if (hit) return ContentService.createTextOutput(hit).setMimeType(ContentService.MimeType.JSON);
  try {
    const d1 = raidsQuery_('query($c:String){ reportData { report(code:$c) { code title startTime endTime zone { name } ' +
      'fights(killType: Encounters) { id name encounterID kill startTime endTime fightPercentage } } } }', { c: code });
    const rep = d1.reportData.report;
    if (!rep) return raidsJson_({ ok: false, error: 'Rapport introuvable.' });
    const fights = rep.fights || [];
    const ids = fights.map(f => f.id);
    if (!ids.length) return raidsJson_({ ok: false, error: 'Aucun combat de boss dans ce rapport.' });
    const killIds = fights.filter(f => f.kill).map(f => f.id);

    const d2 = raidsQuery_('query($c:String,$ids:[Int],$k:[Int]){ reportData { report(code:$c) { ' +
      'dmg: table(dataType: DamageDone, fightIDs: $ids) ' +
      'heal: table(dataType: Healing, fightIDs: $ids) ' +
      'deaths: table(dataType: Deaths, fightIDs: $ids) ' +
      'ranks: rankings(fightIDs: $k) } } }', { c: code, ids: ids, k: killIds.length ? killIds : ids });
    const r2 = d2.reportData.report;

    const byId = {}; fights.forEach(f => byId[f.id] = f);
    const tryNum = {}; const seen = {};
    fights.forEach(f => { seen[f.encounterID] = (seen[f.encounterID] || 0) + 1; tryNum[f.id] = seen[f.encounterID]; });

    // Boss
    const bossMap = {};
    fights.forEach(f => {
      const b = bossMap[f.encounterID] = bossMap[f.encounterID] || { name: f.name, kill: false, tries: 0, killTime: null, best: 100 };
      b.tries++;
      if (f.kill) { b.kill = true; b.killTime = f.endTime - f.startTime; }
      else b.best = Math.min(b.best, (f.fightPercentage || 10000) / 100);
    });

    // Joueurs : dégâts et soins
    const players = {};
    const P = (e) => players[e.name] = players[e.name] || {
      name: e.name, cls: String(e.type || '').toUpperCase().replace(/\s/g, ''), spec: (String(e.icon || '').split('-')[1] || ''),
      dmg: 0, heal: 0, deaths: 0, parses: {}, role: null, kills: 0,
    };
    const dmgT = r2.dmg && (r2.dmg.data || r2.dmg), healT = r2.heal && (r2.heal.data || r2.heal);
    const totalS = Math.max(1, ((dmgT && dmgT.totalTime) || fights.reduce((n, f) => n + f.endTime - f.startTime, 0)) / 1000);
    raidsEntries_(r2.dmg).forEach(e => { if (e.type === 'Pet' || e.type === 'NPC') return; P(e).dmg += e.total || 0; });
    raidsEntries_(r2.heal).forEach(e => { if (e.type === 'Pet' || e.type === 'NPC') return; P(e).heal += e.total || 0; });

    // Morts
    const deaths = [];
    raidsEntries_(r2.deaths).forEach(e => {
      const f = byId[e.fight];
      if (players[e.name]) players[e.name].deaths++;
      deaths.push({
        name: e.name, cls: String(e.type || '').toUpperCase().replace(/\s/g, ''),
        boss: f ? f.name : '', kill: f ? !!f.kill : false, tryNum: f ? tryNum[f.id] : 0,
        t: f ? Math.max(0, (e.timestamp || 0) - f.startTime) : 0,
        by: (e.killingBlow && e.killingBlow.name) || (e.ability && e.ability.name) || '',
      });
    });

    // Classements Warcraft Logs (centiles par boss tué)
    const ranks = (r2.ranks && (r2.ranks.data || r2.ranks)) || [];
    (Array.isArray(ranks) ? ranks : []).forEach(fr => {
      const roles = fr.roles || {};
      [['tanks', 'tank'], ['healers', 'heal'], ['dps', 'dps']].forEach(([k, role]) => {
        ((roles[k] && roles[k].characters) || []).forEach(c => {
          const p = players[c.name];
          if (!p) return;
          p.role = p.role || role;
          if (typeof c.rankPercent === 'number') p.parses[(fr.encounter && fr.encounter.name) || fr.fightID] = Math.round(c.rankPercent);
        });
      });
    });

    const killed = killIds.length;

    const list = Object.values(players).filter(p => p.dmg > 0 || p.heal > 0);
    list.forEach(p => {
      if (!p.role) p.role = p.heal > p.dmg ? 'heal' : 'dps';
      p.dps = Math.round(p.dmg / totalS);
      p.hps = Math.round(p.heal / totalS);
      const vals = Object.values(p.parses);
      p.kills = vals.length;
      p.note = vals.length ? Math.round(vals.reduce((a, b) => a + b, 0) / vals.length) : null;
      delete p.dmg; delete p.heal;
    });
    // Sans centiles Warcraft Logs : note relative au meilleur de son rôle
    if (!list.some(p => p.note !== null)) {
      ['tank', 'heal', 'dps'].forEach(role => {
        const grp = list.filter(p => p.role === role);
        const metric = p => role === 'heal' ? p.hps : p.dps;
        const top = Math.max(1, ...grp.map(metric));
        grp.forEach(p => { p.note = Math.round(metric(p) / top * 100); p.relative = true; });
      });
    }
    const eligible = list.filter(p => !killed || !p.kills || p.kills >= Math.ceil(killed * RAIDS_MIN_PRESENCE) || p.relative);
    const mvp = eligible.slice().sort((a, b) => (b.note || 0) - (a.note || 0) || a.deaths - b.deaths)[0];

    const out = JSON.stringify({
      ok: true, code: code, title: rep.title, start: rep.startTime, end: rep.endTime, zone: rep.zone ? rep.zone.name : '',
      url: raidsSiteUrl_() + '/reports/' + code,
      bosses: Object.values(bossMap), players: list.sort((a, b) => (b.note || 0) - (a.note || 0)),
      deaths: deaths.sort((a, b) => a.boss.localeCompare(b.boss) || a.tryNum - b.tryNum || a.t - b.t).slice(0, 300),
      mvp: mvp ? mvp.name : null, relative: list.some(p => p.relative), killed: killed,
    });
    if (out.length < 95000) cache.put('wcl_raid_' + code, out, RAIDS_CACHE_S);
    return ContentService.createTextOutput(out).setMimeType(ContentService.MimeType.JSON);
  } catch (err) {
    return raidsJson_({ ok: false, error: err.message });
  }
}

// À lancer depuis l'éditeur pour vérifier la configuration
function raidsTest() {
  CacheService.getScriptCache().removeAll(['wcl_list', 'wcl_token']);
  const liste = JSON.parse(raidsListe_().getContent());
  Logger.log(JSON.stringify(liste).slice(0, 2000));
  if (liste.raids && liste.raids.length) Logger.log(raidDetail_(liste.raids[0].code).getContent().slice(0, 3000));
}


/* =====================================================================================
 * ANALYSE D'UN LOG (onglet Raid > « Analyser un log ») : action=analyse&code=…&fights=…
 *   fights = all | kills | wipes | enc:<id du boss> | f:<id du pull>
 * Renvoie, pour les pulls choisis : joueurs (parse, DPS/HPS, CDs, interrupts, dispels,
 * consommables présents au pull, enchantements manquants, note de prépa), morts groupées
 * par cause, et la chronologie (morts + CDs à la seconde).
 * ===================================================================================== */

const AN_CACHE_S = 6 * 3600;   // rapport terminé : 6 h
const AN_LIVE_S = 120;         // rapport récent (log en cours) : 2 min
const AN_SLOTS = ['Tête', 'Cou', 'Épaules', 'Chemise', 'Torse', 'Taille', 'Jambes', 'Pieds', 'Poignets', 'Mains',
  'Doigt 1', 'Doigt 2', 'Bijou 1', 'Bijou 2', 'Dos', 'Main droite', 'Main gauche', 'À distance', 'Tabard'];
const AN_SLOTS_IGNORE = { 3: 1, 18: 1 };   // chemise, tabard

// Cooldowns suivis (noms anglais et français : le log garde la langue du client qui l'a enregistré)
const AN_DEF = ['Shield Wall', 'Mur protecteur', 'Last Stand', 'Dernier rempart', 'Divine Shield', 'Bouclier divin',
  'Divine Protection', 'Protection divine', 'Blessing of Protection', 'Bénédiction de protection', 'Lay on Hands', 'Imposition des mains',
  'Ice Block', 'Bloc de glace', 'Evasion', 'Évasion', 'Vanish', 'Disparition', 'Barkskin', 'Écorce',
  'Frenzied Regeneration', 'Régénération frénétique', 'Feign Death', 'Feindre la mort', 'Desperate Prayer', 'Prière du désespoir',
  'Healthstone', 'Pierre de soins', 'Major Healthstone', 'Pierre de soins majeure', 'Limited Invulnerability', 'Invulnérabilité limitée',
  'Free Action', 'Action libre', 'Challenging Shout', 'Cri de défi', 'Challenging Roar', 'Rugissement provocateur'];
const AN_OFF = ['Recklessness', 'Témérité', 'Death Wish', 'Souhait mortel', 'Sweeping Strikes', 'Attaques circulaires',
  'Arcane Power', 'Pouvoir des arcanes', 'Combustion', 'Presence of Mind', 'Présence spirituelle',
  'Rapid Fire', 'Tir rapide', 'Bestial Wrath', 'Courroux bestial', 'Adrenaline Rush', 'Poussée d\'adrénaline',
  'Blade Flurry', 'Déluge de lames', 'Cold Blood', 'Sang-froid', 'Inner Focus', 'Focalisation intérieure',
  'Power Infusion', 'Infusion de puissance', 'Innervate', 'Innervation', 'Nature\'s Swiftness', 'Rapidité de la nature',
  'Elemental Mastery', 'Maîtrise élémentaire', 'Mana Tide Totem', 'Totem de vague de mana', 'Divine Favor', 'Faveur divine',
  'Berserking', 'Berserker', 'Blood Fury', 'Fureur sanguinaire', 'Bloodlust', 'Furie sanguinaire', 'Heroism', 'Héroïsme',
  'Avenging Wrath', 'Courroux vengeur', 'Bloodrage', 'Rage sanguinaire'];

// Consommables présents au début du pull (auras de l'évènement CombatantInfo)
const AN_FLASK_IDS = { 17624: 1, 17626: 1, 17627: 1, 17628: 1, 17629: 1 };
const AN_FOOD_IDS = { 19705: 1, 19706: 1, 19708: 1, 19709: 1, 19710: 1, 19711: 1, 24799: 1, 18194: 1, 22730: 1, 25661: 1,
  18192: 1, 18141: 1, 18125: 1, 24870: 1, 25694: 1, 25941: 1, 18191: 1, 18193: 1 };
const AN_ELIXIR_IDS = { 17538: 1, 11406: 1, 17539: 1, 11474: 1, 26276: 1, 21920: 1, 11405: 1, 11334: 1, 11348: 1, 24363: 1,
  3593: 1, 11396: 1, 24361: 1, 16323: 1, 16329: 1, 17038: 1, 10667: 1, 10668: 1, 10669: 1, 10692: 1, 10693: 1, 24382: 1, 24383: 1 };
const AN_FLASK_RE = /flask|flacon/i;
const AN_FOOD_RE = /well fed|bien nourri|rassasi/i;
const AN_ELIXIR_RE = /elixir|élixir|juju|firewater|eau-de-feu|eau de feu|mageblood|sang-de-mage|rage of ages|rage des âges|zanza|scorpok|r\.o\.i\.d\.s|cerebral|cortex|troll's blood|sang de troll|gordok/i;

function anList_(arr) { return arr.map(n => '"' + n.replace(/"/g, '') + '"').join(', '); }
function anJsonField_(x) { return x && (x.data !== undefined ? x.data : x); }

function anCacheGet_(key) {
  const z = CacheService.getScriptCache().get(key);
  if (!z) return null;
  try { return Utilities.ungzip(Utilities.newBlob(Utilities.base64Decode(z), 'application/x-gzip')).getDataAsString(); }
  catch (e) { return null; }
}
function anCachePut_(key, str, s) {
  try {
    const z = Utilities.base64Encode(Utilities.gzip(Utilities.newBlob(str, 'application/json')).getBytes());
    if (z.length < 99000) CacheService.getScriptCache().put(key, z, s);
  } catch (e) { /* trop gros : pas de cache */ }
}

// Pages suivantes d'une liste d'évènements (quand il y en a plus de 10 000)
function anEventsMore_(code, ids, args, first) {
  let out = (first && first.data) || [], next = first && first.nextPageTimestamp, guard = 0;
  while (next && guard++ < 15) {
    const d = raidsQuery_('query($c:String,$ids:[Int],$s:Float){ reportData { report(code:$c) { ev: events(' + args +
      ', fightIDs: $ids, startTime: $s, limit: 10000) { data nextPageTimestamp } } } }', { c: code, ids: ids, s: next });
    const ev = d.reportData.report.ev;
    out = out.concat(ev.data || []);
    next = ev.nextPageTimestamp;
  }
  return out;
}

// Somme des « details » (joueur → total) d'une table Interrupts ou Dispels, quelle que soit sa profondeur
function anSumDetails_(node, out) {
  if (!node || typeof node !== 'object') return out;
  if (Array.isArray(node)) { node.forEach(n => anSumDetails_(n, out)); return out; }
  if (Array.isArray(node.details)) node.details.forEach(d => {
    if (d && d.name && d.type !== 'Pet' && d.type !== 'NPC') out[d.name] = (out[d.name] || 0) + (d.total || 0);
  });
  if (node.entries) anSumDetails_(node.entries, out);
  if (node.data && typeof node.data === 'object') anSumDetails_(node.data, out);
  return out;
}

function raidAnalyse_(codeParam, selParam) {
  const code = raidsCode_(codeParam);
  if (!code) return raidsJson_({ ok: false, error: 'Lien invalide : colle l\'adresse d\'un rapport Warcraft Logs (…/reports/XXXXXXXXXXXXXXXX).' });
  const sel = String(selParam || 'all').replace(/[^a-z0-9:_-]/gi, '').slice(0, 40) || 'all';
  const key = 'wcl_an_' + code + '_' + sel;
  const hit = anCacheGet_(key);
  if (hit) return ContentService.createTextOutput(hit).setMimeType(ContentService.MimeType.JSON);

  try {
    // 1. Le rapport : pulls, acteurs, sorts
    const d1 = raidsQuery_('query($c:String){ reportData { report(code:$c) { code title startTime endTime zone { name } guild { name } ' +
      'fights(killType: Encounters) { id name encounterID kill startTime endTime fightPercentage friendlyPlayers } ' +
      'masterData { actors { id name type subType petOwner } abilities { gameID name icon } } } } }', { c: code });
    const rep = d1.reportData.report;
    if (!rep) return raidsJson_({ ok: false, error: 'Rapport introuvable (privé, supprimé, ou publié sur une autre version de Warcraft Logs).' });
    const all = rep.fights || [];
    if (!all.length) return raidsJson_({ ok: false, error: 'Aucun combat de boss dans ce rapport.' });
    const seen = {};
    all.forEach(f => { seen[f.encounterID] = (seen[f.encounterID] || 0) + 1; f.tryNum = seen[f.encounterID]; });

    let fights = all;
    if (sel === 'kills') fights = all.filter(f => f.kill);
    else if (sel === 'wipes') fights = all.filter(f => !f.kill);
    else if (/^enc:\d+$/.test(sel)) fights = all.filter(f => String(f.encounterID) === sel.slice(4));
    else if (/^f:\d+$/.test(sel)) fights = all.filter(f => String(f.id) === sel.slice(2));
    if (!fights.length) return raidsJson_({ ok: false, error: 'Aucun pull pour ce filtre.' });
    const ids = fights.map(f => f.id);
    const killIds = fights.filter(f => f.kill).map(f => f.id);
    const byFight = {}; all.forEach(f => byFight[f.id] = f);

    const md = rep.masterData || {};
    const actors = {}; (md.actors || []).forEach(a => actors[a.id] = a);
    const abil = {}; (md.abilities || []).forEach(a => abil[a.gameID] = a);

    // 2. Tables, détails joueurs, classements, évènements
    const cdExpr = 'ability.name in (' + anList_(AN_DEF.concat(AN_OFF)) + ')';
    const vars = { c: code, ids: ids, cd: cdExpr };
    let decl = '$c:String,$ids:[Int],$cd:String';
    if (killIds.length) { decl += ',$k:[Int]'; vars.k = killIds; }
    const d2 = raidsQuery_('query(' + decl + '){ reportData { report(code:$c) { ' +
      'dmg: table(dataType: DamageDone, fightIDs: $ids) ' +
      'heal: table(dataType: Healing, fightIDs: $ids) ' +
      'ints: table(dataType: Interrupts, fightIDs: $ids) ' +
      'disp: table(dataType: Dispels, fightIDs: $ids) ' +
      'pd: playerDetails(fightIDs: $ids) ' +
      (killIds.length ? 'ranks: rankings(fightIDs: $k) ' : '') +
      'ci: events(dataType: CombatantInfo, fightIDs: $ids, limit: 10000) { data nextPageTimestamp } ' +
      'dt: events(dataType: Deaths, hostilityType: Friendlies, fightIDs: $ids, limit: 10000) { data nextPageTimestamp } ' +
      'cd: events(dataType: Casts, filterExpression: $cd, fightIDs: $ids, limit: 10000) { data nextPageTimestamp } ' +
      '} } }', vars);
    const r2 = d2.reportData.report;

    // Joueurs
    const players = {};
    const P = (name, type, spec) => {
      if (!players[name]) players[name] = {
        name: name, cls: String(type || '').toUpperCase().replace(/\s/g, ''), spec: spec || '', role: null, id: null,
        dmg: 0, heal: 0, parses: {}, pr: [], def: {}, off: {}, ints: 0, disp: 0, potions: 0, hs: 0,
        ci: 0, flaskN: 0, foodN: 0, elixN: 0, cons: { flask: {}, elixir: {}, food: {} }, gear: null, deaths: 0, active: 0,
      };
      const p = players[name];
      if (!p.cls && type) p.cls = String(type).toUpperCase().replace(/\s/g, '');
      if (!p.spec && spec) p.spec = spec;
      return p;
    };
    const actorByName = {};
    Object.values(actors).forEach(a => { if (a.type === 'Player') actorByName[a.name] = a; });

    // Rôles, spé, potions (playerDetails)
    const pdd = anJsonField_(r2.pd) || {};
    const roles = pdd.playerDetails || pdd;
    [['tanks', 'tank'], ['healers', 'heal'], ['dps', 'dps']].forEach(([k, role]) => {
      (roles[k] || []).forEach(c => {
        const spec = (c.specs && c.specs[0] && (c.specs[0].spec || c.specs[0])) || String(c.icon || '').split('-')[1] || '';
        const p = P(c.name, c.type, typeof spec === 'string' ? spec : '');
        p.role = p.role || role; p.id = c.id;
        p.potions += c.potionUse || 0; p.hs += c.healthstoneUse || 0;
        if (c.maxItemLevel) p.ilvlWcl = Math.round(((c.minItemLevel || c.maxItemLevel) + c.maxItemLevel) / 2);
      });
    });

    const isPlayerEntry = e => e && e.name && e.type !== 'Pet' && e.type !== 'NPC';
    raidsEntries_(r2.dmg).forEach(e => { if (isPlayerEntry(e)) P(e.name, e.type, String(e.icon || '').split('-')[1]).dmg += e.total || 0; });
    raidsEntries_(r2.heal).forEach(e => { if (isPlayerEntry(e)) P(e.name, e.type, String(e.icon || '').split('-')[1]).heal += e.total || 0; });
    const ints = anSumDetails_(anJsonField_(r2.ints), {});
    const disp = anSumDetails_(anJsonField_(r2.disp), {});

    // Présence et temps de combat de chaque joueur
    Object.values(players).forEach(p => {
      if (p.id == null && actorByName[p.name]) p.id = actorByName[p.name].id;
      p.pulls = 0; p.killsIn = 0;
      fights.forEach(f => {
        if ((f.friendlyPlayers || []).indexOf(p.id) >= 0) { p.pulls++; p.active += f.endTime - f.startTime; if (f.kill) p.killsIn++; }
      });
      p.ints = ints[p.name] || 0; p.disp = disp[p.name] || 0;
    });

    // Consommables et équipement au début de chaque pull
    const ciEv = anEventsMore_(code, ids, 'dataType: CombatantInfo', r2.ci);
    ciEv.forEach(ev => {
      const a = actors[ev.sourceID]; if (!a || a.type !== 'Player') return;
      const p = P(a.name, a.subType); p.ci++;
      let fl = false, fo = false, el = 0;
      (ev.auras || []).forEach(au => {
        const id = au.ability || au.abilityGameID || au.id;
        const nm = au.name || (abil[id] && abil[id].name) || '';
        if (AN_FLASK_IDS[id] || AN_FLASK_RE.test(nm)) { fl = true; p.cons.flask[nm || ('#' + id)] = (p.cons.flask[nm || ('#' + id)] || 0) + 1; }
        else if (AN_FOOD_IDS[id] || AN_FOOD_RE.test(nm)) { fo = true; p.cons.food[nm || ('#' + id)] = (p.cons.food[nm || ('#' + id)] || 0) + 1; }
        else if (AN_ELIXIR_IDS[id] || AN_ELIXIR_RE.test(nm)) { el++; p.cons.elixir[nm || ('#' + id)] = (p.cons.elixir[nm || ('#' + id)] || 0) + 1; }
      });
      if (fl) p.flaskN++; if (fo) p.foodN++; p.elixN += Math.min(el, 2);
      if (Array.isArray(ev.gear) && ev.gear.length) p.gear = ev.gear;
    });

    // Enchantements : un emplacement compte s'il est enchanté chez au moins 30 % des joueurs qui y portent un objet
    const slotHave = {}, slotEnch = {};
    Object.values(players).forEach(p => (p.gear || []).forEach((g, s) => {
      if (!g || !g.id || AN_SLOTS_IGNORE[s]) return;
      slotHave[s] = (slotHave[s] || 0) + 1;
      if (g.permanentEnchant) slotEnch[s] = (slotEnch[s] || 0) + 1;
    }));
    const enchantable = {};
    Object.keys(slotHave).forEach(s => { if ((slotEnch[s] || 0) >= Math.max(2, Math.ceil(slotHave[s] * 0.3))) enchantable[s] = true; });
    Object.values(players).forEach(p => {
      const g = p.gear || [];
      let sum = 0, n = 0;
      p.missing = []; p.enchSlots = 0;
      g.forEach((it, s) => {
        if (!it || !it.id || AN_SLOTS_IGNORE[s]) return;
        if (it.itemLevel) { sum += it.itemLevel; n++; }
        if (enchantable[s]) {
          p.enchSlots++;
          if (!it.permanentEnchant) p.missing.push({ slot: AN_SLOTS[s] || ('Emplacement ' + s), id: it.id, ilvl: it.itemLevel || null,
            q: it.quality, icon: it.icon || '', others: (slotEnch[s] || 0) + '/' + slotHave[s] });
        }
      });
      p.ilvl = n ? Math.round(sum / n) : (p.ilvlWcl || null);
    });

    // Cooldowns
    const defSet = {}, offSet = {};
    AN_DEF.forEach(n => defSet[n] = 1); AN_OFF.forEach(n => offSet[n] = 1);
    const cds = [];
    anEventsMore_(code, ids, 'dataType: Casts, filterExpression: "' + cdExpr.replace(/"/g, '\\"') + '"', r2.cd).forEach(ev => {
      if (ev.type && ev.type !== 'cast') return;
      const a = actors[ev.sourceID]; if (!a || a.type !== 'Player') return;
      const ab = abil[ev.abilityGameID]; const nm = ab ? ab.name : '';
      const kind = defSet[nm] ? 'def' : offSet[nm] ? 'off' : null; if (!kind) return;
      const p = P(a.name, a.subType);
      p[kind][nm] = (p[kind][nm] || 0) + 1;
      const f = byFight[ev.fight];
      cds.push({ f: ev.fight, t: f ? Math.max(0, ev.timestamp - f.startTime) : 0, who: a.name, cls: p.cls, ab: nm, icon: ab ? ab.icon : '', k: kind });
    });

    // Morts
    const deaths = [];
    anEventsMore_(code, ids, 'dataType: Deaths, hostilityType: Friendlies', r2.dt).forEach(ev => {
      const v = actors[ev.targetID]; if (!v || v.type !== 'Player') return;
      const abId = ev.killingAbilityGameID || ev.abilityGameID;
      const ab = abil[abId];
      let src = actors[ev.killerID != null ? ev.killerID : ev.sourceID];
      if (src && src.petOwner && actors[src.petOwner]) src = actors[src.petOwner];
      const f = byFight[ev.fight];
      const p = P(v.name, v.subType); p.deaths++;
      deaths.push({ f: ev.fight, t: f ? Math.max(0, ev.timestamp - f.startTime) : 0, who: v.name, cls: p.cls,
        ab: ab ? ab.name : '', icon: ab ? ab.icon : '', src: src && src.id !== v.id ? src.name : '' });
    });

    // Classements Warcraft Logs (centiles, boss tués uniquement)
    const ranks = r2.ranks ? (anJsonField_(r2.ranks) || []) : [];
    (Array.isArray(ranks) ? ranks : []).forEach(fr => {
      const rl = fr.roles || {};
      [['tanks', 'tank'], ['healers', 'heal'], ['dps', 'dps']].forEach(([k, role]) => {
        ((rl[k] && rl[k].characters) || []).forEach(c => {
          const p = players[c.name]; if (!p) return;
          p.role = p.role || role;
          if (typeof c.rankPercent === 'number') {
            const v = Math.round(c.rankPercent);
            p.pr.push(v);
            const b = (fr.encounter && fr.encounter.name) || String(fr.fightID);
            p.parses[b] = Math.max(p.parses[b] || 0, v);
          }
        });
      });
    });

    // Résultat par joueur
    const list = Object.values(players).filter(p => p.dmg > 0 || p.heal > 0 || p.pulls > 0);
    const totalMs = fights.reduce((n, f) => n + f.endTime - f.startTime, 0);
    list.forEach(p => {
      if (!p.role) p.role = p.heal > p.dmg ? 'heal' : 'dps';
      const secs = Math.max(1, (p.active || totalMs) / 1000);
      p.dps = Math.round(p.dmg / secs); p.hps = Math.round(p.heal / secs);
      p.parseAvg = p.pr.length ? Math.round(p.pr.reduce((a, b) => a + b, 0) / p.pr.length) : null;
      p.parseBest = p.pr.length ? Math.max.apply(null, p.pr) : null;
      const ci = Math.max(1, p.ci);
      p.flask = p.ci ? p.flaskN / ci : null; p.food = p.ci ? p.foodN / ci : null; p.elixir = p.ci ? p.elixN / (2 * ci) : null;
      p.defN = Object.values(p.def).reduce((a, b) => a + b, 0);
      p.offN = Object.values(p.off).reduce((a, b) => a + b, 0);
      // Note de prépa sur 10 : flacon, élixirs, nourriture, enchantements, potions (à ajuster)
      const parts = [];
      if (p.ci) parts.push(p.flask, Math.min(1, p.elixir), p.food);
      if (p.enchSlots) parts.push(1 - p.missing.length / p.enchSlots);
      if (p.killsIn) parts.push(Math.min(1, p.potions / p.killsIn));
      p.score = parts.length ? Math.round(parts.reduce((a, b) => a + b, 0) / parts.length * 100) / 10 : null;
      ['dmg', 'heal', 'pr', 'ci', 'flaskN', 'foodN', 'elixN', 'gear', 'active', 'ilvlWcl'].forEach(k => delete p[k]);
    });

    const out = JSON.stringify({
      ok: true, code: code, title: rep.title, zone: rep.zone ? rep.zone.name : '', guild: rep.guild ? rep.guild.name : '',
      start: rep.startTime, end: rep.endTime, url: raidsSiteUrl_() + '/reports/' + code, sel: sel, ids: ids,
      fights: all.map(f => ({ id: f.id, enc: f.encounterID, name: f.name, kill: !!f.kill, tryNum: f.tryNum,
        dur: f.endTime - f.startTime, pct: f.kill ? 0 : Math.round((f.fightPercentage || 0) / 10) / 10, n: (f.friendlyPlayers || []).length })),
      players: list.sort((a, b) => (b.parseAvg == null ? -1 : b.parseAvg) - (a.parseAvg == null ? -1 : a.parseAvg)),
      deaths: deaths.sort((a, b) => a.f - b.f || a.t - b.t).slice(0, 800),
      cds: cds.sort((a, b) => a.f - b.f || a.t - b.t).slice(0, 3000),
    });
    anCachePut_(key, out, Date.now() - rep.endTime < 2 * 3600 * 1000 ? AN_LIVE_S : AN_CACHE_S);
    return ContentService.createTextOutput(out).setMimeType(ContentService.MimeType.JSON);
  } catch (err) {
    return raidsJson_({ ok: false, error: err.message });
  }
}

// À lancer depuis l'éditeur : remplace le code par celui d'un de vos rapports
function analyseTest() {
  const res = JSON.parse(raidAnalyse_('https://forever.warcraftlogs.com/reports/CFJKpxXg9d7VfmM6', 'all').getContent());
  Logger.log(JSON.stringify(res).slice(0, 4000));
}
