async function loadPostingGap() {
  const slider = $('#home-posting-gap');
  const value = $('#home-gap-value');
  const note = $('#home-gap-note');
  if (!slider || !value) return;
  try {
    const response = await fetch('/api/posting-gap',{cache:'no-store'});
    const data = await readApiJson(response);
    if (!response.ok || data.ok !== true) throw new Error(data.error || 'Could not load saved gap');
    const saved = Number(data.postingGapSeconds);
    if (!Number.isInteger(saved) || saved < 0 || saved > 20) throw new Error('Server returned an invalid gap');
    slider.value = String(saved);
    value.textContent = saved + ' sec';
    if (note) note.textContent = 'Loaded from server · ' + saved + ' seconds';
  } catch (error) {
    if (note) note.textContent = 'Could not load saved gap · ' + error.message;
  }
}
const $ = (s) => document.querySelector(s);
const $$ = (s) => [...document.querySelectorAll(s)];
async function readApiJson(response) {
  const raw = await response.text();
  try { return raw ? JSON.parse(raw) : {}; }
  catch {
    const type = response.headers.get('content-type') || 'unknown response type';
    throw new Error('Server returned non-JSON data (HTTP ' + response.status + ', ' + type + '). Restart the latest dashboard build and try again.');
  }
}
const titles = {overview:'Overview',manual:'Manual',ai:'AI',content:'Content',media:'Media',fun:'Fun Settings',fba:'FBA Automation',apis:'API Manager',watermark:'Watermark','posting-groups':'Group Management','auto-reply-groups':'Group Management',pairing:'Pairing','bot-control':'Bot Control Center'};


function showConfirm({title='Please confirm',message='Are you sure?',confirmText='Continue',danger=false,icon='?'}={}) {
  return new Promise(resolve => {
    const modal=$('#app-confirm'), ok=$('#app-confirm-ok'), cancel=$('#app-confirm-cancel');
    $('#app-confirm-title').textContent=title; $('#app-confirm-message').textContent=message;
    $('#app-confirm-icon').textContent=icon; ok.textContent=confirmText;
    ok.className='modal-button '+(danger?'modal-danger':'modal-primary');
    modal.hidden=false; document.body.classList.add('modal-open');
    const close=value=>{modal.hidden=true;document.body.classList.remove('modal-open');ok.removeEventListener('click',yes);cancel.removeEventListener('click',no);modal.removeEventListener('click',outside);document.removeEventListener('keydown',escape);resolve(value);};
    const yes=()=>close(true), no=()=>close(false), outside=e=>{if(e.target===modal)no();}, escape=e=>{if(e.key==='Escape')no();};
    ok.addEventListener('click',yes);cancel.addEventListener('click',no);modal.addEventListener('click',outside);document.addEventListener('keydown',escape);
    ok.focus();
  });
}
function showToast(message,type='info') {
  const toast=$('#app-toast');toast.textContent=message;toast.className='app-toast '+type;toast.hidden=false;
  clearTimeout(window.__toastTimer);window.__toastTimer=setTimeout(()=>toast.hidden=true,3200);
}

function openPage(name) {
  if (name === 'posting-groups') name = 'auto-reply-groups';
  $$('.page').forEach((el) => el.classList.toggle('active', el.id === 'page-' + name));
  $$('.nav-item').forEach((el) => el.classList.toggle('active', el.dataset.page === name));
  $('#page-title').textContent = titles[name] || 'Dashboard';
}
$$('[data-page]').forEach((btn) => btn.addEventListener('click', () => openPage(btn.dataset.page)));
$$('[data-open]').forEach((btn) => btn.addEventListener('click', () => openPage(btn.dataset.open)));

