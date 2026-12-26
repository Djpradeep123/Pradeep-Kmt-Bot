/* New app-style screen shell; existing feature nodes, IDs, handlers and APIs stay intact. */
(()=>{"use strict";
const $=(s,r=document)=>r.querySelector(s), state={i:0,p:[],track:null,drag:null};
const defs=[
{id:"home",name:"Home",title:"Command Center",desc:"Live overview and posting operations",icon:"⌂",nodes:["overview","appStatsScreen"]},
{id:"whatsapp",name:"WhatsApp",title:"WhatsApp",desc:"Connection, pairing and group access",icon:"◉",nodes:[]},
{id:"automation",name:"Automation",title:"Automation Studio",desc:"Posting, replies and engagement rules",icon:"◷",nodes:["automation"]},
{id:"content",name:"Content",title:"Content Library",desc:"Shayari, jokes, photos and media queues",icon:"▧",nodes:["content","photos"]},
{id:"ai",name:"AI",title:"AI Control Center",desc:"Gemini and AI generation settings",icon:"✦",nodes:["aiPhotoContentSection","geminiAdminBox","aiMoodControl"]},
{id:"settings",name:"Settings",title:"Settings",desc:"Preferences and account configuration",icon:"⚙",nodes:["settings","appProfileScreen"]}
];
function build(){
 const app=$("#appView"),main=$("main.wrap",app),oldNav=$(".agency-dashboard-nav",app);if(!app||!main||!oldNav||state.track)return;
 const original=Array.from(main.children),byId=id=>original.find(n=>n.id===id)||$("#"+id,main);
 const viewport=document.createElement("div");viewport.className="pk-viewport";
 const track=document.createElement("div");track.className="pk-track";viewport.append(track);state.track=track;
 defs.forEach((d,i)=>{
  const page=document.createElement("section");page.className="pk-screen";page.setAttribute("aria-label",d.title);page.setAttribute("aria-hidden",i?"true":"false");
  const head=document.createElement("header");head.className="pk-screen-head";head.innerHTML='<span class="pk-screen-symbol">'+d.icon+'</span><div><small>PRADEEP KMT · CONTROL STUDIO</small><h1>'+d.title+'</h1><p>'+d.desc+'</p></div>';page.append(head);
  if(d.id==="whatsapp"){
   const panel=document.createElement("div");panel.className="pk-action-panel";panel.innerHTML='<small>ACCOUNT & CONNECTION</small><h2>WhatsApp connection</h2><p id="pkWaStatus">Live account status is shown in the existing account panel.</p><div class="pk-action-grid"><button type="button" data-pk="connect"><b>◉ Connection & Pairing</b><small>Open existing WhatsApp connection controls</small><strong>Open controls ›</strong></button><button type="button" data-pk="groups"><b>♧ Group Selection</b><small>Open existing group selection</small><strong>Manage groups ›</strong></button><button type="button" data-pk="reply"><b>☷ Reply Groups</b><small>Open existing Auto Reply group settings</small><strong>Configure ›</strong></button></div>';
   panel.addEventListener("click",e=>{const a=e.target.closest("[data-pk]")?.dataset.pk;if(a==="connect")originalOpenWA?.();if(a==="groups"||a==="reply"){window.openFeaturePopup?.("automation");setTimeout(()=>$("#"+(a==="groups"?"postGroups":"replyGroups"))?.scrollIntoView({behavior:"smooth",block:"start"}),250);}});page.append(panel);
  }
  d.nodes.forEach(id=>{const n=byId(id);if(n){n.hidden=false;n.style.removeProperty("display");n.classList.remove("app-secondary-screen","app-screen");page.append(n);}});if(d.id==="ai"){const mood=document.createElement("button");mood.type="button";mood.className="pk-mood-launch";mood.textContent="✦  AI Post Mood Control  ›";mood.addEventListener("click",()=>window.openAiMoodModal?.());page.insertBefore(mood,page.children[1]||null);}
  track.append(page);state.p.push(page);
 });
 const assigned=new Set(defs.flatMap(d=>d.nodes));
 original.forEach(n=>{if(!assigned.has(n.id)&&n.parentNode===main&&n.tagName!=="STYLE"&&n.tagName!=="SCRIPT"&&n.tagName!=="LINK")state.p[0].append(n);});
 main.replaceChildren(viewport);
 const nav=document.createElement("nav");nav.className="pk-nav";nav.setAttribute("aria-label","Dashboard screens");
 nav.innerHTML=defs.map((d,i)=>'<button type="button" data-pk-index="'+i+'" class="'+(!i?"active":"")+'"><span>'+d.icon+'</span><small>'+d.name+'</small></button>').join("");
 const dots=document.createElement("div");dots.className="pk-dots";dots.innerHTML=defs.map((d,i)=>'<button type="button" data-pk-index="'+i+'" aria-label="Go to '+d.name+'"></button>').join("");
 app.append(nav,dots);
 const go=(n,animate=true)=>{state.i=Math.max(0,Math.min(defs.length-1,n));track.style.transition=animate?"transform .42s cubic-bezier(.22,.75,.2,1)":"none";track.style.transform="translate3d("+(-100*state.i)+"%,0,0)";state.p.forEach((p,i)=>p.setAttribute("aria-hidden",i===state.i?"false":"true"));nav.querySelectorAll("button").forEach((b,i)=>b.classList.toggle("active",i===state.i));dots.querySelectorAll("button").forEach((b,i)=>b.classList.toggle("active",i===state.i));state.p[state.i].scrollTop=0;};
 nav.addEventListener("click",e=>{const b=e.target.closest("[data-pk-index]");if(b)go(+b.dataset.pkIndex);});dots.addEventListener("click",e=>{const b=e.target.closest("[data-pk-index]");if(b)go(+b.dataset.pkIndex);});
 oldNav.remove();
 const originalOpenWA=window.openWA;
 window.appNavigate=s=>go(({home:0,whatsapp:1,automation:2,content:3,photos:3,importResultsSection:3,aiPhotoContentSection:4,geminiAdminBox:4,aiMoodControl:4,settings:5,stats:0,profile:5})[s]??0);
 window.openWA=()=>{go(1);if(typeof originalOpenWA==="function")originalOpenWA();};
 const originalOpenToolCard=window.openToolCard;window.openToolCard=function(id){if(id==="gemini"){go(4);return;}if(typeof originalOpenToolCard==="function")return originalOpenToolCard(id);};
 let touch=null;viewport.addEventListener("touchstart",e=>{if(e.touches.length===1)touch={x:e.touches[0].clientX,y:e.touches[0].clientY};},{passive:true});
 viewport.addEventListener("touchend",e=>{if(!touch||!e.changedTouches.length)return;const dx=e.changedTouches[0].clientX-touch.x,dy=e.changedTouches[0].clientY-touch.y;touch=null;if(Math.abs(dx)>65&&Math.abs(dx)>Math.abs(dy)*1.25)go(state.i+(dx<0?1:-1));},{passive:true});
 viewport.addEventListener("pointerdown",e=>{if(e.pointerType==="mouse"&&e.button===0&&!e.target.closest("button,a,input,textarea,select"))state.drag={x:e.clientX,y:e.clientY};});
 viewport.addEventListener("pointerup",e=>{if(!state.drag)return;const dx=e.clientX-state.drag.x,dy=e.clientY-state.drag.y;state.drag=null;if(Math.abs(dx)>75&&Math.abs(dx)>Math.abs(dy)*1.3)go(state.i+(dx<0?1:-1));});
 document.addEventListener("keydown",e=>{if(/INPUT|TEXTAREA|SELECT/.test(document.activeElement?.tagName||""))return;if(e.key==="ArrowRight")go(state.i+1);if(e.key==="ArrowLeft")go(state.i-1);});
 go(0,false);
}
let originalOpenWA=null;
function init(){originalOpenWA=window.openWA;build();}
if(document.readyState==="loading")document.addEventListener("DOMContentLoaded",init,{once:true});else init();
})();