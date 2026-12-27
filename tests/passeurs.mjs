// Passeurs des anciennes adresses (ECOSYSTEME.md §7.4), de bout en bout dans Chromium.
//
// Deux serveurs locaux = deux origines :
//   - l'ancienne (comme django184.github.io) sert d'abord trois apps installées simulées
//     (/panier-temoin/, /minuterie/ et /guitar/ : service worker en cache d'abord, données dans le
//     stockage, plus les données d'une app voisine), puis ce dépôt, comme GitHub Pages ;
//   - la nouvelle (comme *.pages.dev) est une page témoin qui reçoit le lien.
// On vérifie : service worker d'autodestruction, lien transmis, ce qui part et ce qui ne part pas,
// effacement des seules données de l'app, données et caches des voisines intacts, liens de Claude,
// cas sans données et données illisibles, aucune erreur de page ni violation de CSP.
// Pratique Guitare (partitions dans IndexedDB, trop lourdes pour un lien) : sauvegarde .zip
// enregistrée depuis la page, relue ici, effacement seulement sur demande, réglages seuls dans le lien.
// La reprise réelle à l'arrivée est testée dans le dépôt de chaque app (scripts/demenagement.mjs,
// tests/demenagement.mjs), avec ces mêmes fichiers.
//
// Lancer : node tests/passeurs.mjs   (playwright doit être installé : npm i --no-save playwright)
import http from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import { inflateRawSync } from "node:zlib";
import { chromium } from "playwright";

const RACINE = fileURLToPath(new URL("..", import.meta.url));
const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css", ".json": "application/json" };
const REF = "tpovnthrvlajmyjrfltn";

let echecs = 0;
const ok = (cond, msg) => {
  console.log((cond ? "✓ " : "✗ ") + msg);
  if (!cond) { echecs++; console.log(`::error::Passeurs : ${msg}`); }
};

// Adresses de destination : passeurs.json fait foi, et chaque page doit dire la même chose.
const liste = JSON.parse(await readFile(join(RACINE, "passeurs.json"), "utf8")).passeurs;
for (const [chemin, cible] of Object.entries(liste)) {
  const page = await readFile(join(RACINE, chemin, "index.html"), "utf8");
  ok(page.includes(`<meta name="cible" content="${cible}">`), `${chemin} : adresse de destination identique à passeurs.json (${cible})`);
  for (const f of ["passeur.js", "passeur.css", "sw.js"]) {
    ok(await readFile(join(RACINE, chemin, f)).then(() => true, () => false), `${chemin}${f} présent`);
  }
}

