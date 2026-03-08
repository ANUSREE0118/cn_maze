'use strict';
// ═══════════════════════════════════════════════════════════════════════════════
//  LABYRINTH — 3D Multiplayer Maze  |  game.js
// ═══════════════════════════════════════════════════════════════════════════════

// ─── A-Frame Custom Components ─────────────────────────────────────────────────

// Flashlight pulse
AFRAME.registerComponent('torch-flicker', {
  tick(time) {
    const f = 1.8 + Math.sin(time * 0.002) * 0.2;
    this.el.setAttribute('light', 'intensity', Math.max(0.5, f));
    // Color set elsewhere
  }
});

// Billboard (always face camera)
AFRAME.registerComponent('billboard', {
  tick() {
    const cam = document.querySelector('#player-camera');
    if (!cam) return;
    const cPos = new THREE.Vector3();
    cam.object3D.getWorldPosition(cPos);
    this.el.object3D.lookAt(cPos);
  }
});

// ─── Texture Generators ────────────────────────────────────────────────────────

function makeWallTexture() {
  const c = document.createElement('canvas'); c.width = c.height = 256;
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#0a0a1a'; ctx.fillRect(0, 0, 256, 256);
  // Grid lines
  ctx.strokeStyle = '#2233aa'; ctx.lineWidth = 4;
  ctx.strokeRect(0, 0, 256, 256);
  // Hexagons or just nice sci-fi panels
  ctx.fillStyle = '#111122';
  ctx.fillRect(16, 16, 224, 224);
  // Glowing stripe
  ctx.fillStyle = '#00ffff';
  ctx.fillRect(0, 120, 256, 16);
  return c.toDataURL();
}

function makeFloorTexture() {
  const c = document.createElement('canvas'); c.width = c.height = 256;
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#050510'; ctx.fillRect(0, 0, 256, 256);
  ctx.strokeStyle = '#00ffff'; ctx.lineWidth = 2;
  const tS = 64;
  for (let i = 0; i <= 4; i++) {
    ctx.beginPath(); ctx.moveTo(i * tS, 0); ctx.lineTo(i * tS, 256); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(0, i * tS); ctx.lineTo(256, i * tS); ctx.stroke();
  }
  return c.toDataURL();
}

function makeCeilingTexture() {
  const c = document.createElement('canvas'); c.width = c.height = 256;
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#000000'; ctx.fillRect(0, 0, 256, 256);
  ctx.strokeStyle = '#222222'; ctx.lineWidth = 2;
  ctx.strokeRect(0, 0, 256, 256);
  return c.toDataURL();
}

// ═══════════════════════════════════════════════════════════════════════════════
//  MazeGame Class
// ═══════════════════════════════════════════════════════════════════════════════

class MazeGame {
  constructor() {
    this.socket = io();
    this.playerId = null;
    this.roomCode = null;
    this.isHost = false;
    this.playerName = '';
    this.role = null;
    this.myColor = '#ffffff';
    this.maze = null;
    this.mazeW = 17;
    this.mazeH = 17;
    this.CELL = 3;       // world units per cell
    this.WALL_H = 3.2;
    this.WALL_T = 0.25;
    this.players = new Map();   // id → playerData
    this.avatarEls = new Map();   // id → a-entity
    this.gameObjects = [];
    this.objectEls = new Map();
    this.traps = [];
    this.isAlive = true;
    this.myHealth = 100;
    this.myResources = 0;
    this.fogLevel = 0;
    this.gameMode = 'timer';
    this.timerSeconds = 300;
    this.activatedSwitches = 0;
    this.requiredSwitches = 3;
    this.exitUnlocked = false;
    this.inShadowMode = false;
    this.keys = {};
    this.velocity = { x: 0, z: 0 };
    this.lastPosSent = 0;
    this.lastFootstep = 0;
    this.selectedMode = 'timer';
    this.sceneReady = false;
    this.wallTexSrc = null;
    this.floorTexSrc = null;
    this.ceilTexSrc = null;
    this.hudPlayers = new Map();
    this._abilityCooldowns = {};
    this._chatVisible = false;
    this._damageFlash = null;

    this._setupSocket();
    this._setupUI();
    this._setupKeyboard();
    this._createDamageFlash();
  }

  // ─── Socket Events ──────────────────────────────────────────────────────────

