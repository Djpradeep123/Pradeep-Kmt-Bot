from pathlib import Path
import shutil
from datetime import datetime

p = Path("server.js")
s = p.read_text()

old = '''    }else stopPostingMode(uid,mode,e.message||"Posting failed.");
    termLog("ERROR",mode+" posting failed · user "+uid+" · "+e.message);'''

new = '''    }else if(mode==="ai"&&(/fetch failed|ECONNRESET|ETIMEDOUT|EAI_AGAIN|ENOTFOUND|ECONNREFUSED|UND_ERR_CONNECT_TIMEOUT|network error/i.test(String(e.message||e)))){
     retryDelayMs=30000;
     logPostSkip(uid,mode,"Temporary network/API connection failure; retrying in 30 seconds. Photo remains available for retry.");
     termLog("WARN","AI temporary network failure · retrying in 30 seconds · "+e.message);
    }else stopPostingMode(uid,mode,e.message||"Posting failed.");
    termLog("ERROR",mode+" posting failed · user "+uid+" · "+e.message);'''

count = s.count(old)
if count != 1:
    print("PATCH NOT APPLIED: expected exactly 1 matching block, found", count)
    raise SystemExit(1)

backup = "server.js.backup-before-fetch-retry-" + datetime.now().strftime("%Y%m%d-%H%M%S")
shutil.copy2(p, backup)

p.write_text(s.replace(old, new, 1))
print("PATCH APPLIED")
print("Backup:", backup)
