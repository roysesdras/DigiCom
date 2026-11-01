/**
 * DigiCom Multi-Core Sticky Cluster Manager
 * Spawns isolated Node.js workers across CPU cores with sticky session routing
 * Synchronized in real-time via Redis Pub/Sub Adapter
 */

const cluster = require('cluster');
const http = require('http');
const { setupMaster } = require('./sticky-cluster');

const PORT = parseInt(process.env.PORT || '3000', 10);
const WORKERS = parseInt(process.env.WEB_CONCURRENCY || '2', 10);

if (cluster.isPrimary) {
  console.log(`====================================================`);
  console.log(` 🚀 DigiCom Multi-Core Cluster Primary (PID: ${process.pid})`);
  console.log(` ⚡ Spawning ${WORKERS} worker processes across CPU cores...`);
  console.log(` 🌐 Sticky Load Balancing: least-connection`);
  console.log(`====================================================`);

  const primaryServer = http.createServer();
  setupMaster(primaryServer, {
    loadBalancingMethod: "least-connection"
  });

  primaryServer.listen(PORT, '0.0.0.0', () => {
    console.log(`[+] Primary cluster sticky listener active on 0.0.0.0:${PORT}`);
  });

  for (let i = 0; i < WORKERS; i++) {
    cluster.fork({ WORKER_INDEX: String(i), IS_STICKY_WORKER: 'true' });
  }

  cluster.on('exit', (worker, code, signal) => {
    console.warn(`[-] Worker PID ${worker.process.pid} terminated (${signal || code}). Respawning worker...`);
    cluster.fork({ WORKER_INDEX: String(worker.id), IS_STICKY_WORKER: 'true' });
  });
} else {
  // Workers execute server.js
  require('./server.js');
}
