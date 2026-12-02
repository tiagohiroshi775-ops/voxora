'use strict';

const {dirname, join} = require('node:path');

function launchOptions() {
  const executablePath = process.env.VOXORA_TEST_CHROMIUM;
  const profile = process.env.VOXORA_TEST_PROFILE;
  const options = executablePath ? {executablePath} : {};
  if (!profile) return options;

  // Isolate the browser process without changing the driver's binary lookup.
  const testDir = dirname(profile);
  return {
    ...options,
    env: {
      ...process.env,
      XDG_CONFIG_HOME: join(testDir, 'config'),
      XDG_CACHE_HOME: join(testDir, 'cache'),
    },
  };
}

function trackPage(page, label) {
  page.on('crash', () => console.error(`Chromium renderer crashed (${label}, ${page.url()})`));
  page.on('pageerror', error => console.error(`Browser error (${label}):`, error));
  page.on('console', message => {
    if (['warning', 'error'].includes(message.type())) console.error(`Browser console (${label}):`, message.text());
  });
  return page;
}

module.exports = {launchOptions, trackPage};
