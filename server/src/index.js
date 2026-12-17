const path = require("path");
const crypto = require("crypto");
const express = require("express");
const rateLimit = require("express-rate-limit");
const http = require("http");
const { Server } = require("socket.io");
const { createDeck, cardMatches, isWild4Legal } = require("../../shared/gameRules");
const { TURN_TIMEOUT_MS } = require("../../shared/constants");
const db = require("./database");

const app = express();
app.disable("x-powered-by");
app.use(express.json({ limit: "32kb" }));
app.use(rateLimit({ windowMs: 60_000, limit: 120 }));
app.use(express.static(path.join(__dirname, "../../public")));

app.get("/api/health", (_req, res) => res.json({ ok: true }));
app.post("/api/profile", (req, res) => {
  const { id, name, avatar } = req.body || {};
  if (typeof id !== "string" || id.length > 80) return res.status(400).json({ error: "Invalid profile" });
  if (typeof name !== "string" || !name.trim() || name.length > 24) return res.status(400).json({ error: "Invalid name" });
  const profile = db.saveProfile({ id, name: name.trim(), avatar: /^[a-z0-9_-]+$/i.test(avatar) ? avatar : "cat", games: 0, wins: 0 });
  res.json(profile);
});

const server = http.createServer(app);
const io = new Server(server, {
  cors: { origin: process.env.CLIENT_URL ? [process.env.CLIENT_URL] : true, methods: ["GET", "POST"] },
  transports: ["websocket", "polling"]
});

const rooms = new Map();
const socketRooms = new Map();

function makeCode() {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  let result;
  do {
    result = Array.from({ length: 6 }, () => chars[Math.floor(Math.random() * chars.length)]).join("");
  } while (rooms.has(result));
  return result;
}

function publicPlayer(player) {
  return {
    id: player.id, name: player.name, avatar: player.avatar,
    cards: player.hand.length, connected: player.connected,
    unoCalled: player.unoCalled, isHost: false
  };
}

function sanitizeRoom(room, viewerId) {
  const players = room.players.map((p) => ({
    ...publicPlayer(p), isHost: p.id === room.hostId
  }));
  const viewer = room.players.find((p) => p.id === viewerId);
  return {
    code: room.code, status: room.status, hostId: room.hostId,
    settings: room.settings, players,
    hand: viewer ? viewer.hand : [],
    topCard: room.discard?.at(-1) || null,
    activeColor: room.activeColor,
    direction: room.direction,
    currentPlayerId: room.status === "playing" ? room.players[room.currentIndex]?.id : null,
    turnEndsAt: room.turnEndsAt,
    winnerId: room.winnerId,
    chat: room.chat.slice(-50),
    lastAction: room.lastAction
  };
}

function emitRoom(room) {
  room.players.forEach((player) => {
    io.to(player.socketId).emit("room:update", sanitizeRoom(room, player.id));
  });
}

function findRoom(socket) {
  return rooms.get(socketRooms.get(socket.id));
}

function logAction(room, text) {
  room.lastAction = { text, at: Date.now() };
  room.chat.push({ system: true, text, at: Date.now() });
  room.chat = room.chat.slice(-100);
}

function nextIndex(room, steps = 1) {
  const alive = room.players.filter((p) => p.connected);
  if (!alive.length) return 0;
  room.currentIndex = ((room.currentIndex + room.direction * steps) % room.players.length + room.players.length) % room.players.length;
  while (!room.players[room.currentIndex].connected) {
    room.currentIndex = ((room.currentIndex + room.direction) % room.players.length + room.players.length) % room.players.length;
  }
  room.turnEndsAt = Date.now() + (room.settings.turnTimeoutMs || TURN_TIMEOUT_MS);
  scheduleTurn(room);
}

function drawCards(room, player, count) {
  const drawn = [];
  for (let i = 0; i < count; i++) {
    if (!room.deck.length) room.deck = createDeck();
    const card = room.deck.pop();
    if (card) { player.hand.push(card); drawn.push(card); }
  }
  return drawn;
}

