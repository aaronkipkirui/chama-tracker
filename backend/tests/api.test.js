const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const pool = require('../db/pool');

// Build an in-memory mock of PostgreSQL pool for isolated REST API route verification
function createInMemoryDbMock() {
  const db = {
    users: [
      {
        id: 1,
        full_name: 'Wanjiku Kamau',
        email: 'wanjiku.kamau@example.co.ke',
        phone: '+254 712 345 678',
        chama_name: 'Umoja Weekly Chama',
        member_code: 'UWC-014',
        weekly_target: 200,
        total_weeks: 52,
        cycle_year: 2026,
        cycle_start_date: '2026-01-01',
        preferred_day: 'Saturday',
        created_at: new Date('2026-01-01T00:00:00Z'),
        updated_at: new Date('2026-01-01T00:00:00Z'),
      },
    ],
    payments: [],
    weekly_allocations: [],
    nextPaymentId: 1,
    txLog: [],
  };

  async function runQuery(sql, params = []) {
    const normalized = sql.replace(/\s+/g, ' ').trim();

    if (normalized === 'SELECT 1') {
      return { rows: [{ '?column?': 1 }], rowCount: 1 };
    }
    if (normalized === 'BEGIN' || normalized === 'COMMIT' || normalized === 'ROLLBACK') {
      db.txLog.push(normalized);
      return { rows: [], rowCount: 0 };
    }
    if (normalized.startsWith('SELECT id, full_name, email, phone')) {
      return { rows: db.users.slice(0, 1), rowCount: db.users.length ? 1 : 0 };
    }
    if (normalized.startsWith('UPDATE users SET full_name')) {
      const user = db.users.find((u) => u.id === params[10]);
      if (!user) return { rows: [], rowCount: 0 };
      Object.assign(user, {
        full_name: params[0],
        email: params[1],
        phone: params[2],
        chama_name: params[3],
        member_code: params[4],
        weekly_target: params[5],
        total_weeks: params[6],
        cycle_year: params[7],
        cycle_start_date: params[8],
        preferred_day: params[9],
        updated_at: new Date(),
      });
      return { rows: [user], rowCount: 1 };
    }
    if (normalized.startsWith('SELECT id, user_id, payment_date, amount')) {
      const rows = db.payments
        .filter((p) => p.user_id === params[0])
        .sort((a, b) => a.payment_date.localeCompare(b.payment_date) || a.id - b.id);
      return { rows, rowCount: rows.length };
    }
    if (normalized.startsWith('SELECT p.id, p.user_id, TO_CHAR')) {
      const rows = db.payments
        .filter((p) => p.user_id === params[0])
        .sort((a, b) => b.payment_date.localeCompare(a.payment_date) || b.id - a.id)
        .map((p) => ({
          ...p,
          allocations: db.weekly_allocations
            .filter((wa) => wa.payment_id === p.id)
            .sort((a, b) => a.week_number - b.week_number)
            .map((wa) => ({
              weekNumber: wa.week_number,
              saturdayDate: wa.saturday_date,
              allocatedAmount: wa.allocated_amount,
            })),
        }));
      return { rows, rowCount: rows.length };
    }
    if (normalized.startsWith('INSERT INTO payments')) {
      const created = {
        id: db.nextPaymentId++,
        user_id: params[0],
        payment_date: params[1],
        amount: params[2],
        payment_method: params[3],
        reference_code: params[4],
        start_saturday: params[5],
        notes: params[6],
        created_at: new Date(),
        updated_at: new Date(),
      };
      db.payments.push(created);
      return { rows: [created], rowCount: 1 };
    }
    if (normalized.startsWith('UPDATE payments SET payment_date')) {
      const payment = db.payments.find((p) => p.id === params[6] && p.user_id === params[7]);
      if (!payment) return { rows: [], rowCount: 0 };
      Object.assign(payment, {
        payment_date: params[0],
        amount: params[1],
        payment_method: params[2],
        reference_code: params[3],
        start_saturday: params[4],
        notes: params[5],
        updated_at: new Date(),
      });
      return { rows: [payment], rowCount: 1 };
    }
    if (normalized.startsWith('DELETE FROM payments WHERE id = $1')) {
      const before = db.payments.length;
      db.payments = db.payments.filter((p) => !(p.id === params[0] && p.user_id === params[1]));
      db.weekly_allocations = db.weekly_allocations.filter((wa) => wa.payment_id !== params[0]);
      return { rows: [], rowCount: before - db.payments.length };
    }
    if (normalized.startsWith('DELETE FROM weekly_allocations WHERE user_id = $1')) {
      db.weekly_allocations = db.weekly_allocations.filter((wa) => wa.user_id !== params[0]);
      return { rows: [], rowCount: 0 };
    }
    if (normalized.startsWith('INSERT INTO weekly_allocations')) {
      for (let i = 0; i < params.length; i += 5) {
        db.weekly_allocations.push({
          user_id: params[i],
          payment_id: params[i + 1],
          week_number: params[i + 2],
          saturday_date: params[i + 3],
          allocated_amount: params[i + 4],
        });
      }
      return { rows: [], rowCount: params.length / 5 };
    }
    throw new Error(`Unhandled mock SQL: ${normalized}`);
  }

  return {
    db,
    query: runQuery,
    connect: async () => ({
      query: runQuery,
      release: () => {},
    }),
  };
}

