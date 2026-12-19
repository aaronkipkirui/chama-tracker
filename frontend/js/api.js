const API_BASE =
  window.location.port && window.location.port !== '5000'
    ? 'http://localhost:5000/api'
    : window.location.protocol === 'file:'
      ? 'http://localhost:5000/api'
      : '/api';

async function requestJson(path, options = {}) {
  const response = await fetch(`${API_BASE}${path}`, {
    headers: {
      'Content-Type': 'application/json',
      ...(options.headers || {}),
    },
    ...options,
  });

  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(payload.error || `Request failed (${response.status})`);
  }
  return payload;
}

const ChamaApi = {
  getDashboard() {
    return requestJson('/dashboard');
  },

  getProfile() {
    return requestJson('/profile');
  },

  updateProfile(data) {
    return requestJson('/profile', {
      method: 'PUT',
      body: JSON.stringify(data),
    });
  },

  getPayments() {
    return requestJson('/payments');
  },

  createPayment(data) {
    return requestJson('/payments', {
      method: 'POST',
      body: JSON.stringify(data),
    });
  },

  updatePayment(id, data) {
    return requestJson(`/payments/${id}`, {
      method: 'PUT',
      body: JSON.stringify(data),
    });
  },

  deletePayment(id) {
    return requestJson(`/payments/${id}`, {
      method: 'DELETE',
    });
  },

  getExportCsvUrl() {
    return `${API_BASE}/payments/export`;
  },
};

window.ChamaApi = ChamaApi;
