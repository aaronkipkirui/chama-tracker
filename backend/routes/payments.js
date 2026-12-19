const express = require('express');
const pool = require('../db/pool');
const {
  getActiveUser,
  getPaymentsWithAllocations,
  syncUserAllocations,
} = require('../services/chamaRepository');
const { parseIsoDate, formatIsoDate } = require('../services/distributionService');

const router = express.Router();

const ALLOWED_METHODS = new Set(['M-Pesa', 'Cash', 'Bank']);

function validatePaymentInput(body) {
  const errors = [];

  if (!body.payment_date) {
    errors.push('Payment date is required.');
  } else {
    try {
      parseIsoDate(body.payment_date);
    } catch {
      errors.push('Payment date must be a valid YYYY-MM-DD date.');
    }
  }

  const amount = Number(body.amount);
  if (!Number.isInteger(amount) || amount <= 0) {
    errors.push('Amount must be a positive whole number in Ksh.');
  }

  const method = body.payment_method ? String(body.payment_method).trim() : 'M-Pesa';
  if (!ALLOWED_METHODS.has(method)) {
    errors.push('Payment method must be M-Pesa, Cash, or Bank.');
  }

  let startSaturday = null;
  if (body.start_saturday) {
    try {
      startSaturday = formatIsoDate(parseIsoDate(body.start_saturday));
    } catch {
      errors.push('Start Saturday must be a valid YYYY-MM-DD date.');
    }
  }

  return {
    errors,
    cleaned: {
      payment_date: body.payment_date ? formatIsoDate(parseIsoDate(body.payment_date)) : null,
      amount,
      payment_method: method,
      reference_code: body.reference_code ? String(body.reference_code).trim() : null,
      start_saturday: startSaturday,
      notes: body.notes ? String(body.notes).trim() : null,
    },
  };
}

function escapeCsvCell(value) {
  const str = value == null ? '' : String(value);
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

/**
 * GET /api/payments/export
 * Export payment records and their allocated Saturdays as CSV.
 */
router.get('/export', async (req, res, next) => {
  try {
    const user = await getActiveUser(pool);
    if (!user) {
      return res.status(404).json({ error: 'No member profile found.' });
    }

    const payments = await getPaymentsWithAllocations(pool, user.id);

    const headers = [
      'Payment ID',
      'Day',
      'Date Paid',
      'Amount (Ksh)',
      'Weeks Covered',
      'Allocated Saturdays',
      'Method',
      'Reference Code',
      'Notes',
    ];

    const rows = payments.map((p) => {
      const dateObj = new Date(`${p.payment_date}T00:00:00Z`);
      const dayName = dateObj.toLocaleDateString('en-KE', {
        weekday: 'long',
        timeZone: 'UTC',
      });
      const satDates = Array.isArray(p.allocations)
        ? p.allocations.map((a) => a.saturdayDate).join('; ')
        : '';

      return [
        p.id,
        dayName,
        p.payment_date,
        p.amount,
        Array.isArray(p.allocations) ? p.allocations.length : 0,
        satDates,
        p.payment_method,
        p.reference_code || '',
        p.notes || '',
      ]
        .map(escapeCsvCell)
        .join(',');
    });

    const csv = [headers.map(escapeCsvCell).join(','), ...rows].join('\r\n');
    const filename = `chama-statement-${user.member_code || 'member'}-${user.cycle_year}.csv`
      .toLowerCase()
      .replace(/[^a-z0-9._-]/g, '-');

    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    return res.send(csv);
  } catch (error) {
    return next(error);
  }
});

/**
 * GET /api/payments
 * List all payment records with their allocated Saturday dates.
 */
router.get('/', async (req, res, next) => {
  try {
    const user = await getActiveUser(pool);
    if (!user) {
      return res.status(404).json({ error: 'No member profile found.' });
    }

    const payments = await getPaymentsWithAllocations(pool, user.id);
    return res.json({ payments });
  } catch (error) {
    return next(error);
  }
});

/**
 * POST /api/payments
 * Create a payment and automatically distribute across Saturdays inside a DB transaction.
 */
router.post('/', async (req, res, next) => {
  const { errors, cleaned } = validatePaymentInput(req.body);
  if (errors.length > 0) {
    return res.status(400).json({ error: errors.join(' ') });
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const user = await getActiveUser(client);
    if (!user) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'No member profile found.' });
    }

    const { rows } = await client.query(
      `INSERT INTO payments
         (user_id, payment_date, amount, payment_method, reference_code, start_saturday, notes)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       RETURNING id, user_id, TO_CHAR(payment_date, 'YYYY-MM-DD') AS payment_date,
                 amount, payment_method, reference_code,
                 CASE WHEN start_saturday IS NOT NULL
                      THEN TO_CHAR(start_saturday, 'YYYY-MM-DD')
                      ELSE NULL END AS start_saturday,
                 notes, created_at, updated_at`,
      [
        user.id,
        cleaned.payment_date,
        cleaned.amount,
        cleaned.payment_method,
        cleaned.reference_code,
        cleaned.start_saturday,
        cleaned.notes,
      ]
    );

    const createdPayment = rows[0];
    const distribution = await syncUserAllocations(client, user);

    await client.query('COMMIT');

    return res.status(201).json({
      message: 'Payment recorded and distributed across Saturdays.',
      payment: {
        ...createdPayment,
        ...(distribution.paymentBreakdown[createdPayment.id] || {
          weeksCovered: 0,
          allocatedSaturdays: [],
        }),
      },
      carryForwardCredit: distribution.carryForwardCredit,
    });
  } catch (error) {
    await client.query('ROLLBACK');
    return next(error);
  } finally {
    client.release();
  }
});

