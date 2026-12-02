'use strict';

const {readFile} = require('node:fs/promises');
const {join} = require('node:path');

const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const assets = new Map([
  ['/admin', ['index.html', 'text/html; charset=utf-8']],
  ['/admin/dashboard.css', ['dashboard.css', 'text/css; charset=utf-8']],
  ['/admin/dashboard.js', ['dashboard.js', 'application/javascript; charset=utf-8']],
]);

module.exports = function createAdmin({fail, json, db, pool, online, live, metrics}) {
  const ids = new Set((process.env.VOXORA_ADMIN_USER_IDS || '').split(',').map(id => id.trim()).filter(Boolean));
  if ([...ids].some(id => !uuid.test(id))) throw new Error('UUID administrativo inválido.');

  async function backupStatus() {
    if (!pool()) return {status:'unknown'};
    try {
      const {rows} = await pool().query('SELECT verified_at FROM voxora_backup_status WHERE id=1');
      if (!rows.length) return {status:'unknown'};
      const verifiedAt = rows[0].verified_at;
      return {status:Date.now() - verifiedAt.getTime() > 36 * 60 * 60 * 1000 ? 'stale' : 'verified',
        verifiedAt};
    } catch {
      return {status:'unavailable'};
    }
  }

  function authorize(session) {
    if (!session?.user) fail(401, 'Faça login para continuar.');
    if (!ids.has(session.user.id) || !session.user.totp || !session.secondFactor) {
      fail(403, 'Acesso administrativo negado.');
    }
  }

  return async function admin(req, res, pathname, session) {
    authorize(session());
    if (req.method !== 'GET') fail(405, 'Método inválido.');
    if (pathname === '/api/admin/metrics') {
      const backups = await backupStatus();
      authorize(session());
      const viewers = new Set();
      const calls = new Set();
      let connections = 0;
      let participants = 0;
      let screens = 0;
      let cameras = 0;
      for (const client of online.values()) {
        if (!live(client)) continue;
        viewers.add(client.uid);
        connections++;
        if (!client.room) continue;
        calls.add(client.room);
        participants++;
        if (client.screen) screens++;
        if (client.camera) cameras++;
      }
      return json(res, 200, {observedAt:new Date().toISOString(),
        users:{registered:db().users.length, online:viewers.size},
        realtime:{connections, calls:calls.size, participants, screens, cameras},
        process:metrics.snapshot(), backups});
    }
    const asset = assets.get(pathname);
    if (!asset) fail(404, 'Página não encontrada.');
    const data = await readFile(join(__dirname, asset[0]));
    authorize(session());
    res.writeHead(200, {'Content-Type':asset[1], 'Cache-Control':'no-store',
      'X-Robots-Tag':'noindex, nofollow'});
    res.end(data);
  };
};
