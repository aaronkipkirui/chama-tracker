const express = require('express');
const pool = require('../db/pool');
const {
  getActiveUser,
  getUserPayments,
  getPaymentsWithAllocations,
} = require('../services/chamaRepository');
const { computeDashboardSummary } = require('../services/distributionService');

const router = express.Router();

/**
 * GET /api/dashboard
 * Returns KPI totals, chart series, status classification, 52-week schedule, and payment summary.
 */
router.get('/', async (req, res, next) => {
  try {
    const user = await getActiveUser(pool);
    if (!user) {
      return res.status(404).json({
        error: 'No member profile found. Run database seed script first.',
      });
    }

    const [rawPayments, detailedPayments] = await Promise.all([
      getUserPayments(pool, user.id),
      getPaymentsWithAllocations(pool, user.id),
    ]);

    const summary = computeDashboardSummary({
      payments: rawPayments,
      user,
    });

    const paymentsWithComputed = detailedPayments.map((payment) => {
      const breakdown = summary.paymentBreakdown[payment.id] || {
        weeksCovered: 0,
        allocatedSaturdays: [],
      };
      return {
        ...payment,
        weeksCovered: breakdown.weeksCovered,
        allocatedSaturdays: breakdown.allocatedSaturdays,
      };
    });

    return res.json({
      profile: user,
      kpis: summary.kpis,
      charts: summary.charts,
      schedule: summary.schedule,
      payments: paymentsWithComputed,
    });
  } catch (error) {
    return next(error);
  }
});

module.exports = router;