function httpJson(server, method, path, body = null) {
  return new Promise((resolve, reject) => {
    const addr = server.address();
    const data = body ? JSON.stringify(body) : null;
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port: addr.port,
        path,
        method,
        headers: {
          ...(data ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {}),
        },
      },
      (res) => {
        let raw = '';
        res.on('data', (chunk) => {
          raw += chunk;
        });
        res.on('end', () => {
          let parsed = raw;
          if ((res.headers['content-type'] || '').includes('application/json')) {
            parsed = JSON.parse(raw);
          }
          resolve({ status: res.statusCode, headers: res.headers, body: parsed });
        });
      }
    );
    req.on('error', reject);
    if (data) req.write(data);
    req.end();
  });
}

test('REST API endpoints handle CRUD, transactions, CSV export, and profile updates', async () => {
  const mock = createInMemoryDbMock();
  const originalQuery = pool.query.bind(pool);
  const originalConnect = pool.connect.bind(pool);
  pool.query = mock.query;
  pool.connect = mock.connect;

  const app = require('../server');
  const server = app.listen(0);

  try {
    // 1. Health check
    const health = await httpJson(server, 'GET', '/api/health');
    assert.equal(health.status, 200);
    assert.equal(health.body.status, 'ok');

    // 2. Reject invalid payment amount
    const badPayment = await httpJson(server, 'POST', '/api/payments', {
      payment_date: '2026-01-03',
      amount: -200,
      payment_method: 'M-Pesa',
    });
    assert.equal(badPayment.status, 400);

    // 3. Create Ksh 1,000 payment -> 5 sequential Saturdays
    const createRes = await httpJson(server, 'POST', '/api/payments', {
      payment_date: '2026-01-03',
      amount: 1000,
      payment_method: 'M-Pesa',
      reference_code: 'SGH89K2L1P',
      notes: 'January deposit',
    });
    assert.equal(createRes.status, 201);
    assert.equal(createRes.body.payment.weeksCovered, 5);
    assert.equal(mock.db.weekly_allocations.length, 5);
    assert.deepEqual(mock.db.txLog.slice(-2), ['BEGIN', 'COMMIT']);

    // 4. Update payment to Ksh 600 -> re-syncs to 3 Saturdays
    const updateRes = await httpJson(server, 'PUT', '/api/payments/1', {
      payment_date: '2026-01-03',
      amount: 600,
      payment_method: 'M-Pesa',
      reference_code: 'SGH89K2L1P',
    });
    assert.equal(updateRes.status, 200);
    assert.equal(updateRes.body.payment.weeksCovered, 3);
    assert.equal(mock.db.weekly_allocations.length, 3);

    // 5. Dashboard summary reflects Ksh 600 / 3 weeks
    const dashRes = await httpJson(server, 'GET', '/api/dashboard');
    assert.equal(dashRes.status, 200);
    assert.equal(dashRes.body.kpis.totalSaved, 600);
    assert.equal(dashRes.body.kpis.weeksPaid, 3);
    assert.equal(dashRes.body.schedule.length, 52);

    // 6. Export CSV
    const csvRes = await httpJson(server, 'GET', '/api/payments/export');
    assert.equal(csvRes.status, 200);
    assert.match(csvRes.headers['content-type'], /text\/csv/);
    assert.match(csvRes.body, /SGH89K2L1P/);
    assert.match(csvRes.body, /2026-01-03; 2026-01-10; 2026-01-17/);

    // 7. Update Profile with custom cross-year cycle start date
    const profRes = await httpJson(server, 'PUT', '/api/profile', {
      full_name: 'Wanjiku Kamau',
      email: 'wanjiku@chama.co.ke',
      phone: '+254 712 345 678',
      chama_name: 'Amani Chama',
      member_code: 'AMC-007',
      weekly_target: 200,
      total_weeks: 52,
      cycle_start_date: '2026-11-01',
      preferred_day: 'Wednesday',
    });
    assert.equal(profRes.status, 200);
    assert.equal(profRes.body.profile.chama_name, 'Amani Chama');
    assert.equal(profRes.body.profile.cycle_start_date, '2026-11-01');
    assert.equal(profRes.body.profile.preferred_day, 'Saturday');

    // 8. Delete payment -> allocations cleared
    const delRes = await httpJson(server, 'DELETE', '/api/payments/1');
    assert.equal(delRes.status, 200);
    assert.equal(mock.db.payments.length, 0);
    assert.equal(mock.db.weekly_allocations.length, 0);
  } finally {
    server.close();
    pool.query = originalQuery;
    pool.connect = originalConnect;
  }
});
