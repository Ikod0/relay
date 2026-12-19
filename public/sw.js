// Runtime files keep stable names. Bump this key when updating ONNX Runtime.
const CACHE='relay-shell-v1';
self.addEventListener('install',e=>e.waitUntil((async()=>{
  const c=await caches.open(CACHE);
  await c.addAll(['./','./manifest.webmanifest','./icon.png','./capture.worklet.js','./vendor/inference-worker.js','./vendor/model-store.js','./vendor/sentencepiece.js']);
  const list=await fetch('./precache.json').then(r=>r.json()).catch(()=>[]);
  await c.addAll(list);
  await self.skipWaiting();
})()));
self.addEventListener('activate',e=>e.waitUntil(self.clients.claim()));
self.addEventListener('fetch',e=>{
  const url=new URL(e.request.url),base=self.registration.scope;
  if(e.request.method!=='GET'||!url.href.startsWith(base))return;
  const path=url.href.slice(base.length);
  // Model mirrors may also use this origin. Leave weights to the model store.
  if(path.includes('models/')||url.pathname.endsWith('.onnx'))return;
  const reusable=path.startsWith('runtime/')||path.startsWith('assets/');
  let write=Promise.resolve();
  const response=(async()=>{
    const cache=await caches.open(CACHE).catch(()=>null);
    const cached=()=>cache?.match(e.request).catch(()=>null);
    if(reusable){
      const hit=await cached();
      if(hit)return hit;
    }
    try{
      const r=await fetch(e.request);
      if(cache&&r.status===200)write=cache.put(e.request,r.clone()).catch(()=>{});
      return r;
    }catch{return (await cached())||Response.error()}
  })();
  e.respondWith(response);
  e.waitUntil(response.then(()=>write));
});
