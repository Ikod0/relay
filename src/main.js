import {packWeights,unpackWeights} from './weight-pack.js';
import {inspectWeights,weightFiles,modelStore} from '../public/vendor/model-store.js';
import {LANGS,language,Segmenter,resample,concat,prosody,chooseReference,translationRoute} from './core.js';
import {InferenceClient,PocketClient} from './workers.js';

const $=id=>document.getElementById(id);
const ui={mic:$('mic'),status:$('status'),dot:$('session-dot'),clock:$('clock'),source:$('source-picker'),target:$('target-picker'),swap:$('swap'),prepare:$('prepare'),progress:$('progress'),progressBox:$('progress-box'),progressText:$('progress-text'),progressNum:$('progress-num'),alert:$('alert'),original:$('original'),translated:$('translated'),voice:$('voice-mode'),consent:$('consent'),consentRow:$('consent-row'),expr:$('expression'),exprRow:$('expression-row'),latency:$('latency'),rtf:$('rtf'),queue:$('queue'),wave:$('wave')};
let source='fr',target='en',selectedSig='',ready=false,loading=false,recording=false,draining=false,epoch=0,cleaning=false;
let inference,pocket,ctx,stream,worklet,mediaSource,segmenter,rate=48000,referenceParts=[],referenceSeconds=0,referenceReady=false,referenceEncoded=false,lastRef=0;
let captureStarted=0,clockTimer,jobQueue=[],synthQueue=[],inferBusy=false,synthBusy=false,playCursor=0,sources=new Set(),sessionConfig,benchmark=[],lastLevel=0,lastFrame=new Float32Array(2),lastFrameTime=0;
let selectedWheels = new Map(), wheelLock=false;
const startIcon=()=>{ui.mic.classList.toggle('recording',recording);ui.mic.setAttribute('aria-label',recording?'Stop translation':draining?'Cancel remaining translation':'Start translation');$('mic-caption').textContent=recording?'Tap to stop':draining?'Tap to cancel':loading?'Loading models…':'Tap to start'};
function setStatus(text,kind=''){ui.status.textContent=text;ui.dot.className='status-dot'+(kind?' '+kind:'')}
function showError(message){ui.alert.textContent=message;ui.alert.hidden=false;setStatus('Attention needed','error')}
function clearError(){ui.alert.hidden=true}
function setProgress(text,p){ui.progressBox.hidden=false;ui.progressText.textContent=text;ui.progressNum.textContent=Number.isFinite(p)?Math.round(p)+'%':'';if(Number.isFinite(p))ui.progress.value=p;else ui.progress.removeAttribute('value')}
function hideProgress(){ui.progressBox.hidden=true}
function lockControls(lock){
  for(const id of ['asr-dtype','mt-model','mt-dtype','voice-mode','consent','expression','backend','model-host','swap','prepare','open-pack','save-pack','test-translation','test-text'])$(id).disabled=lock;
  ui.source.setAttribute('aria-disabled',String(lock));ui.target.setAttribute('aria-disabled',String(lock));ui.source.style.pointerEvents=lock?'none':'';ui.target.style.pointerEvents=lock?'none':'';
}
function settings(){return {source,target,asrDtype:$('asr-dtype').value,mtDtype:$('mt-dtype').value,mtModel:$('mt-model').value,voiceMode:ui.voice.value,expression:Number(ui.expr.value),backend:$('backend').value,modelHost:$('model-host').value.trim()}}
const signature=c=>JSON.stringify({...c,expression:0});
function setWheel(id,value,move=true){
  const el=id==='source'?ui.source:ui.target;
  const index=LANGS.findIndex(x=>x.id===value);selectedWheels.set(id,index);
  el.querySelectorAll('button').forEach((b,i)=>{b.classList.toggle('selected',i===index+3);b.setAttribute('aria-selected',String(i===index+3))});
  el.setAttribute('aria-activedescendant',id+'-'+value);
  if(move)el.scrollTop=(index+3)*48;
}
function setLang(id,value){
  if(loading||recording||draining){setWheel(id,id==='source'?source:target);return}
  if(id==='source'){if(value===target)target=source;source=value}else{if(value===source)source=target;target=value}
  wheelLock=true;setWheel('source',source);setWheel('target',target);requestAnimationFrame(()=>{wheelLock=false});updateLabels();invalidateIfChanged();
}
function createWheel(id,el){
  for(let cycle=0;cycle<3;cycle++)for(const l of LANGS){const b=document.createElement('button');b.type='button';b.id=id+'-'+l.id+(cycle===1?'':'-'+cycle);if(cycle!==1)b.setAttribute('aria-hidden','true');b.className='wheel-option';b.setAttribute('role','option');b.tabIndex=-1;b.innerHTML='<span class="flag" aria-hidden="true">'+l.flag+'</span><span>'+l.name+'</span>';b.addEventListener('click',()=>setLang(id,l.id));el.append(b)}
  let timer;
  el.addEventListener('scroll',()=>{if(wheelLock||loading||recording||draining)return;clearTimeout(timer);timer=setTimeout(()=>{if(wheelLock)return;const raw=Math.max(0,Math.min(8,Math.round(el.scrollTop/48))),idx=raw%3;if(selectedWheels.get(id)!==idx||raw<3||raw>5)setLang(id,LANGS[idx].id)},120)},{passive:true});
  el.addEventListener('keydown',e=>{if(['ArrowUp','ArrowDown','Home','End'].includes(e.key)){e.preventDefault();let i=selectedWheels.get(id);i=e.key==='Home'?0:e.key==='End'?2:(i+(e.key==='ArrowDown'?1:-1)+3)%3;setLang(id,LANGS[i].id)}});
}
function updateLabels(){
  updateBudget();
  $('source-flag').textContent=language(source).flag;$('target-flag').textContent=language(target).flag;$('source-title').textContent=language(source).name;$('target-title').textContent=language(target).name;
  $('mt-note').textContent=$('mt-model').value==='marian'?(translationRoute('marian',source,target).length===2?'Via English · two models':'Direct · pair-specific'):'Direct · all languages';
}
const prefKey='relay.preferences.v1';
const prefFields={'asr-dtype':'asrDtype','mt-dtype':'mtDtype','mt-model':'mtModel','voice-mode':'voiceMode','backend':'backend'};
function savePreferences(){
  const c=settings(),prefs={source,target};
  for(const key of Object.values(prefFields))prefs[key]=c[key];
  // Do not save URLs with credentials or tokens, voice consent or speech.
  try{
    const url=new URL(c.modelHost);
    if(url.protocol==='https:'&&!url.username&&!url.password&&!url.search&&!url.hash)prefs.modelHost=c.modelHost;
  }catch{}
  try{localStorage.setItem(prefKey,JSON.stringify(prefs))}catch{}
}
function restorePreferences(){
  try{
    const prefs=JSON.parse(localStorage.getItem(prefKey)||'{}');
    if(language(prefs.source)&&language(prefs.target)&&prefs.source!==prefs.target){
      source=prefs.source;target=prefs.target;
    }
    for(const [id,key] of Object.entries(prefFields)){
      if([...$(id).options].some(o=>o.value===prefs[key]))$(id).value=prefs[key];
    }
    if(prefs.modelHost)$('model-host').value=prefs.modelHost;
  }catch{}
}
let checkId=0,storageWarning=false;
const storageLine=document.createElement('div');
storageLine.className='helper';
storageLine.id='storage-state';
storageLine.setAttribute('role','status');
$('download-budget').after(storageLine);
const session=new Map();
const fileTools=document.createElement('div');
fileTools.innerHTML=`
  <div class="test-actions">
    <button class="text-btn" id="open-pack">Open model pack</button>
    <button class="text-btn" id="save-pack" hidden>Save model pack</button>
    <input id="pack-file" type="file" hidden>
  </div>
  <div class="helper" role="status" id="pack-note">Open only .relay files you saved yourself. Packs contain weights only.</div>`;
