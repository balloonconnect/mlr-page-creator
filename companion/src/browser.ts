import { chromium, type Browser } from 'playwright-core';
import fs from 'node:fs';

const SYSTEM_CHROME = [
  process.env.MLR_CHROME,
  '/usr/bin/google-chrome',
  '/usr/bin/google-chrome-stable',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  process.env.LOCALAPPDATA ? process.env.LOCALAPPDATA + '\\Google\\Chrome\\Application\\chrome.exe' : '',
  '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
  '/Applications/Chromium.app/Contents/MacOS/Chromium',
  (process.env.HOME ?? '') + '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/microsoft-edge',
].filter(Boolean) as string[];

/** Launches headless Chromium: MLR_CHROME override, then Playwright's managed Chromium, then a system Chrome/Edge. */
export async function launchBrowser(): Promise<Browser> {
  const asRoot = typeof process.getuid === 'function' && process.getuid() === 0;
  const args = asRoot ? ['--no-sandbox'] : [];
  const override = process.env.MLR_CHROME;
  const errors: string[] = [];
  const tryExe = async (exe?: string) => {
    try {
      return await chromium.launch({ headless: true, args, ...(exe ? { executablePath: exe } : {}) });
    } catch (e) {
      errors.push(`${exe ?? 'playwright chromium'}: ${(e as Error).message.split('\n')[0]}`);
      return null;
    }
  };
  if (override && fs.existsSync(override)) {
    const b = await tryExe(override);
    if (b) return b;
  }
  const managed = await tryExe();
  if (managed) return managed;
  for (const exe of SYSTEM_CHROME) {
    if (exe !== override && fs.existsSync(exe)) {
      const b = await tryExe(exe);
      if (b) return b;
    }
  }
  throw new Error(
    'No Chromium/Chrome could be started. Install Google Chrome or Microsoft Edge (or run "npx playwright-core install chromium" in this folder), or set MLR_CHROME to a Chrome/Edge executable.\n' +
      errors.join('\n'),
  );
}
