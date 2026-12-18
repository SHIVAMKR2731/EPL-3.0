/* LIVE MATCH CENTER & SCOREBOARD LOGIC */

let currentMatchId = null;
let timerTickInterval = null;
let serverElapsedSeconds = 0;
let isTimerRunning = false;

document.addEventListener('DOMContentLoaded', () => {
  const urlParams = new URLSearchParams(window.location.search);
  currentMatchId = urlParams.get('id');

  if (currentMatchId) {
    loadMatchCenter(currentMatchId);
    setupMatchSocket(currentMatchId);
  } else {
    fetchActiveLiveMatch();
  }
});

async function fetchActiveLiveMatch() {
  try {
    const res = await apiRequest('/api/matches?status=LIVE');
    if (res.success && res.matches && res.matches.length > 0) {
      currentMatchId = res.matches[0].id;
      loadMatchCenter(currentMatchId);
      setupMatchSocket(currentMatchId);
    } else {
      const allRes = await apiRequest('/api/matches');
      if (allRes.success && allRes.matches && allRes.matches.length > 0) {
        currentMatchId = allRes.matches[0].id;
        loadMatchCenter(currentMatchId);
        setupMatchSocket(currentMatchId);
      }
    }
  } catch (err) {
    console.error('Error fetching active live match:', err);
  }
}

async function loadMatchCenter(matchId) {
  try {
    const res = await apiRequest(`/api/matches/${matchId}`);
    if (!res.success) return;

    const m = res.match;
    renderScoreboard(m);
    renderMatchEvents(res.events, m.team_a_id);
    renderFormationPitch(res.lineups, m);
    renderFullLineupLists(res.lineups, m);

    serverElapsedSeconds = m.elapsed_seconds || 0;
    isTimerRunning = m.status === 'LIVE';
    startClockTimer();
  } catch (err) {
    console.error('Error loading match center:', err);
  }
}

function renderScoreboard(m) {
  const container = document.getElementById('match-scoreboard-container');
  if (!container) return;

  container.innerHTML = `
    <div class="scoreboard-card">
      <div class="match-venue-header">
        EPL 3.0 — ${m.match_name || 'Match #' + m.match_number} | 📍 ${m.venue}
      </div>

      <div class="scoreboard-body">
        <div class="team-score-block">
          <img src="${m.team_a_logo}" class="team-score-logo" alt="${m.team_a_name}">
          <div class="team-score-name">${m.team_a_name}</div>
        </div>

        <div class="score-display-center">
          <div class="score-digits">
            <span id="score-team-a">${m.team_a_score}</span>
            <span class="score-divider">-</span>
            <span id="score-team-b">${m.team_b_score}</span>
          </div>

          <div id="live-match-clock-badge" class="match-clock">
            ${m.status === 'LIVE' ? '⏱ 00:00' : m.status}
          </div>
        </div>

        <div class="team-score-block">
          <img src="${m.team_b_logo}" class="team-score-logo" alt="${m.team_b_name}">
          <div class="team-score-name">${m.team_b_name}</div>
        </div>
      </div>
    </div>
  `;
}

function startClockTimer() {
  if (timerTickInterval) clearInterval(timerTickInterval);

  const clockBadge = document.getElementById('live-match-clock-badge');
  if (!clockBadge) return;

  function updateDisplay() {
    if (isTimerRunning) {
      serverElapsedSeconds++;
    }
    const mins = Math.floor(serverElapsedSeconds / 60);
    const secs = serverElapsedSeconds % 60;
    const formatted = `⏱ ${mins < 10 ? '0' + mins : mins}:${secs < 10 ? '0' + secs : secs}`;
    clockBadge.textContent = formatted;
  }

  updateDisplay();
  if (isTimerRunning) {
    timerTickInterval = setInterval(updateDisplay, 1000);
  }
}

