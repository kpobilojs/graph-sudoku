// Shared browser launcher for the e2e/QA suites.
// playwright-core comes from this repo's node_modules (npm install) or, on the original dev machine, from
// /edgar/autotests. The browser is $CHROME_PATH, else Google Chrome if installed, else Playwright's own
// Chromium (npx playwright-core install chromium).
'use strict';
const fs = require('fs');

function loadPlaywright() {
  for (const id of ['playwright-core', 'playwright', '/edgar/autotests/node_modules/playwright-core']) {
    try { return require(id); } catch (e) { /* try the next one */ }
  }
  throw new Error('playwright-core not found: run `npm install` in the repo root');
}

const { chromium } = loadPlaywright();

function launch() {
  const candidates = [process.env.CHROME_PATH, '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser']
    .filter(Boolean);
  const executablePath = candidates.find(p => { try { return fs.statSync(p).isFile(); } catch (e) { return false; } });
  return chromium.launch(executablePath ? { executablePath, headless: true } : { headless: true });
}

module.exports = { chromium, launch };
