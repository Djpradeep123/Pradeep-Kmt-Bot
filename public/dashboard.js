/* Progressive enhancement for the existing bot dashboard. No API or business logic changes. */
(function(){
 "use strict";
 const root=document.documentElement;
 const key="pkmt-dashboard-theme";
 function setTheme(mode){
  const value=mode==="dark"?"dark":"light";
  root.setAttribute("data-ui-theme",value);
  try{localStorage.setItem(key,value);}catch(e){}
  const button=document.getElementById("themeToggleBtn");
  if(button){button.innerHTML=value==="dark"?"☀ <span>Light</span>":"☾ <span>Dark</span>";button.setAttribute("aria-label",value==="dark"?"Switch to light theme":"Switch to dark theme");button.title=value==="dark"?"Light theme":"Dark theme";}
  const meta=document.querySelector('meta[name="theme-color"]');if(meta)meta.content=value==="dark"?"#0b1220":"#f4f6fa";
 }
 window.toggleDashboardTheme=function(){setTheme(root.getAttribute("data-ui-theme")==="dark"?"light":"dark");};
 let initial="light";try{initial=localStorage.getItem(key)||"light";}catch(e){}
 setTheme(initial);
 function enhance(){
  const app=document.getElementById("appView");if(!app)return;
  app.querySelectorAll(".feature-modal").forEach((modal,index)=>{
   modal.dataset.pkWorkspace="true";
   modal.setAttribute("role","presentation");
   const dialog=modal.querySelector(".feature-dialog");
   if(!dialog)return;
   dialog.setAttribute("role","dialog");dialog.setAttribute("aria-modal","true");
   const heading=dialog.querySelector(".feature-head h2");
   if(heading&&!heading.id)heading.id="pkWorkspaceTitle"+index;
   if(heading)dialog.setAttribute("aria-labelledby",heading.id);
   const body=dialog.querySelector(".feature-body");if(body)body.setAttribute("tabindex","0");
   modal.addEventListener("click",event=>{if(event.target===modal&&modal.classList.contains("open"))modal.classList.remove("open");});
  });
  app.querySelectorAll(".import-modal").forEach(modal=>{
   const dialog=modal.querySelector(".import-dialog");if(dialog){dialog.setAttribute("role","dialog");dialog.setAttribute("aria-modal","true");}
  });
  app.querySelectorAll(".overview-action-tile").forEach(tile=>{tile.setAttribute("aria-haspopup","dialog");});
  app.querySelectorAll(".feature-modal .feature-head").forEach(head=>{const close=head.querySelector("button");if(close){close.setAttribute("aria-label","Close workspace");}});
 }
 if(document.readyState==="loading")document.addEventListener("DOMContentLoaded",enhance,{once:true});else enhance();
})();
