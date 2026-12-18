/* SOCKET.IO REAL-TIME WRAPPER */

let socket = null;
let socketFallbackLoading = false;
const queuedSocketListeners = [];
const queuedSocketEmits = [];

function getSocketServerUrl() {
  if (window.location.protocol === 'file:') {
    return 'http://localhost:5000';
  }
  return (window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1')
    ? window.location.origin
    : 'https://epl3-backend.onrender.com';
}

function createSocketConnection() {
  socket = io(getSocketServerUrl(), {
    transports: ['websocket', 'polling'],
    reconnection: true,
    reconnectionAttempts: 20,
    reconnectionDelay: 1000
  });

  socket.on('connect', () => {
    console.log('⚡ Connected to EPL 3.0 Real-Time Socket Server');
  });

  socket.on('disconnect', () => {
    console.log('⚠️ Disconnected from Socket Server');
  });

  while (queuedSocketListeners.length > 0) {
    const [event, handler] = queuedSocketListeners.shift();
    socket.on(event, handler);
  }
  while (queuedSocketEmits.length > 0) {
    const [event, args] = queuedSocketEmits.shift();
    socket.emit(event, ...args);
  }

  return socket;
}

function loadSocketFallbackScript() {
  if (socketFallbackLoading) return;
  socketFallbackLoading = true;

  const script = document.createElement('script');
  script.src = 'https://cdn.socket.io/4.8.3/socket.io.min.js';
  script.onload = () => {
    if (typeof io !== 'undefined' && !socket) {
      createSocketConnection();
    }
  };
  script.onerror = () => {
    console.warn('Socket.IO fallback CDN failed to load');
  };
  document.head.appendChild(script);
}

const deferredSocketProxy = {
  on(event, handler) {
    if (socket) return socket.on(event, handler);
    queuedSocketListeners.push([event, handler]);
  },
  emit(event, ...args) {
    if (socket) return socket.emit(event, ...args);
    queuedSocketEmits.push([event, args]);
  }
};

function initSocket() {
  if (typeof io !== 'undefined') {
    return createSocketConnection();
  }
  if (!socketFallbackLoading) {
    console.warn('Socket.IO client library not loaded yet; loading CDN fallback');
    loadSocketFallbackScript();
  }
  return deferredSocketProxy;
}

function getSocket() {
  if (!socket) {
    return initSocket();
  }
  return socket;
}
