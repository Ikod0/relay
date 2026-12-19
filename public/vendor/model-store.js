// Keep the original URL keys and cache names to reuse pre-upgrade downloads.
// Only public model files go here. Never store microphone data or voice references.
export const ASR_CACHE = 'transformers-cache';
export const VOICE_CACHE = 'relay-pocket-v1';
export const POCKET_ROOT = 'https://huggingface.co/KevinAHM/pocket-tts-onnx/resolve/58a6d00cf13d239b6748cb0769f35c580a8f606c/onnx/';
export const VOICE_FILES = ['mimi_encoder','text_conditioner','flow_lm_main','flow_lm_flow','mimi_decoder'];

export function weightFiles(config, legs, voice) {
  const files = [];
  const mirror = config.modelHost?.replace(/\/?$/, '/');
  function add(id, dtype) {
    const base = mirror ? mirror + id + '/' : 'https://huggingface.co/' + id + '/resolve/main/';
    for (const stem of ['encoder_model','decoder_model_merged']) {
      files.push([ASR_CACHE, base + 'onnx/' + stem + '_' + (dtype === 'q8' ? 'quantized' : dtype) + '.onnx']);
    }
  }
  add('onnx-community/whisper-small', config.asrDtype);
  for (const leg of legs) add(leg.id, config.mtDtype);
  if (config.voiceMode === 'pocket') {
    const root = mirror ? mirror + 'KevinAHM/pocket-tts-onnx/onnx/' : POCKET_ROOT;
    for (const stem of VOICE_FILES) files.push([VOICE_CACHE, root + voice + '/' + stem + '_int8.onnx']);
  }
  return files;
}

// Some browsers expose Cache Storage but reject large writes. Keep a second
// storage route for those files only. Closing the writer commits the new data.
async function privateFile(url, create) {
  const root = await navigator.storage.getDirectory();
  const dir = await root.getDirectoryHandle('relay-weights-v1', {create});
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(url));
  const key = Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2,'0')).join('');
  return dir.getFileHandle(key, {create});
}

export function modelStore(name, notify = () => {}) {
  const storage = (async () => { try { return await caches.open(name); } catch { return null; } })();
  async function lookup(url) {
    try {
      const hit = await (await storage)?.match(url, {ignoreVary:true});
      if (hit?.status === 200) return hit;
    } catch { /* try private storage */ }
    try {
      const file = await (await privateFile(url, false)).getFile();
      if (file.size) return new Response(file, {headers:{'Content-Length':String(file.size)}});
    } catch { /* first use, or private storage unavailable */ }
  }
  async function save(url, blob) {
    try {
      const cache = await storage;
      if (cache) {
        await cache.put(url, new Response(blob, {headers:{'Content-Length':String(blob.size)}}));
        return true;
      }
    } catch { /* fall back to a file without downloading again */ }
    try {
      const writer = await (await privateFile(url, true)).createWritable();
      await blob.stream().pipeTo(writer);
      return true;
    } catch {
      notify('warning',url);
      return false;
    }
  }
  return {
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
      } catch { notify('warning',url); }
    },
    async fetchFile(url) {
      const hit = await this.match(url);
      if (hit) return hit;
      const response = await fetch(url);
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
