const mysql = require('mysql2/promise');
const { Pool: PgPool, types: pgTypes } = require('pg');
const sqlite3 = require('sqlite3').verbose();
const fs = require('fs');
const path = require('path');
const bcrypt = require('bcryptjs');

// Parse PostgreSQL INT8 / BIGINT (e.g. COUNT(*), timer_started_at) as JS numbers
pgTypes.setTypeParser(20, (val) => (val === null ? null : parseInt(val, 10)));

let dbDriver = null; // 'postgres', 'mysql', or 'sqlite'
let pool = null;
let pgPool = null;
let sqliteDb = null;
let activeSqlitePath = null;

function isPostgresUrl(url) {
  return typeof url === 'string' && /^postgres(ql)?:\/\//i.test(url.trim());
}

function buildPostgresConfig() {
  const useSsl = process.env.DATABASE_SSL !== 'false';
  const cfg = {
    connectionString: process.env.DATABASE_URL,
    max: 10,
    idleTimeoutMillis: 30000
  };
  if (useSsl && !/localhost|127\.0\.0\.1/.test(String(process.env.DATABASE_URL || ''))) {
    cfg.ssl = { rejectUnauthorized: process.env.DATABASE_SSL_REJECT_UNAUTHORIZED === 'true' };
  }
  return cfg;
}

function convertPlaceholdersToPg(sql) {
  let index = 0;
  let inSingleQuote = false;
  let out = '';
  for (let i = 0; i < sql.length; i++) {
    const ch = sql[i];
    if (ch === "'") {
      if (inSingleQuote && sql[i + 1] === "'") {
        out += "''";
        i++;
        continue;
      }
      inSingleQuote = !inSingleQuote;
      out += ch;
    } else if (ch === '?' && !inSingleQuote) {
      index++;
      out += '$' + index;
    } else {
      out += ch;
    }
  }
  return out;
}

function addReturningIdIfNeeded(sql) {
  const trimmed = sql.trim().replace(/;$/, '');
  if (!/^INSERT\s+/i.test(trimmed)) return trimmed;
  if (/\bRETURNING\b/i.test(trimmed)) return trimmed;
  if (/^INSERT\s+INTO\s+tournament_settings\b/i.test(trimmed)) return trimmed;
  return `${trimmed} RETURNING id`;
}

