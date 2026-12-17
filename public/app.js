const $ = (selector) => document.querySelector(selector);
const profile = JSON.parse(localStorage.getItem("unoProfile") || "null") || {
  id: crypto.randomUUID(), name: "Guest " + Math.floor(1000 + Math.random() * 9000), avatar: "cat"
};
localStorage.setItem("unoProfile", JSON.stringify(profile));

const socket = io({ auth: { playerId: profile.id, token: localStorage.getItem("unoReconnectToken") } });
let room = null;
let selectedCardId = null;
let soundEnabled = localStorage.getItem("unoSound") !== "off";

function showScreen(id) {
  document.querySelectorAll(".screen").forEach((s) => s.classList.remove("active"));
  document.getElementById(id).classList.add("active");
}

function toast(message) {
  const el = $("#toast");
  el.textContent = message;
  el.classList.add("show");
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => el.classList.remove("show"), 2600);
}

function openModal(html) {
  $("#modalContent").innerHTML = html;
  $("#modal").classList.add("open");
}
function closeModal() { $("#modal").classList.remove("open"); }

$("#modalClose").onclick = closeModal;
$("#soundBtn").onclick = () => {
  soundEnabled = !soundEnabled;
  localStorage.setItem("unoSound", soundEnabled ? "on" : "off");
  $("#soundBtn").textContent = soundEnabled ? "🔊" : "🔇";
  toast(soundEnabled ? "Sound enabled" : "Sound disabled");
};
$("#soundBtn").textContent = soundEnabled ? "🔊" : "🔇";

function enterLobby(result) {
  localStorage.setItem("unoReconnectToken", result.reconnectToken);
  localStorage.setItem("unoRoomCode", result.code);
  $("#lobbyCode").textContent = result.code;
  $("#gameCode").textContent = result.code;
  showScreen("lobby");
}

$("#createRoom").onclick = () => openModal(`
  <h2>Create a private room</h2>
  <input id="profileName" maxlength="24" value="${escapeHtml(profile.name)}" placeholder="Your name">
  <button class="primary-button" id="confirmCreate">Create Room</button>
`);

$("#joinRoom").onclick = () => openModal(`
  <h2>Join a room</h2>
  <input id="joinName" maxlength="24" value="${escapeHtml(profile.name)}" placeholder="Your name">
  <input id="joinCode" maxlength="6" placeholder="ROOM CODE" style="text-transform:uppercase">
  <button class="primary-button" id="confirmJoin">Join Room</button>
`);

$("#profileBtn").onclick = () => openModal(`
  <h2>Player profile</h2>
  <input id="editName" maxlength="24" value="${escapeHtml(profile.name)}" placeholder="Username">
  <button class="primary-button" id="saveProfile">Save Profile</button>
`);

$("#howTo").onclick = () => openModal(`
  <h2>How to Play UNO</h2>
  <ol><li>Match the discard card by color, number, or symbol.</li><li>Wild cards let you choose the next color.</li><li>Skip and Reverse control the turn sequence.</li><li>Draw Two and Wild Draw Four force the next player to draw and lose a turn.</li><li>Call UNO when you have exactly one card.</li><li>The first player to empty their hand wins.</li></ol>
`);

$("#settingsBtn").onclick = $("#profileBtn").onclick;

document.addEventListener("click", (event) => {
  if (event.target.id === "confirmCreate") {
    profile.name = $("#profileName").value.trim().slice(0, 24) || profile.name;
    localStorage.setItem("unoProfile", JSON.stringify(profile));
    socket.emit("room:create", { name: profile.name, avatar: profile.avatar, settings: roomSettings() }, (res) => {
      if (res.error) return toast(res.error);
      closeModal(); enterLobby(res);
    });
  }
  if (event.target.id === "confirmJoin") {
    profile.name = $("#joinName").value.trim().slice(0, 24) || profile.name;
    localStorage.setItem("unoProfile", JSON.stringify(profile));
    socket.emit("room:join", { code: $("#joinCode").value, name: profile.name, avatar: profile.avatar }, (res) => {
      if (res.error) return toast(res.error);
      closeModal(); enterLobby(res);
    });
  }
  if (event.target.id === "saveProfile") {
    profile.name = $("#editName").value.trim().slice(0, 24) || profile.name;
    localStorage.setItem("unoProfile", JSON.stringify(profile));
    closeModal(); toast("Profile saved");
  }
});

