import {readFile,writeFile,mkdir} from 'node:fs/promises';
const output='dist/server';await mkdir(output,{recursive:true});
const roster=await readFile('web/team.js','utf8');
let module=(await readFile('model.mjs','utf8')).replace("import {team} from './web/team.js';",()=>roster.replace('export const team','const team')).replace('export {seed,view,mutate,tracks,roomIssues,revealThreshold,anonymousDraft};','');
module+='\n'+(await readFile('catalog.mjs','utf8')).replace('export {lookupRooms};','');
module+='\n'+(await readFile('api.mjs','utf8')).replace("import {seed,view,mutate,roomIssues,revealThreshold,anonymousDraft} from './model.mjs';",'').replace("import {lookupRooms} from './catalog.mjs';",'').replace('export {fetchRoom};','');
const assets={};for(const [url,file,mime] of [['/team.js','team.js','text/javascript'],['/','index.html','text/html'],['/style.css','style.css','text/css'],['/ui.js','ui.js','text/javascript']])assets[url]=[mime,await readFile('web/'+file,'utf8')];
module+='\nconst assets='+JSON.stringify(assets)+';\n';
module+=`export default {async fetch(req,env){
 const url=new URL(req.url);
 if(url.pathname==='/api/collaboration'&&req.method==='GET')return Response.json({invitations:false,models:false});
 if(['/api/board','/api/reader','/api/search'].includes(url.pathname)){
  try{return await fetchRoom(req,env)}catch{return Response.json({error:'共享存储暂不可用'},{status:503})}
 }
 const a=assets[url.pathname];
 return a?new Response(a[1],{headers:{'content-type':a[0]+'; charset=utf-8','x-content-type-options':'nosniff'}}):new Response('Not found',{status:404})
}};`;
await writeFile(output+'/index.js',module);
