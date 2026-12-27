// SQLite storage for the loopback service. The hosted worker keeps its bucket adapter.
import {DatabaseSync} from 'node:sqlite';
import {randomUUID} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';
import {setImmediate as yieldTurn} from 'node:timers/promises';
import {isDeepStrictEqual} from 'node:util';
import {seed} from './model.mjs';

const collections=['drafts','comments','votes','tasks','issues','archivedIssues','modelChecks'];
const schema=`
 CREATE TABLE meta(id INTEGER PRIMARY KEY CHECK(id=1),version INTEGER NOT NULL,tag TEXT NOT NULL,data TEXT NOT NULL);
 CREATE TABLE rooms(id TEXT PRIMARY KEY NOT NULL,ordinal INTEGER UNIQUE NOT NULL,title_json TEXT NOT NULL,
   exercise INTEGER NOT NULL,tag TEXT NOT NULL,data TEXT NOT NULL);
 CREATE INDEX formal_order ON rooms(exercise,ordinal DESC);
 CREATE TABLE entries(room TEXT NOT NULL REFERENCES rooms(id),kind TEXT NOT NULL,pos INTEGER NOT NULL,
   data TEXT NOT NULL,PRIMARY KEY(room,kind,pos)) WITHOUT ROWID;
 CREATE TABLE receipts(seq INTEGER PRIMARY KEY,id TEXT UNIQUE NOT NULL,data TEXT NOT NULL);
 CREATE TABLE invites(seq INTEGER PRIMARY KEY,id TEXT UNIQUE NOT NULL,token_hash TEXT UNIQUE NOT NULL,
   room TEXT NOT NULL REFERENCES rooms(id),data TEXT NOT NULL);
 CREATE INDEX invites_room ON invites(room,seq);
 CREATE TABLE model_calls(id TEXT PRIMARY KEY NOT NULL,room TEXT NOT NULL REFERENCES rooms(id),data TEXT NOT NULL);
 CREATE INDEX calls_room ON model_calls(room);
 PRAGMA application_id=0x4f524254;
 PRAGMA user_version=2;
`;
const busyError=()=>Object.assign(Error('写入繁忙，请稍后用原请求编号核对或重试'),{status:503,code:'STORE_BUSY'});
const decode=row=>JSON.parse(row.data);
// Keys cross SQLite's UTF-8 boundary. Reject lossy encodings before any write.
const validId=value=>typeof value==='string' && value.length>0 && value.isWellFormed() && !value.includes('\0');
function requireId(value){
 if(!validId(value))throw Object.assign(Error('记录编号无效'),{status:400});
 return value;
}
function receiptId(r){return requireId(typeof r==='string'?r:r.id)}