function scheduleTurn(room) {
  clearTimeout(room.timer);
  if (room.status !== "playing") return;
  room.timer = setTimeout(() => {
    const player = room.players[room.currentIndex];
    if (!player) return;
    drawCards(room, player, 1);
    logAction(room, `${player.name} timed out and drew a card`);
    nextIndex(room);
    emitRoom(room);
  }, room.settings.turnTimeoutMs || TURN_TIMEOUT_MS);
}

function advanceAfterCard(room, card) {
  if (card.type === "reverse") {
    if (room.players.length === 2) nextIndex(room);
    else {
      room.direction *= -1;
      nextIndex(room);
    }
  } else if (card.type === "skip") {
    nextIndex(room, 2);
  } else if (card.type === "draw2") {
    const target = (room.currentIndex + room.direction + room.players.length) % room.players.length;
    drawCards(room, room.players[target], 2);
    logAction(room, `${room.players[target].name} drew 2 cards`);
    room.currentIndex = target;
    nextIndex(room);
  } else if (card.type === "wild4") {
    const target = (room.currentIndex + room.direction + room.players.length) % room.players.length;
    drawCards(room, room.players[target], 4);
    logAction(room, `${room.players[target].name} drew 4 cards`);
    room.currentIndex = target;
    nextIndex(room);
  } else {
    nextIndex(room);
  }
}

function finishGame(room, winner) {
  room.status = "finished";
  room.winnerId = winner.id;
  clearTimeout(room.timer);
  logAction(room, `${winner.name} wins the game!`);
  room.players.forEach((p) => db.recordResult(p.id, p.id === winner.id));
}

