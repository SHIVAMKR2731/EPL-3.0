const db = require('../config/db');
const { logAudit } = require('../utils/auditLogger');

let ioInstance = null;
function setSocketInstance(io) {
  ioInstance = io;
}

// Get All Matches (Supports filter by status)
async function getAllMatches(req, res) {
  try {
    const { status } = req.query;
    let sql = `
      SELECT m.*, 
             t1.name as team_a_name, t1.logo as team_a_logo,
             t2.name as team_b_name, t2.logo as team_b_logo
      FROM matches m
      JOIN teams t1 ON m.team_a_id = t1.id
      JOIN teams t2 ON m.team_b_id = t2.id
      WHERE 1=1
    `;
    const params = [];

    if (status) {
      sql += ' AND m.status = ?';
      params.push(status);
    }

    sql += ' ORDER BY m.id DESC';

    const matches = await db.query(sql, params);
    res.json({ success: true, count: matches.length, matches });
  } catch (err) {
    console.error('Error fetching matches:', err);
    res.status(500).json({ success: false, message: 'Failed to fetch matches' });
  }
}

// Get Match Details & Live Events Timeline
async function getMatchById(req, res) {
  try {
    const { id } = req.params;

    const match = await db.get(
      `SELECT m.*, 
              t1.name as team_a_name, t1.logo as team_a_logo,
              t2.name as team_b_name, t2.logo as team_b_logo
       FROM matches m
       JOIN teams t1 ON m.team_a_id = t1.id
       JOIN teams t2 ON m.team_b_id = t2.id
       WHERE m.id = ?`,
      [id]
    );

    if (!match) {
      return res.status(404).json({ success: false, message: 'Match not found' });
    }

    // Get Squad Lineups for Team A & Team B
    const teamAPlayers = await db.query(
      `SELECT id, name, position, image FROM players WHERE team_id = ? ORDER BY position, id`,
      [match.team_a_id]
    );

    const teamBPlayers = await db.query(
      `SELECT id, name, position, image FROM players WHERE team_id = ? ORDER BY position, id`,
      [match.team_b_id]
    );

    const savedLineups = await db.query(
      `SELECT ml.team_id, ml.player_id, ml.lineup_role, ml.slot_order, ml.jersey_number,
              p.name, p.position, p.image
       FROM match_lineups ml
       JOIN players p ON ml.player_id = p.id
       WHERE ml.match_id = ?
       ORDER BY ml.slot_order ASC, ml.id ASC`,
      [id]
    );

    const buildTeamLineup = (teamId) => {
      const entries = savedLineups.filter(r => parseInt(r.team_id, 10) === parseInt(teamId, 10));
      return {
        playing9: entries.filter(r => r.lineup_role === 'STARTER').map(r => ({
          id: r.player_id,
          name: r.name,
          position: r.position,
          image: r.image,
          lineup_role: r.lineup_role,
          slot_order: r.slot_order,
          jersey_number: r.jersey_number || ''
        })),
        substitutes: entries.filter(r => r.lineup_role === 'SUBSTITUTE').map(r => ({
          id: r.player_id,
          name: r.name,
          position: r.position,
          image: r.image,
          lineup_role: r.lineup_role,
          slot_order: r.slot_order,
          jersey_number: r.jersey_number || ''
        }))
      };
    };

    const teamALineup = buildTeamLineup(match.team_a_id);
    const teamBLineup = buildTeamLineup(match.team_b_id);

    // Get Match Events Timeline
    const events = await db.query(
      `SELECT e.*, 
              p.name as player_name, p.image as player_image,
              pa.name as assist_player_name,
              t.name as team_name, t.logo as team_logo
       FROM match_events e
       JOIN players p ON e.player_id = p.id
       LEFT JOIN players pa ON e.assist_player_id = pa.id
       JOIN teams t ON e.team_id = t.id
       WHERE e.match_id = ?
       ORDER BY e.minute ASC, e.id ASC`,
      [id]
    );

    // Compute live elapsed seconds server side
    let elapsedSeconds = match.timer_accumulated_seconds || 0;
    if (match.status === 'LIVE' && match.timer_started_at) {
      const delta = Math.floor((Date.now() - match.timer_started_at) / 1000);
      elapsedSeconds += delta;
    }

    res.json({
      success: true,
      match: {
        ...match,
        elapsed_seconds: elapsedSeconds
      },
      lineups: {
        team_a: teamAPlayers,
        team_b: teamBPlayers,
        team_a_playing9: teamALineup.playing9,
        team_a_substitutes: teamALineup.substitutes,
        team_b_playing9: teamBLineup.playing9,
        team_b_substitutes: teamBLineup.substitutes,
        has_custom_lineup: savedLineups.length > 0
      },
      events
    });
  } catch (err) {
    console.error('Error fetching match details:', err);
    res.status(500).json({ success: false, message: 'Failed to fetch match details' });
  }
}

