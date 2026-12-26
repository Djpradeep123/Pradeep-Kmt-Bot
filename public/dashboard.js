/* PRADEEP KMT — mobile home-screen launcher. Original feature handlers and API flows remain the action targets. */
(()=>{"use strict";
const $=(s,r=document)=>r.querySelector(s),state={index:0,track:null,pages:[],drag:null};
const pages=[
{name:"Main Apps",hint:"Swipe left to open more apps",apps:[
["whatsapp","WhatsApp","Connect and pair","◉","#58b99b"],["manual","Manual Posting","Post content","▣","#9b83ed"],["ai","AI Posting","AI publishing","✦","#9d7ee7"],["schedule","Group Posting","Choose groups","♧","#72a8df"],["reply","Auto Reply","Reply controls","↩","#6eb6c6"],["engagement","Auto React","Comments and reactions","♥","#d879a8"],["live","Live Content","Live posting manager","◉","#c49a61"],["settings","Settings","Bot preferences","⚙","#8296c5"]]},
{name:"Content & AI",hint:"Swipe left for more tools",apps:[
["content","Shayari & Jokes","Content library","✍","#c18baa"],["photos","Photo Studio","Photo library","▧","#6fa9d1"],["import","Import Content","Import and export","⇧","#a38be0"],["aiPhoto","AI Photo Content","Captions and formats","✧","#9a82e7"],["gemini","Gemini API","Manage API keys","✦","#7d93e0"],["mood","AI Post Mood","Post mood settings","☾","#c99a6b"]]},
{name:"More Tools",hint:"Swipe right to return",apps:[
["watermark","Watermark","Branding settings","©","#a197d5"],["account","WhatsApp Account","Pairing and status","▣","#64b7b0"],["groups","Group Manager","Group selection","♧","#72a8df"],["sp","SP Posting","Photo queue · Start / Stop","▧","#6fa9d1"],["vc","VC Posting","Media queue · Start / Stop","▶","#72a8df"],["liveControl","Live Content Control","Start / Stop manager","◉","#c49a61"],["automation","Automation","Automation settings","⚙","#9d7ee7"]]}
];
async function refreshCollectionCounts(){
 const request=window.api;if(typeof request!=="function")return;
 const set=(id,value)=>{const el=document.getElementById(id);if(el)el.textContent=String(value);};
 await Promise.allSettled([
  request("/content").then(d=>set("pkStatPostingShayari",(d.shayari||[]).length)),
  request("/live-content-manager").then(d=>set("pkStatLiveContent",Number(d.counts?.total??((d.shayari||[]).length+(d.jokes||[]).length)))),
  request("/gallery").then(d=>set("pkStatPhotos",(d.files||[]).length)),
  request("/media-queues/vc").then(d=>set("pkStatVc",(d.files||[]).length)),
  request("/media-queues/sp").then(d=>set("pkStatSp",(d.files||[]).length))
 ]);
}
window.pkRefreshCollectionCounts=refreshCollectionCounts;
function run(a){
 if(a==="whatsapp"||a==="account"){window.openWA?.();return;}
 if(a==="live"){window.openLiveContentManager?.();return;}
 if(a==="sp"||a==="vc"){window.openMediaQueueApp?.(a);return;}
 if(a==="liveControl"){window.openLiveContentControlApp?.();return;}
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
 let activeQueueCard=null,activeQueuePlaceholder=null;
 const queueApp=document.createElement("div");queueApp.className="pk-queue-app";queueApp.id="pkQueueApp";queueApp.setAttribute("aria-hidden","true");
 queueApp.innerHTML='<section class="pk-queue-app-shell" role="dialog" aria-modal="true" aria-labelledby="pkQueueAppTitle"><header class="pk-queue-app-header"><div><small>PRADEEP KMT · POSTING APP</small><h2 id="pkQueueAppTitle">Posting Queue</h2><p id="pkQueueAppSubtitle">Independent media posting controls</p></div><button type="button" class="pk-queue-app-close" aria-label="Close posting app">×</button></header><div class="pk-queue-app-body"></div></section>';
 app.append(queueApp);
 const queueBody=queueApp.querySelector(".pk-queue-app-body");
 const restoreQueueCard=()=>{if(activeQueueCard&&activeQueuePlaceholder?.parentNode){activeQueuePlaceholder.parentNode.insertBefore(activeQueueCard,activeQueuePlaceholder);activeQueuePlaceholder.remove();}activeQueueCard=null;activeQueuePlaceholder=null;};
 const closeQueueApp=()=>{queueApp.classList.remove("open");queueApp.setAttribute("aria-hidden","true");document.body.classList.remove("pk-modal-open");restoreQueueCard();};
 queueApp.querySelector(".pk-queue-app-close").addEventListener("click",closeQueueApp);
 queueApp.addEventListener("click",e=>{if(e.target===queueApp)closeQueueApp();});
 window.closeMediaQueueApp=closeQueueApp;
 window.openMediaQueueApp=(type)=>{
  const target=document.getElementById(type==="sp"?"spQueueCard":"vcQueueCard");
  if(!target)return;
  restoreQueueCard();
  const title=type==="sp"?"SP Photo Posting":"VC Photo & Video Posting";
  queueApp.querySelector("#pkQueueAppTitle").textContent=title;
  queueApp.querySelector("#pkQueueAppSubtitle").textContent=type==="sp"?"Independent SP photo queue · upload, monitor and control":"Independent VC media queue · photos, videos and watermark";
  const placeholder=document.createComment("PK "+type.toUpperCase()+" queue home");
  target.parentNode.insertBefore(placeholder,target);
  activeQueueCard=target;activeQueuePlaceholder=placeholder;
  target.classList.add("pk-queue-app-card");
  queueBody.replaceChildren(target);
  queueApp.classList.add("open");queueApp.setAttribute("aria-hidden","false");document.body.classList.add("pk-modal-open");
  const loader=window.loadMediaQueue;if(typeof loader==="function")loader(type);
 };
 window.openLiveContentControlApp=()=>{
  window.openLiveContentManager?.();
  requestAnimationFrame(()=>{document.querySelector("#liveContentModal .import-dialog")?.scrollTo({top:0,behavior:"smooth"});});
 };
 const viewport=document.createElement("div");viewport.className="pk-home-viewport";
 const track=document.createElement("div");track.className="pk-home-track";viewport.append(track);state.track=track;
 pages.forEach((g,i)=>{
  const page=document.createElement("section");page.className="pk-home-page";page.setAttribute("aria-label",g.name);page.setAttribute("aria-hidden",i?"true":"false");
  const head=document.createElement("header");head.className="pk-home-head";head.innerHTML='<div><div class="pk-home-kicker">PRADEEP KMT · BOT CONTROL</div><h1>'+g.name+'</h1><p>'+g.hint+'</p></div><div class="pk-page-count">'+(i+1)+' / '+pages.length+'</div>';page.append(head);
  const grid=document.createElement("div");grid.className="pk-app-grid";
  g.apps.forEach(([action,title,desc,icon,color])=>{const b=document.createElement("button");b.type="button";b.className="pk-app-icon-card";b.innerHTML='<span class="pk-app-icon" style="--app-icon-color:'+color+'">'+icon+'</span><strong>'+title+'</strong><small>'+desc+'</small>';b.addEventListener("click",()=>run(action));grid.append(b);});
  page.append(grid);
  if(i===0){
   const stats=document.createElement("section");stats.className="pk-library-stats";stats.innerHTML='<div class="pk-library-stats-head"><div><small>CONTENT LIBRARY</small><h2>Your Collection</h2></div><span>LIVE COUNTS · TAP TO OPEN</span></div><div class="pk-library-stat-grid"><button type="button" class="pk-collection-tile" data-collection="postingShayari"><strong id="pkStatPostingShayari">—</strong><small>Posting Shayari</small><span>Manual / AI content ↗</span></button><button type="button" class="pk-collection-tile" data-collection="liveContent"><strong id="pkStatLiveContent">—</strong><small>Live Content</small><span>Live Manager Shayari + Jokes ↗</span></button><button type="button" class="pk-collection-tile" data-collection="photos"><strong id="pkStatPhotos">—</strong><small>Photos</small><span>Photo Studio ↗</span></button><button type="button" class="pk-collection-tile" data-collection="vc"><strong id="pkStatVc">—</strong><small>VC Media</small><span>Photos + Videos ↗</span></button><button type="button" class="pk-collection-tile" data-collection="sp"><strong id="pkStatSp">—</strong><small>SP Photos</small><span>Separate SP queue ↗</span></button></div>';
   stats.querySelectorAll("[data-collection]").forEach(tile=>tile.addEventListener("click",()=>{const key=tile.dataset.collection;if(key==="postingShayari")window.openFeaturePopup?.("content");else if(key==="liveContent")window.openLiveContentManager?.();else if(key==="photos")window.openFeaturePopup?.("photos");else window.openMediaQueueApp?.(key);}));
   page.append(stats);
   const controls=document.createElement("section");controls.className="pk-posting-controls";controls.innerHTML='<div class="pk-posting-controls-head"><div><small>POSTING CONTROL CENTER</small><h2>Live Posting</h2><p>Manual और AI posting को यहाँ से नियंत्रित करें।</p></div><span class="pk-posting-live-dot"></span></div><div class="pk-posting-mode-grid"><article><div class="pk-mode-heading"><strong>Manual Posting</strong><span id="pkManualState" class="pk-mode-state">● STOPPED</span></div><div class="pk-mode-buttons"><button type="button" id="pkManualStart" class="pk-mode-start">▶ START</button><button type="button" id="pkManualStop" class="pk-mode-stop">■ STOP</button></div></article><article><div class="pk-mode-heading"><strong>AI Posting</strong><span id="pkAiState" class="pk-mode-state">● STOPPED</span></div><div class="pk-mode-buttons"><button type="button" id="pkAiStart" class="pk-mode-start">✦ AI START</button><button type="button" id="pkAiStop" class="pk-mode-stop">■ AI STOP</button></div></article></div><div class="pk-posting-gap"><label for="pkPostInterval"><strong>POSTING GAP</strong><b id="pkPostIntervalValue">0 SEC</b></label><input id="pkPostInterval" type="range" min="0" max="20" step="1" value="0"><div><small>0 sec</small><small>20 sec</small></div></div><p id="pkPostingFeedback" role="status">Posting controls ready.</p>';
   page.append(controls);
   const live= document.createElement("section");live.className="pk-live-control-card";live.innerHTML='<div class="pk-live-control-head"><div><small>LIVE CONTENT MANAGER</small><h2>Live Posting</h2><p>Start, stop और manager खोलें।</p></div><strong id="pkLiveManagerState">● OFF</strong></div><div class="pk-live-control-actions"><button type="button" id="pkLiveStart">▶ START</button><button type="button" id="pkLiveStop">■ STOP</button><button type="button" id="pkLiveOpen">CONTENT MANAGER ↗</button></div><p id="pkLiveControlFeedback">Status loading…</p>';
   page.append(live);
   live.querySelector("#pkLiveStart").addEventListener("click",()=>window.startLivePosterFromDashboard?.());
   live.querySelector("#pkLiveStop").addEventListener("click",()=>window.stopLivePosterSend?.());
   live.querySelector("#pkLiveOpen").addEventListener("click",()=>window.openLiveContentManager?.());
   controls.querySelector("#pkManualStart").addEventListener("click",()=>window.togglePostingMode?.("manual",true));
   controls.querySelector("#pkManualStop").addEventListener("click",()=>window.togglePostingMode?.("manual",false));
   controls.querySelector("#pkAiStart").addEventListener("click",()=>window.togglePostingMode?.("ai",true));
   controls.querySelector("#pkAiStop").addEventListener("click",()=>window.togglePostingMode?.("ai",false));
   const gap=controls.querySelector("#pkPostInterval"),gapValue=controls.querySelector("#pkPostIntervalValue");
   gap.addEventListener("input",()=>{const original=document.getElementById("postInterval");if(original){original.value=gap.value;window.updatePostIntervalLabel?.();window.schedulePostingGapSave?.();}gapValue.textContent=gap.value+" SEC";});
  }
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
 refreshCollectionCounts();
 window.pkUpdateLiveManagerState=(run)=>{
  if(!run)return;const on=!!run.running,stopping=!!run.stopRequested||run.status==="stopping";
  const label=document.getElementById("pkLiveManagerState");if(label){label.textContent=stopping?"● STOPPING":on?"● ON":run.status==="error"?"● ERROR":"● OFF";label.classList.toggle("is-running",on&&!stopping);label.classList.toggle("is-error",run.status==="error");}
  const start=document.getElementById("pkLiveStart"),stop=document.getElementById("pkLiveStop");
  if(start){start.disabled=on||stopping||!!run.workerActive;start.textContent=on?"STARTED ✓":stopping?"WAITING…":"▶ START";}
  if(stop){stop.disabled=!on&&!stopping;stop.textContent=stopping?"STOPPING…":"■ STOP";}
  const feedback=document.getElementById("pkLiveControlFeedback");if(feedback)feedback.textContent=(run.message|| (on?"Live Content Manager is running.":"Live Content Manager is stopped."))+" · Sent "+(run.sent||0)+" / "+(run.total||0);
 };
 window.pkUpdatePostingControls=(manual,ai)=>{
  const set=(id,running)=>{const el=document.getElementById(id);if(el){el.textContent=running?"● RUNNING":"● STOPPED";el.classList.toggle("is-running",running);el.classList.toggle("is-stopped",!running);}};
  set("pkManualState",!!manual);set("pkAiState",!!ai);
  for(const [id,disabled] of [["pkManualStart",!!manual],["pkManualStop",!manual],["pkAiStart",!!ai],["pkAiStop",!ai]]){const el=document.getElementById(id);if(el)el.disabled=disabled;}
 };
 const originalGap=document.getElementById("postInterval"),homeGap=document.getElementById("pkPostInterval"),homeGapValue=document.getElementById("pkPostIntervalValue");
 if(originalGap&&homeGap){homeGap.value=originalGap.value;homeGapValue.textContent=originalGap.value+" SEC";}
}
if(document.readyState==="loading")document.addEventListener("DOMContentLoaded",build,{once:true});else build();
})();