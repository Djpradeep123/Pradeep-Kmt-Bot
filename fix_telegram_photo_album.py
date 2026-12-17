from pathlib import Path

p = Path("server.js")
s = p.read_text(encoding="utf-8")

marker = "const telegramImportModes = new Map();"
if marker not in s:
    raise SystemExit("Import mode marker नहीं मिला। कोई बदलाव नहीं किया।")

if "const telegramPhotoAlbums = new Map();" not in s:
    s = s.replace(marker, marker + "\nconst telegramPhotoAlbums = new Map();", 1)

start = s.find("async function telegramImportPhoto(uid,fileId) {")
end = s.find("async function telegramProcessImportMessage(msg,uid) {", start)

if start < 0 or end < 0:
    raise SystemExit("Photo import function नहीं मिला। कोई बदलाव नहीं किया।")

new_functions = r'''
async function telegramImportPhotoBatch(uid,fileIds,chatId) {
 const dir=galleryDir(uid);
 const knownHashes=new Set();

 // Existing Gallery photos: compare both original and normalized image data.
 for(const name of fs.readdirSync(dir)) {
  if(!/\.(png|jpe?g|webp)$/i.test(name))continue;
  try {
   const raw=fs.readFileSync(path.join(dir,name));
   knownHashes.add(crypto.createHash("sha256").update(raw).digest("hex"));
   const normalized=await normalizeWhatsAppImage(raw);
   knownHashes.add(crypto.createHash("sha256").update(normalized).digest("hex"));
  } catch(e) {
   termLog("WARN","Gallery duplicate scan skipped · "+name+" · "+e.message);
  }
 }

 const d=readData(uid);
 d.settings=d.settings||{};
 d.settings.photoCategories=d.settings.photoCategories||{};

 let added=0,duplicates=0,failed=0;

 for(const fileId of fileIds) {
  try {
   const raw=await telegramDownloadFile(fileId);
   const normalized=await normalizeWhatsAppImage(raw);
   const digest=crypto.createHash("sha256").update(normalized).digest("hex");

   if(knownHashes.has(digest)) {
    duplicates++;
    continue;
   }

   const name=crypto.randomUUID()+".jpg";
   fs.writeFileSync(path.join(dir,name),normalized,{flag:"wx"});
   knownHashes.add(digest);
   d.settings.photoCategories[name]="other";
   added++;
  } catch(e) {
   failed++;
   termLog("WARN","Telegram photo import failed · "+e.message);
  }
 }

 if(added)writeData(uid,d);

 const total=fs.readdirSync(dir).filter(n=>/\.(png|jpe?g|webp)$/i.test(n)).length;

 await telegramApi("sendMessage",{
  chat_id:chatId,
  text:[
   "📸 PHOTO IMPORT REPORT",
   "",
   "📥 Received: "+fileIds.length,
   "✅ Newly Added: "+added,
   "♻️ Duplicate Skipped: "+duplicates,
   "❌ Failed: "+failed,
   "",
   "🖼️ Total Gallery Photos: "+total,
   "",
   "✅ Import complete."
  ].join("\n")
 });
}

async function telegramQueuePhotoImport(msg,uid) {
 const chatId=String(msg.chat.id);
 const photo=msg.photo[msg.photo.length-1];
 const albumId=msg.media_group_id
  ? String(msg.media_group_id)
  : "single:"+String(msg.message_id);
 const key=chatId+":"+albumId;

 let batch=telegramPhotoAlbums.get(key);
 if(!batch) {
  batch={uid,chatId,fileIds:[],timer:null};
  telegramPhotoAlbums.set(key,batch);
 }

 batch.fileIds.push(photo.file_id);
 if(batch.timer)clearTimeout(batch.timer);

 // Telegram sends album items as separate updates; wait for the batch to finish.
 batch.timer=setTimeout(async()=>{
  telegramPhotoAlbums.delete(key);
  try {
   await telegramImportPhotoBatch(batch.uid,batch.fileIds,batch.chatId);
  } catch(e) {
   termLog("ERROR","Telegram photo album report failed · "+e.message);
   try {
    await telegramApi("sendMessage",{
     chat_id:batch.chatId,
     text:"❌ Photo import failed. कृपया दोबारा कोशिश करें।"
    });
   } catch {}
  }
 },1800);

 return true;
}

'''

s = s[:start] + new_functions + s[end:]

branch_start = s.find('if(mode==="photo") {', s.find("async function telegramProcessImportMessage"))
branch_end = s.find('if(mode==="file") {', branch_start)

if branch_start < 0 or branch_end < 0:
    raise SystemExit("Photo message branch नहीं मिली। कोई बदलाव नहीं किया।")

new_branch = '''if(mode==="photo") {
   if(!Array.isArray(msg.photo)||!msg.photo.length) {
    await telegramApi("sendMessage",{chat_id:chatId,text:"🖼️ Gallery से फोटो या कई फोटो का Album भेजें।"});
    return true;
   }
   await telegramQueuePhotoImport(msg,uid);
   return true;
  }
  '''

s = s[:branch_start] + new_branch + s[branch_end:]

p.write_text(s, encoding="utf-8")
print("PATCH APPLIED: Album batching + duplicate scan + single report")