function updateApiHealth(data) {
  const keys = Array.isArray(data.apiKeys) ? data.apiKeys : [];
  const active = keys.filter(k => k.status === 'active' || k.status === 'verified').length;
  const problem = keys.filter(k => ['error','invalid','quota-exceeded','needs-attention'].includes(String(k.status || '').toLowerCase())).length;
  const total = keys.length;
  const pct = total ? Math.round(active / total * 100) : 0;
  $('#api-total').textContent = total;
  $('#api-active').textContent = active;
  $('#api-problem').textContent = problem;
  $('#api-percent').textContent = pct + '%';
  $('#home-api-total').textContent = total;
  $('#home-api-active').textContent = active;
  $('#home-api-problem').textContent = problem;
  $('#home-api-percent').textContent = pct + '%';
  const state = $('#home-api-state');
  if (state) {
    state.textContent = total ? (problem ? 'CHECK REQUIRED' : (active ? 'MONITORED' : 'UNVERIFIED')) : 'NOT CONFIGURED';
    state.className = 'pill ' + (problem ? 'off' : (active ? 'on' : 'off'));
  }
  const note = $('#home-api-note');
  if (note) note.textContent = total
    ? total + ' key(s) registered · ' + active + ' active · ' + problem + ' need attention. Live checks depend on provider verification being connected.'
    : 'No API keys are registered. Provider verification and live quota monitoring are not connected yet.';
}
async function loadSettings() {
  try {
    const response = await fetch('/api/settings',{cache:'no-store'});
    const data = await response.json();
    if($('#ai-type'))$('#ai-type').value=data.aiType||'Auto choose';if($('#ai-language'))$('#ai-language').value=['Hindi','Hinglish','English'].includes(data.aiLanguage)?data.aiLanguage:'Hindi';
    $('#home-posting-gap').value = data.postingGapSeconds ?? 0;
    $('#home-gap-value').textContent = (data.postingGapSeconds ?? 0) + ' sec';
    if($('#home-gap-note')) $('#home-gap-note').textContent = 'Loaded from settings · ' + (data.postingGapSeconds ?? 0) + ' seconds';
    const manualData=await fetch('/api/manual/texts').then(r=>r.json()).catch(()=>({total:0}));uniqueShayariItems.clear();for(let i=0;i<(manualData.total||0);i++)uniqueShayariItems.add('item-'+i);updateManualTextCount();
    for (const [mode, enabled] of Object.entries(data.modes || {})) {
      const inputs = $$('[data-mode="' + mode + '"]');
      inputs.forEach(input => input.checked = !!enabled);
      updateModeStatus(mode, !!enabled);
    }
    $('#watermark-text').value = data.watermark || '';
    if ($('#posting-gap')) $('#posting-gap').value = data.postingGapSeconds ?? 0;
    if ($('#gap-value')) $('#gap-value').textContent = (data.postingGapSeconds ?? 0) + ' sec';
    $('#auto-reply-group-count').textContent = (data.autoReplyGroups || []).length;
    $('#auto-reply-percentage').value = data.autoReplyPercentage ?? 100;
    $('#auto-reply-percentage-value').textContent = (data.autoReplyPercentage ?? 100) + '%';
    updateApiHealth(data);
    window.savedGroupSettings = { postingGroups: data.postingGroups || [], autoReplyGroups: data.autoReplyGroups || [], fbaGroups: data.fbaGroups || [] };
    if($('#fba-gap')) $('#fba-gap').value = data.fbaGapSeconds ?? 10;
    if($('#fba-gap-value')) $('#fba-gap-value').textContent = (data.fbaGapSeconds ?? 10) + ' sec';
    if($('#fba-content-mode'))$('#fba-content-mode').value=['shayari','jokes','alternating','random'].includes(data.fbaContentMode)?data.fbaContentMode:'random';
    if($('#fba-watermark-enabled'))$('#fba-watermark-enabled').checked=data.fbaWatermarkEnabled!==false;
    if($('#fba-shayari-reference'))$('#fba-shayari-reference').value=data.fbaShayariReference||'';
    if($('#fba-joke-reference'))$('#fba-joke-reference').value=data.fbaJokeReference||'';
    $('#home-posting-groups').textContent = window.savedGroupSettings.postingGroups.length;
    $('#home-reply-groups').textContent = window.savedGroupSettings.autoReplyGroups.length;
    
function openFontManager() {
  const modal = $('#font-manager-modal');
  if (!modal) return;
  modal.hidden = false;
  document.body.classList.add('modal-open');
}
function closeFontManager() {
  const modal = $('#font-manager-modal');
  if (modal) {
    modal.hidden = true;
    document.body.classList.remove('modal-open');
  }
}
$('#open-font-manager')?.addEventListener('click', async () => {
  openFontManager();
  const note = $('#font-manager-note');
  try {
    const response = await fetch('/api/settings', { cache: 'no-store' });
    if (!response.ok) throw new Error('HTTP ' + response.status);
    const data = await response.json();
    const fm = data.fontManager || {};
    $('#font-manager-enabled').checked = fm.enabled === true;
    $('#font-manager-language').value = ['Hindi', 'English', 'Hinglish'].includes(fm.language) ? fm.language : 'Hindi';
    const fontId = /^(?:[1-9]|1[0-2])$/.test(String(fm.fontId || '')) ? String(fm.fontId) : '7';
    const selected = document.querySelector('input[name="font-id"][value="' + fontId + '"]');
    if (selected) selected.checked = true;
    $$('.font-format-choice').forEach(input => {
      input.checked = Array.isArray(fm.formats) && fm.formats.includes(input.value);
    });
    note.textContent = 'Saved font settings loaded.';
  } catch (error) {
    note.textContent = 'Saved settings load nahi ho paayi: ' + error.message;
  }
});
$('#close-font-manager')?.addEventListener('click', closeFontManager);
$('#font-manager-modal')?.addEventListener('click', event => {
  if (event.target === $('#font-manager-modal')) closeFontManager();
});
document.addEventListener('keydown', event => {
  if (event.key === 'Escape' && $('#font-manager-modal') && !$('#font-manager-modal').hidden) closeFontManager();
});
$('#save-font-manager')?.addEventListener('click', async () => {
  const selected = document.querySelector('input[name="font-id"]:checked');
  const note = $('#font-manager-note');
  if (!selected) {
    note.textContent = 'Pehle ek built-in font select karein.';
    return;
  }
  const button = $('#save-font-manager');
  button.disabled = true;
  note.textContent = 'Saving…';
  try {
    const payload = {
      enabled: $('#font-manager-enabled').checked,
      fontId: String(selected.value),
      language: ['Hindi', 'English', 'Hinglish'].includes($('#font-manager-language').value) ? $('#font-manager-language').value : 'Hindi',
      formats: Array.from(document.querySelectorAll('.font-format-choice:checked'), input => input.value),
    };
    const response = await fetch('/api/font-manager', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok || !result.ok) throw new Error(result.error || ('Save failed (HTTP ' + response.status + ')'));
    const verifyResponse = await fetch('/api/settings', { cache: 'no-store' });
    if (!verifyResponse.ok) throw new Error('Could not verify saved settings.');
    const saved = await verifyResponse.json();
    const fm = saved.fontManager || {};
    const stable = value => JSON.stringify(value);
    if (fm.enabled !== payload.enabled || String(fm.fontId) !== payload.fontId ||
        fm.language !== payload.language ||
        stable([...(fm.formats || [])].sort()) !== stable([...payload.formats].sort())) {
      throw new Error('Server did not confirm the selected font, reply language, and formatting settings.');
    }
    note.textContent = 'Saved · Font ' + payload.fontId + ' · ' + payload.language + ' · ' + payload.formats.length + ' L option(s).';
    showToast('L Font Manager settings saved.', 'success');
  } catch (error) {
    note.textContent = 'Save failed: ' + error.message;
    showToast('Font settings save nahi hui: ' + error.message, 'error');
  } finally {
    button.disabled = false;
  }
});


function openSelfChatFormatModal() {
  const modal = $('#self-chat-format-modal');
  if (!modal) return;
  modal.hidden = false;
  document.body.classList.add('modal-open');
}
function closeSelfChatFormatModal() {
  const modal = $('#self-chat-format-modal');
  if (modal) modal.hidden = true;
  if ($('#font-manager-modal')?.hidden !== false) document.body.classList.remove('modal-open');
}
$('#open-self-chat-format')?.addEventListener('click', async () => {
  openSelfChatFormatModal();
  const note = $('#self-chat-format-note');
  const button = $('#save-self-chat-format');
  if (note) note.textContent = 'Loading saved formatting…';
  if (button) button.disabled = true;
  try {
    const response = await fetch('/api/settings', { cache: 'no-store' });
    if (!response.ok) throw new Error('HTTP ' + response.status);
    const data = await response.json();
    const allowed = ['B','I','M','F','Q','H','N'];
    $('#self-chat-format-select').value = allowed.includes(String(data.postFormat || '').toUpperCase()) ? String(data.postFormat).toUpperCase() : '';
    if (note) note.textContent = 'Saved formatting loaded.';
  } catch (error) {
    if (note) note.textContent = 'Load failed: ' + error.message;
  } finally {
    if (button) button.disabled = false;
  }
});
$('#close-self-chat-format')?.addEventListener('click', closeSelfChatFormatModal);
$('#self-chat-format-modal')?.addEventListener('click', event => {
  if (event.target === $('#self-chat-format-modal')) closeSelfChatFormatModal();
});
$('#save-self-chat-format')?.addEventListener('click', async () => {
  const button = $('#save-self-chat-format');
  const note = $('#self-chat-format-note');
  button.disabled = true;
  if (note) note.textContent = 'Saving…';
  try {
    const postFormat = $('#self-chat-format-select').value;
    const response = await fetch('/api/self-chat-format', {
      method: 'PUT', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ postFormat })
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok || !result.ok) throw new Error(result.error || ('Save failed (HTTP ' + response.status + ')'));
    const verify = await fetch('/api/settings', { cache: 'no-store' });
    if (!verify.ok) throw new Error('Could not verify saved formatting.');
    const saved = await verify.json();
    if (String(saved.postFormat || '') !== postFormat) throw new Error('Server did not confirm saved formatting.');
    if (note) note.textContent = 'Saved and verified · ' + (postFormat || 'Normal') + '.';
    showToast('Self Chat formatting saved.', 'success');
  } catch (error) {
    if (note) note.textContent = 'Save failed: ' + error.message;
    showToast('Self Chat formatting save failed: ' + error.message, 'error');
  } finally {
    button.disabled = false;
  }
});
document.addEventListener('keydown', event => {
  if (event.key === 'Escape' && $('#self-chat-format-modal') && !$('#self-chat-format-modal').hidden) closeSelfChatFormatModal();
});

loadPostingGap();
  } catch {}
}
let lastModeReasons = {};
async function syncPostingModes(){
 try{
  const response=await fetch('/api/modes/state',{cache:'no-store'});if(!response.ok)return;
  const data=await response.json();
  for(const mode of ['manual','ai','content','media','fun','fba']){
   const enabled=!!data.modes?.[mode],inputs=$$('[data-mode="'+mode+'"]');
   inputs.forEach(input=>input.checked=enabled);
   updateModeStatus(mode,enabled);
   const reason=data.reasons?.[mode]||'';
   if(reason&&lastModeReasons[mode]!==reason){showToast(mode.toUpperCase()+' auto OFF: '+reason,'error');lastModeReasons[mode]=reason;}
  }
 }catch{}
}
setInterval(syncPostingModes,4000);
function updateModeStatus(mode, enabled) {
  const pills = [$('#status-' + mode), $('#status-' + mode + '-page')].filter(Boolean);
  for (const pill of pills) {
    pill.textContent = enabled ? 'STARTED' : 'STOPPED';
    pill.classList.toggle('on', enabled);
    pill.classList.toggle('off', !enabled);
  }
}
$$('[data-mode]').forEach((input) => input.addEventListener('change', async () => {
  const mode = input.dataset.mode;
  try {
    const response = await fetch('/api/modes/' + mode, {
      method: 'PATCH', headers: {'Content-Type':'application/json'},
      body: JSON.stringify({enabled: input.checked})
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(result.error || 'Could not save mode state');
    input.checked = !!result.enabled;
    updateModeStatus(mode, !!result.enabled);
  } catch (error) {
    input.checked = !input.checked;
    showToast(error.message,'error');
  }
}));

$('#save-watermark').addEventListener('click', async () => {
  const text = $('#watermark-text').value;
  const response = await fetch('/api/watermark', {method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify({text})});
  const result = await readApiJson(response);
  $('#watermark-note').textContent = 'Watermark setting saved.';
});


function parseManualTextItems(value) {
 const raw=String(value||'').replace(/\r/g,'').trim();if(!raw)return [];
 const lines=raw.split('\n'),numbered=lines.some(line=>/^\s*\d+[.)]\s*/.test(line));let items=[];
 if(numbered){let current=[];for(const line of lines){if(/^\s*\d+[.)]\s*/.test(line)){if(current.length)items.push(current.join('\n').trim());current=[line.replace(/^\s*\d+[.)]\s*/,'').trim()];}else if(current.length)current.push(line);}if(current.length)items.push(current.join('\n').trim());}
 else items=raw.split(/\n\s*\n+/).map(x=>x.trim());
 return items.filter(Boolean);
}

