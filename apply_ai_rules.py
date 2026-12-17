from pathlib import Path
import re, sys, shutil, time

p = Path("server.js")
s = p.read_text()

def replace_once(old, new, label):
    global s
    n = s.count(old)
    if n != 1:
        print(f"STOP: {label}: expected 1 match, found {n}.")
        sys.exit(1)
    s = s.replace(old, new, 1)
    print("OK:", label)

# Replace classifier
start = s.find("async function classifyGalleryPhoto(uid,imageBuffer){")
end = s.find("function choose(arr)", start)
if start < 0 or end < 0:
    sys.exit("STOP: classifier boundaries not found.")

classifier = r'''async function classifyGalleryPhoto(uid,imageBuffer){
 const prompt='Inspect this image. Return ONLY JSON: {"category":"religious|meme|other","exactText":""}. religious means clearly devotional or sacred content. meme means a joke, meme, cartoon, or humorous graphic. For meme images, copy all readable joke text exactly as printed, preserving language, spelling, punctuation and line order. Do not translate, correct, shorten or invent text. If no readable joke text exists, exactText must be empty. For other images use category other. When uncertain use other.';
 try{
  const raw=await geminiText(uid,prompt,imageBuffer,"image/jpeg");
  const match=raw.match(/\{[\s\S]*\}/),parsed=JSON.parse(match?match[0]:raw);
  const category=String(parsed.category||"other").toLowerCase();
  return {
   category:["religious","meme","other"].includes(category)?category:"other",
   exactText:typeof parsed.exactText==="string"?parsed.exactText:""
  };
 }catch(e){
  termLog("WARN","Photo classification unavailable · "+uid+" · "+e.message);
  return {category:"other",exactText:""};
 }
}
'''
s = s[:start] + classifier + s[end:]
print("OK: classifier")

replace_once(
 'let photo=null,buf=null,caption="",chosenItem=null;',
 'let photo=null,buf=null,caption="",chosenItem=null,aiCaptionVerbatim=false,aiAdvanceTurn=null;',
 "AI state variables"
)

# Remove old single prompt
lines = s.splitlines(True)
matches = [i for i,line in enumerate(lines)
           if line.lstrip().startswith('const aiPrompt="You are a creative Hindi social-media writer.')]
if len(matches) != 1:
    sys.exit(f"STOP: old AI prompt match count = {len(matches)}.")
lines.pop(matches[0])
s = "".join(lines)
print("OK: old prompt removed")

# Replace the AI generation section inside candidate loop
pattern = re.compile(
    r'   try\{\s*'
    r'const generated=await geminiText\(uid,aiPrompt,buf,mimeFrom\(photo\)\);\s*'
    r'caption=String\(generated\|\|""\)\.trim\(\);\s*'
    r'if\(!caption\)throw new Error\("Gemini returned an empty caption; photo kept for retry\."\);\s*'
    r'termLog\("INFO","AI creative photo caption generated · user "\+uid\);\s*'
    r'break;\s*'
    r'  \}catch\(e\)\{',
    re.S
)

new_generation = r'''   try{
    aiCaptionVerbatim=false;
    aiAdvanceTurn=null;
    const photoInfo=await classifyGalleryPhoto(uid,buf);
    let aiPrompt="";

    if(photoInfo.category==="religious"){
     aiPrompt="Write a respectful, natural Hindi devotional caption for this religious image. Use devotional thoughts only. Do not write jokes, sarcasm, romantic shayari or humour. Return only the caption.";
    }else if(photoInfo.category==="meme"&&photoInfo.exactText.trim()){
     caption=photoInfo.exactText;
     aiCaptionVerbatim=true;
     aiAdvanceTurn="shayari";
     termLog("INFO","Meme text copied from image · "+photo+" · user "+uid);
     break;
    }else if(photoInfo.category==="meme"){
     aiPrompt="Write a fresh, genuinely funny Hindi joke caption suited to this image. Use natural Devanagari, connected wording and human humour. Do not write shayari. Return only the caption.";
     aiAdvanceTurn="shayari";
    }else{
     const turnData=readData(uid);
     const currentTurn=turnData.settings?.autoPosting?.aiCaptionTurn==="jokes"?"jokes":"shayari";
     aiAdvanceTurn=currentTurn==="shayari"?"jokes":"shayari";
     aiPrompt=currentTurn==="shayari"
      ?"Write original, natural and meaningful Hindi shayari suited to this image. Use fluent Devanagari, connected thoughts and fresh human-sounding wording. Do not write a joke. Return only the caption."
      :"Write an original, genuinely funny Hindi joke suited to this image. Use natural Devanagari, connected wording and human humour. Do not write shayari. Return only the caption.";
    }

    const generated=await geminiText(uid,aiPrompt,buf,mimeFrom(photo));
    caption=String(generated||"").trim();
    if(!caption)throw new Error("Gemini returned an empty caption; photo kept for retry.");
    caption=addEmojiAfterWordPairs(caption);
    termLog("INFO","AI creative photo caption generated · user "+uid);
    break;
   }catch(e){'''

s2, n = pattern.subn(new_generation, s, count=1)
if n != 1:
    sys.exit(f"STOP: AI generation block match count = {n}.")
s = s2
print("OK: AI generation flow")

replace_once(
 'if(postFormat)caption=applySelfChatFormat(caption,postFormat);',
 'if(postFormat&&!aiCaptionVerbatim)caption=applySelfChatFormat(caption,postFormat);',
 "preserve meme formatting"
)

replace_once(
 'if(wm)caption=caption+"\\n\\n"+wm;',
 'if(wm&&!aiCaptionVerbatim)caption=caption+"\\n\\n"+wm;',
 "preserve meme watermark"
)

replace_once(
 'if(sent>0){\n  const photoSession=photoPostingSessions.get(uid);',
 '''if(sent>0){
  if(mode==="ai"&&aiAdvanceTurn){
   const saved=readData(uid);
   saved.settings=saved.settings||{};
   saved.settings.autoPosting=saved.settings.autoPosting||{};
   saved.settings.autoPosting.aiCaptionTurn=aiAdvanceTurn;
   writeData(uid,saved);
  }
  const photoSession=photoPostingSessions.get(uid);''',
 "save next turn after successful send"
)

# Create backup only after all code checks passed
backup = Path("server.js.backup-before-ai-rules-final-" + time.strftime("%Y%m%d-%H%M%S"))
shutil.copy2(p, backup)
p.write_text(s)
print("\nPATCH APPLIED.")
print("Backup:", backup)
