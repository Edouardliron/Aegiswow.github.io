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
 *      WCL_API            = https://www.warcraftlogs.com/api/v2/client   (adresse de l'API de la version du jeu,
 *                           par ex. https://classic.warcraftlogs.com/api/v2/client : prends celle du site où vos logs sont publiés)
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
 *
 * 5. Déployer > Gérer les déploiements > crayon > Nouvelle version > Déployer.
 * 6. Pour vérifier : lance la fonction raidsTest dans l'éditeur et lis le journal d'exécution.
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
