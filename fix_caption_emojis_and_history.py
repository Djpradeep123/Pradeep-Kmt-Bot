from pathlib import Path
import shutil, time, sys

p = Path("server.js")
s = p.read_text()

def rep(old, new, label):
    global s
    n = s.count(old)
    if n != 1:
        sys.exit(f"STOP: {label}: expected 1 match, found {n}. No changes saved.")
    s = s.replace(old, new, 1)
    print("OK:", label)

rep(
'''    caption=String(reviewed||draft).trim();
    if(!caption)caption=draft;
    termLog("INFO","AI caption drafted and quality-reviewed · "+aiCaptionType+" · user "+uid);''',
'''    caption=String(reviewed||draft).trim();
    if(!caption)caption=draft;

    // Compare against the user's recent AI captions to reduce repetition.
    const historyData=readData(uid);
    const history=Array.isArray(historyData.settings?.autoPosting?.aiCaptionHistory)
      ?historyData.settings.autoPosting.aiCaptionHistory:[];
    const normalizeCaption=value=>String(value||"").toLowerCase()
      .replace(/[^\\\\p{L}\\\\p{N}]+/gu," ").trim();
    const currentKey=normalizeCaption(caption);
    const isRepeated=history.some(item=>{
      const oldKey=normalizeCaption(item);
      if(!oldKey||!currentKey)return false;
      if(oldKey===currentKey)return true;
      const a=new Set(oldKey.split(/\\\\s+/));
      const b=new Set(currentKey.split(/\\\\s+/));
      let common=0;
      for(const word of a)if(b.has(word))common++;
      return common/Math.max(a.size,b.size)>=0.82;
    });

    if(isRepeated){
      termLog("WARN","Similar recent AI caption detected; requesting a fresh version · "+aiCaptionType);
      const uniquePrompt="Write a completely different version for this exact photo. Do not reuse the wording, opening, emotional idea, joke setup or punchline from the recent captions below. Focus on a different visible detail or a genuinely different angle. Keep the same content type and natural Hindi quality. Return only the new caption.\\\\n\\\\nRecent captions to avoid:\\\\n"+history.slice(-12).join("\\\\n---\\\\n")+"\\\\n\\\\nCaption to replace:\\\\n"+caption;
      try{
        const alternate=String(await geminiText(uid,uniquePrompt,buf,mimeFrom(photo))||"").trim();
        if(alternate)caption=alternate;
      }catch(uniqueError){
        termLog("WARN","Fresh-caption retry unavailable; keeping reviewed caption · "+uniqueError.message);
      }
    }

    // Apply the requested category-specific emoji after every two words.
    caption=addEmojiAfterWordPairs(caption,aiCaptionType);
    termLog("INFO","AI caption quality-reviewed, checked for repetition and emoji-formatted · "+aiCaptionType+" · user "+uid);''',
"duplicate check and category emojis"
)

rep(
''' if(sent>0){
  if(mode==="ai"&&aiAdvanceTurn){''',
''' if(sent>0){
  if(mode==="ai"&&!aiCaptionVerbatim){
   const historySaved=readData(uid);
   historySaved.settings=historySaved.settings||{};
   historySaved.settings.autoPosting=historySaved.settings.autoPosting||{};
   const captionHistory=Array.isArray(historySaved.settings.autoPosting.aiCaptionHistory)
     ?historySaved.settings.autoPosting.aiCaptionHistory:[];
   captionHistory.push(caption);
   historySaved.settings.autoPosting.aiCaptionHistory=captionHistory.slice(-30);
   writeData(uid,historySaved);
  }
  if(mode==="ai"&&aiAdvanceTurn){''',
"save last 30 successful AI captions"
)

backup=Path("server.js.backup-emojis-history-"+time.strftime("%Y%m%d-%H%M%S"))
shutil.copy2(p,backup)
p.write_text(s)
print("PATCH APPLIED")
print("Category emojis restored after every two words for generated captions.")
print("Recent 30 successful AI captions will be checked for repetition.")
print("Exact meme text remains unchanged.")
print("Backup:",backup)
