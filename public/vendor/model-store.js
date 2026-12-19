// Keep the original URL keys and cache names to reuse pre-upgrade downloads.
// Only public model files go here. Never store microphone data or voice references.
export const ASR_CACHE = 'transformers-cache';
export const VOICE_CACHE = 'relay-pocket-v1';
export const POCKET_ROOT = 'https://huggingface.co/KevinAHM/pocket-tts-onnx/resolve/58a6d00cf13d239b6748cb0769f35c580a8f606c/onnx/';
export const VOICE_FILES = ['mimi_encoder','text_conditioner','flow_lm_main','flow_lm_flow','mimi_decoder'];

export const whisperModels = {
  tiny: {q8:41,fp16:76,note:'Smallest download'},
  base: {q8:77,fp16:146,note:'Balanced'},
  small: {q8:249,fp16:486,note:'Larger model'}
};
export const whisperId = config => 'onnx-community/whisper-'+(config.asrModel||'small');

export function weightFiles(config, legs, voice) {
  const files = [];
  const mirror = config.modelHost && config.modelHost.replace(/\/?$/, '/');
  function add(id, dtype) {
    const base = mirror ? mirror + id + '/' : 'https://huggingface.co/' + id + '/resolve/main/';
    for (const stem of ['encoder_model','decoder_model_merged']) {
      files.push([ASR_CACHE, base + 'onnx/' + stem + '_' + (dtype === 'q8' ? 'quantized' : dtype) + '.onnx']);
    }
  }
  add(whisperId(config), config.asrDtype);
  for (const leg of legs) add(leg.id, config.mtDtype);
  if (config.voiceMode === 'pocket') {
    const root = mirror ? mirror + 'KevinAHM/pocket-tts-onnx/onnx/' : POCKET_ROOT;
    for (const stem of VOICE_FILES) files.push([VOICE_CACHE, root + voice + '/' + stem + '_int8.onnx']);
  }
  return files;
}

// Some browsers expose Cache Storage but reject large writes. Keep a second
// storage route for those files only. Closing the writer commits the new data.
async function fileKey(url) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(url));
  return Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2,'0')).join('');
}
async function privateFile(url, create) {
  const root = await navigator.storage.getDirectory();
  const dir = await root.getDirectoryHandle('relay-weights-v1', {create});
  return dir.getFileHandle(await fileKey(url), {create});
}

// A Blob record keeps large payloads outside the IndexedDB structured-clone
// message. A completed transaction is the only success signal for writes.
function openDatabase() {
  return new Promise((resolve,reject)=>{
    const request = indexedDB.open('relay-models-v1',1);
    request.onupgradeneeded = () => request.result.createObjectStore('files');
    request.onerror = () => reject(request.error);
    request.onsuccess = () => resolve(request.result);
  });
}
async function databaseFile(url, blob) {
  const db = await openDatabase();
  try {
    return await new Promise((resolve,reject)=>{
      const tx = db.transaction('files',blob ? 'readwrite' : 'readonly');
      const files = tx.objectStore('files');
      const request = blob ? files.put(blob,url) : files.get(url);
      tx.oncomplete = () => resolve(request.result);
      tx.onabort = () => reject(tx.error || new Error('Transaction aborted'));
    });
  } finally { db.close(); }
}

// The Transformers cache can be shared with other apps on this origin.
// Remove only exact Relay weight keys, including older model choices.
export async function removeWeights(files) {
  const urls = [...files.keys()];
  const tasks = [];
  if (globalThis.caches) tasks.push((async()=>{
    const stores = new Map();
    for (const [url,name] of files) {
      if (!stores.has(name)) stores.set(name,await caches.open(name));
      await stores.get(name).delete(url,{ignoreVary:true});
    }
  })());
  if (navigator.storage?.getDirectory) tasks.push((async()=>{
    const root = await navigator.storage.getDirectory();
    let dir;
    try { dir = await root.getDirectoryHandle('relay-weights-v1'); }
    catch(e) { if(e.name==='NotFoundError')return; throw e; }
    for (const url of urls) {
      try { await dir.removeEntry(await fileKey(url)); }
      catch(e) { if(e.name!=='NotFoundError')throw e; }
    }
  })());
  if (globalThis.indexedDB) tasks.push((async()=>{
    const db = await openDatabase();
    try {
      await new Promise((resolve,reject)=>{
        const tx=db.transaction('files','readwrite');
        tx.oncomplete=resolve;
        tx.onabort=()=>reject(tx.error);
        for(const url of urls)tx.objectStore('files').delete(url);
      });
    } finally { db.close(); }
  })());
  const results=await Promise.allSettled(tasks);
  if(results.some(r=>r.status==='rejected'))throw Error('Some storage could not be cleared. Check site data in your browser.');
}