const uniqueShayariItems = new Set();
function parseNumberedItems(value) {
  const raw = String(value || '').replace(/\r/g, '').trim();
  if (!raw) return [];
  const lines = raw.split('\n');
  const numbered = lines.some(line => /^\s*\d+[.)]\s*/.test(line));
  let items = [];
  if (numbered) {
    let current = [];
    for (const line of lines) {
      if (/^\s*\d+[.)]\s*/.test(line)) {
        if (current.length) items.push(current.join('\n').trim());
        current = [line.replace(/^\s*\d+[.)]\s*/, '').trim()];
      } else if (current.length) current.push(line.trim());
    }
    if (current.length) items.push(current.join('\n').trim());
  } else {
    items = raw.split(/\n\s*\n+/).map(item => item.trim());
  }
  return items.map(x => x.normalize('NFKC').toLocaleLowerCase().replace(/\s+/g, ' ').trim()).filter(Boolean);
}
function updateManualTextCount() {
  $('#manual-text-count').textContent = uniqueShayariItems.size;
  $('#txt-info').textContent = uniqueShayariItems.size + ' unique Shayari / joke items added';
}
async function addShayariText(value) {
  const items=parseManualTextItems(value);
  const response=await fetch('/api/manual/texts',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({items})});
  const data=await response.json();if(!response.ok)throw new Error(data.error||'Could not save Shayari/Jokes.');
  uniqueShayariItems.clear();for(let i=0;i<data.total;i++)uniqueShayariItems.add('item-'+i);updateManualTextCount();return {added:data.added,duplicates:data.duplicates};
}
async function importPastedShayari() {
  const value = $('#clipboard-shayari').value;
  if (!value.trim()) { $('#txt-info').textContent = 'Paste your Shayari / jokes first.'; return; }
  const result = await addShayariText(value);
  $('#txt-info').textContent = result.added + ' new items added · ' + result.duplicates + ' duplicates skipped · ' + uniqueShayariItems.size + ' total';
  $('#clipboard-shayari').value = '';
}
$('#import-pasted-shayari').addEventListener('click', importPastedShayari);
$('#clear-shayari').addEventListener('click', async () => {
  if (!uniqueShayariItems.size) { $('#txt-info').textContent = 'Shayari / Jokes list is already empty.'; return; }
  if (!window.confirm('Clear all imported Shayari / Jokes from this dashboard session?')) return;
  const clearResponse=await fetch('/api/manual/texts',{method:'DELETE'});if(!clearResponse.ok){$('#txt-info').textContent='Could not clear saved Shayari/Jokes.';return;}
  uniqueShayariItems.clear();
  $('#clipboard-shayari').value = '';
  $('#shayari-file').value = '';
  updateManualTextCount();
  $('#txt-info').textContent = 'Shayari / Jokes count cleared.';
});
$('#paste-from-clipboard').addEventListener('click', async () => {
  try {
    if (!navigator.clipboard?.readText) throw new Error('Clipboard access is not available here. Tap the box and paste normally.');
    $('#clipboard-shayari').value = await navigator.clipboard.readText();
    $('#txt-info').textContent = 'Clipboard text ready. Tap Import pasted content.';
  } catch (error) { $('#txt-info').textContent = error.message || 'Tap the box and paste using your keyboard clipboard.'; }
});
$('#shayari-file').addEventListener('change', async (event) => {
  const file = event.target.files[0];
  if (!file) return;
  try {
    const result = await addShayariText(await file.text());
    $('#txt-info').textContent = result.added + ' new items added · ' + result.duplicates + ' duplicates skipped · ' + uniqueShayariItems.size + ' total';
  } catch (error) {
    $('#txt-info').textContent = 'Could not read TXT file.';
  }
  event.target.value = '';
});
async function uploadManualPhotos(fileList) {
  const files = [...fileList].filter((file) => /^image\//i.test(String(file.type || '')) || /\.(jpe?g|png|webp|gif|heic|heif)$/i.test(String(file.name || '')));
  if (!files.length) return;
  const info = $('#manual-photo-info');
  info.textContent = 'Uploading ' + files.length + ' photo(s)…';
  const form = new FormData();
  files.forEach((file) => form.append('photos', file, file.name));
  try {
    const response = await fetch('/api/library/manual', { method: 'POST', body: form });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || 'Upload failed');
    info.textContent = result.added.length + ' new photos added · ' + result.duplicates.length + ' duplicates skipped · ' + result.total + ' total';
    await loadManualLibrary();
    loadMediaCount();
    loadContentCount();
  } catch (error) { info.textContent = error.message; }
}
$('#manual-photos').addEventListener('change', async (e) => { await uploadManualPhotos(e.target.files); e.target.value = ''; });
$('#manual-folder').addEventListener('change', async (e) => { await uploadManualPhotos(e.target.files); e.target.value = ''; });
$('#clear-manual-photos').addEventListener('click', async () => {
  if (!Number($('#library-total').textContent)) { $('#manual-photo-info').textContent = 'Photo library is already empty.'; return; }
  if (!window.confirm('Permanently delete all photos in the shared Manual / AI photo library?')) return;
  $('#manual-photo-info').textContent = 'Clearing photos…';
  try {
    const response = await fetch('/api/library/manual', { method: 'DELETE' });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || 'Could not clear photos.');
    await loadManualLibrary();
    $('#manual-photo-info').textContent = result.removed + ' photos removed · 0 remaining';
  } catch (error) { $('#manual-photo-info').textContent = error.message; }
});
async function loadManualLibrary() {
  try {
    const response = await fetch('/api/library/manual', { cache: 'no-store' });
    const data = await response.json();
    $('#library-total').textContent = data.total || 0;
    $('#manual-photo-count').textContent = data.total || 0;
    $('#ai-photo-count').textContent = data.total || 0;
    $('#manual-photo-info').textContent = (data.total || 0) + ' photos added';
    const grid = $('#photo-library-grid');
    if (grid) grid.replaceChildren();
  } catch {}
}
async function loadContentCount() {
  try { const r = await fetch('/api/content/library', { cache:'no-store' }); const d = await r.json(); const items = d.items || []; const pending = items.filter(x => ['pending','ready','sending'].includes(x.status)).length; const posted = items.filter(x => x.status === 'posted').length; $('#content-count-note').textContent = d.total + ' saved · ' + pending + ' queued · ' + posted + ' posted'; $('#content-photo-count').textContent = d.total; } catch {}
}
$('#content-photos').addEventListener('change', async (e) => {
  const files = [...e.target.files].filter(file => /^image\//i.test(String(file.type||'')) || /\.(jpe?g|png|webp|gif)$/i.test(String(file.name||'')));
  if (!files.length) return;
  const form = new FormData(); files.forEach(file => form.append('photos', file, file.name));
  $('#content-count-note').textContent = 'Saving ' + files.length + ' photo(s)…';
  try {
    const r = await fetch('/api/content/upload', {method:'POST',body:form}); const d = await readApiJson(r);
    if (!r.ok) throw new Error(d.error || 'Upload failed.');
    await loadContentCount();
    showToast(d.added + ' photos saved · ' + d.duplicates + ' duplicates skipped · ' + (d.rejected || 0) + ' rejected (unsupported or invalid file type).', d.rejected ? 'error' : 'success');
  } catch (error) { $('#content-count-note').textContent = error.message; }
  e.target.value = '';
});
$('#clear-content-files').addEventListener('click', async () => {
  const r0 = await fetch('/api/content/library'); const d0 = await r0.json();
  if (!d0.total) { $('#content-count-note').textContent = 'Content library is already empty.'; return; }
  if (!await showConfirm({title:'Clear Content photos?',message:'This permanently removes all Content photos and their extracted captions. Manual Shayari/Jokes and the shared photo library will remain untouched.',confirmText:'Clear Content',danger:true})) return;
  try { const r = await fetch('/api/content/library', { method:'DELETE' }); const d = await r.json(); if (!r.ok) throw new Error(d.error || 'Clear failed'); await loadContentCount(); showToast(d.removed + ' Content photos cleared.'); }
  catch (error) { showToast(error.message, 'error'); }
});
async function loadMediaCount(){try{const r=await fetch('/api/media/library',{cache:'no-store'});const d=await r.json();$('#media-info').textContent=d.total+' saved media · '+d.photos+' photos · '+d.videos+' videos';$('#media-photo-count').textContent=d.photos;$('#media-video-count').textContent=d.videos;}catch{}}
$('#clear-media-files').addEventListener('click',async()=>{const r0=await fetch('/api/media/library');const d0=await r0.json();if(!d0.total){await loadMediaCount();return;}if(!window.confirm('Permanently clear all saved Media files?'))return;try{const r=await fetch('/api/media/library',{method:'DELETE'});const d=await r.json();if(!r.ok)throw new Error(d.error||'Clear failed');await loadMediaCount();}catch(error){$('#media-info').textContent=error.message;}});
$('#media-files').addEventListener('change',async(e)=>{const files=[...e.target.files];if(!files.length)return;const form=new FormData();files.forEach(file=>form.append('media',file,file.name));form.append('watermarkChoice',$('#media-watermark-choice').value||'global');form.append('customWatermark',$('#media-custom-watermark').value||'');$('#media-info').textContent='Uploading '+files.length+' media item(s)…';try{const r=await fetch('/api/media/upload',{method:'POST',body:form});const d=await readApiJson(r);if(!r.ok)throw new Error(d.error||'Upload failed');await loadMediaCount();showToast(d.added+' added · '+d.duplicates+' duplicates skipped.');}catch(error){$('#media-info').textContent=error.message;}e.target.value='';});
function refreshMediaWatermarkPreview() {
  const choice = $('#media-watermark-choice').value;
  const globalText = $('#watermark-text').value || '';
  const customText = $('#media-custom-watermark').value || '';
  $('#media-custom-watermark-wrap').hidden = choice !== 'custom';
  $('#media-watermark-preview').textContent = choice === 'none' ? 'No watermark' : (choice === 'custom' ? (customText || 'Enter custom watermark text') : (globalText || 'Global watermark is empty'));
}
$('#ai-type').addEventListener('change',saveAiSettings);$('#ai-language').addEventListener('change',saveAiSettings);
async function saveAiSettings(){try{const language=$('#ai-language').value;const r=await fetch('/api/ai/settings',{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify({type:$('#ai-type').value,language})});if(!r.ok)throw new Error('Could not save AI settings');if($('#font-manager-language'))$('#font-manager-language').value=language;}catch(e){showToast(e.message,'error');}}
$('#media-watermark-choice').addEventListener('change', refreshMediaWatermarkPreview);
$('#media-custom-watermark').addEventListener('input', refreshMediaWatermarkPreview);
$('#clear-media-watermark').addEventListener('click', () => { $('#media-custom-watermark').value = ''; refreshMediaWatermarkPreview(); $('#media-custom-watermark').focus(); });
$('#watermark-text').addEventListener('input', () => { if ($('#media-watermark-choice')) refreshMediaWatermarkPreview(); });



let availableGroups = [];
async function loadFunStatus(){try{const r=await fetch('/api/fun',{cache:'no-store'});const d=await r.json();window.funSettingsGroup=d.group||'';$('#fun-photo-note').textContent=d.photo?'Single photo saved: '+d.photo.name:'No Fun photo uploaded.';$('#fun-text-note').textContent=(d.pending||0)+' items waiting · '+(d.total||0)+' total in queue · sent items auto-delete';const home=$('#fun-home-count');if(home)home.textContent=(d.pending||0)+' items waiting to post';}catch{}}
async function uploadFunPhoto(file){if(!file)return;const form=new FormData();form.append('photo',file,file.name);$('#fun-photo-note').textContent='Uploading single photo…';try{const r=await fetch('/api/fun/photo',{method:'POST',body:form});const d=await readApiJson(r);if(!r.ok)throw new Error(d.error||'Photo upload failed');$('#fun-photo-note').textContent='Photo saved: '+d.photo.name;showToast('Single Fun photo saved.');}catch(e){$('#fun-photo-note').textContent=e.message;}}
$('#fun-photo').addEventListener('change',async e=>{await uploadFunPhoto(e.target.files[0]);e.target.value='';});
$('#clear-fun-photo').addEventListener('click',async()=>{if(!await showConfirm({title:'Remove Fun photo?',message:'The saved Fun photo will be removed. Your Shayari / jokes list will remain.',confirmText:'Remove photo',danger:true}))return;try{const r=await fetch('/api/fun/photo',{method:'DELETE'});const d=await r.json();if(!r.ok)throw new Error(d.error||'Could not remove photo');await loadFunStatus();}catch(e){showToast(e.message,'error');}});
async function addFunTexts(value){const items=parseManualTextItems(value);if(!items.length)throw new Error('Paste or import Shayari / jokes first.');const r=await fetch('/api/fun/texts',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({items})});const d=await r.json();if(!r.ok)throw new Error(d.error||'Could not save Fun texts');await loadFunStatus();return d;}
$('#fun-import-text').addEventListener('click',async()=>{try{const d=await addFunTexts($('#fun-text-paste').value);$('#fun-text-paste').value='';$('#fun-text-note').textContent=d.added+' added · '+d.duplicates+' duplicates skipped · '+d.pending+' pending';}catch(e){$('#fun-text-note').textContent=e.message;}});
$('#fun-text-file').addEventListener('change',async e=>{const file=e.target.files[0];if(!file)return;try{const d=await addFunTexts(await file.text());$('#fun-text-note').textContent=d.added+' added · '+d.duplicates+' duplicates skipped · '+d.pending+' pending';}catch(error){$('#fun-text-note').textContent=error.message;}e.target.value='';});
$('#fun-clear-texts').addEventListener('click',async()=>{if(!await showConfirm({title:'Clear Fun Shayari / Jokes?',message:'All Fun text items, including pending and posted entries, will be removed. Your Fun photo will remain.',confirmText:'Clear texts',danger:true}))return;try{const r=await fetch('/api/fun/texts',{method:'DELETE'});const d=await r.json();if(!r.ok)throw new Error(d.error||'Could not clear Fun texts');await loadFunStatus();}catch(e){showToast(e.message,'error');}});

