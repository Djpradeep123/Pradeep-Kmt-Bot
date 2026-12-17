from pathlib import Path
import shutil, time, sys

p = Path("server.js")
s = p.read_text()

changes = [
(
"Write original Hindi shayari in exactly 2 or 3 short lines that touches the heart and feels emotionally genuine. Every word and every line must connect to the same photo-inspired emotion.",
"Write beautiful, original Hindi LOVE SHAYARI in exactly 2 or 3 short, memorable lines. Let the actual photo inspire the central feeling. Express genuine love, closeness, longing, care or the beauty of a relationship, only when it suits the image. Every word must feel natural and every line must deepen the same thought. Make it emotionally touching, graceful and meaningful, like a talented human poet wrote it. Avoid generic romantic quotes, overused phrases, childish wording, forced rhymes and disconnected lines. Never add romance unrelated to the photo."
),
(
"Act as an excellent Hindi poetry editor. Improve this shayari for the supplied photo. It must contain exactly 2 or 3 short lines and carry one clear, heartfelt emotion. Every word and line must connect naturally with the next and with the photo. Use simple but beautiful words, depth and originality. Avoid forced rhymes, clichés, generic romance and AI-sounding phrases. Do not turn it into prose. Emojis are optional and should be sparse and meaningful, never mechanically inserted. Return only the final shayari.",
"Act as an exceptional Hindi LOVE SHAYARI editor. Rewrite this draft into exactly 2 or 3 short, beautiful lines that feel deeply personal and emotionally genuine. Study the supplied photo and make the love-related feeling fit what is actually visible. All lines must flow as one complete thought; every word must have a purpose. Use natural, elegant Hindi with emotional depth and a memorable final expression. Avoid ordinary social-media quotes, clichés, repetitive words, artificial drama, forced rhymes and AI-sounding language. Do not invent a relationship or situation that the photo does not support. Return only the final love shayari."
),
(
"Write a genuinely funny Hindi joke in exactly 2 or 3 short lines in natural Devanagari. The final line must deliver a strong, unexpected punchline. Build it around the photo, with a clever setup and a strong unexpected punchline. Make it sound like a witty human friend, not an AI. It must actually be funny, not merely a comment, observation, advice or motivational line. Avoid stale jokes, copied templates and forced humour.",
"Study the photo closely and identify its most amusing visible detail, expression, situation or contrast. Create an original Hindi joke in exactly 2 or 3 short lines. Build a natural setup and finish with a genuinely funny, clever and unexpected punchline. The humour must come specifically from this photo, not from a generic joke pasted onto it. Use conversational Hindi, sharp timing and witty wordplay where appropriate. Make people smile or laugh immediately. Avoid predictable punchlines, stale WhatsApp jokes, random comparisons, forced humour and AI-style explanations. Return only the joke."
),
(
"write a genuinely funny Hindi joke in exactly 2 or 3 short lines, with a clever setup and a strong punchline in the final line.",
"write an original, genuinely funny Hindi joke in exactly 2 or 3 short lines. Use the actual photo's funniest detail to create a clever setup and an unexpected, laugh-worthy final punchline. Keep the humour natural, sharp and conversational. Avoid generic observations, recycled jokes and predictable endings."
),
(
"Act as a strict Hindi comedy editor. Improve this draft for the supplied photo. The result must have a clear setup and a genuinely funny, surprising punchline. Remove generic observations, stale jokes, forced wording and AI-sounding phrases. Use natural conversational Hindi. Keep it to exactly 2 or 3 short lines. Make the final line a strong, surprising punchline. Add emojis only if they genuinely fit; never insert them mechanically. If the draft is not funny, rewrite it. Return only the final joke.",
"Act as a top-quality Hindi comedy writer and strict joke editor. Study the supplied photo and rewrite this draft if needed. Produce exactly 2 or 3 short lines. The setup must feel natural and lead smoothly to the final line, which must deliver a clever, genuinely funny and unexpected punchline. Every word must support the joke and the humour must match the actual photo. If the draft is merely an observation or is not funny, completely rethink it. Avoid stale templates, predictable endings, unnecessary explanations and artificial language. Return only the final joke."
)
]

for old, new in changes:
    count = s.count(old)
    if count != 1:
        sys.exit("STOP: Expected exactly one match. No changes saved:\n" + old[:100])

for old, new in changes:
    s = s.replace(old, new, 1)

backup = Path("server.js.backup-love-jokes-" + time.strftime("%Y%m%d-%H%M%S"))
shutil.copy2(p, backup)
p.write_text(s)

print("PATCH APPLIED")
print("Updated:", len(changes), "targeted prompts")
print("Backup:", backup)
