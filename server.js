const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const path = require('path');

const app = express();
const server = http.createServer(app);
const io = new Server(server, { cors: { origin: '*' } });

app.use(express.static(path.join(__dirname, 'public')));

const rooms = new Map();
const MAZE_W = 17, MAZE_H = 17;
const FOG_INTERVAL = 12000, FOG_STEPS = 8, FOG_MAX = 0.88;
const PLAYER_COLORS = ['#ff4444', '#44ff88', '#4488ff', '#ffdd44', '#ff44ff', '#44ffff', '#ff8844', '#88ff44', '#cc44ff', '#ff4488'];

// ─── Seeded RNG ───────────────────────────────────────────────────────────────
function makeRng(seed) {
  let s = seed >>> 0;
  return () => { s = (Math.imul(1664525, s) + 1013904223) >>> 0; return s / 4294967296; };
}

function shuffle(arr, rng) {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

// ─── Maze Generation (Recursive Backtracking) ─────────────────────────────────
function generateMaze(W, H, seed) {
  const rng = makeRng(seed);
  const grid = Array.from({ length: H }, () =>
    Array.from({ length: W }, () => ({ top: true, right: true, bottom: true, left: true }))
  );
  const visited = Array.from({ length: H }, () => new Array(W).fill(false));

  const DIRS = [
    { dx: 0, dy: -1, wall: 'top', opp: 'bottom' },
    { dx: 1, dy: 0, wall: 'right', opp: 'left' },
    { dx: 0, dy: 1, wall: 'bottom', opp: 'top' },
    { dx: -1, dy: 0, wall: 'left', opp: 'right' },
  ];

  const stack = [{ x: 1, y: 1 }];
  visited[1][1] = true;

  while (stack.length) {
    const { x, y } = stack[stack.length - 1];
    const avail = shuffle(DIRS, rng).filter(d => {
      const nx = x + d.dx * 2, ny = y + d.dy * 2;
      return nx > 0 && nx < W - 1 && ny > 0 && ny < H - 1 && !visited[ny][nx];
    });

    if (!avail.length) { stack.pop(); continue; }
    const dir = avail[0];
    const mx = x + dir.dx, my = y + dir.dy;
    const nx = x + dir.dx * 2, ny = y + dir.dy * 2;
    grid[y][x][dir.wall] = false;
    grid[my][mx][dir.wall] = false;
    grid[my][mx][dir.opp] = false;
    grid[ny][nx][dir.opp] = false;
    visited[ny][nx] = true;
    stack.push({ x: nx, y: ny });
  }

  // Guarantee outer walls
  for (let x = 0; x < W; x++) { grid[0][x].top = true; grid[H - 1][x].bottom = true; }
  for (let y = 0; y < H; y++) { grid[y][0].left = true; grid[y][W - 1].right = true; }

  return grid;
}

// ─── Game Object Placement ────────────────────────────────────────────────────
function placeObjects(W, H, rng, mode, numPlayers) {
  const objs = [];
  const taken = new Set();
  const add = (type, x, y, extra = {}) => {
    taken.add(`${x},${y}`);
    objs.push({ type, x, y, id: `${type}_${Date.now()}_${objs.length}`, ...extra });
  };

  const freeCells = [];
  for (let y = 1; y < H - 1; y++)
    for (let x = 1; x < W - 1; x++)
      if (!taken.has(`${x},${y}`)) freeCells.push({ x, y });
  shuffle(freeCells, rng);

  let idx = 0;
  const pick = () => freeCells[idx++];

  // Resources
  const rCount = mode === 'resource-management' ? 30 : 20;
  for (let i = 0; i < rCount; i++) { const c = pick(); if (c) add('resource', c.x, c.y, { collected: false, value: 1 }); }

  // Switches
  const sCount = mode === 'switch-exit' ? 5 : 3;
  for (let i = 0; i < sCount; i++) { const c = pick(); if (c) add('switch', c.x, c.y, { activated: false }); }

  // Health packs
  for (let i = 0; i < 4; i++) { const c = pick(); if (c) add('health', c.x, c.y, { collected: false, amount: 30 }); }

  // Exit gate (near far corner)
  add('exit', W - 2, H - 2, { locked: true });

  // Portals
  const pCount = mode === 'battle-royale' ? 4 : 2;
  const portals = [];
  for (let i = 0; i < pCount * 2; i++) {
    const c = pick();
    if (c) portals.push({ type: 'portal', x: c.x, y: c.y, id: `portal_${Date.now()}_${i}` });
  }
  // Pair portals
  for (let i = 0; i < portals.length; i += 2) {
    if (portals[i] && portals[i + 1]) {
      portals[i].targetId = portals[i + 1].id;
      portals[i + 1].targetId = portals[i].id;
      portals[i].targetPos = { x: portals[i + 1].x, z: portals[i + 1].y };
      portals[i + 1].targetPos = { x: portals[i].x, z: portals[i].y };
      objs.push(portals[i], portals[i + 1]);
    }
  }

  return objs;
}

// ─── Spawn Positions ──────────────────────────────────────────────────────────
function spawnPositions(W, H) {
  return [
    { x: 1, y: 1 }, { x: W - 2, y: 1 }, { x: 1, y: H - 2 }, { x: W - 2, y: H - 2 },
    { x: Math.floor(W / 2), y: 1 }, { x: Math.floor(W / 2), y: H - 2 },
    { x: 1, y: Math.floor(H / 2) }, { x: W - 2, y: Math.floor(H / 2) },
    { x: Math.floor(W / 3), y: Math.floor(H / 3) },
    { x: Math.floor(2 * W / 3), y: Math.floor(2 * H / 3) }
  ];
}

// ─── Room factory ─────────────────────────────────────────────────────────────
function createRoom(code, hostId) {
  const seed = Date.now();
  return {
    code, hostId, seed,
    players: [],
    state: 'lobby',
    gameMode: 'timer',
    maze: generateMaze(MAZE_W, MAZE_H, seed),
    fogLevel: 0,
    fogTimer: null,
    gameTimerInterval: null,
    gameTimer: 300,
    gameObjects: [],
    traps: [],
    fakeCorpses: [],
    activatedSwitches: 0,
    requiredSwitches: 3,
  };
}

// ─── Win Condition ────────────────────────────────────────────────────────────
function checkWin(roomCode) {
  const room = rooms.get(roomCode);
  if (!room || room.state !== 'playing') return;
  const aliveSurvivors = room.players.filter(p => p.role === 'survivor' && p.isAlive);
  const hunter = room.players.find(p => p.role === 'hunter');
  if (!hunter || !hunter.isAlive) return endGame(roomCode, 'survivors');
  if (!aliveSurvivors.length) endGame(roomCode, 'hunter');
}

function endGame(roomCode, winner) {
  const room = rooms.get(roomCode);
  if (!room || room.state !== 'playing') return;
  room.state = 'ended';
  if (room.fogTimer) clearInterval(room.fogTimer);
  if (room.gameTimerInterval) clearInterval(room.gameTimerInterval);
  const hunter = room.players.find(p => p.role === 'hunter');
  io.to(roomCode).emit('game-over', {
    winner,
    players: room.players,
    stats: {
      survivorsAlive: room.players.filter(p => p.role === 'survivor' && p.isAlive).length,
      totalSurvivors: room.players.filter(p => p.role === 'survivor').length,
      hunterName: hunter?.name,
      hunterAlive: hunter?.isAlive,
    }
  });
}

function killPlayer(roomCode, playerId, killedBy) {
  const room = rooms.get(roomCode);
  if (!room) return;
  const p = room.players.find(p => p.id === playerId);
  if (!p || !p.isAlive) return;
  p.isAlive = false; p.health = 0;
  io.to(roomCode).emit('player-killed', { playerId, killedBy });
  checkWin(roomCode);
}

// ─── Socket.io ───────────────────────────────────────────────────────────────
io.on('connection', socket => {
  console.log('+ connect', socket.id);

  socket.on('create-room', ({ playerName }) => {
    const code = Math.random().toString(36).substr(2, 6).toUpperCase();
    const room = createRoom(code, socket.id);
    const player = {
      id: socket.id, name: playerName.slice(0, 16),
      color: PLAYER_COLORS[0], role: null,
      position: { x: 1, y: 1 }, rotation: 0,
      health: 100, resources: 0, isAlive: true, isReady: false,
    };
    room.players.push(player);
    rooms.set(code, room);
    socket.join(code); socket.roomCode = code;
    socket.emit('room-created', { roomCode: code, player, playerId: socket.id });
    console.log(`Room ${code} created by ${playerName}`);
  });

  socket.on('join-room', ({ roomCode, playerName }) => {
    const room = rooms.get(roomCode);
    if (!room) return socket.emit('error', { message: 'Room not found' });
    if (room.state !== 'lobby') return socket.emit('error', { message: 'Game already started' });
    if (room.players.length >= 10) return socket.emit('error', { message: 'Room full (max 10)' });
    const player = {
      id: socket.id, name: playerName.slice(0, 16),
      color: PLAYER_COLORS[room.players.length % PLAYER_COLORS.length],
      role: null, position: { x: 1, y: 1 }, rotation: 0,
      health: 100, resources: 0, isAlive: true, isReady: false,
    };
    room.players.push(player);
    socket.join(roomCode); socket.roomCode = roomCode;
    socket.emit('room-joined', { roomCode, player, players: room.players, playerId: socket.id });
    socket.to(roomCode).emit('player-joined', { player });
    console.log(`${playerName} joined ${roomCode}`);
  });

  socket.on('player-ready', () => {
    const room = rooms.get(socket.roomCode); if (!room) return;
    const p = room.players.find(p => p.id === socket.id); if (!p) return;
    p.isReady = !p.isReady;
    io.to(socket.roomCode).emit('player-ready-update', { playerId: socket.id, isReady: p.isReady });
  });

  socket.on('set-game-mode', ({ mode }) => {
    const room = rooms.get(socket.roomCode);
    if (!room || room.hostId !== socket.id) return;
    room.gameMode = mode;
    io.to(socket.roomCode).emit('game-mode-changed', { mode });
  });

  socket.on('start-game', () => {
    const room = rooms.get(socket.roomCode);
    if (!room || room.hostId !== socket.id) return;
    if (room.players.length < 2) return socket.emit('error', { message: 'Need at least 2 players' });

    // Assign roles
    const hunterIdx = Math.floor(Math.random() * room.players.length);
    room.players.forEach((p, i) => p.role = i === hunterIdx ? 'hunter' : 'survivor');

    // Assign spawns
    const spawns = spawnPositions(MAZE_W, MAZE_H);
    room.players.forEach((p, i) => p.position = spawns[i % spawns.length]);

    // Place objects
    const rng = makeRng(room.seed + 999);
    room.gameObjects = placeObjects(MAZE_W, MAZE_H, rng, room.gameMode, room.players.length);
    room.requiredSwitches = room.gameObjects.filter(o => o.type === 'switch').length;
    room.activatedSwitches = 0;
    room.state = 'playing';
    room.fogLevel = 0;
    room.gameTimer = room.gameMode === 'battle-royale' ? 600 : 300;

    io.to(socket.roomCode).emit('game-started', {
      maze: room.maze, players: room.players,
      gameMode: room.gameMode, gameObjects: room.gameObjects,
      mazeW: MAZE_W, mazeH: MAZE_H,
    });

    // Send private role info
    room.players.forEach(p => {
      const s = io.sockets.sockets.get(p.id);
      if (s) s.emit('role-assigned', { role: p.role, color: p.color });
    });

    // Fog timer
    let fogStep = 0;
    room.fogTimer = setInterval(() => {
      fogStep++;
      room.fogLevel = Math.min((fogStep / FOG_STEPS) * FOG_MAX, FOG_MAX);
      io.to(socket.roomCode).emit('fog-update', { fogLevel: room.fogLevel, step: fogStep });
      if (fogStep >= FOG_STEPS) clearInterval(room.fogTimer);
    }, FOG_INTERVAL);

    // Game timer
    room.gameTimerInterval = setInterval(() => {
      room.gameTimer--;
      io.to(socket.roomCode).emit('timer-update', { timer: room.gameTimer });
      if (room.gameTimer <= 0) {
        clearInterval(room.gameTimerInterval);
        endGame(socket.roomCode, 'timeout');
      }
    }, 1000);

    console.log(`Game started in ${socket.roomCode} mode=${room.gameMode}`);
  });

  socket.on('player-move', ({ position, rotation }) => {
    const room = rooms.get(socket.roomCode);
    if (!room || room.state !== 'playing') return;
    const p = room.players.find(p => p.id === socket.id);
    if (!p || !p.isAlive) return;
    p.position = position; p.rotation = rotation;
    socket.to(socket.roomCode).emit('player-moved', { playerId: socket.id, position, rotation });

    // Proximity checks
    const cx = position.x, cz = position.z;

    room.gameObjects.forEach(obj => {
      const dist = Math.hypot(obj.x - cx, obj.y - cz);
      if (dist > 2.0) return; // increased pickup radius

      if (obj.type === 'resource' && !obj.collected) {
        obj.collected = true; p.resources++;
        socket.emit('resource-collected', { resourceId: obj.id, resources: p.resources });
        io.to(socket.roomCode).emit('object-state', { id: obj.id, collected: true });
      }
      if (obj.type === 'health' && !obj.collected && p.health < 100) {
        obj.collected = true; p.health = Math.min(100, p.health + obj.amount);
        socket.emit('health-collected', { packId: obj.id, health: p.health });
        io.to(socket.roomCode).emit('object-state', { id: obj.id, collected: true });
      }
      if (obj.type === 'switch' && !obj.activated && p.role !== 'hunter') {
        obj.activated = true; room.activatedSwitches++;
        io.to(socket.roomCode).emit('switch-activated', {
          switchId: obj.id, total: room.activatedSwitches, required: room.requiredSwitches
        });
        if (room.activatedSwitches >= room.requiredSwitches) {
          const exit = room.gameObjects.find(o => o.type === 'exit');
          if (exit) { exit.locked = false; io.to(socket.roomCode).emit('exit-unlocked'); }
        }
      }
      if (obj.type === 'exit' && !obj.locked && p.role !== 'hunter') {
        p.isAlive = false;
        io.to(socket.roomCode).emit('player-escaped', { playerId: socket.id });
        checkWin(socket.roomCode);
      }
      if (obj.type === 'portal') {
        // Debounce portal teleport server-side
        if (!p.lastPortalTime || Date.now() - p.lastPortalTime > 3000) {
          p.lastPortalTime = Date.now();
          socket.emit('portal-teleport', { position: obj.targetPos });
        }
      }
    });

    // Trap check
    room.traps.forEach((trap, i) => {
      if (trap.placedBy === socket.id) return;
      if (Math.hypot(trap.x - cx, trap.z - cz) > 0.9) return;
      room.traps.splice(i, 1);
      p.health -= 30;
      socket.emit('player-hurt', { health: p.health, by: 'trap' });
      io.to(socket.roomCode).emit('trap-triggered', { trapId: trap.id });
      if (p.health <= 0) killPlayer(socket.roomCode, socket.id, trap.placedBy);
    });
  });

  socket.on('catch-survivor', ({ targetId }) => {
    const room = rooms.get(socket.roomCode); if (!room) return;
    const p = room.players.find(p => p.id === socket.id);
    if (!p || !p.isAlive || p.role !== 'hunter') return;

    const target = room.players.find(t => t.id === targetId);
    if (!target || !target.isAlive) return;

    // Validate using a generous latency boundary (4.0 cells)
    const cx = p.position.x, cz = p.position.z !== undefined ? p.position.z : p.position.y;
    const tx = target.position.x, tz = target.position.z !== undefined ? target.position.z : target.position.y;
    const dist = Math.hypot(tx - cx, tz - cz);

    if (dist < 4.0) {
      target.health = 0;
      io.to(socket.roomCode).emit('player-hurt', { playerId: target.id, health: 0, by: p.id });
      killPlayer(socket.roomCode, target.id, p.id);
    }
  });

  socket.on('use-ability', ({ ability, targetId, position }) => {
    const room = rooms.get(socket.roomCode); if (!room) return;
    const p = room.players.find(p => p.id === socket.id); if (!p || !p.isAlive) return;

    switch (ability) {
      case 'trap': {
        const id = `trap_${Date.now()}`;
        room.traps.push({ id, x: position.x, z: position.z, placedBy: socket.id });
        io.to(socket.roomCode).emit('trap-placed', { trapId: id, position, placedBy: socket.id });
        break;
      }
      case 'fake-corpse': {
        const id = `corpse_${Date.now()}`;
        room.fakeCorpses.push({ id, x: position.x, z: position.z });
        io.to(socket.roomCode).emit('fake-corpse', { id, position });
        break;
      }
      case 'disguise': {
        const target = room.players.find(p => p.id === targetId);
        if (target) io.to(socket.roomCode).emit('hunter-disguise', {
          hunterId: socket.id, color: target.color, name: target.name
        });
        break;
      }
      case 'shadow': {
        io.to(socket.roomCode).emit('hunter-shadow', { hunterId: socket.id, active: true });
        setTimeout(() => io.to(socket.roomCode).emit('hunter-shadow', { hunterId: socket.id, active: false }), 6000);
        break;
      }
      case 'vent': {
        const freeCells = [];
        for (let y = 2; y < MAZE_H - 2; y++)
          for (let x = 2; x < MAZE_W - 2; x++) freeCells.push({ x, y });
        const dest = freeCells[Math.floor(Math.random() * freeCells.length)];
        socket.emit('vent-teleport', { position: { x: dest.x, z: dest.y } });
        break;
      }
      case 'fake-footsteps': {
        io.to(socket.roomCode).emit('fake-footsteps', { position });
        break;
      }
      case 'attack': {
        if (!targetId) break;
        const target = room.players.find(p => p.id === targetId);
        if (!target || !target.isAlive) break;
        const dmg = p.role === 'hunter' ? 40 : 15;
        target.health -= dmg;
        io.to(socket.roomCode).emit('player-hurt', { playerId: targetId, health: target.health, by: socket.id });
        if (target.health <= 0) killPlayer(socket.roomCode, targetId, socket.id);
        break;
      }
    }
  });

  socket.on('chat', ({ message }) => {
    const room = rooms.get(socket.roomCode); if (!room) return;
    const p = room.players.find(p => p.id === socket.id); if (!p) return;
    io.to(socket.roomCode).emit('chat', { name: p.name, message: message.slice(0, 120), color: p.color });
  });

  socket.on('disconnect', () => {
    const room = rooms.get(socket.roomCode); if (!room) return;
    room.players = room.players.filter(p => p.id !== socket.id);
    io.to(socket.roomCode).emit('player-left', { playerId: socket.id });
    if (!room.players.length) {
      if (room.fogTimer) clearInterval(room.fogTimer);
      if (room.gameTimerInterval) clearInterval(room.gameTimerInterval);
      rooms.delete(socket.roomCode);
    } else if (room.hostId === socket.id) {
      room.hostId = room.players[0].id;
      io.to(socket.roomCode).emit('host-changed', { hostId: room.hostId });
    }
    if (room.state === 'playing') checkWin(socket.roomCode);
    console.log('- disconnect', socket.id);
  });
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => console.log(`🎮  Maze Game → http://localhost:${PORT}`));