// Create Match (Admin)
async function createMatch(req, res) {
  try {
    const { match_number, match_name, date, time, venue, team_a_id, team_b_id } = req.body;

    if (!team_a_id || !team_b_id || !date || !time) {
      return res.status(400).json({ success: false, message: 'Teams, date, and time are required' });
    }

    if (parseInt(team_a_id, 10) === parseInt(team_b_id, 10)) {
      return res.status(400).json({ success: false, message: 'Cannot schedule a match with a team against itself!' });
    }

    const teamA = await db.get('SELECT id FROM teams WHERE id = ?', [team_a_id]);
    const teamB = await db.get('SELECT id FROM teams WHERE id = ?', [team_b_id]);
    if (!teamA || !teamB) {
      return res.status(400).json({ success: false, message: 'Selected teams do not exist' });
    }

    const maxRow = await db.get('SELECT COALESCE(MAX(match_number), 0) as maxNum FROM matches');
    const num = parseInt(match_number, 10) || ((maxRow ? maxRow.maxNum : 0) + 1);
    const venueSetting = await db.get("SELECT value_data FROM tournament_settings WHERE key_name = 'venue'");
    const finalVenue = (venue && venue.trim()) ? venue.trim() : ((venueSetting && venueSetting.value_data) || 'Main Stadium');
    const finalName = (match_name && match_name.trim()) ? match_name.trim() : `Match #${num}`;

    const result = await db.execute(
      `INSERT INTO matches (match_number, match_name, date, time, venue, team_a_id, team_b_id, status)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'UPCOMING')`,
      [num, finalName, date, time, finalVenue, team_a_id, team_b_id]
    );

    await logAudit(req.admin.username, 'CREATE_MATCH', `Scheduled ${finalName} (ID: ${result.insertId})`);

    res.status(201).json({
      success: true,
      message: 'Match created successfully',
      matchId: result.insertId
    });
  } catch (err) {
    console.error('Error creating match:', err);
    res.status(500).json({ success: false, message: 'Failed to create match' });
  }
}

// Update Match Schedule Details (Admin)
async function updateMatch(req, res) {
  try {
    const { id } = req.params;
    const { match_number, match_name, date, time, venue, team_a_id, team_b_id } = req.body;

    const match = await db.get('SELECT * FROM matches WHERE id = ?', [id]);
    if (!match) return res.status(404).json({ success: false, message: 'Match not found' });

    const nextTeamA = team_a_id ? parseInt(team_a_id, 10) : match.team_a_id;
    const nextTeamB = team_b_id ? parseInt(team_b_id, 10) : match.team_b_id;
    if (nextTeamA === nextTeamB) {
      return res.status(400).json({ success: false, message: 'Team A and Team B cannot be the same team' });
    }

    const nextNum = parseInt(match_number, 10) || match.match_number;
    const nextName = match_name !== undefined && String(match_name).trim() !== '' ? String(match_name).trim() : match.match_name;

    await db.execute(
      `UPDATE matches
       SET match_number = ?, match_name = ?, date = ?, time = ?, venue = ?, team_a_id = ?, team_b_id = ?
       WHERE id = ?`,
      [
        nextNum,
        nextName,
        date || match.date,
        time || match.time,
        venue !== undefined && String(venue).trim() !== '' ? String(venue).trim() : match.venue,
        nextTeamA,
        nextTeamB,
        id
      ]
    );

    if (nextTeamA !== match.team_a_id || nextTeamB !== match.team_b_id) {
      await db.execute('DELETE FROM match_lineups WHERE match_id = ? AND team_id NOT IN (?, ?)', [id, nextTeamA, nextTeamB]);
    }

    await logAudit(req.admin.username, 'UPDATE_MATCH', `Updated Match ID: ${id}`);
    res.json({ success: true, message: 'Match updated successfully' });
  } catch (err) {
    console.error('Error updating match:', err);
    res.status(500).json({ success: false, message: 'Failed to update match' });
  }
}