  _setupSocket() {
    const s = this.socket;

    s.on('room-created', d => {
      this.playerId = d.playerId;
      this.roomCode = d.roomCode;
      this.isHost = true;
      this.myColor = d.player.color;
      this.players.set(d.playerId, d.player);
      this._showWaiting(d.roomCode, [d.player]);
    });

    s.on('room-joined', d => {
      this.playerId = d.playerId;
      this.roomCode = d.roomCode;
      this.myColor = d.player.color;
      d.players.forEach(p => this.players.set(p.id, p));
      this._showWaiting(d.roomCode, d.players);
    });

    s.on('player-joined', d => {
      this.players.set(d.player.id, d.player);
      this._refreshLobbyList();
      this._addChat(null, `${d.player.name} joined`, '#888');
    });

    s.on('player-left', d => {
      const p = this.players.get(d.playerId);
      if (p) this._addChat(null, `${p.name} left`, '#888');
      this.players.delete(d.playerId);
      this._refreshLobbyList();
      this._removeAvatar(d.playerId);
      this._removeHudPlayer(d.playerId);
    });

    s.on('player-ready-update', d => {
      const p = this.players.get(d.playerId);
      if (p) p.isReady = d.isReady;
      this._refreshLobbyList();
    });

    s.on('game-mode-changed', d => {
      this.gameMode = d.mode;
      this.selectedMode = d.mode;
      document.getElementById('mode-badge-lobby').textContent = this._modeName(d.mode);
      document.querySelectorAll('.mode-card').forEach(c =>
        c.classList.toggle('active', c.dataset.mode === d.mode));
    });

    s.on('host-changed', d => {
      this.isHost = d.hostId === this.playerId;
      document.getElementById('start-btn').classList.toggle('hidden', !this.isHost);
    });

    s.on('error', d => this._showError(d.message));

    s.on('game-started', d => {
      this.maze = d.maze;
      this.mazeW = d.mazeW;
      this.mazeH = d.mazeH;
      this.gameMode = d.gameMode;
      this.gameObjects = d.gameObjects;
      d.players.forEach(p => this.players.set(p.id, p));
      this._initGame();
    });

    s.on('role-assigned', d => {
      this.role = d.role;
      this.myColor = d.color;
      const badge = document.getElementById('role-badge');
      if (d.role === 'hunter') {
        badge.textContent = '🗡 HUNTER';
        badge.className = 'role-badge hunter';
        document.getElementById('ability-bar').classList.remove('hidden');
        this._addChat(null, 'You are the HUNTER. Eliminate all survivors!', '#c88aff');
      } else {
        badge.textContent = '🏃 SURVIVOR';
        badge.className = 'role-badge survivor';
        this._addChat(null, 'You are a SURVIVOR. Escape or outlast the Hunter!', '#44ff88');
      }
    });

    s.on('player-moved', d => {
      const p = this.players.get(d.playerId);
      if (p) { p.position = d.position; p.rotation = d.rotation; }
      this._updateAvatarPose(d.playerId, d.position, d.rotation);
    });

    s.on('fog-update', d => {
      this.fogLevel = d.fogLevel;
      this._applyFog(d.fogLevel);
      sfx.fogThicken();
      this._updateFogHUD(d.fogLevel);
    });

    s.on('timer-update', d => {
      this.timerSeconds = d.timer;
      this._updateTimer(d.timer);
    });

    s.on('player-hurt', d => {
      if (d.playerId === this.playerId || (!d.playerId && d.health !== undefined)) {
        this.myHealth = d.health;
        this._flashDamage();
        sfx.playerHurt();
        this._updateHudPlayer(this.playerId);
      }
      if (d.playerId) this._updateHudPlayer(d.playerId);
    });

    s.on('resource-collected', d => {
      this.myResources = d.resources;
      document.getElementById('resource-count').textContent = d.resources;
      sfx.pickup();
      this._pulseHUD('resource-bar');
    });

    s.on('health-collected', d => {
      this.myHealth = d.health;
      sfx.pickup();
      this._updateHudPlayer(this.playerId);
    });

    s.on('object-state', d => {
      // Keep local state in sync to stop interact hints
      const obj = this.gameObjects.find(o => o.id === d.id);
      if (obj) obj.collected = d.collected;

      const el = this.objectEls.get(d.id);
      if (el && d.collected) {
        el.setAttribute('visible', false);
        this._spawnCollectEffect(el.object3D.position);
      }
    });

    s.on('switch-activated', d => {
      this.activatedSwitches = d.total;
      this.requiredSwitches = d.required;
      sfx.switchActivate();
      const el = this.objectEls.get(d.switchId);
      if (el) el.setAttribute('material', 'color: #44ff88; emissive: #22ff44; emissiveIntensity: 1');
      this._addChat(null, `Switch activated! (${d.total}/${d.required})`, '#44ffcc');
    });

    s.on('exit-unlocked', () => {
      this.exitUnlocked = true;
      sfx.exitUnlocked();
      const exit = this.gameObjects.find(o => o.type === 'exit');
      if (exit) {
        const el = this.objectEls.get(exit.id);
        if (el) {
          el.setAttribute('material', 'color: #44ff88; emissive: #22aa55; emissiveIntensity: 1.5');
          el.querySelector('[light]')?.setAttribute('light', 'color: #44ff88; intensity: 3');
        }
      }
      this._addChat(null, '🚪 EXIT UNLOCKED!', '#44ff88');
    });

    s.on('player-escaped', d => {
      const p = this.players.get(d.playerId);
      const name = d.playerId === this.playerId ? 'You' : (p?.name || 'A survivor');
      this._addChat(null, `${name} escaped!`, '#44ff88');
      if (d.playerId === this.playerId) sfx.escaped();
      const hudP = document.querySelector(`[data-pid="${d.playerId}"]`);
      if (hudP) hudP.querySelector('.hud-player-name').textContent += ' 🚪';
    });

    s.on('player-killed', d => {
      const p = this.players.get(d.playerId);
      if (p) { p.isAlive = false; }
      const name = d.playerId === this.playerId ? 'You were' : `${p?.name || '?'} was`;
      const by = this.players.get(d.killedBy)?.name || 'the Hunter';
      this._addChat(null, `💀 ${name} eliminated by ${by}`, '#ff4444');
      sfx.hunterKill();
      if (d.playerId === this.playerId) {
        this.isAlive = false;
        this._onDeath();
      }
      this._markHudPlayerDead(d.playerId);
      this._greyAvatar(d.playerId);
    });

    s.on('trap-placed', d => {
      if (d.placedBy !== this.playerId) {
        this.traps.push(d);
        this._createTrapEl(d);
      }
    });

    s.on('trap-triggered', d => {
      const el = document.getElementById(`trap-${d.trapId}`);
      if (el) {
        el.setAttribute('material', 'color: #ff0000; emissive: #ff0000; emissiveIntensity: 3');
        setTimeout(() => el.parentNode?.removeChild(el), 400);
      }
    });

    s.on('fake-corpse', d => this._createFakeCorpseEl(d));

    s.on('hunter-shadow', d => {
      const av = this.avatarEls.get(d.hunterId);
      if (av) {
        av.querySelectorAll('[data-part]').forEach(el => {
          el.setAttribute('material',
            d.active ? 'color: #4a0080; opacity: 0.45; transparent: true' : null
          );
          if (!d.active) {
            const p = this.players.get(d.hunterId);
            el.setAttribute('material', `color: ${p?.color || '#ff4444'}`);
          }
        });
      }
    });

    s.on('hunter-disguise', d => {
      const av = this.avatarEls.get(d.hunterId);
      if (av) {
        av.querySelectorAll('[data-part]').forEach(el =>
          el.setAttribute('material', `color: ${d.color}`)
        );
        const nameTag = av.querySelector('[data-nametag]');
        if (nameTag) nameTag.setAttribute('value', d.name);
      }
    });

    s.on('fake-footsteps', () => {
      sfx.footsteps_fake();
      this._addChat(null, '👣 Footsteps heard nearby…', '#ffaa44');
    });

    s.on('vent-teleport', d => {
      this._teleport(d.position.x * this.CELL + this.CELL * 0.5, d.position.z * this.CELL + this.CELL * 0.5);
      sfx.ventTeleport();
    });

    s.on('portal-teleport', d => {
      this._teleport(d.position.x * this.CELL + this.CELL * 0.5, d.position.z * this.CELL + this.CELL * 0.5);
      sfx.switchActivate();
      this._addChat(null, '🌀 You entered a portal!', '#aa55ff');
      // small delay before allowing movement again
      setTimeout(() => { this.lastPosSent = 0; }, 100);
    });

    s.on('chat', d => this._addChat(d.name, d.message, d.color));

    s.on('game-over', d => this._onGameOver(d));
  }

  // ─── UI Setup ───────────────────────────────────────────────────────────────

  _setupUI() {
    document.getElementById('player-name').addEventListener('keydown', e => {
      if (e.key === 'Enter') this.showCreateJoin('create');
    });
    document.getElementById('room-code-input').addEventListener('input', e => {
      e.target.value = e.target.value.toUpperCase();
    });
    document.getElementById('room-code-input').addEventListener('keydown', e => {
      if (e.key === 'Enter') this.confirmRoom();
    });
  }

  _setupKeyboard() {
    document.addEventListener('keydown', e => {
      this.keys[e.code] = true;
      if (e.code === 'KeyT' && !this._chatVisible && document.getElementById('hud').style.display !== 'none') {
        this._openChat(); e.preventDefault();
      }
      if (e.code === 'Escape') {
        if (this._chatVisible) this._closeChat();
        else document.exitPointerLock?.();
      }
      if (e.code === 'KeyE') this._tryInteract();

      // Ability hotkeys
      if (this.role === 'hunter' && this.isAlive) {
        const map = { Digit1: 'trap', Digit2: 'fake-corpse', Digit3: 'shadow', Digit4: 'vent', Digit5: 'fake-footsteps' };
        if (map[e.code]) { e.preventDefault(); this.useAbility(map[e.code]); }
      }
    });
    document.addEventListener('keyup', e => { this.keys[e.code] = false; });
  }

  _createDamageFlash() {
    const d = document.createElement('div');
    d.id = 'damage-flash';
    document.body.appendChild(d);
    this._damageFlash = d;
  }

  // ─── Lobby UI Methods ───────────────────────────────────────────────────────

