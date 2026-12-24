// Eaji — permet d'installer l'application sur le téléphone.
// Les pages sont toujours chargées depuis Internet en priorité (pour avoir la dernière version) ;
// la copie gardée sur le téléphone ne sert que si la connexion est coupée.
// Les échanges avec le serveur (API) ne sont pas mis en cache ici (l'application garde elle-même le fil et les messages).
// Les images déjà vues (photos des publications, photos de profil) sont gardées pour le mode hors connexion.
const CACHE_NAME = 'eaji-v76';
const IMG_CACHE = 'eaji-images';
const IMG_MAX = 160; // images gardées au maximum (les plus anciennes sont retirées)
const SHELL = ['./', './index.html', './manifest.json', './icon-192.png', './icon-512.png'];

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE_NAME).then((cache) => cache.addAll(SHELL)).catch(() => {}));
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE_NAME && k !== IMG_CACHE).map((k) => caches.delete(k)))));
  self.clients.claim();
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  const url = new URL(req.url);
  if (url.pathname.startsWith('/_partage/')) return; // fichier donné par l'application Android : jamais gardé ici
  // « Partager » vers Eaji depuis une autre application (galerie, TikTok…) : le fichier ou le lien est gardé,
  // puis Eaji s'ouvre sur « Publier ».
  if (req.method === 'POST' && url.origin === self.location.origin && url.pathname.endsWith('/share-target')) {
    event.respondWith((async () => {
      try {
        const form = await req.formData();
        const cache = await caches.open('eaji-share');
        for (const k of await cache.keys()) await cache.delete(k);
        const file = form.get('media');
        const text = [form.get('title'), form.get('text'), form.get('url')].filter(Boolean).join(' ').slice(0, 2000);
        if (file && file.size) await cache.put('./shared-file', new Response(file, { headers: { 'Content-Type': file.type || 'application/octet-stream', 'X-Name': encodeURIComponent(file.name || 'fichier') } }));
        await cache.put('./shared-text', new Response(text));
      } catch (e) { /* rien de lisible : Eaji s'ouvre quand même */ }
      return Response.redirect('./index.html?shared=1', 303);
    })());
    return;
  }
  // Images d'autres adresses (stockage des photos) : la copie déjà gardée sur le téléphone d'abord (moins de mégas), sinon Internet.
  // Une image du stockage ne change jamais (une nouvelle photo a une nouvelle adresse) ; seule la fin du lien (?…) change
  // avec le temps : la copie est retrouvée sans en tenir compte.
  if (req.method === 'GET' && url.origin !== self.location.origin && req.destination === 'image' && /^https:/.test(url.protocol)) {
    event.respondWith((async () => {
      const cache = await caches.open(IMG_CACHE).catch(() => null);
      const kept = cache ? await cache.match(req, { ignoreSearch: true }).catch(() => null) : null;
      const stored = /\/[0-9a-f-]{36}\/[0-9a-f-]{36}(\.\w+)?$/i.test(url.pathname);
      if (stored && kept && kept.type !== 'opaque') return kept; // image complète, déjà vérifiée quand elle a été gardée
      let res = stored ? await fetch(req.url, { mode: 'cors', credentials: 'omit' }).then((r) => (r.ok ? r : null)).catch(() => null) : null;
      if (!res) res = await fetch(req).catch(() => null);
      if (!res) return kept || Response.error();
      if (cache) {
        const copy = res.clone();
        event.waitUntil((async () => {
          for (const old of await cache.keys(req, { ignoreSearch: true })) await cache.delete(old);
          await cache.put(req, copy);
          const keys = await cache.keys();
          for (let i = 0; i < keys.length - IMG_MAX; i++) await cache.delete(keys[i]);
        })().catch(() => {}));
      }
      return res;
    })());
    return;
  }
  if (req.method !== 'GET' || url.origin !== self.location.origin) return; // API, fichiers, appels : jamais en cache
  // Les pages et fichiers de l'application sont toujours revérifiés auprès du site (jamais une vieille copie).
  event.respondWith(
    fetch(req, { cache: 'no-cache' })
      .then((res) => {
        const copy = res.clone();
        caches.open(CACHE_NAME).then((cache) => cache.put(req, copy)).catch(() => {});
        return res;
      })
      .catch(() => caches.match(req).then((r) => r || caches.match('./index.html')))
  );
});