// Helper to reverse player statistics for a match event safely (clamped >= 0)
async function reverseEventStats(event) {
  if (!event) return;
  if (event.event_type === 'GOAL' || event.event_type === 'PENALTY') {
    await db.execute(
      'UPDATE player_statistics SET goals = CASE WHEN goals > 0 THEN goals - 1 ELSE 0 END WHERE player_id = ?',
      [event.player_id]
    );
    if (event.assist_player_id) {
      await db.execute(
        'UPDATE player_statistics SET assists = CASE WHEN assists > 0 THEN assists - 1 ELSE 0 END WHERE player_id = ?',
        [event.assist_player_id]
      );
    }
  } else if (event.event_type === 'YELLOW_CARD') {
    await db.execute(
      'UPDATE player_statistics SET yellow_cards = CASE WHEN yellow_cards > 0 THEN yellow_cards - 1 ELSE 0 END WHERE player_id = ?',
      [event.player_id]
    );
  } else if (event.event_type === 'RED_CARD') {
    await db.execute(
      'UPDATE player_statistics SET red_cards = CASE WHEN red_cards > 0 THEN red_cards - 1 ELSE 0 END WHERE player_id = ?',
      [event.player_id]
    );
  }
}

// Delete Match (Admin)
async function deleteMatch(req, res) {
  try {
    const { id } = req.params;
    const match = await db.get('SELECT * FROM matches WHERE id = ?', [id]);
    if (!match) return res.status(404).json({ success: false, message: 'Match not found' });

    const events = await db.query('SELECT * FROM match_events WHERE match_id = ?', [id]);
    for (const ev of events) {
      await reverseEventStats(ev);
    }

    await db.execute('DELETE FROM match_events WHERE match_id = ?', [id]);
    await db.execute('DELETE FROM match_lineups WHERE match_id = ?', [id]);
    await db.execute('DELETE FROM matches WHERE id = ?', [id]);

    if (match.status === 'COMPLETED') {
      await updateTeamStandings(match.team_a_id);
      await updateTeamStandings(match.team_b_id);
      if (ioInstance) ioInstance.emit('points_updated', {});
    }

    if (ioInstance) {
      ioInstance.emit('match_deleted', { match_id: id });
    }

    await logAudit(req.admin.username, 'DELETE_MATCH', `Deleted Match #${match.match_number} (ID: ${id})`);
    res.json({ success: true, message: 'Match deleted successfully' });
  } catch (err) {
    console.error('Error deleting match:', err);
    res.status(500).json({ success: false, message: 'Failed to delete match' });
  }
}

