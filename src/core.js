export const LANGS = [{id:'en',name:'English',flag:'🇬🇧',nllb:'eng_Latn',pocket:'english_2026-04',locale:'en-GB'},{id:'fr',name:'French',flag:'🇫🇷',nllb:'fra_Latn',pocket:'french_24l',locale:'fr-FR'},{id:'it',name:'Italian',flag:'🇮🇹',nllb:'ita_Latn',pocket:'italian',locale:'it-IT'}];
export const language = id=>LANGS.find(x=>x.id===id);
export function translationRoute(engine,source,target) {
  if(source===target) return [];
  if(engine==='nllb') return [{id:'Xenova/nllb-200-distilled-600M',source,target,nllb:true}];
  const direct=(s,t)=>({id:'Xenova/opus-mt-'+s+'-'+t,source:s,target:t,nllb:false});
  return source==='en'||target==='en'?[direct(source,target)]:[direct(source,'en'),direct('en',target)];
}
export const rms = a=>Math.sqrt(a.reduce((s,x)=>s+x*x,0)/Math.max(1,a.length));
export function concat(parts){const out=new Float32Array(parts.reduce((n,a)=>n+a.length,0));let pos=0;for(const a of parts){out.set(a,pos);pos+=a.length}return out}
export function resample(a,from,to){
  if(from===to)return a.slice();
  const out=new Float32Array(Math.max(0,Math.round(a.length*to/from))),ratio=from/to;
  for(let i=0;i<out.length;i++){
    const lo=i*ratio,hi=Math.min((i+1)*ratio,a.length);
    if(ratio>1){let sum=0;for(let j=Math.floor(lo);j<Math.ceil(hi);j++)sum+=(a[j]||0)*Math.max(0,Math.min(hi,j+1)-Math.max(lo,j));out[i]=sum/Math.max(1e-8,hi-lo)}
    else {const j=Math.floor(lo),f=lo-j;out[i]=(a[j]||0)*(1-f)+(a[Math.min(j+1,a.length-1)]||0)*f}
  }return out
}
// Silence-delimited phrases, with bounded duration; small pre-roll retains initial phonemes.
export class Segmenter {
  constructor(rate,{min=.65,max=3.1,silence=.34,threshold=.012}={}){Object.assign(this,{rate,min,max,silence,threshold});this.reset()}
  reset(){this.pre=[];this.parts=[];this.speech=0;this.quiet=0;this.total=0;this.active=false;this.noise=.002}
  push(frame,time){
    const sec=frame.length/this.rate,level=rms(frame),voice=level>Math.max(this.threshold,this.noise*3);
    if(!this.active&&!voice){this.noise=.98*this.noise+.02*Math.min(level,.02);this.pre.push(frame);while(this.pre.length>6)this.pre.shift();return null}
    if(!this.active){this.parts=[...this.pre];this.total=this.pre.reduce((a,f)=>a+f.length,0)/this.rate;this.pre=[];this.active=true;this.started=time-this.total*1000}
    this.parts.push(frame);this.total+=sec;this.speech+=voice?sec:0;this.quiet=voice?0:this.quiet+sec;
    if(this.total>=this.max||(this.quiet>=this.silence&&this.total>=this.min)) return this.flush(time);
    return null;
  }
  flush(time){
    const result=this.active&&this.speech>.2?{audio:concat(this.parts),started:this.started,ended:time,voiced:this.speech}:null;
    const noise=this.noise;this.reset();this.noise=noise;return result
  }
}
export function prosody(audio,rate){
  const level=rms(audio);let pitches=[];
  const data=resample(audio,rate,8000),win=320,hop=320;
  for(let start=0;start+win<data.length;start+=hop){
    let best=.65,bestLag=0;
    for(let lag=18;lag<=100;lag++){let xy=0,xx=0,yy=0;for(let i=0;i<win-lag;i++){let x=data[start+i],y=data[start+i+lag];xy+=x*y;xx+=x*x;yy+=y*y}const corr=xy/Math.sqrt(xx*yy+1e-12);if(corr>best+.015){best=corr;bestLag=lag}}
    if(bestLag)pitches.push(8000/bestLag);
  }
  pitches.sort((a,b)=>a-b);
  return {rms:level,pitchHz:pitches.length?pitches[Math.floor(pitches.length/2)]:null,seconds:audio.length/rate};
}
export function chooseReference(previous,segment,rate,amount,elapsed){
  if(!previous)return true;
  return amount>0&&segment.voiced>=2&&elapsed>=Math.max(5,25-amount*.2)*1000&&rms(segment.audio)>.015;
}
