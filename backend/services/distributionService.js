const WEEKDAY_INDEX = {
  Sunday: 0,
  Monday: 1,
  Tuesday: 2,
  Wednesday: 3,
  Thursday: 4,
  Friday: 5,
  Saturday: 6,
};

/**
 * Parse a YYYY-MM-DD string into a UTC Date at 00:00:00Z.
 */
function parseIsoDate(dateInput) {
  if (dateInput instanceof Date) {
    return new Date(Date.UTC(dateInput.getUTCFullYear(), dateInput.getUTCMonth(), dateInput.getUTCDate()));
  }
  const str = String(dateInput).slice(0, 10);
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(str);
  if (!match) {
    throw new Error(`Invalid ISO date format: ${dateInput}`);
  }
  const year = Number(match[1]);
  const month = Number(match[2]) - 1;
  const day = Number(match[3]);
  const date = new Date(Date.UTC(year, month, day));
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month ||
    date.getUTCDate() !== day
  ) {
    throw new Error(`Non-existent calendar date: ${dateInput}`);
  }
  return date;
}

/**
 * Format a UTC Date into YYYY-MM-DD.
 */
function formatIsoDate(date) {
  const y = date.getUTCFullYear();
  const m = String(date.getUTCMonth() + 1).padStart(2, '0');
  const d = String(date.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

/**
 * Add days to an ISO date string safely in UTC.
 */
function addDaysIso(isoDate, days) {
  const d = parseIsoDate(isoDate);
  d.setUTCDate(d.getUTCDate() + days);
  return formatIsoDate(d);
}

/**
 * Get the current local calendar date as YYYY-MM-DD.
 */
function getTodayIso(now = new Date()) {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

/**
 * Resolve the effective cycle start ISO date (YYYY-MM-DD).
 * Supports custom start dates across calendar years, falling back to Jan 1 of cycleYear.
 */
function resolveCycleStartIso({ cycleStartDate, cycleYear }) {
  if (cycleStartDate) {
    return formatIsoDate(parseIsoDate(cycleStartDate));
  }
  const year = Number(cycleYear || new Date().getFullYear());
  return `${year}-01-01`;
}

/**
 * Generate the ordered weekly collection schedule starting from cycleStartDate.
 * Distribution is strictly on Saturdays regardless of when mid-week payments occur.
 */
function generateCycleSchedule({
  cycleStartDate,
  cycleYear,
  totalWeeks = 52,
}) {
  const startIso = resolveCycleStartIso({ cycleStartDate, cycleYear });
  const startDate = parseIsoDate(startIso);
  const startDay = startDate.getUTCDay();
  const offsetDays = (WEEKDAY_INDEX.Saturday - startDay + 7) % 7;
  const firstCollectionDate = addDaysIso(startIso, offsetDays);

  const schedule = [];
  for (let week = 1; week <= totalWeeks; week += 1) {
    schedule.push({
      weekNumber: week,
      saturdayDate: addDaysIso(firstCollectionDate, (week - 1) * 7),
    });
  }
  return schedule;
}

/**
 * Normalize a payment row from PostgreSQL or request body.
 */
function normalizePaymentRecord(payment) {
  return {
    id: payment.id,
    payment_date: formatIsoDate(parseIsoDate(payment.payment_date)),
    amount: Number(payment.amount),
    payment_method: payment.payment_method || 'M-Pesa',
    reference_code: payment.reference_code || null,
    start_saturday: payment.start_saturday
      ? formatIsoDate(parseIsoDate(payment.start_saturday))
      : null,
    notes: payment.notes || null,
    created_at: payment.created_at ? new Date(payment.created_at).getTime() : 0,
  };
}

/**
 * Pure Saturday Distribution Engine.
 * Deterministically recalculates all weekly_allocations across a user's payments.
 * Handles advance lump sums, custom start Saturdays, edits/deletions, and carry-forward credit.
 */
function recalculateAllocations({
  payments,
  cycleStartDate,
  cycleYear,
  weeklyTarget = 200,
  totalWeeks = 52,
}) {
  const target = Number(weeklyTarget);
  const weeksCount = Number(totalWeeks);

  if (!Number.isInteger(target) || target <= 0) {
    throw new Error('weeklyTarget must be a positive integer');
  }
  if (!Number.isInteger(weeksCount) || weeksCount < 1) {
    throw new Error('totalWeeks must be a positive integer');
  }

  const schedule = generateCycleSchedule({
    cycleStartDate,
    cycleYear,
    totalWeeks: weeksCount,
  });

  const sortedPayments = [...payments]
    .map(normalizePaymentRecord)
    .sort((a, b) => {
      if (a.payment_date !== b.payment_date) {
        return a.payment_date.localeCompare(b.payment_date);
      }
      if (a.created_at !== b.created_at) {
        return a.created_at - b.created_at;
      }
      return (a.id ?? 0) - (b.id ?? 0);
    });

  const allocatedByDate = new Map();
  const allocations = [];
  const paymentBreakdown = {};
  let carryForwardCredit = 0;

  for (const payment of sortedPayments) {
    if (!Number.isInteger(payment.amount) || payment.amount <= 0) {
      throw new Error(`Payment ${payment.id ?? ''} has invalid amount: ${payment.amount}`);
    }

    const effectivePool = payment.amount + carryForwardCredit;
    let weeksDesired = Math.floor(effectivePool / target);
    let remainder = effectivePool % target;

    const unpaidSlots = schedule.filter((slot) => !allocatedByDate.has(slot.saturdayDate));
    let candidateSlots = unpaidSlots;

    if (payment.start_saturday) {
      const fromStart = unpaidSlots.filter(
        (slot) => slot.saturdayDate >= payment.start_saturday
      );
      const beforeStart = unpaidSlots.filter(
        (slot) => slot.saturdayDate < payment.start_saturday
      );
      candidateSlots = [...fromStart, ...beforeStart];
    }

    const chosenSlots = candidateSlots.slice(0, weeksDesired);
    const unallocatedWeeks = weeksDesired - chosenSlots.length;
    if (unallocatedWeeks > 0) {
      remainder += unallocatedWeeks * target;
    }

    // Keep allocated Saturdays chronologically ordered per payment
    chosenSlots.sort((a, b) => a.weekNumber - b.weekNumber);

    const allocatedSaturdays = [];
    for (const slot of chosenSlots) {
      const allocation = {
        paymentId: payment.id,
        weekNumber: slot.weekNumber,
        saturdayDate: slot.saturdayDate,
        allocatedAmount: target,
      };
      allocatedByDate.set(slot.saturdayDate, {
        ...allocation,
        paymentDate: payment.payment_date,
        paymentMethod: payment.payment_method,
        referenceCode: payment.reference_code,
      });
      allocations.push(allocation);
      allocatedSaturdays.push(slot.saturdayDate);
    }

    carryForwardCredit = remainder;

    paymentBreakdown[payment.id] = {
      weeksCovered: chosenSlots.length,
      allocatedSaturdays,
      allocatedAmount: chosenSlots.length * target,
      carryForwardAfterPayment: carryForwardCredit,
    };
  }

  const scheduleWithStatus = schedule.map((slot) => {
    const alloc = allocatedByDate.get(slot.saturdayDate);
    return {
      weekNumber: slot.weekNumber,
      saturdayDate: slot.saturdayDate,
      status: alloc ? 'paid' : 'unpaid',
      allocatedAmount: alloc ? alloc.allocatedAmount : 0,
      paymentId: alloc ? alloc.paymentId : null,
      paymentDate: alloc ? alloc.paymentDate : null,
      paymentMethod: alloc ? alloc.paymentMethod : null,
      referenceCode: alloc ? alloc.referenceCode : null,
    };
  });

  return {
    allocations,
    paymentBreakdown,
    carryForwardCredit,
    scheduleWithStatus,
  };
}

/**
 * Preview how a new or edited payment will be distributed without mutating DB state.
 */
function previewPaymentDistribution({
  existingPayments,
  candidatePayment,
  cycleStartDate,
  cycleYear,
  weeklyTarget = 200,
  totalWeeks = 52,
  editingPaymentId = null,
}) {
  const tempId = editingPaymentId ?? '__preview__';
  const filtered = existingPayments.filter((p) => p.id !== editingPaymentId);
  const candidate = {
    ...candidatePayment,
    id: tempId,
    created_at: candidatePayment.created_at || Date.now(),
  };

  const result = recalculateAllocations({
    payments: [...filtered, candidate],
    cycleStartDate,
    cycleYear,
    weeklyTarget,
    totalWeeks,
  });

  const breakdown = result.paymentBreakdown[tempId] || {
    weeksCovered: 0,
    allocatedSaturdays: [],
    allocatedAmount: 0,
    carryForwardAfterPayment: 0,
  };

  return {
    amount: Number(candidatePayment.amount),
    weeksCovered: breakdown.weeksCovered,
    allocatedSaturdays: breakdown.allocatedSaturdays,
    allocatedAmount: breakdown.allocatedAmount,
    carryForwardCredit: result.carryForwardCredit,
  };
}

/**
 * Build complete dashboard KPI summary, status classification, and Chart.js series.
 */
function computeDashboardSummary({
  payments,
  user,
  todayIso = getTodayIso(),
}) {
  const weeklyTarget = Number(user.weekly_target || 200);
  const totalWeeks = Number(user.total_weeks || 52);
  const cycleYear = Number(user.cycle_year || new Date().getFullYear());
  const cycleStartDate = resolveCycleStartIso({
    cycleStartDate: user.cycle_start_date,
    cycleYear,
  });

  const distribution = recalculateAllocations({
    payments,
    cycleStartDate,
    cycleYear,
    weeklyTarget,
    totalWeeks,
  });

  const totalSaved = payments.reduce((sum, p) => sum + Number(p.amount), 0);
  const annualTarget = totalWeeks * weeklyTarget;
  const weeksPaid = distribution.allocations.length;
  const weeksRemaining = Math.max(0, totalWeeks - weeksPaid);

  const dueSlotsByToday = distribution.scheduleWithStatus.filter(
    (s) => s.saturdayDate <= todayIso
  );
  const expectedWeeksToDate = dueSlotsByToday.length;
  const expectedAmountToDate = expectedWeeksToDate * weeklyTarget;

  let status = 'On Track';
  let arrearsAmount = 0;
  let aheadAmount = 0;
  let weeksDelta = 0;

  if (totalSaved > expectedAmountToDate) {
    status = 'Ahead of Schedule';
    aheadAmount = totalSaved - expectedAmountToDate;
    weeksDelta = Math.floor(aheadAmount / weeklyTarget);
  } else if (totalSaved < expectedAmountToDate) {
    status = 'In Arrears';
    arrearsAmount = expectedAmountToDate - totalSaved;
    weeksDelta = Math.ceil(arrearsAmount / weeklyTarget);
  }

  // Next unpaid Saturday anywhere in the cycle
  const nextUnpaidSlot =
    distribution.scheduleWithStatus.find((s) => s.status === 'unpaid') || null;

  // Upcoming collection Saturday relative to today (for the Reminder Badge)
  const upcomingSlot =
    distribution.scheduleWithStatus.find((s) => s.saturdayDate >= todayIso) ||
    distribution.scheduleWithStatus[distribution.scheduleWithStatus.length - 1] ||
    null;

  // Cumulative 52-week chart series
  let runningAllocated = 0;
  const weeklyChart = distribution.scheduleWithStatus.map((slot) => {
    runningAllocated += slot.allocatedAmount;
    return {
      weekNumber: slot.weekNumber,
      label: `W${slot.weekNumber}`,
      saturdayDate: slot.saturdayDate,
      actualCumulative: runningAllocated,
      expectedCumulative: slot.weekNumber * weeklyTarget,
      status: slot.status,
    };
  });

  // Monthly grouped chart series (includes short year suffix when cycle spans across calendar years)
  const monthNames = [
    'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
    'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec',
  ];
  const firstSaturday = weeklyChart[0]?.saturdayDate || null;
  const lastSaturday = weeklyChart[weeklyChart.length - 1]?.saturdayDate || null;
  const spansMultipleYears =
    Boolean(firstSaturday && lastSaturday) &&
    firstSaturday.slice(0, 4) !== lastSaturday.slice(0, 4);

  const monthlyMap = new Map();
  for (const point of weeklyChart) {
    const monthIdx = Number(point.saturdayDate.slice(5, 7)) - 1;
    const yearStr = point.saturdayDate.slice(2, 4);
    const key = `${point.saturdayDate.slice(0, 7)}`;
    const baseMonth = monthNames[monthIdx] || key;
    const existing = monthlyMap.get(key) || {
      label: spansMultipleYears ? `${baseMonth} '${yearStr}` : baseMonth,
      actualCumulative: 0,
      expectedCumulative: 0,
      weeksInMonth: 0,
      weeksPaidInMonth: 0,
    };
    existing.actualCumulative = point.actualCumulative;
    existing.expectedCumulative = point.expectedCumulative;
    existing.weeksInMonth += 1;
    if (point.status === 'paid') existing.weeksPaidInMonth += 1;
    monthlyMap.set(key, existing);
  }

  return {
    kpis: {
      totalSaved,
      annualTarget,
      progressPercent: annualTarget > 0 ? Math.min(100, Math.round((totalSaved / annualTarget) * 100)) : 0,
      weeksPaid,
      totalWeeks,
      weeksRemaining,
      weeklyTarget,
      cycleStartDate,
      firstCollectionDate: firstSaturday,
      lastCollectionDate: lastSaturday,
      carryForwardCredit: distribution.carryForwardCredit,
      expectedAmountToDate,
      expectedWeeksToDate,
      status,
      arrearsAmount,
      aheadAmount,
      weeksDelta,
      nextUnpaidSaturday: nextUnpaidSlot
        ? {
            weekNumber: nextUnpaidSlot.weekNumber,
            saturdayDate: nextUnpaidSlot.saturdayDate,
            isOverdue: nextUnpaidSlot.saturdayDate < todayIso,
            badge:
              nextUnpaidSlot.saturdayDate < todayIso
                ? 'Overdue'
                : status === 'Ahead of Schedule'
                  ? 'Ahead'
                  : 'Upcoming',
          }
        : null,
      upcomingSaturdayReminder: upcomingSlot
        ? {
            weekNumber: upcomingSlot.weekNumber,
            saturdayDate: upcomingSlot.saturdayDate,
            isPaid: upcomingSlot.status === 'paid',
            badge: upcomingSlot.status === 'paid' ? 'Paid' : 'Due',
          }
        : null,
    },
    charts: {
      weekly: weeklyChart,
      monthly: Array.from(monthlyMap.values()),
    },
    schedule: distribution.scheduleWithStatus,
    paymentBreakdown: distribution.paymentBreakdown,
  };
}

module.exports = {
  WEEKDAY_INDEX,
  parseIsoDate,
  formatIsoDate,
  addDaysIso,
  getTodayIso,
  resolveCycleStartIso,
  generateCycleSchedule,
  recalculateAllocations,
  previewPaymentDistribution,
  computeDashboardSummary,
};
