// Passeur de l'ancienne adresse (https://django184.github.io/guitar/) — ECOSYSTEME.md §7.4.
// Pratique Guitare garde ses partitions dans IndexedDB : des fichiers, parfois lourds, qui ne
// tiennent pas dans un lien. Le passeur écrit donc la sauvegarde de l'app, au format de
// Réglages › Sauvegarde (archive .zip : export.json dans l'enveloppe commune et dossier fichiers/,
// relue par src/scores/backup.ts du dépôt guitar), que l'on importe à la nouvelle adresse, ouverte
// sur « #/demenagement » (Réglages › Sauvegarde). Sans partition, les réglages partent dans le lien
// (« #/demenagement/<export> ») et la nouvelle adresse demande confirmation avant d'écrire.
//
// Effacement (version 2 des passeurs, décision de l'utilisateur du 2026-11-04) :
//   - à chaque passage : la clé YouTube (pg.youtubeKey), secret jamais exporté ;
//   - réglages seuls : effacés dès qu'ils sont partis dans le lien ;
//   - partitions : effacées seulement sur demande, après l'enregistrement de la sauvegarde (bouton
//     « J'ai importé la sauvegarde »), avec les autres clés « pg. » : rien ne prouve ici que
//     l'import a eu lieu.
// Rien d'autre n'est touché : l'origine django184.github.io est partagée avec d'autres passeurs.
// Bibliothèque illisible : ni transfert ni effacement, un message s'affiche.
(function () {
  const BASE = "pratique-guitare";
  const PREFIXE = "pg.";
  const SECRET = PREFIXE + "youtubeKey";
  // Réglages exportés par l'app (EXPORTED_PREFS de src/scores/backup.ts), sans le préfixe.
  const REGLAGES = ["theme", "a4", "bpm", "meter", "tuning", "rhythmProxy"];
  const ECRANS = /^#\/(accordeur|metronome|partitions)(\/|$)/;
  const ID = /^[A-Za-z0-9-]{1,80}$/;                  // isEntryId de l'app
  const DEJA_COMPRESSES = new Set(["gpx", "gp7", "mxl"]);
  const NB = "\u00a0";
  const cible = document.querySelector('meta[name="cible"]').content;
  const $ = (id) => document.getElementById(id);
  const etat = $("etat");
  $("lien").href = cible;
  $("ouvrir").href = cible + "#/demenagement";

  const requete = (req) => new Promise((ok, ko) => { req.onsuccess = () => ok(req.result); req.onerror = () => ko(req.error); });
  const pluriel = (n, un, plusieurs) => n + NB + (n > 1 ? plusieurs : un);

  function base64url(texte) {
    const octets = new TextEncoder().encode(texte);
    let bin = "";
    for (let i = 0; i < octets.length; i += 0x8000) bin += String.fromCharCode.apply(null, octets.subarray(i, i + 0x8000));
    return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  }

  // Base de l'app si elle existe, sans jamais la créer : ouverte sans version, une base absente
  // serait créée vide ; la création est donc annulée (une base créée puis annulée est supprimée).
  async function ouvrir() {
    if (typeof indexedDB === "undefined") return null;
    if (typeof indexedDB.databases === "function") {
      const bases = await indexedDB.databases();
      if (!bases.some((b) => b.name === BASE)) return null;
    }
    return new Promise((ok, ko) => {
      const req = indexedDB.open(BASE);
      req.onupgradeneeded = (e) => { if (e.oldVersion === 0) req.transaction.abort(); };
      req.onsuccess = () => { req.result.onversionchange = () => req.result.close(); ok(req.result); };
      req.onerror = (e) => {
        if (req.error && req.error.name === "AbortError") { e.preventDefault(); ok(null); } else ko(req.error);
      };
    });
  }

  // Partitions dont le fichier est là (une fiche sans fichier n'a rien à restaurer, comme dans l'app).
  async function inventaire(db) {
    if (!db || !db.objectStoreNames.contains("entries") || !db.objectStoreNames.contains("files")) return [];
    const tx = db.transaction(["entries", "files"], "readonly");
    const [fiches, cles] = await Promise.all([
      requete(tx.objectStore("entries").getAll()),
      requete(tx.objectStore("files").getAllKeys()),
    ]);
    const presentes = new Set(cles.map(String));
    return fiches.filter((f) => f && ID.test(f.id) && presentes.has(f.id));
  }

  async function octets(valeur) {
    if (valeur instanceof ArrayBuffer) return new Uint8Array(valeur);
    if (ArrayBuffer.isView(valeur)) return new Uint8Array(valeur.buffer, valeur.byteOffset, valeur.byteLength);
    if (valeur instanceof Blob) return new Uint8Array(await valeur.arrayBuffer());
    return null;
  }

  // Fichiers lus au moment de l'enregistrement seulement : rien de lourd n'est gardé en mémoire avant.
  async function contenus(db, fiches) {
    const magasin = db.transaction("files", "readonly").objectStore("files");
    const lus = await Promise.all(fiches.map((f) => Promise.all([requete(magasin.get(f.id)), requete(magasin.get(f.id + ":media"))])));
    const sortie = [];
    for (let i = 0; i < fiches.length; i++) {
      const fichier = await octets(lus[i][0]);
      if (!fichier) continue;
      sortie.push({ fiche: fiches[i], fichier, media: await octets(lus[i][1]) });
    }
    return sortie;
  }

  function reglages() {
    const sortie = {};
    for (const cle of REGLAGES) {
      try {
        const brut = localStorage.getItem(PREFIXE + cle);
        if (brut !== null) sortie[cle] = JSON.parse(brut);
      } catch (e) { /* valeur illisible ou stockage indisponible : non transmise */ }
    }
    return sortie;
  }

  function enveloppe(version, partitions, preferences) {
    return {
      format: "ecosysteme.export",
      formatVersion: 1,
      app: BASE,
      appVersion: "passeur",
      schemaVersion: version >= 1 ? version : 2,
      exportedAt: new Date().toISOString(),
      data: { partitions: partitions, preferences: preferences },
    };
  }

  // --- Archive ZIP (même écriture que src/shell/zip.ts de l'app ; pas de ZIP64) ---
  let table = null;
  function crc32(d) {
    if (!table) {
      table = new Uint32Array(256);
      for (let n = 0; n < 256; n++) {
        let c = n;
        for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
        table[n] = c >>> 0;
      }
    }
    let crc = 0xffffffff;
    for (let i = 0; i < d.length; i++) crc = table[(crc ^ d[i]) & 0xff] ^ (crc >>> 8);
    return (crc ^ 0xffffffff) >>> 0;
  }
  async function deflate(d) {
    if (typeof CompressionStream === "undefined") return null;
    try {
      const flux = new Blob([d]).stream().pipeThrough(new CompressionStream("deflate-raw"));
      return new Uint8Array(await new Response(flux).arrayBuffer());
    } catch (e) { return null; }
  }
  async function zip(fichiers) {
    const encodeur = new TextEncoder();
    const parties = [];
    const central = [];
    let decalage = 0;
    for (const f of fichiers) {
      const nom = encodeur.encode(f.nom);
      const compresse = f.stocke ? null : await deflate(f.data);
      const methode = compresse ? 8 : 0;
      const corps = compresse || f.data;
      const crc = crc32(f.data);
      const local = new Uint8Array(30 + nom.length);
      const l = new DataView(local.buffer);
      l.setUint32(0, 0x04034b50, true); l.setUint16(4, 20, true); l.setUint16(6, 0x0800, true);
      l.setUint16(8, methode, true); l.setUint16(12, 0x21, true);   // 1980-01-01 : la date est dans export.json
      l.setUint32(14, crc, true); l.setUint32(18, corps.length, true); l.setUint32(22, f.data.length, true);
      l.setUint16(26, nom.length, true); local.set(nom, 30);
      const entree = new Uint8Array(46 + nom.length);
      const c = new DataView(entree.buffer);
      c.setUint32(0, 0x02014b50, true); c.setUint16(4, 20, true); c.setUint16(6, 20, true); c.setUint16(8, 0x0800, true);
      c.setUint16(10, methode, true); c.setUint16(14, 0x21, true); c.setUint32(16, crc, true);
      c.setUint32(20, corps.length, true); c.setUint32(24, f.data.length, true); c.setUint16(28, nom.length, true);
      c.setUint32(42, decalage, true); entree.set(nom, 46);
      parties.push(local, corps);
      central.push(entree);
      decalage += local.length + corps.length;
    }
    const taille = central.reduce((s, e) => s + e.length, 0);
    const fin = new Uint8Array(22);
    const e = new DataView(fin.buffer);
    e.setUint32(0, 0x06054b50, true); e.setUint16(8, fichiers.length, true); e.setUint16(10, fichiers.length, true);
    e.setUint32(12, taille, true); e.setUint32(16, decalage, true);
    return new Blob([...parties, ...central, fin], { type: "application/zip" });
  }

  async function archive(version, lus, preferences) {
    const fichiers = [];
    for (const x of lus) {
      fichiers.push({ nom: "fichiers/" + x.fiche.id, data: x.fichier, stocke: !x.fiche.origin && DEJA_COMPRESSES.has(x.fiche.format) });
      if (x.media) fichiers.push({ nom: "fichiers/" + x.fiche.id + ".media", data: x.media, stocke: true });
    }
    const json = new TextEncoder().encode(JSON.stringify(enveloppe(version, lus.map((x) => x.fiche), preferences), null, 1));
    return zip([{ nom: "export.json", data: json }, ...fichiers]);
  }

  const deux = (n) => String(n).padStart(2, "0");
  const nomFichier = (d) => `${BASE}-export-${d.getFullYear()}-${deux(d.getMonth() + 1)}-${deux(d.getDate())}.zip`;

  function telecharger(blob, nom) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = nom;
    a.hidden = true;
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  }

  function effacerCles(toutes) {
    try {
      for (const cle of Object.keys(localStorage)) {
        if (cle === SECRET || (toutes && cle.startsWith(PREFIXE))) localStorage.removeItem(cle);
      }
    } catch (e) { /* stockage inaccessible : rien à effacer */ }
  }
  function effacerBase(siBloque) {
    return new Promise((ok, ko) => {
      const req = indexedDB.deleteDatabase(BASE);
      req.onsuccess = () => ok();
      req.onerror = () => ko(req.error);
      req.onblocked = () => siBloque && siBloque();
    });
  }

  (async () => {
    effacerCles(false);   // la clé YouTube, à chaque passage
    let db = null;
    let fiches;
    try {
      db = await ouvrir();
      fiches = await inventaire(db);
    } catch (e) {
      etat.textContent = `Vos partitions n'ont pas pu être lues ici${NB}: rien n'a été effacé. Ouvrez la nouvelle adresse, ou réessayez plus tard.`;
      return;
    }
    const version = db ? db.version : 0;
    const preferences = reglages();

    if (!fiches.length) {
      // Rien de lourd : les réglages partent dans le lien, puis tout ce qui reste de l'app est effacé d'ici.
      let adresse = cible + (ECRANS.test(location.hash) ? location.hash : "");
      if (Object.keys(preferences).length) adresse = cible + "#/demenagement/" + base64url(JSON.stringify(enveloppe(version, [], preferences)));
      if (db) db.close();
      effacerCles(true);
      if (version) await effacerBase().catch(() => undefined);
      $("lien").href = adresse;
      location.replace(adresse);
      return;
    }
    db.close();

    const n = fiches.length;
    etat.textContent = `${pluriel(n, "partition est", "partitions sont")} encore sur cet appareil, à l'ancienne adresse. ` +
      `${n > 1 ? "Elles ne tiennent" : "Elle ne tient"} pas dans un lien${NB}: enregistrez la sauvegarde, puis importez-la à la nouvelle adresse.`;
    $("etapes").hidden = false;
    $("sans-donnees").hidden = true;

    const enregistrer = $("enregistrer");
    const effacer = $("effacer");
    enregistrer.addEventListener("click", async () => {
      enregistrer.disabled = true;
      $("fichier").textContent = "Préparation de la sauvegarde…";
      try {
        const base = await ouvrir();
        if (!base) throw new Error("base absente");
        const lus = await contenus(base, await inventaire(base));
        base.close();
        const nom = nomFichier(new Date());
        telecharger(await archive(version, lus, preferences), nom);
        $("fichier").textContent = `${pluriel(lus.length, "partition", "partitions")} et vos réglages dans «${NB}${nom}${NB}».`;
        $("etape-effacer").hidden = false;
      } catch (e) {
        $("fichier").textContent = `La sauvegarde n'a pas pu être écrite${NB}: rien n'a été effacé. Réessayez.`;
      } finally {
        enregistrer.disabled = false;
      }
    });
    effacer.addEventListener("click", async () => {
      effacer.disabled = true;
      enregistrer.disabled = true;
      try {
        await effacerBase(() => { $("efface").textContent = "Fermez l'ancienne app si elle est ouverte ailleurs…"; });
        effacerCles(true);
        $("efface").textContent = "Partitions et réglages effacés de l'ancienne adresse. Vous pouvez supprimer l'ancienne icône.";
      } catch (e) {
        effacer.disabled = false;
        enregistrer.disabled = false;
        $("efface").textContent = `L'effacement a échoué${NB}: vos partitions sont toujours ici. Réessayez.`;
      }
    });
  })();
})();