  showCreateJoin(mode) {
    const name = document.getElementById('player-name').value.trim();
    if (!name) { this._showError('Enter your name first'); return; }
    this.playerName = name;

    const createJoin = document.getElementById('create-join-section');
    const nameSection = document.getElementById('name-section');
    const joinPanel = document.getElementById('join-panel');
    const modePanel = document.getElementById('mode-panel');
    const confirmBtn = document.getElementById('confirm-btn');

    nameSection.classList.add('hidden');
    createJoin.classList.remove('hidden');
    this._pendingAction = mode;

    if (mode === 'join') {
      joinPanel.classList.remove('hidden');
      modePanel.classList.add('hidden');
      confirmBtn.textContent = 'Join';
    } else {
      joinPanel.classList.add('hidden');
      modePanel.classList.remove('hidden');
      confirmBtn.textContent = 'Create';
    }
  }

  confirmRoom() {
    if (this._pendingAction === 'join') {
      const code = document.getElementById('room-code-input').value.trim().toUpperCase();
      if (!code || code.length < 4) { this._showError('Enter a valid room code'); return; }
      this.socket.emit('join-room', { roomCode: code, playerName: this.playerName });
    } else {
      this.socket.emit('create-room', { playerName: this.playerName });
    }
  }

  selectMode(el) {
    document.querySelectorAll('.mode-card').forEach(c => c.classList.remove('active'));
    el.classList.add('active');
    this.selectedMode = el.dataset.mode;
    if (this.roomCode) this.socket.emit('set-game-mode', { mode: this.selectedMode });
  }

  toggleReady() {
    this.socket.emit('player-ready');
    const btn = document.getElementById('ready-btn');
    btn.classList.toggle('ready');
    btn.textContent = btn.classList.contains('ready') ? '✓ Ready' : 'Ready Up';
  }

  startGame() {
    this.socket.emit('start-game');
  }

  _showWaiting(code, players) {
    document.getElementById('create-join-section').classList.add('hidden');
    document.getElementById('name-section').classList.add('hidden');
    document.getElementById('waiting-section').classList.remove('hidden');
    document.getElementById('room-code-display').textContent = code;
    players.forEach(p => this.players.set(p.id, p));
    this._refreshLobbyList();
    const startBtn = document.getElementById('start-btn');
    startBtn.classList.toggle('hidden', !this.isHost);
    if (this.isHost) {
      this.socket.emit('set-game-mode', { mode: this.selectedMode });
    }
  }

  _refreshLobbyList() {
    const list = document.getElementById('player-list-lobby');
    list.innerHTML = '';
    this.players.forEach(p => {
      const div = document.createElement('div');
      div.className = 'player-entry';
      const isMe = p.id === this.playerId;
      const isH = p.id === (this.isHost ? this.playerId : null);
      div.innerHTML = `
        <div class="player-dot" style="background:${p.color}"></div>
        <span class="player-entry-name">${p.name}${isMe ? ' (you)' : ''}${this.isHost && isMe ? ' 👑' : ''}</span>
        <span class="player-entry-ready">${p.isReady ? '✅' : '⬜'}</span>
      `;
      list.appendChild(div);
    });
  }

  _showError(msg) {
    const t = document.getElementById('error-toast');
    t.textContent = msg; t.classList.remove('hidden');
    setTimeout(() => t.classList.add('hidden'), 3500);
  }

  _modeName(mode) {
    return { timer: 'Timer Mode', 'switch-exit': 'Switch Exit', 'resource-management': 'Resources', 'battle-royale': 'Battle Royale' }[mode] || mode;
  }

  // ─── Game Init ──────────────────────────────────────────────────────────────

  _initGame() {
    // Hide lobby, show HUD
    document.getElementById('lobby').classList.add('hidden');
    document.getElementById('hud').classList.remove('hidden');
    document.getElementById('game-scene').classList.remove('hidden');

    // Show relevant HUD elements
    document.getElementById('hud-mode').textContent = this._modeName(this.gameMode);

    // Always show point/resource collector
    document.getElementById('resource-bar').classList.remove('hidden');

    if (this.gameMode === 'sound-detection')
      document.getElementById('sound-meter').classList.remove('hidden');

    // Force A-Frame resize
    setTimeout(() => {
      const scene = document.querySelector('a-scene');
      if (scene && scene.resize) scene.resize();
      window.dispatchEvent(new Event('resize'));
    }, 50);

    // Wait for A-Frame scene to be ready
    const scene = document.querySelector('a-scene');
    if (scene.hasLoaded) { this._buildScene(); }
    else { scene.addEventListener('loaded', () => this._buildScene()); }
  }

  _buildScene() {
    this.sceneReady = true;

    // Generate textures
    this._injectTextures();

    // Build maze
    this._buildMaze();

    // Create floor & ceiling
    this._buildFloor();
    this._buildCeiling();

    // Create game objects
    this.gameObjects.forEach(obj => this._createObjectEl(obj));

    // Create player avatars
    this.players.forEach((p, id) => {
      const isSelf = id === this.playerId;
      this._createAvatar(p, isSelf);
      if (!isSelf) this._addHudPlayer(p);
    });

    // Add self to HUD
    const me = this.players.get(this.playerId);
    if (me) this._addHudPlayer(me);

    // Place camera at spawn
    const me2 = this.players.get(this.playerId);
    if (me2) {
      const wx = me2.position.x * this.CELL + this.CELL * 0.5;
      const wz = me2.position.y * this.CELL + this.CELL * 0.5;
      const rig = document.getElementById('camera-rig');
      rig.setAttribute('position', `${wx} 0 ${wz}`);
    }

    // Start ambient sounds
    sfx.startAmbient();

    // Add torch flicker
    document.getElementById('torch-light').setAttribute('torch-flicker', '');

    // Start game loop
    this._gameLoop();
  }

  // ─── Texture Injection ──────────────────────────────────────────────────────

  _injectTextures() {
    // Set material src URL directly to the generated data URI
    this.wallTexSrc = `url(${makeWallTexture()})`;
    this.floorTexSrc = `url(${makeFloorTexture()})`;
    this.ceilTexSrc = `url(${makeCeilingTexture()})`;
  }

  // ─── Maze Building ──────────────────────────────────────────────────────────

  _buildMaze() {
    const container = document.getElementById('maze-container');
    const C = this.CELL, H = this.WALL_H, T = this.WALL_T;

    for (let y = 0; y < this.mazeH; y++) {
      for (let x = 0; x < this.mazeW; x++) {
        const cell = this.maze[y][x];
        const cx = x * C, cz = y * C;

        if (cell.top) this._addWall(container, cx + C / 2, H / 2, cz, C + T, H, T);
        if (cell.left) this._addWall(container, cx, H / 2, cz + C / 2, T, H, C + T);
        if (x === this.mazeW - 1 && cell.right)
          this._addWall(container, cx + C, H / 2, cz + C / 2, T, H, C + T);
        if (y === this.mazeH - 1 && cell.bottom)
          this._addWall(container, cx + C / 2, H / 2, cz + C, C + T, H, T);
      }
    }
  }

  _addWall(parent, x, y, z, w, h, d) {
    const el = document.createElement('a-box');
    el.setAttribute('position', `${x} ${y} ${z}`);
    el.setAttribute('width', w); el.setAttribute('height', h); el.setAttribute('depth', d);
    el.setAttribute('material', `src: ${this.wallTexSrc}; roughness: 0.95; metalness: 0.05; repeat: ${w > d ? Math.ceil(w / 2) : 1} ${Math.ceil(h / 2)}; color: #c89050; shadow`);
    el.setAttribute('shadow', 'cast: true; receive: true');
    parent.appendChild(el);
  }

