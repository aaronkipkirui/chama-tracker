-- Kenyan Chama Savings Tracker - PostgreSQL Schema

CREATE TABLE IF NOT EXISTS users (
  id SERIAL PRIMARY KEY,
  full_name VARCHAR(120) NOT NULL,
  email VARCHAR(160) NOT NULL UNIQUE,
  phone VARCHAR(30) NOT NULL,
  chama_name VARCHAR(160) NOT NULL DEFAULT 'Umoja Weekly Chama',
  member_code VARCHAR(40) NOT NULL DEFAULT 'UWC-001',
  weekly_target INTEGER NOT NULL DEFAULT 200 CHECK (weekly_target > 0),
  total_weeks INTEGER NOT NULL DEFAULT 52 CHECK (total_weeks >= 1 AND total_weeks <= 53),
  cycle_year INTEGER NOT NULL DEFAULT EXTRACT(YEAR FROM CURRENT_DATE)::INTEGER,
  cycle_start_date DATE NOT NULL DEFAULT MAKE_DATE(EXTRACT(YEAR FROM CURRENT_DATE)::INTEGER, 1, 1),
  preferred_day VARCHAR(20) NOT NULL DEFAULT 'Saturday',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE users
  ADD COLUMN IF NOT EXISTS cycle_start_date DATE;

UPDATE users
SET cycle_start_date = MAKE_DATE(cycle_year, 1, 1)
WHERE cycle_start_date IS NULL;

ALTER TABLE users
  ALTER COLUMN cycle_start_date SET NOT NULL;

CREATE TABLE IF NOT EXISTS payments (
  id SERIAL PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  payment_date DATE NOT NULL,
  amount INTEGER NOT NULL CHECK (amount > 0),
  payment_method VARCHAR(40) NOT NULL DEFAULT 'M-Pesa',
  reference_code VARCHAR(80),
  start_saturday DATE,
  notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS weekly_allocations (
  id SERIAL PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  payment_id INTEGER NOT NULL REFERENCES payments(id) ON DELETE CASCADE,
  week_number INTEGER NOT NULL CHECK (week_number >= 1 AND week_number <= 53),
  saturday_date DATE NOT NULL,
  allocated_amount INTEGER NOT NULL CHECK (allocated_amount > 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (user_id, saturday_date)
);

CREATE INDEX IF NOT EXISTS idx_payments_user_date
  ON payments(user_id, payment_date ASC, id ASC);

CREATE INDEX IF NOT EXISTS idx_weekly_allocations_user_week
  ON weekly_allocations(user_id, week_number ASC);

CREATE INDEX IF NOT EXISTS idx_weekly_allocations_payment
  ON weekly_allocations(payment_id);
