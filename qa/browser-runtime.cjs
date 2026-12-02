'use strict';

function launchOptions() {
  const executablePath = process.env.VOXORA_TEST_CHROMIUM;
  return executablePath ? {executablePath} : {};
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
