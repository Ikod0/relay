import {makeWheel,flag} from './wheels.js';
import {packWeights,unpackWeights} from './weight-pack.js';
import {inspectWeights,weightFiles,modelStore,removeWeights,whisperModels} from '../public/vendor/model-store.js';
import {LANGS,language,Segmenter,resample,recognitionAudio,concat,prosody,chooseReference,translationRoute} from './core.js';
import {InferenceClient,PocketClient} from './workers.js';

const $=id=>document.getElementById(id);
const ui={mic:$('mic'),status:$('status'),dialog:$('settings-dialog'),source:$('source-picker'),target:$('target-picker'),swap:$('swap'),prepare:$('prepare'),progress:$('progress'),progressBox:$('progress-box'),progressText:$('progress-text'),progressNum:$('progress-num'),alert:$('alert'),original:$('original'),translated:$('translated'),voice:$('voice-mode'),expr:$('expression'),exprRow:$('expression-row'),latency:$('latency'),rtf:$('rtf'),queue:$('queue'),wave:$('wave')};
let source='fr',target='en',selectedSig='',ready=false,loading=false,recording=false,draining=false,epoch=0,cleaning=false;
let inference,pocket,ctx,stream,worklet,mediaSource,segmenter,rate=48000,referenceParts=[],referenceSeconds=0,referenceReady=false,referenceEncoded=false,lastRef=0;
let jobQueue=[],synthQueue=[],inferBusy=false,synthBusy=false,playCursor=0,sources=new Set(),sessionConfig,benchmark=[],lastFrame=new Float32Array(2),lastFrameTime=0;
function startIcon(){
  ui.mic.classList.toggle('recording',recording);
  ui.mic.classList.toggle('finishing',draining);
  ui.mic.setAttribute('aria-label',recording?'Stop translation':draining?'Cancel remaining translation':'Start translation');
  requestWave();
}
function setStatus(text){ui.status.textContent=text}
function showError(message){
  const alert=ui.dialog.open?$('settings-alert'):ui.alert;
  alert.textContent=message;
  alert.hidden=false;
  setStatus('Attention needed');
  if(ui.dialog.open)ui.dialog.scrollTop=0;
}
function clearError(){ui.alert.hidden=true;$('settings-alert').hidden=true}
const buildButton=$('build-number');
let taps=0,firstTap=0;
function setDevMode(enabled){
  $('developer-options').hidden=!enabled;
  buildButton.setAttribute('aria-pressed',String(enabled));
  buildButton.textContent='v'+__RELAY_BUILD__+(enabled?' · Dev':'');
  try{localStorage.setItem('relay.dev',String(enabled))}catch{}
}
let devMode=false;
try{devMode=localStorage.getItem('relay.dev')==='true'}catch{}
setDevMode(devMode);
buildButton.onclick=()=>{
  const now=performance.now();
  if(!taps||now-firstTap>1500){firstTap=now;taps=0}
  if(++taps===3){
    taps=0;
    setDevMode($('developer-options').hidden);
    setStatus($('developer-options').hidden?'Developer mode off':'Developer mode on. Open Settings for diagnostics.');
  }
};
function updateDiagnostics(){
  const installed=matchMedia('(display-mode: standalone)').matches||navigator.standalone;
  const controlled=navigator.serviceWorker?.controller;
  $('diagnostics').textContent='Build '+__RELAY_BUILD__+' · '+(installed?'Home screen':'Browser')+
    ' · '+(controlled?'Service worker active':'No active service worker')+' · '+
    (ready?'Models ready':preparation?'Preparing models':'Models idle');
}
let progressParts=new Map(),progressSteps=1;
function setProgress(text){
  $('wave-area').hidden=true;
  ui.progressBox.hidden=false;
  ui.progressText.textContent=text;
  const completed=[...progressParts.values()].reduce((sum,n)=>sum+n,0);
  const p=ready?100:Math.min(99,Math.floor(100*completed/progressSteps));
  ui.progressNum.textContent=p+'%';
  ui.progress.value=p;
}
function hideProgress(){
  ui.progressBox.hidden=true;
  $('wave-area').hidden=false;
  requestWave();
}
$('settings-open').onclick=()=>{
  updateDiagnostics();
  ui.dialog.showModal();
  ui.dialog.scrollTop=0;
};
$('settings-close').onclick=()=>ui.dialog.close();
ui.dialog.addEventListener('click',e=>{
  if(e.target!==ui.dialog)return;
  const r=ui.dialog.getBoundingClientRect();
  if(e.clientX<r.left||e.clientX>r.right||e.clientY<r.top||e.clientY>r.bottom)ui.dialog.close();
});
function lockControls(lock){
  $('check-mic').disabled=lock;
  for(const id of ['asr-model','asr-dtype','mt-model','mt-dtype','voice-mode','expression','backend','model-host','swap','prepare','open-pack','save-pack','clear-weights','lightweight','test-translation','test-text'])$(id).disabled=lock;
  ui.source.setAttribute('aria-disabled',String(lock));ui.target.setAttribute('aria-disabled',String(lock));ui.source.style.pointerEvents=lock?'none':'';ui.target.style.pointerEvents=lock?'none':'';
}
function settings(){return {source,target,asrModel:$('asr-model').value,asrDtype:$('asr-dtype').value,mtDtype:$('mt-dtype').value,mtModel:$('mt-model').value,voiceMode:ui.voice.value,expression:Number(ui.expr.value),backend:$('backend').value,modelHost:$('model-host').value.trim()}}
const signature=c=>JSON.stringify({...c,expression:0});
const moveSource=makeWheel(ui.source,'source',value=>setLang('source',value));
const moveTarget=makeWheel(ui.target,'target',value=>setLang('target',value));
function setLang(id,value){
  if(ui.swap.disabled)return;
  if(id==='source'){
    if(value===target)target=source;
    source=value;
  }else{
    if(value===source)source=target;
    target=value;
  }
  moveSource(source);moveTarget(target);
  updateLabels();invalidateIfChanged();
}
function updateLabels(warm=false){
  $('asr-note').textContent=whisperModels[$('asr-model').value].note;
  updateBudget(warm);
  $('source-flag').innerHTML=flag(source);$('target-flag').innerHTML=flag(target);$('source-title').textContent=language(source).name;$('target-title').textContent=language(target).name;
  $('mt-note').textContent=$('mt-model').value==='marian'?(translationRoute('marian',source,target).length===2?'Via English · two models':'Direct · pair-specific'):'Direct · all languages';
}
const prefKey='relay.preferences.v1';
const prefFields={'asr-model':'asrModel','asr-dtype':'asrDtype','mt-dtype':'mtDtype','mt-model':'mtModel','voice-mode':'voiceMode','backend':'backend'};
function savePreferences(){
  const c=settings(),prefs={source,target};
  for(const key of Object.values(prefFields))prefs[key]=c[key];
  // Do not save URLs with credentials or tokens or speech.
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
    <button class="text-btn" id="lightweight">Use lightweight models</button>
    <button class="text-btn" id="clear-weights">Remove saved weights</button>
  </div>
  <div class="helper" role="status" id="model-note"></div>
  <div class="test-actions">
    <button class="text-btn" id="open-pack">Open model pack</button>
    <button class="text-btn" id="save-pack" hidden>Save model pack</button>
    <input id="pack-file" type="file" hidden>
  </div>
  <div class="helper" role="status" id="pack-note">Open only .relay files you saved yourself. Packs contain weights only.</div>`;
storageLine.after(fileTools);
$('lightweight').onclick=()=>{
  $('asr-model').value='base';$('mt-model').value='marian';
  $('asr-dtype').value=$('mt-dtype').value='q8';
  clearError();invalidateIfChanged();updateLabels(true);
  $('model-note').textContent='Whisper Base and MarianMT selected in INT8. Voice settings unchanged.';
};
function knownWeights(){
  const files=new Map();
  for(const modelHost of new Set(['',settings().modelHost])){
    for(const asrModel of Object.keys(whisperModels))for(const dtype of ['q8','fp16']){
      const config={modelHost,asrModel,asrDtype:dtype,mtDtype:dtype,voiceMode:'pocket'};
      for(const src of LANGS)for(const dst of LANGS){
        if(src===dst)continue;
        const legs=['marian','nllb'].flatMap(engine=>translationRoute(engine,src.id,dst.id));
        for(const [name,url] of weightFiles(config,legs,dst.pocket))files.set(url,name);
      }
    }
  }
  return files;
}
let fileScan=0;
async function showFiles(){
  const scan=++fileScan;
  if(!$('model-files').open)return;
  const list=$('file-list'),stores=new Map(),rows=document.createDocumentFragment();
  const selected=new Set(currentWeights().map(([,url])=>url));
  list.textContent='Checking saved weights…';
  const files=knownWeights();
  for(const [url,name] of [...files].sort(([a],[b])=>Number(selected.has(b))-Number(selected.has(a)))){
    if(scan!==fileScan)return;
    if(!stores.has(name))stores.set(name,modelStore(name));
    const info=await stores.get(name).describe(url);
    const temporary=session.get(url);
    if(!info&&!temporary&&!selected.has(url))continue;
    const row=document.createElement('div'),title=document.createElement('strong');
    const parts=url.split('/'),model=parts.includes('pocket-tts-onnx')?'Pocket TTS · '+parts.at(-2)
      :parts.at(-3)==='main'?parts.at(-5):parts.at(-3);
    title.textContent=model+' · '+parts.at(-1);
    const bytes=info?.bytes||temporary?.size;
    const location=info?.location||(temporary?'Temporary':'Missing');
    row.append(title,location+(bytes?' · '+(bytes/1e6).toFixed(1)+' MB':'')+(selected.has(url)?' · Selected':'')+(url.startsWith('https://huggingface.co/')?'':' · Mirror'));
    rows.append(row);
  }
  if(scan===fileScan)list.replaceChildren(rows);
}
$('model-files').ontoggle=showFiles;
$('clear-weights').onclick=async()=>{
  if(!confirm('Remove saved Relay weights for all languages from this browser? This includes the default host and current mirror. You will need to download or open a pack again. Settings and exported files stay intact.'))return;
  ++checkId;loading=true;lockControls(true);ui.mic.disabled=true;
  disposeModels();session.clear();storageWarning=false;clearError();
  $('pack-note').textContent='';$('save-pack').hidden=true;
  $('model-note').textContent='Removing saved weights…';
  try{
    await removeWeights(knownWeights());
    $('model-note').textContent='Saved weights removed. Settings and exported packs kept.';
  }catch(e){$('model-note').textContent=e.message}
  finally{loading=false;lockControls(false);ui.mic.disabled=false;updateBudget();requestWave()}
};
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
async function updateBudget(warm=false){
  showFiles();
  const id=++checkId,c=settings(),legs=translationRoute(c.mtModel,source,target);
  const a=whisperModels[c.asrModel][c.asrDtype],
  m=c.mtModel==='nllb'?(c.mtDtype==='q8'?895:1760):legs.length*(c.mtDtype==='q8'?110:220),
  v=c.voiceMode==='pocket'?(target==='fr'?375:146):0;
  const size=a+m+v<1000?(a+m+v)+' MB':((a+m+v)/1000).toFixed(2)+' GB';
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
    if(!loading)ui.prepare.textContent=temporary?'Save on device':ready?'Models loaded':complete?'Load from device':(saved?'Resume setup':'Save on device');
    if(warm&&complete&&!document.hidden&&!ready&&!loading&&!recording&&!draining&&signature(c)===signature(settings())){
      // Only a full inventory qualifies. Leave controls available until a user joins.
      prepareModels(c).catch(()=>{}); // An explicit load retries and reports errors.
    }
    if(!storageWarning&&!loading){
      const persistent=await navigator.storage?.persisted?.().catch(()=>false);
      const estimate=await navigator.storage?.estimate?.().catch(()=>null);
      const free=estimate?.quota!=null?Math.max(0,estimate.quota-estimate.usage):null;
      const space=free==null?'':' Site storage available ≈ '+(free/1e9).toFixed(2)+' GB.';
      if(id===checkId&&!storageWarning&&!loading){
        storageLine.textContent=(persistent?'Persistent storage enabled.':'Your browser may remove saved files if space runs low.')+space;
        if(!persistent&&navigator.storage?.persist){
          const button=document.createElement('button');
          button.className='text-btn';button.textContent='Request persistent storage';
          button.onclick=async()=>{
            button.disabled=true;
            const granted=await requestPersistence();
            if(id!==checkId)return;
            if(granted)updateBudget();
            else button.replaceWith(' Storage protection was not granted. Keep a model pack as a backup.');
          };
          storageLine.append(' ',button);
        }
      }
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
  if(action==='initialized')progressParts.set(stage,1);
  if(url?.endsWith('.onnx')){
    if(action==='local'||action==='saving')progressParts.set(url,1);
    if(action==='transfer')progressParts.set(url,Math.max(progressParts.get(url)||0,detail));
  }
  if(!loading)return;
  const label={init:'Preparing',initialized:'Ready',download:'Downloading',transfer:'Downloading',retry:'Retrying '+detail+'/2',local:'Reading from device',saving:'Saving to device'}[action]||'Preparing';

  const name=stage.startsWith('opus-mt-')?'MarianMT':stage.startsWith('nllb-')?'NLLB':stage;
  const part=file?.replace(/(_quantized|_fp16|_int8)?\.onnx$/,'').replace(/_model(_merged)?$/,'').replaceAll('_',' ');
  setProgress(label+' · '+name+(part?' · '+part:''));
}
function updateVoice(){
  const p=ui.voice.value==='pocket';ui.exprRow.hidden=!p;
  $('voice-note').textContent=p?'Pocket TTS · zero-shot, INT8':ui.voice.value==='system'?'Local device voice · no cloning':'No audio output';
}
let preparation=null;
function invalidateIfChanged(){
  savePreferences();
  for(const key of session.keys())if(!currentWeights().some(([,url])=>url===key))session.delete(key);
  if(!loading&&!recording&&!draining&&preparation&&selectedSig!==signature(settings())){
    disposeModels();setStatus('Models need to reload');
  }
}
function disposeModels(){preparation=null;ready=false;selectedSig='';inference?.close();pocket?.close();inference=null;pocket=null;$('prepare').textContent='Save on device'}
function append(el,text){if(!text)return;$('clear').disabled=false;if(el.classList.contains('empty')){el.textContent='';el.classList.remove('empty')}el.textContent+=(el.textContent?'\n':'')+text;el.scrollTop=el.scrollHeight}
function clearText(){$('clear').disabled=true;ui.original.textContent='Your speech will appear here.';ui.translated.textContent='Your translation will appear here.';ui.original.classList.add('empty');ui.translated.classList.add('empty')}
function prepareModels(config){
  const sig=signature(config);
  if(preparation&&selectedSig===sig)return preparation;
  disposeModels();
  selectedSig=sig;
  progressParts.clear();
  progressSteps=currentWeights().length+1+translationRoute(config.mtModel,config.source,config.target).length+Number(config.voiceMode==='pocket');
  ui.prepare.textContent='Preparing…';
  const task=(async()=>{
    if(config.modelHost){const u=new URL(config.modelHost);if(u.protocol!=='https:'&&u.hostname!=='localhost')throw Error('Use an HTTPS model mirror.')}
    inference=new InferenceClient(storageProgress);
    const result=await inference.call('load',{config:{...config,session:activeFiles()}});
    if(preparation!==task)return false;
    $('gpu-note').textContent='ASR + translation: '+result.backend.toUpperCase();
    if(config.voiceMode==='pocket'){
      if(loading)setProgress('Loading Pocket TTS ('+language(config.target).name+')…');
      pocket=new PocketClient(s=>{if(loading)setProgress('Pocket TTS · '+s);else if(s.startsWith('Preparing'))setStatus(s,'busy')},storageProgress);
      await pocket.load(language(config.target).pocket,config.modelHost,activeFiles());
      if(preparation!==task)return false;
    }
    ready=true;if(loading)setProgress('Models ready');setStatus('Models ready');ui.prepare.textContent='Models loaded';return true;
  })().catch(e=>{
    if(preparation!==task)return false;
    disposeModels();throw e;
  });
  preparation=task;
  return task;
}
async function requestPersistence(){
  try{return await navigator.storage?.persist?.()}catch{return false}
}
async function loadModels(){
  const config=settings();
  if(ready&&selectedSig===signature(config))return true;
  if(loading)return false;
  if(ui.dialog.open)ui.dialog.close();
  $('settings-open').disabled=true;
  savePreferences();storageWarning=false;storageLine.textContent='';
  void requestPersistence();
  clearError();loading=true;lockControls(true);ui.mic.disabled=true;setStatus('Preparing local models');
  if(!preparation)progressParts.clear();
  setProgress(preparation?'Preparing saved models…':'Checking saved files…');startIcon();
  try{return await prepareModels(config)}
  catch(e){
    const message=e.message||String(e);
    const hint=/permission denied|notallowederror|access denied/i.test(message)
      ?'Model setup was blocked before microphone access. Check site storage and open Settings → Model files on this device.'
      :/fetch|download|network|HTTP/i.test(message)
      ?'Check your connection and retry. Open Settings → Model files on this device to see what’s missing. Saved weights will be reused.'
      :'If WebGPU fails, try WASM with INT8.';
    showError('Model setup failed. '+message+'\n'+hint);return false;
  }
  finally{loading=false;hideProgress();$('settings-open').disabled=false;ui.mic.disabled=false;lockControls(false);startIcon();updateBudget()}
}
async function ensureAudio(){
  if(!ctx||ctx.state==='closed')ctx=new (window.AudioContext||window.webkitAudioContext)();
  if(ctx.state==='suspended')await ctx.resume();
  if(ctx.state!=='running')throw Error('Audio playback could not start. Tap again.');
}
async function microphoneBlocked(){
  // Some browsers do not support microphone permission queries.
  try{return (await navigator.permissions.query({name:'microphone'})).state==='denied'}
  catch{return false}
}
function microphoneError(e){
  if(['NotAllowedError','SecurityError','PermissionDeniedError'].includes(e.name)||/permission denied/i.test(e.message)){
    return 'Microphone access is blocked. '+(ready?'Models are ready. ':'')+
      'Allow the microphone for '+location.hostname+' in your browser’s site settings. Check your phone’s microphone permission for the browser, then tap the mic again.';
  }
  if(e.name==='NotFoundError')return 'No microphone found. Connect a microphone and tap the mic again.';
  if(e.name==='NotReadableError')return 'The microphone is unavailable. Close other apps using it and tap the mic again.';
  return 'Could not open the microphone. '+(e.message||String(e));
}
// Request directly from a tap, even if a browser reports "denied" before
// the first prompt. Release the test stream immediately, without recording.
$('check-mic').onclick=async()=>{
  const state=$('mic-state');
  clearError();
  if(!navigator.mediaDevices?.getUserMedia){
    state.textContent='Microphone unavailable. Open Relay in your browser over HTTPS.';return;
  }
  ui.mic.disabled=true;lockControls(true);
  state.textContent='Waiting for microphone permission…';
  try{
    const test=await navigator.mediaDevices.getUserMedia({audio:true,video:false});
    test.getTracks().forEach(track=>track.stop());
    state.textContent='Access confirmed. Microphone released.';
  }catch(e){state.textContent=microphoneError(e)}
  finally{lockControls(false);ui.mic.disabled=false}
};
async function start(){
  if(recording||loading||draining||cleaning||ui.mic.disabled)return;
  clearError();
  const myEpoch=++epoch;
  ui.mic.disabled=true;lockControls(true);
  let step='playback';
  try{
    if(!navigator.mediaDevices?.getUserMedia){
      showError('Microphone access is unavailable. Open Relay directly in your browser over HTTPS.');return;
    }
    await ensureAudio();
    if(!ready&&await microphoneBlocked()){
      if(epoch===myEpoch)showError(microphoneError({name:'NotAllowedError'}));
      return;
    }
    if(epoch!==myEpoch)return;
    if(!await loadModels())return;
    if(epoch!==myEpoch)return;
    sessionConfig=settings();lockControls(true);ui.mic.disabled=true;
    step='microphone';
    const input=await navigator.mediaDevices.getUserMedia({audio:{channelCount:1,echoCancellation:true,noiseSuppression:true,autoGainControl:false},video:false});
    if(epoch!==myEpoch){input.getTracks().forEach(t=>t.stop());return}
    stream=input;
    step='capture';
    await ctx.audioWorklet.addModule(new URL('capture.worklet.js',new URL(import.meta.env.BASE_URL,location.href)));
    if(epoch!==myEpoch)return;
    rate=ctx.sampleRate;segmenter=new Segmenter(rate);referenceParts=[];referenceSeconds=0;referenceReady=sessionConfig.voiceMode!=='pocket';referenceEncoded=false;lastRef=0;jobQueue=[];synthQueue=[];inferBusy=false;synthBusy=false;playCursor=ctx.currentTime;
    mediaSource=ctx.createMediaStreamSource(stream);worklet=new AudioWorkletNode(ctx,'capture',{numberOfInputs:1,numberOfOutputs:1,outputChannelCount:[1]});
    worklet.port.onmessage=e=>{if(!recording||epoch!==myEpoch)return;lastFrame=e.data;lastFrameTime=performance.now();const seg=segmenter.push(lastFrame,lastFrameTime);if(seg)enqueue(seg)};
    mediaSource.connect(worklet);worklet.connect(ctx.destination);recording=true;setStatus(referenceReady?'Listening…':'Listening · calibrating voice','active');startIcon();
  }catch(e){
    if(epoch!==myEpoch)return;
    stopCapture();
    showError(step==='microphone'?microphoneError(e):
      (step==='playback'?'Audio playback failed. ':'Microphone capture failed. ')+(e.message||String(e)));
  }
  finally{ui.mic.disabled=false;if(!recording&&!draining)lockControls(false)}
}
function enqueue(seg){
  if(sessionConfig.voiceMode==='pocket'&&!referenceReady){referenceParts.push(seg.audio);referenceSeconds+=seg.voiced;if(referenceSeconds>=2.8){referenceReady=true;setStatus('Listening · translating','active')}}
  jobQueue.push(seg);updateQueue();
  if(jobQueue.length+synthQueue.length>8&&recording){stopCapture(true);showError('The device is falling behind. Recording stopped; remaining phrases will finish. Try MarianMT or device voice.');return}
  pumpInference();
}
function updateQueue(){ui.queue.textContent=String(jobQueue.length+synthQueue.length+Number(inferBusy)+Number(synthBusy))}
function stopCapture(drain=false){
  if(recording&&drain){recording=false;draining=true;const tail=segmenter?.flush(performance.now());if(tail)enqueue(tail)}else recording=false;
  stream?.getTracks().forEach(t=>t.stop());stream=null;try{mediaSource?.disconnect();worklet?.disconnect();worklet?.port.close()}catch{}mediaSource=null;worklet=null;
  if(drain){
    draining=true;referenceReady=true;setStatus('Finishing translation…','busy');pumpInference();pumpSynthesis();maybeDone();
  }else{
    ++epoch;draining=false;jobQueue=[];synthQueue=[];inferBusy=false;synthBusy=false;referenceParts=[];referenceReady=false;referenceEncoded=false;clearPlayback();updateQueue();lockControls(false);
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
  const finish=()=>{cleaning=false;ui.mic.disabled=false;lockControls(false);setStatus('Translation stopped');startIcon()};
  if(pocket)pocket.call('clear_voice',{},'voice_cleared').catch(()=>disposeModels()).finally(finish);else finish();
}
async function pumpInference(){
  if(inferBusy||!jobQueue.length||!inference)return;
  const run=epoch;inferBusy=true;updateQueue();
  try{
    while(jobQueue.length&&run===epoch){
      const seg=jobQueue.shift();const pcm=recognitionAudio(seg.audio,rate);
      const result=await inference.call('process',{audio:pcm},[pcm.buffer]);if(run!==epoch)return;
      if(!result.text||!result.translation)continue;
      append(ui.original,result.text);append(ui.translated,result.translation);
      const p=prosody(seg.audio,rate),ratio=(result.asrMs+result.mtMs)/Math.max(1,p.seconds*1000);
      ui.rtf.textContent=ratio.toFixed(2)+'×';
      const metric={source:sessionConfig.source,target:sessionConfig.target,asrModel:sessionConfig.asrModel,asrDtype:sessionConfig.asrDtype,mtDtype:sessionConfig.mtDtype,mtModel:sessionConfig.mtModel,voiceMode:sessionConfig.voiceMode,backend:$('gpu-note').textContent,durationSec:p.seconds,asrMs:Math.round(result.asrMs),translationMs:Math.round(result.mtMs),rtf:ratio,pitchHz:p.pitchHz,rms:p.rms,firstOutputMs:null,afterPhraseMs:null,ttsMs:null};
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
// Keep the idle signal still. Draw live amplitude only during capture.
let scheduled=false;
function requestWave(){
  if(!scheduled){scheduled=true;requestAnimationFrame(renderWave)}
}
function renderWave(){
  scheduled=false;
  if(loading||document.hidden)return;
  const canvas=ui.wave,box=canvas.getBoundingClientRect();
  if(!box.width||!box.height)return;
  const dpr=Math.min(devicePixelRatio||1,2);
  const w=Math.round(box.width*dpr),h=Math.round(box.height*dpr);
  if(canvas.width!==w||canvas.height!==h){canvas.width=w;canvas.height=h}
  const c=canvas.getContext('2d');
  c.clearRect(0,0,w,h);
  const gap=(ui.mic.offsetWidth/2+28)*dpr;
  const span=w/2-gap;
  const n=Math.max(7,Math.floor(span/((box.width>450?7.3:5.4)*dpr)));
  const step=span/n,bar=step*.54;
  const signal=recording&&performance.now()-lastFrameTime<250;
  for(let side=0;side<2;side++)for(let i=0;i<n;i++){
    const u=(i+.5)/n;
    let amplitude=0;
    if(signal){
      const offset=side?n+i:n-1-i;
      const a=Math.floor(offset*lastFrame.length/(2*n));
      const b=Math.floor((offset+1)*lastFrame.length/(2*n));
      for(let j=a;j<b;j++)amplitude=Math.max(amplitude,Math.abs(lastFrame[j]));
      amplitude=Math.min(.98,Math.sqrt(amplitude)*2.1)*(.5+.5*Math.sin(Math.PI*u));
    }else if(!recording){
      const lobe=(center,width)=>Math.exp(-(((u-center)/width)**2));
      const envelope=.62*lobe(.28,.136)+.34*lobe(.59,.12)+.1*lobe(.8,.09);
      amplitude=envelope*(.72+.24*Math.cos(i*2.35+side)+.12*Math.sin(i*1.1));
    }
    const height=bar+amplitude*(h-bar),x=w/2+(side?1:-1)*(gap+span*u);
    c.fillStyle='rgba(40,114,249,'+((signal?1:.86)*(.25+.75*(1-u*u)))+')';
    c.beginPath();c.roundRect(x-bar/2,(h-height)/2,bar,height,bar/2);c.fill();
  }
  if(recording)requestWave();
}
restorePreferences();
moveSource(source,true);moveTarget(target,true);
updateLabels(true);updateVoice();clearText();requestWave();
new ResizeObserver(requestWave).observe(ui.wave);
document.addEventListener('visibilitychange',requestWave);
ui.swap.onclick=()=>setLang('source',target);
for(const id of ['asr-model','asr-dtype','mt-dtype','mt-model','backend','model-host','voice-mode'])$(id).addEventListener('change',()=>{clearError();$('model-note').textContent='';updateLabels();updateVoice();invalidateIfChanged()});
ui.expr.oninput=()=>$('expression-value').textContent=ui.expr.value+'%';
ui.prepare.onclick=async()=>{
  if(!activeFiles().size){await loadModels();return}
  // A user-opened pack is temporary until the user explicitly saves it.
  loading=true;lockControls(true);ui.mic.disabled=true;
  storageWarning=false;
  try{
    await requestPersistence();
    for(const [name,url] of currentWeights()){
      const blob=session.get(url);
      if(!blob)continue;
      const store=modelStore(name);
      if(!await store.has(url))await store.put(url,new Response(blob));
      if(await store.has(url))session.delete(url);
    }
    if(activeFiles().size){
      storageWarning=true;storageLine.textContent='Some files could not be saved. Keep a copy of the model pack.';
    }else $('pack-note').textContent='Opened weights saved on this device.';
  }finally{loading=false;lockControls(false);ui.mic.disabled=false;updateBudget()}
  if(!storageWarning&&!ready)await loadModels();
};
$('test-translation').onclick=async()=>{
  const text=$('test-text').value.trim();if(!text){$('test-result').textContent='Enter a sentence first.';return}
  if(recording||draining||loading)return;
  const scroll=ui.dialog.scrollTop;
  if(!await loadModels())return;
  if(!ui.dialog.open){ui.dialog.showModal();ui.dialog.scrollTop=scroll}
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
  const data={version:__RELAY_BUILD__,exportedAt:new Date().toISOString(),metrics:benchmark,note:'No audio or transcript is included. First-output latency measured from phrase start; device playback scheduling estimate for PCM.'};
  const url=URL.createObjectURL(new Blob([JSON.stringify(data,null,2)],{type:'application/json'}));const a=document.createElement('a');a.href=url;a.download='relay-benchmark.json';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000)
};
(async()=>{try{const adapter=await navigator.gpu?.requestAdapter();$('gpu-note').textContent=adapter?'WebGPU available · Pocket TTS uses WASM':'WASM available · WebGPU unavailable'}catch{$('gpu-note').textContent='WASM available'}})();
if('speechSynthesis' in window)speechSynthesis.getVoices();
window.addEventListener('pagehide',()=>{++checkId;stopCapture(false);disposeModels()});
window.addEventListener('pageshow',e=>{if(e.persisted){updateBudget(true);requestWave()}});
if('serviceWorker' in navigator&&import.meta.env.PROD)navigator.serviceWorker.register('./sw.js').catch(()=>{});