function renderMatchEvents(events, teamAId) {
  const container = document.getElementById('match-events-timeline');
  if (!container) return;

  if (!events || events.length === 0) {
    container.innerHTML = `<div style="text-align:center;color:var(--text-muted);padding:2rem;">Match kickoff underway. No goal events yet.</div>`;
    return;
  }

  container.innerHTML = events.map(e => {
    const isTeamA = parseInt(e.team_id, 10) === parseInt(teamAId, 10);
    let icon = '⚽';
    if (e.event_type === 'YELLOW_CARD') icon = '🟨';
    if (e.event_type === 'RED_CARD') icon = '🟥';
    if (e.event_type === 'SUBSTITUTION') icon = '🔄';

    return `
      <div class="event-row ${isTeamA ? 'left' : 'right'}">
        <div class="event-minute-pin">${e.minute}'</div>
        <div class="event-badge-item">
          <span style="font-size:1.2rem;">${icon}</span>
          <div>
            <div style="font-weight:700;font-size:0.9rem;">${e.player_name}</div>
            ${e.assist_player_name ? `<div style="font-size:0.75rem;color:var(--text-muted);">Assist: ${e.assist_player_name}</div>` : ''}
            ${e.details ? `<div style="font-size:0.75rem;color:var(--text-dim);">${e.details}</div>` : ''}
          </div>
        </div>
      </div>
    `;
  }).join('');
}

function renderFormationPitch(lineups, match) {
  const pitch = document.getElementById('formation-pitch-container');
  if (!pitch || !lineups) return;

  const aPlaying = (lineups.team_a_playing9 && lineups.team_a_playing9.length > 0)
    ? lineups.team_a_playing9
    : (lineups.team_a || []).slice(0, 9);
  const bPlaying = (lineups.team_b_playing9 && lineups.team_b_playing9.length > 0)
    ? lineups.team_b_playing9
    : (lineups.team_b || []).slice(0, 9);

  const renderPitchRows = (players) => {
    if (players.length === 0) {
      return `<div style="text-align:center;color:rgba(255,255,255,0.6);font-size:0.8rem;padding:0.75rem;">Lineup not set yet</div>`;
    }
    const firstRow = players.slice(0, 5);
    const secondRow = players.slice(5, 9);
    const renderPlayerChip = (p) => `
      <div class="pitch-player">
        <img src="${p.image}" alt="${p.name}" referrerpolicy="no-referrer" onerror="handlePlayerImgError(this)">
        <span class="pitch-player-name">${p.jersey_number ? '#' + p.jersey_number + ' ' : ''}${p.name}</span>
      </div>
    `;
    return `
      <div class="formation-row">${firstRow.map(renderPlayerChip).join('')}</div>
      ${secondRow.length > 0 ? `<div class="formation-row">${secondRow.map(renderPlayerChip).join('')}</div>` : ''}
    `;
  };

  pitch.innerHTML = `
    <div class="pitch-container">
      <div style="text-align:center;font-size:0.75rem;font-weight:800;color:var(--cyan-accent);margin-bottom:0.25rem;">
        ${match ? match.team_a_name : 'TEAM A'} (Playing ${aPlaying.length}/9)
      </div>
      <div class="pitch-line-center"></div>
      <div class="pitch-circle-center"></div>

      <!-- TEAM A PLAYING 9 -->
      ${renderPitchRows(aPlaying)}

      <!-- TEAM B PLAYING 9 -->
      <div style="margin-top:2rem;">
        ${renderPitchRows(bPlaying)}
      </div>
      <div style="text-align:center;font-size:0.75rem;font-weight:800;color:var(--primary-green);margin-top:0.25rem;">
        ${match ? match.team_b_name : 'TEAM B'} (Playing ${bPlaying.length}/9)
      </div>
    </div>
  `;
}

