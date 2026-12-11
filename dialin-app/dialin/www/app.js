import { GaggiMate } from './lib/gm.js';
import { shotChart } from './lib/chart.js';
import { aiSettings, DEFAULT_MODEL } from './lib/ai.js';
import { initBeans, thumbSrc } from './beans.js';
import { fetchProfileThumb } from './lib/thumb.js';
import { offsetForShot } from './lib/dialin.js';
import { initMachine } from './machine.js';
import { initFeedback } from './feedback.js';

const gm = new GaggiMate();
const $ = sel => document.querySelector(sel);
const esc = s =>
  String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

let pluginInfo = null;
let appSettings = {
  dose: 18,
  freshDays: 60,
  grinder: { brand: 'DF64', model: 'DF64 Gen 2', step: 0.5, baseline: null, finerIsLower: true },
};
const GRINDER_PRESETS = { 'DF64 Gen 2': 0.5 };
let currentTab = 'shot';

// ---------------------------------------------------------------- tabs
for (const btn of document.querySelectorAll('[data-tab]')) {
  btn.addEventListener('click', () => showTab(btn.dataset.tab));
}
const tabFromHash = () => (location.hash || '#shot').slice(1).replace(/[^a-z]/g, '') || 'shot';
// Back, forward, and any link to #beans or #settings switch tabs.
window.addEventListener('hashchange', () => showTab(tabFromHash(), false));

function showTab(name, setHash = true) {
  if (!document.getElementById(`tab-${name}`)) name = 'shot';
  if (setHash && tabFromHash() !== name) location.hash = `#${name}`;
  currentTab = name;
  for (const btn of document.querySelectorAll('[data-tab]')) btn.setAttribute('aria-selected', btn.dataset.tab === name);
  for (const sec of document.querySelectorAll('.tab')) sec.hidden = sec.id !== `tab-${name}`;
  if (name === 'profiles') renderProfiles();
  if (name === 'beans') beans.render();
  if (name === 'settings') renderSettings();
  if (name === 'machine') machine.show();
  else machine.hide();
  feedback.check(); // a shot waiting to be rated follows the person between tabs
  history.replaceState(null, '', `#${name}`);
}

function toast(message, kind = 'info') {
  const el = $('#toast');
  el.textContent = message;
  el.className = `toast ${kind}`;
  el.hidden = false;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => (el.hidden = true), 4000);
}

// ---------------------------------------------------------------- connection + machine
gm.addEventListener('connection', e => {
  const el = $('#conn');
  el.textContent = e.detail ? 'Connected' : 'Offline';
  el.className = `conn ${e.detail ? 'on' : 'off'}`;
  if (e.detail) {
    loadLastShot();
    loadAppSettings();
    if (currentTab === 'profiles') renderProfiles();
    if (currentTab === 'beans') beans.refreshList();
  }
});

gm.addEventListener('status', e => renderMachine(e.detail));
gm.addEventListener('evt:history-shot-saved', () => {
  toast('New shot saved');
  loadLastShot();
});

function renderMachine(s) {
  if (!s) return;
  const temp = typeof s.ct === 'number' ? `${s.ct.toFixed(1)} °C` : '—';
  const target = typeof s.tt === 'number' ? ` / ${Math.round(s.tt)} °C` : '';
  const busy = s.process && s.process.a ? '<span class="pill busy">Brewing</span>' : '';
  $('#machine').innerHTML = `
    <div><span class="label">Active profile</span><strong>${esc(s.p || '—')}</strong> ${busy}</div>
    <div><span class="label">Boiler</span><strong>${temp}${target}</strong></div>`;
}

// ---------------------------------------------------------------- last shot
async function loadLastShot() {
  const el = $('#shot');
  try {
    const shots = await gm.recentShots(1);
    if (!shots.length) {
      el.innerHTML = '<h2>Last shot</h2><p class="muted">No shots yet. Pull one and it will appear here.</p>';
      return;
    }
    const meta = shots[0];
    const [shot, notes, calibration] = await Promise.all([
      gm.loadShot(meta.id),
      gm.getNotes(meta.id).catch(() => null),
      gm.getAll('calibration').catch(() => []),
    ]);
    const previous = shots.length > 1 ? shots[1] : null;
    el.innerHTML = renderShot(meta, shot, notes, {
      offset: offsetForShot(calibration, { id: meta.id, timestamp: meta.timestamp }, pluginInfo?.tempOffset ?? null),
      before: previous ? offsetForShot(calibration, { id: previous.id, timestamp: previous.timestamp }, pluginInfo?.tempOffset ?? null) : null,
    });
  } catch (err) {
    el.innerHTML = `<h2>Last shot</h2><p class="error">${esc(err.message)}</p>`;
  }
}