function renderOneGroupList(target, selected) {
  const root = $('#' + target); root.replaceChildren();
  if (!availableGroups.length) { root.textContent = 'No groups loaded.'; return; }
  for (const group of availableGroups) {
    const label = document.createElement('label'); label.className = 'group-choice';
    const input = document.createElement('input'); input.type = 'checkbox'; input.value = group.id; input.checked = selected.includes(group.id);
    const name = document.createElement('span'); name.textContent = group.name;
    const count = document.createElement('small'); count.textContent = group.participants + ' members';
    label.append(input,name,count); root.append(label);
  }
}
function renderSavedGroups(){
 const saved=window.savedGroupSettings||{postingGroups:[],autoReplyGroups:[],fbaGroups:[]};
 if(!Array.isArray(window.cachedGroups)||!window.cachedGroups.length)return;
 renderOneGroupList('posting-group-list',saved.postingGroups);
 renderOneGroupList('autoreply-group-list',saved.autoReplyGroups);
    renderOneGroupList('fba-group-list',saved.fbaGroups||[]);
 renderOneGroupList('fba-group-list',saved.fbaGroups||[]);
 $('#posting-groups-note').textContent=saved.postingGroups.length+' selected groups restored · Load Groups only for new groups.';
 $('#reply-groups-note').textContent=saved.autoReplyGroups.length+' selected groups restored · Load Groups only for new groups.';
}
async function restoreSavedGroups(){
 try{
  const r=await fetch('/api/groups/saved',{cache:'no-store'});if(!r.ok)throw new Error('Could not restore saved groups');
  const d=await r.json();
  window.cachedGroups=Array.isArray(d.groups)?d.groups:[];availableGroups=window.cachedGroups;
  window.savedGroupSettings={postingGroups:Array.isArray(d.postingGroups)?d.postingGroups:[],autoReplyGroups:Array.isArray(d.autoReplyGroups)?d.autoReplyGroups:[],fbaGroups:Array.isArray(d.fbaGroups)?d.fbaGroups:[]};
  renderSavedGroups();
  if(!window.cachedGroups.length){
   for(let attempt=0;attempt<8;attempt++){
    try{
     const live=await fetch('/api/whatsapp/groups',{cache:'no-store'});
     if(!live.ok)throw new Error('WhatsApp not ready');
     const fresh=await live.json();
     window.cachedGroups=Array.isArray(fresh.groups)?fresh.groups:[];availableGroups=window.cachedGroups;
     renderSavedGroups();
     $('#posting-groups-note').textContent=window.savedGroupSettings.postingGroups.length+' selected · '+(fresh.liveCount??availableGroups.length)+' live groups loaded.';
     $('#reply-groups-note').textContent=window.savedGroupSettings.autoReplyGroups.length+' selected · group list loaded.';
     break;
    }catch{await new Promise(resolve=>setTimeout(resolve,2000));}
   }
  }
 }catch(error){
  const message=error.message||'Could not restore saved groups.';
  if($('#posting-groups-note'))$('#posting-groups-note').textContent=message;
  if($('#reply-groups-note'))$('#reply-groups-note').textContent=message;
 }
}
async function loadGroupsFor(target, noteId) {
  $('#' + noteId).textContent = 'Checking WhatsApp for new groups…';
  try {
    const r = await fetch('/api/whatsapp/groups'); const data = await r.json();
    if (!r.ok) throw new Error(data.error || 'Could not load groups');
    availableGroups = data.groups || [];
    window.cachedGroups=availableGroups;
    const saved = window.savedGroupSettings || {postingGroups:[],autoReplyGroups:[],fbaGroups:[]};
    renderOneGroupList('posting-group-list',saved.postingGroups);
    renderOneGroupList('autoreply-group-list',saved.autoReplyGroups);
    $('#' + noteId).textContent = (data.liveCount??availableGroups.length)+' live groups checked · '+availableGroups.length+' saved/available groups.';
  } catch(e) { $('#' + noteId).textContent = e.message; }
}
$('#auto-reply-percentage').addEventListener('input', e => { $('#auto-reply-percentage-value').textContent = e.target.value + '%'; });
$('#save-auto-reply-settings').addEventListener('click', async () => {
  const percentage = Number($('#auto-reply-percentage').value);
  const note = $('#auto-reply-settings-note');
  note.textContent = 'Saving…';
  try {
    const r = await fetch('/api/auto-reply-settings', {method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify({percentage})});
    const d = await r.json();
    if (!r.ok) throw new Error(d.error || 'Could not save reply percentage.');
    note.textContent = percentage === 0 ? 'Saved. Automatic replies are disabled by percentage.' : 'Saved. Percentage applies only after the AI eligibility filter.';
  } catch (e) { note.textContent = e.message; }
});

