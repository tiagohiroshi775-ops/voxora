'use strict';
const crypto=require('node:crypto');
const fs=require('node:fs');
const {Client}=require('pg');
const MAGIC=Buffer.from('VOXORA-BACKUP-1\n');
function encrypt(payload,key){if(key.length!==32)throw Error('Invalid backup key');const iv=crypto.randomBytes(12);const cipher=crypto.createCipheriv('aes-256-gcm',key,iv);cipher.setAAD(MAGIC);const data=Buffer.concat([cipher.update(Buffer.from(JSON.stringify(payload))),cipher.final()]);return Buffer.concat([MAGIC,iv,cipher.getAuthTag(),data]);}
function decrypt(data,key){if(key.length!==32||data.length<MAGIC.length+28||!data.subarray(0,MAGIC.length).equals(MAGIC))throw Error('Invalid backup');const n=MAGIC.length;const cipher=crypto.createDecipheriv('aes-256-gcm',key,data.subarray(n,n+12));cipher.setAAD(MAGIC);cipher.setAuthTag(data.subarray(n+12,n+28));return JSON.parse(Buffer.concat([cipher.update(data.subarray(n+28)),cipher.final()]).toString('utf8'));}
async function main() {
  const [mode,file,option] = process.argv.slice(2);
  if (option && (option !== '--record-status' || mode !== 'create')) throw Error('Invalid option');
  const hex = process.env.VOXORA_BACKUP_KEY || '';
  if (!/^[a-f0-9]{64}$/i.test(hex) || !file) throw Error('Set VOXORA_BACKUP_KEY and specify an output file');
  const key = Buffer.from(hex, 'hex');
  if (mode === 'verify') {
    const backup = decrypt(fs.readFileSync(file), key);
    if (backup.version !== 1 || !backup.payload || !Array.isArray(backup.payload.users) ||
        !Array.isArray(backup.payload.groups) || (backup.images && !Array.isArray(backup.images))) {
      throw Error('Invalid backup schema');
    }
    console.log('Backup integrity verified');
    return;
  }
  if (mode !== 'create' || !process.env.DATABASE_URL) {
    throw Error('Use create or verify; create requires DATABASE_URL');
  }
  const client = new Client({connectionString:process.env.DATABASE_URL});
  await client.connect();
  try {
    await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    const result = await client.query('SELECT payload,revision FROM voxora_state WHERE id=1');
    if (result.rowCount !== 1) throw Error('Missing database state');
    const backup = {version:1,createdAt:new Date().toISOString(),revision:result.rows[0].revision,
      payload:{...result.rows[0].payload,sessions:{}}};
    const table = await client.query("SELECT to_regclass('voxora_images') AS name");
    if (table.rows[0].name) {
      const images = await client.query('SELECT id,scope,mime,bytes FROM voxora_images ORDER BY id');
      backup.images = images.rows.map(image => ({...image,bytes:image.bytes.toString('base64')}));
    }
    await client.query('COMMIT');
    const bytes = encrypt(backup,key);
    fs.writeFileSync(file,bytes,{mode:0o600,flag:'wx'});
    decrypt(fs.readFileSync(file),key);
    if (option === '--record-status') {
      await client.query(`
        INSERT INTO voxora_backup_status (id, verified_at, revision) VALUES (1, $1, $2)
        ON CONFLICT (id) DO UPDATE SET verified_at = EXCLUDED.verified_at, revision = EXCLUDED.revision
        WHERE voxora_backup_status.verified_at < EXCLUDED.verified_at
      `, [new Date(), backup.revision]);
    }
    console.log('Encrypted backup created');
  } finally {
    await client.end();
  }
}
if(require.main===module)main().catch(()=>{console.error('Backup operation failed');process.exitCode=1;});module.exports={encrypt,decrypt};
