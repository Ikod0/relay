import {env,pipeline} from '@huggingface/transformers';
import {translationRoute,language} from './core.js';
env.allowLocalModels=false;env.useBrowserCache=true;
// No SharedArrayBuffer on default GitHub Pages: use a single WASM thread.
if(env.backends?.onnx?.wasm){
  env.backends.onnx.wasm.numThreads=self.crossOriginIsolated?Math.min(navigator.hardwareConcurrency||2,4):1;
  env.backends.onnx.wasm.wasmPaths=new URL('../runtime/asr/',self.location.href).href;
}
let asr=null, translators=new Map(), options=null, actualBackend='wasm';
const progress=(stage)=>(p)=>{if(p.status==='progress'||p.status==='initiate'||p.status==='done')postMessage({type:'progress',stage,file:p.file||p.name,percent:p.progress});};
async function setup(config){
  if(config.modelHost){env.remoteHost=config.modelHost.replace(/\/?$/,'/');env.remotePathTemplate='{model}/';}
  actualBackend=config.backend==='auto'?(self.navigator.gpu?'webgpu':'wasm'):config.backend;
  if(actualBackend==='webgpu'&&!await navigator.gpu?.requestAdapter())throw new Error('No WebGPU adapter found. Select WASM and retry.');
  const load=async(task,id,dtype,stage)=>{
    try{return await pipeline(task,id,{device:actualBackend,dtype,progress_callback:progress(stage)})}
    catch(e){throw new Error(stage+' could not load ('+actualBackend+', '+dtype+'): '+e.message)}
  };
  if(actualBackend==='wasm'&&(config.asrDtype==='fp16'||config.mtDtype==='fp16'))throw new Error('FP16 requires WebGPU for this prototype. Choose INT8 or WebGPU.');
  asr=await load('automatic-speech-recognition','onnx-community/whisper-small',config.asrDtype,'Whisper small');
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