async function saveFbaSettings(){
 const gap=Number($('#fba-gap').value);
 const groups=$$('#fba-group-list input[type="checkbox"]:checked').map(input=>input.value);
 const note=$('#fba-settings-note');note.textContent='Saving FBA settings…';
 try{
  const response=await fetch('/api/fba-settings',{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify({gapSeconds:gap,groups,contentMode:$('#fba-content-mode').value||'random',watermarkEnabled:$('#fba-watermark-enabled').checked,shayariReference:$('#fba-shayari-reference')?.value||'',jokeReference:$('#fba-joke-reference')?.value||''})});
  const data=await response.json();if(!response.ok)throw new Error(data.error||'Could not save FBA settings.');
  window.savedGroupSettings={...(window.savedGroupSettings||{}),fbaGroups:data.groups};
  note.textContent='Saved · '+data.groups.length+' groups · '+data.gapSeconds+' sec gap · '+($('#fba-content-mode').selectedOptions[0]?.textContent||'Random')+' · Watermark '+(data.watermarkEnabled?'ON':'OFF');showToast('FBA settings saved.');
 }catch(error){note.textContent=error.message;showToast(error.message,'error');}
}
$('#fba-gap')?.addEventListener('input',event=>{$('#fba-gap-value').textContent=event.target.value+' sec';});
$('#save-fba-settings')?.addEventListener('click',saveFbaSettings);
$('#load-fba-groups')?.addEventListener('click',()=>loadGroupsFor('fba-group-list','fba-settings-note'));

