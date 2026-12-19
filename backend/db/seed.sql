-- Kenyan Chama Savings Tracker - Seed Data
-- Inserts a default member profile and sample 2026 contributions if empty.

INSERT INTO users (
  id,
  full_name,
  email,
  phone,
  chama_name,
  member_code,
  weekly_target,
  total_weeks,
  cycle_year,
  cycle_start_date,
  preferred_day
)
VALUES (
  1,
  'Wanjiku Kamau',
  'wanjiku.kamau@example.co.ke',
  '+254 712 345 678',
  'Umoja Weekly Chama',
  'UWC-014',
  200,
  52,
  2026,
  DATE '2026-01-01',
  'Saturday'
)
ON CONFLICT (id) DO NOTHING;

-- Keep sequence aligned with seeded primary key
SELECT setval(pg_get_serial_sequence('users', 'id'), COALESCE((SELECT MAX(id) FROM users), 1), true);

-- Seed realistic Kenyan chama sample payments only when no payments exist yet
DO $$
DECLARE
  p1_id INTEGER;
  p2_id INTEGER;
  p3_id INTEGER;
  p4_id INTEGER;
  first_sat DATE := DATE '2026-01-03';
BEGIN
  IF NOT EXISTS (SELECT 1 FROM payments WHERE user_id = 1) THEN
    INSERT INTO payments (user_id, payment_date, amount, payment_method, reference_code, notes)
    VALUES (1, DATE '2026-01-03', 1000, 'M-Pesa', 'SGH89K2L1P', 'January opening lump-sum deposit')
    RETURNING id INTO p1_id;

    INSERT INTO payments (user_id, payment_date, amount, payment_method, reference_code, notes)
    VALUES (1, DATE '2026-02-07', 800, 'M-Pesa', 'TKL42M9Q7R', 'February 4-week contribution')
    RETURNING id INTO p2_id;

    INSERT INTO payments (user_id, payment_date, amount, payment_method, reference_code, notes)
    VALUES (1, DATE '2026-03-14', 600, 'Cash', 'CASH-MAR14', 'Paid to group treasurer at monthly chama')
    RETURNING id INTO p3_id;

    INSERT INTO payments (user_id, payment_date, amount, payment_method, reference_code, notes)
    VALUES (1, DATE '2026-04-11', 1000, 'Bank', 'BNK-782190', 'April standing transfer')
    RETURNING id INTO p4_id;

    -- Weeks 1..5 -> Payment 1
    INSERT INTO weekly_allocations (user_id, payment_id, week_number, saturday_date, allocated_amount)
    SELECT 1, p1_id, w, first_sat + ((w - 1) * 7), 200
    FROM generate_series(1, 5) AS w;

    -- Weeks 6..9 -> Payment 2
    INSERT INTO weekly_allocations (user_id, payment_id, week_number, saturday_date, allocated_amount)
    SELECT 1, p2_id, w, first_sat + ((w - 1) * 7), 200
    FROM generate_series(6, 9) AS w;

    -- Weeks 10..12 -> Payment 3
    INSERT INTO weekly_allocations (user_id, payment_id, week_number, saturday_date, allocated_amount)
    SELECT 1, p3_id, w, first_sat + ((w - 1) * 7), 200
    FROM generate_series(10, 12) AS w;

    -- Weeks 13..17 -> Payment 4
    INSERT INTO weekly_allocations (user_id, payment_id, week_number, saturday_date, allocated_amount)
    SELECT 1, p4_id, w, first_sat + ((w - 1) * 7), 200
    FROM generate_series(13, 17) AS w;
  END IF;
END $$;