function seconds(ms) {
  return ms ? (ms / 1000).toFixed(1) : '—';
}

function renderShot(meta, shot, notes, calib = {}) {
  const when = meta.timestamp ? new Date(meta.timestamp * 1000).toLocaleString() : '';
  const samples = shot.samples || [];
  const peak = samples.length ? Math.max(...samples.map(s => s.cp || 0)) : 0;
  const yieldG = shot.volume ?? meta.volume;
  const dose = notes?.doseIn ? Number(notes.doseIn) : null;
  const ratio = dose && yieldG ? `1:${(yieldG / dose).toFixed(1)}` : '—';
  const stats = [
    ['Time', `${seconds(shot.duration || meta.duration)} s`],
    ['Yield', yieldG ? `${yieldG.toFixed(1)} g` : '—'],
    ['Ratio', ratio],
    ['Peak pressure', `${peak.toFixed(1)} bar`],
  ]
    .map(([k, v]) => `<div class="stat"><span class="label">${k}</span><strong>${v}</strong></div>`)
    .join('');
  const noteRows = notes
    ? [
        ['Bean', notes.beanType],
        ['Grind', notes.grindSetting],
        ['Dose', notes.doseIn && `${notes.doseIn} g`],
        ['Taste', notes.balanceTaste],
        ['Rating', notes.rating ? '★'.repeat(notes.rating) : ''],
        ['Notes', notes.notes],
      ]
        .filter(([, v]) => v)
        .map(([k, v]) => `<dt>${k}</dt><dd>${esc(v)}</dd>`)
        .join('')
    : '';
  // The machine's calibration is part of what made this shot taste as it did.
  // Target temperature as the machine held it during the shot (tt in the samples).
  const targets = samples.map(x => x.tt).filter(v => typeof v === 'number' && v > 0);
  const setTemp = targets.length ? Math.round(targets[Math.floor(targets.length / 2)]) : null;
  const offsetBlock =
    calib.offset == null
      ? ''
      : `<div class="calib-row">
          <div><span class="label">Brew temperature</span><strong>${setTemp ? `${setTemp} °C` : '—'}</strong>
          <span class="muted small"> set · machine offset ${fmtOffset(calib.offset)}</span></div>
          ${calib.before == null || calib.before === calib.offset
            ? '<span class="pill">same as last shot</span>'
            : `<span class="pill alarm">offset changed from ${fmtOffset(calib.before)}</span>`}
        </div>`;
  return `
    <div class="shot-head"><h2>Last shot</h2><span class="muted">#${esc(meta.id)} · ${esc(when)}</span></div>
    <p class="profile-name">${esc(shot.profile || meta.profile || '')}</p>
    <div class="stats">${stats}</div>
    ${offsetBlock}
    ${shotChart(shot)}
    ${noteRows ? `<dl class="facts notes">${noteRows}</dl>` : '<p class="muted">No tasting notes for this shot yet.</p>'}
    ${shot.incomplete ? '<p class="muted">This shot log is incomplete.</p>' : ''}`;
}

