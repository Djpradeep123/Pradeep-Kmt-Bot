from pathlib import Path
import shutil, time, sys

p = Path("server.js")
s = p.read_text()

old = '''    const generated=await geminiText(uid,aiPrompt,buf,mimeFrom(photo));
    caption=String(generated||"").trim();
    if(!caption)throw new Error("Gemini returned an empty caption; photo kept for retry.");
    caption=addEmojiAfterWordPairs(caption,aiCaptionType);
    termLog("INFO","AI creative photo caption generated · user "+uid);'''

new = '''    const generated=await geminiText(uid,aiPrompt,buf,mimeFrom(photo));
    const draft=String(generated||"").trim();
    if(!draft)throw new Error("Gemini returned an empty caption; photo kept for retry.");

    // Second pass: edit for natural language, emotion and humour.
    let reviewPrompt="";
    if(aiCaptionType==="jokes"){
     reviewPrompt="Act as a strict Hindi comedy editor. Improve this draft for the supplied photo. The result must have a clear setup and a genuinely funny, surprising punchline. Remove generic observations, stale jokes, forced wording and AI-sounding phrases. Use natural conversational Hindi. Keep it concise. Add emojis only if they genuinely fit; never insert them mechanically. If the draft is not funny, rewrite it. Return only the final joke.\\n\\nDraft:\\n"+draft;
    }else if(aiCaptionType==="religious"){
     reviewPrompt="Act as a thoughtful Hindi devotional editor. Improve this caption for the supplied religious photo. Keep it respectful, sincere, meaningful and connected to what is visible. Avoid exaggerated claims, clichés and artificial language. Emojis are optional and should be used sparingly only if appropriate. Return only the final caption.\\n\\nDraft:\\n"+draft;
    }else{
     reviewPrompt="Act as an excellent Hindi poetry editor. Improve this shayari for the supplied photo. It should carry one clear, heartfelt emotion; every line must connect naturally with the next. Use simple but beautiful words, depth and originality. Avoid forced rhymes, clichés, generic romance and AI-sounding phrases. Do not turn it into prose. Emojis are optional and should be sparse and meaningful, never mechanically inserted. Return only the final shayari.\\n\\nDraft:\\n"+draft;
    }
    let reviewed="";
    try{
     reviewed=await geminiText(uid,reviewPrompt,buf,mimeFrom(photo));
    }catch(reviewError){
     termLog("WARN","Caption quality review unavailable; using first draft · "+reviewError.message);
    }
    caption=String(reviewed||draft).trim();
    if(!caption)caption=draft;
    termLog("INFO","AI caption drafted and quality-reviewed · "+aiCaptionType+" · user "+uid);'''

n=s.count(old)
if n != 1:
    sys.exit(f"STOP: expected 1 caption block, found {n}. No changes saved.")

updated=s.replace(old,new,1)
backup=Path("server.js.backup-quality-v2-"+time.strftime("%Y%m%d-%H%M%S"))
shutil.copy2(p,backup)
p.write_text(updated)

print("PATCH APPLIED")
print("Mechanical emoji insertion removed from generated captions.")
print("Second-pass quality review added with first-draft fallback.")
print("Backup:",backup)