// Update Playing 9 & 4 Substitutes Lineup for Both Teams (Admin)
async function updateMatchLineup(req, res) {
  try {
    const { id } = req.params;
    const { team_a, team_b } = req.body;

    const match = await db.get('SELECT * FROM matches WHERE id = ?', [id]);
    if (!match) return res.status(404).json({ success: false, message: 'Match not found' });

    const normalizeGroup = (group = {}) => {
      const toItem = (entry) => (typeof entry === 'object' && entry !== null)
        ? { player_id: parseInt(entry.player_id, 10), jersey_number: entry.jersey_number ? String(entry.jersey_number).trim() : '' }
        : { player_id: parseInt(entry, 10), jersey_number: '' };

      const starters = (Array.isArray(group.starters) ? group.starters : []).map(toItem).filter(x => Number.isFinite(x.player_id));
      const substitutes = (Array.isArray(group.substitutes) ? group.substitutes : []).map(toItem).filter(x => Number.isFinite(x.player_id));
      return { starters, substitutes };
    };

    const groupA = normalizeGroup(team_a);
    const groupB = normalizeGroup(team_b);

    const validateTeamGroup = async (teamId, label, group) => {
      if (group.starters.length > 9) {
        return `${label}: Maximum 9 Playing players allowed`;
      }
      if (group.substitutes.length > 4) {
        return `${label}: Maximum 4 Substitute players allowed`;
      }
      const ids = [...group.starters.map(s => s.player_id), ...group.substitutes.map(s => s.player_id)];
      if (new Set(ids).size !== ids.length) {
        return `${label}: A player cannot appear in both Playing 9 and Substitutes`;
      }
      if (ids.length > 0) {
        const teamPlayers = await db.query('SELECT id FROM players WHERE team_id = ?', [teamId]);
        const validSet = new Set(teamPlayers.map(p => parseInt(p.id, 10)));
        const invalid = ids.find(pid => !validSet.has(pid));
        if (invalid !== undefined) {
          return `${label}: Player ID ${invalid} does not belong to this team squad`;
        }
      }
      return null;
    };

    const errA = await validateTeamGroup(match.team_a_id, 'Team A', groupA);
    if (errA) return res.status(400).json({ success: false, message: errA });
    const errB = await validateTeamGroup(match.team_b_id, 'Team B', groupB);
    if (errB) return res.status(400).json({ success: false, message: errB });

    await db.execute('DELETE FROM match_lineups WHERE match_id = ?', [id]);

    const insertEntries = async (teamId, group) => {
      for (let i = 0; i < group.starters.length; i++) {
        const item = group.starters[i];
        await db.execute(
          `INSERT INTO match_lineups (match_id, team_id, player_id, lineup_role, slot_order, jersey_number)
           VALUES (?, ?, ?, 'STARTER', ?, ?)`,
          [id, teamId, item.player_id, i + 1, item.jersey_number]
        );
      }
      for (let i = 0; i < group.substitutes.length; i++) {
        const item = group.substitutes[i];
        await db.execute(
          `INSERT INTO match_lineups (match_id, team_id, player_id, lineup_role, slot_order, jersey_number)
           VALUES (?, ?, ?, 'SUBSTITUTE', ?, ?)`,
          [id, teamId, item.player_id, i + 1, item.jersey_number]
        );
      }
    };

    await insertEntries(match.team_a_id, groupA);
    await insertEntries(match.team_b_id, groupB);

    if (ioInstance) {
      ioInstance.emit('match_lineup_updated', { match_id: id });
    }

    await logAudit(
      req.admin.username,
      'UPDATE_MATCH_LINEUP',
      `Updated lineups for Match ${id} (A: ${groupA.starters.length}+${groupA.substitutes.length}, B: ${groupB.starters.length}+${groupB.substitutes.length})`
    );

    res.json({ success: true, message: 'Playing 9 & 4 Substitutes updated for both teams!' });
  } catch (err) {
    console.error('Error updating match lineup:', err);
    res.status(500).json({ success: false, message: 'Failed to update match lineups' });
  }
}

// Start / Live Timer Controls (Admin)
async function startMatchTimer(req, res) {
  try {
    const { id } = req.params;
    const match = await db.get('SELECT * FROM matches WHERE id = ?', [id]);

    if (!match) return res.status(404).json({ success: false, message: 'Match not found' });

    const now = Date.now();
    await db.execute(
      `UPDATE matches SET status = 'LIVE', timer_started_at = ? WHERE id = ?`,
      [now, id]
    );

    await logAudit(req.admin.username, 'START_MATCH', `Started live match ID: ${id}`);

    if (ioInstance) {
      ioInstance.emit('match_started', { match_id: id, status: 'LIVE', timer_started_at: now });
    }

    res.json({ success: true, message: 'Match is now LIVE', status: 'LIVE' });
  } catch (err) {
    res.status(500).json({ success: false, message: 'Failed to start match timer' });
  }
}

