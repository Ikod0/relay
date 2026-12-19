import test from 'node:test';
import assert from 'node:assert/strict';
import {modelStore,modelDownloader,weightFiles,inspectWeights,removeWeights,ASR_CACHE,VOICE_CACHE} from '../public/vendor/model-store.js';
import {translationRoute,language} from '../src/core.js';

const config={modelHost:'',asrDtype:'q8',mtDtype:'q8',voiceMode:'pocket'};
const files=weightFiles(config,translationRoute('nllb','fr','en'),language('en').pocket);
const url=files[0][1];

function mockCache(t) {
  const buckets=new Map();
  t.after(()=>{delete globalThis.caches;delete navigator.storage});
  globalThis.caches={async open(name){
    if (!buckets.has(name))buckets.set(name,new Map());
    const entries=buckets.get(name);
    return {
      async match(key){return entries.get(key)?.clone()},
      async delete(key){return entries.delete(key)},
      async put(key,value){entries.set(key,value)}
    };
  }};
  return buckets;
}

test('weight inventory distinguishes pair, precision, voice and mirror',()=>{
  assert.equal(files.length,9);
  assert.equal(url,'https://huggingface.co/onnx-community/whisper-small/resolve/main/onnx/encoder_model_quantized.onnx');
  assert.equal(files[8][0],VOICE_CACHE);
  const tiny=weightFiles({...config,asrModel:'tiny'},translationRoute('nllb','fr','en'),language('en').pocket);
  assert.equal(tiny[0][1],url.replace('whisper-small','whisper-tiny'));
  assert.deepEqual(tiny.slice(2),files.slice(2));
  const pivot=weightFiles({...config,modelHost:'https://test.invalid/m',voiceMode:'none',mtDtype:'fp16'},translationRoute('marian','fr','it'));
  assert.equal(pivot.length,6);
  assert.equal(pivot[5][1],'https://test.invalid/m/Xenova/opus-mt-en-it/onnx/decoder_model_merged_fp16.onnx');
});

test('remove only requested model files from caches and private storage',async t=>{
  const buckets=mockCache(t);
  const removed=[];
  navigator.storage={getDirectory:async()=>({getDirectoryHandle:async()=>({removeEntry:async key=>removed.push(key)})})};
  for(const [name,key] of files)await (await caches.open(name)).put(key,new Response('weight'));
  buckets.get(ASR_CACHE).set('unrelated',new Response('keep'));
  await removeWeights(new Map(files.map(([name,key])=>[key,name])));
  assert.equal(new Set(removed).size,files.length);
  assert.deepEqual([...buckets.get(ASR_CACHE).keys()],['unrelated']);
  assert.equal(buckets.get(VOICE_CACHE).size,0);
});

test('existing caches survive restart, only missing files download, then no network',async t=>{
  const buckets=mockCache(t);
  for(const [name,key] of files)await (await caches.open(name)).put(key,new Response('old weight'));
  buckets.get(ASR_CACHE).delete(url);
  assert.deepEqual(await inspectWeights(files),{saved:8,total:9});
  const fetch=t.mock.method(globalThis,'fetch',async key=>{
    assert.equal(key,url);
    return new Response('new weight');
  });
  for(let visit=0;visit<2;visit++){
    for(const [name,key] of files){
      const response=await modelStore(name).fetchFile(key);
      assert.equal(await response.text(),key===url?'new weight':'old weight');
    }
    assert.deepEqual(await inspectWeights(files),{saved:9,total:9});
  }
  assert.equal(fetch.mock.callCount(),1);
});

