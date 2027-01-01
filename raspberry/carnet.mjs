// Le carnet de golf : garde chaque balle frappée dans un fichier, sur le Raspberry Pi. Un seul fichier, sans rien d'autre à installer que Node 18 ou plus.
// Usage : node carnet.mjs. Réglages : CARNET_PORT (8096), CARNET_DOSSIER (« donnees », à côté de ce fichier).
import { createHash, randomInt, timingSafeEqual } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const TAILLE_MAX = 4_000_000, FICHE_MAX = 20_000, ESSAIS_PAR_MINUTE = 20;
const LETTRES = 'abcdefghjkmnpqrstuvwxyz23456789'; // ni 0 ni o, ni 1 ni l ni i : la clé se recopie à la main
const nette = (cle) => String(cle).toLowerCase().replace(/[^a-z0-9]/g, '');
const empreinte = (t) => createHash('sha256').update(nette(t)).digest();

/** Ouvre le carnet rangé dans `dossier` : la clé et les fiches y restent d'une fois à l'autre. */
export function creerCarnet({ dossier }) {
  mkdirSync(dossier, { recursive: true });
  const fichier = join(dossier, 'fiches.jsonl'), fichierCle = join(dossier, 'cle.txt');
  if (!existsSync(fichierCle)) writeFileSync(fichierCle, `${Array.from({ length: 3 }, () => Array.from({ length: 4 }, () => LETTRES[randomInt(LETTRES.length)]).join('')).join('-')}\n`, { mode: 0o600 });
  const cle = readFileSync(fichierCle, 'utf8').trim(), bonne = empreinte(cle);

  const fiches = new Map(), brut = existsSync(fichier) ? readFileSync(fichier, 'utf8') : '';
  for (const ligne of brut.split('\n')) if (ligne.trim()) try { const f = JSON.parse(ligne); if (lisible(f)) fiches.set(f.id, f); } catch { /* ligne coupée par une panne de courant */ }
  if (brut && !brut.endsWith('\n')) appendFileSync(fichier, '\n');

  function garder(liste) {
    const recus = [], neuves = [];
    for (const f of liste) {
      if (!lisible(f)) continue;
      const t = JSON.stringify(f);
      if (t.length > FICHE_MAX) continue;
      recus.push(f.id);
      if (!fiches.has(f.id)) { fiches.set(f.id, f); neuves.push(t); }
    }
    // Écrit avant de répondre : le téléphone n'efface une balle que si elle est sur le disque.
    if (neuves.length) try { appendFileSync(fichier, `${neuves.join('\n')}\n`, { flush: true }); } catch (e) { for (const t of neuves) fiches.delete(JSON.parse(t).id); throw e; }
    return recus;
  }

  let rates = [];
  const permis = (req) => {
    const la = Date.now(); rates = rates.filter((t) => la - t < 60_000);
    if (rates.length >= ESSAIS_PAR_MINUTE) return 429;
    const oui = timingSafeEqual(empreinte((req.headers.authorization ?? '').replace(/^Bearer /i, '')), bonne);
    if (!oui) rates.push(la);
    return oui ? 200 : 401;
  };
  // N'importe quelle page peut frapper à la porte, mais sans la clé elle n'obtient rien.
  const OUVERT = { 'access-control-allow-origin': '*', 'access-control-allow-headers': 'authorization, content-type', 'access-control-allow-methods': 'GET, POST, OPTIONS', 'access-control-allow-private-network': 'true', 'access-control-max-age': '600' };
  const dire = (res, code, o) => res.writeHead(code, { ...OUVERT, 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' }).end(JSON.stringify(o));

  const serveur = createServer(async (req, res) => {
    try {
      const voie = (req.url ?? '/').split('?')[0];
      if (req.method === 'OPTIONS') return void res.writeHead(204, OUVERT).end();
      if (req.method === 'GET' && voie === '/') return void res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer', 'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'" }).end(PAGE);
      if (voie !== '/api/fiches' && voie !== '/api/etat') return dire(res, 404, { erreur: 'Rien ici.' });
      const code = permis(req);
      if (code !== 200) { req.resume(); return dire(res, code, { erreur: code === 429 ? 'Trop d’essais. Attends une minute.' : 'La clé n’est pas la bonne.' }); }
      if (req.method === 'GET') return dire(res, 200, voie === '/api/etat' ? { total: fiches.size } : { total: fiches.size, fiches: [...fiches.values()] });
      if (req.method !== 'POST' || voie !== '/api/fiches') { req.resume(); return dire(res, 405, { erreur: 'Pas ici.' }); }
      const corps = await lire(req);
      if (corps === null) return dire(res, 413, { erreur: 'Trop gros.' });
      let liste;
      try { liste = JSON.parse(corps).fiches; } catch { /* illisible */ }
      if (!Array.isArray(liste)) return dire(res, 400, { erreur: 'Illisible.' });
      const recus = garder(liste);
      dire(res, 200, { recus, total: fiches.size });
    } catch (e) { console.error(e); if (!res.headersSent) dire(res, 500, { erreur: 'Le carnet n’a pas pu écrire.' }); else res.destroy(); }
  });
  serveur.requestTimeout = 30_000;
  return { serveur, cle };
}

const lisible = (f) => !!f && typeof f === 'object' && typeof f.id === 'string' && f.id.length > 0 && f.id.length <= 120 && (f.type === 'coup' || f.type === 'trou') && Number.isFinite(f.quand);

/** null si c'est trop gros : le reste est lu sans être gardé. */
async function lire(req) {
  const morceaux = [];
  let n = 0;
  for await (const m of req) { n += m.length; if (n <= TAILLE_MAX) morceaux.push(m); else if (n > TAILLE_MAX * 10) { req.destroy(); return null; } }
  return n > TAILLE_MAX ? null : Buffer.concat(morceaux).toString('utf8');
}

const PAGE = String.raw`<!DOCTYPE html>
<html lang="fr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Carnet de golf</title>
<style>
:root { color-scheme: dark; font: 500 17px/1.4 system-ui, sans-serif; color: #f4f1e6; background: #10211a; }
body { margin: 0 auto; max-width: 900px; padding: 20px 16px 60px; } h1 { font-size: 34px; margin: 0 0 6px; } h2 { font-size: 22px; margin: 34px 0 10px; } p { margin: 6px 0; } .gris { color: #c3cfc0; }
input, button { font: inherit; color: inherit; min-height: 48px; padding: 8px 16px; border-radius: 10px; border: 1px solid #4a6355; background: #1d3b2a; } button { cursor: pointer; } button.or { background: #ffd23f; color: #1b2a20; border: 0; font-weight: 700; }
form, .rang { display: flex; flex-wrap: wrap; gap: 10px; align-items: center; } .chiffres { display: flex; flex-wrap: wrap; gap: 8px 34px; margin-top: 14px; } .chiffres b { display: block; font-size: 44px; line-height: 1.1; color: #ffd23f; }
.table { overflow-x: auto; } table { border-collapse: collapse; width: 100%; font-variant-numeric: tabular-nums; } th, td { text-align: right; padding: 9px 10px; border-top: 1px solid #ffffff26; white-space: nowrap; } th { font-size: 14px; color: #c3cfc0; font-weight: 500; border: 0; } th:first-child, td:first-child { text-align: left; font-weight: 650; }
details { border-top: 1px solid #ffffff26; } summary { padding: 13px 4px; cursor: pointer; font-weight: 650; } [hidden] { display: none !important; }
</style></head><body>
<h1>Carnet de golf</h1>
<form id="porte" hidden><label for="cle">La clé du carnet</label><input id="cle" autocomplete="off" autocapitalize="none" spellcheck="false"><button class="or">Ouvrir</button></form>
<p id="message" class="gris" role="status">Ouverture…</p>
<main id="contenu" hidden></main>
<script>
const VG = 0.9144, MIH = 0.44704, id = (n) => document.getElementById(n);
const NOMS = { driver: 'Driver', bois: 'Bois', hybride: 'Hybride', fer: 'Fer', cocheur: 'Cocheur' };
const nomBaton = (b) => { if (b === 'cocheur') return 'Pitching wedge'; const m = /^([a-z]+)(\d*)$/.exec(b || ''); return m && NOMS[m[1]] ? (m[1] === 'cocheur' ? m[2] + '°' : NOMS[m[1]] + (m[2] ? ' ' + m[2] : '')) : 'Non précisé'; };
const el = (nom, enfants, props) => { const e = Object.assign(document.createElement(nom), props || {}); e.append(...[].concat(enfants === undefined ? [] : enfants).map((x) => x instanceof Node ? x : String(x))); return e; };
const ent = (n) => Number.isFinite(n) ? new Intl.NumberFormat('fr-CA', { maximumFractionDigits: 0 }).format(n) : '–';
const moyenne = (l) => l.length ? l.reduce((a, b) => a + b, 0) / l.length : NaN;
const perdue = (f) => !f.vol || f.vol.fin === 'eau' || f.vol.fin === 'horsLimites';
const cote = (m) => { const v = Math.round(m / VG); return !Number.isFinite(v) ? '–' : v === 0 ? 'droit' : Math.abs(v) + (v > 0 ? ' à droite' : ' à gauche'); };
const table = (titres, lignes) => el('div', el('table', [el('tr', titres.map((t) => el('th', t))), ...lignes.map((l) => el('tr', l.map((c) => el('td', c))))]), { className: 'table' });
let cle = ''; try { cle = localStorage.getItem('cle') || ''; } catch {}
async function ouvrir() {
  id('porte').hidden = !!cle; id('contenu').hidden = true;
  if (!cle) { id('message').textContent = 'Elle est écrite sur le Raspberry Pi, à la fin de l’installation.'; return; }
  let r; try { r = await fetch('api/fiches', { headers: { authorization: 'Bearer ' + cle } }); } catch { id('message').textContent = 'Le carnet ne répond pas. Vérifie que le Raspberry Pi est allumé.'; return; }
  if (!r.ok) { if (r.status === 401) cle = ''; id('porte').hidden = false; id('message').textContent = (await r.json()).erreur; return; }
  try { localStorage.setItem('cle', cle); } catch {}
  montrer((await r.json()).fiches);
}
function montrer(fiches) {
  const coups = fiches.filter((f) => f.type === 'coup').sort((a, b) => a.quand - b.quand), trous = fiches.filter((f) => f.type === 'trou').sort((a, b) => a.quand - b.quand);
  id('message').textContent = coups.length ? '' : 'Le carnet est prêt. Tes balles apparaîtront ici après ta prochaine séance.';
  if (!coups.length && !trous.length) return;
  const miens = coups.filter((f) => !f.invite), batons = new Map(), seances = new Map();
  for (const f of miens) { const b = nomBaton(f.baton); if (!batons.has(b)) batons.set(b, []); batons.get(b).push(f); }
  for (const f of fiches) { if (!seances.has(f.seance)) seances.set(f.seance, []); seances.get(f.seance).push(f); }
  const resume = [...batons].map(([b, l]) => { const v = l.filter((f) => !perdue(f)); return { p: moyenne(v.map((f) => f.vol.portee)), ligne: [b, l.length, ent(moyenne(v.map((f) => f.vol.portee / VG))), ent(moyenne(v.map((f) => f.vol.total / VG))), cote(moyenne(v.map((f) => f.vol.ecart))), ent(moyenne(l.map((f) => f.coup.vitesseBalle / MIH))), ent(moyenne(l.map((f) => f.coup.spinTotal)))] }; }).sort((x, y) => (y.p || 0) - (x.p || 0));
  id('contenu').replaceChildren(
    el('div', [el('div', [el('b', ent(miens.length)), 'balles']), el('div', [el('b', ent(seances.size)), 'séances et parties']), el('div', [el('b', ent(Math.max(0, ...miens.filter((f) => !perdue(f)).map((f) => f.vol.total / VG)))), 'verges, ta plus longue'])], { className: 'chiffres' }),
    el('h2', 'Par bâton'), table(['Bâton', 'Balles', 'Portée (vg)', 'Total (vg)', 'Écart moyen (vg)', 'Balle (mi/h)', 'Spin (tr/min)'], resume.map((r) => r.ligne)),
    el('h2', 'Séances et parties'),
    ...[...seances.values()].sort((a, b) => Math.max(...b.map((f) => f.quand)) - Math.max(...a.map((f) => f.quand))).map((l) => {
      const c = l.filter((f) => f.type === 'coup').sort((a, b) => a.quand - b.quand), t = new Map(l.filter((f) => f.type === 'trou').sort((a, b) => a.quand - b.quand).map((f) => [f.trou, f])), quand = new Date(Math.min(...l.map((f) => f.quand)));
      return el('details', [el('summary', quand.toLocaleDateString('fr-CA', { day: 'numeric', month: 'long', year: 'numeric' }) + ' · ' + (l[0].lieu || 'Golf') + ' · ' + c.length + (c.length > 1 ? ' balles' : ' balle') + (t.size ? ' · ' + t.size + (t.size > 1 ? ' trous finis' : ' trou fini') : '')),
        ...(t.size ? [table(['Trou', 'Par', 'Score'], [...t.values()].sort((a, b) => a.trou - b.trou).map((f) => [f.trou, f.par, f.scores ? f.scores.map((s) => s.nom + ' : ' + s.score).join(', ') : f.coups + f.penalites + f.putts]))] : []),
        ...(c.length ? [table(['Bâton', 'Portée', 'Total', 'Écart', 'Balle', 'Angle', 'Spin'], c.map((f) => [(f.joueur ? f.joueur + ', ' : '') + nomBaton(f.baton), perdue(f) ? 'perdue' : ent(f.vol.portee / VG), perdue(f) ? '–' : ent(f.vol.total / VG), cote(f.vol.ecart), ent(f.coup.vitesseBalle / MIH), f.coup.angleDepart.toFixed(1).replace('.', ',') + '°', ent(f.coup.spinTotal)]))] : [])]);
    }),
    el('p', [el('button', 'Télécharger pour Excel', { className: 'or', onclick: () => telecharger(coups) }), ' ', el('button', 'Fermer le carnet', { onclick: () => { cle = ''; try { localStorage.removeItem('cle'); } catch {} ouvrir(); } })], { className: 'rang', style: 'margin-top: 30px' }));
  id('contenu').hidden = false;
}
function telecharger(coups) {
  const n = (v, d) => Number.isFinite(v) ? v.toFixed(d === undefined ? 1 : d).replace('.', ',') : '', t = (v) => { v = String(v === undefined ? '' : v); if (/^[=+@\t-]/.test(v)) v = "'" + v; return /[;"\r\n]/.test(v) ? '"' + v.replaceAll('"', '""') + '"' : v; };
  const lignes = [['Date', 'Lieu', 'Trou', 'Joueur', 'Bâton', 'Portée (vg)', 'Total (vg)', 'Écart (vg, + = à droite)', 'Hauteur (pi)', 'Vitesse de balle (mi/h)', 'Angle de départ (°)', 'Direction (°, + = à droite)', 'Spin (tr/min)', 'Axe du spin (°, + = à droite)', 'Vitesse du bâton (mi/h)', 'Chemin (°)', 'Face (°)'],
    ...coups.map((f) => { const c = f.coup, v = f.vol, b = c.baton || {}, p = perdue(f); return [new Date(f.quand).toLocaleString('fr-CA'), t(f.lieu), f.trou || '', t(f.joueur), nomBaton(f.baton), p ? '' : n(v.portee / VG), p ? '' : n(v.total / VG), n(v.ecart / VG), n(v.hauteur / 0.3048), n(c.vitesseBalle / MIH), n(c.angleDepart), n(c.direction), n(c.spinTotal, 0), n(c.axeSpin), n(b.vitesse / MIH), n(b.chemin), n(b.face)]; })];
  const a = el('a', '', { href: URL.createObjectURL(new Blob(['\ufeff' + lignes.map((l) => l.join(';')).join('\r\n')], { type: 'text/csv' })), download: 'carnet-de-golf.csv' }); a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}
id('porte').onsubmit = (e) => { e.preventDefault(); cle = id('cle').value.trim(); ouvrir(); };
ouvrir();
</script></body></html>`;

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const dossier = process.env.CARNET_DOSSIER ?? join(dirname(fileURLToPath(import.meta.url)), 'donnees'), port = Number(process.env.CARNET_PORT ?? 8096);
  const { serveur } = creerCarnet({ dossier });
  serveur.on('error', (e) => { console.error(e.code === 'EADDRINUSE' ? `Le port ${port} est déjà pris par un autre programme.` : e); process.exit(1); });
  serveur.listen(port, () => console.log(`Carnet de golf ouvert sur le port ${port}. La clé est dans ${join(dossier, 'cle.txt')}.`));
  for (const s of ['SIGTERM', 'SIGINT']) process.on(s, () => { serveur.close(() => process.exit(0)); serveur.closeAllConnections(); });
}
