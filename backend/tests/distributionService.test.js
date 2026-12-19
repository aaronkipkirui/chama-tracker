const test = require('node:test');
const assert = require('node:assert/strict');
const {
  generateCycleSchedule,
  recalculateAllocations,
  previewPaymentDistribution,
  computeDashboardSummary,
} = require('../services/distributionService');

test('generateCycleSchedule produces 52 Saturdays for 2026 starting Jan 3', () => {
  const schedule = generateCycleSchedule({
    cycleYear: 2026,
    totalWeeks: 52,
    preferredDay: 'Saturday',
  });

  assert.equal(schedule.length, 52);
  assert.equal(schedule[0].weekNumber, 1);
  assert.equal(schedule[0].saturdayDate, '2026-01-03');
  assert.equal(schedule[51].weekNumber, 52);
  assert.equal(schedule[51].saturdayDate, '2026-12-26');
});

test('recalculateAllocations splits Ksh 1,000 across 5 sequential Saturdays', () => {
  const payments = [
    {
      id: 1,
      payment_date: '2026-01-03',
      amount: 1000,
      payment_method: 'M-Pesa',
      reference_code: 'SGH89K2L1P',
      created_at: '2026-01-03T09:00:00Z',
    },
  ];

  const result = recalculateAllocations({
    payments,
    cycleYear: 2026,
    weeklyTarget: 200,
    totalWeeks: 52,
  });

  assert.equal(result.allocations.length, 5);
  assert.equal(result.carryForwardCredit, 0);
  assert.deepEqual(
    result.paymentBreakdown[1].allocatedSaturdays,
    ['2026-01-03', '2026-01-10', '2026-01-17', '2026-01-24', '2026-01-31']
  );
});

test('recalculateAllocations pools carry-forward credit across payments', () => {
  const payments = [
    {
      id: 1,
      payment_date: '2026-01-03',
      amount: 500,
      created_at: '2026-01-03T09:00:00Z',
    },
    {
      id: 2,
      payment_date: '2026-01-17',
      amount: 300,
      created_at: '2026-01-17T09:00:00Z',
    },
  ];

  const result = recalculateAllocations({
    payments,
    cycleYear: 2026,
    weeklyTarget: 200,
    totalWeeks: 52,
  });

  // Payment 1: 500 -> 2 weeks (400) + 100 carry-forward
  assert.equal(result.paymentBreakdown[1].weeksCovered, 2);
  assert.equal(result.paymentBreakdown[1].carryForwardAfterPayment, 100);

  // Payment 2: 300 + 100 = 400 -> 2 weeks (400) + 0 carry-forward
  assert.equal(result.paymentBreakdown[2].weeksCovered, 2);
  assert.equal(result.paymentBreakdown[2].carryForwardAfterPayment, 0);
  assert.equal(result.allocations.length, 4);
  assert.equal(result.carryForwardCredit, 0);
});

test('recalculateAllocations supports custom start_saturday without duplicates', () => {
  const payments = [
    {
      id: 1,
      payment_date: '2026-01-10',
      amount: 400,
      start_saturday: '2026-02-07',
      created_at: '2026-01-10T09:00:00Z',
    },
    {
      id: 2,
      payment_date: '2026-01-17',
      amount: 400,
      created_at: '2026-01-17T09:00:00Z',
    },
  ];

  const result = recalculateAllocations({
    payments,
    cycleYear: 2026,
    weeklyTarget: 200,
    totalWeeks: 52,
  });

  assert.deepEqual(
    result.paymentBreakdown[1].allocatedSaturdays,
    ['2026-02-07', '2026-02-14']
  );
  assert.deepEqual(
    result.paymentBreakdown[2].allocatedSaturdays,
    ['2026-01-03', '2026-01-10']
  );
  const uniqueDates = new Set(result.allocations.map((a) => a.saturdayDate));
  assert.equal(uniqueDates.size, 4);
});

test('previewPaymentDistribution matches expected Saturdays when adding or editing', () => {
  const existingPayments = [
    { id: 1, payment_date: '2026-01-03', amount: 1000, created_at: '2026-01-03T09:00:00Z' },
  ];

  const preview = previewPaymentDistribution({
    existingPayments,
    candidatePayment: { payment_date: '2026-02-07', amount: 600 },
    cycleYear: 2026,
    weeklyTarget: 200,
    totalWeeks: 52,
  });

  assert.equal(preview.weeksCovered, 3);
  assert.deepEqual(preview.allocatedSaturdays, [
    '2026-02-07',
    '2026-02-14',
    '2026-02-21',
  ]);
  assert.equal(preview.carryForwardCredit, 0);
});