// ---------------------------------------------------------------- profiles
async function renderProfiles() {
  const list = $('#profiles');
  if (!gm.connected) {
    list.innerHTML = '<li class="muted">Waiting for the machine…</li>';
    return; // re-rendered when the connection opens
  }
  list.innerHTML = '<li class="muted">Loading…</li>';
  try {
    let profiles = (await gm.listProfiles()).filter(p => !p.utility);
    if (!profiles.length) {
      list.innerHTML = '<li class="muted">No brew profiles found.</li>';
      return;
    }
    const selectedId = gm.status?.puid;
    const [checks, beans, recent] = await Promise.all([
      Promise.all(
        profiles.map(p => {
          const copy = { ...p };
          delete copy.id; // check the values themselves, not the change from the stored copy
          return gm.checkProfile(copy).catch(err => ({ ok: false, errors: [err.message] }));
        }),
      ),
      gm.getAll('beans').catch(() => []),
      gm.recentShots(50).catch(() => []),
    ]);
    // Most recently used first; profiles with no shots in the recent window keep
    // their stored order after them.
    const lastUsed = new Map();
    for (const e of recent) {
      const t = Number(e.timestamp) || 0;
      if (e.profileId && t > (lastUsed.get(e.profileId) || 0)) lastUsed.set(e.profileId, t);
    }
    profiles = profiles
      .map((p, i) => ({ p, i, t: lastUsed.get(p.id) || 0 }))
      .sort((a, b) => b.t - a.t || a.i - b.i)
      .map(x => x.p);
    const beanFor = Object.fromEntries(beans.filter(b => b.profileId).map(b => [b.profileId, b]));
    const blank = 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48"><text x="24" y="31" font-size="22" text-anchor="middle">☕</text></svg>');
    list.innerHTML = profiles
      .map((p, i) => {
        const c = checks[i];
        const bean = beanFor[p.id];
        const status = c.ok
          ? '<span class="ok-mark" title="Within the safety limits">✓</span>'
          : `<details class="limits"><summary><span class="pill alarm">⚠ Limits</span></summary>
              <p class="small muted">Outside the safety limits. It still brews normally; Dial-in just won't create or edit profiles like it.</p>
              <ul class="errors">${c.errors.map(e => `<li>${esc(e)}</li>`).join('')}</ul></details>`;
        const used = lastUsed.get(p.id);
        const meta = [bean?.roaster, used ? `last used ${relativeDay(used)}` : '', p.temperature ? `${p.temperature} °C` : '', `${p.phases?.length || 0} phase${p.phases?.length === 1 ? '' : 's'}`].filter(Boolean).join(' · ');
        return `<li class="with-thumb"><img class="thumb" alt="" data-pid="${esc(p.id)}" src="${esc(bean ? thumbSrc(bean) : blank)}"/>
          <div class="grow"><div class="row"><strong class="clip">${esc(p.label)}</strong>${p.id === selectedId ? '<span class="pill">Active</span>' : ''}${c.ok ? status : ''}</div>
          <div class="muted small">${esc(meta)}</div>${c.ok ? '' : status}</div></li>`;
      })
      .join('');
    // Profiles not made by Dial-in: show their GaggiMate picture, if any (one at a time).
    for (const p of profiles.filter(p => !beanFor[p.id])) {
      if (currentTab !== 'profiles') break;
      const url = await fetchProfileThumb(p.id).catch(() => null);
      const img = list.querySelector(`img[data-pid="${CSS.escape(p.id)}"]`);
      if (url && img) img.src = url;
    }
  } catch (err) {
    list.innerHTML = `<li class="error">${esc(err.message)}</li>`;
  }
}

// ---------------------------------------------------------------- settings
const LIMIT_FIELDS = [
  ['maxPressure', 'Max brew pressure', 'bar', 0.5],
  ['maxPreinfusionPressure', 'Max pre-infusion pressure', 'bar', 0.5],
  ['minTemperature', 'Min temperature', '°C', 0.5],
  ['maxTemperature', 'Max temperature', '°C', 0.5],
  ['minFlow', 'Min flow', 'g/s', 0.1],
  ['maxFlow', 'Max flow', 'g/s', 0.1],
  ['maxTotalDuration', 'Max shot time', 's', 1],
  ['maxPhaseDuration', 'Max time for one phase', 's', 1],
  ['maxYield', 'Max yield', 'g', 1],
  ['maxTemperatureStep', 'Max temperature change per shot', '°C', 0.5],
  ['maxPressureStep', 'Max pressure change per shot', 'bar', 0.5],
  ['maxYieldStep', 'Max yield change per shot', 'g', 1],
];

