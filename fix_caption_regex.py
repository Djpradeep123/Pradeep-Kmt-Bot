from pathlib import Path
import shutil, time, sys

p=Path("server.js")
s=p.read_text()

changes=[
(r'.replace(/[^\\p{L}\\p{N}]+/gu," ").trim();',
 r'.replace(/[^\p{L}\p{N}]+/gu," ").trim();'),

(r'oldKey.split(/\\s+/)',
 r'oldKey.split(/\s+/)'),

(r'currentKey.split(/\\s+/)',
 r'currentKey.split(/\s+/)')
]

for old,new in changes:
    if s.count(old)!=1:
        sys.exit("STOP: expected exactly one match. No changes saved.")
    s=s.replace(old,new,1)

backup=Path("server.js.backup-regex-fix-"+time.strftime("%Y%m%d-%H%M%S"))
shutil.copy2(p,backup)
p.write_text(s)

print("PATCH APPLIED")
print("Backup:",backup)