$("#quickPlay").onclick = () => {
  socket.emit("room:matchmaking", { name: profile.name, avatar: profile.avatar }, (res) => {
    if (res.error) return toast(res.error);
    enterLobby(res);
  });
};

function roomSettings() {
  return {
    maxPlayers: Number($("#maxPlayers")?.value || 6),
    turnTimeoutMs: Number($("#turnTimeout")?.value || 30000),
    drawUntilPlayable: $("#drawUntilPlayable")?.checked || false
  };
}

$("#maxPlayers").onchange = syncSettings;
$("#turnTimeout").onchange = syncSettings;
$("#drawUntilPlayable").onchange = syncSettings;
function syncSettings() {
  if (room?.status === "lobby") {
    socket.emit("room:settings", roomSettings());
  }
}

$("#copyCode").onclick = async () => {
  try { await navigator.clipboard.writeText($("#lobbyCode").textContent); toast("Room code copied"); }
  catch { toast("Room code: " + $("#lobbyCode").textContent); }
};

$("#lobbyBack").onclick = () => {
  socket.emit("room:leave");
  localStorage.removeItem("unoRoomCode");
  showScreen("menu");
};

$("#startGame").onclick = () => socket.emit("room:start", {}, (res) => res.error && toast(res.error));

socket.on("room:update", (state) => {
  room = state;
  if (state.status === "lobby") renderLobby(state);
  else renderGame(state);
});

socket.on("room:removed", () => {
  toast("The host removed you");
  showScreen("menu");
});

function renderLobby(state) {
  showScreen("lobby");
  $("#lobbyCode").textContent = state.code;
  $("#gameCode").textContent = state.code;
  $("#playerCount").textContent = `${state.players.length} / ${state.settings.maxPlayers}`;
  $("#lobbyPlayers").innerHTML = state.players.map((p) => `
    <div class="lobby-player">
      ${p.isHost ? '<span class="host-tag">HOST</span>' : ""}
      <div class="avatar">${avatar(p.avatar)}</div><strong>${escapeHtml(p.name)}</strong>
    </div>`).join("");
  const me = state.players.find((p) => p.id === profile.id);
  $("#startGame").disabled = state.hostId !== profile.id || state.players.length < 2;
  $("#maxPlayers").value = String(state.settings.maxPlayers);
  $("#turnTimeout").value = String(state.settings.turnTimeoutMs);
  $("#drawUntilPlayable").checked = state.settings.drawUntilPlayable;
  if (!me) return;
  // Host removal is supported via a context menu in the lobby card list on host view.
  document.querySelectorAll(".lobby-player").forEach((card, index) => {
    const player = state.players[index];
    if (state.hostId === profile.id && !player.isHost) card.ondblclick = () => {
      socket.emit("room:remove", { playerId: player.id }, (res) => res.error && toast(res.error));
    };
  });
}

function avatar(key) {
  return ({cat:"🐱",fox:"🦊",dog:"🐶",panda:"🐼",robot:"🤖",alien:"👽"}[key] || "😎");
}

function cardClass(card) { return card.color || "wild"; }
function cardLabel(card) {
  if (card.type === "skip") return "⊘";
  if (card.type === "reverse") return "↻";
  if (card.type === "draw2") return "+2";
  if (card.type === "wild") return "★";
  if (card.type === "wild4") return "+4";
  return card.value;
}
function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (c) => ({ "&":"&amp;", "<":"&lt;", ">":"&gt;", '"':"&quot;", "'":"&#39;" }[c]));
}