$('#gate').addEventListener('submit', async e => {
  e.preventDefault();
  const f = Object.fromEntries(new FormData(e.target).entries());
  try {
    const res = await gm.setGate({
      enabled: !!f.enabled,
      preheatMinutes: Number(f.preheatMinutes) || 0,
      standbyMinutes: Number(f.standbyMinutes) || 0,
      flushesRequired: Number(f.flushesRequired) || 0,
      temperatureTolerance: Number(f.temperatureTolerance) || 0,
      maxRestingPressure: Number(f.maxRestingPressure) || 0,
    });
    // Keep the status in step so the Machine tab shows the new figures at once.
    if (pluginInfo?.ready && res.gate) {
      Object.assign(pluginInfo.ready, {
        enabled: res.gate.enabled,
        preheatRequiredS: res.gate.preheatMinutes * 60,
        standbyMinutes: res.gate.standbyMinutes,
        flushesRequired: res.gate.flushesRequired,
        temperatureTolerance: res.gate.temperatureTolerance,
        maxRestingPressure: res.gate.maxRestingPressure,
      });
    }
    toast('Saved on the machine.', 'ok');
    renderGateSettings();
  } catch (err) {
    toast(err.message, 'error');
  }
});

async function renderSettings() {
  renderGateSettings();
  try {
    pluginInfo = await gm.pluginStatus();
  } catch (err) {
    $('#limits').innerHTML = `<p class="error">${esc(err.message)}</p>`;
    return;
  }
  renderAppSettings();
  const { limits, hardLimits } = pluginInfo;
  $('#limits').innerHTML =
    LIMIT_FIELDS.map(([key, label, unit, step]) => {
      const hard = hardLimits[key];
      const hint =
        hard === undefined
          ? ''
          : `<span class="muted small">${key.startsWith('min') ? 'Machine allows no lower than' : 'Machine allows no higher than'} ${hard} ${unit}</span>`;
      return `<label><span>${label}</span>
        <span class="input"><input type="number" name="${key}" step="any" value="${limits[key]}" inputmode="decimal"/><span class="unit">${unit}</span></span>${hint}</label>`;
    }).join('') + '<button type="submit" class="primary">Save limits</button>';

  const gb = b => (b / 1024 ** 3).toFixed(1);
  const rows = [
    ['Dial-in plugin', pluginInfo.version],
    // The app code's own fingerprint: it changes with every build, so this says which
    // one is really running (the plugin version alone can be the same across builds).
    ['App version', (pluginInfo.appVersion || '—').slice(0, 8)],
    ['SD card', pluginInfo.sdCard ? 'Fitted' : 'Not found'],
    ['Space used', pluginInfo.totalBytes ? `${gb(pluginInfo.usedBytes)} of ${gb(pluginInfo.totalBytes)} GB` : '—'],
    ['App files', pluginInfo.appInstalled ? 'On SD card' : 'Missing'],
  ];
  $('#storage').innerHTML = rows.map(([k, v]) => `<dt>${k}</dt><dd>${esc(v)}</dd>`).join('');
}

async function loadAppSettings() {
  try {
    const saved = await gm.getRecord('settings', 'app');
    if (saved) appSettings = { ...appSettings, ...saved, grinder: { ...appSettings.grinder, ...(saved.grinder || {}) } };
  } catch {
    /* defaults */
  }
  try {
    pluginInfo = pluginInfo || (await gm.pluginStatus());
  } catch {
    /* limits default inside the logic */
  }
  if (currentTab === 'machine') machine.render();
  if (currentTab === 'settings') {
    renderAppSettings();
    renderGateSettings();
  }
  // The machine's status carries the temperature offset, and the coffees and the last
  // shot are drawn before it arrives: draw them again now that it is known.
  if (currentTab === 'beans') beans.refreshList();
  loadLastShot();
}

