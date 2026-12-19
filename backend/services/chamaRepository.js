const { recalculateAllocations } = require('./distributionService');

/**
 * Fetch the active member profile (single-member MVP; extensible via auth/user_id).
 */
async function getActiveUser(client) {
  const { rows } = await client.query(
    `SELECT id, full_name, email, phone, chama_name, member_code,
            weekly_target, total_weeks, cycle_year,
            COALESCE(TO_CHAR(cycle_start_date, 'YYYY-MM-DD'), cycle_year || '-01-01') AS cycle_start_date,
            preferred_day, created_at, updated_at
     FROM users
     ORDER BY id ASC
     LIMIT 1`
  );
  return rows[0] || null;
}

/**
 * Fetch all payments for a user ordered chronologically.
 */
async function getUserPayments(client, userId) {
  const { rows } = await client.query(
    `SELECT id, user_id, payment_date, amount, payment_method,
            reference_code, start_saturday, notes, created_at, updated_at
     FROM payments
     WHERE user_id = $1
     ORDER BY payment_date ASC, created_at ASC, id ASC`,
    [userId]
  );
  return rows;
}

/**
 * Fetch payments joined with their allocated Saturday dates from weekly_allocations.
 */
async function getPaymentsWithAllocations(client, userId) {
  const { rows } = await client.query(
    `SELECT
       p.id,
       p.user_id,
       TO_CHAR(p.payment_date, 'YYYY-MM-DD') AS payment_date,
       p.amount,
       p.payment_method,
       p.reference_code,
       CASE WHEN p.start_saturday IS NOT NULL
            THEN TO_CHAR(p.start_saturday, 'YYYY-MM-DD')
            ELSE NULL END AS start_saturday,
       p.notes,
       p.created_at,
       p.updated_at,
       COALESCE(
         JSON_AGG(
           JSON_BUILD_OBJECT(
             'weekNumber', wa.week_number,
             'saturdayDate', TO_CHAR(wa.saturday_date, 'YYYY-MM-DD'),
             'allocatedAmount', wa.allocated_amount
           )
           ORDER BY wa.week_number ASC
         ) FILTER (WHERE wa.id IS NOT NULL),
         '[]'::json
       ) AS allocations
     FROM payments p
     LEFT JOIN weekly_allocations wa ON wa.payment_id = p.id
     WHERE p.user_id = $1
     GROUP BY p.id
     ORDER BY p.payment_date DESC, p.created_at DESC, p.id DESC`,
    [userId]
  );
  return rows;
}

/**
 * Re-sync weekly_allocations inside an active database transaction.
 * Deletes existing allocations for the user and inserts the deterministic recalculation.
 */
async function syncUserAllocations(client, user) {
  const payments = await getUserPayments(client, user.id);

  const distribution = recalculateAllocations({
    payments,
    cycleStartDate: user.cycle_start_date,
    cycleYear: user.cycle_year,
    weeklyTarget: user.weekly_target,
    totalWeeks: user.total_weeks,
  });

  await client.query('DELETE FROM weekly_allocations WHERE user_id = $1', [user.id]);

  if (distribution.allocations.length > 0) {
    const values = [];
    const placeholders = [];
    distribution.allocations.forEach((alloc, idx) => {
      const base = idx * 5;
      placeholders.push(
        `($${base + 1}, $${base + 2}, $${base + 3}, $${base + 4}, $${base + 5})`
      );
      values.push(
        user.id,
        alloc.paymentId,
        alloc.weekNumber,
        alloc.saturdayDate,
        alloc.allocatedAmount
      );
    });

    await client.query(
      `INSERT INTO weekly_allocations
         (user_id, payment_id, week_number, saturday_date, allocated_amount)
       VALUES ${placeholders.join(', ')}`,
      values
    );
  }

  return distribution;
}

module.exports = {
  getActiveUser,
  getUserPayments,
  getPaymentsWithAllocations,
  syncUserAllocations,
};