export function openStore(file,{readOnly=false}={}){
 const db=new DatabaseSync(file,{readOnly});
 const statements=new Map();
 function sql(text){
  if(!statements.has(text))statements.set(text,db.prepare(text));
  return statements.get(text);
 }
 function atomic(mode,fn){
  db.exec(mode);
  try{
   const out=fn();
   if(out?.then)throw Error('存储事务必须同步完成');
   db.exec('COMMIT');
   return out;
  }catch(err){
   if(db.isTransaction)db.exec('ROLLBACK');
   throw err;
  }
 }
 const stats={commits:0,replays:0,rollbacks:0,busyRetries:0,rejected:0,peakQueued:0,
  entriesWritten:0,receiptsWritten:0,readSnapshots:0,roomsRead:0,tagChecks:0};
 const elapsed=[];
 let tail=Promise.resolve(),queued=0,directoryTag,directoryRows;

 function splitRoom(room){
  const fields={...room};
  for(const kind of collections)if(Array.isArray(fields[kind]))fields[kind]=[];
  return JSON.stringify(fields);
 }
 function saveRoom(room,ordinal,prior){
  const id=requireId(room.id);
  if(prior){
   sql('UPDATE rooms SET title_json=?,exercise=?,tag=?,data=? WHERE id=?')
    .run(JSON.stringify(room.title),Number(!!room.exercise),randomUUID(),splitRoom(room),id);
  }else{
   sql('INSERT INTO rooms(id,ordinal,title_json,exercise,tag,data) VALUES(?,?,?,?,?,?)')
    .run(id,ordinal,JSON.stringify(room.title),Number(!!room.exercise),randomUUID(),splitRoom(room));
  }
  let writes=0;
  for(const kind of collections){
   const rows=Array.isArray(room[kind])?room[kind]:[],saved=prior?.[kind]||[];
   if(rows.length<saved.length)throw Error('会议记录不能截断');
   for(let pos=0;pos<rows.length;pos++){
    const data=JSON.stringify(rows[pos]);
    if(data===saved[pos])continue;
    sql('INSERT INTO entries(room,kind,pos,data) VALUES(?,?,?,?) ON CONFLICT(room,kind,pos) DO UPDATE SET data=excluded.data')
     .run(id,kind,pos,data);
    writes++;
   }
  }
  return writes;
 }
 function loadRoom(row,prior){
  const room=decode(row);
  if(room.id!==row.id)throw Error('会议编号不匹配');
  const records=sql('SELECT kind,pos,data FROM entries WHERE room=? ORDER BY kind,pos').all(row.id);
  for(const record of records){
   const {kind,pos}=record;
   if(!collections.includes(kind)||room[kind]?.length!==pos)throw Error('会议明细顺序不完整');
   room[kind].push(decode(record));
   if(prior)(prior[kind]??=[]).push(record.data);
  }
  return room;
 }
 function saveReceipt(r){sql('INSERT INTO receipts(id,data) VALUES(?,?)').run(receiptId(r),JSON.stringify(r))}
 function saveInvite(invite,prior){
  const data=JSON.stringify(invite);
  if(data===prior)return;
  if(prior!==undefined)sql('UPDATE invites SET data=? WHERE id=? AND room=?').run(data,invite.id,invite.room);
  else sql('INSERT INTO invites(id,token_hash,room,data) VALUES(?,?,?,?)')
    .run(requireId(invite.id),invite.tokenHash,invite.room,data);
 }
 function saveCall(id,call,prior){
  const data=JSON.stringify(call);
  if(data===prior)return;
  if(prior!==undefined)sql('UPDATE model_calls SET data=? WHERE id=? AND room=?').run(data,id,call.room);
  else sql('INSERT INTO model_calls(id,room,data) VALUES(?,?,?)').run(requireId(id),call.room,data);
 }
 function snapshot(){
  const meta=sql('SELECT version,data FROM meta WHERE id=1').get();
  const board={...decode(meta),version:meta.version};
  board.rooms=sql('SELECT id,data FROM rooms ORDER BY ordinal DESC').all().map(row=>loadRoom(row));
  board.receipts=sql('SELECT data FROM receipts ORDER BY seq').all().map(decode);
  const invites=sql('SELECT data FROM invites ORDER BY seq').all().map(decode);
  if(invites.length||Object.hasOwn(board,'guestInvites'))board.guestInvites=invites;
  const calls=sql('SELECT id,data FROM model_calls ORDER BY rowid').all();
  if(calls.length||Object.hasOwn(board,'modelRequests'))board.modelRequests=Object.fromEntries(calls.map(c=>[c.id,decode(c)]));
  return board;
 }
 function inspect(){
  const version=sql('PRAGMA user_version').get().user_version;
  const app=sql('PRAGMA application_id').get().application_id;
  if(version===2&&app===0x4f524254){
   if(!sql('SELECT version FROM meta WHERE id=1').get())throw Error('会议库缺少版本记录');
   return version;
  }
  if(version!==0||app!==0||readOnly)throw Error('无法识别会议库版本');
  const objects=sql("SELECT type,name FROM sqlite_master WHERE name NOT GLOB 'sqlite_*'").all();
  if(objects.some(t=>t.type!=='table'||t.name!=='objects'))throw Error('发现其他数据表，拒绝初始化会议库');
  if(objects.length){
   const cols=sql('PRAGMA table_info(objects)').all();
   const keys=sql('SELECT k FROM objects LIMIT 2').all();
   if(cols.map(c=>c.name).join(',')!=='k,v,tag'||cols[0].pk!==1||cols.slice(1).some(c=>c.pk)
    ||keys.length>1||keys.some(row=>row.k!=='agent-table-v1.json'))
    throw Error('无法识别旧库内容，拒绝初始化');
  }
  return version;
 }
 function migrate(){
  if(inspect()===2)return;
  const hasObjects=sql("SELECT 1 FROM sqlite_master WHERE type='table' AND name='objects'").get();
  const legacy=hasObjects&&sql("SELECT v FROM objects WHERE k='agent-table-v1.json'").get();
  const old=legacy?JSON.parse(legacy.v):seed();
  if(!Number.isSafeInteger(old.version)||!Array.isArray(old.rooms)||!old.rooms.length||!Array.isArray(old.receipts))throw Error('无法完整读取原会议库');
  db.exec(schema);
  const fields={...old};
  for(const k of ['version','rooms','receipts'])delete fields[k];
  if(old.guestInvites)fields.guestInvites=[];
  if(old.modelRequests)fields.modelRequests={};
  sql('INSERT INTO meta(id,version,tag,data) VALUES(1,?,?,?)').run(old.version,randomUUID(),JSON.stringify(fields));
  old.rooms.forEach((room,i)=>saveRoom(room,old.rooms.length-i));
  old.receipts.forEach(saveReceipt);
  for(const invite of old.guestInvites||[])saveInvite(invite);
  for(const [id,call] of Object.entries(old.modelRequests||{}))saveCall(id,call);
  if(!isDeepStrictEqual(snapshot(),old))throw Error('迁移回读与原文不同，已中止迁移');
  // Freeze the old key so a process still running v1 cannot silently fork the history.
  if(!hasObjects)db.exec('CREATE TABLE objects(k TEXT PRIMARY KEY,v TEXT NOT NULL,tag TEXT NOT NULL)');
  for(const verb of ['INSERT','UPDATE','DELETE']){
   const row=verb==='INSERT'?'NEW':'OLD';
   db.exec("CREATE TRIGGER freeze_v1_"+verb+" BEFORE "+verb+" ON objects WHEN "+row+".k='agent-table-v1.json' BEGIN SELECT RAISE(ABORT,'use the current meeting server'); END");
  }
 }

 function latest(){
  return sql('SELECT id,title_json,ordinal FROM rooms WHERE exercise=0 ORDER BY ordinal DESC LIMIT 1').get();
 }
 function selection(spec){
  const newest=latest();
  let id=spec.room;
  if(spec.guestHash)id=sql('SELECT room FROM invites WHERE token_hash=?').get(spec.guestHash)?.room??'';
  if(id===null)id=newest?.id??sql('SELECT id FROM rooms ORDER BY ordinal DESC LIMIT 1').get()?.id;
  return {id,newest};
 }
 function tagFor(id,newest,includeLatest){
  if(id===undefined)return sql('SELECT tag FROM meta WHERE id=1').get().tag;
  if(!validId(id))return null;
  const tag=sql('SELECT tag FROM rooms WHERE id=?').get(id)?.tag;
  return tag&&includeLatest?tag+'-'+(newest?.ordinal??0):tag;
 }
 function load(spec,prior){
  const {id,newest}=selection(spec),all=id===undefined;
  const meta=sql('SELECT version FROM meta WHERE id=1').get();
  const board={version:meta.version,rooms:[],receipts:[]};
  Object.defineProperty(board,'latestRoomInfo',{value:newest?{id:newest.id,title:JSON.parse(newest.title_json)}:null});
  const rows=all?sql('SELECT id,data FROM rooms ORDER BY ordinal DESC').all()
    :validId(id)?sql('SELECT id,data FROM rooms WHERE id=?').all(id):[];
  board.rooms=rows.map(row=>loadRoom(row,prior?.entries));
  stats.roomsRead+=rows.length;
  if(validId(spec.requestId)){
   const receipt=sql('SELECT data FROM receipts WHERE id=?').get(spec.requestId);
   if(receipt)board.receipts.push(decode(receipt));
  }
  if(spec.guestHash||spec.invites){
   const invites=spec.guestHash?sql('SELECT id,data FROM invites WHERE token_hash=?').all(spec.guestHash)
    :validId(id)?sql('SELECT id,data FROM invites WHERE room=? ORDER BY seq').all(id):[];
   board.guestInvites=invites.map(invite=>{prior?.invites.set(invite.id,invite.data);return decode(invite)});
  }
  const calls=all?sql('SELECT id,data FROM model_calls ORDER BY rowid').all():
    validId(id)?sql('SELECT id,data FROM model_calls WHERE room=? ORDER BY rowid').all(id):[];
  if(spec.modelId&&validId(spec.modelId)&&!calls.some(c=>c.id===spec.modelId)){
   const other=sql('SELECT id,data FROM model_calls WHERE id=?').get(spec.modelId);
   if(other)calls.push(other);
  }
  board.modelRequests=Object.fromEntries(calls.map(c=>{prior?.calls.set(c.id,c.data);return [c.id,decode(c)]}));
  return {board,tag:tagFor(id,newest,spec.includeLatest)};
 }
 function apply(spec,change){
  const prior={entries:{},invites:new Map(),calls:new Map()};
  const {board}=load(spec,prior);
  const count=sql('SELECT COUNT(*) AS n FROM rooms').get().n;
  const existed=!!board.rooms.length,version=board.version,receiptCount=board.receipts.length;
  const result=change(board,{roomCount:count});
  if(result?.then)throw Error('写入回调不可等待外部操作');
  if(board.version===version)return {result,replay:true};
  if(board.rooms.length!==1||!Number.isSafeInteger(board.version)||board.version<=version)throw Error('写入范围或版本不符');
  const room=board.rooms[0];
  if(room.id!==spec.room&&!spec.guestHash)throw Error('写入会号不符');
  const writes=saveRoom(room,count+1,existed?prior.entries:null);
  for(const receipt of board.receipts.slice(receiptCount))saveReceipt(receipt);
  for(const invite of board.guestInvites||[])saveInvite(invite,prior.invites.get(invite.id));
  for(const [id,call] of Object.entries(board.modelRequests))saveCall(id,call,prior.calls.get(id));
  sql('UPDATE meta SET version=?,tag=? WHERE id=1').run(board.version,randomUUID());
  return {result,writes,receipts:board.receipts.length-receiptCount};
 }
 async function run(spec,change){
  // The queue is process-local. BEGIN IMMEDIATE also serializes other processes.
  // Retry only a busy SQLite transaction, never a business conflict or remote call.
  const started=performance.now();
  for(let i=0;;i++){
   try{
    const state=atomic('BEGIN IMMEDIATE',()=>apply(spec,change));
    if(state.replay)stats.replays++;
    else{stats.commits++;stats.entriesWritten+=state.writes;stats.receiptsWritten+=state.receipts}
    elapsed.push(performance.now()-started);if(elapsed.length>256)elapsed.shift();
    return state.result;
   }catch(error){
    if((error.errcode&255)!==5){stats.rollbacks++;throw error}
    if(i>=7){stats.rejected++;throw busyError()}
    stats.busyRetries++;await delay(5*(i+1)+Math.floor(Math.random()*10));
   }
  }
 }
 try{
  db.exec('PRAGMA busy_timeout=200; PRAGMA foreign_keys=ON;');
  // SQLite can report BUSY immediately when several processes switch to WAL.
  // Bound startup retries. No HTTP requests are being served yet.
  const until=performance.now()+5000;
  for(;;){
   try{
    atomic('BEGIN',inspect);
    if(!readOnly){
     const mode=db.prepare('PRAGMA journal_mode=WAL').get().journal_mode;
     if(file!==':memory:'&&mode!=='wal')throw Error('无法启用会议库 WAL');
     db.exec('PRAGMA synchronous=FULL');
     atomic('BEGIN IMMEDIATE',migrate);
    }
    break;
   }catch(error){
    if((error.errcode&255)!==5||performance.now()>=until)throw error;
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,10+Math.random()*40);
   }
  }
  db.exec('PRAGMA busy_timeout=30');
 }catch(error){db.close();throw error}
 return {
  read(spec={}){stats.readSnapshots++;return atomic('BEGIN',()=>load(spec))},
  directory(project){
   stats.readSnapshots++;
   return atomic('BEGIN',()=>{
    const {version,tag}=sql('SELECT version,tag FROM meta WHERE id=1').get();
    if(directoryTag!==tag){
     directoryRows=sql('SELECT id,tag FROM rooms ORDER BY ordinal DESC').all();
     directoryTag=tag;
    }
    const data=project({version,tag,rows:directoryRows,load(id){
     const room=loadRoom(sql('SELECT id,data FROM rooms WHERE id=?').get(id));
     const calls=sql('SELECT id,data FROM model_calls WHERE room=? ORDER BY rowid').all(id);
     stats.roomsRead++;
     return {version,rooms:[room],modelRequests:Object.fromEntries(calls.map(c=>[c.id,decode(c)]))};
    }});
    return {tag,data};
   });
  },
  head(spec={}){
   stats.tagChecks++;
   return atomic('BEGIN',()=>{const {id,newest}=selection(spec);return tagFor(id,newest,spec.includeLatest)});
  },
  invite(hash){
   const entry=sql('SELECT data FROM invites WHERE token_hash=?').get(hash);
   if(!entry)return null;
   const {room,guest}=decode(entry);return {room,guest};
  },
  write(spec,change){
   if(!validId(spec.room)||spec.requestId!==undefined&&!validId(spec.requestId))
    return Promise.reject(Object.assign(Error('请指定有效的会议与请求编号'),{status:400}));
   if(queued>=512){stats.rejected++;return Promise.reject(busyError())}
   stats.peakQueued=Math.max(stats.peakQueued,++queued);
   const deadline=performance.now()+3000;
   const next=tail.then(()=>{
    if(performance.now()>deadline){stats.rejected++;throw busyError()}
    return run(spec,change);
   }).finally(()=>{queued--});
   tail=next.then(()=>{},()=>{}).then(()=>queued?yieldTurn():undefined);
   return next;
  },
  metrics(){
   const sorted=[...elapsed].sort((a,b)=>a-b);
   return {schema:2,queued,...stats,samples:sorted.length,
    transactionP95ms:sorted.length?Number(sorted[Math.ceil(sorted.length*.95)-1].toFixed(2)):null};
  },
  snapshot(){return atomic('BEGIN',snapshot)},
  close(){if(queued)throw Error('仍有写入未完成');db.close()}
 };
}
