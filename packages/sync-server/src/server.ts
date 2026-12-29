import { networkInterfaces } from 'node:os';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createSyncServer } from './app.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const port = Number(process.env.PORT || 4789);
const host = process.env.HOST || '0.0.0.0';
const dataDir = process.env.DATA_DIR || resolve(process.cwd(), 'vault-data');
const publicDir = process.env.PUBLIC_DIR || resolve(__dirname, 'public');

const server = createSyncServer({ dataDir, publicDir });

function getLanIps(): string[] {
  const nets = networkInterfaces();
  const ips: string[] = [];
  for (const entries of Object.values(nets)) {
    for (const entry of entries ?? []) {
      if (entry.family === 'IPv4' && !entry.internal) {
        ips.push(entry.address);
      }
    }
  }
  return ips;
}

server.listen(port, host, () => {
  console.log(`[DueFlow Sync Server] Running (Zero-Knowledge AES-256-GCM E2EE Vault + Mobile PWA)`);
  console.log(`  Local:   http://127.0.0.1:${port}`);
  for (const ip of getLanIps()) {
    console.log(`  LAN:     http://${ip}:${port}  (手机同 Wi-Fi 扫码可用)`);
  }
  console.log(`  Vaults:  ${dataDir}`);
});