// Read the entire response before accepting it, including failures mid-stream.
// One large transfer at a time avoids competing for memory on phones.
export function modelDownloader(request,notify) {
  let queue=Promise.resolve();
  async function download(url,options) {
    const file=url.split('/').pop();
    for(let attempt=0;attempt<3;attempt++){
      if(attempt){
        notify('retry',url,attempt);
        await new Promise(resolve=>setTimeout(resolve,500*attempt));
      }
      try{
        const response=await request(url,attempt?{...options,cache:'reload'}:options);
        if(response.status!==200){
          if(![408,429].includes(response.status)&&response.status<500)return response;
          void response.body?.cancel().catch(()=>{});
          throw Error('HTTP '+response.status);
        }
        const total=Number(response.headers.get('Content-Length'));
        let body=response;
        if(total&&url.endsWith('.onnx')&&response.body&&typeof TransformStream!=='undefined'){
          let loaded=0,last=0;
          body=new Response(response.body.pipeThrough(new TransformStream({
            transform(chunk,controller){
              loaded+=chunk.byteLength;
              if(loaded-last>=total/200){
                last=loaded;notify('transfer',url,Math.min(1,loaded/total));
              }
              controller.enqueue(chunk);
            }
          })));
        }
        const blob=await body.blob();
        if(!blob.size)throw Error('empty response');
        return new Response(blob,{headers:{'Content-Length':String(blob.size)}});
      }catch(e){
        if(e.name==='AbortError')throw e;
        if(attempt===2)throw Error('Download failed for '+file+' after 3 attempts ('+e.message+').');
      }
    }
  }
  return (url,options)=>{
    if(!url.endsWith('.onnx'))return download(url,options);
    const result=queue.then(()=>download(url,options));
    queue=result.catch(()=>{});
    return result;
  };
}

export function modelStore(name, notify = () => {}, session = new Map()) {
  const download=modelDownloader((...args)=>fetch(...args),notify);
  let openError;
  const storage = (async () => { try { return await caches.open(name); } catch (e) { openError=e.name;return null; } })();
  async function lookup(url,info={}) {
    const local=session.get(url);
    info.location='Temporary';
    if(local?.size)return new Response(local,{headers:{'Content-Length':String(local.size)}});
    try {
      info.location='Cache Storage';
      const hit = await (await storage)?.match(url, {ignoreVary:true});
      if (hit?.status === 200) return hit;
    } catch { /* try private storage */ }
    try {
      info.location='Browser private files';
      const file = await (await privateFile(url, false)).getFile();
      if (file.size) return new Response(file, {headers:{'Content-Length':String(file.size)}});
    } catch { /* first use, or private storage unavailable */ }
    try {
      info.location='IndexedDB';
      const file = await databaseFile(url);
      if (file?.size) return new Response(file, {headers:{'Content-Length':String(file.size)}});
    } catch { /* storage disabled */ }
  }
  async function save(url, blob) {
    const failures=[];
    try {
      const cache = await storage;
      if (cache) {
        await cache.put(url, new Response(blob, {headers:{'Content-Length':String(blob.size)}}));
        return true;
      }
      failures.push('Cache: '+openError);
    } catch (e) { failures.push('Cache: '+e.name); }
    try {
      const writer = await (await privateFile(url, true)).createWritable();
      await blob.stream().pipeTo(writer);
      return true;
    } catch (e) { failures.push('Files: '+e.name); }
    try {
      await databaseFile(url,blob);
      return true;
    } catch (e) {
      failures.push('Database: '+e.name);
      notify('warning',url,failures.join(' · '),url.endsWith('.onnx')?blob:undefined);
      return false;
    }
  }
  return {
    async describe(url) {
      const info={};
      const hit=await lookup(url,info);
      if(!hit)return null;
      info.bytes=Number(hit.headers.get('Content-Length'))||null;
      void hit.body?.cancel().catch(()=>{});
      return info;
    },
    async has(url) {
      const hit = await lookup(url);
      if (hit) void hit.body?.cancel().catch(()=>{});
      return !!hit;
    },
    async match(url) {
      // Transformers.js probes a relative local path before the canonical remote URL.
      if (!/^https?:\/\//i.test(url)) return;
      const hit = await lookup(url);
      if (url.endsWith('.onnx')) notify(hit ? 'local' : 'download',url);
      return hit;
    },
    async put(url, response) {
      try {
        if (url.endsWith('.onnx')) notify('saving',url);
        await save(url, await response.blob());
      } catch (e) { notify('warning',url,e.name); }
    },
    async fetchFile(url) {
      const hit = await this.match(url);
      if (hit) return hit;
      const response = await download(url);
      if (response.status !== 200) throw Error('Cannot download ' + url.split('/').pop() + ' (' + response.status + ')');
      // Materialize once. Cloning a large streaming response can buffer an
      // entire second copy while the cache writer consumes the first.
      const blob = await response.blob();
      if (!blob.size) throw Error('Empty model file: ' + url.split('/').pop());
      if (url.endsWith('.onnx')) notify('saving',url);
      await save(url, blob);
      return new Response(blob);
    }
  };
}

export async function inspectWeights(files) {
  const stores = new Map();
  let saved = 0;
  for (const [name,url] of files) {
    if (!stores.has(name)) stores.set(name,modelStore(name));
    if (await stores.get(name).has(url)) saved++;
  }
  return {saved,total:files.length};
}
