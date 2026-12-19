(function () {
  const state = {
    activeView: 'dashboard',
    chartMode: 'weekly',
    profile: null,
    kpis: null,
    charts: null,
    schedule: [],
    payments: [],
    editingPaymentId: null,
    deletingPaymentId: null,
  };

  // DOM helpers
  const $ = (id) => document.getElementById(id);

  function formatKsh(amount) {
    return `Ksh. ${Number(amount || 0).toLocaleString('en-KE')}`;
  }

  function formatDisplayDate(isoDate, options = { day: '2-digit', month: 'short', year: 'numeric' }) {
    if (!isoDate) return '—';
    const d = new Date(`${String(isoDate).slice(0, 10)}T00:00:00Z`);
    if (Number.isNaN(d.getTime())) return isoDate;
    return d.toLocaleDateString('en-KE', { ...options, timeZone: 'UTC' });
  }

  function formatShortDate(isoDate) {
    return formatDisplayDate(isoDate, { day: '2-digit', month: 'short' });
  }

  function getOrdinalSuffix(day) {
    if (day >= 11 && day <= 13) return 'th';
    switch (day % 10) {
      case 1:
        return 'st';
      case 2:
        return 'nd';
      case 3:
        return 'rd';
      default:
        return 'th';
    }
  }

  function formatDayMonthOrdinal(isoDate) {
    if (!isoDate) return '—';
    const d = new Date(`${String(isoDate).slice(0, 10)}T00:00:00Z`);
    if (Number.isNaN(d.getTime())) return isoDate;
    const day = d.getUTCDate();
    const month = d.toLocaleDateString('en-KE', { month: 'short', timeZone: 'UTC' });
    return `${day}${getOrdinalSuffix(day)} ${month}`;
  }

  function formatSaturdayRange(allocations) {
    if (!Array.isArray(allocations) || allocations.length === 0) {
      return { label: '', title: '' };
    }
    const sorted = [...allocations].sort((a, b) =>
      String(a.saturdayDate).localeCompare(String(b.saturdayDate))
    );
    const first = formatDayMonthOrdinal(sorted[0].saturdayDate);
    const last = formatDayMonthOrdinal(sorted[sorted.length - 1].saturdayDate);
    const label = sorted.length === 1 ? first : `${first} - ${last}`;
    const title = sorted.map((a) => formatDayMonthOrdinal(a.saturdayDate)).join(', ');
    return { label, title };
  }

  function getTodayLocalIso() {
    const now = new Date();
    const y = now.getFullYear();
    const m = String(now.getMonth() + 1).padStart(2, '0');
    const d = String(now.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }

  function escapeHtml(value) {
    return String(value ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function showAlert(message, isError = false) {
    const banner = $('alertBanner');
    banner.textContent = message;
    banner.classList.remove('hidden', 'is-error');
    if (isError) {
      banner.classList.add('is-error');
    }
    if (!isError) {
      setTimeout(() => {
        if (banner.textContent === message) {
          banner.classList.add('hidden');
        }
      }, 4500);
    }
  }

  function hideAlert() {
    $('alertBanner').classList.add('hidden');
  }

  // Navigation
  function switchView(viewName) {
    state.activeView = viewName;
    document.querySelectorAll('.nav-tab').forEach((btn) => {
      btn.classList.toggle('is-active', btn.dataset.view === viewName);
    });
    document.querySelectorAll('.view-section').forEach((section) => {
      section.classList.toggle('is-active', section.id === `view-${viewName}`);
    });
  }

  // Pure client-side Saturday Distribution Preview (mirrors backend distributionService.js)
  function computeClientPreview({ paymentDate, amount, startSaturday, editingId }) {
    const weeklyTarget = Number(state.profile?.weekly_target || 200);
    const schedule = state.schedule || [];
    const parsedAmount = Number(amount);

    if (!Number.isInteger(parsedAmount) || parsedAmount <= 0) {
      return null;
    }

    const tempId = editingId ?? '__preview__';
    const existing = (state.payments || []).filter((p) => p.id !== editingId);
    const candidate = {
      id: tempId,
      payment_date: paymentDate || getTodayLocalIso(),
      amount: parsedAmount,
      start_saturday: startSaturday || null,
      created_at: Date.now(),
    };

    const sorted = [...existing, candidate].sort((a, b) => {
      if (a.payment_date !== b.payment_date) {
        return a.payment_date.localeCompare(b.payment_date);
      }
      const aTime = a.created_at ? new Date(a.created_at).getTime() : 0;
      const bTime = b.created_at ? new Date(b.created_at).getTime() : 0;
      if (aTime !== bTime) return aTime - bTime;
      return (Number(a.id) || 0) - (Number(b.id) || 0);
    });

    const allocatedDates = new Set();
    let carryForward = 0;
    let candidateResult = {
      weeksCovered: 0,
      allocatedSaturdays: [],
      carryForwardAfter: 0,
    };

    for (const p of sorted) {
      const pool = Number(p.amount) + carryForward;
      const weeksDesired = Math.floor(pool / weeklyTarget);
      let remainder = pool % weeklyTarget;

      const unpaid = schedule.filter((s) => !allocatedDates.has(s.saturdayDate));
      let candidates = unpaid;
      if (p.start_saturday) {
        const fromStart = unpaid.filter((s) => s.saturdayDate >= p.start_saturday);
        const beforeStart = unpaid.filter((s) => s.saturdayDate < p.start_saturday);
        candidates = [...fromStart, ...beforeStart];
      }

      const chosen = candidates.slice(0, weeksDesired);
      const unallocated = weeksDesired - chosen.length;
      if (unallocated > 0) {
        remainder += unallocated * weeklyTarget;
      }

      chosen.sort((a, b) => a.weekNumber - b.weekNumber);
      chosen.forEach((s) => allocatedDates.add(s.saturdayDate));
      carryForward = remainder;

      if (p.id === tempId) {
        candidateResult = {
          weeksCovered: chosen.length,
          allocatedSaturdays: chosen.map((s) => s.saturdayDate),
          carryForwardAfter: carryForward,
        };
      }
    }

    return candidateResult;
  }

  function updateStartSaturdayHint() {
    const startSatVal = $('paymentStartSaturdayInput').value;
    const clearBtn = $('clearStartSaturdayBtn');
    const hintEl = $('startSaturdayHint');

    if (!startSatVal) {
      clearBtn.classList.add('hidden');
      hintEl.textContent =
        'Leave blank to auto-distribute from the first unpaid Saturday (early/advance payments). Pick an earlier date for late payments.';
      return;
    }

    clearBtn.classList.remove('hidden');
    const matchingSlot = (state.schedule || []).find((s) => s.saturdayDate >= startSatVal);
    if (!matchingSlot) {
      hintEl.textContent =
        'Selected date is after the cycle end — remaining unpaid Saturdays or carry-forward credit will be used.';
    } else if (matchingSlot.saturdayDate === startSatVal) {
      hintEl.textContent = `Starts from Sat, ${formatDisplayDate(matchingSlot.saturdayDate)} (Week ${matchingSlot.weekNumber}).`;
    } else {
      hintEl.textContent = `Maps to Sat, ${formatDisplayDate(matchingSlot.saturdayDate)} (Week ${matchingSlot.weekNumber}, strictly Saturday distribution).`;
    }
  }

  function updateLivePreview() {
    updateStartSaturdayHint();
    const amountVal = Number($('paymentAmountInput').value);
    const dateVal = $('paymentDateInput').value || getTodayLocalIso();
    const startSatVal = $('paymentStartSaturdayInput').value || null;
    const textEl = $('livePreviewText');
    const chipsEl = $('livePreviewChips');
    chipsEl.innerHTML = '';

    document.querySelectorAll('.quick-pill').forEach((pill) => {
      pill.classList.toggle('is-selected', Number(pill.dataset.amount) === amountVal);
    });

    if (!Number.isInteger(amountVal) || amountVal <= 0) {
      textEl.textContent = 'Enter a positive whole amount in Ksh. to preview Saturday coverage.';
      return;
    }

    const preview = computeClientPreview({
      paymentDate: dateVal,
      amount: amountVal,
      startSaturday: startSatVal,
      editingId: state.editingPaymentId,
    });

    if (!preview) return;

    const satLabels = preview.allocatedSaturdays.map((d) => formatShortDate(d));
    const creditNote =
      preview.carryForwardAfter > 0
        ? ` (+ ${formatKsh(preview.carryForwardAfter)} carry-forward credit)`
        : '';

    if (preview.weeksCovered === 0) {
      textEl.textContent = `${formatKsh(amountVal)} will be stored as Carry-Forward Credit until a full Ksh. ${state.profile?.weekly_target || 200} week is reached.`;
    } else {
      textEl.textContent = `${formatKsh(amountVal)} will cover ${preview.weeksCovered} ${
        preview.weeksCovered === 1 ? 'Saturday' : 'Saturdays'
      }: ${satLabels.join(', ')}${creditNote}.`;
    }

    preview.allocatedSaturdays.forEach((sat) => {
      const chip = document.createElement('span');
      chip.className = 'preview-chip';
      chip.textContent = formatShortDate(sat);
      chipsEl.appendChild(chip);
    });
  }

  // Render Header
  function renderHeader() {
    const { profile, kpis } = state;
    if (!profile || !kpis) return;

    $('headerChamaName').textContent = profile.chama_name || 'My Chama Savings';

    const statusBadge = $('headerStatusBadge');
    statusBadge.className = 'status-pill';
    if (kpis.status === 'Ahead of Schedule') {
      statusBadge.classList.add('status-ahead');
      statusBadge.textContent = `Ahead (${formatKsh(kpis.aheadAmount)})`;
    } else if (kpis.status === 'In Arrears') {
      statusBadge.classList.add('status-arrears');
      statusBadge.textContent = `In Arrears (${formatKsh(kpis.arrearsAmount)})`;
    } else {
      statusBadge.classList.add('status-ontrack');
      statusBadge.textContent = 'On Track';
    }
  }

  // Render KPI Cards
  function renderKpis() {
    const { kpis } = state;
    if (!kpis) return;

    $('annualTargetLabel').textContent = formatKsh(kpis.annualTarget);

    if (kpis.firstCollectionDate && kpis.lastCollectionDate) {
      $('cycleWindowLabel').textContent = `${formatDisplayDate(kpis.firstCollectionDate)} – ${formatDisplayDate(kpis.lastCollectionDate)}`;
    } else {
      $('cycleWindowLabel').textContent = `${kpis.totalWeeks}-week cycle`;
    }

    $('chartPaceSubtitle').textContent = `Cumulative deposits vs. expected ${formatKsh(kpis.weeklyTarget)}/week pace`;
    $('weeklyChartBtn').textContent = `${kpis.totalWeeks} Weeks`;
    $('saturdayGridTitle').textContent = `${kpis.totalWeeks}-Week Saturday Grid`;

    $('kpiTotalSaved').textContent = `${formatKsh(kpis.totalSaved)} / ${Number(kpis.annualTarget).toLocaleString('en-KE')}`;
    $('kpiProgressBar').style.width = `${kpis.progressPercent}%`;
    $('kpiProgressMeta').textContent = `${kpis.progressPercent}% of ${kpis.totalWeeks}-week cycle`;

    $('kpiWeeksPaid').textContent = `${kpis.weeksPaid} / ${kpis.totalWeeks} Weeks`;
    $('kpiWeeksRemaining').textContent =
      kpis.weeksRemaining === 0
        ? 'All cycle weeks completed!'
        : `${kpis.weeksRemaining} ${kpis.weeksRemaining === 1 ? 'week' : 'weeks'} remaining`;

    const nextDateEl = $('kpiNextDueDate');
    const nextCardEl = nextDateEl.closest('.kpi-card');
    const nextBadge = $('kpiNextDueBadge');
    nextBadge.className = 'mini-badge';
    nextDateEl.classList.remove('is-overdue');
    if (nextCardEl) nextCardEl.classList.remove('is-overdue');

    if (kpis.nextUnpaidSaturday) {
      nextDateEl.textContent = formatDisplayDate(kpis.nextUnpaidSaturday.saturdayDate);
      $('kpiNextDueMeta').textContent = `Week ${kpis.nextUnpaidSaturday.weekNumber} of ${kpis.totalWeeks}`;
      const isOverdue = Boolean(kpis.nextUnpaidSaturday.isOverdue);
      nextBadge.textContent = isOverdue ? 'Overdue' : kpis.nextUnpaidSaturday.badge;

      if (isOverdue) {
        nextBadge.classList.add('is-overdue');
        nextDateEl.classList.add('is-overdue');
        if (nextCardEl) nextCardEl.classList.add('is-overdue');
      } else if (kpis.nextUnpaidSaturday.badge === 'Ahead') {
        nextBadge.classList.add('is-ahead');
      } else if (kpis.nextUnpaidSaturday.badge === 'Due') {
        nextBadge.classList.add('is-due');
      } else {
        nextBadge.classList.add('is-paid');
      }
    } else {
      nextDateEl.textContent = 'Cycle Complete';
      $('kpiNextDueMeta').textContent = `All ${kpis.totalWeeks} Saturdays paid`;
      nextBadge.textContent = 'Paid';
      nextBadge.classList.add('is-ahead');
    }

    if (kpis.carryForwardCredit > 0) {
      $('kpiBalanceValue').textContent = `+${formatKsh(kpis.carryForwardCredit)}`;
      $('kpiBalanceMeta').textContent = 'Carry-forward credit toward next week';
    } else if (kpis.arrearsAmount > 0) {
      $('kpiBalanceValue').textContent = `-${formatKsh(kpis.arrearsAmount)}`;
      $('kpiBalanceMeta').textContent = `${kpis.weeksDelta} ${kpis.weeksDelta === 1 ? 'week' : 'weeks'} behind schedule`;
    } else if (kpis.aheadAmount > 0) {
      $('kpiBalanceValue').textContent = `+${formatKsh(kpis.aheadAmount)}`;
      $('kpiBalanceMeta').textContent = `${kpis.weeksDelta} ${kpis.weeksDelta === 1 ? 'week' : 'weeks'} ahead of schedule`;
    } else {
      $('kpiBalanceValue').textContent = formatKsh(0);
      $('kpiBalanceMeta').textContent = 'Balanced with weekly schedule';
    }
  }

  // Render 52-Week Saturday Calendar Grid
  function renderSaturdayGrid() {
    const grid = $('saturdayGrid');
    const hoverBar = $('gridHoverInfo');
    grid.innerHTML = '';
    const todayIso = getTodayLocalIso();

    const describeSlot = (slot) => {
      if (slot.status === 'paid') {
        return `Week ${slot.weekNumber} · Sat, ${formatDisplayDate(slot.saturdayDate)} — Paid on ${formatDisplayDate(slot.paymentDate)}`;
      }
      const dueState = slot.saturdayDate < todayIso ? 'Overdue' : 'Upcoming';
      return `Week ${slot.weekNumber} · Sat, ${formatDisplayDate(slot.saturdayDate)} — ${dueState} (Tap or click to start payment here)`;
    };

    state.schedule.forEach((slot) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'week-pill';
      btn.textContent = slot.weekNumber;

      if (slot.status === 'paid') {
        btn.classList.add('is-paid');
        btn.title = `Week ${slot.weekNumber} (${formatDisplayDate(slot.saturdayDate)}) — Paid on ${formatDisplayDate(slot.paymentDate)}`;
      } else {
        if (slot.saturdayDate < todayIso) {
          btn.classList.add('is-overdue');
        }
        btn.title = `Week ${slot.weekNumber} (${formatDisplayDate(slot.saturdayDate)}) — Unpaid (Click to log)`;
      }

      btn.addEventListener('mouseenter', () => {
        hoverBar.textContent = describeSlot(slot);
      });

      btn.addEventListener('click', () => {
        hoverBar.textContent = describeSlot(slot);
        if (slot.status === 'unpaid') {
          openPaymentDrawer({ startSaturday: slot.saturdayDate });
        }
      });

      grid.appendChild(btn);
    });
  }

  // Render Payment Tables
  function buildPaymentRowHtml(payment, includeNotes = false) {
    const dateLabel = formatDisplayDate(payment.payment_date);
    const allocatedList = Array.isArray(payment.allocations) ? payment.allocations : [];
    const weeksCovered = allocatedList.length;
    const { label: satRangeLabel, title: satRangeTitle } = formatSaturdayRange(allocatedList);

    const satRangeHtml = satRangeLabel
      ? `<span class="sat-range" title="${escapeHtml(satRangeTitle)}">${escapeHtml(satRangeLabel)}</span>`
      : '<span class="ref-subtext">Carry-forward credit</span>';

    const notesCol = includeNotes
      ? `<td data-label="Notes">${payment.notes ? escapeHtml(payment.notes) : '<span class="ref-subtext">—</span>'}</td>`
      : '';

    return `
      <tr>
        <td data-label="Date &amp; Month">${escapeHtml(dateLabel)}</td>
        <td data-label="Amount"><strong>${escapeHtml(formatKsh(payment.amount))}</strong></td>
        <td data-label="Weeks">${weeksCovered} ${weeksCovered === 1 ? 'wk' : 'wks'}</td>
        <td data-label="Allocated Saturdays">${satRangeHtml}</td>
        ${notesCol}
        <td data-label="Actions" class="col-actions">
          <div class="row-actions">
            <button type="button" class="action-link" data-edit-id="${payment.id}">Edit</button>
            <button type="button" class="action-link is-danger" data-delete-id="${payment.id}">Delete</button>
          </div>
        </td>
      </tr>
    `;
  }

  function renderPaymentsTables() {
    const dashBody = $('dashboardPaymentsBody');
    const fullBody = $('fullPaymentsBody');
    const filterTerm = ($('ledgerSearchInput').value || '').trim().toLowerCase();

    if (state.payments.length === 0) {
      dashBody.innerHTML =
        '<tr><td colspan="5" class="empty-cell">No savings logged yet. Click "+ Log Savings" to record your first deposit.</td></tr>';
      fullBody.innerHTML =
        '<tr><td colspan="6" class="empty-cell">No payment records found.</td></tr>';
      return;
    }

    dashBody.innerHTML = state.payments
      .map((p) => buildPaymentRowHtml(p, false))
      .join('');

    const filtered = filterTerm
      ? state.payments.filter((p) => {
          const hay = `${formatDisplayDate(p.payment_date)} ${p.payment_date} ${p.amount} ${p.notes || ''}`.toLowerCase();
          return hay.includes(filterTerm);
        })
      : state.payments;

    fullBody.innerHTML =
      filtered.length > 0
        ? filtered.map((p) => buildPaymentRowHtml(p, true)).join('')
        : '<tr><td colspan="6" class="empty-cell">No payments match your filter.</td></tr>';
  }

  // Render Profile Form
  function renderProfileForm() {
    const p = state.profile;
    if (!p) return;

    $('profFullName').value = p.full_name || '';
    $('profEmail').value = p.email || '';
    $('profPhone').value = p.phone || '';
    $('profChamaName').value = p.chama_name || '';
    $('profCycleStartDate').value =
      p.cycle_start_date || `${p.cycle_year || new Date().getFullYear()}-01-01`;
    $('profWeeklyTarget').value = p.weekly_target || 200;
    $('profTotalWeeks').value = p.total_weeks || 52;
    updateAnnualPreview();
  }

  function updateAnnualPreview() {
    const target = Number($('profWeeklyTarget').value || 0);
    const weeks = Number($('profTotalWeeks').value || 0);
    const startVal = $('profCycleStartDate').value;
    $('profileAnnualTargetPreview').textContent = formatKsh(target * weeks);

    if (startVal && weeks >= 1) {
      const startDate = new Date(`${startVal}T00:00:00Z`);
      if (!Number.isNaN(startDate.getTime())) {
        const offsetDays = (6 - startDate.getUTCDay() + 7) % 7;
        const firstSat = new Date(startDate);
        firstSat.setUTCDate(firstSat.getUTCDate() + offsetDays);
        const lastSat = new Date(firstSat);
        lastSat.setUTCDate(lastSat.getUTCDate() + (weeks - 1) * 7);

        const firstIso = firstSat.toISOString().slice(0, 10);
        const lastIso = lastSat.toISOString().slice(0, 10);
        $('profileCycleSpanPreview').textContent = `${formatDisplayDate(firstIso)} – ${formatDisplayDate(lastIso)}`;
        return;
      }
    }
    $('profileCycleSpanPreview').textContent = '—';
  }

  // Drawer Controls
  function openPaymentDrawer({ payment = null, startSaturday = '' } = {}) {
    if ($('appShell').classList.contains('is-loading')) return;
    state.editingPaymentId = payment ? payment.id : null;
    $('drawerErrorBox').classList.add('hidden');

    if (payment) {
      $('drawerTitle').textContent = 'Edit Savings Record';
      $('submitPaymentBtn').textContent = 'Update & Re-sync';
      $('paymentIdInput').value = payment.id;
      $('paymentDateInput').value = payment.payment_date;
      $('paymentAmountInput').value = payment.amount;
      $('paymentNotesInput').value = payment.notes || '';
      $('paymentStartSaturdayInput').value = payment.start_saturday || '';
    } else {
      $('drawerTitle').textContent = 'Log Savings Deposit';
      $('submitPaymentBtn').textContent = 'Save Payment';
      $('paymentIdInput').value = '';
      $('paymentDateInput').value = getTodayLocalIso();
      $('paymentAmountInput').value = state.profile?.weekly_target || 200;
      $('paymentNotesInput').value = '';
      $('paymentStartSaturdayInput').value = startSaturday || '';
    }

    $('paymentDrawerOverlay').classList.remove('hidden');
    $('paymentDrawerOverlay').setAttribute('aria-hidden', 'false');
    updateLivePreview();
    $('paymentAmountInput').focus();
  }

  function closePaymentDrawer() {
    $('paymentDrawerOverlay').classList.add('hidden');
    $('paymentDrawerOverlay').setAttribute('aria-hidden', 'true');
    state.editingPaymentId = null;
  }

  function openDeleteModal(paymentId) {
    const payment = state.payments.find((p) => p.id === paymentId);
    if (!payment) return;
    state.deletingPaymentId = paymentId;
    $('deleteModalDesc').textContent = `Delete the ${formatKsh(payment.amount)} deposit made on ${formatDisplayDate(payment.payment_date)}? Its Saturday allocations will be freed and remaining payments re-synced.`;
    $('deleteModalOverlay').classList.remove('hidden');
    $('deleteModalOverlay').setAttribute('aria-hidden', 'false');
  }

  function closeDeleteModal() {
    state.deletingPaymentId = null;
    $('deleteModalOverlay').classList.add('hidden');
    $('deleteModalOverlay').setAttribute('aria-hidden', 'true');
  }

  // Data Loading
  function finishInitialLoading() {
    const shell = $('appShell');
    if (shell.classList.contains('is-loading')) {
      shell.classList.remove('is-loading');
      $('mainContent').setAttribute('aria-busy', 'false');
    }
  }

  async function loadDashboard() {
    try {
      const data = await window.ChamaApi.getDashboard();
      state.profile = data.profile;
      state.kpis = data.kpis;
      state.charts = data.charts;
      state.schedule = data.schedule || [];
      state.payments = data.payments || [];

      renderHeader();
      renderKpis();
      renderSaturdayGrid();
      renderPaymentsTables();
      renderProfileForm();

      // Reveal real content before Chart.js measures canvas dimensions
      finishInitialLoading();

      window.ChamaCharts.renderSavingsChart({
        canvas: $('savingsChart'),
        chartsData: state.charts,
        mode: state.chartMode,
      });
    } catch (error) {
      finishInitialLoading();
      showAlert(`Could not load chama dashboard: ${error.message}`, true);
    }
  }

  // Event Wiring
  function bindEvents() {
    // View navigation
    document.querySelectorAll('.nav-tab').forEach((btn) => {
      btn.addEventListener('click', () => switchView(btn.dataset.view));
    });
    document.querySelectorAll('[data-jump-view]').forEach((btn) => {
      btn.addEventListener('click', () => switchView(btn.dataset.jumpView));
    });

    // Chart mode toggle
    document.querySelectorAll('[data-chart-mode]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.chartMode = btn.dataset.chartMode;
        document.querySelectorAll('[data-chart-mode]').forEach((el) => {
          el.classList.toggle('is-active', el.dataset.chartMode === state.chartMode);
        });
        window.ChamaCharts.renderSavingsChart({
          canvas: $('savingsChart'),
          chartsData: state.charts,
          mode: state.chartMode,
        });
      });
    });

    // Open / Close drawer
    $('openLogModalBtn').addEventListener('click', () => openPaymentDrawer());
    $('ledgerLogBtn').addEventListener('click', () => openPaymentDrawer());
    $('closeDrawerBtn').addEventListener('click', closePaymentDrawer);
    $('cancelDrawerBtn').addEventListener('click', closePaymentDrawer);
    $('paymentDrawerOverlay').addEventListener('click', (e) => {
      if (e.target === $('paymentDrawerOverlay')) closePaymentDrawer();
    });

    // Quick-select amount pills & live preview inputs
    document.querySelectorAll('.quick-pill').forEach((pill) => {
      pill.addEventListener('click', () => {
        $('paymentAmountInput').value = pill.dataset.amount;
        updateLivePreview();
      });
    });

    ['paymentAmountInput', 'paymentDateInput', 'paymentStartSaturdayInput'].forEach((id) => {
      $(id).addEventListener('input', updateLivePreview);
      $(id).addEventListener('change', updateLivePreview);
    });

    $('clearStartSaturdayBtn').addEventListener('click', () => {
      $('paymentStartSaturdayInput').value = '';
      updateLivePreview();
    });

    // Submit payment (Create / Edit)
    $('paymentForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      hideAlert();
      const errorBox = $('drawerErrorBox');
      errorBox.classList.add('hidden');

      const existingPayment = state.editingPaymentId
        ? state.payments.find((p) => p.id === state.editingPaymentId)
        : null;

      const payload = {
        payment_date: $('paymentDateInput').value,
        amount: Number($('paymentAmountInput').value),
        payment_method: 'M-Pesa',
        reference_code: existingPayment?.reference_code || null,
        start_saturday: $('paymentStartSaturdayInput').value || null,
        notes: $('paymentNotesInput').value.trim() || null,
      };

      const submitBtn = $('submitPaymentBtn');
      submitBtn.disabled = true;

      try {
        if (state.editingPaymentId) {
          await window.ChamaApi.updatePayment(state.editingPaymentId, payload);
          showAlert('Payment updated and weekly Saturdays re-synced.');
        } else {
          await window.ChamaApi.createPayment(payload);
          showAlert('Savings deposit logged and distributed across Saturdays.');
        }
        closePaymentDrawer();
        await loadDashboard();
      } catch (error) {
        errorBox.textContent = error.message;
        errorBox.classList.remove('hidden');
      } finally {
        submitBtn.disabled = false;
      }
    });

    // Table Edit / Delete delegation
    [$('dashboardPaymentsBody'), $('fullPaymentsBody')].forEach((tbody) => {
      tbody.addEventListener('click', (e) => {
        const editBtn = e.target.closest('[data-edit-id]');
        if (editBtn) {
          const id = Number(editBtn.dataset.editId);
          const payment = state.payments.find((p) => p.id === id);
          if (payment) openPaymentDrawer({ payment });
          return;
        }

        const delBtn = e.target.closest('[data-delete-id]');
        if (delBtn) {
          openDeleteModal(Number(delBtn.dataset.deleteId));
        }
      });
    });

    // Delete confirmation modal
    $('cancelDeleteBtn').addEventListener('click', closeDeleteModal);
    $('deleteModalOverlay').addEventListener('click', (e) => {
      if (e.target === $('deleteModalOverlay')) closeDeleteModal();
    });

    $('confirmDeleteBtn').addEventListener('click', async () => {
      if (!state.deletingPaymentId) return;
      const btn = $('confirmDeleteBtn');
      btn.disabled = true;
      try {
        await window.ChamaApi.deletePayment(state.deletingPaymentId);
        closeDeleteModal();
        showAlert('Payment deleted and Saturday allocations re-synced.');
        await loadDashboard();
      } catch (error) {
        closeDeleteModal();
        showAlert(error.message, true);
      } finally {
        btn.disabled = false;
      }
    });

    // Filter ledger
    $('ledgerSearchInput').addEventListener('input', renderPaymentsTables);

    // Export CSV
    $('exportCsvBtn').addEventListener('click', () => {
      window.location.href = window.ChamaApi.getExportCsvUrl();
    });

    // Profile form
    $('profCycleStartDate').addEventListener('input', updateAnnualPreview);
    $('profCycleStartDate').addEventListener('change', updateAnnualPreview);
    $('profWeeklyTarget').addEventListener('input', updateAnnualPreview);
    $('profTotalWeeks').addEventListener('input', updateAnnualPreview);

    $('profileForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      hideAlert();
      const saveBtn = $('saveProfileBtn');
      saveBtn.disabled = true;

      const startDate = $('profCycleStartDate').value;
      const payload = {
        full_name: $('profFullName').value.trim(),
        email: $('profEmail').value.trim(),
        phone: $('profPhone').value.trim(),
        chama_name: $('profChamaName').value.trim(),
        member_code: state.profile?.member_code || 'PERSONAL',
        cycle_start_date: startDate,
        cycle_year: startDate ? Number(startDate.slice(0, 4)) : new Date().getFullYear(),
        weekly_target: Number($('profWeeklyTarget').value),
        total_weeks: Number($('profTotalWeeks').value),
        preferred_day: 'Saturday',
      };

      try {
        await window.ChamaApi.updateProfile(payload);
        showAlert('Profile and cycle settings saved. Weekly schedule updated.');
        await loadDashboard();
      } catch (error) {
        showAlert(error.message, true);
      } finally {
        saveBtn.disabled = false;
      }
    });

    // Escape closes modals/drawers
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        if (!$('deleteModalOverlay').classList.contains('hidden')) {
          closeDeleteModal();
        } else if (!$('paymentDrawerOverlay').classList.contains('hidden')) {
          closePaymentDrawer();
        }
      }
    });

    // Re-render chart ticks/legend cleanly across breakpoint changes
    let resizeTimer = null;
    window.addEventListener('resize', () => {
      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(() => {
        if (state.charts) {
          window.ChamaCharts.renderSavingsChart({
            canvas: $('savingsChart'),
            chartsData: state.charts,
            mode: state.chartMode,
          });
        }
      }, 150);
    });
  }

  document.addEventListener('DOMContentLoaded', () => {
    bindEvents();
    loadDashboard();
  });
})();