// ==== Notifications sur l'appareil (écran verrouillé, application fermée) ====
self.addEventListener('push', (event) => {
  let d = {};
  try { d = event.data ? event.data.json() : {}; } catch (e) { d = { body: event.data ? event.data.text() : '' }; }
  const call = d.kind === 'appel';
  event.waitUntil((async () => {
    // Eaji est ouvert et affiché à l'écran : l'application prévient elle-même (sonnerie, compteur).
    const wins = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const shown = wins.find((w) => w.visibilityState === 'visible' && w.focused);
    // La notification de test s'affiche toujours dans la barre du téléphone, même Eaji ouvert.
    if (shown && d.tag !== 'test') { shown.postMessage({ type: 'eaji-push', ...d }); return; }
    if (d.kind === 'appel_fin') return callMissed(d);
    if (call) return ringCall(d);
    await self.registration.showNotification(d.title || 'Eaji', {
      body: d.body || '',
      icon: String(d.link || '').startsWith('admin:') ? 'icon-admin-192.png' : 'icon-192.png',
      badge: 'icon-192.png',
      tag: d.tag || d.kind || 'eaji',
      renotify: true,                       // re-sonne même si une notification du même fil est déjà là
      requireInteraction: call,             // un appel reste affiché jusqu'à ce qu'on le touche
      vibrate: call ? [600, 300, 600, 300, 600, 300, 600] : [200, 100, 200],
      timestamp: d.at || Date.now(),
      data: { link: d.link || '' },
      actions: call ? [{ action: 'open', title: 'Répondre' }, { action: 'close', title: 'Ignorer' }] : [],
    });
    await updateIconBadge();
  })());
});

// Nombre affiché sur l'icône d'Eaji (comme Facebook) : nombre de notifications en attente.
// Sur Android, le lanceur compte lui-même les notifications ; setAppBadge sert sur les appareils qui le permettent.
async function updateIconBadge() {
  try {
    const n = (await self.registration.getNotifications()).length;
    if (self.navigator && self.navigator.setAppBadge) { if (n) await self.navigator.setAppBadge(n); else await self.navigator.clearAppBadge(); }
  } catch (e) { /* appareil sans nombre sur l'icône */ }
}
self.addEventListener('notificationclose', (event) => { event.waitUntil(updateIconBadge()); });

// ==== Appel entrant, application fermée : la notification sonne et vibre plusieurs fois, comme une sonnerie ====
// Elle s'arrête dès qu'on la touche (Répondre / Ignorer), dès qu'Eaji s'ouvre, quand l'appelant raccroche,
// ou au bout de 45 secondes (elle devient alors « Appel manqué »).
const RING_EVERY = 3500, RING_FOR = 45000;
const ENDED_CALLS = new Set();
function callOptions(d, again) {
  return {
    body: d.body || '', icon: 'icon-192.png', badge: 'icon-192.png', tag: d.tag || 'appel',
    renotify: true, requireInteraction: true, silent: false,
    vibrate: [800, 400, 800, 400, 800, 400, 800],
    timestamp: d.at || Date.now(), data: { link: d.link || '', ringing: true, again: !!again },
    actions: [{ action: 'open', title: 'Répondre' }, { action: 'close', title: 'Ignorer' }],
  };
}
async function ringCall(d) {
  const tag = d.tag || 'appel', start = Date.now();
  await self.registration.showNotification(d.title || '📞 Appel entrant', callOptions(d));
  while (Date.now() - start < RING_FOR) {
    await new Promise((r) => setTimeout(r, RING_EVERY));
    if (ENDED_CALLS.has(tag)) return;
    // touchée ou balayée : on arrête
    const still = (await self.registration.getNotifications({ tag })).find((n) => n.data && n.data.ringing);
    if (!still) return;
    // Eaji vient d'être ouvert à l'écran : l'application prend le relais
    const wins = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    if (wins.some((w) => w.visibilityState === 'visible')) { still.close(); return; }
    await self.registration.showNotification(d.title || '📞 Appel entrant', callOptions(d, true));
  }
  if (!ENDED_CALLS.has(tag)) await callMissed({ ...d, title: '📞 Appel manqué', body: (d.body || '').replace(/ t'appelle sur Eaji\. Touche pour répondre\./, ' a essayé de t\'appeler.') });
}
async function callMissed(d) {
  const tag = d.tag || 'appel';
  ENDED_CALLS.add(tag); setTimeout(() => ENDED_CALLS.delete(tag), 120000);
  await self.registration.showNotification(d.title || '📞 Appel manqué', {
    body: d.body || '', icon: 'icon-192.png', badge: 'icon-192.png', tag, renotify: false, silent: true,
    timestamp: Date.now(), data: { link: d.link || '' },
  });
}

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  if (event.action === 'close') return;
  const link = (event.notification.data && event.notification.data.link) || '';
  event.waitUntil((async () => {
    const wins = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    // Alerte de l'application Eaji Admin : on ouvre le tableau de bord sur le bon onglet.
    if (link.startsWith('admin:')) {
      const adm = wins.find((w) => w.url.includes('admin-dashboard'));
      if (adm) { await adm.focus(); adm.postMessage({ type: 'eaji-open', link }); return; }
      await self.clients.openWindow(new URL('./admin-dashboard.html?tab=' + encodeURIComponent(link.slice(6)), self.registration.scope).href);
      return;
    }
    const app = wins.find((w) => w.url.startsWith(self.registration.scope) && !w.url.includes('admin-dashboard'));
    if (app) { await app.focus(); app.postMessage({ type: 'eaji-open', link }); return; }
    await self.clients.openWindow(new URL('./?go=' + encodeURIComponent(link), self.registration.scope).href);
  })());
});

// Le téléphone a renouvelé l'abonnement : l'application le renverra au serveur à sa prochaine ouverture.
self.addEventListener('pushsubscriptionchange', () => {});
