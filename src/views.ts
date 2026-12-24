function esc(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function renderLandingHtml(): string {
  return `<!doctype html>
<html lang="nl">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Wiscomex Klok</title>
  <link rel="icon" href="/icon.svg" type="image/svg+xml" />
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; background: #f1f5f9; color: #0f172a; display: flex; align-items: center; justify-content: center; min-height: 100vh; margin: 0; padding: 20px; }
    .card { background: #fff; border-radius: 16px; padding: 32px; max-width: 420px; width: 100%; box-shadow: 0 10px 30px rgba(15,23,42,0.08); text-align: center; }
    h1 { margin: 0 0 8px; font-size: 24px; color: #0f291e; }
    p { color: #475569; line-height: 1.5; margin: 0; font-size: 15px; }
  </style>
</head>
<body>
  <div class="card">
    <h1>Wiscomex Klok</h1>
    <p>Open je persoonlijke inkloklink (van je bureaublad, bookmarkbalk of telefoon-beginscherm) om direct in of uit te klokken.</p>
  </div>
</body>
</html>`;
}

export function renderClockHtml(opts: { employeeName: string; token: string }): string {
  const safeName = esc(opts.employeeName);
  const safeToken = esc(opts.token);

  return `<!doctype html>
<html lang="nl">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
  <title>Wiscomex Klok — ${safeName}</title>
  <meta name="theme-color" content="#0f291e" />
  <meta name="apple-mobile-web-app-capable" content="yes" />
  <meta name="apple-mobile-web-app-status-bar-style" content="black-translucent" />
  <meta name="apple-mobile-web-app-title" content="Klok ${safeName}" />
  <link rel="manifest" href="/u/${safeToken}/manifest.webmanifest" />
  <link rel="icon" href="/icon.svg" type="image/svg+xml" />
  <link rel="apple-touch-icon" href="/icon-192.png" />
  <style>
    :root {
      --bg: #f1f5f9; --card: #ffffff; --ink: #0f172a; --muted: #64748b;
      --brand: #0f291e; --green: #16a34a; --green-dark: #15803d;
      --red: #dc2626; --red-dark: #b91c1c; --border: #e2e8f0;
    }
    * { box-sizing: border-box; }
    body { margin: 0; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; background: var(--bg); color: var(--ink); -webkit-font-smoothing: antialiased; }
    .wrap { max-width: 520px; margin: 0 auto; padding: 16px 16px 40px; }
    header { display: flex; align-items: center; justify-content: space-between; margin-bottom: 14px; }
    .brand { display: flex; align-items: center; gap: 10px; font-weight: 700; font-size: 18px; color: var(--brand); }
    .brand img { width: 32px; height: 32px; border-radius: 8px; }
    .user-pill { background: #dcfce7; color: #166534; font-weight: 700; font-size: 14px; padding: 6px 12px; border-radius: 999px; }
    .card { background: var(--card); border-radius: 16px; padding: 20px; box-shadow: 0 4px 16px rgba(15,23,42,0.06); margin-bottom: 14px; border: 1px solid var(--border); }
    .status-row { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-bottom: 10px; }
    .badge { display: inline-flex; align-items: center; gap: 6px; font-size: 13px; font-weight: 700; padding: 5px 10px; border-radius: 999px; }
    .badge.open { background: #dcfce7; color: #166534; }
    .badge.done { background: #e0f2fe; color: #075985; }
    .badge.idle { background: #fef3c7; color: #92400e; }
    .dot { width: 8px; height: 8px; border-radius: 50%; background: currentColor; }
    .today-date { font-size: 13px; color: var(--muted); }
    .timer { font-size: 46px; font-weight: 800; letter-spacing: -1px; line-height: 1.1; margin: 8px 0 4px; font-variant-numeric: tabular-nums; }
    .subinfo { font-size: 14px; color: var(--muted); margin-bottom: 18px; min-height: 20px; }
    .btn-main { width: 100%; border: 0; border-radius: 14px; padding: 18px 20px; font-size: 19px; font-weight: 800; color: #fff; cursor: pointer; transition: transform 0.06s ease, opacity 0.15s ease; }
    .btn-main:active { transform: scale(0.985); }
    .btn-main:disabled { opacity: 0.6; cursor: wait; }
    .btn-in { background: var(--green); }
    .btn-in:hover { background: var(--green-dark); }
    .btn-out { background: var(--red); }
    .btn-out:hover { background: var(--red-dark); }
    .btn-undo { background: #ffffff; color: #0f172a; border: 1.5px solid #cbd5e1; width: 100%; border-radius: 12px; padding: 13px 16px; font-size: 14.5px; font-weight: 700; cursor: pointer; margin-top: 8px; }
    .btn-undo:hover { background: #f8fafc; }
    .btn-secondary { background: #f8fafc; color: var(--ink); border: 1px solid var(--border); border-radius: 10px; padding: 9px 13px; font-size: 13.5px; font-weight: 600; cursor: pointer; display: inline-flex; align-items: center; gap: 6px; }
    .btn-secondary:hover { background: #f1f5f9; }
    .btn-danger { background: #fef2f2; color: #b91c1c; border: 1px solid #fecaca; border-radius: 10px; padding: 9px 13px; font-size: 13.5px; font-weight: 600; cursor: pointer; }
    .link-btn { background: none; border: 0; color: var(--muted); font-size: 13px; font-weight: 600; cursor: pointer; text-decoration: underline; padding: 6px; }
    .warn-box { background: #fef2f2; border: 1px solid #fecaca; border-radius: 12px; padding: 14px; margin-bottom: 14px; color: #991b1b; font-size: 14px; }
    .inline-form { display: flex; gap: 8px; margin-top: 10px; flex-wrap: wrap; align-items: center; }
    .inline-form input { padding: 8px 10px; border-radius: 8px; border: 1px solid #cbd5e1; font-size: 14px; }
    .tabs { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-bottom: 12px; flex-wrap: wrap; }
    .tab-group { display: inline-flex; background: #f1f5f9; border-radius: 10px; padding: 3px; }
    .tab { border: 0; background: transparent; padding: 6px 12px; border-radius: 8px; font-size: 13px; font-weight: 700; color: var(--muted); cursor: pointer; }
    .tab.active { background: #fff; color: var(--ink); box-shadow: 0 1px 3px rgba(15,23,42,0.08); }
    .month-nav { display: inline-flex; align-items: center; gap: 6px; font-size: 13.5px; font-weight: 700; }
    .month-nav button { border: 1px solid var(--border); background: #fff; border-radius: 8px; width: 28px; height: 28px; cursor: pointer; font-weight: 700; }
    table { width: 100%; border-collapse: collapse; font-size: 14px; }
    th { text-align: left; font-size: 12px; color: var(--muted); font-weight: 600; padding: 6px 4px; border-bottom: 1px solid var(--border); }
    td { padding: 9px 4px; border-bottom: 1px solid #f1f5f9; font-variant-numeric: tabular-nums; vertical-align: top; }
    .shift-lines { display: flex; flex-direction: column; gap: 3px; }
    .shift-badge { display: block; font-size: 11px; font-weight: 600; color: var(--muted); margin-top: 2px; }
    tbody tr { cursor: pointer; }
    tbody tr:hover { background: #f8fafc; }
    tr.empty td { color: #94a3b8; }
    tr.incomplete td { color: #b91c1c; font-weight: 600; }
    .num { text-align: right; }
    .footer-total { display: flex; justify-content: space-between; align-items: center; margin-top: 12px; padding-top: 10px; border-top: 1px solid var(--border); font-size: 14px; font-weight: 700; }
    .edit-panel { margin-top: 12px; padding: 14px; background: #f8fafc; border: 1px solid var(--border); border-radius: 12px; display: none; }
    .edit-panel.open { display: block; }
    .edit-header { display: flex; justify-content: space-between; align-items: center; gap: 8px; margin-bottom: 6px; }
    .shift-edit-row { display: flex; gap: 8px; flex-wrap: wrap; align-items: center; padding: 8px 0; border-top: 1px solid var(--border); }
    .shift-edit-row:first-child { border-top: 0; padding-top: 4px; }
    .shift-edit-row input { padding: 7px 9px; border-radius: 8px; border: 1px solid #cbd5e1; font-size: 14px; }
    .shift-tag { font-size: 12px; font-weight: 700; color: var(--muted); min-width: 48px; }
    .edit-actions { display: flex; justify-content: space-between; align-items: center; gap: 8px; margin-top: 8px; flex-wrap: wrap; }
    .hint { font-size: 12.5px; color: var(--muted); margin-top: 8px; line-height: 1.45; }
    .toast { position: fixed; bottom: 20px; left: 50%; transform: translateX(-50%); background: #0f172a; color: #fff; padding: 10px 16px; border-radius: 999px; font-size: 14px; font-weight: 600; opacity: 0; pointer-events: none; transition: opacity 0.2s; z-index: 99; }
    .toast.show { opacity: 1; }
    .celebrate {
      position: fixed; inset: 0; z-index: 200; display: flex; align-items: center; justify-content: center;
      padding: 20px; background: rgba(15, 41, 30, 0.55); backdrop-filter: blur(4px);
      opacity: 0; pointer-events: none; transition: opacity 0.25s ease;
    }
    .celebrate.show { opacity: 1; pointer-events: auto; }
    .celebrate-card {
      position: relative; overflow: hidden; background: #fff; border-radius: 22px; padding: 28px 24px;
      max-width: 360px; width: 100%; text-align: center; box-shadow: 0 20px 50px rgba(15,23,42,0.28);
      transform: scale(0.84) translateY(16px); transition: transform 0.35s cubic-bezier(0.22, 1, 0.36, 1);
    }
    .celebrate.show .celebrate-card { transform: scale(1) translateY(0); }
    .celebrate-emoji { font-size: 46px; line-height: 1; margin-bottom: 12px; display: inline-block; animation: popBounce 0.6s ease; }
    .celebrate-text { font-size: 20px; font-weight: 800; color: #0f291e; line-height: 1.3; margin: 0 0 8px; }
    .celebrate-sub { font-size: 13px; color: #64748b; margin: 0; }
    .confetti-dot {
      position: absolute; top: -10px; width: 9px; height: 9px; border-radius: 2px;
      animation: confettiFall 1.8s ease-out forwards;
    }
    @keyframes popBounce {
      0% { transform: scale(0.4) rotate(-12deg); }
      60% { transform: scale(1.18) rotate(8deg); }
      100% { transform: scale(1) rotate(0deg); }
    }
    @keyframes confettiFall {
      0% { transform: translateY(0) rotate(0deg); opacity: 1; }
      100% { transform: translateY(260px) rotate(520deg); opacity: 0; }
    }
    details summary { cursor: pointer; font-size: 13px; font-weight: 600; color: var(--muted); }
  </style>
</head>
<body>
  <div class="wrap">
    <header>
      <div class="brand">
        <img src="/icon.svg" alt="" />
        <span>Wiscomex Klok</span>
      </div>
      <div class="user-pill">${safeName}</div>
    </header>

    <div id="incompleteArea"></div>

    <section class="card">
      <div class="status-row">
        <span id="statusBadge" class="badge idle"><span class="dot"></span>Laden...</span>
        <span id="todayDate" class="today-date"></span>
      </div>
      <div id="timerDisplay" class="timer">0:00</div>
      <div id="subInfo" class="subinfo">Status ophalen...</div>
      <button id="mainBtn" class="btn-main btn-in" disabled>Laden...</button>
      <div id="extraAction" style="margin-top:8px; text-align:center;"></div>
    </section>

    <section class="card">
      <div class="tabs">
        <div class="tab-group">
          <button id="tabWeek" class="tab active" type="button">Deze week</button>
          <button id="tabMonth" class="tab" type="button">Maand</button>
        </div>
        <div id="monthNav" class="month-nav" style="display:none;">
          <button id="prevMonthBtn" type="button" aria-label="Vorige maand">‹</button>
          <span id="monthLabel"></span>
          <button id="nextMonthBtn" type="button" aria-label="Volgende maand">›</button>
        </div>
      </div>

      <table>
        <thead>
          <tr>
            <th>Dag</th>
            <th>In</th>
            <th>Uit</th>
            <th class="num">Pauze</th>
            <th class="num">Netto</th>
          </tr>
        </thead>
        <tbody id="rowsBody"></tbody>
      </table>

      <div id="editPanel" class="edit-panel">
        <div class="edit-header">
          <div style="font-size:13.5px; font-weight:700;" id="editTitle">Dag aanpassen</div>
          <button id="editCancelBtn" class="link-btn" type="button">Sluiten</button>
        </div>
        <div id="editShiftsList"></div>
        <div id="editFooter" class="edit-actions"></div>
      </div>

      <div class="footer-total">
        <span id="periodTotal">Netto: 0:00</span>
        <span style="font-size:12px; color:#64748b; font-weight:500;">Tik op een dag om te corrigeren</span>
      </div>
    </section>

    <section id="setupCard" class="card">
      <div id="setupBody"></div>
    </section>
  </div>

  <div id="toast" class="toast"></div>
  <div id="celebrate" class="celebrate" role="status" aria-live="polite">
    <div id="celebrateCard" class="celebrate-card">
      <div id="celebrateEmoji" class="celebrate-emoji"></div>
      <p id="celebrateText" class="celebrate-text"></p>
      <p class="celebrate-sub">Tik om te sluiten</p>
    </div>
  </div>

  <script>
    const TOKEN = ${JSON.stringify(opts.token)};
    let appState = null;
    let clockInMs = null;
    let activeTab = 'week';
    let selectedMonth = null;
    let editingDate = null;
    let loadingState = false;
    let lastRefreshAt = 0;

    const isMobile = /iPhone|iPad|iPod|Android/i.test(navigator.userAgent);
    const isStandalone = window.matchMedia('(display-mode: standalone)').matches || Boolean(window.navigator.standalone);
    const swRegPromise = ('serviceWorker' in navigator)
      ? navigator.serviceWorker.register('/sw.js').catch(() => null)
      : Promise.resolve(null);

    function showToast(msg) {
      const el = document.getElementById('toast');
      el.textContent = msg;
      el.classList.add('show');
      setTimeout(() => el.classList.remove('show'), 2600);
    }

    function fmtMin(m) {
      const sign = m < 0 ? '-' : '';
      const abs = Math.abs(Math.round(m));
      return sign + Math.floor(abs / 60) + ':' + String(abs % 60).padStart(2, '0');
    }

    function shiftMonth(ym, delta) {
      const [y, m] = ym.split('-').map(Number);
      const d = new Date(Date.UTC(y, m - 1 + delta, 1));
      return d.getUTCFullYear() + '-' + String(d.getUTCMonth() + 1).padStart(2, '0');
    }

    function urlBase64ToUint8Array(base64String) {
      const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
      const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
      const rawData = atob(base64);
      return Uint8Array.from([...rawData].map((c) => c.charCodeAt(0)));
    }

    function renderLiveTimer() {
      if (!appState || appState.status !== 'CLOCKED_IN' || !clockInMs) return;
      const curShiftMin = Math.max(0, Math.floor((Date.now() - clockInMs) / 60000));
      const priorGross = appState.today.priorCompletedGrossMinutes || 0;
      const priorBreak = appState.today.priorCompletedBreakMinutes || 0;
      const totalGross = priorGross + curShiftMin;
      const priorGaps = appState.today.priorGapsMinutes || 0;
      const threshold = appState.employee.breakThresholdMin;
      const brkDur = appState.employee.breakDurationMin;
      let brk = 0;
      if (priorBreak > 0 || curShiftMin > threshold) {
        brk = priorBreak + (curShiftMin > threshold ? Math.min(curShiftMin, brkDur) : 0);
      } else if (totalGross > threshold) {
        brk = Math.min(totalGross, Math.max(0, brkDur - priorGaps));
      }
      const net = Math.max(0, totalGross - brk);

      const shiftTag = (appState.today.shiftCount || 1) > 1 ? ' (shift ' + appState.today.shiftCount + ')' : '';
      document.getElementById('timerDisplay').textContent = fmtMin(net);
      document.getElementById('subInfo').textContent = brk > 0
        ? 'Ingeklokt sinds ' + appState.today.clockInLabel + shiftTag + ' • bruto ' + fmtMin(totalGross) + ' − ' + brk + ' min pauze'
        : 'Ingeklokt sinds ' + appState.today.clockInLabel + shiftTag + ' • (boven 5u30 gaat ' + brkDur + ' min pauze er automatisch af)';
    }

    function findRowByDate(workDate) {
      if (!appState) return null;
      const list = activeTab === 'week' ? appState.week.rows : appState.month.rows;
      return list.find((r) => r.workDate === workDate) || null;
    }

    function createShiftEditRow(opts) {
      const wrap = document.createElement('div');
      wrap.className = 'shift-edit-row';

      if (opts.label) {
        const tag = document.createElement('span');
        tag.className = 'shift-tag';
        tag.textContent = opts.label;
        wrap.appendChild(tag);
      }

      const inLbl = document.createElement('label');
      inLbl.style.fontSize = '12.5px';
      inLbl.textContent = 'In ';
      const inInp = document.createElement('input');
      inInp.type = 'time';
      inInp.value = opts.inVal || '08:00';
      inLbl.appendChild(inInp);
      wrap.appendChild(inLbl);

      const outLbl = document.createElement('label');
      outLbl.style.fontSize = '12.5px';
      outLbl.textContent = 'Uit ';
      const outInp = document.createElement('input');
      outInp.type = 'time';
      outInp.value = typeof opts.outVal === 'string' ? opts.outVal : '';
      outLbl.appendChild(outInp);
      wrap.appendChild(outLbl);

      if (opts.allowEmptyOut) {
        const clearOutBtn = document.createElement('button');
        clearOutBtn.type = 'button';
        clearOutBtn.className = 'link-btn';
        clearOutBtn.title = 'Uitkloktijd leegmaken';
        clearOutBtn.textContent = 'Leeg';
        clearOutBtn.style.padding = '2px 4px';
        const syncClearBtn = () => {
          clearOutBtn.style.display = outInp.value ? 'inline' : 'none';
        };
        syncClearBtn();
        outInp.addEventListener('input', syncClearBtn);
        outInp.addEventListener('change', syncClearBtn);
        clearOutBtn.addEventListener('click', () => {
          outInp.value = '';
          syncClearBtn();
        });
        wrap.appendChild(clearOutBtn);
      }

      const saveBtn = document.createElement('button');
      saveBtn.type = 'button';
      saveBtn.className = 'btn-secondary';
      saveBtn.textContent = 'Opslaan';
      saveBtn.addEventListener('click', () => saveShift(opts.workDate, opts.entryId, inInp.value, outInp.value));
      wrap.appendChild(saveBtn);

      if (opts.canDelete && opts.entryId) {
        const delBtn = document.createElement('button');
        delBtn.type = 'button';
        delBtn.className = 'btn-danger';
        delBtn.textContent = 'Wissen';
        delBtn.addEventListener('click', () => deleteShiftById(opts.workDate, opts.entryId));
        wrap.appendChild(delBtn);
      }

      return wrap;
    }

    function openDayEditor(row) {
      editingDate = row.workDate;
      document.getElementById('editTitle').textContent = 'Aanpassen: ' + row.dayLabel + ' ' + row.dateLabel;
      const list = document.getElementById('editShiftsList');
      const footer = document.getElementById('editFooter');
      list.replaceChildren();
      footer.replaceChildren();

      const shifts = Array.isArray(row.shifts) ? row.shifts : [];
      const isToday = Boolean(appState && row.workDate === appState.todayIso);
      const hasOpenShift = shifts.some((s) => s.status === 'OPEN');
      if (shifts.length > 0) {
        shifts.forEach((s, idx) => {
          list.appendChild(createShiftEditRow({
            workDate: row.workDate,
            entryId: s.id,
            label: shifts.length > 1 ? ('Shift ' + (idx + 1)) : '',
            inVal: s.clockInLabel || '08:00',
            outVal: s.clockOutLabel || '',
            allowEmptyOut: (isToday && (!hasOpenShift || s.status === 'OPEN')) || s.status === 'INCOMPLETE',
            canDelete: true,
          }));
        });

        const addBtn = document.createElement('button');
        addBtn.type = 'button';
        addBtn.className = 'btn-secondary';
        addBtn.textContent = '+ ' + (shifts.length + 1) + 'e shift toevoegen';
        addBtn.addEventListener('click', () => {
          const canNewStayOpen = isToday && !hasOpenShift;
          addBtn.remove();
          list.appendChild(createShiftEditRow({
            workDate: row.workDate,
            entryId: null,
            label: 'Shift ' + (shifts.length + 1),
            inVal: '19:00',
            outVal: canNewStayOpen ? '' : '21:00',
            allowEmptyOut: canNewStayOpen,
            canDelete: false,
          }));
        });
        footer.appendChild(addBtn);
      } else {
        list.appendChild(createShiftEditRow({
          workDate: row.workDate,
          entryId: null,
          label: '',
          inVal: '08:00',
          outVal: isToday ? '' : '17:00',
          allowEmptyOut: isToday,
          canDelete: false,
        }));
      }

      if (isToday) {
        const hint = document.createElement('div');
        hint.className = 'hint';
        hint.style.marginTop = '4px';
        hint.style.width = '100%';
        hint.textContent = 'Laat Uit leeg om ingeklokt te blijven (alleen inkloktijd aanpassen).';
        footer.appendChild(hint);
      }

      document.getElementById('editPanel').classList.add('open');
    }

    function closeDayEditor() {
      editingDate = null;
      document.getElementById('editPanel').classList.remove('open');
    }

    function renderRows() {
      if (!appState) return;
      const data = activeTab === 'week' ? appState.week : appState.month;
      document.getElementById('monthNav').style.display = activeTab === 'month' ? 'inline-flex' : 'none';
      if (activeTab === 'month') {
        document.getElementById('monthLabel').textContent = appState.month.monthLabel;
      }

      const tbody = document.getElementById('rowsBody');
      tbody.replaceChildren();
      for (const r of data.rows) {
        const tr = document.createElement('tr');
        if (r.status === 'EMPTY') tr.className = 'empty';
        if (r.status === 'INCOMPLETE') tr.className = 'incomplete';
        tr.addEventListener('click', () => openDayEditor(r));

        const shifts = Array.isArray(r.shifts) ? r.shifts : [];
        const hasMulti = shifts.length > 1;

        // Col 1: Dag
        const tdDay = document.createElement('td');
        tdDay.appendChild(document.createTextNode(r.dayLabel + ' ' + r.dateLabel));
        if (hasMulti) {
          const badge = document.createElement('span');
          badge.className = 'shift-badge';
          badge.textContent = shifts.length + ' shifts';
          tdDay.appendChild(badge);
        }
        tr.appendChild(tdDay);

        // Col 2: In & Col 3: Uit
        const tdIn = document.createElement('td');
        const tdOut = document.createElement('td');
        if (hasMulti) {
          const inBox = document.createElement('div');
          inBox.className = 'shift-lines';
          const outBox = document.createElement('div');
          outBox.className = 'shift-lines';
          for (const s of shifts) {
            const dIn = document.createElement('div');
            dIn.textContent = s.clockInLabel || '—';
            inBox.appendChild(dIn);
            const dOut = document.createElement('div');
            dOut.textContent = s.clockOutLabel || (s.status === 'OPEN' ? 'bezig' : '?');
            outBox.appendChild(dOut);
          }
          tdIn.appendChild(inBox);
          tdOut.appendChild(outBox);
        } else if (r.status === 'EMPTY') {
          tdIn.textContent = '—';
          tdOut.textContent = '—';
        } else if (r.status === 'INCOMPLETE') {
          tdIn.textContent = r.clockInLabel || '—';
          tdOut.textContent = '?';
        } else {
          tdIn.textContent = r.clockInLabel || '—';
          tdOut.textContent = r.clockOutLabel || 'bezig';
        }
        tr.appendChild(tdIn);
        tr.appendChild(tdOut);

        // Col 4: Pauze
        const tdBreak = document.createElement('td');
        tdBreak.className = 'num';
        tdBreak.textContent = r.status === 'COMPLETED' ? (r.breakMinutes + 'm') : '—';
        tr.appendChild(tdBreak);

        // Col 5: Netto
        const tdNet = document.createElement('td');
        tdNet.className = 'num';
        if (r.status === 'COMPLETED') {
          const b = document.createElement('strong');
          b.textContent = fmtMin(r.netMinutes);
          tdNet.appendChild(b);
        } else if (r.status === 'EMPTY') {
          tdNet.textContent = '—';
        } else if (r.status === 'INCOMPLETE') {
          tdNet.textContent = 'onvolledig';
        } else {
          tdNet.textContent = 'bezig';
        }
        tr.appendChild(tdNet);

        tbody.appendChild(tr);
      }

      const label = activeTab === 'week'
        ? 'Week ' + appState.week.isoWeek + ': ' + fmtMin(appState.week.totalNetMinutes) + ' netto (' + appState.week.workedDays + 'd)'
        : appState.month.monthLabel + ': ' + fmtMin(appState.month.totalNetMinutes) + ' netto (' + appState.month.workedDays + 'd)';
      document.getElementById('periodTotal').textContent = label;
    }

    async function renderSetupCard() {
      const body = document.getElementById('setupBody');
      body.replaceChildren();

      let localPushOn = false;
      try {
        const reg = await swRegPromise;
        if (reg && reg.pushManager) {
          const sub = await reg.pushManager.getSubscription();
          if (sub && appState && Array.isArray(appState.registeredPushEndpoints)) {
            localPushOn = appState.registeredPushEndpoints.includes(sub.endpoint);
          }
        }
      } catch {}

      const buildContent = () => {
        const frag = document.createDocumentFragment();
        if (isMobile) {
          const btns = document.createElement('div');
          btns.style.display = 'flex';
          btns.style.flexWrap = 'wrap';
          btns.style.gap = '8px';

          const pushBtn = document.createElement('button');
          pushBtn.type = 'button';
          pushBtn.className = 'btn-secondary';
          pushBtn.textContent = localPushOn ? 'Melding 08:05 staat aan ✓' : 'Melding om 08:05 aanzetten';
          pushBtn.addEventListener('click', enablePush);
          btns.appendChild(pushBtn);

          if (localPushOn) {
            const testBtn = document.createElement('button');
            testBtn.type = 'button';
            testBtn.className = 'btn-secondary';
            testBtn.textContent = 'Test melding nu';
            testBtn.addEventListener('click', testPush);
            btns.appendChild(testBtn);
          }
          frag.appendChild(btns);

          if (!isStandalone) {
            const p = document.createElement('div');
            p.className = 'hint';
            p.textContent = 'iPhone: tik op Deel → Zet op beginscherm, open de app vanaf daar en zet de melding aan.';
            frag.appendChild(p);
          }
        } else {
          const p = document.createElement('div');
          p.className = 'hint';
          p.style.marginTop = '0';
          p.textContent = 'Werk-pc knop & automatisch opstarten: open in Edge → klik op het App-icoon rechts in de adresbalk ("Installeren") → vink "Bureaublad" en "Automatisch starten bij aanmelden" aan. Zet hem met Ctrl+D ook in je bookmarkbalk.';
          frag.appendChild(p);
        }
        return frag;
      };

      // Collapse setup box cleanly once ready!
      if ((isMobile && isStandalone && localPushOn) || (!isMobile && isStandalone)) {
        const details = document.createElement('details');
        const summary = document.createElement('summary');
        summary.textContent = isMobile ? 'Melding 08:05 staat aan ✓ (instellingen)' : 'App geïnstalleerd ✓ (uitleg)';
        details.appendChild(summary);
        const inner = document.createElement('div');
        inner.style.marginTop = '10px';
        inner.appendChild(buildContent());
        details.appendChild(inner);
        body.appendChild(details);
      } else {
        const h = document.createElement('div');
        h.style.fontWeight = '700';
        h.style.fontSize = '14px';
        h.style.marginBottom = '10px';
        h.textContent = isMobile ? 'Telefoonmelding (08:05)' : 'Op je werk-pc zetten';
        body.appendChild(h);
        body.appendChild(buildContent());
      }
    }

    function renderState(data) {
      appState = data;
      if (!selectedMonth) selectedMonth = data.month.monthKey;
      document.getElementById('todayDate').textContent = data.todayLabel;

      const badge = document.getElementById('statusBadge');
      const timer = document.getElementById('timerDisplay');
      const sub = document.getElementById('subInfo');
      const btn = document.getElementById('mainBtn');
      const extra = document.getElementById('extraAction');
      extra.replaceChildren();
      btn.disabled = false;

      if (data.status === 'CLOCKED_IN') {
        clockInMs = Date.parse(data.openEntry.clock_in_at);
        badge.className = 'badge open';
        badge.innerHTML = '<span class="dot"></span>Ingeklokt';
        btn.className = 'btn-main btn-out';
        btn.textContent = 'UITKLOKKEN';
        btn.onclick = () => runAction('/clock-out', 'Uitgeklokt!');
        renderLiveTimer();
      } else if (data.status === 'CLOCKED_OUT') {
        clockInMs = null;
        const nShifts = data.today.shiftCount || 1;
        badge.className = 'badge done';
        badge.innerHTML = '<span class="dot"></span>Uitgeklokt' + (nShifts > 1 ? ' (' + nShifts + ' shifts)' : '');
        timer.textContent = fmtMin(data.today.netMinutes);
        const timesLabel = data.today.shiftsSummary || (data.today.clockInLabel + ' – ' + data.today.clockOutLabel);
        sub.textContent = timesLabel +
          ' • bruto ' + fmtMin(data.today.grossMinutes) + ' − ' + data.today.breakMinutes + ' min pauze';

        btn.className = 'btn-main btn-in';
        btn.textContent = (nShifts + 1) + 'E SHIFT STARTEN';
        btn.onclick = () => runAction('/clock-in', (nShifts + 1) + 'e shift gestart!');

        const undoBtn = document.createElement('button');
        undoBtn.type = 'button';
        undoBtn.className = 'btn-undo';
        undoBtn.textContent = 'Uitklokken ongedaan maken (weer doortellen)';
        undoBtn.addEventListener('click', () => runAction('/reopen', 'Uitklokken ongedaan gemaakt'));
        extra.appendChild(undoBtn);
      } else {
        clockInMs = null;
        badge.className = 'badge idle';
        badge.innerHTML = '<span class="dot"></span>Nog niet ingeklokt';
        timer.textContent = '0:00';
        sub.textContent = 'Klik hieronder om je werkdag te starten.';
        btn.className = 'btn-main btn-in';
        btn.textContent = 'INKLOKKEN';
        btn.onclick = () => runAction('/clock-in', 'Ingeklokt!');
      }

      // Incomplete entries banner
      const incArea = document.getElementById('incompleteArea');
      incArea.replaceChildren();
      for (const inc of data.incompleteEntries || []) {
        const box = document.createElement('div');
        box.className = 'warn-box';
        const strong = document.createElement('strong');
        strong.textContent = 'Vergeten uit te klokken op ' + inc.workDate;
        box.appendChild(strong);
        box.appendChild(document.createTextNode(' (in om ' + (inc.clockInLabel || '?') + '):'));
        const form = document.createElement('div');
        form.className = 'inline-form';
        const inp = document.createElement('input');
        inp.type = 'time';
        inp.value = '17:00';
        const saveBtn = document.createElement('button');
        saveBtn.className = 'btn-secondary';
        saveBtn.type = 'button';
        saveBtn.textContent = 'Opslaan';
        saveBtn.addEventListener('click', () => fixIncomplete(inc.id, inp.value));
        form.appendChild(inp);
        form.appendChild(saveBtn);
        box.appendChild(form);
        incArea.appendChild(box);
      }

      renderRows();
      void renderSetupCard();
    }

    async function loadState(force = false) {
      if (loadingState) return;
      if (!force && Date.now() - lastRefreshAt < 2000) return;
      loadingState = true;
      try {
        const q = selectedMonth ? '?month=' + encodeURIComponent(selectedMonth) : '';
        const res = await fetch('/api/u/' + encodeURIComponent(TOKEN) + '/state' + q, { cache: 'no-store' });
        if (!res.ok) return;
        lastRefreshAt = Date.now();
        renderState(await res.json());
      } catch {
        showToast('Geen verbinding — probeer zo nog eens');
      } finally {
        loadingState = false;
      }
    }

    let celebrateTimer = null;
    function showCelebration(emoji, message) {
      const overlay = document.getElementById('celebrate');
      const card = document.getElementById('celebrateCard');
      document.getElementById('celebrateEmoji').textContent = emoji;
      document.getElementById('celebrateText').textContent = message;
      card.querySelectorAll('.confetti-dot').forEach((n) => n.remove());
      const colors = ['#16a34a', '#4ade80', '#f59e0b', '#38bdf8', '#0f291e'];
      for (let i = 0; i < 24; i++) {
        const dot = document.createElement('span');
        dot.className = 'confetti-dot';
        dot.style.left = (4 + Math.random() * 92) + '%';
        dot.style.background = colors[i % colors.length];
        dot.style.animationDelay = (Math.random() * 0.35) + 's';
        card.appendChild(dot);
      }
      overlay.classList.add('show');
      if (celebrateTimer) clearTimeout(celebrateTimer);
      celebrateTimer = setTimeout(() => overlay.classList.remove('show'), 3600);
    }
    document.getElementById('celebrate').addEventListener('click', () => {
      document.getElementById('celebrate').classList.remove('show');
    });

    function maybeCelebrateAndries(pathSuffix) {
      const name = (appState && appState.employee && appState.employee.name || '').trim().toLowerCase();
      if (name !== 'andries') return;
      if (pathSuffix === '/clock-in') {
        showCelebration('💪', 'We gaan er weer tegen aan vandaag, veel succes!');
      } else if (pathSuffix === '/clock-out') {
        showCelebration('🎉', 'Goed gewerkt, morgen gaan we er weer tegenaan!');
      }
    }

    async function runAction(pathSuffix, okMsg) {
      const btn = document.getElementById('mainBtn');
      btn.disabled = true;
      try {
        const res = await fetch('/api/u/' + encodeURIComponent(TOKEN) + pathSuffix, { method: 'POST' });
        const data = await res.json().catch(() => ({}));
        if (res.ok && data.state) {
          showToast(okMsg);
          lastRefreshAt = Date.now();
          renderState(data.state);
          maybeCelebrateAndries(pathSuffix);
        } else {
          showToast(data.error || 'Actie mislukt');
          btn.disabled = false;
        }
      } catch {
        showToast('Netwerkfout — probeer opnieuw');
        btn.disabled = false;
      }
    }

    async function fixIncomplete(entryId, clockOutHHMM) {
      try {
        const res = await fetch('/api/u/' + encodeURIComponent(TOKEN) + '/fix-incomplete', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ entryId, clockOutHHMM }),
        });
        const data = await res.json().catch(() => ({}));
        if (res.ok && data.state) {
          showToast('Uitkloktijd opgeslagen');
          renderState(data.state);
        } else {
          showToast(data.error || 'Kon tijd niet opslaan');
        }
      } catch {
        showToast('Netwerkfout');
      }
    }

    async function saveShift(workDate, entryId, clockInHHMM, clockOutHHMM) {
      try {
        const res = await fetch('/api/u/' + encodeURIComponent(TOKEN) + '/shift', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ entryId, workDate, clockInHHMM, clockOutHHMM, month: selectedMonth }),
        });
        const data = await res.json().catch(() => ({}));
        if (res.ok && data.state) {
          showToast('Shift opgeslagen');
          lastRefreshAt = Date.now();
          renderState(data.state);
          const updated = findRowByDate(workDate);
          if (updated && updated.shifts && updated.shifts.length > 1) {
            openDayEditor(updated);
          } else {
            closeDayEditor();
          }
        } else {
          showToast(data.error || 'Ongeldige tijden');
        }
      } catch {
        showToast('Netwerkfout');
      }
    }

    async function deleteShiftById(workDate, entryId) {
      try {
        const q = selectedMonth ? '?month=' + encodeURIComponent(selectedMonth) : '';
        const res = await fetch('/api/u/' + encodeURIComponent(TOKEN) + '/shift/' + encodeURIComponent(String(entryId)) + q, {
          method: 'DELETE',
        });
        const data = await res.json().catch(() => ({}));
        if (res.ok && data.state) {
          showToast('Shift gewist');
          renderState(data.state);
          const updated = findRowByDate(workDate);
          if (updated && updated.shifts && updated.shifts.length > 0) {
            openDayEditor(updated);
          } else {
            closeDayEditor();
          }
        } else {
          showToast(data.error || 'Kon shift niet wissen');
        }
      } catch {
        showToast('Netwerkfout');
      }
    }

    document.getElementById('editCancelBtn').addEventListener('click', closeDayEditor);

    document.getElementById('tabWeek').addEventListener('click', () => {
      activeTab = 'week';
      document.getElementById('tabWeek').classList.add('active');
      document.getElementById('tabMonth').classList.remove('active');
      closeDayEditor();
      renderRows();
    });

    document.getElementById('tabMonth').addEventListener('click', () => {
      activeTab = 'month';
      document.getElementById('tabMonth').classList.add('active');
      document.getElementById('tabWeek').classList.remove('active');
      closeDayEditor();
      renderRows();
    });

    document.getElementById('prevMonthBtn').addEventListener('click', () => {
      if (!selectedMonth) return;
      selectedMonth = shiftMonth(selectedMonth, -1);
      closeDayEditor();
      void loadState(true);
    });

    document.getElementById('nextMonthBtn').addEventListener('click', () => {
      if (!selectedMonth) return;
      selectedMonth = shiftMonth(selectedMonth, 1);
      closeDayEditor();
      void loadState(true);
    });

    async function enablePush() {
      if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) {
        showToast('Zet op iPhone eerst via Deel → Zet op beginscherm');
        return;
      }
      try {
        const perm = await Notification.requestPermission();
        if (perm !== 'granted') {
          showToast('Meldingen niet toegestaan');
          return;
        }
        const reg = (await swRegPromise) || (await navigator.serviceWorker.register('/sw.js'));
        await navigator.serviceWorker.ready;
        const sub = await reg.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: urlBase64ToUint8Array(appState.vapidPublicKey),
        });
        const res = await fetch('/api/u/' + encodeURIComponent(TOKEN) + '/push/subscribe', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(sub.toJSON()),
        });
        if (res.ok) {
          showToast('Melding om 08:05 staat aan!');
          await loadState(true);
        } else {
          showToast('Kon melding niet opslaan');
        }
      } catch {
        showToast('Melding aanzetten mislukt (HTTPS + Beginscherm vereist)');
      }
    }

    async function testPush() {
      const res = await fetch('/api/u/' + encodeURIComponent(TOKEN) + '/push/test', { method: 'POST' });
      if (res.ok) showToast('Testmelding verstuurd!');
      else showToast('Geen actieve melding gevonden');
    }

    void loadState(true);
    setInterval(renderLiveTimer, 15000);
    setInterval(() => {
      if (document.visibilityState === 'visible') void loadState(false);
    }, 60000);
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') void loadState(false);
    });
  </script>
</body>
</html>`;
}

export function renderAdminHtml(opts: { adminToken: string; defaultMonth: string }): string {
  const safeToken = esc(opts.adminToken);
  const safeMonth = esc(opts.defaultMonth);

  return `<!doctype html>
<html lang="nl">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Wiscomex Klok — Beheer</title>
  <link rel="icon" href="/icon.svg" type="image/svg+xml" />
  <style>
    * { box-sizing: border-box; }
    body { margin: 0; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; background: #f1f5f9; color: #0f172a; }
    .wrap { max-width: 900px; margin: 0 auto; padding: 24px 16px 48px; }
    h1 { margin: 0 0 18px; font-size: 24px; color: #0f291e; }
    h2 { margin: 0 0 12px; font-size: 16px; color: #334155; }
    .card { background: #fff; border-radius: 14px; padding: 20px; border: 1px solid #e2e8f0; margin-bottom: 16px; box-shadow: 0 2px 10px rgba(15,23,42,0.04); }
    table { width: 100%; border-collapse: collapse; font-size: 14px; }
    th { text-align: left; font-size: 12px; color: #64748b; border-bottom: 1px solid #e2e8f0; padding: 8px 6px; }
    td { padding: 10px 6px; border-bottom: 1px solid #f1f5f9; vertical-align: middle; }
    .btn { background: #0f291e; color: #fff; border: 0; border-radius: 8px; padding: 8px 12px; font-size: 13px; font-weight: 600; cursor: pointer; text-decoration: none; display: inline-block; }
    .btn.sec { background: #f8fafc; color: #0f172a; border: 1px solid #cbd5e1; }
    .btn.danger { background: #fef2f2; color: #b91c1c; border: 1px solid #fecaca; }
    .row { display: flex; gap: 10px; flex-wrap: wrap; align-items: center; }
    input[type="text"], input[type="email"], input[type="month"] { padding: 8px 10px; border: 1px solid #cbd5e1; border-radius: 8px; font-size: 14px; }
    .pill { display: inline-block; padding: 3px 8px; border-radius: 999px; font-size: 12px; font-weight: 700; }
    .pill.in { background: #dcfce7; color: #166534; }
    .pill.out { background: #e0f2fe; color: #075985; }
    .pill.none { background: #f1f5f9; color: #64748b; }
    .msg { font-size: 13px; color: #166534; font-weight: 600; margin-top: 8px; }
    .hint { font-size: 12.5px; color: #64748b; margin-top: 8px; }
  </style>
</head>
<body>
  <div class="wrap">
    <h1>Wiscomex Klok — Beheer &amp; Maandoverzicht</h1>

    <section class="card">
      <h2>Medewerkers &amp; Persoonlijke Links</h2>
      <p style="font-size:13.5px; color:#475569; margin-top:0;">Geen login nodig — stuur elke medewerker zijn eigen link.</p>
      <table>
        <thead>
          <tr><th>Naam</th><th>Vandaag</th><th>Deze week</th><th>08:05 Melding</th><th>Persoonlijke link</th></tr>
        </thead>
        <tbody id="empBody"></tbody>
      </table>

      <form id="addEmpForm" class="row" style="margin-top:16px;">
        <input type="text" id="newName" placeholder="Naam nieuwe medewerker" required />
        <button class="btn" type="submit">+ Medewerker toevoegen</button>
      </form>
    </section>

    <section class="card">
      <h2>Maandoverzicht richting Rinus</h2>
      <div class="row" style="margin-bottom:14px;">
        <input type="month" id="reportMonth" value="${safeMonth}" />
        <button class="btn sec" type="button" id="downloadPdfBtn">1. Download PDF</button>
        <button class="btn" type="button" id="mailtoBtn">2. Open mail voor Rinus</button>
        <button class="btn sec" type="button" id="sendAutoBtn" style="display:none;">Verstuur direct via Resend</button>
      </div>
      <div class="row">
        <input type="email" id="rinusEmail" placeholder="E-mailadres Rinus (bijv. rinus@wiscomex.nl)" style="min-width:260px;" />
        <label id="autoWrap" style="font-size:14px; display:flex; align-items:center; gap:6px;">
          <input type="checkbox" id="autoEmailToggle" />
          Automatisch mailen op de 1e van de maand (07:00)
        </label>
        <button class="btn sec" type="button" id="saveSettingsBtn">Opslaan</button>
      </div>
      <div id="mailHint" class="hint"></div>
      <div id="adminMsg" class="msg"></div>
    </section>

    <section class="card">
      <div class="row" style="justify-content:space-between;">
        <h2 style="margin:0;">Laatste rapportages &amp; Testdata</h2>
        <button class="btn danger" type="button" id="clearTestBtn">Test-uren wissen</button>
      </div>
      <table style="margin-top:12px;">
        <thead><tr><th>Maand</th><th>Status</th><th>Ontvanger</th><th>Tijdstip / Melding</th></tr></thead>
        <tbody id="runsBody"></tbody>
      </table>
    </section>
  </div>

  <script>
    const ADMIN_TOKEN = ${JSON.stringify(opts.adminToken)};

    function fmtMin(m) {
      const h = Math.floor(Math.abs(m) / 60);
      const min = Math.abs(m) % 60;
      return (m < 0 ? '-' : '') + h + ':' + String(min).padStart(2, '0');
    }

    function isSafeHttpUrl(url) {
      try {
        const u = new URL(url);
        return u.protocol === 'http:' || u.protocol === 'https:';
      } catch { return false; }
    }

    function copyLink(url) {
      navigator.clipboard.writeText(url).then(() => {
        document.getElementById('adminMsg').textContent = 'Link gekopieerd: ' + url;
      }).catch(() => {
        document.getElementById('adminMsg').textContent = 'Kopieer handmatig: ' + url;
      });
    }

    async function loadOverview() {
      const res = await fetch('/api/admin/' + encodeURIComponent(ADMIN_TOKEN) + '/overview', { cache: 'no-store' });
      const data = await res.json();

      document.getElementById('rinusEmail').value = data.settings.rinusEmail || '';
      document.getElementById('autoEmailToggle').checked = Boolean(data.settings.autoEmailEnabled);
      document.getElementById('autoEmailToggle').disabled = Boolean(data.settings.autoEmailEnvLocked);
      document.getElementById('sendAutoBtn').style.display = data.settings.liveMailConfigured ? 'inline-block' : 'none';
      document.getElementById('mailHint').textContent = data.settings.liveMailConfigured
        ? (data.settings.autoEmailEnvLocked ? 'Automatisch mailen staat in de server-omgeving uit (AUTO_EMAIL_ENABLED=false).' : 'Automatische maandmail via Resend is gekoppeld.')
        : 'Tip (€0 zonder mailkoppeling): klik op "1. Download PDF" en daarna "2. Open mail voor Rinus" om het overzicht direct via Outlook te sturen. Voor 100% automatisch mailen vul je later RESEND_API_KEY in.';

      const empBody = document.getElementById('empBody');
      empBody.replaceChildren();
      for (const e of data.employees || []) {
        const tr = document.createElement('tr');

        const tdName = document.createElement('td');
        const strong = document.createElement('strong');
        strong.textContent = e.name;
        tdName.appendChild(strong);
        tr.appendChild(tdName);

        const tdStatus = document.createElement('td');
        const pill = document.createElement('span');
        if (e.todayStatus === 'CLOCKED_IN') {
          pill.className = 'pill in';
          pill.textContent = 'Ingeklokt (' + (e.todayClockIn || '') + ')';
        } else if (e.todayStatus === 'CLOCKED_OUT') {
          pill.className = 'pill out';
          pill.textContent = 'Uitgeklokt (' + fmtMin(e.todayNetMinutes) + ')';
        } else {
          pill.className = 'pill none';
          pill.textContent = '—';
        }
        tdStatus.appendChild(pill);
        tr.appendChild(tdStatus);

        const tdWeek = document.createElement('td');
        tdWeek.textContent = fmtMin(e.weekNetMinutes) + ' netto';
        tr.appendChild(tdWeek);

        const tdPush = document.createElement('td');
        tdPush.textContent = e.pushCount > 0 ? 'Aan ✓' : 'Uit';
        tr.appendChild(tdPush);

        const tdActions = document.createElement('td');
        tdActions.className = 'row';
        if (isSafeHttpUrl(e.personalUrl)) {
          const copyBtn = document.createElement('button');
          copyBtn.className = 'btn sec';
          copyBtn.type = 'button';
          copyBtn.textContent = 'Kopieer link';
          copyBtn.addEventListener('click', () => copyLink(e.personalUrl));
          tdActions.appendChild(copyBtn);

          const openLink = document.createElement('a');
          openLink.className = 'btn sec';
          openLink.href = e.personalUrl;
          openLink.target = '_blank';
          openLink.rel = 'noopener noreferrer';
          openLink.textContent = 'Open';
          tdActions.appendChild(openLink);
        }
        tr.appendChild(tdActions);
        empBody.appendChild(tr);
      }

      const runsBody = document.getElementById('runsBody');
      runsBody.replaceChildren();
      const runs = data.reportRuns || [];
      if (runs.length === 0) {
        const tr = document.createElement('tr');
        const td = document.createElement('td');
        td.colSpan = 4;
        td.style.color = '#94a3b8';
        td.textContent = 'Nog geen rapporten verstuurd.';
        tr.appendChild(td);
        runsBody.appendChild(tr);
      } else {
        for (const r of runs) {
          const tr = document.createElement('tr');
          for (const val of [r.period_key, r.status, r.recipient, r.sent_at || r.last_error || '—']) {
            const td = document.createElement('td');
            td.textContent = String(val);
            tr.appendChild(td);
          }
          runsBody.appendChild(tr);
        }
      }
    }

    document.getElementById('addEmpForm').addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const name = document.getElementById('newName').value.trim();
      if (!name) return;
      await fetch('/api/admin/' + encodeURIComponent(ADMIN_TOKEN) + '/employees', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name }),
      });
      document.getElementById('newName').value = '';
      await loadOverview();
    });

    document.getElementById('downloadPdfBtn').addEventListener('click', () => {
      const m = document.getElementById('reportMonth').value;
      window.location.href = '/api/admin/' + encodeURIComponent(ADMIN_TOKEN) + '/report/month/' + encodeURIComponent(m) + '.pdf';
    });

    document.getElementById('mailtoBtn').addEventListener('click', async () => {
      const m = document.getElementById('reportMonth').value;
      const res = await fetch('/api/admin/' + encodeURIComponent(ADMIN_TOKEN) + '/report/month/' + encodeURIComponent(m) + '/mailto');
      const data = await res.json();
      if (data.ok && data.mailto) {
        window.location.href = data.mailto;
        document.getElementById('adminMsg').textContent = 'Mail geopend — voeg alleen de gedownloade PDF nog even toe als bijlage.';
      }
    });

    document.getElementById('sendAutoBtn').addEventListener('click', async () => {
      const m = document.getElementById('reportMonth').value;
      const to = document.getElementById('rinusEmail').value || '(ontvanger uit serverconfig)';
      if (!confirm('Maandoverzicht ' + m + ' nu mailen naar ' + to + '?')) return;
      const res = await fetch('/api/admin/' + encodeURIComponent(ADMIN_TOKEN) + '/report/month/' + encodeURIComponent(m) + '/send', { method: 'POST' });
      const data = await res.json();
      document.getElementById('adminMsg').textContent = data.ok
        ? ('Verstuurd (' + data.mode + ')')
        : ('Niet verzonden: ' + (data.error || data.mode || 'onbekend'));
      await loadOverview();
    });

    document.getElementById('saveSettingsBtn').addEventListener('click', async () => {
      const rinusEmail = document.getElementById('rinusEmail').value.trim();
      const autoEmailEnabled = document.getElementById('autoEmailToggle').checked;
      await fetch('/api/admin/' + encodeURIComponent(ADMIN_TOKEN) + '/settings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ rinusEmail, autoEmailEnabled }),
      });
      document.getElementById('adminMsg').textContent = 'Instellingen opgeslagen.';
      await loadOverview();
    });

    document.getElementById('clearTestBtn').addEventListener('click', async () => {
      if (!confirm('Alle geklokte uren, melding-logs en rapportstatussen wissen? Medewerkers, links en telefoonmeldingen blijven gewoon staan.')) return;
      await fetch('/api/admin/' + encodeURIComponent(ADMIN_TOKEN) + '/clear-test-data', { method: 'POST' });
      document.getElementById('adminMsg').textContent = 'Alle test-uren gewist. Klaar voor de echte start!';
      await loadOverview();
    });

    void loadOverview();
  </script>
</body>
</html>`;
}
