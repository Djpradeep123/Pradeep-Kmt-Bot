/* PRADEEP KMT — mobile home-screen launcher. Original feature handlers and API flows remain the action targets. */
(()=>{"use strict";
const $=(s,r=document)=>r.querySelector(s),state={index:0,track:null,pages:[],drag:null};
const pages=[
{name:"Main Apps",hint:"Swipe left to open more apps",apps:[
["whatsapp","WhatsApp","Connect and pair","◉","#58b99b"],["manual","Manual Posting","Post content","▣","#9b83ed"],["ai","AI Posting","AI publishing","✦","#9d7ee7"],["schedule","Group Posting","Choose groups","♧","#72a8df"],["reply","Auto Reply","Reply controls","↩","#6eb6c6"],["engagement","Auto React","Comments and reactions","♥","#d879a8"],["live","Live Content","Live posting manager","◉","#c49a61"],["settings","Settings","Bot preferences","⚙","#8296c5"]]},
{name:"Content & AI",hint:"Swipe left for more tools",apps:[
["content","Shayari & Jokes","Content library","✍","#c18baa"],["photos","Photo Studio","Photo library","▧","#6fa9d1"],["import","Import Content","Import and export","⇧","#a38be0"],["aiPhoto","AI Photo Content","Captions and formats","✧","#9a82e7"],["gemini","Gemini API","Manage API keys","✦","#7d93e0"],["mood","AI Post Mood","Post mood settings","☾","#c99a6b"]]},
{name:"More Tools",hint:"Swipe right to return",apps:[
["watermark","Watermark","Branding settings","©","#a197d5"],["account","WhatsApp Account","Pairing and status","▣","#64b7b0"],["groups","Group Manager","Group selection","♧","#72a8df"],["automation","Automation","Automation settings","⚙","#9d7ee7"]]}
];
function run(a){
 if(a==="whatsapp"||a==="account"){window.openWA?.();return;}
 if(a==="live"){window.openLiveContentManager?.();return;}
 if(a==="gemini"){window.openGeminiApp?.();return;}
 if(a==="import"){window.openImportModal?.();return;}
 if(a==="aiPhoto"){window.openFeaturePopup?.("aiPhotoContentSection");return;}
 if(a==="content"||a==="photos"){window.openFeaturePopup?.(a);return;}
 if(a==="mood"){window.openAiMoodModal?.();return;}
 if(a==="settings"){window.openFeaturePopup?.("settings");return;}
 if(a==="automation"){window.openFeaturePopup?.("automation");return;}
 if(a==="groups"){window.openToolCard?.("schedule");return;}
 if(["manual","ai","schedule","reply","engagement","gemini","watermark"].includes(a)){window.openToolCard?.(a);}
}
function build(){
 const app=$("#appView"),main=$("main.wrap",app),oldNav=$(".agency-dashboard-nav",app);
 if(!app||!main||!oldNav||state.track)return;
 const gemini=$("#geminiAdminBox");
 const geminiModal=document.createElement("div");geminiModal.className="pk-gemini-modal";geminiModal.id="pkGeminiModal";geminiModal.setAttribute("aria-hidden","true");
 geminiModal.innerHTML='<div class="pk-gemini-dialog" role="dialog" aria-modal="true" aria-labelledby="pkGeminiTitle"><header class="pk-gemini-head"><div><small>AI SERVICES · CONTROL CENTER</small><h2 id="pkGeminiTitle">Gemini API Manager</h2><p>Manage and verify your API keys</p></div><button type="button" class="pk-gemini-close" aria-label="Close Gemini API Manager">×</button></header><div class="pk-gemini-body"></div></div>';
 geminiModal.querySelector(".pk-gemini-close").addEventListener("click",()=>window.closeGeminiApp());
 geminiModal.addEventListener("click",e=>{if(e.target===geminiModal)window.closeGeminiApp();});
 if(gemini){geminiModal.querySelector(".pk-gemini-body").append(gemini);gemini.classList.add("pk-gemini-embedded");}
 app.append(geminiModal);
 window.openGeminiApp=()=>{geminiModal.classList.add("open");geminiModal.setAttribute("aria-hidden","false");document.body.classList.add("pk-modal-open");};
 window.closeGeminiApp=()=>{geminiModal.classList.remove("open");geminiModal.setAttribute("aria-hidden","true");document.body.classList.remove("pk-modal-open");};
 const viewport=document.createElement("div");viewport.className="pk-home-viewport";
 const track=document.createElement("div");track.className="pk-home-track";viewport.append(track);state.track=track;
 pages.forEach((g,i)=>{
  const page=document.createElement("section");page.className="pk-home-page";page.setAttribute("aria-label",g.name);page.setAttribute("aria-hidden",i?"true":"false");
  const head=document.createElement("header");head.className="pk-home-head";head.innerHTML='<div><div class="pk-home-kicker">PRADEEP KMT · BOT CONTROL</div><h1>'+g.name+'</h1><p>'+g.hint+'</p></div><div class="pk-page-count">'+(i+1)+' / '+pages.length+'</div>';page.append(head);
  const grid=document.createElement("div");grid.className="pk-app-grid";
  g.apps.forEach(([action,title,desc,icon,color])=>{const b=document.createElement("button");b.type="button";b.className="pk-app-icon-card";b.innerHTML='<span class="pk-app-icon" style="--app-icon-color:'+color+'">'+icon+'</span><strong>'+title+'</strong><small>'+desc+'</small>';b.addEventListener("click",()=>run(action));grid.append(b);});
  page.append(grid);
  if(i===0){
   const tracker=document.createElement("section");tracker.className="pk-photo-tracker";tracker.id="pkPhotoPostingTracker";
   tracker.innerHTML='<div class="pk-photo-tracker-top"><div><small>LIVE PHOTO POSTING</small><h2>Photo Posting Tracker</h2><p>Current WhatsApp photo session</p></div><span class="pk-photo-tracker-icon">▧</span></div><div class="pk-photo-tracker-stats"><div><strong id="pkPhotoTotal">0</strong><small>Total Photos</small></div><div><strong id="pkPhotoPosted">0</strong><small>Posted</small></div><div><strong id="pkPhotoRemaining">0</strong><small>Remaining</small></div></div><div class="pk-photo-progress"><span id="pkPhotoProgressFill"></span></div><div class="pk-photo-tracker-foot"><span id="pkPhotoProgressText">0% completed</span><span id="pkPhotoSessionState">Waiting for session</span></div>';
   page.append(tracker);
  }
  track.append(page);state.pages.push(page);
 });
 const parking=document.createElement("div");parking.hidden=true;parking.id="pkLegacyDashboardParking";parking.setAttribute("aria-hidden","true");
 Array.from(main.children).forEach(n=>{if(n.tagName!=="STYLE"&&n.tagName!=="SCRIPT"&&n.tagName!=="LINK")parking.append(n);});
 main.replaceChildren(viewport,parking);oldNav.remove();
 const go=n=>{state.index=Math.max(0,Math.min(pages.length-1,n));track.style.transform="translate3d("+(-100*state.index)+"%,0,0)";state.pages.forEach((p,i)=>p.setAttribute("aria-hidden",i===state.index?"false":"true"));};
 window.appNavigate=s=>go(({home:0,whatsapp:0,automation:0,content:1,photos:1,aiPhotoContentSection:1,geminiAdminBox:1,settings:2})[s]??0);
 let touch=null;viewport.addEventListener("touchstart",e=>{if(e.touches.length===1)touch={x:e.touches[0].clientX,y:e.touches[0].clientY};},{passive:true});
 viewport.addEventListener("touchend",e=>{if(!touch||!e.changedTouches.length)return;const dx=e.changedTouches[0].clientX-touch.x,dy=e.changedTouches[0].clientY-touch.y;touch=null;if(Math.abs(dx)>55&&Math.abs(dx)>Math.abs(dy)*1.2)go(state.index+(dx<0?1:-1));},{passive:true});
 viewport.addEventListener("pointerdown",e=>{if(e.pointerType==="mouse"&&e.button===0&&!e.target.closest("button,a,input,textarea,select"))state.drag={x:e.clientX,y:e.clientY};});
 viewport.addEventListener("pointerup",e=>{if(!state.drag)return;const dx=e.clientX-state.drag.x,dy=e.clientY-state.drag.y;state.drag=null;if(Math.abs(dx)>65&&Math.abs(dx)>Math.abs(dy)*1.2)go(state.index+(dx<0?1:-1));});
 document.addEventListener("keydown",e=>{if(e.key==="Escape"&&geminiModal.classList.contains("open")){window.closeGeminiApp();return;}if(/INPUT|TEXTAREA|SELECT/.test(document.activeElement?.tagName||""))return;if(e.key==="ArrowRight")go(state.index+1);if(e.key==="ArrowLeft")go(state.index-1);});
 go(0);
}
if(document.readyState==="loading")document.addEventListener("DOMContentLoaded",build,{once:true});else build();
})();