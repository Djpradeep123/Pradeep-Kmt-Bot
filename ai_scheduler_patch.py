from pathlib import Path
from datetime import datetime
import subprocess
import sys

p = Path("server.js")
original = p.read_text()
s = original

start = '    let aiPrompt="";'
end = '    const generated=await geminiText(uid,aiPrompt,buf,mimeFrom(photo));'

if s.count(start) != 1 or s.count(end) != 1:
    raise SystemExit("STOP: Scheduler anchors do not match. No changes made.")

a = s.index(start)
b = s.index(end, a) + len(end)

replacement = r'''    const contentMode=["shayari","jokes","mix"].includes(postingCfg.aiContentMode)
     ?postingCfg.aiContentMode:"mix";
    const referenceFormat=String(postingCfg.aiReferenceFormat||"").trim();
    const referenceInstruction=referenceFormat
     ?"\n\nREFERENCE FORMAT RULES (FORMAT ONLY):\n"+referenceFormat+
      "\nFollow the reference's line structure, line breaks, spacing, emoji placement, punctuation and decorative formatting as closely as practical. Never copy its words, phrases, meaning, joke, poem, subject or idea. The actual Gallery photo supplied with this request is the only source for the new caption's subject and context. Create completely original content that matches this actual photo."
     :"";

    let aiPrompt="";
    if(photoInfo.category==="religious"){
     aiCaptionType="religious";
     aiAdvanceTurn=null;
     aiPrompt="Study the actual religious image carefully. Write exactly 2 or 3 short, meaningful Hindi lines connected directly to what is visibly shown. Keep every line emotionally connected to the next. Keep the words sincere, graceful and meaningful, like a real person wrote them with devotion. Avoid generic AI phrases, exaggerated claims, forced rhymes and unrelated details. No jokes or sarcasm. Return only the finished caption.";
    }else{
     if(contentMode==="shayari"){
      aiCaptionType="shayari";
      aiAdvanceTurn=null;
     }else if(contentMode==="jokes"){
      aiCaptionType="jokes";
      aiAdvanceTurn=null;
     }else{
      const currentTurn=postingCfg.aiCaptionTurn==="jokes"?"jokes":"shayari";
      aiCaptionType=currentTurn;
      aiAdvanceTurn=currentTurn==="shayari"?"jokes":"shayari";
     }

     if(aiCaptionType==="shayari"){
      aiPrompt="Study the actual Gallery photo carefully. Write beautiful, original Hindi LOVE SHAYARI in exactly 2 or 3 short, memorable lines. Let the actual photo inspire the central feeling. Express genuine love, closeness, longing, care or the beauty of a relationship only when it suits the image. Every word must feel natural and every line must deepen the same thought. Make it emotionally touching, graceful and meaningful, like a talented human poet wrote it. Avoid generic romantic quotes, overused phrases, childish wording, forced rhymes and disconnected lines. Never add romance unrelated to the photo. Do not write a joke. Return only the shayari.";
     }else{
      aiPrompt="Study the actual Gallery photo carefully. Find its funniest visible situation, expression, object or contrast. Create a completely original Hindi joke in exactly 2 or 3 short lines. Build a natural setup and finish with a genuinely funny, clever and unexpected punchline. The humour must come specifically from this photo, not from a generic joke pasted onto it. Use conversational Hindi, sharp timing and witty wordplay where appropriate. Avoid predictable punchlines, stale WhatsApp jokes, random comparisons, forced humour and AI-style explanations. Do not write shayari. Return only the joke.";
     }
    }
    aiPrompt+=referenceInstruction;
    const generated=await geminiText(uid,aiPrompt,buf,mimeFrom(photo));'''

s = s[:a] + replacement + s[b:]

# Add reference formatting guidance to the second-pass review prompt.
anchor = '    let reviewed="";'
if s.count(anchor) != 1:
    raise SystemExit("STOP: Review prompt anchor mismatch.")

s = s.replace(
    anchor,
    '    if(referenceInstruction)reviewPrompt+=referenceInstruction;\n' + anchor,
    1
)

# Add reference guidance to the fresh-version retry prompt.
old = 'const uniquePrompt="Write a completely different version for this exact photo.'
if s.count(old) != 1:
    raise SystemExit("STOP: Uniqueness prompt anchor mismatch.")

s = s.replace(
    'try{\n                                                                                        const alternate=String(await geminiText(uid,uniquePrompt,buf,mimeFrom(photo))||"").trim();',
    'try{\n                                                                                        const alternate=String(await geminiText(uid,uniquePrompt+referenceInstruction,buf,mimeFrom(photo))||"").trim();',
    1
)

# Do not let the old automatic emoji formatter overwrite reference emoji layout.
old_emoji = 'caption=addEmojiAfterWordPairs(caption,aiCaptionType);'
if s.count(old_emoji) != 1:
    raise SystemExit("STOP: Emoji formatter anchor mismatch.")

s = s.replace(
    old_emoji,
    'if(!referenceFormat)caption=addEmojiAfterWordPairs(caption,aiCaptionType);',
    1
)

# Preserve reference line formatting instead of applying the shared post template.
old_format = 'if(postFormat&&!aiCaptionVerbatim)caption=applySelfChatFormat(caption,postFormat);'
if s.count(old_format) != 1:
    raise SystemExit("STOP: Shared format anchor mismatch.")

s = s.replace(
    old_format,
    'if(postFormat&&!aiCaptionVerbatim&&!(mode==="ai"&&String(cfg.aiReferenceFormat||"").trim()))caption=applySelfChatFormat(caption,postFormat);',
    1
)

backup = Path("server-before-ai-scheduler-" + datetime.now().strftime("%Y%m%d-%H%M%S") + ".js")
backup.write_text(original)
p.write_text(s)

print("SCHEDULER PATCH WRITTEN")
print("Backup:", backup)

check = subprocess.run(["node", "--check", "server.js"])
if check.returncode:
    p.write_text(original)
    print("SYNTAX ERROR: original server.js restored.")
    sys.exit(check.returncode)

print("SYNTAX CHECK PASSED")