  _buildFloor() {
    const container = document.getElementById('maze-container');
    const totalW = this.mazeW * this.CELL, totalH = this.mazeH * this.CELL;
    const floor = document.createElement('a-plane');
    floor.setAttribute('position', `${totalW / 2} 0 ${totalH / 2}`);
    floor.setAttribute('rotation', '-90 0 0');
    floor.setAttribute('width', totalW + 2); floor.setAttribute('height', totalH + 2);
    floor.setAttribute('material', `src: ${this.floorTexSrc}; roughness: 0.4; metalness: 0.4; repeat: ${this.mazeW} ${this.mazeH}; color: #ffffff`);
    floor.setAttribute('shadow', 'receive: true');
    container.appendChild(floor);
  }

  _buildCeiling() {
    const container = document.getElementById('maze-container');
    const totalW = this.mazeW * this.CELL, totalH = this.mazeH * this.CELL;
    const ceil = document.createElement('a-plane');
    ceil.setAttribute('position', `${totalW / 2} ${this.WALL_H} ${totalH / 2}`);
    ceil.setAttribute('rotation', '90 0 0');
    ceil.setAttribute('width', totalW + 2); ceil.setAttribute('height', totalH + 2);
    ceil.setAttribute('material', `src: ${this.ceilTexSrc}; roughness: 1; color: #ffffff; repeat: ${this.mazeW} ${this.mazeH}`);
    container.appendChild(ceil);

    // Scattered ceiling torches
    for (let y = 2; y < this.mazeH; y += 4) {
      for (let x = 2; x < this.mazeW; x += 4) {
        const cell = this.maze[y] && this.maze[y][x];
        if (!cell) continue;
        const wx = x * this.CELL + this.CELL * 0.5;
        const wz = y * this.CELL + this.CELL * 0.5;
        const light = document.createElement('a-entity');
        light.setAttribute('position', `${wx} ${this.WALL_H - 0.1} ${wz}`);
        light.setAttribute('light', `type: point; color: #00aaff; intensity: 1.0; distance: ${this.CELL * 3}; decay: 2`);
        container.appendChild(light);
      }
    }
  }

  // ─── Game Objects ───────────────────────────────────────────────────────────

  _createObjectEl(obj) {
    const container = document.getElementById('objects-container');
    const wx = obj.x * this.CELL + this.CELL * 0.5;
    const wz = obj.y * this.CELL + this.CELL * 0.5;
    let el;

    switch (obj.type) {
      case 'resource': {
        el = document.createElement('a-entity');
        el.setAttribute('position', `${wx} 0.7 ${wz}`);
        const gem = document.createElement('a-dodecahedron');
        gem.setAttribute('radius', '0.25');
        gem.setAttribute('material', 'color: #44aaff; emissive: #2266aa; emissiveIntensity: 1.5; metalness: 0.8; roughness: 0.1');
        gem.setAttribute('animation', 'property: rotation; to: 0 360 0; loop: true; dur: 3000; easing: linear');
        gem.setAttribute('animation__bob', 'property: position; to: 0 0.15 0; dir: alternate; loop: true; dur: 1500; easing: easeInOutSine');
        el.appendChild(gem);
        const glow = document.createElement('a-entity');
        glow.setAttribute('light', 'type: point; color: #4488ff; intensity: 0.8; distance: 3; decay: 2');
        el.appendChild(glow);
        break;
      }
      case 'health': {
        el = document.createElement('a-entity');
        el.setAttribute('position', `${wx} 0.7 ${wz}`);
        const cross = document.createElement('a-box');
        cross.setAttribute('width', '0.5'); cross.setAttribute('height', '0.12'); cross.setAttribute('depth', '0.12');
        cross.setAttribute('material', 'color: #ff3333; emissive: #aa1111; emissiveIntensity: 1');
        const cross2 = document.createElement('a-box');
        cross2.setAttribute('width', '0.12'); cross2.setAttribute('height', '0.5'); cross2.setAttribute('depth', '0.12');
        cross2.setAttribute('material', 'color: #ff3333; emissive: #aa1111; emissiveIntensity: 1');
        el.appendChild(cross); el.appendChild(cross2);
        el.setAttribute('animation', 'property: rotation; to: 0 360 0; loop: true; dur: 4000; easing: linear');
        const glow2 = document.createElement('a-entity');
        glow2.setAttribute('light', 'type: point; color: #ff3333; intensity: 0.6; distance: 2.5; decay: 2');
        el.appendChild(glow2);
        break;
      }
      case 'switch': {
        el = document.createElement('a-entity');
        el.setAttribute('position', `${wx} 1.2 ${wz}`);
        const panel = document.createElement('a-box');
        panel.setAttribute('width', '0.4'); panel.setAttribute('height', '0.4'); panel.setAttribute('depth', '0.1');
        panel.setAttribute('material', 'color: #ff8800; emissive: #aa5500; emissiveIntensity: 0.8');
        el.appendChild(panel);
        const indicator = document.createElement('a-sphere');
        indicator.setAttribute('radius', '0.08');
        indicator.setAttribute('position', '0 0 0.1');
        indicator.setAttribute('material', 'color: #ffdd00; emissive: #ffbb00; emissiveIntensity: 2');
        indicator.setAttribute('animation', 'property: material.emissiveIntensity; to: 0.5; dir: alternate; loop: true; dur: 1000');
        el.appendChild(indicator);
        const glow3 = document.createElement('a-entity');
        glow3.setAttribute('light', 'type: point; color: #ff8800; intensity: 0.8; distance: 3; decay: 2');
        el.appendChild(glow3);
        break;
      }
      case 'exit': {
        el = document.createElement('a-entity');
        el.setAttribute('position', `${wx} ${this.WALL_H / 2} ${wz}`);
        const gate = document.createElement('a-box');
        gate.setAttribute('width', String(this.CELL * 0.6));
        gate.setAttribute('height', String(this.WALL_H * 0.85));
        gate.setAttribute('depth', '0.3');
        gate.setAttribute('material', 'color: #334455; emissive: #112233; emissiveIntensity: 0.5; opacity: 0.85; transparent: true');
        el.appendChild(gate);
        const exitGlow = document.createElement('a-entity');
        exitGlow.setAttribute('light', 'type: point; color: #3355ff; intensity: 1; distance: 5; decay: 2');
        el.appendChild(exitGlow);
        // EXIT text
        const txt = document.createElement('a-text');
        txt.setAttribute('value', 'EXIT\nLOCKED');
        txt.setAttribute('align', 'center');
        txt.setAttribute('color', '#ff4444');
        txt.setAttribute('position', '0 0 0.2');
        txt.setAttribute('scale', '1.5 1.5 1.5');
        el.appendChild(txt);
        el.setAttribute('data-exit', 'true');
        break;
      }
      case 'portal': {
        el = document.createElement('a-entity');
        el.setAttribute('position', `${wx} 1.5 ${wz}`);

        const ring = document.createElement('a-torus');
        ring.setAttribute('radius', '0.8'); ring.setAttribute('radius-tubular', '0.05');
        ring.setAttribute('material', 'color: #aa55ff; emissive: #8833ff; emissiveIntensity: 2');
        ring.setAttribute('animation', 'property: rotation; to: 0 360 0; loop: true; dur: 4000; easing: linear');
        el.appendChild(ring);

        const innerGlow = document.createElement('a-sphere');
        innerGlow.setAttribute('radius', '0.7');
        innerGlow.setAttribute('material', 'color: #aa55ff; opacity: 0.3; transparent: true; emissive: #aa55ff');
        innerGlow.setAttribute('animation', 'property: material.opacity; to: 0.6; dir: alternate; loop: true; dur: 800');
        el.appendChild(innerGlow);

        const pLight = document.createElement('a-entity');
        pLight.setAttribute('light', 'type: point; color: #aa55ff; intensity: 1.5; distance: 4; decay: 2');
        el.appendChild(pLight);
        break;
      }
    }

    if (el) {
      el.setAttribute('data-obj-id', obj.id);
      container.appendChild(el);
      this.objectEls.set(obj.id, el);
    }
  }