function renderGame(state) {
  showScreen("game");
  $("#gameCode").textContent = state.code;
  $("#gameDirection").textContent = state.direction === 1 ? "↻" : "↺";
  const myIndex = state.players.findIndex((p) => p.id === profile.id);
  const opponents = state.players.filter((p) => p.id !== profile.id);
  const positions = ["top", "left", "right"];
  $("#opponents").innerHTML = opponents.map((p, i) => `
    <div class="opponent ${positions[i % 3]} ${p.id === state.currentPlayerId ? "active" : ""}">
      <div class="opponent-card-row">${Array.from({length:Math.min(p.cards,8)},() => '<i class="mini-card"></i>').join("")}</div>
      <div class="avatar">${avatar(p.avatar)}</div>
      <strong>${escapeHtml(p.name)}${p.unoCalled ? " · UNO" : ""}</strong>
      <small>${p.cards} cards</small>
    </div>`).join("");

  const top = state.topCard;
  const discard = $("#discardCard");
  discard.className = "card discard-card " + (top ? cardClass(top) : "");
  discard.innerHTML = top ? `<span class="${top.type === "number" ? "card-number" : "card-symbol"}">${cardLabel(top)}</span>` : "";
  $("#colorIndicator").style.background = state.activeColor === "wild" ? "#fff" : `var(--${state.activeColor})`;

  const isMyTurn = state.currentPlayerId === profile.id && state.status === "playing";
  $("#drawBtn").disabled = !isMyTurn;
  const me = state.players.find((p) => p.id === profile.id);
  $("#unoBtn").disabled = !isMyTurn || !me || me.cards !== 1;
  $("#turnBanner").textContent = isMyTurn ? "Your turn" : `${state.players.find((p) => p.id === state.currentPlayerId)?.name || "Waiting"}'s turn`;

  $("#myCards").innerHTML = state.hand.map((card) => `
    <button class="card discard-card ${cardClass(card)}" data-card-id="${card.id}" ${isMyTurn ? "" : "disabled"}>
      <span class="${card.type === "number" ? "card-number" : "card-symbol"}">${cardLabel(card)}</span>
    </button>`).join("");

  renderChat(state.chat);
  $("#actionFeed").innerHTML = (state.chat || []).slice(-3).map((m) => `<div>${escapeHtml(m.text || m.text)}</div>`).join("");
  if (state.topCard?.type === "wild4") {
    $("#actionFeed").innerHTML += `<div><button id="challengeWd4" style="border:0;background:none;color:#f7bd2d;font-weight:800">Challenge +4</button></div>`;
  }
  const catchable = state.players.find((p) => p.id !== profile.id && p.cards === 1 && !p.unoCalled);
  if (catchable) {
    $("#actionFeed").innerHTML += `<div><button data-catch-uno="${catchable.id}" style="border:0;background:none;color:#ef476f;font-weight:800">Catch ${escapeHtml(catchable.name)}</button></div>`;
  }
  if (state.status === "finished") showWinner(state);
}

document.addEventListener("click", (event) => {
  const cardButton = event.target.closest("[data-card-id]");
  if (!cardButton) return;
  const card = room.hand.find((c) => c.id === cardButton.dataset.cardId);
  if (!card) return;
  if (card.type === "wild" || card.type === "wild4") {
    openModal(`
      <h2>Choose a color</h2>
      <div style="display:grid;grid-template-columns:repeat(4,1fr);gap:10px">
        ${["red","blue","green","yellow"].map((color) => `<button class="icon-button" data-wild-color="${color}" style="background:var(--${color})"></button>`).join("")}
      </div>`);
    selectedCardId = card.id;
  } else {
    playCard(card.id);
  }
});

document.addEventListener("click", (event) => {
  if (!event.target.dataset.wildColor) return;
  playCard(selectedCardId, event.target.dataset.wildColor);
  closeModal();
});

function playCard(cardId, color) {
  socket.emit("game:play", { cardId, color }, (res) => res.error && toast(res.error));
}

document.addEventListener("click", (event) => {
  if (event.target.id === "challengeWd4") {
    socket.emit("game:challengeWild4", {}, (res) => res.error && toast(res.error));
  }
  if (event.target.dataset.catchUno) {
    socket.emit("game:catchUno", { playerId: event.target.dataset.catchUno }, (res) => res.error && toast(res.error));
  }
});

