const { app, BrowserWindow } = require('electron');
const { spawn, execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const FPS = 30;
const DURATION_SEC = 26;
const TOTAL_FRAMES = FPS * DURATION_SEC; // 780 frames @ 1920x1080

const ROOT = path.resolve(__dirname, '..', '..');
const OUT_DIR = path.join(ROOT, 'website', 'assets');
const OUT_MP4 = path.join(OUT_DIR, 'dueflow-promo.mp4');
const OUT_POSTER = path.join(OUT_DIR, 'promo-poster.png');
const STAGE_HTML = path.join(__dirname, 'stage.html');
const AUDIO_PY = path.join(__dirname, 'audio.py');

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dueflow-promo-'));
app.setPath('userData', path.join(tmpDir, 'userdata'));
app.commandLine.appendSwitch('force-device-scale-factor', '1');
app.commandLine.appendSwitch('disable-gpu-vsync');

app.whenReady().then(async () => {
  try {
    fs.mkdirSync(OUT_DIR, { recursive: true });
    const wavPath = path.join(tmpDir, 'soundtrack.wav');
    console.log('[promo] Synthesizing ambient soundtrack...');
    execFileSync('python3', [AUDIO_PY, wavPath], { stdio: 'inherit' });

    const win = new BrowserWindow({
      width: 1920,
      height: 1080,
      useContentSize: true,
      show: false,
      frame: false,
      backgroundColor: '#f6f7f9',
      webPreferences: {
        offscreen: true,
        contextIsolation: false,
        nodeIntegration: false,
        backgroundThrottling: false,
      },
    });
    win.setContentSize(1920, 1080);

    await win.loadURL(pathToFileURL(STAGE_HTML).toString());
    await new Promise((r) => setTimeout(r, 300));

    win.webContents.debugger.attach('1.3');
    await win.webContents.debugger.sendCommand('Emulation.setDeviceMetricsOverride', {
      width: 1920,
      height: 1080,
      deviceScaleFactor: 1,
      mobile: false,
    });

    const ffmpeg = spawn(
      'ffmpeg',
      [
        '-y',
        '-f', 'image2pipe',
        '-vcodec', 'mjpeg',
        '-framerate', String(FPS),
        '-i', 'pipe:0',
        '-i', wavPath,
        '-c:v', 'libx264',
        '-preset', 'medium',
        '-crf', '17',
        '-pix_fmt', 'yuv420p',
        '-c:a', 'aac',
        '-b:a', '192k',
        '-movflags', '+faststart',
        '-shortest',
        OUT_MP4,
      ],
      { stdio: ['pipe', 'ignore', 'pipe'] }
    );

    let ffErr = '';
    ffmpeg.stderr.on('data', (chunk) => {
      ffErr += chunk.toString();
    });

    const posterFrame = Math.round(6.0 * FPS);
    console.log(`[promo] Rendering ${TOTAL_FRAMES} frames at 1920x1080 @ ${FPS}fps...`);
    const t0 = Date.now();

    for (let f = 0; f < TOTAL_FRAMES; f++) {
      const sec = f / FPS;
      await win.webContents.executeJavaScript(`window.__seekTo(${sec.toFixed(4)})`);
      if (f === posterFrame) {
        const pngShot = await win.webContents.debugger.sendCommand('Page.captureScreenshot', {
          format: 'png',
        });
        fs.writeFileSync(OUT_POSTER, Buffer.from(pngShot.data, 'base64'));
      }
      const shot = await win.webContents.debugger.sendCommand('Page.captureScreenshot', {
        format: 'jpeg',
        quality: 94,
      });
      const buf = Buffer.from(shot.data, 'base64');
      if (!ffmpeg.stdin.write(buf)) {
        await new Promise((resolve) => ffmpeg.stdin.once('drain', resolve));
      }
      if ((f + 1) % 120 === 0 || f === TOTAL_FRAMES - 1) {
        console.log(`[promo] Progress: ${f + 1}/${TOTAL_FRAMES} (${(((f + 1) / TOTAL_FRAMES) * 100).toFixed(0)}%)`);
      }
    }

    ffmpeg.stdin.end();
    await new Promise((resolve, reject) => {
      ffmpeg.on('close', (code) => {
        if (code === 0) resolve();
        else reject(new Error(`ffmpeg exited ${code}: ${ffErr.slice(-800)}`));
      });
    });

    const stats = fs.statSync(OUT_MP4);
    console.log(`[promo] Done in ${((Date.now() - t0) / 1000).toFixed(1)}s -> ${OUT_MP4} (${(stats.size / 1024 / 1024).toFixed(2)} MB)`);
    console.log(`[promo] Poster -> ${OUT_POSTER}`);
  } catch (err) {
    console.error('[promo] FAILED:', err);
    process.exitCode = 1;
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
    app.exit(process.exitCode || 0);
  }
});