// Nouvelle origine : page témoin, un dossier par app.
const TEMOIN = "<!doctype html><meta charset=utf-8><title>Nouvelle adresse</title><p>nouvelle adresse</p>";
const neuf = http.createServer((req, res) => { res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" }); res.end(TEMOIN); });
await new Promise((r) => neuf.listen(0, r));
const NOUVELLE = `http://127.0.0.1:${neuf.address().port}/`;   // autre hôte : autre origine
const DESTINATION = { "/panier-temoin/": NOUVELLE + "panier/", "/minuterie/": NOUVELLE + "journee/", "/guitar/": NOUVELLE + "guitare/" };

// Ancienne origine : apps installées simulées, puis ce dépôt (comme GitHub Pages).
const ANCIENNE_PAGE = '<!doctype html><title>Ancienne app</title><script src="ancienne.js"></script><p>ancienne app</p>';
const ANCIENNE_JS = 'navigator.serviceWorker.register("sw.js");';
const ancienSw = (cache) => `
const CACHE = ${cache};
self.addEventListener("install", (e) => e.waitUntil(caches.open(CACHE).then((c) => c.addAll(["./", "ancienne.js"]))));
self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));
self.addEventListener("fetch", (e) => {
  if (e.request.mode === "navigate") { e.respondWith(caches.match("./")); return; }
  e.respondWith(caches.match(e.request).then((r) => r || fetch(e.request)));
});`;
const ANCIENS_SW = {
  "/panier-temoin/": ancienSw('"workbox-precache-v2-" + self.registration.scope'),   // nom des caches Workbox
  "/minuterie/": ancienSw('"ma-journee-0123456789ab"'),
  "/guitar/": ancienSw('"workbox-precache-v2-" + self.registration.scope'),
};
const enPasseur = new Set();   // anciennes adresses qui servent déjà ce dépôt

const ancien = http.createServer(async (req, res) => {
  const chemin = new URL(req.url, "http://x").pathname;
  const app = Object.keys(liste).find((p) => chemin.startsWith(p));
  if (app && !enPasseur.has(app)) {
    const fichier = chemin.slice(app.length) || "index.html";
    const corps = { "index.html": ANCIENNE_PAGE, "ancienne.js": ANCIENNE_JS, "sw.js": ANCIENS_SW[app] }[fichier];
    if (corps === undefined) { res.writeHead(404).end(); return; }
    res.writeHead(200, { "Content-Type": TYPES[extname(fichier)] || TYPES[".html"], "Cache-Control": "no-cache" });
    res.end(corps);
    return;
  }
  if (Object.keys(liste).some((p) => chemin === p.slice(0, -1))) { res.writeHead(301, { Location: chemin + "/" }).end(); return; }
  let p = normalize(chemin.endsWith("/") ? chemin + "index.html" : chemin).replace(/^(\.\.[/\\])+/, "");
  try {
    let corps = await readFile(join(RACINE, p));
    if (app && p.endsWith("index.html")) corps = Buffer.from(corps.toString().replaceAll(liste[app], DESTINATION[app]));
    res.writeHead(200, { "Content-Type": TYPES[extname(p)] || "application/octet-stream", "Cache-Control": "no-cache" });
    res.end(corps);
  } catch { res.writeHead(404).end(); }
});
await new Promise((r) => ancien.listen(0, r));
const ANCIENNE = `http://localhost:${ancien.address().port}`;

async function attendreAdresse(page, debut, delai = 15000) {
  const fin = Date.now() + delai;
  while (Date.now() < fin) {
    if (page.url().startsWith(debut)) { await page.waitForLoadState("load").catch(() => {}); return true; }
    await new Promise((r) => setTimeout(r, 100));
  }
  return false;
}
function enveloppe(url) {
  const m = /#\/demenagement\/([A-Za-z0-9_-]+)$/.exec(url);
  if (!m) return null;
  return JSON.parse(Buffer.from(m[1].replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8"));
}
// Archive .zip (sauvegarde de Pratique Guitare) : fichiers par nom, stockés ou compressés (deflate).
function lireZip(octets) {
  let fin = octets.length - 22;
  while (fin >= 0 && octets.readUInt32LE(fin) !== 0x06054b50) fin--;
  const fichiers = new Map();
  if (fin < 0) return fichiers;
  let p = octets.readUInt32LE(fin + 16);
  for (let i = 0; i < octets.readUInt16LE(fin + 10); i++) {
    const methode = octets.readUInt16LE(p + 10), taille = octets.readUInt32LE(p + 20), lg = octets.readUInt16LE(p + 28);
    const local = octets.readUInt32LE(p + 42);
    const nom = octets.subarray(p + 46, p + 46 + lg).toString("utf8");
    const debut = local + 30 + octets.readUInt16LE(local + 26) + octets.readUInt16LE(local + 28);
    const brut = octets.subarray(debut, debut + taille);
    fichiers.set(nom, methode === 8 ? inflateRawSync(brut) : Buffer.from(brut));
    p += 46 + lg + octets.readUInt16LE(p + 30) + octets.readUInt16LE(p + 32);
  }
  return fichiers;
}
// État de l'ancienne origine, lu depuis une ressource qui ne redirige pas.
async function etatAncien(contexte) {
  const p = await contexte.newPage();
  await p.goto(ANCIENNE + "/passeurs.json");
  const etat = await p.evaluate(async () => ({
    cles: Object.keys(localStorage).sort(),
    scopes: (await navigator.serviceWorker.getRegistrations()).map((r) => new URL(r.scope).pathname),
    caches: await caches.keys(),
  }));
  await p.close();
  return etat;
}

const navigateur = await chromium.launch();
const erreurs = [];
function surveiller(contexte) {
  contexte.on("page", (p) => {
    p.on("pageerror", (e) => erreurs.push(String(e)));
    p.on("console", (m) => { if (m.type() === "error" && /Content Security Policy|Refused/i.test(m.text())) erreurs.push(m.text()); });
  });
}

// 1. Les deux apps installées à l'ancienne adresse, avec leurs données et celles d'une voisine.
const contexte = await navigateur.newContext({ locale: "fr-CH" });
surveiller(contexte);
const panier = await contexte.newPage();
await panier.goto(ANCIENNE + "/panier-temoin/");
await panier.evaluate((ref) => {
  const p = "panier-temoin:";
  localStorage.setItem(p + "preferences", JSON.stringify({ aides: false, couleur: "rose" }));
  localStorage.setItem(p + "projet-claude", "https://claude.ai/project/00000000-0000-4000-8000-000000000000");
  localStorage.setItem(p + "synchro-file", JSON.stringify([{ table: "recettes", type: "upsert", id: "r-attente" }]));
  localStorage.setItem(p + "courses", "[]");
  localStorage.setItem(p + "recettes", JSON.stringify([{ id: "r-attente", titre: "En attente" }, { id: "r-base", titre: "Déjà dans la base" }]));
  localStorage.setItem(p + "synchro-initiale:compte", "2026-11-01T10:00:00Z");
  localStorage.setItem(p + "carte-cumulus", JSON.stringify({ numero: "2099999999993" }));
  localStorage.setItem(`sb-${ref}-auth-token`, '{"access_token":"jeton-factice"}');
  localStorage.setItem(`sb-${ref}-auth-token-code-verifier`, "verificateur-factice");
  localStorage.setItem("guitar:reglages", '{"voisine":true}');   // app voisine de l'origine
}, REF);
await panier.evaluate(() => navigator.serviceWorker.ready);
await panier.goto(ANCIENNE + "/panier-temoin/#/courses");
await panier.waitForFunction(() => !!navigator.serviceWorker.controller);

const journee = await contexte.newPage();
await journee.goto(ANCIENNE + "/minuterie/");
await journee.evaluate(() => {
  const s = { schemaVersion: 2, date: "2026-11-09", single: true, sort: "alpha", items: [
    { id: "a1", name: "Piano", type: "time", target: 1800, desc: "", acc: 600000, startedAt: null, notified: false },
    { id: "a2", name: "Courrier", type: "check", target: 1, desc: "", acc: 0, startedAt: null, notified: false },
  ] };
  localStorage.setItem("journee-timers-v1", JSON.stringify(s));
  localStorage.setItem("journee-timers-v1.avant-v2", '{"items":[]}');
});
await journee.evaluate(() => navigator.serviceWorker.ready);
await journee.reload();
await journee.waitForFunction(() => !!navigator.serviceWorker.controller);
await journee.evaluate(() => caches.open("guitar-precache").then((c) => c.put("/guitar/x", new Response("x"))));

const avant = await etatAncien(contexte);
ok(avant.scopes.includes("/panier-temoin/") && avant.scopes.includes("/minuterie/"), "ancienne adresse : les deux apps installées");

// 2. L'ancienne adresse sert ce dépôt. Panier Témoin vérifie la mise à jour de son service worker.
enPasseur.add("/panier-temoin/");
enPasseur.add("/minuterie/");
await panier.evaluate(() => navigator.serviceWorker.getRegistration().then((r) => r.update())).catch(() => {});
ok(await attendreAdresse(panier, DESTINATION["/panier-temoin/"]), "Panier Témoin : fenêtre rechargée puis renvoyée vers la nouvelle adresse");
const envP = enveloppe(panier.url());
ok(envP && envP.format === "ecosysteme.export" && envP.app === "panier-temoin" && envP.appVersion === "passeur", "Panier Témoin : export au format commun dans le lien");
const clesP = envP ? envP.data.cles : {};
ok(JSON.parse(clesP.preferences || "{}").couleur === "rose" && clesP["projet-claude"] && clesP["synchro-file"], "Panier Témoin : réglages, projet Claude et changements en attente transmis");
ok(clesP.recettes && clesP.recettes.includes("r-attente") && !clesP.recettes.includes("r-base"), "Panier Témoin : seules les recettes en attente partent");
ok(!JSON.stringify(clesP).includes("2099999999993") && !JSON.stringify(clesP).includes("jeton-factice"), "Panier Témoin : ni carte Cumulus ni session dans le lien");
ok(journee.url() === ANCIENNE + "/minuterie/", "fenêtre de l'app voisine laissée en place");

let etat = await etatAncien(contexte);
ok(!etat.cles.some((c) => c.startsWith("panier-temoin:")), "Panier Témoin : données de l'app effacées de l'ancienne adresse");
ok(!etat.cles.some((c) => c.startsWith(`sb-${REF}-`)), "Panier Témoin : session Supabase effacée");
ok(etat.cles.includes("journee-timers-v1") && etat.cles.includes("guitar:reglages"), "données des apps voisines intactes");
ok(!etat.scopes.includes("/panier-temoin/") && etat.scopes.includes("/minuterie/"), "Panier Témoin : service worker désinscrit, celui de la voisine en place");
ok(!etat.caches.some((c) => c.includes("/panier-temoin/")) && etat.caches.includes("ma-journee-0123456789ab") && etat.caches.includes("guitar-precache"),
  "Panier Témoin : caches de l'app effacés, ceux des voisines intacts");

// 3. Ma journée vérifie à son tour la mise à jour de son service worker.
await journee.evaluate(() => navigator.serviceWorker.getRegistration().then((r) => r.update())).catch(() => {});
ok(await attendreAdresse(journee, DESTINATION["/minuterie/"]), "Ma journée : fenêtre rechargée puis renvoyée vers la nouvelle adresse");
const envJ = enveloppe(journee.url());
ok(envJ && envJ.app === "ma-journee" && envJ.schemaVersion === 2 && envJ.data.state.items.map((x) => x.name).join() === "Piano,Courrier",
  "Ma journée : activités transmises au format commun");
etat = await etatAncien(contexte);
ok(!etat.cles.some((c) => c.startsWith("journee-timers-v1")), "Ma journée : données et copie d'avant migration effacées");
ok(etat.cles.join() === "guitar:reglages", "seules restent les données de l'app voisine");
ok(etat.scopes.length === 0 && !etat.caches.some((c) => c.startsWith("ma-journee-")) && etat.caches.includes("guitar-precache"),
  "Ma journée : service worker désinscrit, caches de l'app effacés, cache voisin intact");

// 4. Lien de Claude à l'ancienne adresse : il suit tel quel ; session et carte effacées, réglages gardés.
const contexte2 = await navigateur.newContext({ locale: "fr-CH" });
surveiller(contexte2);
const prep = await contexte2.newPage();
await prep.goto(ANCIENNE + "/passeurs.json");
await prep.evaluate((ref) => {
  localStorage.setItem("panier-temoin:preferences", '{"couleur":"vert"}');
  localStorage.setItem("panier-temoin:carte-cumulus", '{"numero":"2099999999993"}');
  localStorage.setItem(`sb-${ref}-auth-token`, '{"access_token":"jeton-factice"}');
}, REF);
const lien = "#/courses/" + encodeURIComponent(JSON.stringify({ r: "Soupe test", p: 2, i: [["Légumes", "2 carottes"]] }));
const claude = await contexte2.newPage();
await claude.goto(ANCIENNE + "/panier-temoin/" + lien).catch(() => {});
ok(await attendreAdresse(claude, DESTINATION["/panier-temoin/"]) && new URL(claude.url()).hash === lien, "lien de recette : suivi tel quel vers la nouvelle adresse");
etat = await etatAncien(contexte2);
ok(etat.cles.join() === "panier-temoin:preferences", "lien de recette : session et carte effacées, réglages gardés pour un prochain passage");

// 4 bis. Pratique Guitare : partitions dans IndexedDB, sauvegarde .zip enregistrée depuis la page.
const BASE_GUITARE = "pratique-guitare";
const guitare = await navigateur.newContext({ locale: "fr-CH", acceptDownloads: true });
surveiller(guitare);
const g = await guitare.newPage();
await g.goto(ANCIENNE + "/guitar/");
await g.evaluate(async (nom) => {
  const db = await new Promise((ok, ko) => {
    const r = indexedDB.open(nom, 2);
    r.onupgradeneeded = () => { r.result.createObjectStore("entries", { keyPath: "id" }); r.result.createObjectStore("files"); };
    r.onsuccess = () => ok(r.result);
    r.onerror = () => ko(r.error);
  });
  const reglages = { trackIndex: 0, speed: 0.75, loop: true, wholeBars: true, selection: null };
  const tx = db.transaction(["entries", "files"], "readwrite");
  const fiches = tx.objectStore("entries");
  const fichiers = tx.objectStore("files");
  fiches.put({ id: "g-1", fileName: "exercice.gp5", title: "Exercice", artist: "", format: "gp3-5", size: 4, addedAt: 1, openedAt: 3, settings: reglages,
    media: { kind: "audio", name: "prise.m4a", type: "audio/mp4", size: 3 } });
  fichiers.put(new Uint8Array([1, 2, 3, 4]).buffer, "g-1");
  fichiers.put(new Uint8Array([9, 8, 7]).buffer, "g-1:media");
  const xml = new TextEncoder().encode("<score-partwise>" + "<measure/>".repeat(400) + "</score-partwise>");
  fiches.put({ id: "g-2", fileName: "etude.pdf", title: "Étude", artist: "", format: "musicxml", origin: "pdf", size: xml.length, addedAt: 2, openedAt: 2, settings: reglages });
  fichiers.put(xml.buffer, "g-2");
  fiches.put({ id: "g-3", fileName: "perdue.gp5", title: "Sans fichier", artist: "", format: "gp3-5", size: 9, addedAt: 1, openedAt: 1, settings: reglages });
  await new Promise((ok) => { tx.oncomplete = ok; });
  db.close();
  localStorage.setItem("pg.a4", "442");
  localStorage.setItem("pg.theme", '"light"');
  localStorage.setItem("pg.reprise", '{"g-1":{"tick":0,"bar":3,"at":1}}');
  localStorage.setItem("pg.youtubeKey", "cle-youtube-factice");
  localStorage.setItem("journee-timers-v1", '{"voisine":true}');   // app voisine de l'origine
}, BASE_GUITARE);
await g.evaluate(() => navigator.serviceWorker.ready);
await g.reload();
await g.waitForFunction(() => !!navigator.serviceWorker.controller);
await g.evaluate(() => caches.open("ma-journee-voisine").then((c) => c.put("/minuterie/x", new Response("x"))));

enPasseur.add("/guitar/");
await g.evaluate(() => navigator.serviceWorker.getRegistration().then((r) => r.update())).catch(() => {});
const finAttente = Date.now() + 15000;
while (Date.now() < finAttente && !(await g.locator("#etapes").isVisible().catch(() => false))) await g.waitForTimeout(100);
ok(await g.locator("#etapes").isVisible(), "Pratique Guitare : fenêtre rechargée sur le passeur, étapes affichées");
ok(g.url() === ANCIENNE + "/guitar/", "Pratique Guitare avec des partitions : pas de redirection");
ok((await g.textContent("#etat")).includes("2\u00a0partitions sont encore sur cet appareil"), "Pratique Guitare : les 2 partitions qui ont un fichier sont comptées");
ok((await g.getAttribute("#ouvrir", "href")) === DESTINATION["/guitar/"] + "#/demenagement", "Pratique Guitare : lien vers Réglages › Sauvegarde de la nouvelle adresse");
ok(await g.locator("#etape-effacer").isHidden(), "Pratique Guitare : pas d'effacement proposé avant la sauvegarde");
const lireBase = (p) => p.evaluate(async (nom) => (await indexedDB.databases()).some((b) => b.name === nom), BASE_GUITARE);
etat = await etatAncien(guitare);
ok(!etat.scopes.includes("/guitar/") && !etat.caches.some((c) => c.includes("/guitar/")) && etat.caches.includes("ma-journee-voisine"),
  "Pratique Guitare : service worker désinscrit, caches de l'app effacés, cache voisin intact");
ok(!etat.cles.includes("pg.youtubeKey"), "Pratique Guitare : clé YouTube effacée dès le passage");
ok(etat.cles.includes("pg.a4") && etat.cles.includes("pg.reprise") && (await lireBase(g)), "Pratique Guitare : partitions et réglages gardés tant que l'import n'est pas confirmé");

const telechargement = g.waitForEvent("download");
await g.click("#enregistrer");
const archive = await telechargement;
const nomArchive = archive.suggestedFilename();
ok(/^pratique-guitare-export-\d{4}-\d{2}-\d{2}\.zip$/.test(nomArchive), `Pratique Guitare : nom de la sauvegarde (${nomArchive})`);
const contenu = lireZip(await readFile(await archive.path()));
const exp = JSON.parse(contenu.get("export.json")?.toString("utf8") || "{}");
ok(exp.format === "ecosysteme.export" && exp.app === "pratique-guitare" && exp.appVersion === "passeur" && exp.schemaVersion === 2 && exp.formatVersion === 1,
  "Pratique Guitare : export.json au format commun (version de la base)");
ok((exp.data?.partitions || []).map((f) => f.id).sort().join() === "g-1,g-2", "Pratique Guitare : seules les partitions qui ont un fichier partent");
ok(exp.data?.partitions?.find((f) => f.id === "g-1")?.settings?.speed === 0.75, "Pratique Guitare : réglages de lecture des fiches transmis");
ok(JSON.stringify(exp.data?.preferences) === JSON.stringify({ theme: "light", a4: 442 }), "Pratique Guitare : réglages exportés, ni reprise ni clé YouTube");
ok(contenu.get("fichiers/g-1")?.equals(Buffer.from([1, 2, 3, 4])) && contenu.get("fichiers/g-1.media")?.equals(Buffer.from([9, 8, 7]))
  && contenu.get("fichiers/g-2")?.toString("utf8").startsWith("<score-partwise>") && !contenu.has("fichiers/g-3"),
  "Pratique Guitare : fichiers et enregistrement relus à l'identique");
ok(!JSON.stringify([...contenu.values()].map((b) => b.toString("latin1"))).includes("cle-youtube-factice"), "Pratique Guitare : aucune clé dans l'archive");
ok(await g.locator("#etape-effacer").isVisible(), "Pratique Guitare : effacement proposé après la sauvegarde");

await g.click("#effacer");
await g.waitForFunction(() => document.getElementById("efface").textContent.includes("effacés"));
etat = await etatAncien(guitare);
ok(!(await lireBase(g)) && !etat.cles.some((c) => c.startsWith("pg.")), "Pratique Guitare : après confirmation, bibliothèque et clés « pg. » effacées");
ok(etat.cles.join() === "journee-timers-v1", "Pratique Guitare : données de l'app voisine intactes");
await g.goto(ANCIENNE + "/guitar/").catch(() => {});
ok(await attendreAdresse(g, DESTINATION["/guitar/"]) && new URL(g.url()).hash === "", "Pratique Guitare, de retour sans données : redirection simple");

// Réglages seuls : ils partent dans le lien, puis sont effacés ; le fragment d'un écran suit sinon.
const reglagesSeuls = await navigateur.newContext();
surveiller(reglagesSeuls);
const r1 = await reglagesSeuls.newPage();
await r1.goto(ANCIENNE + "/passeurs.json");
await r1.evaluate(() => { localStorage.setItem("pg.bpm", "96"); localStorage.setItem("pg.youtubeKey", "cle-youtube-factice"); localStorage.setItem("pg.reprise", "{}"); });
await r1.goto(ANCIENNE + "/guitar/#/metronome").catch(() => {});
ok(await attendreAdresse(r1, DESTINATION["/guitar/"] + "#/demenagement/"), "Pratique Guitare, réglages seuls : renvoyés dans le lien");
const envG = enveloppe(r1.url());
ok(envG && envG.app === "pratique-guitare" && envG.schemaVersion === 2 && JSON.stringify(envG.data) === JSON.stringify({ partitions: [], preferences: { bpm: 96 } }),
  "Pratique Guitare, réglages seuls : export au format commun, sans clé ni reprise");
etat = await etatAncien(reglagesSeuls);
ok(!etat.cles.some((c) => c.startsWith("pg.")) && !(await lireBase(r1)), "Pratique Guitare, réglages seuls : clés effacées, aucune base créée");
const r2 = await reglagesSeuls.newPage();
await r2.goto(ANCIENNE + "/guitar/#/partitions/g-1").catch(() => {});
ok(await attendreAdresse(r2, DESTINATION["/guitar/"]) && new URL(r2.url()).hash === "#/partitions/g-1", "Pratique Guitare sans données : le lien d'un écran suit tel quel");

// Bibliothèque illisible : ni redirection ni effacement (sauf la clé YouTube), message affiché.
const illisible = await navigateur.newContext();
surveiller(illisible);
const r3 = await illisible.newPage();
await r3.goto(ANCIENNE + "/passeurs.json");
await r3.evaluate(() => { localStorage.setItem("pg.a4", "440"); localStorage.setItem("pg.youtubeKey", "cle-youtube-factice"); });
await r3.addInitScript(() => {
  IDBFactory.prototype.databases = async () => [{ name: "pratique-guitare", version: 2 }];
  IDBFactory.prototype.open = function () { throw new DOMException("refusé", "UnknownError"); };
});
await r3.goto(ANCIENNE + "/guitar/");
await r3.waitForFunction(() => document.getElementById("etat").textContent.includes("n'ont pas pu être lues"));
ok(r3.url() === ANCIENNE + "/guitar/", "Pratique Guitare, bibliothèque illisible : pas de redirection");
ok((await r3.evaluate(() => [localStorage.getItem("pg.a4"), localStorage.getItem("pg.youtubeKey")]).then((v) => v.join())) === "440,",
  "Pratique Guitare, bibliothèque illisible : réglages gardés, clé YouTube effacée");

// 5. Sans données : simple redirection, sans lien de déménagement.
const vierge = await navigateur.newContext();
surveiller(vierge);
for (const chemin of Object.keys(liste)) {
  const p = await vierge.newPage();
  await p.goto(ANCIENNE + chemin).catch(() => {});
  ok(await attendreAdresse(p, DESTINATION[chemin]) && new URL(p.url()).hash === "", `${chemin} sans données : redirection simple`);
}
const temoinBase = await vierge.newPage();
await temoinBase.goto(ANCIENNE + "/passeurs.json");
ok(!(await temoinBase.evaluate(async () => (await indexedDB.databases()).length)), "sans données : aucune base IndexedDB créée à l'ancienne adresse");
// Ancienne adresse sans la barre oblique finale : redirigée comme par GitHub Pages, puis passée.
const sansBarre = await vierge.newPage();
await sansBarre.goto(ANCIENNE + "/minuterie").catch(() => {});
ok(await attendreAdresse(sansBarre, DESTINATION["/minuterie/"]), "/minuterie sans barre oblique : renvoyée aussi");

// 6. Ma journée, données illisibles : ni transfert ni effacement, message affiché.
const casse = await navigateur.newContext();
surveiller(casse);
const p6 = await casse.newPage();
await p6.goto(ANCIENNE + "/passeurs.json");
await p6.evaluate(() => localStorage.setItem("journee-timers-v1", "{illisible"));
await p6.goto(ANCIENNE + "/minuterie/");
await p6.waitForTimeout(800);
ok(p6.url() === ANCIENNE + "/minuterie/" && (await p6.textContent("#etat")).includes("n'ont pas pu être lues"), "Ma journée, données illisibles : message affiché, pas de redirection");
ok((await p6.evaluate(() => localStorage.getItem("journee-timers-v1"))) === "{illisible", "Ma journée, données illisibles : rien d'effacé");

ok(erreurs.length === 0, "aucune erreur de page ni violation de CSP" + (erreurs.length ? ` : ${erreurs.join(" | ")}` : ""));
await navigateur.close();
ancien.close(); neuf.close();
console.log(echecs ? `\n${echecs} échec(s)` : "\nPasseurs vérifiés.");
process.exit(echecs ? 1 : 0);
