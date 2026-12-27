// Service worker d'autodestruction de l'ancienne adresse (ECOSYSTEME.md §7.4).
// Il remplace celui de l'app installée (Workbox) : à la prochaine vérification de mise à jour du
// navigateur, il s'active aussitôt, efface les caches de Pratique Guitare (et seulement eux :
// l'origine django184.github.io est partagée avec d'autres passeurs), se désinscrit et recharge les
// fenêtres ouvertes, qui tombent alors sur le passeur. Les partitions (IndexedDB) ne sont pas
// touchées ici : le passeur les propose en sauvegarde avant tout effacement.
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => {
  e.waitUntil((async () => {
    const cles = await caches.keys();
    await Promise.all(cles.filter((c) => c.includes("/guitar/")).map((c) => caches.delete(c)));
    await self.registration.unregister();
    const fenetres = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    await Promise.all(fenetres.map((f) => f.navigate(f.url).catch(() => undefined)));
  })());
});