function renderGateSettings() {
  const g = pluginInfo?.ready;
  if (!g) return;
  $('#gate').innerHTML = `
    <label class="check"><input type="checkbox" name="enabled" ${g.enabled ? 'checked' : ''}/> <span>Check the machine is ready before a shot</span></label>
    <label><span>Warm up for</span><span class="input"><input name="preheatMinutes" type="number" min="0" max="120" step="1" value="${g.preheatRequiredS / 60}" inputmode="numeric"/><span class="unit">min</span></span>
      <span class="muted small">After the machine has been in standby a while, a shot needs this long in brew mode first.</span></label>
    <label><span>Standby that counts as cold</span><span class="input"><input name="standbyMinutes" type="number" min="0" max="240" step="1" value="${g.standbyMinutes}" inputmode="numeric"/><span class="unit">min</span></span></label>
    <label><span>Temperature tolerance</span><span class="input"><input name="temperatureTolerance" type="number" min="0" max="10" step="0.5" value="${g.temperatureTolerance}" inputmode="decimal"/><span class="unit">°C</span></span>
      <span class="muted small">How far from the profile's brew temperature still counts as ready. 0 turns the check off.</span></label>
    <label><span>Pressure left in the head</span><span class="input"><input name="maxRestingPressure" type="number" min="0" max="10" step="0.1" value="${g.maxRestingPressure}" inputmode="decimal"/><span class="unit">bar</span></span>
      <span class="muted small">Most the head may hold before a shot. Above it, bleed the pressure off at the steam valve. 0 turns the check off.</span></label>
    <label><span>Flushes before a shot</span><span class="input"><input name="flushesRequired" type="number" min="0" max="10" step="1" value="${g.flushesRequired}" inputmode="numeric"/><span class="unit">flushes</span></span>
      <span class="muted small">Counted again after every shot.</span></label>
    <button type="submit" class="primary">Save</button>`;
}

function renderAppSettings() {
  const g = appSettings.grinder;
  $('#appsettings').innerHTML = `
    <label><span>Grinder</span><span class="input"><input name="model" value="${esc(g.model)}" style="width:150px;text-align:left"/></span>
      <span class="muted small">Change this if you get a new grinder. A new grinder starts a fresh grind history.</span></label>
    <label><span>Smallest step you use</span><span class="input"><input name="step" type="number" step="0.05" value="${g.step}" inputmode="decimal"/><span class="unit"></span></span>
      <span class="muted small">DF64 Gen 2: 0.5. Other grinders start at 0.25.</span></label>
    <label><span>Your usual espresso grind (medium roast)</span><span class="input"><input name="baseline" type="number" step="0.25" value="${g.baseline ?? ''}" inputmode="decimal"/><span class="unit"></span></span>
      <span class="muted small">Used to suggest a starting grind for new coffees.</span></label>
    <label class="check"><input type="checkbox" name="finerIsLower" ${g.finerIsLower ? 'checked' : ''}/> <span>Lower numbers are finer</span></label>
    <label><span>Usual dose</span><span class="input"><input name="dose" type="number" step="0.5" value="${appSettings.dose}" inputmode="decimal"/><span class="unit">g</span></span></label>
    <label><span>Coffee keeps for</span><span class="input"><input name="freshDays" type="number" step="1" min="0" value="${appSettings.freshDays ?? 60}" inputmode="numeric"/><span class="unit">days</span></span>
      <span class="muted small">Days after roasting, used when the bag has no use-by date printed. 0 = only warn on printed dates.</span></label>
    <button type="submit" class="primary">Save</button>
`;
  $('#aisettings').innerHTML = `
    <label><span>Anthropic API key</span><span class="input"><input name="apiKey" type="password" autocomplete="off" placeholder="sk-ant-…" value="${esc(aiSettings.apiKey || '')}" style="width:170px;text-align:left"/></span>
      <span class="muted small">Kept in this browser only. A phone, a second browser or the app added to your home screen each need their own.</span></label>
    <label class="check"><input type="checkbox" name="shareKey" ${sharedKey ? 'checked' : ''}/> <span>Share this key with my other devices</span></label>
    <p class="muted small">Stores the key on the machine's SD card so every device on your home network gets it. Anyone who can reach the machine could read it, so leave this off if that's not what you want.</p>
    <label><span>Model</span><span class="input"><input name="model" value="${esc(aiSettings.model)}" style="width:170px;text-align:left"/></span>
      <span class="muted small">Default ${DEFAULT_MODEL}.</span></label>
    <button type="submit" class="primary">Save</button>`;
}

