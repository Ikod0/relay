import test from 'node:test';
import assert from 'node:assert/strict';
import {LANGS,translationRoute,resample,Segmenter,prosody,chooseReference,recognitionAudio,rms} from '../src/core.js';
test('all six directions use NLLB direct or verified Marian English legs',()=>{
 for(const a of LANGS)for(const b of LANGS)if(a!==b){const n=translationRoute('nllb',a.id,b.id);assert.equal(n.length,1);const m=translationRoute('marian',a.id,b.id);assert.equal(m.length,a.id==='en'||b.id==='en'?1:2);assert.equal(m[0].source,a.id);assert.equal(m.at(-1).target,b.id);}
});
test('resampling preserves length, DC gain and finiteness',()=>{
 const a=new Float32Array(48000).fill(.25);for(const n of [16000,24000,96000]){const r=resample(a,48000,n);assert.equal(r.length,n);assert.ok(r.every(x=>Number.isFinite(x)&&Math.abs(x-.25)<1e-5));}
});
test('VAD segments speech and ignores silence',()=>{const v=new Segmenter(1000),sil=new Float32Array(20),speech=new Float32Array(20).fill(.1);for(let t=0;t<1000;t+=20)assert.equal(v.push(sil,t),null);let out=null;for(let t=1000;t<2600;t+=20)out=v.push(speech,t)||out;assert.equal(out,null);for(let t=2600;t<3000;t+=20)out=v.push(sil,t)||out;assert.ok(out);assert.ok(out.voiced>1.5);assert.ok(out.audio.length>1600);});
test('continuous speech keeps context past 3.1 seconds and remains bounded',()=>{
  const v=new Segmenter(1000),frame=new Float32Array(20).fill(.1),out=[];
  for(let t=0;t<13000;t+=20){const x=v.push(frame,t);if(x)out.push(x)}
  assert.equal(out.length,2);
  assert.ok(out.every(x=>x.audio.length>=6000&&x.audio.length<=6020));
});
test('quiet syllables survive short pauses while steady hum stays out',()=>{
  const v=new Segmenter(1000);
  const frame=level=>new Float32Array(20).fill(level);
  for(let i=0;i<350;i++)assert.equal(v.push(frame(.006),i*20),null);
  for(let i=0;i<150;i++)assert.equal(v.push(frame(0),7000+i*20),null);
  for(let i=0;i<210;i++){
    const level=i>=20&&i<40 ? 0 : i%3===0 ? .007 : .003;
    assert.equal(v.push(frame(level),10000+i*20),null);
  }
  let phrase;
  for(let i=0;i<25;i++)phrase=v.push(frame(0),14200+i*20)||phrase;
  assert.ok(phrase.voiced>3.5);
});
test('recognition gain is bounded and leaves voice reference samples intact',()=>{
  const input=new Float32Array(16000).fill(.003);
  const copy=input.slice(),pcm=recognitionAudio(input,16000);
  assert.deepEqual(input,copy);
  assert.ok(rms(pcm)>.04&&rms(pcm)<=rms(input)*16.001);
  input[1]=.4;
  assert.ok(recognitionAudio(input,16000)[1]<=.951);
  assert.equal(rms(recognitionAudio(new Float32Array(100),16000)),0);
});
test('prosody gives finite level and an approximate pitch',()=>{const r=16000,a=Float32Array.from({length:r},(_,i)=>.1*Math.sin(2*Math.PI*180*i/r));const p=prosody(a,r);assert.ok(Math.abs(p.rms-.0707)<.001);assert.ok(p.pitchHz>80&&p.pitchHz<450);assert.equal(p.seconds,1);assert.equal(chooseReference(false,{audio:a,voiced:1},r,0,0),true)});
