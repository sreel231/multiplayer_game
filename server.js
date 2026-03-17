// Create a simple Node.js multiplayer typing race server using express and socket.io.const express = require("express");
const express = require("express");
const http = require("http");
const { Server } = require("socket.io");
const path = require("path");

const app = express();
const server = http.createServer(app);
const io = new Server(server);

const PORT = process.env.PORT || 3000;

app.use(express.static(path.join(__dirname, "public")));

/*
  ============================================================
  MULTIPLAYER TYPING RACE GAME - SERVER
  ============================================================
  This server demonstrates:
  - Client-Server architecture
  - WebSocket persistent communication using Socket.IO
  - Server as single source of truth
  - Broadcast updates to all players
  - Direct emit for individual socket-specific messages if needed
  - Real-time synchronization of lobby/game state
  - Basic server-side validation of progress
  ============================================================
*/

// Random paragraphs used for the typing race
const paragraphs = [
    "Computer networks allow multiple devices to communicate and share resources efficiently across local and global environments.",
    "Socket communication enables real time exchange of information between clients and servers without repeated HTTP requests.",
    "In a client server model the server manages shared state while connected clients receive synchronized updates instantly.",
    "Typing games are a fun way to demonstrate live networking concepts such as broadcasting events and maintaining consistency.",
    "WebSocket connections remain open so that data can flow instantly in both directions between browser and server."
];

// Global in-memory game state
let gameState = {
    players: {}, // socket.id -> player object
    phase: "lobby", // lobby | countdown | racing | finished
    paragraph: "",
    countdownValue: 3,
    winner: null
};

// Utility: create clean public player data for broadcasting
function getPublicPlayers() {
    return Object.values(gameState.players).map((player) => ({
        id: player.id,
        username: player.username,
        ready: player.ready,
        progress: player.progress,
        wpm: player.wpm,
        finished: player.finished,
        finishTime: player.finishTime
    }));
}

// Utility: check if minimum 2 players and all are ready
function canStartGame() {
    const players = Object.values(gameState.players);
    if (players.length < 2) return false;
    return players.every((p) => p.ready);
}

// Utility: choose a random paragraph
function getRandomParagraph() {
    const index = Math.floor(Math.random() * paragraphs.length);
    return paragraphs[index];
}

// Broadcast the full synchronized game state to all clients
function broadcastState() {
    io.emit("update_players", {
        players: getPublicPlayers(),
        phase: gameState.phase,
        winner: gameState.winner,
        paragraph: gameState.paragraph
    });
}

// Reset only round-related data while keeping players connected
function resetRoundState() {
    gameState.phase = "lobby";
    gameState.paragraph = "";
    gameState.countdownValue = 3;
    gameState.winner = null;

    Object.values(gameState.players).forEach((player) => {
        player.ready = false;
        player.progress = 0;
        player.wpm = 0;
        player.finished = false;
        player.finishTime = null;
    });
}

// Start countdown and then begin the race
function startCountdownAndGame() {
    gameState.phase = "countdown";
    gameState.paragraph = getRandomParagraph();
    gameState.countdownValue = 3;
    gameState.winner = null;

    // Reset round stats just before the race begins
    Object.values(gameState.players).forEach((player) => {
        player.progress = 0;
        player.wpm = 0;
        player.finished = false;
        player.finishTime = null;
    });

    io.emit("countdown", {
        value: gameState.countdownValue,
        paragraph: gameState.paragraph
    });

    const interval = setInterval(() => {
        gameState.countdownValue--;

        if (gameState.countdownValue > 0) {
            io.emit("countdown", {
                value: gameState.countdownValue,
                paragraph: gameState.paragraph
            });
        } else {
            clearInterval(interval);
            gameState.phase = "racing";

            // Broadcast race start with the paragraph
            io.emit("start_game", {
                paragraph: gameState.paragraph,
                startedAt: Date.now()
            });

            broadcastState();
        }
    }, 1000);
}

