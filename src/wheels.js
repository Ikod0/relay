import {LANGS} from './core.js';

// Draw the flags locally, including on devices without emoji flag glyphs.
export function flag(id) {
  const shape = id==='en'
    ? '<path fill="#183B88" d="M0 0h36v24H0z"/><path stroke="white" stroke-width="5" d="m0 0 36 24M0 24 36 0"/><path stroke="#d92946" stroke-width="2" d="m0 0 36 24M0 24 36 0"/><path stroke="white" stroke-width="8" d="M18 0v24M0 12h36"/><path stroke="#d92946" stroke-width="4.5" d="M18 0v24M0 12h36"/>'
    : '<path fill="white" d="M0 0h36v24H0z"/><path fill="'+(id==='fr'?'#153ca7':'#07955e')+'" d="M0 0h12v24H0z"/><path fill="'+(id==='fr'?'#f13349':'#da3243')+'" d="M24 0h12v24H24z"/>';
  return '<svg class="flag" aria-hidden="true" viewBox="0 0 36 24">'+shape+'</svg>';
}

const count=LANGS.length;
const wrap=n=>((n%count)+count)%count;
export const offset=(index,phase)=>wrap(index-phase+count/2)-count/2;
export const selected=phase=>LANGS[wrap(Math.round(phase))].id;

// Phase is measured in rows. Each option follows the circumference of
// the same horizontal cylinder, including while the pointer is moving.
export function makeWheel(el,id,onSelect) {
  let phase=0,goal=0,animation=0,drag=null,scrollUntil=0;
  const reduced=matchMedia('(prefers-reduced-motion: reduce)');
  const items=LANGS.map(lang=>{
    const item=document.createElement('button');
    item.type='button';
    item.tabIndex=-1;
    item.id=id+'-'+lang.id;
    item.setAttribute('role','option');
    item.className='wheel-option';
    item.innerHTML=flag(lang.id)+'<span>'+lang.name+'</span>';
    el.append(item);
    return item;
  });
  const locked=()=>el.getAttribute('aria-disabled')==='true';
  function paint() {
    items.forEach((item,i)=>{
      const distance=offset(i,phase);
      const angle=distance*.97;
      const front=Math.max(0,Math.cos(angle));
      const size=.68+.32*front;
      const y=Math.sin(angle)*51;
      const tilt=-angle*.74*180/Math.PI;
      item.style.transform='translateY('+y+'px) rotateX('+tilt+'deg) scale('+size+')';
      item.style.opacity=String(Math.max(0,(front-.115)/.885));
      item.style.zIndex=String(Math.round(front*100));
    });
  }
  function move(value,instant=false){
    cancelAnimationFrame(animation);
    drag=null;
    const i=LANGS.findIndex(l=>l.id===value);
    goal=phase+offset(i,phase);
    el.setAttribute('aria-activedescendant',items[i].id);
    items.forEach((item,k)=>item.setAttribute('aria-selected',String(k===i)));
    const from=phase,start=performance.now();
    function frame(t){
      const progress=instant||reduced.matches?1:Math.min(1,Math.max(0,(t-start)/235));
      phase=goal+(from-goal)*(1-progress)**3;
      paint();
      if(progress<1)animation=requestAnimationFrame(frame);
    }
    frame(start);
  }
  function choose(i){if(!locked())onSelect(selected(i))}
  el.addEventListener('keydown',e=>{
    const dest={ArrowUp:goal-1,ArrowDown:goal+1,Home:0,End:count-1};
    if(Object.hasOwn(dest,e.key)){e.preventDefault();choose(dest[e.key]);}
  });
  el.addEventListener('wheel',e=>{
    if(locked()||!e.deltaY||e.ctrlKey)return;
    e.preventDefault();
    const t=performance.now();
    if(t>scrollUntil)choose(goal+Math.sign(e.deltaY));
    scrollUntil=t+95;
  },{passive:false});
  el.addEventListener('pointerdown',e=>{
    if(locked()||!e.isPrimary||e.button!==0)return;
    cancelAnimationFrame(animation);
    const clicked=items.indexOf(e.target.closest('.wheel-option'));
    drag={id:e.pointerId,y:e.clientY,from:phase,clicked,moved:false};
    el.setPointerCapture(e.pointerId);
  });
  el.addEventListener('pointermove',e=>{
    if(!drag||drag.id!==e.pointerId||locked())return;
    const dy=drag.y-e.clientY;
    if(Math.abs(dy)>4)drag.moved=true;
    if(drag.moved){phase=drag.from+dy/48;paint()}
  });
  el.addEventListener('pointerup',e=>{
    if(!drag||drag.id!==e.pointerId)return;
    const {clicked,moved}=drag;drag=null;
    if(locked()){move(selected(goal));return}
    choose(moved?phase:clicked>=0?clicked:goal);
  });
  el.addEventListener('lostpointercapture',e=>{
    if(drag?.id===e.pointerId)move(selected(goal));
  });
  // Screen readers may dispatch click without a preceding pointer event.
  el.addEventListener('click',e=>{
    const i=items.indexOf(e.target.closest('.wheel-option'));
    if(e.detail===0&&i!==-1)choose(i);
  });
  return move;
}