// Record Match Event (Goal, Card, Substitution)
async function recordMatchEvent(req, res) {
  try {
    const { id } = req.params; // match_id
    const { team_id, player_id, assist_player_id, event_type, minute, details } = req.body;

    if (!team_id || !player_id || !event_type || minute === undefined) {
      return res.status(400).json({ success: false, message: 'Team, player, event type, and minute are required' });
    }

    const match = await db.get('SELECT * FROM matches WHERE id = ?', [id]);
    if (!match) return res.status(404).json({ success: false, message: 'Match not found' });

    // Validate player belongs to the specified team
    const player = await db.get('SELECT * FROM players WHERE id = ? AND team_id = ?', [player_id, team_id]);
    if (!player) {
      return res.status(400).json({ success: false, message: 'Selected player does not belong to this team squad!' });
    }

    let assistPlayer = null;
    if (assist_player_id) {
      assistPlayer = await db.get('SELECT * FROM players WHERE id = ? AND team_id = ?', [assist_player_id, team_id]);
    }

    let finalDetails = details || '';
    if (event_type === 'SUBSTITUTION' && assistPlayer && !finalDetails) {
      finalDetails = `Replaced: ${assistPlayer.name}`;
    }

    // Insert Event
    await db.execute(
      `INSERT INTO match_events (match_id, team_id, player_id, assist_player_id, event_type, minute, details)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [id, team_id, player_id, assist_player_id || null, event_type, parseInt(minute, 10), finalDetails]
    );

    // Update Score if Goal
    let teamAScore = match.team_a_score;
    let teamBScore = match.team_b_score;

    if (event_type === 'GOAL' || event_type === 'PENALTY') {
      if (parseInt(team_id, 10) === match.team_a_id) {
        teamAScore++;
      } else if (parseInt(team_id, 10) === match.team_b_id) {
        teamBScore++;
      }
      await db.execute('UPDATE matches SET team_a_score = ?, team_b_score = ? WHERE id = ?', [teamAScore, teamBScore, id]);

      // Increment Player Goals stat
      await db.execute('UPDATE player_statistics SET goals = goals + 1 WHERE player_id = ?', [player_id]);
      if (assist_player_id) {
        await db.execute('UPDATE player_statistics SET assists = assists + 1 WHERE player_id = ?', [assist_player_id]);
      }
    } else if (event_type === 'YELLOW_CARD') {
      await db.execute('UPDATE player_statistics SET yellow_cards = yellow_cards + 1 WHERE player_id = ?', [player_id]);
    } else if (event_type === 'RED_CARD') {
      await db.execute('UPDATE player_statistics SET red_cards = red_cards + 1 WHERE player_id = ?', [player_id]);
    }

    const teamObj = await db.get('SELECT id, name, logo FROM teams WHERE id = ?', [team_id]);

    const eventPayload = {
      match_id: id,
      team_a_score: teamAScore,
      team_b_score: teamBScore,
      event: {
        type: event_type,
        minute,
        team_name: teamObj ? teamObj.name : '',
        team_logo: teamObj ? teamObj.logo : '',
        player_name: player.name,
        assist_player_name: assistPlayer ? assistPlayer.name : null,
        details: finalDetails
      }
    };

    if (ioInstance) {
      ioInstance.emit('match_event', eventPayload);
    }

    await logAudit(req.admin.username, 'RECORD_MATCH_EVENT', `${event_type} recorded for ${player.name} in Match ${id}`);

    res.json({ success: true, message: 'Match event recorded successfully', scores: { team_a: teamAScore, team_b: teamBScore } });
  } catch (err) {
    console.error('Error recording match event:', err);
    res.status(500).json({ success: false, message: 'Failed to record event' });
  }
}

// Undo Last (or Specific) Match Event During Scoring (Admin)
async function undoMatchEvent(req, res) {
  try {
    const { id } = req.params;
    const { event_id } = req.body || {};

    const match = await db.get('SELECT * FROM matches WHERE id = ?', [id]);
    if (!match) return res.status(404).json({ success: false, message: 'Match not found' });

    const targetEvent = event_id
      ? await db.get('SELECT * FROM match_events WHERE id = ? AND match_id = ?', [event_id, id])
      : await db.get('SELECT * FROM match_events WHERE match_id = ? ORDER BY id DESC LIMIT 1', [id]);

    if (!targetEvent) {
      return res.status(404).json({ success: false, message: 'No match events left to undo' });
    }

    let teamAScore = match.team_a_score;
    let teamBScore = match.team_b_score;

    if (targetEvent.event_type === 'GOAL' || targetEvent.event_type === 'PENALTY') {
      if (parseInt(targetEvent.team_id, 10) === parseInt(match.team_a_id, 10)) {
        teamAScore = Math.max(0, teamAScore - 1);
      } else if (parseInt(targetEvent.team_id, 10) === parseInt(match.team_b_id, 10)) {
        teamBScore = Math.max(0, teamBScore - 1);
      }
      await db.execute('UPDATE matches SET team_a_score = ?, team_b_score = ? WHERE id = ?', [teamAScore, teamBScore, id]);
    }

    await reverseEventStats(targetEvent);
    await db.execute('DELETE FROM match_events WHERE id = ?', [targetEvent.id]);

    if (match.status === 'COMPLETED') {
      await updateTeamStandings(match.team_a_id);
      await updateTeamStandings(match.team_b_id);
      if (ioInstance) ioInstance.emit('points_updated', {});
    }

    if (ioInstance) {
      ioInstance.emit('match_event_undone', {
        match_id: id,
        event_id: targetEvent.id,
        team_a_score: teamAScore,
        team_b_score: teamBScore
      });
    }

    await logAudit(req.admin.username, 'UNDO_MATCH_EVENT', `Undid ${targetEvent.event_type} (Event ID: ${targetEvent.id}) in Match ${id}`);

    res.json({
      success: true,
      message: `Undid ${targetEvent.event_type.replace('_', ' ')} (${targetEvent.minute}')`,
      scores: { team_a: teamAScore, team_b: teamBScore },
      undone_event_id: targetEvent.id
    });
  } catch (err) {
    console.error('Error undoing match event:', err);
    res.status(500).json({ success: false, message: 'Failed to undo match event' });
  }
}