$('#load-posting-groups').addEventListener('click', () => loadGroupsFor('posting-group-list','posting-groups-note'));
$('#load-reply-groups').addEventListener('click', () => loadGroupsFor('autoreply-group-list','reply-groups-note'));
async function saveGroupSelection(kind) {
  const isPosting = kind === 'posting';
  const target = isPosting ? 'posting-group-list' : 'autoreply-group-list';
  const note = isPosting ? 'posting-groups-note' : 'reply-groups-note';
  const selected = $$('#' + target + ' input[type="checkbox"]:checked').map(x => x.value);
  const saved = window.savedGroupSettings || {postingGroups:[],autoReplyGroups:[]};
  const postingGroups = isPosting ? selected : saved.postingGroups;
  const autoReplyGroups = isPosting ? saved.autoReplyGroups : selected;
  try {
    const r = await fetch('/api/group-settings',{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify({postingGroups,autoReplyGroups})});
    const data = await r.json(); if(!r.ok) throw new Error(data.error || 'Save failed');
    window.savedGroupSettings = {postingGroups,autoReplyGroups};
    $('#home-posting-groups').textContent = postingGroups.length;
    $('#home-reply-groups').textContent = autoReplyGroups.length;
    $('#auto-reply-group-count').textContent = autoReplyGroups.length;
    $('#' + note).textContent = selected.length + ' groups saved.';
  } catch(e) { $('#' + note).textContent = e.message; }
}
$('#save-posting-groups').addEventListener('click', () => saveGroupSelection('posting'));
$('#save-reply-groups').addEventListener('click', () => saveGroupSelection('reply'));
async function refreshSavedGroupCounts(){
  try{
    const response=await fetch('/api/groups/saved',{cache:'no-store'});
    if(!response.ok)return;
    const data=await response.json();
    const postingCount=Number(data.postingGroupCount ?? (data.postingGroups||[]).length);
    const replyCount=Number(data.autoReplyGroupCount ?? (data.autoReplyGroups||[]).length);
    if($('#home-posting-groups'))$('#home-posting-groups').textContent=postingCount;
    if($('#home-reply-groups'))$('#home-reply-groups').textContent=replyCount;
    if($('#auto-reply-group-count'))$('#auto-reply-group-count').textContent=replyCount;
    // Do not write the count into the page container; that replaces the entire group-management UI.
  }catch{}
}
async function persistPostingGap(gap) {
  const note = $('#home-gap-note');
  if (note) note.textContent = 'Saving…';
  try {
    const r = await fetch('/api/posting-gap',{method:'PUT',cache:'no-store',headers:{'Content-Type':'application/json'},body:JSON.stringify({postingGapSeconds:Number(gap)})});
    const data = await r.json().catch(()=>({}));
    if(!r.ok || data.ok !== true) throw new Error(data.error || 'Server did not confirm the saved gap.');
    const savedGap = Number(data.postingGapSeconds);
    $('#home-posting-gap').value = savedGap;
    $('#home-gap-value').textContent = savedGap + ' sec';
    if(note) note.textContent = 'Saved on server · ' + savedGap + ' seconds';
  } catch(error) {
    if(note) note.textContent = 'Save failed · ' + error.message;
    throw error;
  }
}
$('#home-posting-gap').addEventListener('input', e => {
  $('#home-gap-value').textContent = e.target.value + ' sec';
  if($('#home-gap-note')) $('#home-gap-note').textContent = 'Release slider to save…';
});
$('#home-posting-gap').addEventListener('change', e => {
  persistPostingGap(e.target.value).catch(()=>{});
});
$('#home-posting-gap').addEventListener('pointerup', e => {
  persistPostingGap(e.currentTarget.value).catch(()=>{});
});

