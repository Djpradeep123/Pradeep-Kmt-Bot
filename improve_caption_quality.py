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

a = s.find("function addEmojiAfterWordPairs(text")
b = s.find("function isLikelyShayari(text){", a)
if a < 0 or b < 0:
    sys.exit("STOP: emoji helper boundaries not found.")

helper = r'''function addEmojiAfterWordPairs(text,kind="shayari"){
 const palettes={
  shayari:["❤️","🥀","🌹","💞","✨","🌙","🦋","🤍","🌸","💖","🌷","💕","💫","🫶"],
  jokes:["😂","🤣","😜","🤭","😆","🙈","😹","😅","😁","🤪","🎭","😝"],
  religious:["🙏","🪔","🌺","✨","🌼","🕉️","🌸","💐","🛕"]
 };
 const palette=palettes[kind]||palettes.shayari;
 let pair=0;
 return String(text||"").split("\n").map(line=>{
  const words=line.trim().split(/\s+/).filter(Boolean);
  if(!words.length)return "";
  const out=[];
  for(let i=0;i<words.length;i++){
   out.push(words[i]);
   if(i%2===1||i===words.length-1){
    out.push(palette[pair%palette.length]);
    pair++;
   }
  }
  return out.join(" ");
 }).join("\n");
}
'''
s = s[:a] + helper + s[b:]
print("OK: separate emoji palettes")

def rep(old,new,label):
    global s
    n=s.count(old)
    if n!=1:
        sys.exit(f"STOP: {label}: expected 1 match, found {n}. No changes saved.")
    s=s.replace(old,new,1)
    print("OK:",label)

rep(
 'let photo=null,buf=null,caption="",chosenItem=null,aiCaptionVerbatim=false,aiAdvanceTurn=null;',
 'let photo=null,buf=null,caption="",chosenItem=null,aiCaptionVerbatim=false,aiAdvanceTurn=null,aiCaptionType="shayari";',
 "caption type state"
)
rep(
 '    aiCaptionVerbatim=false;\n    aiAdvanceTurn=null;',
 '    aiCaptionVerbatim=false;\n    aiAdvanceTurn=null;\n    aiCaptionType="shayari";',
 "reset caption type"
)
rep(
 'if(photoInfo.category==="religious"){\n     aiPrompt=',
 'if(photoInfo.category==="religious"){\n     aiCaptionType="religious";\n     aiPrompt=',
 "religious emoji type"
)
rep(
 '}else if(photoInfo.category==="meme"){\n     aiPrompt=',
 '}else if(photoInfo.category==="meme"){\n     aiCaptionType="jokes";\n     aiPrompt=',
 "joke emoji type"
)
rep(
 'const currentTurn=turnData.settings?.autoPosting?.aiCaptionTurn==="jokes"?"jokes":"shayari";\n     aiAdvanceTurn=',
 'const currentTurn=turnData.settings?.autoPosting?.aiCaptionTurn==="jokes"?"jokes":"shayari";\n     aiCaptionType=currentTurn;\n     aiAdvanceTurn=',
 "normal caption type"
)
rep(
 'aiPrompt="Write a respectful, natural Hindi devotional caption for this religious image. Use devotional thoughts only. Do not write jokes, sarcasm, romantic shayari or humour. Return only the caption.";',

 'aiPrompt="Study the actual religious image carefully. Write heartfelt, respectful Hindi devotional lines connected to what is visibly shown. Keep the words sincere, graceful and meaningful, like a real person wrote them with devotion. Avoid generic AI phrases, exaggerated claims, forced rhymes and unrelated details. No jokes or sarcasm. Return only the finished caption.";',

 "devotional writing quality"
)
rep(
 'aiPrompt="Write a fresh, genuinely funny Hindi joke caption suited to this image. Use natural Devanagari, connected wording and human humour. Do not write shayari. Return only the caption.";',

 'aiPrompt="Study the actual photo and find the funniest situation, expression, object or contrast visible in it. Write a genuinely funny Hindi joke in natural Devanagari. Build it around the photo, with a clever setup and a strong unexpected punchline. Make it sound like a witty human friend, not an AI. It must actually be funny, not merely a comment, observation, advice or motivational line. Avoid stale jokes, copied templates and forced humour. Return only the joke.";',

 "joke writing quality"
)
rep(
 '?"Write original, natural and meaningful Hindi shayari suited to this image. Use fluent Devanagari, connected thoughts and fresh human-sounding wording. Do not write a joke. Return only the caption."\n      :"Write an original, genuinely funny Hindi joke suited to this image. Use natural Devanagari, connected wording and human humour. Do not write shayari. Return only the caption.";',

 '?"Study the actual photo carefully. Write original Hindi shayari that touches the heart and feels emotionally genuine. Let the image inspire the feeling and subject. Use beautiful but simple words, connected thoughts and a memorable expression. Make every line meaningful; do not force rhymes. Avoid generic AI phrases, recycled thoughts, empty praise and unrelated romance. Do not write a joke. Return only the shayari."\n      :"Study the actual photo carefully. Find its funniest visible situation and write a genuinely funny Hindi joke with a clever setup and a strong punchline. Use natural Devanagari and human conversational humour. Do not write shayari, generic observations or motivational lines. Avoid stale templates and AI-sounding wording. Return only the joke.";',

 "shayari and joke writing quality"
)
rep(
 'caption=addEmojiAfterWordPairs(caption);',
 'caption=addEmojiAfterWordPairs(caption,aiCaptionType);',
 "type-matched emojis"
)

backup=Path("server.js.backup-caption-quality-"+time.strftime("%Y%m%d-%H%M%S"))
shutil.copy2(p,backup)
p.write_text(s)
print("PATCH APPLIED")
print("Backup:",backup)
