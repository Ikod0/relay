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
    check(el('source-fr').ariaSelected==='true','initial language');
    check(height('source-picker')<3*height('source-fr'),'wheel height');
    check(height('source-en')<height('source-fr'),'wheel perspective');
    check(!el('settings-dialog').open&&!document.querySelector('input[type=checkbox]'),'hidden settings');
    check(!el('prepare').getClientRects().length,'engine hidden');
    el('swap').click();
    check(el('source-en').ariaSelected==='true'&&el('target-fr').ariaSelected==='true','swap');
    el('target-picker').dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowDown'}));
    check(el('target-it').ariaSelected==='true','keyboard');
    el('settings-open').click();
    const modal=el('settings-dialog');
    check(modal.open&&modal.scrollWidth<=modal.clientWidth,'settings size');
    el('settings-close').click();
    check(!modal.open,'close dialog');
    const before=height('audio-stage');
    window.Worker=class {
      postMessage(){ this.onmessage({data:{type:'progress',action:'local',stage:'Whisper small'}}) }
      terminate(){}
    };
    el('settings-open').click();
    el('prepare').click();
    check(!modal.open&&height('progress-box')>0&&height('wave')===0,'loading replaces signal');
    check(el('progress-text').textContent.includes('Reading from device'),'progress message');
    check(height('audio-stage')===before&&fits(),'loading space');
    parent.document.body.dataset.check='passed';
  }catch(e){parent.document.body.dataset.check=e.message}
}
test('compact phone and desktop layouts in Chrome', {skip:chrome?false:'Chrome unavailable'},async t=>{
  const {build}=await import('vite');
  const bundles=await build({logLevel:'error',build:{write:false}});
  const assets=new Map([bundles].flat().flatMap(b=>b.output.map(a=>[a.fileName,a.code??a.source])));
  const page=assets.get('index.html').replace('</body>','<script>addEventListener("DOMContentLoaded",'+browserChecks.toString()+')</script></body>');
  const server=createServer((req,res)=>{
    const path=new URL(req.url,'http://localhost').pathname.slice(1);
    if(!path){
      const size=new URL(req.url,'http://localhost').searchParams;
      const w=Number(size.get('w')),h=Number(size.get('h'));
      res.setHeader('content-type','text/html');
      return res.end('<!doctype html><body><iframe width="'+w+'" height="'+h+'" src="/app?'+w+'"></iframe></body>');
    }
    if(path==='app'){res.setHeader('content-type','text/html');return res.end(page)}
    if(!assets.has(path)){res.writeHead(404);return res.end()}
    res.setHeader('content-type',path.endsWith('.css')?'text/css':'text/javascript');
    res.end(assets.get(path));
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>server.close());
  for(const [w,h] of [[360,740],[1280,900]]){
    const dir=await mkdtemp(join(tmpdir(),'relay-qa-'));
    try{
      const {stdout}=await promisify(execFile)(chrome,[
        '--headless','--disable-gpu','--no-sandbox','--disable-dev-shm-usage','--no-first-run',
        '--user-data-dir='+dir,'--window-size=1440,1000','--dump-dom',
        'http://127.0.0.1:'+server.address().port+'/?w='+w+'&h='+h
      ],{timeout:25000});
      assert.equal(stdout.match(/data-check="([^"]+)"/)?.[1],'passed','Viewport '+w+' '+(stdout.match(/<body[^>]*>/)?.[0]||'missing page'));
    }finally{await rm(dir,{recursive:true,force:true,maxRetries:3})}
  }
});