function buildMySqlConfig() {
  const useSsl = process.env.DATABASE_SSL === 'true' || process.env.DATABASE_SSL === '1';
  const sslConfig = useSsl ? { rejectUnauthorized: process.env.DATABASE_SSL_REJECT_UNAUTHORIZED === 'true' } : undefined;

  if (process.env.DATABASE_URL) {
    const parsed = new URL(process.env.DATABASE_URL);
    const cfg = {
      host: parsed.hostname,
      port: parsed.port ? parseInt(parsed.port, 10) : 3306,
      user: decodeURIComponent(parsed.username || ''),
      password: decodeURIComponent(parsed.password || ''),
      database: parsed.pathname.replace(/^\//, ''),
      waitForConnections: true,
      connectionLimit: 10,
      queueLimit: 0,
      multipleStatements: true
    };
    const sslMode = parsed.searchParams.get('ssl-mode') || parsed.searchParams.get('ssl');
    if (sslConfig || (sslMode && sslMode.toUpperCase() !== 'DISABLED' && sslMode !== 'false')) {
      cfg.ssl = sslConfig || { rejectUnauthorized: false };
    }
    return cfg;
  }

  const cfg = {
    host: process.env.DATABASE_HOST || 'localhost',
    port: process.env.DATABASE_PORT ? parseInt(process.env.DATABASE_PORT, 10) : 3306,
    user: process.env.DATABASE_USER || 'root',
    password: process.env.DATABASE_PASSWORD || '',
    database: process.env.DATABASE_NAME || 'epl3_db',
    waitForConnections: true,
    connectionLimit: 10,
    queueLimit: 0,
    multipleStatements: true
  };
  if (sslConfig) cfg.ssl = sslConfig;
  return cfg;
}

async function initDatabase() {
  const rawDbUrl = process.env.DATABASE_URL || '';
  let dbType = (process.env.DATABASE_TYPE || '').toLowerCase();
  if (!dbType) {
    if (isPostgresUrl(rawDbUrl)) dbType = 'postgres';
    else if (rawDbUrl) dbType = 'mysql';
    else dbType = 'auto';
  }
  if (dbType === 'postgresql') dbType = 'postgres';

  if (dbType === 'postgres' || (dbType === 'auto' && isPostgresUrl(rawDbUrl))) {
    try {
      pgPool = new PgPool(buildPostgresConfig());
      const client = await pgPool.connect();
      client.release();
      dbDriver = 'postgres';
      console.log('✅ Connected to persistent PostgreSQL (Supabase) Database successfully.');
      await setupTables();
      return;
    } catch (err) {
      if (dbType === 'postgres') {
        console.error('❌ Failed to connect to PostgreSQL:', err.message);
        throw err;
      }
      console.log('⚠️ PostgreSQL connection failed. Falling back to next available driver.');
    }
  }

  if (dbType === 'mysql' || dbType === 'auto') {
    try {
      pool = mysql.createPool(buildMySqlConfig());
      // Test connection
      const conn = await pool.getConnection();
      conn.release();
      dbDriver = 'mysql';
      console.log('✅ Connected to persistent MySQL Database successfully.');
      await setupTables();
      return;
    } catch (err) {
      if (dbType === 'mysql') {
        console.error('❌ Failed to connect to MySQL:', err.message);
        throw err;
      }
      console.log('⚠️ MySQL connection failed. Falling back to embedded SQLite driver for zero-config demo.');
    }
  }

  // SQLite Fallback setup (set SQLITE_PATH to a persistent disk mount on Render)
  dbDriver = 'sqlite';
  const defaultDbPath = path.join(__dirname, '../../database/epl3.sqlite');
  const dbPath = process.env.SQLITE_PATH ? path.resolve(process.env.SQLITE_PATH) : defaultDbPath;
  activeSqlitePath = dbPath;
  const dbDir = path.dirname(dbPath);
  if (!fs.existsSync(dbDir)) {
    fs.mkdirSync(dbDir, { recursive: true });
  }

  sqliteDb = new sqlite3.Database(dbPath, (err) => {
    if (err) {
      console.error('❌ SQLite Connection Error:', err.message);
    } else {
      console.log(`✅ SQLite Database connected at ${dbPath}`);
    }
  });

  // Helper method for sqlite async run
  sqliteDb.runAsync = function(sql, params = []) {
    return new Promise((resolve, reject) => {
      this.run(sql, params, function(err) {
        if (err) reject(err);
        else resolve({ insertId: this.lastID, affectedRows: this.changes });
      });
    });
  };

  sqliteDb.allAsync = function(sql, params = []) {
    return new Promise((resolve, reject) => {
      this.all(sql, params, (err, rows) => {
        if (err) reject(err);
        else resolve(rows);
      });
    });
  };

  sqliteDb.getAsync = function(sql, params = []) {
    return new Promise((resolve, reject) => {
      this.get(sql, params, (err, row) => {
        if (err) reject(err);
        else resolve(row);
      });
    });
  };

  await setupTables();
}

async function setupTables() {
  if (dbDriver === 'postgres') {
    const schemaPath = path.join(__dirname, '../../database/schema.postgres.sql');
    if (fs.existsSync(schemaPath)) {
      const schemaSql = fs.readFileSync(schemaPath, 'utf8');
      await pgPool.query(schemaSql);
    }

    const adminRes = await pgPool.query('SELECT id FROM admins WHERE username = $1', ['admin']);
    if (adminRes.rows.length === 0) {
      const hash = await bcrypt.hash('admin123', 10);
      await pgPool.query(
        'INSERT INTO admins (username, password_hash, name, role) VALUES ($1, $2, $3, $4) ON CONFLICT (username) DO NOTHING',
        ['admin', hash, 'EPL League Administrator', 'superadmin']
      );
    }

    await pgPool.query(
      "INSERT INTO auctions (id, current_player_id, status, current_bid, current_team_id, timer_seconds) VALUES (1, NULL, 'IDLE', 0, NULL, 30) ON CONFLICT (id) DO NOTHING"
    );

    const defaultSettings = [
      ['tournament_name', 'EPL 3.0 College Football League'],
      ['tournament_dates', 'August 10 - August 25, 2026'],
      ['default_base_price', '20'],
      ['default_team_budget', '2000'],
      ['win_points', '3'],
      ['draw_points', '1'],
      ['loss_points', '0'],
      ['match_duration', '90'],
      ['half_duration', '45'],
      ['venue', 'College Main Ground']
    ];
    for (const [k, v] of defaultSettings) {
      await pgPool.query(
        'INSERT INTO tournament_settings (key_name, value_data) VALUES ($1, $2) ON CONFLICT (key_name) DO NOTHING',
        [k, v]
      );
    }
    return;
  }

  if (dbDriver === 'mysql') {
    const schemaPath = path.join(__dirname, '../../database/schema.sql');
    if (fs.existsSync(schemaPath)) {
      const schemaSql = fs.readFileSync(schemaPath, 'utf8');
      await pool.query(schemaSql);
    }
    // Check if admins seeded
    const [admins] = await pool.query('SELECT * FROM admins LIMIT 1');
    if (admins.length === 0) {
      const seedPath = path.join(__dirname, '../../database/seed.sql');
      if (fs.existsSync(seedPath)) {
        const seedSql = fs.readFileSync(seedPath, 'utf8');
        await pool.query(seedSql);
      }
    }
    await pool.query(`
      CREATE TABLE IF NOT EXISTS match_lineups (
        id INT AUTO_INCREMENT PRIMARY KEY,
        match_id INT NOT NULL,
        team_id INT NOT NULL,
        player_id INT NOT NULL,
        lineup_role VARCHAR(20) NOT NULL DEFAULT 'STARTER',
        slot_order INT DEFAULT 1,
        jersey_number VARCHAR(10) DEFAULT '',
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        UNIQUE KEY uniq_match_player (match_id, player_id),
        FOREIGN KEY (match_id) REFERENCES matches(id) ON DELETE CASCADE,
        FOREIGN KEY (team_id) REFERENCES teams(id) ON DELETE CASCADE,
        FOREIGN KEY (player_id) REFERENCES players(id) ON DELETE CASCADE
      )
    `);
  } else if (dbDriver === 'sqlite') {
    // SQLite Tables Creation
    await sqliteDb.runAsync(`
      CREATE TABLE IF NOT EXISTS admins (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        username TEXT UNIQUE NOT NULL,
        password_hash TEXT NOT NULL,
        name TEXT NOT NULL,
        role TEXT DEFAULT 'admin',
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP
      );
    `);

    await sqliteDb.runAsync(`
      CREATE TABLE IF NOT EXISTS teams (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT UNIQUE NOT NULL,
        logo TEXT DEFAULT '/uploads/teams/default.png',
        captain_name TEXT DEFAULT '',
        owner_name TEXT DEFAULT '',
        initial_budget INTEGER DEFAULT 2000,
        remaining_budget INTEGER DEFAULT 2000,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP
      );
    `);

    await sqliteDb.runAsync(`
      CREATE TABLE IF NOT EXISTS players (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL,
        contact_number TEXT DEFAULT '',
        batch TEXT NOT NULL,
        branch TEXT NOT NULL,
        position TEXT NOT NULL,
        base_price INTEGER DEFAULT 20,
        status TEXT DEFAULT 'REGISTERED',
        team_id INTEGER NULL,
        final_price INTEGER DEFAULT 0,
        image TEXT DEFAULT '/uploads/players/default.png',
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (team_id) REFERENCES teams(id)
      );
    `);

    await sqliteDb.runAsync(`
      CREATE TABLE IF NOT EXISTS auctions (
        id INTEGER PRIMARY KEY DEFAULT 1,
        current_player_id INTEGER NULL,
        status TEXT DEFAULT 'IDLE',
        current_bid INTEGER DEFAULT 0,
        current_team_id INTEGER NULL,
        timer_seconds INTEGER DEFAULT 30,
        updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
      );
    `);

    await sqliteDb.runAsync(`
      CREATE TABLE IF NOT EXISTS auction_bids (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        player_id INTEGER NOT NULL,
        team_id INTEGER NOT NULL,
        bid_amount INTEGER NOT NULL,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP
      );
    `);

    await sqliteDb.runAsync(`
      CREATE TABLE IF NOT EXISTS matches (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        match_number INTEGER NOT NULL,
        match_name TEXT DEFAULT '',
        date TEXT NOT NULL,
        time TEXT NOT NULL,
        venue TEXT DEFAULT 'Main Stadium',
        team_a_id INTEGER NOT NULL,
        team_b_id INTEGER NOT NULL,
        team_a_score INTEGER DEFAULT 0,
        team_b_score INTEGER DEFAULT 0,
        status TEXT DEFAULT 'UPCOMING',
        half INTEGER DEFAULT 1,
        current_minute INTEGER DEFAULT 0,
        timer_started_at INTEGER DEFAULT NULL,
        timer_accumulated_seconds INTEGER DEFAULT 0,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP
      );
    `);

    await sqliteDb.runAsync(`
      CREATE TABLE IF NOT EXISTS match_events (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        match_id INTEGER NOT NULL,
        team_id INTEGER NOT NULL,
        player_id INTEGER NOT NULL,
        assist_player_id INTEGER NULL,
        event_type TEXT NOT NULL,
        minute INTEGER NOT NULL,
        details TEXT DEFAULT '',
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP
      );
    `);

    await sqliteDb.runAsync(`
      CREATE TABLE IF NOT EXISTS match_lineups (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        match_id INTEGER NOT NULL,
        team_id INTEGER NOT NULL,
        player_id INTEGER NOT NULL,
        lineup_role TEXT NOT NULL DEFAULT 'STARTER',
        slot_order INTEGER DEFAULT 1,
        jersey_number TEXT DEFAULT '',
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        UNIQUE(match_id, player_id)
      );
    `);

    await sqliteDb.runAsync(`
      CREATE TABLE IF NOT EXISTS points_table (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        team_id INTEGER UNIQUE NOT NULL,
        played INTEGER DEFAULT 0,
        won INTEGER DEFAULT 0,
        drawn INTEGER DEFAULT 0,
        lost INTEGER DEFAULT 0,
        goals_for INTEGER DEFAULT 0,
        goals_against INTEGER DEFAULT 0,
        goal_difference INTEGER DEFAULT 0,
        points INTEGER DEFAULT 0
      );
    `);

    await sqliteDb.runAsync(`
      CREATE TABLE IF NOT EXISTS player_statistics (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        player_id INTEGER UNIQUE NOT NULL,
        matches_played INTEGER DEFAULT 0,
        goals INTEGER DEFAULT 0,
        assists INTEGER DEFAULT 0,
        yellow_cards INTEGER DEFAULT 0,
        red_cards INTEGER DEFAULT 0,
        minutes_played INTEGER DEFAULT 0
      );
    `);

    await sqliteDb.runAsync(`
      CREATE TABLE IF NOT EXISTS tournament_settings (
        key_name TEXT PRIMARY KEY,
        value_data TEXT NOT NULL
      );
    `);

    await sqliteDb.runAsync(`
      CREATE TABLE IF NOT EXISTS audit_logs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        admin_username TEXT NOT NULL,
        action TEXT NOT NULL,
        details TEXT DEFAULT '',
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP
      );
    `);

    // Seed admin if empty
    const adminCheck = await sqliteDb.getAsync('SELECT * FROM admins WHERE username = ?', ['admin']);
    if (!adminCheck) {
      const hash = await bcrypt.hash('admin123', 10);
      await sqliteDb.runAsync(
        'INSERT INTO admins (username, password_hash, name, role) VALUES (?, ?, ?, ?)',
        ['admin', hash, 'EPL League Administrator', 'superadmin']
      );

      // Seed Auction
      await sqliteDb.runAsync(`INSERT OR IGNORE INTO auctions (id, current_player_id, status, current_bid, current_team_id, timer_seconds) VALUES (1, NULL, 'IDLE', 0, NULL, 30);`);

      // Seed Settings
      await sqliteDb.runAsync(`INSERT OR IGNORE INTO tournament_settings (key_name, value_data) VALUES
        ('tournament_name', 'EPL 3.0 College Football League'),
        ('tournament_dates', 'August 10 - August 25, 2026'),
        ('default_base_price', '20'),
        ('default_team_budget', '2000'),
        ('win_points', '3'),
        ('draw_points', '1'),
        ('loss_points', '0'),
        ('match_duration', '90'),
        ('half_duration', '45'),
        ('venue', 'College Main Stadium Ground');
      `);
    }

    // Ensure default base price (20) and team budget cap (2000) are updated in database
    try {
      if (dbDriver === 'sqlite') {
        await sqliteDb.runAsync(`UPDATE tournament_settings SET value_data = '20' WHERE key_name = 'default_base_price' AND value_data = '500'`);
        await sqliteDb.runAsync(`UPDATE players SET base_price = 20 WHERE base_price = 500`);
        await sqliteDb.runAsync(`UPDATE auctions SET current_bid = 20 WHERE id = 1 AND current_bid = 500 AND current_team_id IS NULL`);
        await sqliteDb.runAsync(`UPDATE tournament_settings SET value_data = '2000' WHERE key_name = 'default_team_budget' AND value_data = '10000'`);
        await sqliteDb.runAsync(`UPDATE teams SET initial_budget = 2000, remaining_budget = CASE WHEN remaining_budget = 10000 THEN 2000 ELSE remaining_budget END WHERE initial_budget = 10000`);
      } else if (dbDriver === 'mysql' && pool) {
        await pool.query(`UPDATE tournament_settings SET value_data = '20' WHERE key_name = 'default_base_price' AND value_data = '500'`);
        await pool.query(`UPDATE players SET base_price = 20 WHERE base_price = 500`);
        await pool.query(`UPDATE auctions SET current_bid = 20 WHERE id = 1 AND current_bid = 500 AND current_team_id IS NULL`);
        await pool.query(`UPDATE tournament_settings SET value_data = '2000' WHERE key_name = 'default_team_budget' AND value_data = '10000'`);
        await pool.query(`UPDATE teams SET initial_budget = 2000, remaining_budget = CASE WHEN remaining_budget = 10000 THEN 2000 ELSE remaining_budget END WHERE initial_budget = 10000`);
      }
    } catch (e) {}

    // Performance Indexes
    const indexStatements = [
      'CREATE INDEX IF NOT EXISTS idx_players_team ON players(team_id)',
      'CREATE INDEX IF NOT EXISTS idx_players_status ON players(status)',
      'CREATE INDEX IF NOT EXISTS idx_players_position ON players(position)',
      'CREATE INDEX IF NOT EXISTS idx_matches_status ON matches(status)',
      'CREATE INDEX IF NOT EXISTS idx_events_match ON match_events(match_id)',
      'CREATE INDEX IF NOT EXISTS idx_lineups_match ON match_lineups(match_id)',
      'CREATE INDEX IF NOT EXISTS idx_points_team ON points_table(team_id)',
      'CREATE INDEX IF NOT EXISTS idx_stats_player ON player_statistics(player_id)'
    ];
    for (const stmt of indexStatements) {
      try {
        await sqliteDb.runAsync(stmt);
      } catch (idxErr) {}
    }
  }
}

// Universal Query Interface
async function query(sql, params = []) {
  if (dbDriver === 'postgres') {
    const pgSql = convertPlaceholdersToPg(sql);
    const result = await pgPool.query(pgSql, params);
    return result.rows;
  } else if (dbDriver === 'mysql') {
    const [rows] = await pool.query(sql, params);
    return rows;
  } else {
    return await sqliteDb.allAsync(sql, params);
  }
}

async function get(sql, params = []) {
  if (dbDriver === 'postgres') {
    const pgSql = convertPlaceholdersToPg(sql);
    const result = await pgPool.query(pgSql, params);
    return result.rows[0] || null;
  } else if (dbDriver === 'mysql') {
    const [rows] = await pool.query(sql, params);
    return rows[0] || null;
  } else {
    return await sqliteDb.getAsync(sql, params);
  }
}

async function execute(sql, params = []) {
  if (dbDriver === 'postgres') {
    const pgSql = convertPlaceholdersToPg(addReturningIdIfNeeded(sql));
    const result = await pgPool.query(pgSql, params);
    const insertId = result.rows && result.rows[0] && result.rows[0].id !== undefined ? result.rows[0].id : null;
    return { insertId, affectedRows: result.rowCount };
  } else if (dbDriver === 'mysql') {
    const [result] = await pool.query(sql, params);
    return { insertId: result.insertId, affectedRows: result.affectedRows };
  } else {
    return await sqliteDb.runAsync(sql, params);
  }
}

function getDbInfo() {
  if (dbDriver === 'postgres') {
    return {
      driver: 'postgres',
      persistent: true,
      label: 'Persistent Supabase (PostgreSQL) Database',
      location: 'External PostgreSQL (DATABASE_URL)'
    };
  }
  if (dbDriver === 'mysql') {
    return {
      driver: 'mysql',
      persistent: true,
      label: 'Persistent MySQL Database',
      location: process.env.DATABASE_URL ? 'External MySQL (DATABASE_URL)' : (process.env.DATABASE_HOST || 'localhost')
    };
  }
  const hasCustomPath = Boolean(process.env.SQLITE_PATH);
  return {
    driver: 'sqlite',
    persistent: hasCustomPath,
    label: hasCustomPath ? 'SQLite (Persistent Disk Path)' : 'Embedded SQLite (Local / Ephemeral)',
    location: hasCustomPath ? activeSqlitePath : 'database/epl3.sqlite'
  };
}

module.exports = {
  initDatabase,
  query,
  get,
  execute,
  getDriver: () => dbDriver,
  getDbInfo
};
