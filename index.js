const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const cors = require('cors');

const app = express();
app.use(cors());
const server = http.createServer(app);
const io = new Server(server, { cors: { origin: "*" } });

const rooms = {};
const words = [
    // --- Tus Amigos ---
    "Fernando Gavilan", "Jeferson Pudin", "Antenor", "Carlitos", 
    "Angie Jaz21", "Andrea", "Bendin", "Bryan", "Flavio",

    // --- Personajes Graciosos y Cómicos Peruanos ---
    "La Chola Chabuca", "Melcochita", "Dayanita", 
    "Chupetín Trujillo", "Uchulu", "Jorge Benavides JB", "Tongo",

    // --- Streamers y YouTubers Peruanos ---
    "El_Zeein", "Sideral", "Cristorata", "Shuls", "Marina Gold",

    // --- Futbolistas Mega Conocidos ---
    "Lionel Messi", "Cristiano Ronaldo", "Paolo Guerrero", 
    "Neymar Jr", "Kylian Mbappé", "Oliver Sonne",

    // --- Cantantes Conocidos ---
    "Bad Bunny", "Shakira", "Karol G", "Pedro Suárez-Vértiz", 
    "BTS", "Christian Yaipén"
];

function shuffle(array) {
    for (let i = array.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [array[i], array[j]] = [array[j], array[i]];
    }
    return array;
}