io.on("connection", (socket) => {
    console.log(`Player connected: ${socket.id}`);

    /*
      ------------------------------------------------------------
      EVENT: join
      Client sends username to join the lobby.
      Server stores player in memory and broadcasts updated lobby.
      ------------------------------------------------------------
    */
    socket.on("join", (username) => {
        if (typeof username !== "string") return;

        const cleanUsername = username.trim().slice(0, 20);
        if (!cleanUsername) return;

        gameState.players[socket.id] = {
            id: socket.id,
            username: cleanUsername,
            ready: false,
            progress: 0,
            wpm: 0,
            finished: false,
            finishTime: null
        };

        // Direct emit to newly joined player with current state
        socket.emit("joined_successfully", {
            yourId: socket.id,
            phase: gameState.phase,
            paragraph: gameState.paragraph,
            winner: gameState.winner
        });

        // Broadcast updated player list to everyone
        broadcastState();
    });

    /*
      ------------------------------------------------------------
      EVENT: player_ready
      Client clicks Ready button.
      Server updates player readiness.
      If minimum 2 players and all ready, server starts countdown.
      ------------------------------------------------------------
    */
    socket.on("player_ready", () => {
        const player = gameState.players[socket.id];
        if (!player) return;
        if (gameState.phase !== "lobby") return;

        player.ready = true;
        broadcastState();

        if (canStartGame()) {
            startCountdownAndGame();
        }
    });

    /*
      ------------------------------------------------------------
      EVENT: progress
      Client sends current typing status.
      Server validates progress using actual typed text against
      the official paragraph before accepting the update.
      This prevents fake % values from the client.
      ------------------------------------------------------------
    */
    socket.on("progress", ({ typedText, wpm }) => {
        const player = gameState.players[socket.id];
        if (!player) return;
        if (gameState.phase !== "racing") return;
        if (player.finished) return;
        if (typeof typedText !== "string") return;

        const official = gameState.paragraph;
        const maxLen = official.length;

        // Server-side validation:
        // Count matching characters from the beginning only.
        let correctCount = 0;
        for (let i = 0; i < typedText.length && i < official.length; i++) {
            if (typedText[i] === official[i]) {
                correctCount++;
            } else {
                break;
            }
        }

        const progressPercent = Math.max(
            0,
            Math.min(100, Math.floor((correctCount / maxLen) * 100))
        );

        player.progress = progressPercent;
        player.wpm = Number.isFinite(wpm) ? Math.max(0, Math.floor(wpm)) : 0;

        // If player completed the paragraph, finish the race
        if (correctCount === official.length && !gameState.winner) {
            player.finished = true;
            player.finishTime = Date.now();
            player.progress = 100;

            gameState.phase = "finished";
            gameState.winner = {
                id: player.id,
                username: player.username
            };

            io.emit("player_finished", {
                winner: gameState.winner
            });

            broadcastState();
            return;
        }

        // Broadcast live progress to all clients
        broadcastState();
    });

    /*
      ------------------------------------------------------------
      EVENT: restart
      Any client can request Play Again after game ends.
      Server resets round state for all players and broadcasts lobby.
      ------------------------------------------------------------
    */
    socket.on("restart", () => {
        resetRoundState();
        broadcastState();
    });

    /*
      ------------------------------------------------------------
      DISCONNECT
      Remove player from server state and broadcast updates.
      If player leaves during game, remaining clients stay synced.
      ------------------------------------------------------------
    */
    socket.on("disconnect", () => {
        console.log(`Player disconnected: ${socket.id}`);

        const disconnectedPlayer = gameState.players[socket.id];
        delete gameState.players[socket.id];

        // If the winner disconnected after winning, keep result until restart
        if (
            disconnectedPlayer &&
            gameState.winner &&
            gameState.winner.id === socket.id
        ) {
            // Keep winner info for presentation clarity
        }

        // If fewer than 2 players remain during lobby/countdown/racing,
        // move back to lobby unless game already finished.
        if (
            Object.keys(gameState.players).length < 2 &&
            gameState.phase !== "finished"
        ) {
            gameState.phase = "lobby";
            Object.values(gameState.players).forEach((player) => {
                player.ready = false;
                player.progress = 0;
                player.wpm = 0;
                player.finished = false;
                player.finishTime = null;
            });
        }

        broadcastState();
    });
});

server.listen(PORT, () => {
    console.log(`Server running on port ${PORT}`);
});
