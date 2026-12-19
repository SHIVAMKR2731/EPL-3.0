const db = require('../config/db');
const { logAudit } = require('../utils/auditLogger');

const BACKUP_TABLES = [
  { name: 'tournament_settings', columns: ['key_name', 'value_data'] },
  { name: 'teams', columns: ['id', 'name', 'logo', 'captain_name', 'owner_name', 'initial_budget', 'remaining_budget', 'created_at'] },
  { name: 'players', columns: ['id', 'name', 'contact_number', 'batch', 'branch', 'position', 'base_price', 'status', 'team_id', 'final_price', 'image', 'created_at'] },
  { name: 'player_statistics', columns: ['id', 'player_id', 'matches_played', 'goals', 'assists', 'yellow_cards', 'red_cards', 'minutes_played'] },
  { name: 'points_table', columns: ['id', 'team_id', 'played', 'won', 'drawn', 'lost', 'goals_for', 'goals_against', 'goal_difference', 'points'] },
  { name: 'auctions', columns: ['id', 'current_player_id', 'status', 'current_bid', 'current_team_id', 'timer_seconds', 'updated_at'] },
  { name: 'auction_bids', columns: ['id', 'player_id', 'team_id', 'bid_amount', 'created_at'] },
  { name: 'matches', columns: ['id', 'match_number', 'match_name', 'date', 'time', 'venue', 'team_a_id', 'team_b_id', 'team_a_score', 'team_b_score', 'status', 'half', 'current_minute', 'timer_started_at', 'timer_accumulated_seconds', 'created_at'] },
  { name: 'match_lineups', columns: ['id', 'match_id', 'team_id', 'player_id', 'lineup_role', 'slot_order', 'jersey_number', 'created_at'] },
  { name: 'match_events', columns: ['id', 'match_id', 'team_id', 'player_id', 'assist_player_id', 'event_type', 'minute', 'details', 'created_at'] }
];

async function getSettings(req, res) {
  try {
    const settings = await db.query('SELECT * FROM tournament_settings');
    const settingsMap = {};
    settings.forEach(s => {
      settingsMap[s.key_name] = s.value_data;
    });

    res.json({ success: true, settings: settingsMap });
  } catch (err) {
    res.status(500).json({ success: false, message: 'Failed to fetch settings' });
  }
}

async function updateSettings(req, res) {
  try {
    const settingsObj = req.body; // Key-value map

    for (const [key, val] of Object.entries(settingsObj)) {
      const existing = await db.get('SELECT key_name FROM tournament_settings WHERE key_name = ?', [key]);
      if (existing) {
        await db.execute('UPDATE tournament_settings SET value_data = ? WHERE key_name = ?', [String(val), key]);
      } else {
        await db.execute('INSERT INTO tournament_settings (key_name, value_data) VALUES (?, ?)', [key, String(val)]);
      }
    }

    const adminUsername = (req.admin && req.admin.username) ? req.admin.username : 'admin';
    await logAudit(adminUsername, 'UPDATE_SETTINGS', 'Updated tournament settings');

    res.json({ success: true, message: 'Settings updated successfully' });
  } catch (err) {
    console.error('Error updating settings:', err);
    res.status(500).json({ success: false, message: 'Failed to update settings' });
  }
}

async function getDbStatus(req, res) {
  try {
    const info = db.getDbInfo();
    const counts = {};
    for (const t of BACKUP_TABLES) {
      const row = await db.get(`SELECT COUNT(*) as cnt FROM ${t.name}`);
      counts[t.name] = row ? row.cnt : 0;
    }
    res.json({ success: true, database: info, counts });
  } catch (err) {
    console.error('Error fetching DB status:', err);
    res.status(500).json({ success: false, message: 'Failed to fetch database status' });
  }
}

async function exportBackup(req, res) {
  try {
    const tables = {};
    for (const t of BACKUP_TABLES) {
      tables[t.name] = await db.query(`SELECT * FROM ${t.name}`);
    }

    const payload = {
      version: '3.0',
      exported_at: new Date().toISOString(),
      driver: db.getDriver(),
      tables
    };

    const adminUsername = (req.admin && req.admin.username) ? req.admin.username : 'admin';
    await logAudit(adminUsername, 'EXPORT_BACKUP', 'Exported full database JSON backup');

    res.setHeader('Content-Type', 'application/json');
    res.setHeader('Content-Disposition', `attachment; filename="epl3-backup-${new Date().toISOString().slice(0, 10)}.json"`);
    res.json(payload);
  } catch (err) {
    console.error('Error exporting backup:', err);
    res.status(500).json({ success: false, message: 'Failed to export database backup' });
  }
}

async function importBackup(req, res) {
  try {
    const { tables } = req.body || {};
    if (!tables || typeof tables !== 'object') {
      return res.status(400).json({ success: false, message: 'Invalid backup file: missing tables object' });
    }

    // Clear existing data in reverse FK order (keeps admins intact)
    for (let i = BACKUP_TABLES.length - 1; i >= 0; i--) {
      await db.execute(`DELETE FROM ${BACKUP_TABLES[i].name}`);
    }

    const restoredCounts = {};
    for (const t of BACKUP_TABLES) {
      const rows = Array.isArray(tables[t.name]) ? tables[t.name] : [];
      restoredCounts[t.name] = 0;

      for (const row of rows) {
        const cols = t.columns.filter(c => row[c] !== undefined);
        if (cols.length === 0) continue;
        const placeholders = cols.map(() => '?').join(', ');
        const values = cols.map(c => row[c]);
        await db.execute(
          `INSERT INTO ${t.name} (${cols.join(', ')}) VALUES (${placeholders})`,
          values
        );
        restoredCounts[t.name]++;
      }
    }

    const adminUsername = (req.admin && req.admin.username) ? req.admin.username : 'admin';
    await logAudit(adminUsername, 'IMPORT_BACKUP', `Restored backup (${restoredCounts.teams || 0} teams, ${restoredCounts.players || 0} players, ${restoredCounts.matches || 0} matches)`);

    res.json({
      success: true,
      message: `Backup restored! Teams: ${restoredCounts.teams || 0}, Players: ${restoredCounts.players || 0}, Matches: ${restoredCounts.matches || 0}`,
      counts: restoredCounts
    });
  } catch (err) {
    console.error('Error importing backup:', err);
    res.status(500).json({ success: false, message: 'Failed to restore backup: ' + err.message });
  }
}

module.exports = {
  getSettings,
  updateSettings,
  getDbStatus,
  exportBackup,
  importBackup
};
