export class InferenceClient {
  constructor(onProgress){this.worker=new Worker(new URL('./asr-worker.js',import.meta.url),{type:'module'});this.pending=new Map();this.seq=0;
    this.worker.onmessage=({data})=>{if(data.type==='progress')onProgress(data);else{const p=this.pending.get(data.id);if(!p)return;this.pending.delete(data.id);data.type==='error'?p.reject(new Error(data.error)):p.resolve(data.result)}};
    this.worker.onerror=e=>{for(const p of this.pending.values())p.reject(new Error(e.message||'Inference worker failed'));this.pending.clear()}
  }
  call(type,params,transfer=[]){const id=++this.seq;return new Promise((resolve,reject)=>{this.pending.set(id,{resolve,reject});this.worker.postMessage({id,type,...params},transfer)})}
  close(){this.worker.terminate();for(const p of this.pending.values())p.reject(new Error('Stopped'));this.pending.clear()}
}
export class PocketClient {
  constructor(onStatus,onStorage){this.worker=new Worker(new URL('vendor/inference-worker.js?v=4',new URL(import.meta.env.BASE_URL,location.href)),{type:'module'});this.pending=null;this.sampleRate=24000;this.onStatus=onStatus;
    this.worker.onmessage=({data:m})=>{
      if(m.type==='storage'){onStorage(m);return}
      if(m.type==='status'){onStatus(m.status);return}
      if(m.type==='audio_chunk'){this.pending?.chunk?.(m.data,this.sampleRate,m.metrics);return}
      if(m.type==='bundle_loaded')this.sampleRate=m.sampleRate;
      if(m.type==='error'){this.finish(new Error(m.error));return}
      if(this.pending?.expected===m.type)this.finish(null,m)
    };this.worker.onerror=e=>this.finish(new Error(e.message||'Pocket TTS worker failed'))
  }
  finish(error,value){const p=this.pending;this.pending=null;if(p)error?p.reject(error):p.resolve(value)}
  call(type,data,expected,chunk){if(this.pending)return Promise.reject(new Error('Pocket TTS is busy'));return new Promise((resolve,reject)=>{this.pending={expected,resolve,reject,chunk};this.worker.postMessage({type,data})})}
  load(language,modelHost,session){return this.call('load',{language,session,modelRoot:modelHost?modelHost.replace(/\/?$/,'/')+'KevinAHM/pocket-tts-onnx/onnx/':null},'bundle_loaded')}
  encode(audio){return this.call('encode_voice',{audio},'voice_encoded')}
  generate(text,chunk){return this.call('generate',{text,voice:'custom'},'stream_ended',chunk)}
  close(){this.worker.terminate();this.finish(new Error('Stopped'))}
}
