const fs = require("fs");
const path = require("path");

const file = path.join(process.cwd(), "server.js");
let s = fs.readFileSync(file, "utf8");

const oldRemove = 'function removePostedLibraryItem(uid,itemId){if(!itemId)return false;const d=readData(uid);let removed=false;for(const type of ["shayari","jokes"]){const idx=d[type].findIndex(x=>x.id===itemId);if(idx>=0){d[type].splice(idx,1);removed=true;break;}}if(removed){delete d.trash;writeData(uid,d);}return removed;}';

const newRemove = `function removePostedLibraryItem(uid,itemId){
 if(!itemId)return false;
 const d=readData(uid);
 let removed=false;
 for(const type of ["shayari","jokes"]){
  const idx=d[type].findIndex(x=>x&&typeof x==="object"&&x.id===itemId);
  if(idx>=0){d[type].splice(idx,1);removed=true;break;}
 }
 if(removed){delete d.trash;writeData(uid,d);}
 return removed;
}`;

if (!s.includes(oldRemove)) {
 console.log("STOP: removePostedLibraryItem exact source not found. No changes made.");
 process.exit(1);
}

const oldManual = 'const manualItems=[...(data.shayari||[]).map(x=>({...x,type:"shayari"})),...(data.jokes||[]).map(x=>({...x,type:"jokes"}))];';

const newManual = `const manualItems=[
 ...(data.shayari||[]).map((x,index)=>({
  id:x&&typeof x==="object"?x.id:null,
  text:typeof x==="string"?x:(x&&typeof x.text==="string"?x.text:""),
  type:"shayari",sourceIndex:index
 })),
 ...(data.jokes||[]).map((x,index)=>({
  id:x&&typeof x==="object"?x.id:null,
  text:typeof x==="string"?x:(x&&typeof x.text==="string"?x.text:""),
  type:"jokes",sourceIndex:index
 }))
].filter(x=>x.text.trim());`;

if (!s.includes(oldManual)) {
 console.log("STOP: manualItems exact source not found. No changes made.");
 process.exit(1);
}

const oldCaption = 'caption=String(chosenItem.text||"");';
const newCaption = 'caption=String(chosenItem.text||"").trim();';

if (!s.includes(oldCaption)) {
 console.log("STOP: manual caption source not found. No changes made.");
 process.exit(1);
}

const oldSuccess = 'if(chosenItem)removePostedLibraryItem(uid,chosenItem.id);';
const newSuccess = `if(chosenItem){
   if(chosenItem.id){
    removePostedLibraryItem(uid,chosenItem.id);
   }else{
    const latest=readData(uid);
    const list=latest[chosenItem.type]||[];
    const idx=list.findIndex(x=>typeof x==="string"
      ?x===chosenItem.text
      :x&&typeof x==="object"&&x.text===chosenItem.text);
    if(idx>=0){list.splice(idx,1);writeData(uid,latest);}
   }
  }`;

if (!s.includes(oldSuccess)) {
 console.log("STOP: successful-post removal source not found. No changes made.");
 process.exit(1);
}

const backup=file+".backup-before-manual-caption-"+Date.now();
fs.copyFileSync(file,backup);

s=s.replace(oldRemove,newRemove);
s=s.replace(oldManual,newManual);
s=s.replace(oldCaption,newCaption);
s=s.replace(oldSuccess,newSuccess);

fs.writeFileSync(file,s);
console.log("PATCH APPLIED");
console.log("Backup:",backup);