$('#appsettings').addEventListener('submit', async e => {
  e.preventDefault();
  const f = Object.fromEntries(new FormData(e.target).entries());
  const model = f.model.trim() || 'Grinder';
  const changedGrinder = model !== appSettings.grinder.model;
  appSettings = {
    ...appSettings,
    dose: Number(f.dose) || 18,
    freshDays: f.freshDays === '' ? 60 : Math.max(0, Math.round(Number(f.freshDays) || 0)),
    grinder: {
      ...appSettings.grinder,
      model,
      step: Number(f.step) || GRINDER_PRESETS[model] || 0.25,
      baseline: f.baseline === '' ? null : Number(f.baseline),
      finerIsLower: !!f.finerIsLower,
      since: changedGrinder ? new Date().toISOString().slice(0, 10) : appSettings.grinder.since,
    },
  };
  if (changedGrinder && !f.step) appSettings.grinder.step = GRINDER_PRESETS[model] || 0.25;
  try {
    await gm.putRecord('settings', 'app', appSettings);
    toast('Saved.', 'ok');
    renderAppSettings();
  } catch (err) {
    toast(err.message, 'error');
  }
});

let sharedKey = '';
async function loadSharedKey() {
  const rec = await gm.getRecord('settings', 'ai').catch(() => null);
  sharedKey = rec?.apiKey || '';
  if (sharedKey && !aiSettings.apiKey) aiSettings.apiKey = sharedKey; // new device: pick it up
  if (currentTab === 'settings') renderAppSettings();
}

$('#aisettings').addEventListener('submit', async e => {
  e.preventDefault();
  const f = Object.fromEntries(new FormData(e.target).entries());
  const key = f.apiKey.trim();
  aiSettings.apiKey = key;
  aiSettings.model = f.model.trim();
  let where = 'in this browser';
  try {
    if (f.shareKey && key) {
      await gm.putRecord('settings', 'ai', { apiKey: key });
      sharedKey = key;
      where = 'in this browser and on the machine for your other devices';
    } else if (sharedKey) {
      await gm.putRecord('settings', 'ai', {});
      sharedKey = '';
      where = 'in this browser only; the shared copy on the machine was removed';
    }
  } catch (err) {
    toast(`Saved in this browser, but sharing failed: ${err.message}`, 'error');
    return renderAppSettings();
  }
  toast(`Saved ${where}.`, 'ok');
  renderAppSettings();
});

$('#limits').addEventListener('submit', async e => {
  e.preventDefault();
  const data = Object.fromEntries(
    [...new FormData(e.target).entries()].map(([k, v]) => [k, Number(v)]),
  );
  try {
    const res = await gm.setLimits(data);
    const clamped = Object.entries(data).filter(([k, v]) => res.limits[k] !== v);
    toast(clamped.length ? 'Saved. Some values were capped at the hard limits.' : 'Limits saved.', 'ok');
    renderSettings();
  } catch (err) {
    toast(err.message, 'error');
  }
});

// ---------------------------------------------------------------- start
const machine = initMachine({ gm, getStatus: () => pluginInfo });

const beans = initBeans({
  gm,
  root: $('#tab-beans'),
  toast,
  getSettings: () => ({ ...appSettings, limits: pluginInfo?.limits, tempOffset: pluginInfo?.tempOffset ?? null }),
});
const feedback = initFeedback({
  gm,
  toast,
  getSettings: () => ({ ...appSettings, limits: pluginInfo?.limits, tempOffset: pluginInfo?.tempOffset ?? null }),
  isBusy: () => beans.isBusy(),
  onDone: () => {
    if (currentTab === 'beans') beans.refreshList();
    loadLastShot();
  },
});
window.__dialinStarted = true;
loadSharedKey();
gm.connect();
showTab(tabFromHash(), false);

// "today" / "yesterday" / "6 days ago" / a date, from a shot timestamp in seconds.
function relativeDay(epochSeconds) {
  const then = new Date(epochSeconds * 1000);
  const startOf = d => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const days = Math.round((startOf(new Date()) - startOf(then)) / 86400000);
  if (days <= 0) return 'today';
  if (days === 1) return 'yesterday';
  if (days < 7) return `${days} days ago`;
  return then.toLocaleDateString();
}

export function fmtOffset(v) {
  const n = Number(v) || 0;
  return `${n > 0 ? '+' : ''}${n} °C`;
}
