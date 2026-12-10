'use strict';

const {spawn} = require('node:child_process');
const {randomBytes} = require('node:crypto');
const {mkdir, mkdtemp, rm} = require('node:fs/promises');
const {tmpdir} = require('node:os');
const {join, resolve} = require('node:path');
const {once} = require('node:events');

const root = resolve(__dirname, '..');

function start(command, args, env, capture = false) {
  const child = spawn(command, args, {
    cwd: root,
    env,
    stdio: capture ? ['ignore', 'pipe', 'inherit'] : 'inherit',
  });
  return {child, done: once(child, 'exit')};
}

async function runIsolated(run, databaseUrl = '') {
  const port = process.env.VOXORA_TEST_PORT ?? '0';
  if (!/^\d{1,5}$/.test(port) || Number(port) > 65535) {
    throw new Error('VOXORA_TEST_PORT must be an integer from 0 to 65535');
  }
  const dir = await mkdtemp(join(tmpdir(), 'voxora-qa-'));
  const env = {
    ...process.env,
    DATABASE_URL: databaseUrl,
    RENDER: '',
    TURN_URL: '',
    TURN_USERNAME: '',
    TURN_CREDENTIAL: '',
    DATA_DIR: dir,
    PORT: String(Number(port)),
    VOXORA_BIND_HOST: '127.0.0.1',
    VOXORA_TOTP_KEY: randomBytes(32).toString('hex'),
    VOXORA_TEST_PROFILE: join(dir, 'electron'),
  };
  const server = start(process.execPath, ['server.js'], env, true);
  let timer;
  try {
    const ready = new Promise(resolve => {
      let output = '';
      server.child.stdout.on('data', chunk => {
        process.stdout.write(chunk);
        output = (output + chunk).slice(-1024);
        const match = output.match(/Voxora disponível na porta (\d+)\r?\n/);
        if (match) resolve(match[1]);
      });
    });
    const actualPort = await Promise.race([
      ready,
      server.done.then(([code, signal]) => { throw new Error(`Server exited: ${signal || code}`); }),
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('Server startup timed out')), 20000); }),
    ]);
    clearTimeout(timer);
    env.VOXORA_TEST_ORIGIN = `http://127.0.0.1:${actualPort}`;
    const response = await fetch(env.VOXORA_TEST_ORIGIN + '/healthz', {signal: AbortSignal.timeout(5000)});
    if (!response.ok) throw new Error(`Health check failed: HTTP ${response.status}`);
    await run(env);
  } finally {
    clearTimeout(timer);
    if (server.child.exitCode === null && server.child.signalCode === null && server.child.pid) server.child.kill();
    await server.done.catch(() => {});
    await rm(dir, {recursive: true, force: true, maxRetries: 5, retryDelay: 200});
  }
}

async function main() {
  const mode = process.argv[2];
  const scripts = {desktop:'desktop-parity.cjs', browser:'browser-smoke.cjs', social:'social-browser.cjs',
    sounds:'notification-sounds.cjs', mobile:'mobile-browser.cjs', calls:'call-permissions.cjs',
    'call-handoff':'call-handoff.cjs'};
  if (!Object.hasOwn(scripts, mode)) throw new Error('Choose ' + Object.keys(scripts).join(', '));
  const command = mode === 'desktop' ? require('../desktop/node_modules/electron') : process.execPath;
  const script = scripts[mode];
  await runIsolated(async env => {
    if (mode === 'desktop') await mkdir(env.VOXORA_TEST_PROFILE);
    const [code, signal] = await start(command, [join(__dirname, script)], env).done;
    if (code !== 0) throw new Error(`${mode} exited: ${signal || code}`);
  });
}

if (require.main === module) main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
module.exports = {runIsolated};
