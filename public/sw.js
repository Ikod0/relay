const CACHE='relay-shell-v1';
self.addEventListener('install',e=>e.waitUntil((async()=>{
  const c=await caches.open(CACHE);
  await c.addAll(['./','./manifest.webmanifest','./icon.png','./capture.worklet.js','./vendor/inference-worker.js','./vendor/sentencepiece.js']);
  const list=await fetch('./precache.json').then(r=>r.json()).catch(()=>[]);
  await c.addAll(list);
  await self.skipWaiting();
})()));
self.addEventListener('activate',e=>e.waitUntil(self.clients.claim()));
self.addEventListener('fetch',e=>{
  if(e.request.method!=='GET'||new URL(e.request.url).origin!==location.origin)return;
  const u=new URL(e.request.url);
  // Model caches are managed by each inference worker.
  if(u.pathname.includes('/models/')||u.pathname.endsWith('.onnx'))return;
  e.respondWith(fetch(e.request).then(r=>{if(r.ok){const copy=r.clone();e.waitUntil(caches.open(CACHE).then(c=>c.put(e.request,copy)).catch(()=>{}))}return r}).catch(async()=>await caches.match(e.request)||Response.error()));
});