io.on('connection', (socket) => {
    socket.on('create_room', (data) => {
        const roomCode = Math.random().toString(36).substring(2, 7).toUpperCase();
        rooms[roomCode] = { 
            players: [], 
            decisionVotes: {}, 
            gameActive: false, 
            hostId: socket.id,
            timerLimit: Math.max(10, parseInt(data.timer) || 30),
            timer: null,
            turnOrder: []
        };
        socket.emit('room_created', roomCode);
    });

    // En el evento join_room
// 2. ACTUALIZACIÓN DEL SALUDO AL UNIRSE
socket.on('join_room', (data) => {
    const { roomCode, nickname } = data;
    if (!rooms[roomCode]) return socket.emit('error_msg', 'La sala no existe.');
    
    socket.join(roomCode);
    
    // Si la partida está activa, entra como espectador
    const role = rooms[roomCode].gameActive ? "viewer" : null;
    rooms[roomCode].players.push({ id: socket.id, nickname: nickname, role: role });
    
    socket.emit('join_room_success', roomCode);

    io.to(roomCode).emit('update_players', { 
        players: rooms[roomCode].players, 
        hostId: rooms[roomCode].hostId 
    });

    // MENSAJE DEL BOT PERSONALIZADO
    const insultosEntrada = ["al idiota de", "al tarado de", "al animal de", "al payaso de"];
    const insultoRandom = insultosEntrada[Math.floor(Math.random() * insultosEntrada.length)];

    io.to(roomCode).emit('receive_message', { 
        nickname: "BOT", 
        message: `Bienvenido ${insultoRandom} ${nickname}. ¡GO!` 
    });
    
    // Si es espectador, le avisamos de una vez
    if(role === "viewer") {
        socket.emit('receive_message', { 
            nickname: "BOT", 
            message: "Entraste tarde gil. Quédate de mirón hasta que acabe la partida." 
        });
    }
});

    socket.on('start_game', (roomCode) => {
    const room = rooms[roomCode];
    
    // Validación de seguridad: min 3 jugadores incluyendo los que eran viewers
    if (room && room.players.length >= 3) {
        room.gameActive = true;

        // 1. RESETEO DE ROLES: Todos los que estaban mirando ahora son jugadores
        room.players.forEach(p => p.role = "player");

        // 2. GENERAR ORDEN ALEATORIO: Barajamos a todos los participantes
        room.turnOrder = shuffle([...room.players]);

        // 3. SELECCIÓN DE PALABRA Y ASIGNACIÓN DE IMPOSTOR
        const secretWord = words[Math.floor(Math.random() * words.length)];
        const impostorIndex = Math.floor(Math.random() * room.players.length);

        room.players.forEach((p, i) => {
            // Asignamos el rol de impostor al índice aleatorio
            p.role = (i === impostorIndex) ? "impostor" : "player";
            
            // Enviamos la palabra (o ???) a cada jugador individualmente
            io.to(p.id).emit('game_started', { 
                role: p.role, 
                word: p.role === "impostor" ? "???" : secretWord 
            });
        });

        // 4. INICIAR FASE DE DEBATE
        startDebateRound(roomCode);
    } else {
        socket.emit('error_msg', 'Necesitas al menos 3 jugadores para iniciar la masacre.');
    }
});

function startDebateRound(roomCode) {
    const room = rooms[roomCode];
    if(!room) return;
    room.currentTurnIndex = 0;
    room.decisionVotes = {}; // Limpiamos votos de decisión previos
    runNextTurn(roomCode);
}

function runNextTurn(roomCode) {
    const room = rooms[roomCode];
    if (!room || !room.gameActive) return;

    // Solo recorremos a los jugadores que estaban al inicio de la partida (turnOrder)
    if (room.currentTurnIndex < room.turnOrder.length) {
        let timeLeft = room.timerLimit;
        const currentPlayer = room.turnOrder[room.currentTurnIndex];
        
        // Notificamos a quién le toca hablar
        io.to(roomCode).emit('next_turn', { 
            nickname: currentPlayer.nickname, 
            id: currentPlayer.id 
        });

        if (room.timer) clearInterval(room.timer);
        
        room.timer = setInterval(() => {
            timeLeft--;
            io.to(roomCode).emit('timer_update', Math.max(0, timeLeft)); // Evita números negativos
            
            if (timeLeft <= 0) {
                clearInterval(room.timer);
                room.currentTurnIndex++;
                runNextTurn(roomCode); // Salto recursivo al siguiente turno
            }
        }, 1000);
    } else {
        // AL TERMINAR TODOS LOS TURNOS, SE ACTIVA LA DECISIÓN POR MAYORÍA
        io.to(roomCode).emit('decision_phase');
    }
}

// CORRECCIÓN EN VOTE_TO_ACTION (Decidir si votar o debatir)
socket.on('vote_to_action', (data) => {
    const { roomCode, action } = data;
    const room = rooms[roomCode];
    if (room && room.gameActive) {
        const me = room.players.find(p => p.id === socket.id);
        if (me && me.role === "viewer") return; // Bloqueo total para mirones

        room.decisionVotes[socket.id] = action;
        
        // CONTAR SOLO JUGADORES ACTIVOS (Ignorar viewers)
        const activePlayers = room.players.filter(p => p.role === "player" || p.role === "impostor");
        
        if (Object.keys(room.decisionVotes).length >= activePlayers.length) {
            const wantVote = Object.values(room.decisionVotes).filter(v => v === 'vote').length;
            io.to(roomCode).emit('reset_decision_ui');

            if (wantVote > activePlayers.length / 2) {
                io.to(roomCode).emit('start_voting_phase');
                io.to(roomCode).emit('candidates_list', activePlayers);
            } else {
                startDebateRound(roomCode);
            }
            room.decisionVotes = {};
        }
    }
});

    socket.on('request_players_to_vote', (roomCode) => {
        if(rooms[roomCode]) socket.emit('candidates_list', rooms[roomCode].players);
    });

    socket.on('cast_vote', (data) => {
    const { roomCode, votedId } = data;
    const room = rooms[roomCode];
    
    if (room && room.gameActive) {
        // 1. SEGURIDAD: Validar que quien vota no sea un espectador
        const me = room.players.find(p => p.id === socket.id);
        if (me && me.role === "viewer") return; 

        room.votes = room.votes || {};
        room.votes[socket.id] = votedId;

        // 2. FILTRADO: Definimos quiénes son los jugadores que SÍ están jugando
        const activePlayers = room.players.filter(p => p.role === "player" || p.role === "impostor");

        // 3. CONDICIÓN DE CIERRE: ¿Ya votaron todos los que DEBÍAN votar?
        if (Object.keys(room.votes).length >= activePlayers.length) {
            const count = {};
            Object.values(room.votes).forEach(id => count[id] = (count[id] || 0) + 1);
            
            // Encontrar al más votado
            const expelledId = Object.keys(count).reduce((a, b) => count[a] > count[b] ? a : b);
            const p = room.players.find(player => player.id === expelledId);

            // 4. LÓGICA DE RESULTADO
            let msg = "";
            if (p && p.role === "impostor") {
                msg = `¡${p.nickname} era el Impostor! GANAN LOS JUGADORES.`;
            } else {
                msg = `Burros Expulsaron a ${p ? p.nickname : 'alguien'} y era inocente. ¡EL IMPOSTOR GANA!`;
            }

            // 5. FINALIZACIÓN Y LIMPIEZA DE ESTADO
            room.gameActive = false; 
            if(room.timer) clearInterval(room.timer);
            room.votes = {}; 
            
            // Emitimos el final a todos (jugadores y espectadores)
            io.to(roomCode).emit('game_over', { message: msg });
            
            // Refrescamos la lista para que el Host vea el botón de "EMPEZAR PARTIDA"
            io.to(roomCode).emit('update_players', { 
                players: room.players, 
                hostId: room.hostId 
            });
        }
    }
});

    socket.on('disconnecting', () => {
    // Obtenemos las salas en las que está el socket (menos su propio ID)
    const userRooms = Array.from(socket.rooms).filter(r => r !== socket.id);

    userRooms.forEach(code => {
        const room = rooms[code];
        if (room) {
            const leaver = room.players.find(p => p.id === socket.id);
            
            // 1. ELIMINAR DE LA LISTA
            room.players = room.players.filter(p => p.id !== socket.id);
            
            if (room.players.length === 0) {
                if(room.timer) clearInterval(room.timer);
                delete rooms[code];
            } else {
                // 2. EL MENSAJE DE DESPEDIDA (Lo que buscabas)
                io.to(code).emit('receive_message', { 
                    nickname: "BOT", 
                    message: `${leaver ? leaver.nickname : 'Alguien'} se salió por gil.` 
                });

                // 3. LÓGICA DE PARTIDA EN CURSO
                if (room.gameActive) {
                    // Si el que se fue era el impostor -> Partida terminada
                    if (leaver && leaver.role === "impostor") {
                        room.gameActive = false;
                        if(room.timer) clearInterval(room.timer);
                        io.to(code).emit('game_over', { message: "El impostor se salió por gil. ¡Partida terminada!" });
                    } 
                    // Si quedan menos de 3 reales -> Ya no tiene sentido
                    else {
                        const activeNow = room.players.filter(p => p.role === "player" || p.role === "impostor");
                        if (activeNow.length < 2) { // Si queda solo 1 o ninguno de los que jugaban
                            room.gameActive = false;
                            if(room.timer) clearInterval(room.timer);
                            io.to(code).emit('game_over', { message: "Se fueron demasiados. Esperen a que alguien más se una para iniciar nueva partida." });
                        }
                    }
                }

                // 4. SUCESIÓN DE LÍDER (Si el que se fue era el Host)
                if (room.hostId === socket.id && room.players.length > 0) {
                    room.hostId = room.players[0].id;
                    io.to(code).emit('receive_message', { 
                        nickname: "BOT", 
                        message: `¡${room.players[0].nickname} es el nuevo lider del clan porque el otro abandonó!` 
                    });
                }

                // 5. ACTUALIZAR INTERFAZ PARA TODOS
                io.to(code).emit('update_players', { players: room.players, hostId: room.hostId });
            }
        }
    });
});

socket.on('check_my_role', (roomCode) => {
    const room = rooms[roomCode];
    if (room) {
        const me = room.players.find(p => p.id === socket.id);
        socket.emit('your_role_is', me ? me.role : "viewer");
    }
});


// Validador de rol para la fase de votación
socket.on('check_my_role_before_voting', (roomCode) => {
    const room = rooms[roomCode];
    if (room) {
        const me = room.players.find(p => p.id === socket.id);
        // Enviamos true solo si el jugador existe y NO es espectador
        socket.emit('can_open_voting', me && me.role !== "viewer");
    }
});

    socket.on('terminate_game', (roomCode) => {
        if (rooms[roomCode] && socket.id === rooms[roomCode].hostId) {
            io.to(roomCode).emit('room_terminated');
            delete rooms[roomCode];
        }
    });

    socket.on('send_message', (d) => io.to(d.roomCode).emit('receive_message', { nickname: d.nickname, message: d.message }));
});

const PORT = process.env.PORT || 3000;

server.listen(PORT, () => {
    console.log("Servidor corriendo en el puerto", PORT);
});