$("#drawBtn").onclick = () => socket.emit("game:draw", {}, (res) => res.error && toast(res.error));
$("#unoBtn").onclick = () => socket.emit("game:uno", {}, (res) => res.error && toast(res.error));

$("#gameChat").onclick = () => $("#chatPanel").classList.add("open");
$("#closeChat").onclick = () => $("#chatPanel").classList.remove("open");
$("#chatForm").onsubmit = (event) => {
  event.preventDefault();
  const input = $("#chatInput");
  if (!input.value.trim()) return;
  socket.emit("chat:send", { text: input.value }, (res) => res.error && toast(res.error));
  input.value = "";
};
function renderChat(messages) {
  $("#chatMessages").innerHTML = (messages || []).slice(-50).map((m) =>
    m.system ? `<div class="chat-message"><strong>System</strong>${escapeHtml(m.text)}</div>`
      : `<div class="chat-message"><strong>${escapeHtml(m.name)}</strong>${escapeHtml(m.text)}</div>`).join("");
  $("#chatMessages").scrollTop = $("#chatMessages").scrollHeight;
}

$("#leaveGame").onclick = () => {
  socket.emit("room:leave");
  localStorage.removeItem("unoRoomCode");
  showScreen("menu");
};

$("#reactions").addEventListener("click", (event) => {
  if (event.target.dataset.emoji) socket.emit("reaction", { emoji: event.target.dataset.emoji });
});
socket.on("reaction", ({ playerId, emoji }) => {
  const reaction = document.createElement("div");
  reaction.textContent = emoji;
  reaction.style.cssText = "position:fixed;z-index:180;font-size:42px;left:50%;bottom:30%;animation:reactionFloat 1.4s ease forwards";
  document.body.appendChild(reaction);
  setTimeout(() => reaction.remove(), 1400);
});

function showWinner(state) {
  const winner = state.players.find((p) => p.id === state.winnerId);
  if (!winner) return;
  openModal(`
    <h2 style="text-align:center;font-size:32px">🎉 ${escapeHtml(winner.name)} wins!</h2>
    <p style="text-align:center;color:#b7c1d6">Match complete</p>
    ${state.hostId === profile.id ? '<button class="primary-button" id="rematchBtn">Start Rematch</button>' : ""}
  `);
  startConfetti();
}
document.addEventListener("click", (event) => {
  if (event.target.id !== "rematchBtn") return;
  socket.emit("room:rematch", {}, (res) => {
    if (res.error) return toast(res.error);
    closeModal();
  });
});

function startConfetti() {
  const canvas = $("#confetti");
  const ctx = canvas.getContext("2d");
  canvas.width = innerWidth; canvas.height = innerHeight;
  const pieces = Array.from({length:100}, () => ({x:Math.random()*canvas.width,y:-20-Math.random()*canvas.height,v:2+Math.random()*4,c:["#ef476f","#3478f6","#31c48d","#f7bd2d"][Math.floor(Math.random()*4)]}));
  let frame = 0;
  function draw() {
    ctx.clearRect(0,0,canvas.width,canvas.height);
    pieces.forEach((p) => { p.y += p.v; ctx.fillStyle=p.c; ctx.fillRect(p.x,p.y,7,12); });
    if (++frame < 180) requestAnimationFrame(draw); else ctx.clearRect(0,0,canvas.width,canvas.height);
  }
  draw();
}

socket.on("connect_error", () => toast("Connecting to game server..."));
socket.on("disconnect", () => toast("Connection lost — reconnecting"));
socket.on("connect", () => {
  const code = localStorage.getItem("unoRoomCode");
  const reconnectToken = localStorage.getItem("unoReconnectToken");
  if (code && reconnectToken) {
    socket.emit("room:reconnect", { code, reconnectToken }, (res) => {
      if (res.error) localStorage.removeItem("unoRoomCode");
    });
  }
});