  // ─── Player Avatars ─────────────────────────────────────────────────────────

  _createAvatar(player, isSelf) {
    if (isSelf) return; // Self is the camera
    const container = document.getElementById('players-container');
    const wx = player.position.x * this.CELL + this.CELL * 0.5;
    const wz = player.position.y * this.CELL + this.CELL * 0.5;
    const color = player.color;

    const root = document.createElement('a-entity');
    root.setAttribute('position', `${wx} 0 ${wz}`);
    root.setAttribute('id', `avatar-${player.id}`);
    root.setAttribute('data-player-id', player.id);

    // Body (torso)
    const body = document.createElement('a-cylinder');
    body.setAttribute('height', '1.0'); body.setAttribute('radius', '0.28');
    body.setAttribute('position', '0 0.8 0');
    body.setAttribute('material', `color: ${color}; roughness: 0.8; metalness: 0.1`);
    body.setAttribute('data-part', 'body'); root.appendChild(body);

    // Head
    const head = document.createElement('a-sphere');
    head.setAttribute('radius', '0.22');
    head.setAttribute('position', '0 1.52 0');
    head.setAttribute('material', `color: ${this._skinTone()}; roughness: 0.7`);
    head.setAttribute('data-part', 'head'); root.appendChild(head);

    // Eyes
    [-0.08, 0.08].forEach(ox => {
      const eye = document.createElement('a-sphere');
      eye.setAttribute('radius', '0.045');
      eye.setAttribute('position', `${ox} 1.56 0.19`);
      eye.setAttribute('material', 'color: #111111'); root.appendChild(eye);
      const pupil = document.createElement('a-sphere');
      pupil.setAttribute('radius', '0.025');
      pupil.setAttribute('position', `${ox} 1.56 0.23`);
      pupil.setAttribute('material', `color: ${color}; emissive: ${color}; emissiveIntensity: 0.5`);
      root.appendChild(pupil);
    });

    // Legs
    [-0.12, 0.12].forEach(lx => {
      const leg = document.createElement('a-cylinder');
      leg.setAttribute('height', '0.7'); leg.setAttribute('radius', '0.1');
      leg.setAttribute('position', `${lx} 0.25 0`);
      leg.setAttribute('material', `color: ${this._darken(color)}; roughness: 0.8`);
      leg.setAttribute('data-part', 'leg'); root.appendChild(leg);
    });

    // Arms
    [-0.4, 0.4].forEach(ax => {
      const arm = document.createElement('a-cylinder');
      arm.setAttribute('height', '0.6'); arm.setAttribute('radius', '0.08');
      arm.setAttribute('position', `${ax} 0.9 0`);
      arm.setAttribute('rotation', '0 0 20');
      arm.setAttribute('material', `color: ${color}; roughness: 0.8`);
      arm.setAttribute('data-part', 'arm'); root.appendChild(arm);
    });

    // Name tag
    const nameTag = document.createElement('a-text');
    nameTag.setAttribute('value', player.name);
    nameTag.setAttribute('align', 'center');
    nameTag.setAttribute('color', '#ffffff');
    nameTag.setAttribute('position', '0 2.05 0');
    nameTag.setAttribute('scale', '2 2 2');
    nameTag.setAttribute('data-nametag', 'true');
    nameTag.setAttribute('billboard', '');
    nameTag.setAttribute('look-at', '#player-camera');
    root.appendChild(nameTag);

    // Role indicator (crown for hunter)
    if (player.role === 'hunter') {
      const crown = document.createElement('a-entity');
      crown.setAttribute('position', '0 1.85 0');
      const crownSphere = document.createElement('a-sphere');
      crownSphere.setAttribute('radius', '0.08');
      crownSphere.setAttribute('material', 'color: #9b30ff; emissive: #7b10dd; emissiveIntensity: 2');
      crownSphere.setAttribute('animation', 'property: material.emissiveIntensity; to: 0.5; dir: alternate; loop: true; dur: 800');
      crown.appendChild(crownSphere);
      root.appendChild(crown);
    }

    container.appendChild(root);
    this.avatarEls.set(player.id, root);
  }

  _skinTone() {
    const tones = ['#f5cba7', '#e8b089', '#c68642', '#8d5524', '#f0d9b5'];
    return tones[Math.floor(Math.random() * tones.length)];
  }

  _darken(hex) {
    try {
      const r = parseInt(hex.slice(1, 3), 16), g = parseInt(hex.slice(3, 5), 16), b = parseInt(hex.slice(5, 7), 16);
      return `rgb(${Math.floor(r * 0.5)},${Math.floor(g * 0.5)},${Math.floor(b * 0.5)})`;
    } catch { return '#333'; }
  }

  _updateAvatarPose(id, position, rotation) {
    const el = this.avatarEls.get(id);
    if (!el) return;
    const wx = position.x * this.CELL + this.CELL * 0.5;
    const wz = position.z * this.CELL + this.CELL * 0.5;
    el.setAttribute('position', `${wx} 0 ${wz}`);
    el.setAttribute('rotation', `0 ${(rotation || 0) * (180 / Math.PI)} 0`);

    // Leg bob animation
    const legEls = el.querySelectorAll('[data-part="leg"]');
    const t = Date.now() * 0.006;
    if (legEls[0]) legEls[0].setAttribute('rotation', `${Math.sin(t) * 20} 0 0`);
    if (legEls[1]) legEls[1].setAttribute('rotation', `${-Math.sin(t) * 20} 0 0`);
  }

  _removeAvatar(id) {
    const el = this.avatarEls.get(id);
    if (el) { el.parentNode?.removeChild(el); this.avatarEls.delete(id); }
  }

  _greyAvatar(id) {
    const el = this.avatarEls.get(id);
    if (!el) return;
    el.querySelectorAll('[data-part]').forEach(p =>
      p.setAttribute('material', 'color: #444444; opacity: 0.5; transparent: true')
    );
  }

  // ─── Movement & Collision ───────────────────────────────────────────────────

  _gameLoop() {
    const loop = () => {
      if (this.sceneReady && this.isAlive) {
        this._processMovement();
        this._checkInteractHint();
        this._updateMinimap();
        this._checkCatch();
      }
      requestAnimationFrame(loop);
    };
    requestAnimationFrame(loop);
  }