async function loadControlStatus(){
 try{const r=await fetch('/api/control/status');const d=await r.json();if(!r.ok)throw new Error(d.error||'Status unavailable');
 $('#runtime-status').textContent=d.process.running?'RUNNING':'STOPPED';$('#runtime-status').className='pill '+(d.process.running?'on':'off');
 $('#runtime-revision').textContent=d.revision;$('#runtime-branch').textContent=d.branch;$('#runtime-behind').textContent=d.behind;
 $('#runtime-note').textContent=d.process.error||(d.behind?'GitHub updates available.':'No pending updates.');
 }catch(e){$('#runtime-note').textContent=e.message;}
}
$('#check-updates').addEventListener('click',loadControlStatus);
$('#run-git-pull').addEventListener('click',async()=>{if(!await showConfirm({title:'Update bot from GitHub?',message:'The latest safe fast-forward update from origin/main will be downloaded. Local changes will not be overwritten.',confirmText:'Pull updates',icon:'↓'}))return;$('#update-note').textContent='Checking and downloading…';try{const r=await fetch('/api/control/update',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'});const d=await r.json();if(!r.ok)throw new Error(d.error||'Update failed');$('#update-note').textContent=d.message+(d.output?' '+d.output:'');await loadControlStatus();}catch(e){$('#update-note').textContent=e.message;}});
$('#start-bot').addEventListener('click',async()=>{ $('#process-note').textContent='Starting…';try{const r=await fetch('/api/control/start',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'});const d=await r.json();if(!r.ok)throw new Error(d.error||'Start failed');$('#process-note').textContent=d.message;setTimeout(loadControlStatus,1200);}catch(e){$('#process-note').textContent=e.message;}});
$('#restart-bot').addEventListener('click',async()=>{if(!await showConfirm({title:'Restart bot?',message:'The bot process will restart. WhatsApp and dashboard services may briefly disconnect.',confirmText:'Restart now',icon:'↻',danger:true}))return;$('#process-note').textContent='Restarting…';try{const r=await fetch('/api/control/restart',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'});const d=await r.json();if(!r.ok)throw new Error(d.error||'Restart failed');$('#process-note').textContent=d.message;}catch(e){$('#process-note').textContent=e.message;}});
function formatHealthDuration(ms){if(!ms)return '—';const m=Math.floor(ms/60000),h=Math.floor(m/60),d=Math.floor(h/24);return d?d+'d '+h%24+'h':h?h+'h '+m%60+'m':m+'m';}
async function loadWhatsAppHealth(){try{const r=await fetch('/api/whatsapp/health',{cache:'no-store'});if(!r.ok)return;const d=await r.json();$('#health-connection').textContent=d.connected?'Connected':'Disconnected';$('#health-uptime').textContent=formatHealthDuration(d.uptimeMs);$('#health-reconnects').textContent=d.reconnects??0;$('#health-sends').textContent=d.sendSuccess??0;$('#health-errors').textContent=d.sendErrors??0;$('#health-activity').textContent=d.lastActivity?new Date(d.lastActivity).toLocaleTimeString([], {hour:'2-digit',minute:'2-digit'}):'—';const pill=$('#health-risk');pill.textContent=(d.risk||'LOW')+' SIGNAL';pill.className='pill '+(d.risk==='HIGH'?'off':d.risk==='MEDIUM'?'off':'on');$('#health-note').textContent=d.risk==='HIGH'?'Frequent reconnects or send errors detected. Check WhatsApp connection and logs.':'Technical signals look normal. This is not a guarantee against account restrictions.';}catch{}}
loadWhatsAppHealth();setInterval(loadWhatsAppHealth,10000);
async function loadLiveBotEvents(){try{const r=await fetch('/api/live/events',{cache:'no-store'});if(!r.ok)return;const d=await r.json();const box=$('#live-bot-events');if(!box)return;box.replaceChildren();if(!(d.events||[]).length){box.textContent='Waiting for bot events…';return;}for(const event of d.events){const row=document.createElement('div');row.className='live-event';const time=document.createElement('time');time.textContent=new Date(event.time).toLocaleTimeString();const body=document.createElement('div');const title=document.createElement('strong');title.textContent=event.type;const detail=document.createElement('p');detail.textContent=event.message;body.append(title,detail);row.append(time,body);box.append(row);}}catch{}}
loadLiveBotEvents();setInterval(loadLiveBotEvents,2000);
async function refreshWhatsApp() {
  try {
    const response = await fetch('/api/whatsapp/status?ts=' + Date.now(), { cache: 'no-store' });
    const data = await response.json();
    const reportedState = String(data.state || '').toLowerCase();
    const connected = data.connected === true || reportedState === 'connected';
    const topState = connected ? 'connected' : reportedState.replace(/-/g, ' ') || 'disconnected';
    $('#wa-top-status').textContent = 'WhatsApp ' + topState;
    if (connected) {
      $('#pair-message').textContent = 'WhatsApp linked successfully. Your device is connected.';
      $('#pair-code-wrap').hidden = true;
    }
    const state = connected ? 'connected' : String(data.state || 'disconnected').toLowerCase();
    const stateLabel = connected ? 'CONNECTED' : state === 'waiting-network' ? 'WAITING FOR INTERNET' : state === 'connecting' || state === 'reconnecting' ? 'CONNECTING' : state === 'error' ? 'ERROR' : 'DISCONNECTED';
    const pairStatus = $('#pair-status');
    if (pairStatus) {
      pairStatus.textContent = stateLabel;
      pairStatus.className = 'pill ' + (connected ? 'on' : 'off');
    }
    $('#wa-profile-name').textContent = connected ? (data.name || 'WhatsApp account') : 'Not connected';
    $('#wa-profile-number').textContent = connected ? '+' + (data.phone || '') : 'Connect WhatsApp to view account details.';
    $('#wa-profile-state').textContent = connected ? '● CONNECTED' : '● DISCONNECTED';
    $('#wa-profile-state').classList.toggle('connected', connected);
    $('#wa-profile-type').textContent = connected ? 'Linked WhatsApp account' : 'Account details';
    const profilePic = $('#wa-profile-pic');
    const fallback = $('#wa-profile-fallback');
    profilePic.onerror = () => { profilePic.hidden = true; fallback.hidden = false; };
    if (connected && data.profilePic) { profilePic.hidden = false; fallback.hidden = true; profilePic.src = data.profilePic; }
    else { profilePic.hidden = true; profilePic.removeAttribute('src'); fallback.hidden = false; }
  } catch {}
}
$('#request-code').addEventListener('click', async () => {
  const phone = $('#phone-number').value.trim();
  const digits = phone.replace(/\D/g, '');
  if (digits.length < 8 || digits.length > 15) {
    $('#pair-message').textContent = 'Enter the full phone number with country code (8–15 digits).';
    return;
  }
  const button = $('#request-code');
  button.disabled = true;
  button.textContent = 'Requesting…';
  $('#pair-message').textContent = 'Connecting to WhatsApp and requesting a pairing code…';
  $('#pair-code-wrap').hidden = true;
  try {
    const response = await fetch('/api/whatsapp/pair', {method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({phone:digits})});
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || 'Pairing failed');
    $('#pair-code').textContent = result.code;
    $('#pair-code-wrap').hidden = false;
    $('#pair-message').textContent = 'Use this code immediately on your phone: WhatsApp → Linked devices → Link a device → Link with phone number. If WhatsApp rejects it, request a fresh code and enter it right away.';
    await refreshWhatsApp();
  } catch (error) {
    $('#pair-message').textContent = error.message;
    await refreshWhatsApp();
  } finally {
    button.disabled = false;
    button.textContent = 'Get pairing code';
  }
});
$('#copy-pair-code').addEventListener('click', async () => {
  const code = $('#pair-code').textContent.trim();
  if (!code) return;
  try {
    await navigator.clipboard.writeText(code);
    $('#copy-pair-code').textContent = 'Copied ✓';
  } catch {
    const field = document.createElement('textarea');
    field.value = code;
    field.style.position = 'fixed';
    field.style.opacity = '0';
    document.body.appendChild(field);
    field.select();
    const copied = document.execCommand('copy');
    field.remove();
    $('#copy-pair-code').textContent = copied ? 'Copied ✓' : 'Select code to copy';
  }
  setTimeout(() => { $('#copy-pair-code').textContent = 'Copy code'; }, 2200);
});
$('#disconnect-wa').addEventListener('click', async () => {
  if (!await showConfirm({title:'Disconnect and reset saved session?',message:'This clears the saved WhatsApp link from this project so you can request a fresh pairing code. You will need to link the account again.',confirmText:'Reset session',icon:'!',danger:true})) return;
  const response = await fetch('/api/whatsapp/disconnect', {method:'POST'});
  const result = await response.json().catch(() => ({}));
  if (!response.ok) { $('#pair-message').textContent = result.error || 'Could not disconnect WhatsApp.'; return; }
  $('#pair-code-wrap').hidden = true;
  $('#pair-message').textContent = 'Saved WhatsApp session cleared. You can request a fresh pairing code.';
  await refreshWhatsApp();
});
function apiKeyStatus(key) {
 const status=String(key.status||'').toLowerCase(), message=String(key.healthMessage||'').toLowerCase();
 if(status==='active')return {label:'ACTIVE',hint:'Ready to use',tone:'active'};
 if(status==='quota-exceeded'||(status==='invalid'&&/quota|resource_exhausted|rate.?limit|exceeded your current quota/.test(message)))return {label:'QUOTA LIMIT',hint:'Google quota limit reached',tone:'warning'};
 if(status==='invalid')return {label:'NEEDS CHECK',hint:key.healthMessage ? ('Verification failed: ' + String(key.healthMessage).slice(0,180)) : 'Verification failed · tap Check',tone:'danger'};
 if(status==='unverified')return {label:'UNVERIFIED',hint:'Not verified yet',tone:'muted'};
 return {label:'CHECKING',hint:'Status not confirmed',tone:'muted'};
}
async function renderApiKeys(){
 try{
  const r=await fetch('/api/settings',{cache:'no-store'}),d=await r.json(),list=$('#api-key-list');if(!list)return;list.replaceChildren();
  const keys=Array.isArray(d.apiKeys)?d.apiKeys:[];
  keys.forEach(key=>{
   const status=apiKeyStatus(key),row=document.createElement('article');row.className='api-key-card';
   const top=document.createElement('div');top.className='api-key-card-top';
   const name=document.createElement('strong');name.className='api-key-name';name.textContent=key.label||'API Key';
   const pill=document.createElement('span');pill.className='api-key-status '+status.tone;pill.textContent=status.label;top.append(name,pill);
   const provider=document.createElement('div');provider.className='api-key-provider';provider.textContent=key.provider||'Provider';
   const hint=document.createElement('p');hint.className='api-key-hint';hint.textContent=status.hint;
   const timer=document.createElement('p');timer.className='api-key-countdown';timer.dataset.resetAt=key.quotaResetAt||'';timer.textContent=key.quotaResetAt?'Retry available in —':'Google did not provide a retry time · tap Check';timer.hidden=status.label!=='QUOTA LIMIT';
   const actions=document.createElement('div');actions.className='api-key-actions';
   const check=document.createElement('button');check.type='button';check.className='text-button';check.textContent='Check';
   check.addEventListener('click',async()=>{check.disabled=true;check.textContent='Checking…';try{const rr=await fetch('/api/keys/'+encodeURIComponent(key.id)+'/check',{method:'POST'}),dd=await rr.json();if(!rr.ok)throw new Error(dd.error||'Check failed');await renderApiKeys();}catch{showToast('Key check नहीं हो पाया। बाद में फिर कोशिश करें।','error');check.disabled=false;check.textContent='Check';}});
   const remove=document.createElement('button');remove.type='button';remove.className='danger-button';remove.textContent='Remove';
   remove.addEventListener('click',async()=>{if(!await showConfirm({title:'Remove API key?',message:'इस key का इस्तेमाल AI फीचर्स नहीं कर पाएँगे।',confirmText:'Remove',danger:true}))return;const rr=await fetch('/api/keys/'+encodeURIComponent(key.id),{method:'DELETE'}),result=await rr.json();if(!rr.ok){showToast(result.error||'Remove failed','error');return;}await loadSettings();await renderApiKeys();});
   actions.append(check,remove);row.append(top,provider);row.append(hint,timer,actions);list.append(row);
  });
  const active=keys.filter(k=>k.status==='active').length,problem=keys.filter(k=>['invalid','quota-exceeded','needs-attention'].includes(String(k.status||'').toLowerCase())).length;
  $('#api-total').textContent=keys.length;$('#api-active').textContent=active;$('#api-problem').textContent=problem;$('#api-percent').textContent=(keys.length?Math.round(active/keys.length*100):0)+'%';
  if(!list.children.length){const empty=document.createElement('p');empty.className='small muted';empty.textContent='अभी कोई API key नहीं जोड़ी गई है।';list.append(empty);}
 }catch{}
}
$('#add-api').addEventListener('click', async () => {
  const provider = $('#api-provider').value;
  const secret = $('#api-secret').value.trim();
  if (!secret) { $('#api-note').textContent = 'API key पेस्ट करें।'; return; }
  try {
    const r = await fetch('/api/keys', {method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({provider,secret})});
    const raw = await r.text(); let d = {}; try { d = raw ? JSON.parse(raw) : {}; } catch { throw new Error('Server ने सही जवाब नहीं दिया। Terminal में server.js का error देखें और npm start से दोबारा चलाएँ।'); } if (!r.ok) throw new Error(d.error || ('Server error ' + r.status));
    $('#api-secret').value = '';
    $('#api-note').textContent = d.key.status==='active' ? 'API key verify हो गई और ACTIVE है।' : (d.key.status==='invalid' ? 'Key सेव है, लेकिन verification में समस्या आई। नीचे status देखें।' : 'Key सेव है, लेकिन automatic verification उपलब्ध नहीं है।');
    await loadSettings(); await renderApiKeys(); showToast(d.key.status==='active'?'API key verified and active.':'API key saved; check its status.');
  } catch (error) { $('#api-note').textContent = error instanceof TypeError ? 'Dashboard server से कनेक्शन नहीं हो पाया। Terminal में npm start चल रहा है या नहीं, जाँचें।' : error.message; }
});

loadPostingGap();
refreshSavedGroupCounts();
setInterval(refreshSavedGroupCounts,3000);
loadSettings();
renderApiKeys();
loadManualLibrary();
loadMediaCount();
loadContentCount();
loadFunStatus();
setInterval(loadFunStatus, 3000);
restoreSavedGroups();
refreshWhatsApp();
setInterval(refreshWhatsApp, 5000);
function updateApiKeyCountdowns(){
 document.querySelectorAll('.api-key-countdown[data-reset-at]').forEach(node=>{
  const reset=Date.parse(node.dataset.resetAt);if(!Number.isFinite(reset))return;
  const left=Math.max(0,Math.ceil((reset-Date.now())/1000));
  if(left>0){const m=Math.floor(left/60),s=left%60;node.textContent='Retry available in '+String(m).padStart(2,'0')+':'+String(s).padStart(2,'0');return;}
  if(node.dataset.checked!=='1'){node.dataset.checked='1';node.textContent='Retry time reached · checking key…';const button=node.closest('.api-key-card')?.querySelector('.api-key-actions .text-button');if(button&&!button.disabled)button.click();}
 });
}
setInterval(updateApiKeyCountdowns,1000);