storageLine.after(fileTools);
const currentWeights=()=>weightFiles(settings(),translationRoute($('mt-model').value,source,target),language(target).pocket);
const activeFiles=()=>new Map(currentWeights().filter(([,url])=>session.has(url)).map(([,url])=>[url,session.get(url)]));
$('open-pack').onclick=()=>$('pack-file').click();
$('pack-file').onchange=async e=>{
  const file=e.target.files[0];e.target.value='';
  if(!file)return;
  try{
    const weights=await unpackWeights(file);
    if(loading||recording||draining)return;
    const matches=currentWeights().filter(([,url])=>weights.has(url));
    if(!matches.length)throw Error('This pack does not match your selected models.');
    for(const [,url] of matches)session.set(url,weights.get(url));
    $('pack-note').textContent=matches.length+' weights opened. Keep this file for future visits.';
    storageWarning=false;clearError();updateBudget();
  }catch(err){$('pack-note').textContent=err.message}
};
$('save-pack').onclick=async()=>{
  try{
    const weights=new Map();
    const pair=source+'-'+target;
    for(const [name,url] of currentWeights()){
      const address=new URL(url);
      if(address.username||address.password||address.search||address.hash)throw Error('Use a public model URL to export weights.');
      const blob=session.get(url)||await (await modelStore(name).match(url))?.blob();
      if(!blob?.size)throw Error('Load all selected weights before saving.');
      weights.set(url,blob);
    }
    const pack=packWeights(weights),link=document.createElement('a');
    link.href=URL.createObjectURL(pack);link.download='relay-'+pair+'.relay';
    link.click();setTimeout(()=>URL.revokeObjectURL(link.href),60000);
    $('pack-note').textContent='Next visit, open the .relay file before loading models. Small configuration files may still download.';
  }catch(err){$('pack-note').textContent=err.message}
};
async function updateBudget(){
  const id=++checkId,c=settings(),legs=translationRoute(c.mtModel,source,target);
  const a=c.asrDtype==='q8'?249:486,
  m=c.mtModel==='nllb'?(c.mtDtype==='q8'?895:1760):legs.length*(c.mtDtype==='q8'?110:220),
  v=c.voiceMode==='pocket'?(target==='fr'?375:146):0;
  const size=((a+m+v)/1000).toFixed(2)+' GB';
  $('download-budget').textContent='Selected weights ≈ '+size+' · Checking this device…';
  try{
    if(id!==checkId)return;
    const weights=weightFiles(c,legs,language(c.target).pocket),total=weights.length;
    const {saved}=await inspectWeights(weights.filter(([,url])=>!session.has(url)));
    if(id!==checkId)return;
    const temporary=activeFiles().size,complete=saved+temporary===total;
    $('save-pack').hidden=!complete;
    $('download-budget').textContent=temporary
      ? saved+' saved in browser · '+temporary+' open for this visit · '+total+' required (≈ '+size+')'
      : complete
      ? 'All '+total+' weight files saved on this device · ≈ '+size
      : saved+' of '+total+' weight files saved · ≈ '+size+' total. Only missing files download.';
    if(!ready&&!loading)ui.prepare.textContent=complete?'Load from device':(saved+temporary)?'Resume setup':'Load models';
    if(!storageWarning&&!loading){
      const persistent=await navigator.storage?.persisted?.();
      const estimate=await navigator.storage?.estimate?.().catch(()=>null);
      const free=estimate?.quota!=null?Math.max(0,estimate.quota-estimate.usage):null;
      const space=free==null?'':' Site storage available ≈ '+(free/1e9).toFixed(2)+' GB.';
      if(id===checkId&&!storageWarning&&!loading)storageLine.textContent=(persistent?'Persistent storage enabled.':'Your browser may remove saved files if space runs low.')+space;
    }
  }catch{
    if(id===checkId)$('download-budget').textContent='Selected weights ≈ '+size+' · Storage check unavailable.';
  }
}
function storageProgress({stage='Pocket TTS',action,file,detail,url,blob}){
  if(action==='warning'){
    storageWarning=true;
    if(blob&&url)session.set(url,blob);
    storageLine.textContent=(detail?.includes('QuotaExceededError')?'Browser storage limit reached.':'Browser could not save all files.')+' Use Save model pack once loading finishes, then open it next visit.';
    return;
  }
  const label={init:'Preparing',download:'Downloading',local:'Reading from device',saving:'Saving to device'}[action]||'Preparing';
  if(action!=='init'&&!storageWarning)storageLine.textContent=label+' · '+stage;
  setProgress(label+' · '+stage+(file?' · '+file:''));
}
function updateVoice(){
  const p=ui.voice.value==='pocket';ui.consentRow.hidden=!p;ui.exprRow.hidden=!p;
  $('voice-note').textContent=p?'Pocket TTS · zero-shot, INT8':ui.voice.value==='system'?'Local device voice · no cloning':'No audio output';
}
function invalidateIfChanged(){savePreferences();for(const key of session.keys())if(!currentWeights().some(([,url])=>url===key))session.delete(key);if(!loading&&!recording&&!draining&&ready&&selectedSig!==signature(settings())){disposeModels();setStatus('Models need to reload')}}
function disposeModels(){ready=false;selectedSig='';inference?.close();pocket?.close();inference=null;pocket=null;$('prepare').textContent='Load models'}
function updateClock(){let t=recording?Math.floor((performance.now()-captureStarted)/1000):0;ui.clock.textContent=String(Math.floor(t/60)).padStart(2,'0')+':'+String(t%60).padStart(2,'0')}
function append(el,text){if(!text)return;if(el.classList.contains('empty')){el.textContent='';el.classList.remove('empty')}el.textContent+=(el.textContent?'\n':'')+text;el.scrollTop=el.scrollHeight}
function clearText(){ui.original.textContent='Start speaking to see your words here.';ui.translated.textContent='Your translation will appear here.';ui.original.classList.add('empty');ui.translated.classList.add('empty')}
async function loadModels(){
  const config=settings(),sig=signature(config);
  if(ready&&selectedSig===sig)return true;
  if(loading)return false;
  savePreferences();storageWarning=false;storageLine.textContent='Checking saved files…';
  // Ask for eviction protection on an explicit load only. A refusal still allows best-effort storage.
  try{navigator.storage?.persist?.().catch(()=>{})}catch{}
  disposeModels();clearError();loading=true;lockControls(true);ui.mic.disabled=true;setStatus('Preparing local models','busy');setProgress('Checking saved files…');startIcon();
  try{
    if(config.modelHost){const u=new URL(config.modelHost);if(u.protocol!=='https:'&&u.hostname!=='localhost')throw Error('Use an HTTPS model mirror.')}
    inference=new InferenceClient(storageProgress);
    const result=await inference.call('load',{config:{...config,session:activeFiles()}});
    $('gpu-note').textContent='ASR + translation: '+result.backend.toUpperCase();
    if(config.voiceMode==='pocket'){
      setProgress('Loading Pocket TTS ('+language(config.target).name+')…');
      pocket=new PocketClient(s=>{if(loading)setProgress('Pocket TTS · '+s);else if(s.startsWith('Preparing'))setStatus(s,'busy')},storageProgress);
      await pocket.load(language(config.target).pocket,config.modelHost,activeFiles());
    }
    selectedSig=sig;ready=true;setStatus('Models ready');$('prepare').textContent='Models loaded';hideProgress();return true;
  }catch(e){disposeModels();showError((e.message||String(e))+'\nTry INT8, WASM or MarianMT on lower-memory devices.');hideProgress();return false}
  finally{loading=false;ui.mic.disabled=false;lockControls(false);startIcon();updateBudget()}
}
async function ensureAudio(){
  if(!ctx||ctx.state==='closed')ctx=new (window.AudioContext||window.webkitAudioContext)();
  if(ctx.state==='suspended')await ctx.resume();
  if(ctx.state!=='running')throw Error('Audio playback could not start. Tap again.');
}
async function start(){
  if(recording||loading||draining||cleaning)return;
  clearError();
  if(ui.voice.value==='pocket'&&!ui.consent.checked){showError('Confirm permission to clone the speaker’s voice before starting.');ui.consent.focus();return}
  const myEpoch=++epoch;
  try{
    if(!navigator.mediaDevices?.getUserMedia)throw Error('Microphone access requires HTTPS or localhost.');
    await ensureAudio();
    if(!await loadModels())return;
    if(epoch!==myEpoch)return;
    sessionConfig=settings();lockControls(true);ui.mic.disabled=true;
    stream=await navigator.mediaDevices.getUserMedia({audio:{channelCount:1,echoCancellation:true,noiseSuppression:true,autoGainControl:false},video:false});
    if(epoch!==myEpoch){stream.getTracks().forEach(t=>t.stop());return}
    await ctx.audioWorklet.addModule(new URL('capture.worklet.js',new URL(import.meta.env.BASE_URL,location.href)));
    rate=ctx.sampleRate;segmenter=new Segmenter(rate);referenceParts=[];referenceSeconds=0;referenceReady=sessionConfig.voiceMode!=='pocket';referenceEncoded=false;lastRef=0;jobQueue=[];synthQueue=[];inferBusy=false;synthBusy=false;playCursor=ctx.currentTime;captureStarted=performance.now();
    mediaSource=ctx.createMediaStreamSource(stream);worklet=new AudioWorkletNode(ctx,'capture',{numberOfInputs:1,numberOfOutputs:1,outputChannelCount:[1]});
    worklet.port.onmessage=e=>{if(!recording||epoch!==myEpoch)return;lastFrame=e.data;lastLevel=Math.min(1,Math.sqrt(lastFrame.reduce((n,x)=>n+x*x,0)/lastFrame.length)*9);lastFrameTime=performance.now();const seg=segmenter.push(lastFrame,lastFrameTime);if(seg)enqueue(seg)};
    mediaSource.connect(worklet);worklet.connect(ctx.destination);recording=true;setStatus(referenceReady?'Listening…':'Listening · calibrating voice','active');$('mic-hint').textContent=referenceReady?'Speak naturally; translations play automatically.':'Speak naturally for about 3 seconds to learn your voice.';clockTimer=setInterval(updateClock,250);updateClock();startIcon();
  }catch(e){stopCapture();disposeModels();showError(e.message||String(e))}
  finally{ui.mic.disabled=false;if(!recording&&!draining)lockControls(false)}
}
function enqueue(seg){
  if(sessionConfig.voiceMode==='pocket'&&!referenceReady){referenceParts.push(seg.audio);referenceSeconds+=seg.voiced;if(referenceSeconds>=2.8){referenceReady=true;$('mic-hint').textContent='Voice reference captured for this session.';setStatus('Listening · translating','active')}}
  jobQueue.push(seg);updateQueue();
  if(jobQueue.length+synthQueue.length>8&&recording){stopCapture(true);showError('The device is falling behind. Recording stopped; remaining phrases will finish. Try MarianMT or device voice.');return}
  pumpInference();
}
function updateQueue(){ui.queue.textContent=String(jobQueue.length+synthQueue.length+Number(inferBusy)+Number(synthBusy))}
function stopCapture(drain=false){
  if(recording&&drain){recording=false;draining=true;const tail=segmenter?.flush(performance.now());if(tail)enqueue(tail)}else recording=false;
  clearInterval(clockTimer);stream?.getTracks().forEach(t=>t.stop());stream=null;try{mediaSource?.disconnect();worklet?.disconnect();worklet?.port.close()}catch{}mediaSource=null;worklet=null;
  if(drain){
    draining=true;referenceReady=true;setStatus('Finishing translation…','busy');$('mic-hint').textContent='Finishing queued phrases. Tap again to cancel.';pumpInference();pumpSynthesis();maybeDone();
  }else{
    ++epoch;draining=false;jobQueue=[];synthQueue=[];inferBusy=false;synthBusy=false;referenceParts=[];referenceReady=false;referenceEncoded=false;clearPlayback();updateQueue();lockControls(false);$('mic-hint').textContent='Use headphones to avoid audio feedback.';
  }
  startIcon()
}
function clearPlayback(){for(const s of sources){try{s.stop()}catch{}}sources.clear();if('speechSynthesis' in window)speechSynthesis.cancel();playCursor=ctx?.currentTime||0}
function abort(){stopCapture(false);disposeModels();setStatus('Stopped');hideProgress()}
function maybeDone(){
  if(!draining||jobQueue.length||synthQueue.length||inferBusy||synthBusy||sources.size||cleaning)return;
  draining=false;referenceParts=[];referenceReady=false;referenceEncoded=false;
  // Drop the mic-derived voice state once playback is complete.
  cleaning=true;ui.mic.disabled=true;
  const finish=()=>{cleaning=false;ui.mic.disabled=false;lockControls(false);setStatus('Ready to translate');$('mic-hint').textContent='Use headphones to avoid audio feedback.';startIcon()};
  if(pocket)pocket.call('clear_voice',{},'voice_cleared').catch(()=>disposeModels()).finally(finish);else finish();
}
async function pumpInference(){
  if(inferBusy||!jobQueue.length||!inference)return;
  const run=epoch;inferBusy=true;updateQueue();
  try{
    while(jobQueue.length&&run===epoch){
      const seg=jobQueue.shift();const pcm=resample(seg.audio,rate,16000);
      const result=await inference.call('process',{audio:pcm},[pcm.buffer]);if(run!==epoch)return;
      if(!result.text||!result.translation)continue;
      append(ui.original,result.text);append(ui.translated,result.translation);
      const p=prosody(seg.audio,rate),ratio=(result.asrMs+result.mtMs)/Math.max(1,p.seconds*1000);
      ui.rtf.textContent=ratio.toFixed(2)+'×';
      const metric={source:sessionConfig.source,target:sessionConfig.target,asrDtype:sessionConfig.asrDtype,mtDtype:sessionConfig.mtDtype,mtModel:sessionConfig.mtModel,voiceMode:sessionConfig.voiceMode,backend:$('gpu-note').textContent,durationSec:p.seconds,asrMs:Math.round(result.asrMs),translationMs:Math.round(result.mtMs),rtf:ratio,pitchHz:p.pitchHz,rms:p.rms,firstOutputMs:null,afterPhraseMs:null,ttsMs:null};
      benchmark.push(metric);
      if(sessionConfig.voiceMode==='none'){recordLatency({metric,seg},performance.now());continue}
      synthQueue.push({seg,text:result.translation,metric,p});updateQueue();pumpSynthesis();
    }
  }catch(e){if(run===epoch){abort();showError(e.message||String(e))}}
  finally{if(run===epoch){inferBusy=false;updateQueue();pumpSynthesis();maybeDone()}}
}
function recordLatency(item,when){
  if(item.metric.firstOutputMs!==null)return;
  item.metric.firstOutputMs=Math.round(when-item.seg.started);item.metric.afterPhraseMs=Math.round(when-item.seg.ended);ui.latency.textContent=(item.metric.firstOutputMs/1000).toFixed(1)+'s';
}
function playPCM(pcm,sampleRate,item){
  if(!ctx||!pcm.length)return;
  const time=Math.max(ctx.currentTime+.035,playCursor);
  recordLatency(item,performance.now()+(time-ctx.currentTime)*1000);
  const buffer=ctx.createBuffer(1,pcm.length,sampleRate);buffer.copyToChannel(pcm,0);
  const node=ctx.createBufferSource(),gain=ctx.createGain();node.buffer=buffer;
  // Gentle source-energy conditioning, preserving original generated pitch.
  const level=sessionConfig.expression/100;gain.gain.value=1-level*.16+level*.16*Math.min(1.7,Math.max(.4,item.p.rms/.045));
  node.connect(gain);gain.connect(ctx.destination);sources.add(node);
  node.onended=()=>{sources.delete(node);try{node.disconnect();gain.disconnect()}catch{}maybeDone()};node.start(time);playCursor=time+buffer.duration;
}
function speakSystem(item,run){
  return new Promise((resolve,reject)=>{
    if(!('speechSynthesis' in window))return reject(Error('Local device speech is unavailable. Try Pocket TTS or captions only.'));
    const locale=language(sessionConfig.target).locale,voice=speechSynthesis.getVoices().find(v=>v.localService&&v.lang.toLowerCase()===locale.toLowerCase())||speechSynthesis.getVoices().find(v=>v.localService&&v.lang.toLowerCase().startsWith(sessionConfig.target));
    if(!voice)return reject(Error('No on-device '+language(sessionConfig.target).name+' voice is installed. Install a local voice in device settings, or use Pocket TTS.'));
    const utterance=new SpeechSynthesisUtterance(item.text);utterance.lang=voice.lang;utterance.voice=voice;utterance.onstart=()=>{if(epoch===run)recordLatency(item,performance.now())};utterance.onend=()=>resolve();utterance.onerror=e=>epoch===run?reject(Error('Device voice: '+e.error)):resolve();speechSynthesis.speak(utterance)
  })
}
async function pumpSynthesis(){
  if(synthBusy||!synthQueue.length||!referenceReady)return;
  const run=epoch;synthBusy=true;updateQueue();
  try{
    while(synthQueue.length&&run===epoch){
      const item=synthQueue.shift();const t=performance.now();
      if(sessionConfig.voiceMode==='none'){recordLatency(item,t);continue}
      if(sessionConfig.voiceMode==='system'){await speakSystem(item,run);item.metric.ttsMs=Math.round(performance.now()-t);continue}
      if(!referenceEncoded){
        const reference=concat(referenceParts.length?referenceParts:[item.seg.audio]);
        const clip=reference.subarray(0,Math.min(reference.length,Math.round(rate*6)));
        await pocket.encode(resample(clip,rate,24000));if(run!==epoch)return;
        referenceEncoded=true;lastRef=performance.now();referenceParts=[];
      }else if(chooseReference(true,item.seg,rate,sessionConfig.expression,performance.now()-lastRef)){
        await pocket.encode(resample(item.seg.audio,rate,24000));if(run!==epoch)return;lastRef=performance.now()
      }
      setStatus(recording?'Listening · speaking':'Finishing translation…',recording?'active':'busy');
      await pocket.generate(item.text,(a,s)=>{if(run===epoch)playPCM(a,s,item)});
      if(run!==epoch)return;item.metric.ttsMs=Math.round(performance.now()-t);updateQueue();
    }
  }catch(e){if(run===epoch){abort();showError(e.message||String(e))}}
  finally{if(run===epoch){synthBusy=false;updateQueue();if(recording)setStatus('Listening…','active');maybeDone()}}
}
function renderWave(){
  const canvas=ui.wave,box=canvas.getBoundingClientRect(),dpr=Math.min(devicePixelRatio||1,2),w=Math.round(box.width*dpr),h=Math.round(box.height*dpr);
  if(canvas.width!==w||canvas.height!==h){canvas.width=w;canvas.height=h}
  const c=canvas.getContext('2d');c.clearRect(0,0,w,h);const n=Math.max(18,Math.floor(w/(6*dpr))),step=w/n;let signal=recording&&performance.now()-lastFrameTime<250;
  for(let i=0;i<n;i++){let energy=0;if(signal){const a=Math.floor(i*lastFrame.length/n),b=Math.floor((i+1)*lastFrame.length/n);for(let j=a;j<b;j++)energy=Math.max(energy,Math.abs(lastFrame[j]));energy=Math.min(1,energy*4)}
    const height=signal?Math.max(3*dpr,energy*h*.9):3*dpr;
    c.fillStyle=signal?'#79e3bc':'#4a7065';c.beginPath();c.roundRect(i*step+step*.23,(h-height)/2,step*.53,height,step*.26);c.fill();
  }
  requestAnimationFrame(renderWave)
}
restorePreferences();
createWheel('source',ui.source);createWheel('target',ui.target);wheelLock=true;setWheel('source',source);setWheel('target',target);requestAnimationFrame(()=>{wheelLock=false});updateLabels();updateVoice();renderWave();
ui.swap.onclick=()=>{if(loading||recording||draining)return;const s=source;source=target;target=s;wheelLock=true;setWheel('source',source);setWheel('target',target);requestAnimationFrame(()=>{wheelLock=false});updateLabels();invalidateIfChanged()};
for(const id of ['asr-dtype','mt-dtype','mt-model','backend','model-host','voice-mode'])$(id).addEventListener('change',()=>{clearError();updateLabels();updateVoice();invalidateIfChanged()});
ui.expr.oninput=()=>$('expression-value').textContent=ui.expr.value+'%';
ui.prepare.onclick=loadModels;
$('test-translation').onclick=async()=>{
  const text=$('test-text').value.trim();if(!text){$('test-result').textContent='Enter a sentence first.';return}
  if(recording||draining||loading)return;
  if(!await loadModels())return;
  lockControls(true);ui.mic.disabled=true;
  try{
    const r=await inference.call('translate',{text});
    $('test-result').textContent=r.translation;
    const c=settings();$('test-time').textContent=c.mtModel+' · '+Math.round(r.mtMs)+' ms';
    benchmark.push({type:'text-test',source,target,mtModel:c.mtModel,mtDtype:c.mtDtype,translationMs:Math.round(r.mtMs)});
  }catch(e){showError(e.message||String(e))}
  finally{lockControls(false);ui.mic.disabled=false}
};
ui.mic.onclick=()=>{if(recording)stopCapture(true);else if(draining)abort();else start()};
$('clear').onclick=clearText;
$('export').onclick=()=>{
  const data={version:'0.1.0',exportedAt:new Date().toISOString(),metrics:benchmark,note:'No audio or transcript is included. First-output latency measured from phrase start; device playback scheduling estimate for PCM.'};
  const url=URL.createObjectURL(new Blob([JSON.stringify(data,null,2)],{type:'application/json'}));const a=document.createElement('a');a.href=url;a.download='relay-benchmark.json';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000)
};
(async()=>{try{const adapter=await navigator.gpu?.requestAdapter();$('gpu-note').textContent=adapter?'WebGPU available · Pocket TTS uses WASM':'WASM available · WebGPU unavailable'}catch{$('gpu-note').textContent='WASM available'}})();
if('speechSynthesis' in window)speechSynthesis.getVoices();
window.addEventListener('pagehide',()=>{stopCapture(false);disposeModels()});
window.addEventListener('pageshow',e=>{if(e.persisted)updateBudget()});
if('serviceWorker' in navigator&&import.meta.env.PROD)navigator.serviceWorker.register('./sw.js').catch(()=>{});