  _updateMinimap() {
    if (!this.maze || !this.sceneReady) return;
    const canvas = document.getElementById('minimap-canvas');
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    const w = canvas.width, h = canvas.height;

    // Clear
    ctx.fillStyle = 'rgba(10, 6, 18, 0.95)';
    ctx.fillRect(0, 0, w, h);

    const cw = w / this.mazeW;
    const ch = h / this.mazeH;

    // Draw maze
    ctx.strokeStyle = '#c8860a';
    ctx.lineWidth = 1;
    for (let y = 0; y < this.mazeH; y++) {
      for (let x = 0; x < this.mazeW; x++) {
        const cell = this.maze[y]?.[x];
        if (!cell) continue;
        if (cell.top) { ctx.beginPath(); ctx.moveTo(x * cw, y * ch); ctx.lineTo((x + 1) * cw, y * ch); ctx.stroke(); }
        if (cell.left) { ctx.beginPath(); ctx.moveTo(x * cw, y * ch); ctx.lineTo(x * cw, (y + 1) * ch); ctx.stroke(); }
        if (x === this.mazeW - 1 && cell.right) { ctx.beginPath(); ctx.moveTo((x + 1) * cw, y * ch); ctx.lineTo((x + 1) * cw, (y + 1) * ch); ctx.stroke(); }
        if (y === this.mazeH - 1 && cell.bottom) { ctx.beginPath(); ctx.moveTo(x * cw, (y + 1) * ch); ctx.lineTo((x + 1) * cw, (y + 1) * ch); ctx.stroke(); }
      }
    }

    // Draw players
    this.players.forEach((p, id) => {
      if (!p.isAlive) return;

      let px, py, rot;

      // Local live movement tracking for the Minimap (bypasses server delay)
      if (id === this.playerId) {
        const rig = document.getElementById('camera-rig');
        const cam = document.getElementById('player-camera');
        if (!rig || !cam) return;
        const pos = rig.object3D.position;
        const gridX = (pos.x - this.CELL * 0.5) / this.CELL;
        const gridZ = (pos.z - this.CELL * 0.5) / this.CELL;
        px = gridX * cw + cw / 2;
        py = gridZ * ch + ch / 2;
        rot = cam.object3D.rotation.y;
      } else {
        const posZ = p.position.z !== undefined ? p.position.z : p.position.y;
        px = p.position.x * cw + cw / 2;
        py = posZ * ch + ch / 2;
        rot = p.rotation || 0;
      }

      ctx.save();
      ctx.translate(px, py);

      if (id === this.playerId) {
        ctx.fillStyle = this.role === 'hunter' ? '#ff3333' : '#ffffff';
        // Draw directional triangle
        ctx.rotate(-rot);
        ctx.beginPath();
        ctx.moveTo(0, -cw * 0.6);
        ctx.lineTo(cw * 0.4, cw * 0.5);
        ctx.lineTo(-cw * 0.4, cw * 0.5);
        ctx.fill();
        // If hunter, draw "H" in center of indicator
        if (this.role === 'hunter') {
          ctx.fillStyle = '#111';
          ctx.font = `bold ${cw * 0.55}px sans-serif`;
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText('H', 0, 0);
        }
      } else if (p.role === 'hunter') {
        ctx.fillStyle = '#ff3333';
        // Draw a larger red square or 'H'
        ctx.fillRect(-cw * 0.4, -cw * 0.4, cw * 0.8, cw * 0.8);
        ctx.fillStyle = '#000';
        ctx.font = `bold ${cw * 0.7}px sans-serif`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText('H', 0, 0);
      } else {
        ctx.fillStyle = '#44ff88';
        ctx.beginPath();
        ctx.arc(0, 0, cw * 0.4, 0, Math.PI * 2);
        ctx.fill();

        ctx.rotate(-rot);
        ctx.fillStyle = '#ffffff';
        ctx.beginPath();
        ctx.moveTo(0, -cw * 0.4);
        ctx.lineTo(cw * 0.15, 0);
        ctx.lineTo(-cw * 0.15, 0);
        ctx.fill();
      }
      ctx.restore();
    });
  }

  _processMovement() {
    if (this._chatVisible) return;
    const rig = document.getElementById('camera-rig');
    const cam = document.getElementById('player-camera');
    if (!rig || !cam) return;

    const speed = 4.5;
    const dt = 0.016; // ~60fps
    const cam3D = cam.object3D;

    let dx = 0, dz = 0;
    if (this.keys['KeyW'] || this.keys['ArrowUp']) dz -= 1;
    if (this.keys['KeyS'] || this.keys['ArrowDown']) dz += 1;
    if (this.keys['KeyA'] || this.keys['ArrowLeft']) dx -= 1;
    if (this.keys['KeyD'] || this.keys['ArrowRight']) dx += 1;

    if (dx === 0 && dz === 0) return;

    // Normalize
    const len = Math.sqrt(dx * dx + dz * dz);
    dx /= len; dz /= len;

    // Rotate by camera yaw
    const yaw = cam3D.rotation.y;
    const rdx = dx * Math.cos(yaw) + dz * Math.sin(yaw);
    const rdz = -dx * Math.sin(yaw) + dz * Math.cos(yaw);

    const pos = rig.object3D.position;
    const newX = pos.x + rdx * speed * dt;
    const newZ = pos.z + rdz * speed * dt;

    // Collision detection
    const { x: cx, z: cz } = this._collide(pos.x, pos.z, newX, newZ);
    rig.object3D.position.set(cx, 0, cz);

    // Footstep sounds
    const now = Date.now();
    if (now - this.lastFootstep > 320) {
      sfx.footstep();
      this.lastFootstep = now;
    }

    // Send position to server
    if (now - this.lastPosSent > 50) {
      const gridX = (cx - this.CELL * 0.5) / this.CELL;
      const gridZ = (cz - this.CELL * 0.5) / this.CELL;

      // Update local tracking for self Minimap draw
      const me = this.players.get(this.playerId);
      if (me) {
        me.position = { x: gridX, z: gridZ };
        me.rotation = yaw;
      }

      this.socket.emit('player-move', {
        position: { x: gridX, z: gridZ },
        rotation: yaw
      });
      this.lastPosSent = now;
    }
  }

  _collide(ox, oz, nx, nz) {
    const R = 0.22; // very generous collision radius
    const C = this.CELL;
    let fx = nx, fz = nz;

    const curGx = Math.floor(ox / C);
    const curGz = Math.floor(oz / C);
    const cell = this.maze[curGz]?.[curGx];

    if (!cell) return { x: ox, z: oz };

    const cLeft = curGx * C, cRight = cLeft + C;
    const cTop = curGz * C, cBottom = cTop + C;

    // Evaluate X
    if (nx > ox && cell.right && nx + R > cRight) fx = cRight - R - 0.001;
    if (nx < ox && cell.left && nx - R < cLeft) fx = cLeft + R + 0.001;

    // Evaluate Z
    if (nz > oz && cell.bottom && nz + R > cBottom) fz = cBottom - R - 0.001;
    if (nz < oz && cell.top && nz - R < cTop) fz = cTop + R + 0.001;

    // Cross-cell sliding (sliding into walls of adjacent cells)
    const newGx = Math.floor(fx / C);
    const newGz = Math.floor(fz / C);

    if (newGx !== curGx) {
      const adjCell = this.maze[curGz]?.[newGx];
      if (adjCell) {
        if (fz > oz && adjCell.bottom && fz + R > cBottom) fz = cBottom - R - 0.001;
        if (fz < oz && adjCell.top && fz - R < cTop) fz = cTop + R + 0.001;
      }
    }
    if (newGz !== curGz) {
      const adjCell = this.maze[newGz]?.[curGx];
      if (adjCell) {
        if (fx > ox && adjCell.right && fx + R > cRight) fx = cRight - R - 0.001;
        if (fx < ox && adjCell.left && fx - R < cLeft) fx = cLeft + R + 0.001;
      }
    }

    return { x: fx, z: fz };
  }

