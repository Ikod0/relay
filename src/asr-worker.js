import {modelStore,ASR_CACHE,whisperId} from '../public/vendor/model-store.js';
import {env,pipeline} from '@huggingface/transformers';
import {translationRoute,language} from './core.js';
env.allowLocalModels=false;env.useBrowserCache=false;
// No SharedArrayBuffer on default GitHub Pages: use a single WASM thread.
if(env.backends?.onnx?.wasm){
  env.backends.onnx.wasm.numThreads=self.crossOriginIsolated?Math.min(navigator.hardwareConcurrency||2,4):1;
  const runtime=new URL('../runtime/asr/ort-wasm-simd-threaded.jsep',self.location.href).href;
  env.backends.onnx.wasm.wasmPaths={mjs:runtime+'.mjs?v=3.8.1',wasm:runtime+'.wasm?v=3.8.1'};
}
let asr=null, translators=new Map(), options=null, actualBackend='wasm';
async function setup(config){
  env.useCustomCache=true;
  let stageName='';
  env.customCache=modelStore(ASR_CACHE,(action,url,detail,blob)=>{
    postMessage({type:'progress',action,detail,blob,url,stage:stageName,file:url.split('/').pop()});
  },config.session);
  if(config.modelHost){env.remoteHost=config.modelHost.replace(/\/?$/,'/');env.remotePathTemplate='{model}/';}
  actualBackend=config.backend;
  if(actualBackend!=='wasm'){
    let adapter;
    try{adapter=await navigator.gpu?.requestAdapter()}catch{}
    if(!adapter&&actualBackend==='webgpu')throw new Error('No WebGPU adapter found. Select WASM and retry.');
    actualBackend=adapter?'webgpu':'wasm';
  }
  const load=async(task,id,dtype,stage)=>{
    stageName=stage;
    postMessage({type:'progress',stage,action:'init'});
    // Without a progress_callback Transformers.js uses native arrayBuffer().
    // Its chunk reader reallocates on every chunk if Content-Length is absent.
    try{return await pipeline(task,id,{device:actualBackend,dtype})}
    catch(e){throw new Error(stage+' could not load ('+actualBackend+', '+dtype+'): '+e.message)}
  };
  if(actualBackend==='wasm'&&(config.asrDtype==='fp16'||config.mtDtype==='fp16'))throw new Error('FP16 requires WebGPU for this prototype. Choose INT8 or WebGPU.');
  asr=await load('automatic-speech-recognition',whisperId(config),config.asrDtype,'Whisper '+config.asrModel);
  for(const leg of translationRoute(config.mtModel,config.source,config.target)){
    if(!translators.has(leg.id))translators.set(leg.id,await load('translation',leg.id,config.mtDtype,leg.id.split('/')[1]));
  }
  options=config;return {backend:actualBackend};
}
async function process(audio){
  if(!asr||!options)throw new Error('Load models first.');
  let t=performance.now();
  const result=await asr(audio,{language:options.source,task:'transcribe',return_timestamps:false,max_new_tokens:96});
  const asrMs=performance.now()-t;
  const text=result.text.trim();
  if(!text)return {text:'',translation:'',asrMs,mtMs:0};
  const trans=await translate(text);
  return {text,translation:trans.translation,asrMs,mtMs:trans.mtMs};
}
async function translate(text){
  if(!options)throw new Error('Load models first.');
  let translation=text;const t=performance.now();
  for(const leg of translationRoute(options.mtModel,options.source,options.target)){
    const args=leg.nllb?{src_lang:language(leg.source).nllb,tgt_lang:language(leg.target).nllb,max_new_tokens:128}:{max_new_tokens:128};
    translation=(await translators.get(leg.id)(translation,args))[0].translation_text.trim();
  }
  return {translation,mtMs:performance.now()-t};
}

self.onmessage=async({data})=>{
  try{const result=data.type==='load'?await setup(data.config):data.type==='process'?await process(data.audio):data.type==='translate'?await translate(data.text):null;postMessage({type:'result',id:data.id,result})}
  catch(e){postMessage({type:'error',id:data.id,error:e.message||String(e)})}
};
