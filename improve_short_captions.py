from pathlib import Path
import shutil, time, sys

p = Path("server.js")
s = p.read_text()

changes = [
(
"Write heartfelt, respectful Hindi devotional lines connected to what is visibly shown.",
"Write exactly 2 or 3 short, meaningful Hindi lines connected directly to what is visibly shown. Keep every line emotionally connected to the next."
),
(
"Write a genuinely funny Hindi joke in natural Devanagari.",
"Write a genuinely funny Hindi joke in exactly 2 or 3 short lines in natural Devanagari. The final line must deliver a strong, unexpected punchline."
),
(
"Write original Hindi shayari that touches the heart and feels emotionally genuine.",
"Write original Hindi shayari in exactly 2 or 3 short lines that touches the heart and feels emotionally genuine. Every word and every line must connect to the same photo-inspired emotion."
),
(
"write a genuinely funny Hindi joke with a clever setup and a strong punchline.",
"write a genuinely funny Hindi joke in exactly 2 or 3 short lines, with a clever setup and a strong punchline in the final line."
),
(
"Use natural conversational Hindi. Keep it concise.",
"Use natural conversational Hindi. Keep it to exactly 2 or 3 short lines. Make the final line a strong, surprising punchline."
),
(
"Keep it respectful, sincere, meaningful and connected to what is visible.",
"Keep it to exactly 2 or 3 short lines. Make every line respectful, sincere, meaningful and directly connected to what is visible."
),
(
"It should carry one clear, heartfelt emotion; every line must connect naturally with the next.",
"It must contain exactly 2 or 3 short lines and carry one clear, heartfelt emotion. Every word and line must connect naturally with the next and with the photo."
),
(
"Keep the same content type and natural Hindi quality.",
"Keep exactly 2 or 3 short lines, the same content type and natural Hindi quality. Make every word relevant to the photo."
)
]

for old, new in changes:
    count = s.count(old)
    if count != 1:
        sys.exit(f"STOP: Expected 1 match, found {count}: {old}")

for old, new in changes:
    s = s.replace(old, new, 1)

backup = Path("server.js.backup-short-captions-" + time.strftime("%Y%m%d-%H%M%S"))
shutil.copy2(p, backup)
p.write_text(s)

print("PATCH APPLIED")
print("Updated:", len(changes), "prompt instructions")
print("Backup:", backup)
