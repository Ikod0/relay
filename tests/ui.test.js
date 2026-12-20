import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync} from 'node:fs';
import {mkdtemp,rm} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {offset,selected} from '../src/wheels.js';

test('drums roll through the shortest arc, including the wraparound',()=>{
  assert.equal(offset(2,0),-1);
  assert.equal(offset(0,2),1);
  assert.equal(selected(-1),'it');
  assert.equal(selected(3),'en');
  assert.equal(selected(7.7),'it');
  for(let i=-6;i<=6;i++){
    assert.equal(selected(i+0.4),selected(i));
    assert.equal(offset((i+6)%3,i),0);
  }
});

// Check the built HTML with the Chrome provided by the Pages runner.
// Stub the model worker so this test never downloads weights or records audio.
const chrome=[process.env.CHROMIUM_PATH,'/usr/bin/google-chrome','/usr/lib/chromium/chromium'].find(p=>p&&existsSync(p));
function browserChecks(){
  const check=(ok,name)=>{if(!ok)throw Error(name)};
  const el=id=>document.getElementById(id);
  const height=id=>el(id).getBoundingClientRect().height;
  const fits=()=>document.documentElement.scrollWidth<=innerWidth;
  try {
    check(innerWidth===Number(location.search.slice(1)),'viewport');
    check(fits(),'horizontal overflow');
    const build=el('build-number');
    check(/^v\d+\.\d+\.\d+/.test(build.textContent)&&build.getBoundingClientRect().right===document.documentElement.clientWidth,'build number at right');
    build.click();build.click();
    check(el('developer-options').hidden,'double tap stays off');
    build.click();
    check(!el('developer-options').hidden&&build.getAttribute('aria-pressed')==='true','dev mode on');
    build.click();build.click();build.click();
    check(el('developer-options').hidden&&build.getAttribute('aria-pressed')==='false','dev mode off');
    check(el('source-fr').ariaSelected==='true','initial language');
    check(el('mt-model').value==='marian','smaller default model');
    check(el('asr-model').value==='base'&&el('download-budget').textContent.includes('333 MB'),'lightweight defaults');
    check(height('source-picker')<3*height('source-fr'),'wheel height');
    check(height('source-en')<height('source-fr'),'wheel perspective');
    const neighbor=new DOMMatrix(getComputedStyle(el('source-en')).transform);
    check(Math.abs(neighbor.a-neighbor.d)<0.001,'uniform wheel scaling');
    check(!el('settings-dialog').open&&!document.querySelector('input[type=checkbox]'),'hidden settings');
    check(!el('prepare').getClientRects().length,'engine hidden');
    el('swap').click();
    check(el('source-en').ariaSelected==='true'&&el('target-fr').ariaSelected==='true','swap');
    el('target-picker').dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowDown'}));
    check(el('target-it').ariaSelected==='true','keyboard');
    el('settings-open').click();
    const modal=el('settings-dialog');
    check(modal.open&&modal.scrollWidth<=modal.clientWidth,'settings size');
    el('asr-model').value='small';
    el('asr-model').dispatchEvent(new Event('change'));
    check(el('download-budget').textContent.includes('505 MB'),'larger recognition model');
    el('lightweight').click();
    check(el('asr-model').value==='base'&&el('voice-mode').value==='pocket','keep voice matching');
    el('settings-close').click();
    check(!modal.open,'close dialog');
    const before=height('audio-stage');
    window.Worker=class {
      postMessage(){ this.onmessage({data:{type:'progress',action:'local',url:'https://example.org/a.onnx',stage:'Whisper Base'}}) }
      terminate(){}
    };
    el('settings-open').click();
    el('prepare').click();
    check(!modal.open&&height('progress-box')>0&&height('wave')===0,'loading replaces signal');
    check(el('progress-text').textContent.includes('Reading from device'),'progress message');
    check(el('progress-num').textContent==='8%'&&el('progress').value===8,'file progress');
    check(el('progress-num').getBoundingClientRect().top>el('progress').getBoundingClientRect().bottom,'percentage below bar');
    const positions=()=>['progress','progress-num'].map(id=>el(id).getBoundingClientRect().top);
    el('progress-text').textContent='Loading';
    const single=positions();
    el('progress-text').innerHTML='Downloading · MarianMT<br>decoder';
    check(positions().every((top,i)=>top===single[i]),'stable loading bar and percentage');
    check(height('audio-stage')===before&&fits(),'loading space');
    parent.document.body.dataset.check='passed';
  }catch(e){parent.document.body.dataset.check=e.message}
}
function startupChecks(){
  const mode=location.search.slice(1),workers=[];
  localStorage.setItem('relay.preferences.v1',JSON.stringify({mtModel:'nllb',asrModel:'small'}));
  Object.defineProperty(window,'indexedDB',{value:null});
  Object.defineProperty(navigator,'storage',{value:null});
  caches.open=async()=>({match:async url=>['partial','blocked'].includes(mode)&&url.includes('encoder_model')?undefined:new Response('saved')});
  window.Worker=class {
    constructor(){workers.push(this)}
    postMessage(data){this.request=data}
    terminate(){this.closed=true}
  };
  window.AudioContext=class {state='running'};
  let requests=0,released=0;
  Object.defineProperty(navigator,'permissions',{value:{query:async()=>{
    if(mode==='denied')throw new TypeError('Unsupported permission');
    return {state:mode==='blocked'?'denied':'prompt'};
  }}});
  Object.defineProperty(navigator,'mediaDevices',{value:{getUserMedia(){
    requests++;
    if(mode==='blocked')return Promise.resolve({getTracks:()=>[{stop(){released++}}]});
    if(mode==='denied')return Promise.reject(new DOMException('Permission denied','NotAllowedError'));
    return new Promise(()=>{});
  }}});
  async function settle(){for(let i=0;i<12;i++)await Promise.resolve()}
  const el=id=>document.getElementById(id);
  const check=(ok,name)=>{if(!ok)throw Error(name)};
  addEventListener('DOMContentLoaded',async()=>{
    try{
      check(el('mt-model').value==='nllb'&&el('asr-model').value==='small','saved model preference');
      check(!requests&&!el('mic').disabled&&!el('swap').disabled,'idle controls');
      if(mode==='blocked'){
        el('mic').click();
        await settle();
        check(!requests&&!workers.length&&!el('mic').disabled&&!el('prepare').disabled,'blocked before download');
        check(el('alert').textContent.includes('Microphone access is blocked'),'blocked guidance');
        el('settings-open').click();
        el('check-mic').click();
        await settle();
        check(requests===1&&released===1&&!workers.length&&el('mic-state').textContent.includes('confirmed'),'direct mic check releases track');
      }else if(mode==='partial'){
        check(!workers.length&&el('download-budget').textContent.includes('7 of 9'),'partial cache');
      }else{
        check(workers.length===1&&workers[0].request.type==='load','warm start');
        if(mode==='switch'){
          el('swap').click();
          check(workers[0].closed,'cancel outdated preparation');
        }else{
          el('mic').click();
          await settle();
          check(workers.length===1&&el('mic').disabled,'reuse pending preparation');
          workers[0].onmessage({data:{id:1,type:'result',result:{backend:'wasm'}}});
          await Promise.resolve();
          check(workers.length===2&&!requests,'wait for voice');
          workers[1].onmessage({data:{type:'bundle_loaded',sampleRate:24000}});
          await settle();
          check(requests===1,'mic requested once');
          if(mode==='denied'){
            check(!el('alert').hidden&&el('alert').textContent.includes('Models are ready'),'permission after loading');
            check(!el('mic').disabled&&!el('swap').disabled,'retry enabled');
            el('mic').click();
            await settle();
            check(requests===2&&workers.length===2&&!workers.some(w=>w.closed),'retry keeps both models');
          }
        }
      }
      parent.document.body.dataset.check='passed';
    }catch(e){parent.document.body.dataset.check=e.message}
  });
}
test('compact phone and desktop layouts and cached startup in Chrome', {skip:chrome?false:'Chrome unavailable'},async t=>{
  const {build}=await import('vite');
  const bundles=await build({logLevel:'error',build:{write:false}});
  const assets=new Map([bundles].flat().flatMap(b=>b.output.map(a=>[a.fileName,a.code??a.source])));
  const page=assets.get('index.html').replace('</body>','<script>addEventListener("DOMContentLoaded",'+browserChecks.toString()+')</script></body>');
  const startup=assets.get('index.html').replace('</body>','<script>('+startupChecks.toString()+')()</script></body>');
  const server=createServer((req,res)=>{
    const path=new URL(req.url,'http://localhost').pathname.slice(1);
    if(!path){
      const size=new URL(req.url,'http://localhost').searchParams;
      const w=Number(size.get('w')),h=Number(size.get('h'));
      res.setHeader('content-type','text/html');
      return res.end('<!doctype html><body><iframe width="'+w+'" height="'+h+'" src="/app?'+(size.get('mode')||w)+'"></iframe></body>');
    }
    if(path==='app'){res.setHeader('content-type','text/html');return res.end(/^\/app\?\d/.test(req.url)?page:startup)}
    if(!assets.has(path)){res.writeHead(404);return res.end()}
    res.setHeader('content-type',path.endsWith('.css')?'text/css':'text/javascript');
    res.end(assets.get(path));
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>server.close());
  for(const [w,h,mode=''] of [[360,740],[1280,900],[360,740,'partial'],[360,740,'switch'],[360,740,'join'],[360,740,'blocked'],[360,740,'denied']]){
    const dir=await mkdtemp(join(tmpdir(),'relay-qa-'));
    try{
      const {stdout}=await promisify(execFile)(chrome,[
        '--headless','--disable-gpu','--no-sandbox','--disable-dev-shm-usage','--no-first-run',
        '--user-data-dir='+dir,'--window-size=1440,1000','--dump-dom',
        'http://127.0.0.1:'+server.address().port+'/?w='+w+'&h='+h+'&mode='+mode
      ],{timeout:25000});
      assert.equal(stdout.match(/data-check="([^"]+)"/)?.[1],'passed','Viewport '+w+' '+(stdout.match(/<body[^>]*>/)?.[0]||'missing page'));
    }finally{await rm(dir,{recursive:true,force:true,maxRetries:3})}
  }
});
