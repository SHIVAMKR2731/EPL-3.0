const API_BASE = window.location.protocol === 'file:'
  ? 'http://localhost:5000'
  : window.location.origin;

function parseJwtPayload(token) {
  try {
    const parts = String(token || '').split('.');
    if (parts.length !== 3) return null;
    const base64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const padded = base64 + '='.repeat((4 - (base64.length % 4)) % 4);
    return JSON.parse(atob(padded));
  } catch (_) {
    return null;
  }
}

function isTokenExpired(token, bufferSeconds = 60) {
  const payload = parseJwtPayload(token);
  if (!payload) return true;
  if (typeof payload.exp !== 'number') return false;
  return payload.exp * 1000 <= Date.now() + bufferSeconds * 1000;
}

function clearAdminSession() {
  localStorage.removeItem('epl3_admin_token');
  localStorage.removeItem('epl3_admin_user');
}

function isProtectedAdminPage() {
  const path = window.location.pathname;
  return path.includes('/admin/') && !path.endsWith('/admin/login.html');
}

async function apiRequest(endpoint, method = 'GET', data = null, isFormData = false) {
  const headers = {};
  const token = localStorage.getItem('epl3_admin_token');

  if (token) {
    if (isTokenExpired(token)) {
      clearAdminSession();
      if (isProtectedAdminPage()) {
        window.location.href = '/admin/login.html?expired=1';
        throw new Error('Session expired. Please log in again.');
      }
    } else {
      headers['Authorization'] = `Bearer ${token}`;
    }
  }

  if (data && !isFormData) {
    headers['Content-Type'] = 'application/json';
  }

  const options = {
    method,
    headers
  };

  if (data) {
    options.body = isFormData ? data : JSON.stringify(data);
  }

  try {
    const response = await fetch(`${API_BASE}${endpoint}`, options);
    const rawBody = await response.text();
    let result = {};
    if (rawBody) {
      try {
        result = JSON.parse(rawBody);
      } catch (_) {
        throw new Error(`Server returned an unexpected response (${response.status})`);
      }
    }

    if (!response.ok) {
      if ((response.status === 401 || response.status === 403) && !endpoint.startsWith('/api/auth/login')) {
        clearAdminSession();
        if (isProtectedAdminPage()) {
          setTimeout(() => {
            window.location.href = '/admin/login.html?expired=1';
          }, 800);
        }
      }
      throw new Error(result.message || `API Request failed (${response.status})`);
    }
    
    return result;
  } catch (err) {
    console.error(`API Error [${endpoint}]:`, err);
    showToast(err.message || 'Network request failed', 'error');
    throw err;
  }
}

// Global Toast Notification Helper
function showToast(message, type = 'info') {
  let container = document.getElementById('toast-container');
  if (!container) {
    container = document.createElement('div');
    container.id = 'toast-container';
    document.body.appendChild(container);
  }

  const toast = document.createElement('div');
  toast.className = `toast ${type}`;
  toast.innerHTML = `
    <span>${message}</span>
    <button onclick="this.parentElement.remove()" style="background:none;border:none;color:#fff;cursor:pointer;font-size:1.1rem;margin-left:10px;">&times;</button>
  `;

  container.appendChild(toast);
  setTimeout(() => {
    toast.remove();
  }, 4000);
}

// Fallback handler for player images (tries Google Drive thumbnail before default avatar)
function handlePlayerImgError(img) {
  if (!img) return;
  const src = img.getAttribute('src') || '';
  const lh3Match = src.match(/lh3\.googleusercontent\.com\/d\/([a-zA-Z0-9_-]+)/);
  if (lh3Match && !img.dataset.triedDriveThumb) {
    img.dataset.triedDriveThumb = '1';
    img.src = `https://drive.google.com/thumbnail?id=${lh3Match[1]}&sz=w800`;
    return;
  }
  img.onerror = null;
  img.src = '/uploads/players/default.png';
}
