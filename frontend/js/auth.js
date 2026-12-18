/* ADMIN AUTHENTICATION UTILITY */

function getAdminToken() {
  return localStorage.getItem('epl3_admin_token');
}

function getAdminUser() {
  const user = localStorage.getItem('epl3_admin_user');
  return user ? JSON.parse(user) : null;
}

function checkAdminAuth() {
  const token = getAdminToken();
  if (!token || isTokenExpired(token)) {
    clearAdminSession();
    window.location.href = '/admin/login.html?expired=1';
    return false;
  }
  return true;
}

async function refreshAdminTokenIfNeeded() {
  const token = getAdminToken();
  if (!token || isTokenExpired(token)) return;

  const payload = parseJwtPayload(token);
  if (!payload || typeof payload.exp !== 'number') return;

  // Refresh silently when less than 7 days remain or past half lifetime
  const nowMs = Date.now();
  const expMs = payload.exp * 1000;
  const sevenDaysMs = 7 * 24 * 60 * 60 * 1000;
  const iatMs = typeof payload.iat === 'number' ? payload.iat * 1000 : null;
  const pastHalfLife = iatMs !== null && (nowMs - iatMs) > (expMs - iatMs) / 2;

  if ((expMs - nowMs) > sevenDaysMs && !pastHalfLife) return;

  try {
    const response = await fetch(`${API_BASE}/api/auth/refresh`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` }
    });
    if (response.status === 401 || response.status === 403) {
      clearAdminSession();
      window.location.href = '/admin/login.html?expired=1';
      return;
    }
    if (!response.ok) return;
    const res = await response.json();
    if (res.success && res.token) {
      localStorage.setItem('epl3_admin_token', res.token);
      if (res.admin) {
        localStorage.setItem('epl3_admin_user', JSON.stringify(res.admin));
      }
    }
  } catch (_) {
    // Silent background refresh failure should not disrupt active UI
  }
}

function logoutAdmin() {
  clearAdminSession();
  showToast('Logged out successfully', 'info');
  setTimeout(() => {
    window.location.href = '/admin/login.html';
  }, 500);
}
