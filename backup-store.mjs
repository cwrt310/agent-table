/** Create a standalone SQLite backup. Check migration and a second startup on a disposable copy only. */
import {DatabaseSync,backup} from 'node:sqlite';
import {randomUUID} from 'node:crypto';
import {isDeepStrictEqual} from 'node:util';
import {join,resolve,basename,dirname} from 'node:path';
import {copyFile,mkdtemp,unlink,rmdir} from 'node:fs/promises';
import {openStore} from './local-store.mjs';

if(process.env.AGENT_TABLE_DATA===':memory:')throw Error('内存库无法跨进程备份');
const root=resolve(process.env.AGENT_TABLE_DATA||join(import.meta.dirname,'.local'));
const source=join(root,'board.db');
const dest=join(root,'backup-'+randomUUID()+'.sqlite');
function read(file){
 const db=new DatabaseSync(file,{readOnly:true});
 try{
  if(db.prepare('PRAGMA quick_check').get().quick_check!=='ok'||db.prepare('PRAGMA foreign_key_check').get())
   throw Error('会议库完整性检查未通过');
  if(db.prepare('PRAGMA user_version').get().user_version===0){
   const record=db.prepare("SELECT v FROM objects WHERE k='agent-table-v1.json'").get();
   if(!record)throw Error('未找到可核对的旧版记录');
   return JSON.parse(record.v);
  }
 }finally{db.close()}
 const store=openStore(file,{readOnly:true});
 try{return store.snapshot()}finally{store.close()}
}
const live=new DatabaseSync(source,{readOnly:true});
try{await backup(live,dest)}finally{live.close()}
console.log('SQLite 备份',dest);
const original=read(dest);
const scratch=await mkdtemp(join(root,'verify-'));
const trial=join(scratch,'test.db');
try{
 await copyFile(dest,trial);
 const upgraded=openStore(trial);
 try{
  if(!isDeepStrictEqual(upgraded.snapshot(),original))throw Error('演练库与备份内容不一致');
 }finally{upgraded.close()}
 if(!isDeepStrictEqual(read(trial),original))throw Error('演练库重新打开不一致');
 if(!isDeepStrictEqual(read(source),original))throw Error('源库已有变化，请在停写后重新备份');
 console.log(JSON.stringify({verified:true,version:original.version,rooms:original.rooms.length,
  receipts:original.receipts.length,sending:Object.values(original.modelRequests||{}).filter(c=>c.state==='sending').length}));
}finally{
 if(dirname(scratch)===root&&basename(scratch).startsWith('verify-')){
  for(const suffix of ['-wal','-shm','-journal','']){
   try{await unlink(trial+suffix)}catch(e){if(e.code!=='ENOENT')throw e}
  }
  await rmdir(scratch);
 }
}
