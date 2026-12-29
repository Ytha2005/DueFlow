const { app, BrowserWindow } = require('electron');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const ROOT = path.resolve(__dirname, '..', '..');
const OUT_DIR = path.join(ROOT, 'website', 'posters');
const HTML_PATH = path.join(__dirname, 'posters.html');

const FILES = [
  [1, '01-cover.png'],
  [2, '02-board.png'],
  [3, '03-platforms.png'],
  [4, '04-safe.png'],
];

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dueflow-posters-'));
app.setPath('userData', path.join(tmpDir, 'userdata'));
app.commandLine.appendSwitch('force-device-scale-factor', '1');

app.whenReady().then(async () => {
  try {
    fs.mkdirSync(OUT_DIR, { recursive: true });
    const win = new BrowserWindow({
      width: 1200,
      height: 1600,
      useContentSize: true,
      show: false,
      frame: false,
      backgroundColor: '#f4f2ec',
      webPreferences: { offscreen: true, contextIsolation: false },
    });
    win.setContentSize(1200, 1600);
    await win.loadURL(pathToFileURL(HTML_PATH).toString());
    await new Promise((r) => setTimeout(r, 300));

    win.webContents.debugger.attach('1.3');
    await win.webContents.debugger.sendCommand('Emulation.setDeviceMetricsOverride', {
      width: 1200,
      height: 1600,
      deviceScaleFactor: 1,
      mobile: false,
    });

    for (const [idx, filename] of FILES) {
      await win.webContents.executeJavaScript(`window.__showPoster(${idx})`);
      await new Promise((r) => setTimeout(r, 80));
      const shot = await win.webContents.debugger.sendCommand('Page.captureScreenshot', {
        format: 'png',
      });
      const outPath = path.join(OUT_DIR, filename);
      fs.writeFileSync(outPath, Buffer.from(shot.data, 'base64'));
      console.log('[posters] Saved', outPath);
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
    app.exit(0);
  }
});