test('computeDashboardSummary accurately detects Ahead, On Track, and In Arrears', () => {
  const user = {
    weekly_target: 200,
    total_weeks: 52,
    cycle_year: 2026,
    preferred_day: 'Saturday',
  };

  // On 2026-01-20, Saturdays <= today are Jan 3, Jan 10, Jan 17 (3 weeks = Ksh 600)
  const aheadSummary = computeDashboardSummary({
    payments: [{ id: 1, payment_date: '2026-01-03', amount: 1000 }],
    user,
    todayIso: '2026-01-20',
  });
  assert.equal(aheadSummary.kpis.status, 'Ahead of Schedule');
  assert.equal(aheadSummary.kpis.aheadAmount, 400);
  assert.equal(aheadSummary.kpis.upcomingSaturdayReminder.saturdayDate, '2026-01-24');
  assert.equal(aheadSummary.kpis.upcomingSaturdayReminder.badge, 'Paid');

  const onTrackSummary = computeDashboardSummary({
    payments: [{ id: 1, payment_date: '2026-01-03', amount: 600 }],
    user,
    todayIso: '2026-01-20',
  });
  assert.equal(onTrackSummary.kpis.status, 'On Track');
  assert.equal(onTrackSummary.kpis.upcomingSaturdayReminder.badge, 'Due');
  assert.equal(onTrackSummary.kpis.nextUnpaidSaturday.isOverdue, false);
  assert.equal(onTrackSummary.kpis.nextUnpaidSaturday.badge, 'Upcoming');

  const arrearsSummary = computeDashboardSummary({
    payments: [{ id: 1, payment_date: '2026-01-03', amount: 200 }],
    user,
    todayIso: '2026-01-20',
  });
  assert.equal(arrearsSummary.kpis.status, 'In Arrears');
  assert.equal(arrearsSummary.kpis.arrearsAmount, 400);
  assert.equal(arrearsSummary.kpis.nextUnpaidSaturday.saturdayDate, '2026-01-10');
  assert.equal(arrearsSummary.kpis.nextUnpaidSaturday.isOverdue, true);
  assert.equal(arrearsSummary.kpis.nextUnpaidSaturday.badge, 'Overdue');
});

test('generateCycleSchedule supports cross-year cycle (Nov to Oct) and mid-week payments distribute strictly to Saturdays', () => {
  const schedule = generateCycleSchedule({
    cycleStartDate: '2026-11-01',
    totalWeeks: 52,
  });

  assert.equal(schedule.length, 52);
  assert.equal(schedule[0].saturdayDate, '2026-11-07');
  assert.equal(schedule[51].saturdayDate, '2027-10-30');

  // Verify every single scheduled slot is strictly a Saturday (UTC day 6)
  for (const slot of schedule) {
    const day = new Date(`${slot.saturdayDate}T00:00:00Z`).getUTCDay();
    assert.equal(day, 6);
  }

  // Payments made mid-week (Wednesday 2026-11-04 and Thursday 2026-11-12) distribute strictly to Saturdays
  const summary = computeDashboardSummary({
    payments: [
      { id: 1, payment_date: '2026-11-04', amount: 200, created_at: '2026-11-04T10:00:00Z' },
      { id: 2, payment_date: '2026-11-12', amount: 400, created_at: '2026-11-12T10:00:00Z' },
    ],
    user: {
      weekly_target: 200,
      total_weeks: 52,
      cycle_year: 2026,
      cycle_start_date: '2026-11-01',
      preferred_day: 'Wednesday', // Even if legacy row had another day, distribution stays strictly Saturday
    },
    todayIso: '2026-11-15',
  });

  assert.deepEqual(summary.paymentBreakdown[1].allocatedSaturdays, ['2026-11-07']);
  assert.deepEqual(summary.paymentBreakdown[2].allocatedSaturdays, ['2026-11-14', '2026-11-21']);
  assert.equal(summary.charts.monthly[0].label, "Nov '26");
  assert.equal(summary.charts.monthly[summary.charts.monthly.length - 1].label, "Oct '27");
});

test('generateCycleSchedule supports shorter cycle ending before calendar year-end', () => {
  const schedule = generateCycleSchedule({
    cycleStartDate: '2026-01-01',
    totalWeeks: 42,
  });

  assert.equal(schedule.length, 42);
  assert.equal(schedule[0].saturdayDate, '2026-01-03');
  assert.equal(schedule[41].saturdayDate, '2026-10-17');
});

test('supports late payments with earlier start_saturday and auto-distributes early payments', () => {
  const result = recalculateAllocations({
    payments: [
      // Early payment (before Jan 3): auto-distributes across Jan 3 and Jan 10
      {
        id: 1,
        payment_date: '2026-01-01',
        amount: 400,
        start_saturday: null,
        created_at: '2026-01-01T09:00:00Z',
      },
      // Paid later on Feb 10, explicitly targeting missed Saturday Jan 24 (before payment_date)
      {
        id: 2,
        payment_date: '2026-02-10',
        amount: 400,
        start_saturday: '2026-01-24',
        created_at: '2026-02-10T09:00:00Z',
      },
    ],
    cycleStartDate: '2026-01-01',
    weeklyTarget: 200,
    totalWeeks: 52,
  });

  assert.deepEqual(result.paymentBreakdown[1].allocatedSaturdays, ['2026-01-03', '2026-01-10']);
  assert.deepEqual(result.paymentBreakdown[2].allocatedSaturdays, ['2026-01-24', '2026-01-31']);
});
