const path = require('path');

/**
 * Extracts a Google Drive file ID from common Drive share/open/view/thumbnail URLs.
 */
function extractGoogleDriveFileId(url) {
  if (!url) return null;
  const trimmed = String(url).trim();
  if (!trimmed.includes('drive.google.com') && !trimmed.includes('docs.google.com') && !trimmed.includes('lh3.googleusercontent.com')) {
    return null;
  }

  const idParamMatch = trimmed.match(/[?&]id=([a-zA-Z0-9_-]+)/);
  if (idParamMatch && idParamMatch[1]) return idParamMatch[1];

  const pathMatch = trimmed.match(/\/d\/([a-zA-Z0-9_-]+)/);
  if (pathMatch && pathMatch[1]) return pathMatch[1];

  return null;
}

/**
 * Normalizes a player image reference (Google Drive URL, HTTP URL, or upload path).
 */
function normalizeImageUrl(rawValue, defaultPath = '/uploads/players/default.png') {
  if (!rawValue) return defaultPath;
  const trimmed = String(rawValue).trim();
  if (!trimmed) return defaultPath;

  const driveId = extractGoogleDriveFileId(trimmed);
  if (driveId) {
    return `https://lh3.googleusercontent.com/d/${driveId}`;
  }

  if (trimmed.startsWith('http://') || trimmed.startsWith('https://')) {
    return trimmed;
  }

  if (trimmed.startsWith('/uploads/')) {
    return trimmed;
  }

  if (trimmed.includes('.')) {
    return `/uploads/players/${path.basename(trimmed)}`;
  }

  return defaultPath;
}

module.exports = {
  extractGoogleDriveFileId,
  normalizeImageUrl
};