io.on("connection", (socket) => {
  const token = socket.handshake.auth?.token;
  let reconnectRoom = null;

  socket.on("room:create", (payload = {}, ack = () => {}) => {
    const name = typeof payload.name === "string" ? payload.name.trim().slice(0, 24) : "Guest";
    if (!name) return ack({ error: "Name is required" });
    const id = socket.handshake.auth?.playerId || crypto.randomUUID();
    const reconnectToken = token || crypto.randomUUID();
    const codeValue = makeCode();
    const player = { id, name, avatar: payload.avatar || "cat", hand: [], connected: true, socketId: socket.id, reconnectToken, unoCalled: false };
    const room = {
      code: codeValue, hostId: id, status: "lobby", players: [player],
      settings: {
        maxPlayers: Math.min(10, Math.max(2, Number(payload.settings?.maxPlayers) || 6)),
        drawUntilPlayable: Boolean(payload.settings?.drawUntilPlayable),
        turnTimeoutMs: Math.min(120000, Math.max(10000, Number(payload.settings?.turnTimeoutMs) || TURN_TIMEOUT_MS))
      },
      deck: [], discard: [], activeColor: null, direction: 1, currentIndex: 0, timer: null,
      turnEndsAt: null, winnerId: null, chat: [], lastAction: null
    };
    rooms.set(codeValue, room);
    socketRooms.set(socket.id, codeValue);
    socket.join(codeValue);
    db.saveProfile({ id, name, avatar: player.avatar, games: db.getProfile(id)?.games || 0, wins: db.getProfile(id)?.wins || 0 });
    ack({ ok: true, code: codeValue, reconnectToken, playerId: id });
    emitRoom(room);
  });

  socket.on("room:matchmaking", (payload = {}, ack = () => {}) => {
    const name = typeof payload.name === "string" ? payload.name.trim().slice(0, 24) : "Guest";
    if (!name) return ack({ error: "Name is required" });
    let room = [...rooms.values()].find((r) => r.status === "lobby" && r.settings.public && r.players.length < r.settings.maxPlayers);
    if (!room) {
      const codeValue = makeCode();
      const id = socket.handshake.auth?.playerId || crypto.randomUUID();
      const reconnectToken = crypto.randomUUID();
      const player = { id, name, avatar: payload.avatar || "cat", hand: [], connected: true, socketId: socket.id, reconnectToken, unoCalled: false };
      room = {
        code: codeValue, hostId: id, status: "lobby", players: [player],
        settings: { maxPlayers: 6, turnTimeoutMs: TURN_TIMEOUT_MS, drawUntilPlayable: false, public: true },
        deck: [], discard: [], activeColor: null, direction: 1, currentIndex: 0, timer: null,
        turnEndsAt: null, winnerId: null, chat: [], lastAction: null
      };
      rooms.set(codeValue, room);
      socketRooms.set(socket.id, codeValue);
      socket.join(codeValue);
      ack({ ok: true, code: codeValue, reconnectToken, playerId: id, waiting: true });
      emitRoom(room);
      return;
    }
    const id = socket.handshake.auth?.playerId || crypto.randomUUID();
    const reconnectToken = crypto.randomUUID();
    const player = { id, name, avatar: payload.avatar || "cat", hand: [], connected: true, socketId: socket.id, reconnectToken, unoCalled: false };
    room.players.push(player);
    socketRooms.set(socket.id, room.code);
    socket.join(room.code);
    logAction(room, `${name} joined matchmaking`);
    ack({ ok: true, code: room.code, reconnectToken, playerId: id, waiting: false });
    emitRoom(room);
  });

  socket.on("room:join", (payload = {}, ack = () => {}) => {
    const codeValue = String(payload.code || "").trim().toUpperCase().slice(0, 6);
    const room = rooms.get(codeValue);
    if (!room) return ack({ error: "Room not found" });
    if (room.status !== "lobby") return ack({ error: "Game already started" });
    if (room.players.length >= room.settings.maxPlayers) return ack({ error: "Room is full" });
    const name = typeof payload.name === "string" ? payload.name.trim().slice(0, 24) : "Guest";
    if (!name) return ack({ error: "Name is required" });
    const id = socket.handshake.auth?.playerId || crypto.randomUUID();
    const reconnectToken = crypto.randomUUID();
    const player = { id, name, avatar: payload.avatar || "cat", hand: [], connected: true, socketId: socket.id, reconnectToken, unoCalled: false };
    room.players.push(player);
    socketRooms.set(socket.id, codeValue);
    socket.join(codeValue);
    logAction(room, `${name} joined the room`);
    ack({ ok: true, code: codeValue, reconnectToken, playerId: id });
    emitRoom(room);
  });

  socket.on("room:reconnect", (payload = {}, ack = () => {}) => {
    const codeValue = String(payload.code || "").toUpperCase();
    const room = rooms.get(codeValue);
    if (!room) return ack({ error: "Room not found" });
    const player = room.players.find((p) => p.reconnectToken === payload.reconnectToken);
    if (!player) return ack({ error: "Reconnect token invalid" });
    player.connected = true;
    player.socketId = socket.id;
    socketRooms.set(socket.id, codeValue);
    socket.join(codeValue);
    ack({ ok: true, playerId: player.id });
    emitRoom(room);
  });

  socket.on("room:start", (_payload, ack = () => {}) => {
    const room = findRoom(socket);
    if (!room) return ack({ error: "Room not found" });
    const player = room.players.find((p) => p.socketId === socket.id);
    if (player?.id !== room.hostId) return ack({ error: "Only the host can start" });
    if (room.status !== "lobby") return ack({ error: "Game already started" });
    if (room.players.length < 2) return ack({ error: "At least 2 players are required" });
    room.deck = createDeck();
    room.discard = [];
    room.direction = 1;
    room.currentIndex = 0;
    room.winnerId = null;
    room.players.forEach((p) => { p.hand = []; p.unoCalled = false; });
    room.players.forEach((p) => drawCards(room, p, 7));
    let first;
    do { first = room.deck.pop(); } while (!first || first.type === "wild" || first.type === "wild4");
    room.discard.push(first);
    room.activeColor = first.color;
    room.status = "playing";
    room.turnEndsAt = Date.now() + room.settings.turnTimeoutMs;
    logAction(room, "The game has started");
    scheduleTurn(room);
    ack({ ok: true });
    emitRoom(room);
  });

  socket.on("room:settings", (payload = {}, ack = () => {}) => {
    const room = findRoom(socket);
    const player = room && room.players.find((p) => p.socketId === socket.id);
    if (!room || room.hostId !== player?.id) return ack({ error: "Only the host can change settings" });
    if (room.status !== "lobby") return ack({ error: "Settings are locked after the game starts" });
    if (payload.maxPlayers) room.settings.maxPlayers = Math.min(10, Math.max(2, Number(payload.maxPlayers)));
    if (payload.turnTimeoutMs) room.settings.turnTimeoutMs = Math.min(120000, Math.max(10000, Number(payload.turnTimeoutMs)));
    if (typeof payload.drawUntilPlayable === "boolean") room.settings.drawUntilPlayable = payload.drawUntilPlayable;
    ack({ ok: true });
    emitRoom(room);
  });

  socket.on("room:remove", (payload = {}, ack = () => {}) => {
    const room = findRoom(socket);
    const player = room && room.players.find((p) => p.socketId === socket.id);
    if (!room || room.hostId !== player?.id) return ack({ error: "Only the host can remove players" });
    const target = room.players.find((p) => p.id === payload.playerId);
    if (!target || room.status !== "lobby" || target.id === room.hostId) return ack({ error: "Player cannot be removed" });
    io.sockets.sockets.get(target.socketId)?.leave(room.code);
    socketRooms.delete(target.socketId);
    room.players = room.players.filter((p) => p.id !== target.id);
    logAction(room, `${target.name} was removed by the host`);
    io.to(target.socketId).emit("room:removed");
    ack({ ok: true });
    emitRoom(room);
  });

  socket.on("room:rematch", (_payload, ack = () => {}) => {
    const room = findRoom(socket);
    const player = room && room.players.find((p) => p.socketId === socket.id);
    if (!room || room.status !== "finished" || room.hostId !== player?.id) return ack({ error: "Only the host can start a rematch" });
    room.status = "lobby";
    room.winnerId = null;
    room.deck = [];
    room.discard = [];
    room.players.forEach((p) => { p.hand = []; p.unoCalled = false; });
    logAction(room, "Rematch lobby ready");
    ack({ ok: true });
    emitRoom(room);
  });

  socket.on("game:play", (payload = {}, ack = () => {}) => {
    const room = findRoom(socket);
    if (!room || room.status !== "playing") return ack({ error: "Game is not active" });
    const player = room.players.find((p) => p.socketId === socket.id);
    if (!player || room.players[room.currentIndex]?.id !== player.id) return ack({ error: "It is not your turn" });
    const card = player.hand.find((c) => c.id === payload.cardId);
    if (!card) return ack({ error: "Card not found" });
    const top = room.discard.at(-1);
    if (!cardMatches(card, top, room.activeColor)) return ack({ error: "Card does not match" });
    if (card.type === "wild4" && !isWild4Legal(player.hand, room.activeColor)) return ack({ error: "Wild Draw Four is illegal while a matching color is available" });
    if ((card.type === "wild" || card.type === "wild4") && !["red", "blue", "green", "yellow"].includes(payload.color)) return ack({ error: "Choose a valid color" });
    player.hand.splice(player.hand.indexOf(card), 1);
    room.discard.push(card);
    room.lastPlayedCard = card;
    room.lastPlayedBy = player.id;
    room.wild4ChallengeInfo = card.type === "wild4"
      ? { activeColor: top?.color || room.activeColor, hadPlayableColor: player.hand.some((c) => c.color !== "wild" && c.color === (top?.color || room.activeColor)) }
      : null;
    room.activeColor = payload.color && (card.type === "wild" || card.type === "wild4") ? payload.color : card.color;
    logAction(room, `${player.name} played ${card.value} ${card.color}`);
    if (player.hand.length === 0) finishGame(room, player);
    else {
      if (player.hand.length === 1 && !player.unoCalled) logAction(room, `${player.name} has one card and must call UNO`);
      advanceAfterCard(room, card);
    }
    ack({ ok: true });
    emitRoom(room);
  });

  socket.on("game:draw", (_payload, ack = () => {}) => {
    const room = findRoom(socket);
    if (!room || room.status !== "playing") return ack({ error: "Game is not active" });
    const player = room.players.find((p) => p.socketId === socket.id);
    if (!player || room.players[room.currentIndex]?.id !== player.id) return ack({ error: "It is not your turn" });
    const drawn = drawCards(room, player, 1);
    logAction(room, `${player.name} drew a card`);
    if (room.settings.drawUntilPlayable) {
      const top = room.discard.at(-1);
      if (drawn.some((card) => cardMatches(card, top, room.activeColor))) {
        ack({ ok: true, playable: true });
      } else {
        nextIndex(room);
        ack({ ok: true, playable: false });
      }
    } else {
      nextIndex(room);
    }
    emitRoom(room);
  });

  socket.on("game:uno", (_payload, ack = () => {}) => {
    const room = findRoom(socket);
    const player = room && room.players.find((p) => p.socketId === socket.id);
    if (!room || !player) return ack({ error: "Not in a room" });
    if (player.hand.length !== 1) return ack({ error: "UNO can only be called with one card" });
    player.unoCalled = true;
    logAction(room, `${player.name} calls UNO!`);
    ack({ ok: true });
    emitRoom(room);
  });

  socket.on("game:challengeWild4", (_payload, ack = () => {}) => {
    const room = findRoom(socket);
    const challenger = room && room.players.find((p) => p.socketId === socket.id);
    if (!room || !challenger || room.status !== "playing" || !room.wild4ChallengeInfo) return ack({ error: "No Wild Draw Four to challenge" });
    const playedBy = room.players.find((p) => p.id === room.lastPlayedBy);
    if (!playedBy || playedBy.id === challenger.id) return ack({ error: "Invalid challenge" });
    if (room.wild4ChallengeInfo.hadPlayableColor) {
      drawCards(room, playedBy, 4);
      logAction(room, `${challenger.name} successfully challenged ${playedBy.name}; ${playedBy.name} draws 4`);
    } else {
      drawCards(room, challenger, 6);
      logAction(room, `${challenger.name} challenged unsuccessfully and draws 6`);
    }
    room.wild4ChallengeInfo = null;
    ack({ ok: true });
    emitRoom(room);
  });

  socket.on("game:catchUno", (payload = {}, ack = () => {}) => {
    const room = findRoom(socket);
    if (!room) return ack({ error: "Room not found" });
    const target = room.players.find((p) => p.id === payload.playerId);
    if (!target || target.hand.length !== 1 || target.unoCalled) return ack({ error: "Player cannot be caught" });
    drawCards(room, target, 2);
    logAction(room, `${target.name} was caught without UNO and drew 2 cards`);
    ack({ ok: true });
    emitRoom(room);
  });

  socket.on("chat:send", (payload = {}, ack = () => {}) => {
    const room = findRoom(socket);
    const player = room && room.players.find((p) => p.socketId === socket.id);
    const text = typeof payload.text === "string" ? payload.text.trim().slice(0, 300) : "";
    if (!room || !player || !text) return ack?.({ error: "Invalid message" });
    room.chat.push({ playerId: player.id, name: player.name, text, at: Date.now() });
    room.chat = room.chat.slice(-100);
    ack?.({ ok: true });
    emitRoom(room);
  });

  socket.on("reaction", (payload = {}, ack = () => {}) => {
    const room = findRoom(socket);
    const player = room && room.players.find((p) => p.socketId === socket.id);
    if (!room || !player) return;
    const allowed = ["😄", "🔥", "😮", "👍", "🎉", "👎"];
    if (allowed.includes(payload.emoji)) io.to(room.code).emit("reaction", { playerId: player.id, emoji: payload.emoji });
  });

  socket.on("room:leave", () => removeSocket(socket));

  socket.on("disconnect", () => {
    const room = findRoom(socket);
    if (!room) return;
    const player = room.players.find((p) => p.socketId === socket.id);
    if (player) player.connected = false;
    logAction(room, `${player?.name || "A player"} disconnected`);
    if (room.hostId === player?.id) {
      const replacement = room.players.find((p) => p.connected);
      if (replacement) room.hostId = replacement.id;
    }
    emitRoom(room);
  });
});

function removeSocket(socket) {
  const codeValue = socketRooms.get(socket.id);
  if (!codeValue) return;
  const room = rooms.get(codeValue);
  if (!room) return;
  const player = room.players.find((p) => p.socketId === socket.id);
  room.players = room.players.filter((p) => p.socketId !== socket.id);
  socketRooms.delete(socket.id);
  socket.leave(codeValue);
  if (!room.players.length) rooms.delete(codeValue);
  else {
    if (room.hostId === player?.id) room.hostId = room.players[0].id;
    logAction(room, `${player?.name || "A player"} left`);
    emitRoom(room);
  }
}

const port = process.env.PORT || 3000;
server.listen(port, () => console.log(`UNO server listening on http://localhost:${port}`));