/**
 * PUT /api/payments/:id
 * Update a payment and re-sync Saturday allocations inside a DB transaction.
 */
router.put('/:id', async (req, res, next) => {
  const paymentId = Number(req.params.id);
  if (!Number.isInteger(paymentId) || paymentId <= 0) {
    return res.status(400).json({ error: 'Invalid payment ID.' });
  }

  const { errors, cleaned } = validatePaymentInput(req.body);
  if (errors.length > 0) {
    return res.status(400).json({ error: errors.join(' ') });
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const user = await getActiveUser(client);
    if (!user) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'No member profile found.' });
    }

    const { rows } = await client.query(
      `UPDATE payments
       SET payment_date = $1,
           amount = $2,
           payment_method = $3,
           reference_code = $4,
           start_saturday = $5,
           notes = $6,
           updated_at = NOW()
       WHERE id = $7 AND user_id = $8
       RETURNING id, user_id, TO_CHAR(payment_date, 'YYYY-MM-DD') AS payment_date,
                 amount, payment_method, reference_code,
                 CASE WHEN start_saturday IS NOT NULL
                      THEN TO_CHAR(start_saturday, 'YYYY-MM-DD')
                      ELSE NULL END AS start_saturday,
                 notes, created_at, updated_at`,
      [
        cleaned.payment_date,
        cleaned.amount,
        cleaned.payment_method,
        cleaned.reference_code,
        cleaned.start_saturday,
        cleaned.notes,
        paymentId,
        user.id,
      ]
    );

    if (rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Payment record not found.' });
    }

    const updatedPayment = rows[0];
    const distribution = await syncUserAllocations(client, user);

    await client.query('COMMIT');

    return res.json({
      message: 'Payment updated and Saturday allocations re-synced.',
      payment: {
        ...updatedPayment,
        ...(distribution.paymentBreakdown[updatedPayment.id] || {
          weeksCovered: 0,
          allocatedSaturdays: [],
        }),
      },
      carryForwardCredit: distribution.carryForwardCredit,
    });
  } catch (error) {
    await client.query('ROLLBACK');
    return next(error);
  } finally {
    client.release();
  }
});

/**
 * DELETE /api/payments/:id
 * Delete a payment and re-sync remaining Saturday allocations inside a DB transaction.
 */
router.delete('/:id', async (req, res, next) => {
  const paymentId = Number(req.params.id);
  if (!Number.isInteger(paymentId) || paymentId <= 0) {
    return res.status(400).json({ error: 'Invalid payment ID.' });
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const user = await getActiveUser(client);
    if (!user) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'No member profile found.' });
    }

    const { rowCount } = await client.query(
      'DELETE FROM payments WHERE id = $1 AND user_id = $2',
      [paymentId, user.id]
    );

    if (rowCount === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Payment record not found.' });
    }

    const distribution = await syncUserAllocations(client, user);

    await client.query('COMMIT');

    return res.json({
      message: 'Payment deleted and weekly allocations re-synced.',
      carryForwardCredit: distribution.carryForwardCredit,
    });
  } catch (error) {
    await client.query('ROLLBACK');
    return next(error);
  } finally {
    client.release();
  }
});

module.exports = router;