  _teleport(wx, wz) {
    const rig = document.getElementById('camera-rig');
    if (rig) rig.setAttribute('position', `${wx} 0 ${wz}`);
  }

  // ─── Interact ───────────────────────────────────────────────────────────────

  _tryInteract() {
    if (!this.isAlive || !this.sceneReady) return;
    const rig = document.getElementById('camera-rig');
    const cam = document.getElementById('player-camera');
    if (!rig || !cam) return;

    const pos = rig.object3D.position;
    const gridX = (pos.x - this.CELL * 0.5) / this.CELL;
    const gridZ = (pos.z - this.CELL * 0.5) / this.CELL;

    // Explicitly send proximity check so items are collected if the player is just standing near them
    this.socket.emit('player-move', {
      position: { x: gridX, z: gridZ },
      rotation: cam.object3D.rotation.y
    });
  }

  _checkInteractHint() {
    const rig = document.getElementById('camera-rig');
    if (!rig) return;
    const pos = rig.object3D.position;
    const gridX = (pos.x - this.CELL * 0.5) / this.CELL;
    const gridZ = (pos.z - this.CELL * 0.5) / this.CELL;

    let showHint = false;
    this.gameObjects.forEach(obj => {
      if (obj.type === 'exit' && this.exitUnlocked) {
        if (Math.hypot(obj.x - gridX, obj.y - gridZ) < 2) showHint = true;
      }
      if ((obj.type === 'switch' || obj.type === 'resource' || obj.type === 'health') && !obj.collected && !obj.activated) {
        if (Math.hypot(obj.x - gridX, obj.y - gridZ) < 1.6) showHint = true;
      }
    });
    const hintEl = document.getElementById('interact-hint');
    if (hintEl) hintEl.classList.toggle('hidden', !showHint);
  }

  _checkCatch() {
    if (this.role !== 'hunter' || !this.isAlive || !this.sceneReady) return;
    const rig = document.getElementById('camera-rig');
    if (!rig) return;

    // Throttle emitting
    const now = Date.now();
    if (this.lastCatchSent && now - this.lastCatchSent < 1000) return;

    const pos = rig.object3D.position;
    const myGX = (pos.x - this.CELL * 0.5) / this.CELL;
    const myGZ = (pos.z - this.CELL * 0.5) / this.CELL;

    this.players.forEach((p, id) => {
      if (!p.isAlive || p.role === 'hunter' || id === this.playerId) return;
      const pz = p.position.z !== undefined ? p.position.z : p.position.y;

      const dist = Math.hypot(p.position.x - myGX, pz - myGZ);
      // If survivor is very close on our local screen, send authoritative catch
      if (dist < 1.8) {
        this.socket.emit('catch-survivor', { targetId: id });
        this.lastCatchSent = now;
      }
    });
  }

  // ─── Abilities ──────────────────────────────────────────────────────────────

  useAbility(type) {
    if (!this.isAlive || this.role !== 'hunter') return;
    if (this._abilityCooldowns[type]) return;

    const rig = document.getElementById('camera-rig');
    const pos = rig?.object3D.position;
    const gridX = pos ? (pos.x - this.CELL * 0.5) / this.CELL : 0;
    const gridZ = pos ? (pos.z - this.CELL * 0.5) / this.CELL : 0;

    this.socket.emit('use-ability', {
      ability: type,
      position: { x: gridX, z: gridZ },
      targetId: null
    });

    const cd = { trap: 8000, 'fake-corpse': 12000, shadow: 20000, vent: 25000, 'fake-footsteps': 10000 }[type] || 10000;
    this._startCooldown(type, cd);
  }

  _startCooldown(type, ms) {
    const map = { trap: 'ab-trap', 'fake-corpse': 'ab-corpse', shadow: 'ab-shadow', vent: 'ab-vent', 'fake-footsteps': 'ab-footsteps' };
    const el = document.getElementById(map[type]);
    if (!el) return;
    el.classList.add('cooldown');
    this._abilityCooldowns[type] = true;
    let remaining = ms;
    const interval = setInterval(() => {
      remaining -= 100;
      if (remaining <= 0) {
        clearInterval(interval);
        el.classList.remove('cooldown');
        delete this._abilityCooldowns[type];
      }
    }, 100);
  }

  // ─── Effects ────────────────────────────────────────────────────────────────

  _createTrapEl(data) {
    const container = document.getElementById('effects-container');
    const wx = data.position.x * this.CELL + this.CELL * 0.5;
    const wz = data.position.z * this.CELL + this.CELL * 0.5;

    const el = document.createElement('a-entity');
    el.id = `trap-${data.trapId}`;
    el.setAttribute('position', `${wx} 0.05 ${wz}`);

    // X shape
    [-1, 1].forEach(sign => {
      const bar = document.createElement('a-box');
      bar.setAttribute('width', '0.5'); bar.setAttribute('height', '0.06'); bar.setAttribute('depth', '0.12');
      bar.setAttribute('rotation', `0 ${sign * 45} 0`);
      bar.setAttribute('material', 'color: #ff2222; emissive: #aa0000; emissiveIntensity: 1');
      el.appendChild(bar);
    });

    const glow = document.createElement('a-entity');
    glow.setAttribute('light', 'type: point; color: #ff2222; intensity: 0.5; distance: 1.5; decay: 2');
    el.appendChild(glow);
    container.appendChild(el);
  }

  _createFakeCorpseEl(data) {
    const container = document.getElementById('effects-container');
    const wx = data.position.x * this.CELL + this.CELL * 0.5;
    const wz = data.position.z * this.CELL + this.CELL * 0.5;

    const el = document.createElement('a-entity');
    el.id = `corpse-${data.id}`;
    el.setAttribute('position', `${wx} 0 ${wz}`);
    el.setAttribute('rotation', `0 ${Math.random() * 360} 0`);

    const body = document.createElement('a-cylinder');
    body.setAttribute('height', '0.3'); body.setAttribute('radius', '0.25');
    body.setAttribute('position', '0 0.15 0');
    body.setAttribute('rotation', '90 0 0');
    body.setAttribute('material', 'color: #333333; opacity: 0.7; transparent: true');
    el.appendChild(body);

    const head = document.createElement('a-sphere');
    head.setAttribute('radius', '0.2');
    head.setAttribute('position', '0.4 0.1 0');
    head.setAttribute('material', 'color: #222222; opacity: 0.7; transparent: true');
    el.appendChild(head);
    container.appendChild(el);
  }

