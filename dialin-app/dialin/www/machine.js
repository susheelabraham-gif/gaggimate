// The Machine tab: GaggiMate's own dashboard, with the shot-readiness panel above it.
//
// The dashboard is the real thing in an iframe rather than a copy, so it always matches
// GaggiMate's, including the panels chosen in its own settings. Its navigation is hidden
// (same origin, so the styles can be injected) because Dial-in already has tabs.

const HIDE_NAV = `
  aside.sidebar, .fab { display: none !important; }
  body { background: transparent !important; }
  .bg-base-300 { background: transparent !important; }
`;

// Seconds as m:ss, the way a preheat is read.
export function fmtDuration(totalSeconds) {
  const s = Math.max(0, Math.round(Number(totalSeconds) || 0));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

// What the panel says about each condition, from the machine's own figures.
export function readyLines(ready) {
  if (!ready || !ready.enabled) return [];
  const out = [];
  const standby = ready.mode === 0;
  if (ready.preheatArmed) {
    const left = Math.max(0, ready.preheatRequiredS - Math.max(0, ready.preheatSeconds));
    out.push({
      key: 'preheat',
      label: 'Warmed up',
      value: `${fmtDuration(Math.max(0, ready.preheatSeconds))} of ${fmtDuration(ready.preheatRequiredS)}`,
      met: !!ready.preheatOk,
      note: ready.preheatOk ? 'Ready' : `${fmtDuration(left)} to go`,
    });
  } else if (!standby) {
    out.push({ key: 'preheat', label: 'Warmed up', value: 'Machine is hot', met: true, note: 'No long standby since the last shot' });
  }
  if (ready.temperatureTolerance > 0 && !standby) {
    const t = Number(ready.temperature);
    const target = Number(ready.targetTemperature);
    out.push({
      key: 'temperature',
      label: 'At brew temperature',
      value: Number.isFinite(t) ? `${t.toFixed(1)} °C` : '—',
      met: !!ready.temperatureOk,
      note: ready.temperatureOk
        ? `Holding at ${target.toFixed(0)} °C`
        : `Target ${target.toFixed(0)} °C ±${ready.temperatureTolerance} °C, and steady`,
    });
  }
  if (ready.maxRestingPressure > 0 && !standby && !ready.brewing) {
    const bar = Number(ready.pressure);
    out.push({
      key: 'pressure',
      label: 'Brew head pressure',
      value: Number.isFinite(bar) ? `${bar.toFixed(1)} bar` : '—',
      met: !!ready.pressureOk,
      note: ready.pressureOk
        ? `Under ${ready.maxRestingPressure} bar`
        : `Open the steam valve to let it down to ${ready.maxRestingPressure} bar`,
    });
  }
  out.push({
    key: 'flush',
    label: 'Brew head flushed',
    value: `${Math.min(ready.flushes, ready.flushesRequired)} of ${ready.flushesRequired}`,
    met: !!ready.flushOk,
    note: ready.flushOk ? 'Ready' : `${ready.flushesRequired - ready.flushes} more before the next shot`,
  });
  return out;
}

export function initMachine({ gm, getStatus }) {
  const panel = document.getElementById('ready');
  const frame = document.getElementById('dash');
  let loaded = false;
  let timer = null;
  let poll = null;
  let live = null; // the machine's own figures, refreshed while this tab is open

  function render() {
    const ready = live || getStatus()?.ready;
    if (!ready) {
      panel.innerHTML = '<p class="muted">Waiting for the machine…</p>';
      return;
    }
    if (!ready.enabled) {
      panel.innerHTML =
        '<div class="row spread"><strong>Shot readiness</strong><span class="muted small">off</span></div>' +
        '<p class="muted small">Dial-in is not checking the preheat or the flushes. Turn it back on in Settings.</p>';
      return;
    }
    const lines = readyLines(ready);
    const all = lines.every(l => l.met);
    const standby = ready.mode === 0;
    // The preheat clock ticks on between polls.
    panel.innerHTML =
      `<div class="row spread"><strong>Shot readiness</strong>
        <span class="pill ${standby ? '' : all ? 'ok' : 'alarm flashing'}">${standby ? 'In standby' : all ? 'Ready to brew' : 'Not ready'}</span></div>` +
      lines
        .map(
          l => `<div class="ready-row"><span>${l.label}</span>
            <span class="ready-value ${l.met ? 'met' : 'unmet'}">${l.value}</span>
            <span class="muted small">${l.note}</span></div>`,
        )
        .join('') +
      (standby
        ? '<p class="muted small">Wake the machine to start the preheat.</p>'
        : all
          ? ''
          : '<p class="small">Brewing now asks you to confirm first.</p>');
  }

  // The dashboard is only loaded once the tab is opened, and its navigation hidden
  // as soon as it is there.
  function mountDashboard() {
    if (loaded) return;
    loaded = true;
    frame.src = '/';
    const strip = () => {
      try {
        const doc = frame.contentDocument;
        if (!doc) return;
        if (!doc.getElementById('dialin-hide-nav')) {
          const style = doc.createElement('style');
          style.id = 'dialin-hide-nav';
          style.textContent = HIDE_NAV;
          doc.head.appendChild(style);
        }
      } catch {
        /* a browser that treats it as cross-origin: it still works, with its own menu */
      }
    };
    frame.addEventListener('load', () => {
      strip();
      // The dashboard draws itself after loading; keep trying briefly.
      let n = 0;
      const again = setInterval(() => {
        strip();
        if (++n > 10) clearInterval(again);
      }, 300);
    });
  }

  return {
    show() {
      mountDashboard();
      render();
      clearInterval(timer);
      clearInterval(poll);
      // Tick the clock locally every second; ask the machine every two, so a flush
      // or a wake-up shows up quickly without a request a second.
      timer = setInterval(() => {
        if (live?.preheatSeconds >= 0) live.preheatSeconds++;
        render();
      }, 1000);
      const refresh = async () => {
        try {
          const st = await gm.pluginStatus();
          if (st?.ready) {
            live = st.ready;
            render();
          }
        } catch {
          /* the machine answers again in a moment */
        }
      };
      refresh();
      poll = setInterval(refresh, 2000);
    },
    hide() {
      clearInterval(timer);
      clearInterval(poll);
      timer = poll = null;
    },
    render,
  };
}