test('Transformers cache accepts headerless responses and skips relative probes',async t=>{
  mockCache(t);
  const events=[];
  const store=modelStore(ASR_CACHE,event=>events.push(event));
  assert.equal(await store.match('/models/local'),undefined);
  assert.equal(await store.match(url),undefined);
  await store.put(url,new Response(new Uint8Array(1024*1024)));
  const hit=await modelStore(ASR_CACHE,event=>events.push(event)).match(url);
  assert.equal(hit.headers.get('content-length'),'1048576');
  assert.deepEqual(await store.describe(url),{location:'Cache Storage',bytes:1024*1024});
  assert.equal(await store.describe('https://example.org/missing'),null);
  assert.equal((await hit.arrayBuffer()).byteLength,1048576);
  assert.deepEqual(events,['download','saving','local']);
});

test('private file fallback persists after Cache Storage rejects writes',async t=>{
  mockCache(t);
  const disk=new Map();
  globalThis.caches.open=async()=>({async put(){throw new Error('quota')},async match(){}});
  navigator.storage={getDirectory:async()=>({getDirectoryHandle:async()=>({
    getFileHandle:async key=>({
      getFile:async()=>disk.get(key),
      createWritable:async()=>new WritableStream({write(chunk){disk.set(key,new Blob([chunk]))}})
    })
  })})};
  await modelStore(ASR_CACHE).put(url,new Response('fallback'));
  assert.equal(await (await modelStore(ASR_CACHE).match(url)).text(),'fallback');
  assert.equal(disk.size,1);
  assert.deepEqual(await modelStore(ASR_CACHE).describe(url),{location:'Browser private files',bytes:8});
});

test('model transfers retry interrupted bodies and queue large files',async()=>{
  const calls=[],events=[];
  const download=modelDownloader(async key=>{
    calls.push(key);
    if(calls.length===1)return new Response(new ReadableStream({start(c){c.error(Error('failed to fetch'))}}));
    return new Response('weight',{headers:{'Content-Length':'6'}});
  },(action,key,n)=>events.push([action,key,n]));
  const next=files[1][1];
  const responses=await Promise.all([download(url),download(next)]);
  assert.deepEqual(calls,[url,url,next]);
  assert.equal(await responses[0].text(),'weight');
  assert.deepEqual(events,[['retry',url,1],['transfer',url,1],['transfer',next,1]]);
});

test('failed storage warns without losing the current download',async t=>{
  mockCache(t);
  globalThis.caches.open=async()=>{throw new Error('disabled')};
  const events=[];
  t.mock.method(globalThis,'fetch',async()=>new Response('usable'));
  assert.equal(await (await modelStore(VOICE_CACHE,a=>events.push(a)).fetchFile(url)).text(),'usable');
  assert.ok(events.includes('warning'));
});

test('failed download leaves no cache entry',async t=>{
  mockCache(t);
  t.mock.method(globalThis,'fetch',async()=>new Response(null,{status:503}));
  const store=modelStore(VOICE_CACHE);
  await assert.rejects(store.fetchFile(url),/encoder_model_quantized.onnx after 3 attempts.*503/);
  assert.equal(await store.has(url),false);
});

import {packWeights,unpackWeights} from '../src/weight-pack.js';
test('a saved pack supplies all nine weights after restart without storage or network',async t=>{
  const session=new Map();
  t.mock.method(globalThis,'fetch',async()=>{throw Error('Network disabled')});
  for(const [name,key] of files){
    await modelStore(name,(event,id,detail,blob)=>{
      if(event==='warning'&&blob)session.set(id,blob);
    }).put(key,new Response('model '+key));
  }
  const pack=packWeights(session);
  const reopened=await unpackWeights(pack);
  for(const [name,key] of files){
    const store=modelStore(name,()=>{},reopened);
    assert.equal(await (await store.fetchFile(key)).text(),'model '+key);
  }
  assert.equal(reopened.size,9);
});
test('reject truncated, oversized and malformed model packs',async()=>{
  const pack=packWeights(new Map([[url,new Blob(['weight'])]]));
  for(const bad of [pack.slice(0,-1),new Blob(['junk']),new Blob([pack,'junk']),new Blob(['xxxxxxxxxxxxxxxxxxx'])]){
    await assert.rejects(unpackWeights(bad),/complete/);
  }
});