// End Match & Update Points Table Automatically (Admin)
async function finishMatch(req, res) {
  try {
    const { id } = req.params;
    const match = await db.get('SELECT * FROM matches WHERE id = ?', [id]);

    if (!match) return res.status(404).json({ success: false, message: 'Match not found' });
    if (match.status === 'COMPLETED') {
      return res.status(400).json({ success: false, message: 'Match is already completed' });
    }

    const teamA = match.team_a_id;
    const teamB = match.team_b_id;
    const scoreA = match.team_a_score;
    const scoreB = match.team_b_score;

    // Update match status
    await db.execute("UPDATE matches SET status = 'COMPLETED' WHERE id = ?", [id]);

    // Recalculate Points Table for both teams
    await updateTeamStandings(teamA);
    await updateTeamStandings(teamB);

    await logAudit(req.admin.username, 'FINISH_MATCH', `Finished Match ID ${id}: ${scoreA} - ${scoreB}`);

    if (ioInstance) {
      ioInstance.emit('match_finished', { match_id: id, team_a_score: scoreA, team_b_score: scoreB });
      ioInstance.emit('points_updated', {});
    }

    res.json({ success: true, message: 'Match completed and standings updated!' });
  } catch (err) {
    console.error('Error finishing match:', err);
    res.status(500).json({ success: false, message: 'Failed to finish match' });
  }
}

// Helper to recalculate a team's total standings from completed matches
async function updateTeamStandings(teamId) {
  const matches = await db.query(
    `SELECT * FROM matches 
     WHERE status = 'COMPLETED' AND (team_a_id = ? OR team_b_id = ?)`,
    [teamId, teamId]
  );

  let played = matches.length;
  let won = 0;
  let drawn = 0;
  let lost = 0;
  let goalsFor = 0;
  let goalsAgainst = 0;

  matches.forEach(m => {
    const isTeamA = m.team_a_id === teamId;
    const myScore = isTeamA ? m.team_a_score : m.team_b_score;
    const oppScore = isTeamA ? m.team_b_score : m.team_a_score;

    goalsFor += myScore;
    goalsAgainst += oppScore;

    if (myScore > oppScore) won++;
    else if (myScore === oppScore) drawn++;
    else lost++;
  });

  const gd = goalsFor - goalsAgainst;
  const points = (won * 3) + (drawn * 1);

  const existing = await db.get('SELECT id FROM points_table WHERE team_id = ?', [teamId]);
  if (existing) {
    await db.execute(
      `UPDATE points_table 
       SET played = ?, won = ?, drawn = ?, lost = ?, goals_for = ?, goals_against = ?, goal_difference = ?, points = ?
       WHERE team_id = ?`,
      [played, won, drawn, lost, goalsFor, goalsAgainst, gd, points, teamId]
    );
  } else {
    await db.execute(
      `INSERT INTO points_table (team_id, played, won, drawn, lost, goals_for, goals_against, goal_difference, points)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [teamId, played, won, drawn, lost, goalsFor, goalsAgainst, gd, points]
    );
  }
}

module.exports = {
  setSocketInstance,
  getAllMatches,
  getMatchById,
  createMatch,
  updateMatch,
  deleteMatch,
  updateMatchLineup,
  startMatchTimer,
  recordMatchEvent,
  undoMatchEvent,
  finishMatch
};