  _spawnCollectEffect(pos) {
    const container = document.getElementById('effects-container');
    for (let i = 0; i < 6; i++) {
      const p = document.createElement('a-sphere');
      p.setAttribute('radius', '0.08');
      p.setAttribute('position', `${pos.x} ${pos.y} ${pos.z}`);
      p.setAttribute('material', 'color: #44aaff; emissive: #2266aa; emissiveIntensity: 2');
      const angle = (i / 6) * Math.PI * 2;
      const tx = pos.x + Math.cos(angle) * 0.8;
      const tz = pos.z + Math.sin(angle) * 0.8;
      p.setAttribute('animation', `property: position; to: ${tx} ${pos.y + 0.8} ${tz}; dur: 600; easing: easeOutQuad`);
      p.setAttribute('animation__fade', 'property: material.opacity; to: 0; dur: 600; easing: easeInQuad');
      container.appendChild(p);
      setTimeout(() => p.parentNode?.removeChild(p), 700);
    }
  }

  // ─── Fog ────────────────────────────────────────────────────────────────────

  _applyFog(level) {
    const scene = document.querySelector('a-scene');
    const density = 0.002 + level * 0.015;
    scene.setAttribute('fog', `type: exponential; color: #020617; density: ${density}`);
    const torchDist = Math.max(10, 25 - level * 10);
    const torchInten = Math.max(1.5, 3.5 - level * 1.5);
    const torchEl = document.getElementById('torch-light');
    if (torchEl) {
      torchEl.setAttribute('light', `type: point; color: #aaddff; intensity: ${torchInten}; distance: ${torchDist}; decay: 1.5`);
    }
  }

  _updateFogHUD(level) {
    document.getElementById('fog-bar-inner').style.setProperty('--fog', `${Math.round(level * 100)}%`);
  }

  // ─── HUD ────────────────────────────────────────────────────────────────────

  _addHudPlayer(player) {
    const container = document.getElementById('hud-players');
    const div = document.createElement('div');
    div.className = 'hud-player' + (player.role === 'hunter' ? ' hunter' : '');
    div.setAttribute('data-pid', player.id);
    div.innerHTML = `
      <div class="hud-player-dot" style="background:${player.color}"></div>
      <span class="hud-player-name">${player.name}${player.id === this.playerId ? ' (you)' : ''}</span>
      <div class="hud-player-health">❤ <span class="hp-val">100</span></div>
    `;
    container.appendChild(div);
    this.hudPlayers.set(player.id, div);
  }

  _updateHudPlayer(id) {
    const div = this.hudPlayers.get(id);
    if (!div) return;
    const p = this.players.get(id);
    const hp = id === this.playerId ? this.myHealth : (p?.health ?? 0);
    const hpEl = div.querySelector('.hp-val');
    if (hpEl) hpEl.textContent = Math.max(0, hp);
    div.style.borderLeftColor = hp > 50 ? 'rgba(68,255,136,0.4)' : hp > 25 ? 'rgba(255,200,0,0.4)' : 'rgba(255,50,50,0.4)';
  }

  _markHudPlayerDead(id) {
    const div = this.hudPlayers.get(id);
    if (div) div.classList.add('dead');
  }

  _removeHudPlayer(id) {
    const div = this.hudPlayers.get(id);
    if (div) { div.parentNode?.removeChild(div); this.hudPlayers.delete(id); }
  }

  _updateTimer(secs) {
    const el = document.getElementById('hud-timer');
    const m = Math.floor(secs / 60), s = secs % 60;
    el.textContent = `${m}:${s.toString().padStart(2, '0')}`;
    el.classList.toggle('urgent', secs < 30);
  }

  _pulseHUD(id) {
    const el = document.getElementById(id);
    if (!el) return;
    el.style.transform = 'scale(1.2)';
    setTimeout(() => el.style.transform = '', 200);
  }

  // ─── Chat ───────────────────────────────────────────────────────────────────

  _addChat(name, msg, color = '#e8dcc8') {
    const box = document.getElementById('chat-box');
    const div = document.createElement('div');
    div.className = 'chat-line';
    div.innerHTML = name
      ? `<span class="chat-name" style="color:${color}">${name}:</span>${msg}`
      : `<span style="color:${color}">${msg}</span>`;
    box.appendChild(div);
    box.scrollTop = box.scrollHeight;
    setTimeout(() => div.style.opacity = '0.3', 8000);
  }

  _openChat() {
    this._chatVisible = true;
    document.exitPointerLock?.();
    document.getElementById('chat-input-row').classList.remove('hidden');
    document.getElementById('chat-input').focus();
    document.getElementById('chat-input').addEventListener('keydown', e => {
      if (e.key === 'Enter') { this.sendChat(); }
      if (e.key === 'Escape') { this._closeChat(); }
      e.stopPropagation();
    }, { once: false });
  }

  _closeChat() {
    this._chatVisible = false;
    document.getElementById('chat-input-row').classList.add('hidden');
    document.getElementById('chat-input').value = '';
  }

  sendChat() {
    const input = document.getElementById('chat-input');
    const msg = input.value.trim();
    if (msg) { this.socket.emit('chat', { message: msg }); }
    this._closeChat();
  }

  // ─── Death ──────────────────────────────────────────────────────────────────

  _onDeath() {
    this.isAlive = false;
    this._addChat(null, '💀 You have been eliminated! Spectating…', '#ff4444');
    // Unlock cursor
    document.exitPointerLock?.();
    // Gray out HUD
    document.getElementById('ability-bar').classList.add('hidden');
    document.getElementById('hud-timer').style.opacity = '0.4';
    // Make camera spectator (still can look around)
    const cam = document.getElementById('player-camera');
    if (cam) cam.setAttribute('position', '0 2.5 0');
  }

  // ─── Damage Flash ───────────────────────────────────────────────────────────

  _flashDamage() {
    const el = this._damageFlash;
    el.classList.add('flash');
    setTimeout(() => el.classList.remove('flash'), 250);
  }

  // ─── Game Over ───────────────────────────────────────────────────────────────

  _onGameOver(data) {
    sfx.stopAmbient();
    document.exitPointerLock?.();
    setTimeout(() => {
      document.getElementById('hud').classList.add('hidden');
      document.getElementById('result').classList.remove('hidden');

      const isWinner = (data.winner === 'survivors' && this.role === 'survivor') ||
        (data.winner === 'hunter' && this.role === 'hunter');

      const icons = { survivors: '🏃', hunter: '🗡', timeout: '⏱' };
      const titles = { survivors: 'SURVIVORS WIN', hunter: 'HUNTER WINS', timeout: 'TIME\'S UP' };

      document.getElementById('result-icon').textContent = icons[data.winner] || '🏆';
      document.getElementById('result-title').textContent = titles[data.winner] || 'GAME OVER';
      document.getElementById('result-subtitle').textContent =
        isWinner ? '🎉 You Won!' : 'Better luck next time…';

      const stats = document.getElementById('result-stats');
      stats.innerHTML = `
        <div class="result-stat"><span>Survivors Escaped</span><span>${data.stats.survivorsAlive} / ${data.stats.totalSurvivors}</span></div>
        <div class="result-stat"><span>Hunter</span><span>${data.stats.hunterName} — ${data.stats.hunterAlive ? '😈 Active' : '💀 Eliminated'}</span></div>
        <div class="result-stat"><span>Your Role</span><span>${this.role === 'hunter' ? '🗡 Hunter' : '🏃 Survivor'}</span></div>
        <div class="result-stat"><span>Resources Collected</span><span>${this.myResources}</span></div>
      `;
    }, 1500);
  }
}

// ─── Bootstrap ──────────────────────────────────────────────────────────────────
window.addEventListener('load', () => {
  window.game = new MazeGame();
});