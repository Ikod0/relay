// Runtime files keep stable names. Bump this key when updating ONNX Runtime.
const CACHE='relay-shell-v1';
self.addEventListener('install',e=>e.waitUntil((async()=>{
  const c=await caches.open(CACHE);
  const list=await fetch('./precache.json',{cache:'reload'}).then(r=>r.json());
  const shell=['./','./manifest.webmanifest','./icon.png','./capture.worklet.js',
    './vendor/inference-worker.js?v=4','./vendor/model-store.js?v=4','./vendor/sentencepiece.js?v=3'];
  const runtime=['./runtime/asr/ort-wasm-simd-threaded.jsep.mjs?v=3.8.1',
    './runtime/asr/ort-wasm-simd-threaded.jsep.wasm?v=3.8.1','./runtime/pocket/ort.min.mjs',
    './runtime/pocket/ort-wasm-simd-threaded.mjs','./runtime/pocket/ort-wasm-simd-threaded.wasm'];
  for(const file of runtime)if(!await c.match(file))await c.add(file);
  await c.addAll([...shell,...list].map(path=>new Request(new URL(path,self.registration.scope),{cache:'reload'})));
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