function renderFullLineupLists(lineups, match) {
  const container = document.getElementById('full-lineups-container');
  if (!container || !lineups || !match) return;

  const renderTeamRosterCard = (teamName, accentColor, playing9, subs, fallbackSquad) => {
    const activePlaying = playing9.length > 0 ? playing9 : fallbackSquad.slice(0, 9);
    const activeSubs = subs.length > 0 ? subs : (playing9.length > 0 ? [] : fallbackSquad.slice(9, 13));
    const isCustom = playing9.length > 0 || subs.length > 0;

    const renderPlayerItem = (p, badgeText) => `
      <div style="display:flex;align-items:center;justify-content:space-between;padding:0.5rem 0.65rem;background:rgba(255,255,255,0.03);border:1px solid var(--border-color);border-radius:var(--radius-sm);">
        <div style="display:flex;align-items:center;gap:0.65rem;">
          <img src="${p.image}" style="width:34px;height:34px;border-radius:50%;object-fit:cover;" alt="${p.name}" referrerpolicy="no-referrer" onerror="handlePlayerImgError(this)">
          <div>
            <div style="font-weight:700;font-size:0.88rem;">${p.jersey_number ? '#' + p.jersey_number + ' ' : ''}${p.name}</div>
            <div style="font-size:0.74rem;color:var(--text-muted);">${p.position}</div>
          </div>
        </div>
        <span class="badge" style="font-size:0.7rem;">${badgeText}</span>
      </div>
    `;

    return `
      <div class="glass-card">
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:1rem;">
          <h3 style="color:${accentColor};font-size:1.15rem;">🛡️ ${teamName}</h3>
          <span class="badge" style="font-size:0.72rem;">${isCustom ? 'Official Lineup' : 'Squad Preview'}</span>
        </div>

        <div style="font-size:0.8rem;font-weight:800;color:var(--cyan-accent);margin-bottom:0.5rem;">
          PLAYING 9 (${activePlaying.length}/9)
        </div>
        <div style="display:flex;flex-direction:column;gap:0.4rem;margin-bottom:1rem;">
          ${activePlaying.length > 0 ? activePlaying.map((p, idx) => renderPlayerItem(p, `#${idx + 1}`)).join('') : '<p style="color:var(--text-muted);font-size:0.85rem;">No players assigned.</p>'}
        </div>

        <div style="font-size:0.8rem;font-weight:800;color:var(--gold-accent);margin-bottom:0.5rem;">
          SUBSTITUTES (${activeSubs.length}/4)
        </div>
        <div style="display:flex;flex-direction:column;gap:0.4rem;">
          ${activeSubs.length > 0 ? activeSubs.map((p, idx) => renderPlayerItem(p, `SUB ${idx + 1}`)).join('') : '<p style="color:var(--text-muted);font-size:0.85rem;">No substitutes listed.</p>'}
        </div>
      </div>
    `;
  };

  container.innerHTML =
    renderTeamRosterCard(match.team_a_name, 'var(--cyan-accent)', lineups.team_a_playing9 || [], lineups.team_a_substitutes || [], lineups.team_a || []) +
    renderTeamRosterCard(match.team_b_name, 'var(--primary-green)', lineups.team_b_playing9 || [], lineups.team_b_substitutes || [], lineups.team_b || []);
}

function setupMatchSocket(matchId) {
  const socket = getSocket();
  if (!socket) return;

  socket.emit('join_match', matchId);

  socket.on('match_event', (data) => {
    if (String(data.match_id) === String(matchId)) {
      showToast(`⚽ EVENT! ${data.event.type} by ${data.event.player_name} (${data.event.minute}')`, 'success');
      const elA = document.getElementById('score-team-a');
      const elB = document.getElementById('score-team-b');
      if (elA) elA.textContent = data.team_a_score;
      if (elB) elB.textContent = data.team_b_score;

      loadMatchCenter(matchId);
    }
  });

  socket.on('match_event_undone', (data) => {
    if (String(data.match_id) === String(matchId)) {
      showToast('↩️ Match event undone by scorer', 'info');
      const elA = document.getElementById('score-team-a');
      const elB = document.getElementById('score-team-b');
      if (elA) elA.textContent = data.team_a_score;
      if (elB) elB.textContent = data.team_b_score;

      loadMatchCenter(matchId);
    }
  });

  socket.on('match_lineup_updated', (data) => {
    if (String(data.match_id) === String(matchId)) {
      showToast('📋 Team lineups updated!', 'info');
      loadMatchCenter(matchId);
    }
  });

  socket.on('match_deleted', (data) => {
    if (String(data.match_id) === String(matchId)) {
      showToast('This match was removed by admin', 'warning');
      setTimeout(() => { window.location.href = '/matches.html'; }, 1000);
    }
  });

  socket.on('match_started', (data) => {
    if (String(data.match_id) === String(matchId)) {
      showToast('⚽ Match Kickoff! Match is LIVE!', 'info');
      isTimerRunning = true;
      startClockTimer();
    }
  });

  socket.on('match_finished', (data) => {
    if (String(data.match_id) === String(matchId)) {
      showToast('🏁 FULL TIME! Match Completed.', 'info');
      isTimerRunning = false;
      if (timerTickInterval) clearInterval(timerTickInterval);
    }
  });
}
