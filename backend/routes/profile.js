const express = require('express');
const pool = require('../db/pool');
const { getActiveUser, syncUserAllocations } = require('../services/chamaRepository');
const { parseIsoDate, formatIsoDate } = require('../services/distributionService');

const router = express.Router();

/**
 * GET /api/profile
 * Fetch user profile and cycle settings.
 */
router.get('/', async (req, res, next) => {
  try {
    const user = await getActiveUser(pool);
    if (!user) {
      return res.status(404).json({
        error: 'No member profile found. Run database seed script first.',
      });
    }
    return res.json({ profile: user });
  } catch (error) {
    return next(error);
  }
});

/**
 * PUT /api/profile
 * Update user profile and cycle settings; re-sync allocations if cycle rules changed.
 */
router.put('/', async (req, res, next) => {
  const {
    full_name,
    email,
    phone,
    chama_name,
    member_code,
    weekly_target,
    total_weeks,
    cycle_year,
    cycle_start_date,
  } = req.body;

  if (!full_name || !String(full_name).trim()) {
    return res.status(400).json({ error: 'Full name is required.' });
  }
  if (!email || !String(email).trim()) {
    return res.status(400).json({ error: 'Email is required.' });
  }
  if (!phone || !String(phone).trim()) {
    return res.status(400).json({ error: 'Phone number is required.' });
  }

  const parsedTarget = Number(weekly_target ?? 200);
  const parsedWeeks = Number(total_weeks ?? 52);

  if (!Number.isInteger(parsedTarget) || parsedTarget <= 0) {
    return res.status(400).json({ error: 'Weekly target must be a positive integer.' });
  }
  if (!Number.isInteger(parsedWeeks) || parsedWeeks < 1 || parsedWeeks > 53) {
    return res.status(400).json({ error: 'Total weeks must be between 1 and 53.' });
  }

  let normalizedStartDate;
  let parsedYear;
  if (cycle_start_date) {
    try {
      normalizedStartDate = formatIsoDate(parseIsoDate(cycle_start_date));
      parsedYear = Number(normalizedStartDate.slice(0, 4));
    } catch {
      return res.status(400).json({ error: 'Cycle start date must be a valid YYYY-MM-DD date.' });
    }
  } else {
    parsedYear = Number(cycle_year ?? new Date().getFullYear());
    if (!Number.isInteger(parsedYear) || parsedYear < 2000 || parsedYear > 2100) {
      return res.status(400).json({ error: 'Cycle year must be a valid 4-digit year.' });
    }
    normalizedStartDate = `${parsedYear}-01-01`;
  }

  // Distribution is strictly Saturday regardless of weekday payment dates
  const normalizedDay = 'Saturday';

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const currentUser = await getActiveUser(client);
    if (!currentUser) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'No member profile found.' });
    }

    const { rows } = await client.query(
      `UPDATE users
       SET full_name = $1,
           email = $2,
           phone = $3,
           chama_name = $4,
           member_code = $5,
           weekly_target = $6,
           total_weeks = $7,
           cycle_year = $8,
           cycle_start_date = $9,
           preferred_day = $10,
           updated_at = NOW()
       WHERE id = $11
       RETURNING id, full_name, email, phone, chama_name, member_code,
                 weekly_target, total_weeks, cycle_year,
                 TO_CHAR(cycle_start_date, 'YYYY-MM-DD') AS cycle_start_date,
                 preferred_day, created_at, updated_at`,
      [
        String(full_name).trim(),
        String(email).trim(),
        String(phone).trim(),
        String(chama_name || 'Umoja Weekly Chama').trim(),
        String(member_code || 'UWC-001').trim(),
        parsedTarget,
        parsedWeeks,
        parsedYear,
        normalizedStartDate,
        normalizedDay,
        currentUser.id,
      ]
    );

    const updatedUser = rows[0];
    await syncUserAllocations(client, updatedUser);

    await client.query('COMMIT');
    return res.json({
      message: 'Profile and cycle settings updated.',
      profile: updatedUser,
    });
  } catch (error) {
    await client.query('ROLLBACK');
    return next(error);
  } finally {
    client.release();
  }
});

module.exports = router;
