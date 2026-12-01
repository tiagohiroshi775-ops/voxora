'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),crypto=require('node:crypto');
const {execFileSync}=require('node:child_process'),{Client}=require('pg'),{decrypt}=require('../security/backup.cjs');
(async()=>{
 const connectionString=process.env.BACKUP_TEST_DATABASE_URL;
 // Deliberately refuse non-local or non-test databases. No production access.
 const url=new URL(connectionString);assert.equal(url.hostname,'127.0.0.1');assert.equal(url.pathname,'/voxora_test');assert.equal(url.username,'voxora_test');
 const pg=new Client({connectionString}),dir=fs.mkdtempSync(path.join(os.tmpdir(),'voxora-backup-ci-')),file=path.join(dir,'data.enc'),key=crypto.randomBytes(32);
 const payload={users:[{id:'test-user',name:'Test user'}],groups:[{id:'test-group',name:'Test group'}],sessions:{'test-session':{user:'test-user'}}};
 try{await pg.connect();await pg.query('CREATE TABLE voxora_state (id integer PRIMARY KEY CHECK (id=1), payload jsonb NOT NULL, revision bigint NOT NULL DEFAULT 0)');await pg.query('INSERT INTO voxora_state VALUES (1,$1::jsonb,7)',[JSON.stringify(payload)]);
 const env={...process.env,DATABASE_URL:connectionString,VOXORA_BACKUP_KEY:key.toString('hex')};const cli=(mode)=>execFileSync(process.execPath,[path.join(__dirname,'../security/backup.cjs'),mode,file],{env,stdio:'pipe'});cli('create');cli('verify');const encrypted=fs.readFileSync(file);assert.ok(!encrypted.includes(Buffer.from('test-user')));const result=decrypt(encrypted,key);assert.equal(String(result.revision),'7');assert.deepEqual(result.payload,{...payload,sessions:{}});await pg.query('CREATE TEMP TABLE recovered (payload jsonb NOT NULL)');await pg.query('INSERT INTO recovered VALUES ($1::jsonb)',[JSON.stringify(result.payload)]);assert.deepEqual((await pg.query('SELECT payload FROM recovered')).rows[0].payload,{...payload,sessions:{}});assert.throws(()=>decrypt(encrypted,crypto.randomBytes(32)));console.log('Encrypted backup created, verified and recovered in isolated PostgreSQL; no production data accessed.');
 }finally{await pg.end().catch(()=>{});fs.rmSync(dir,{recursive:true,force:true});}
})().catch(e=>{console.error(e.message);process.exitCode=1;});
