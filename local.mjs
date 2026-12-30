import http from 'node:http';
import {readFile, mkdir} from 'node:fs/promises';
import {networkInterfaces} from 'node:os';
import {openStore} from './local-store.mjs';
import {fileURLToPath} from 'node:url';
import {resolve} from 'node:path';
import {fetchRoom} from './api.mjs';
import {fetchGuest} from './guest-access.mjs';
import {fetchModels} from './model-participants.mjs';
import {openArena} from './arena.mjs';

const root=fileURLToPath(new URL('.',import.meta.url));
const dataRoot=process.env.AGENT_TABLE_DATA||resolve(root,'.local');
if(dataRoot!==':memory:')await mkdir(dataRoot,{recursive:true});
const env={MODEL_ENV:process.env};
let arena;
const assets=new Map([
 ['/arena',['arena.html','text/html']],['/arena.js',['arena.js','text/javascript']],
 ['/arena.css',['arena.css','text/css']],['/arena-landscape.svg',['arena-landscape.svg','image/svg+xml']],
 ['/team.js',['team.js','text/javascript']],['/',['index.html','text/html']],['/ui.js',['ui.js','text/javascript']],
 ['/collaboration.js',['collaboration.js','text/javascript']],['/style.css',['style.css','text/css']],
 ['/guest',['guest.html','text/html']],['/guest.html',['guest.html','text/html']],['/guest.js',['guest.js','text/javascript']]
]);
const guestAssets=new Set(['/guest','/guest.html','/guest.js','/style.css']);
const error=(message,status)=>Response.json({error:message},{status});
function interfaces(){
 return Object.entries(networkInterfaces()).flatMap(([name,entries])=>entries
  .filter(e=>e.family==='IPv4'&&!e.internal&&(e.address.startsWith('192.168.')||e.address.startsWith('10.')||/^172\.(1[6-9]|2\d|3[01])\./.test(e.address)))
  .map(({address})=>({name,address})));
}
const publicBase=process.env.AGENT_TABLE_GUEST_PUBLIC_URL ? new URL(process.env.AGENT_TABLE_GUEST_PUBLIC_URL) : null;
if(publicBase&&(publicBase.protocol!=='https:'||publicBase.username||publicBase.password||publicBase.pathname!=='/'||publicBase.search||publicBase.hash))throw Error('AGENT_TABLE_GUEST_PUBLIC_URL 需要独立的 HTTPS 来源');
let listener,guestBase,changing=false;
function capabilities(origin){
 return {guestBaseUrl:guestBase||origin,guestLan:!!guestBase,models:true,invitations:true,arena:true,interfaces:interfaces()};
}
async function startSharing(address){
 if(listener)throw Error('来宾入口已经开启');
 const loopback=address==='127.0.0.1'&&(publicBase||process.env.AGENT_TABLE_GUEST_BIND===address);
 if(!loopback&&!interfaces().some(i=>i.address===address))throw Error('请选择本机受信局域网网卡');
 const service=http.createServer((req,res)=>handle(req,res,true,service));
 await new Promise((ok,fail)=>{service.once('error',fail);service.listen(Number(process.env.AGENT_TABLE_GUEST_PORT||4782),address,ok)});
 guestBase=publicBase?.origin||'http://'+address+':'+service.address().port;
 listener=service;
}
async function manageSharing(request){
 if(request.method==='GET')return Response.json(capabilities(new URL(request.url).origin));
 if(request.method!=='POST')return error('仅支持 GET 和 POST',405);
 if(changing)return error('正在切换来宾入口',409);
 changing=true;
 try{
  const op=await request.json();
  if(op.action==='share')await startSharing(op.address);
  else if(op.action==='stopSharing'){
   if(listener){const current=listener;listener=null;guestBase=null;current.close();current.closeAllConnections()}
  }else return error('未知共享操作',400);
  return Response.json(capabilities(new URL(request.url).origin));
 }catch(e){return error(e.code==='EADDRINUSE'?'来宾端口已占用，可通过 AGENT_TABLE_GUEST_PORT 指定其他端口':e.message,400)}
 finally{changing=false}
}
async function modelSettings(){
 if(process.env.AGENT_TABLE_MODELS!==undefined||dataRoot===':memory:')return env.MODEL_ENV;
 let config;
 try{config=await readFile(resolve(dataRoot,'models.json'),'utf8')}
 catch(e){if(e.code==='ENOENT')return env.MODEL_ENV;throw Error('无法读取会议数据目录中的 models.json')}
 const settings=Object.create(process.env);
 settings.AGENT_TABLE_MODELS=config.replace(/^\uFEFF/,'');
 return settings;
}
async function models(request){
 let settings;
 try{settings=await modelSettings()}catch(e){return error(e.message,503)}
 return fetchModels(request,{...env,MODEL_ENV:settings});
}
async function route(request,guestOnly){
 const path=new URL(request.url).pathname;
 if(path==='/api/guest/session')return fetchGuest(request,env);
 if(!guestOnly){
  if(path==='/api/arena'){
   arena??=openArena(dataRoot===':memory:'?dataRoot:resolve(dataRoot,'arena.db'),modelSettings);
   return arena(request);
  }
  if(path==='/api/storage')return request.method==='GET'?Response.json(env.STORE.metrics()):error('仅支持读取',405);
  if(path==='/api/collaboration')return manageSharing(request);
  if(path==='/api/guest/invites')return fetchGuest(request,env,{management:true});
  if(path==='/api/models'||path==='/api/models/ask')return models(request);
  if(path==='/api/board'||path==='/api/reader'||path==='/api/search')return fetchRoom(request,env);
 }
 const asset=assets.get(path);
 if(!asset||(guestOnly&&!guestAssets.has(path)))return error('入口不存在',404);
 if(request.method!=='GET'&&request.method!=='HEAD')return error('仅支持读取',405);
 return new Response(request.method==='HEAD'?null:await readFile(resolve(root,'web',asset[0])),{headers:{'content-type':asset[1]+'; charset=utf-8'}});
}
async function handle(req,res,guestOnly,service){
 try{
  const {port,address}=service.address();
  const host=req.headers.host;
  const allowed=guestOnly?[address+':'+port,publicBase?.host]:['localhost:'+port,'127.0.0.1:'+port];
  if(!host||!allowed.includes(host)||!req.url.startsWith('/')||req.url.startsWith('//')){res.writeHead(403).end();return}
  const origin=guestOnly&&publicBase?.host===host?publicBase.origin:'http://'+host;
  const url=new URL(req.url,origin);
  if(url.origin!==origin||req.headers.origin&&req.headers.origin!==origin){res.writeHead(403).end();return}
  if(!['GET','POST','HEAD'].includes(req.method)){res.writeHead(405).end();return}
  let body;
  if(req.method==='POST'){
   if(req.headers['content-type']?.split(';')[0].trim()!=='application/json'){res.writeHead(415).end();return}
   const parts=[];let n=0;
   for await(const chunk of req){n+=chunk.length;if(n>48000){res.writeHead(413).end();return}parts.push(chunk)}
   body=Buffer.concat(parts);
  }
  const request=new Request(url,{method:req.method,headers:req.headers,body});
  const response=await route(request,guestOnly);
  res.writeHead(response.status,{...Object.fromEntries(response.headers),'cache-control':'no-store','referrer-policy':'no-referrer','x-content-type-options':'nosniff','x-frame-options':'DENY'});
  res.end(Buffer.from(await response.arrayBuffer()));
 }catch{if(!res.headersSent)res.writeHead(500,{'content-type':'application/json; charset=utf-8'});res.end(JSON.stringify({error:'服务暂不可用'}))}
}
const server=http.createServer((req,res)=>handle(req,res,false,server));
server.listen(Number(process.env.AGENT_TABLE_PORT||4781),'127.0.0.1',async()=>{
 // Do not migrate (or freeze a running v1 instance) if the port is occupied.
 try{env.STORE=openStore(dataRoot===':memory:'?':memory:':resolve(dataRoot,'board.db'))}
 catch(error){server.close();throw error}
 console.log('议桌 · Agent Table http://127.0.0.1:'+server.address().port);
 if(process.env.AGENT_TABLE_GUEST_BIND){try{await startSharing(process.env.AGENT_TABLE_GUEST_BIND);console.log('来宾入口 '+guestBase+'/guest')}catch(e){console.error('来宾入口未开启：'+e.message)}}
});
