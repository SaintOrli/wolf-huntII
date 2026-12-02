const express = require('express');
const http = require('http');
const { Server } = require('socket.io');

const app = express();
const server = http.createServer(app);
const io = new Server(server);

app.use(express.static('public'));

const MAX_PLAYERS = 10;
const DISCUSSION_SECONDS = 120;

let players = {};
let phase = 'lobby';
let wolfId = null;
let timerInterval = null;
let timeLeft = DISCUSSION_SECONDS;
let votes = {};

function getAlivePlayers() {
  return Object.values(players).filter((p) => p.alive);
}

function broadcastState() {
  io.emit('stateUpdate', {
    phase,
    timeLeft,
    playerCount: Object.keys(players).length,
    maxPlayers: MAX_PLAYERS,
    players: Object.values(players).map((p) => ({
      id: p.id,
      name: p.name,
      alive: p.alive,
      voted: Boolean(votes[p.id])
    }))
  });
}

function stopTimer() {
  if (timerInterval) {
    clearInterval(timerInterval);
    timerInterval = null;
  }
}

function startDiscussion() {
  stopTimer();
  votes = {};
  phase = 'discussion';
  timeLeft = DISCUSSION_SECONDS;

  const alive = getAlivePlayers();
  if (!wolfId || !players[wolfId] || !players[wolfId].alive) {
    const randomWolf = alive[Math.floor(Math.random() * alive.length)];
    wolfId = randomWolf ? randomWolf.id : null;
  }

  Object.values(players).forEach((p) => {
    io.to(p.id).emit('roleAssignment', {
      isWolf: p.id === wolfId,
      alive: p.alive
    });
  });

  broadcastState();

  timerInterval = setInterval(() => {
    timeLeft -= 1;
    broadcastState();
    if (timeLeft <= 0) {
      startVoting();
    }
  }, 1000);
}

function startVoting() {
  stopTimer();
  votes = {};
  phase = 'voting';
  broadcastState();
}

function tallyVotes() {
  const tally = {};
  Object.values(votes).forEach((targetId) => {
    tally[targetId] = (tally[targetId] || 0) + 1;
  });

  let topTarget = null;
  let highestVotes = 0;
  let tie = false;

  Object.entries(tally).forEach(([targetId, count]) => {
    if (count > highestVotes) {
      highestVotes = count;
      topTarget = targetId;
      tie = false;
    } else if (count === highestVotes) {
      tie = true;
    }
  });

  if (!topTarget || tie || !players[topTarget]) {
    io.emit('roundResult', {
      message: 'No one was eliminated in this vote.'
    });
    startDiscussion();
    return;
  }

  players[topTarget].alive = false;
  const eliminatedName = players[topTarget].name;
  const wasWolf = topTarget === wolfId;

  if (wasWolf) {
    wolfId = null;
  }

  const aliveAfter = getAlivePlayers();
  const wolfStillAlive = aliveAfter.some((p) => p.id === wolfId);

  if (wasWolf && !wolfStillAlive) {
    phase = 'ended';
    io.emit('gameOver', {
      winner: 'Villagers',
      message: `${eliminatedName} was the Wolf. The villagers win.`
    });
    broadcastState();
    return;
  }

  if (aliveAfter.length <= 2) {
    phase = 'ended';
    io.emit('gameOver', {
      winner: 'Wolf',
      message: `${eliminatedName} was eliminated, and the Wolf takes control.`
    });
    broadcastState();
    return;
  }

  io.emit('roundResult', {
    message: `${eliminatedName} was eliminated.`
  });

  startDiscussion();
}

io.on('connection', (socket) => {
  socket.on('joinGame', (rawName) => {
    if (Object.keys(players).length >= MAX_PLAYERS && !players[socket.id]) {
      socket.emit('errorMessage', 'The game room is full.');
      return;
    }

    const cleanName = String(rawName || '').trim().slice(0, 18) || `Player ${Object.keys(players).length + 1}`;
    players[socket.id] = {
      id: socket.id,
      name: cleanName,
      alive: true
    };

    broadcastState();
  });

  socket.on('startGame', () => {
    if (Object.keys(players).length < 2) {
      socket.emit('errorMessage', 'At least 2 players are needed to start.');
      return;
    }
    Object.values(players).forEach((p) => {
      p.alive = true;
    });
    wolfId = null;
    startDiscussion();
  });

  socket.on('castVote', (targetId) => {
    if (phase !== 'voting') return;
    if (!players[socket.id] || !players[socket.id].alive) return;
    if (!players[targetId] || !players[targetId].alive) return;

    votes[socket.id] = targetId;
    broadcastState();

    const alive = getAlivePlayers();
    if (Object.keys(votes).length >= alive.length) {
      tallyVotes();
    }
  });

  socket.on('disconnect', () => {
    const wasWolf = socket.id === wolfId;
    delete votes[socket.id];
    delete players[socket.id];

    if (wasWolf) {
      wolfId = null;
    }

    if (phase === 'voting') {
      const alive = getAlivePlayers();
      if (alive.length > 0 && Object.keys(votes).length >= alive.length) {
        tallyVotes();
        return;
      }
    }

    if (phase !== 'lobby' && getAlivePlayers().length < 2) {
      stopTimer();
      phase = 'lobby';
    }

    broadcastState();
  });
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
  console.log(`Server running on port ${PORT}`);
});
