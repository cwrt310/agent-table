// Cached data is always derived from a participant projection. Only material and
// closed items are searchable. Never index an entire model object or raw JSON.
const catalogStatuses={pending:'待核查',checking:'核查中',accepted:'已采纳 · 待落实',deferred:'延后处理',declined:'暂不采纳',merged:'已合并 · 原条保留',fixed:'已修复',verified:'已核对 · 本次未见异常'};
const catalogSegmenter=new Intl.Segmenter('zh',{granularity:'grapheme'});
const catalogTime=new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hour12:false});
function catalogSample(text='',query=''){
 const raw=text||'';
 let start=0;
 if(query){
  const lower=raw.toLowerCase();
  let at=lower.indexOf(query);
  // Lowercasing may expand a code point. Locate the match before folding spaces.
  if(at>0&&lower.length!==raw.length){
   let consumed=0,original=0;
   for(const ch of raw){
    consumed+=ch.toLowerCase().length;
    if(consumed>at)break;
    original+=ch.length;
   }
   at=original;
  }
  if(at>25)start=catalogSegmenter.segment(raw).containing(at-25).index;
 }
 const value=raw.slice(start).replace(/\s+/g,' ');
 const prefix=start?'…':'';
 if(value.length<=85)return prefix+value;
 // Cut only between two simple graphemes. Emoji, combining sequences and
 // neighboring marks still go through the full segmenter.
 if(/^[\x20-\x7E\u4E00-\u9FFF\u3000-\u3002\uFF01-\uFF60·]{86}/u.test(value))
  return prefix+value.slice(0,85)+'…';
 const parts=catalogSegmenter.segment(value);
 let count=0;
 for(const {index} of parts)if(++count>85)return prefix+value.slice(0,index)+'…';
 return prefix+value;
}
function summarizeRoom(r){
 const closed=r.stage==='closed';
 const followup=!!(r.unresolved||r.nextStep||r.tasks?.some(t=>['offered','taken','submitted'].includes(t.status))||
  r.issues?.some(i=>{const s=i.history?.at(-1)?.status;return s==='accepted'||s==='deferred'||(closed&&s==='checking')}));
 return {id:r.id,title:r.title,created:r.created,stage:r.stage,purpose:r.purpose||'compare',
  host:r.host||r.createdBy||'协调人',independentCheck:!!r.independentCheck,exercise:!!r.exercise,
  actions:r.actions,followup,commentCount:r.comments.length,draftCount:r.draftCount,
  sample:catalogSample(closed?r.decision:r.material)};
}
// Two-character filters skip unlikely meetings, including common short Chinese
// queries. A collision can only add candidates. Every hit is checked literally.
function catalogPair(s,i){return (s.charCodeAt(i-1)*257+s.charCodeAt(i))&65535}
function catalogIndex(r,withFilter=true){
 const bits=withFilter?new Uint32Array(2048):null,items=[];
 let length=0;
 const put=(label,id,...pieces)=>{
  const body=pieces.filter(Boolean).join(' · ');
  if(!body)return;
  const lower=body.toLowerCase();
  length+=body.length;
  if(bits)for(let i=1;i<lower.length;i++){
   const h=catalogPair(lower,i);
   bits[h>>>5]|=1<<(h&31);
  }
  items.push({id,label,body,lower});
 };
 if(r.stage==='closed'){
  put('主持结论','read-decision',r.decision);
  put('分歧与待核','read-decision',r.unresolved);
  put('下一步','read-next-step',r.nextStep);
  r.issues.forEach((issue,i)=>put('议题 '+(i+1),'read-issue-'+issue.id,issue.title,
   catalogStatuses[issue.history?.at(-1)?.status||'pending'],
   ...(issue.history||[]).flatMap(v=>[v.text,v.owner,v.trigger,v.verify])));
  for(const t of r.tasks||[])put('分工','read-task-'+t.id,t.title,t.assignee,t.deliverable,t.result,...(t.reviews||[]).map(v=>{
   const stamp=v.time&&Number.isFinite(Date.parse(v.time))?catalogTime.format(new Date(v.time)):'';
   return stamp+' · '+v.by+' · '+(v.status==='accepted'?'已验收':'退回补充')+' · '+v.text+(v.status==='returned'?'（当时提交：'+v.result+'）':'');
  }));
  r.comments.forEach((c,i)=>put('发言 '+(i+1),'read-comment-'+c.id,c.by,c.text));
  r.drafts.forEach((d,i)=>{
   let code='';
   for(let n=i+1;n>0;n=Math.floor((n-1)/26))code=String.fromCharCode(65+(n-1)%26)+code;
   put('独立稿 '+code,'read-draft-'+i,d.by,d.text);
  });
 }
 if(r.material)r.material.split('\n').forEach((line,i)=>put('材料 '+(i+1),'read-line-'+(i+1),line));
 return {bits,items,length};
}
function catalogHit(index,query,load){
 for(let i=1;index.bits&&i<query.length;i++){
  const h=catalogPair(query,i);
  if(!(index.bits[h>>>5]&(1<<(h&31))))return;
 }
 const items=index.items??catalogIndex(load(),false).items;
 const hit=items.find(item=>item.lower.includes(query));
 if(hit)return {id:hit.id,label:hit.label,sample:catalogSample(hit.body,query)};
}
// Scope the cache to one connection. A room tag changes on every commit touching
// that room, including invitations and model requests from another process.
const catalogs=new WeakMap();
function lookupRooms(store,{version,rows,load},actor,inbox,query){
 let cache=store&&catalogs.get(store);
 if(!cache){
  cache=new Map();
  if(store)catalogs.set(store,cache);
 }
 const rooms=[],entries=[],hits=[];
 for(const {id,tag} of rows){
  let entry=cache.get(id);
  if(!entry||entry.tag!==tag){
   entry={tag,actors:new Map()};
   cache.set(id,entry);
  }
  let summary=entry.actors.get(actor),index=entry.index,loaded;
  if(!summary||(!inbox&&summary.sample===undefined)){
   loaded=load(id);
   summary=inbox?{id,title:loaded.title,stage:loaded.stage,actions:loaded.actions}:summarizeRoom(loaded);
   // No query strings, receipts, locked content or full actor views are cached.
   if(entry.actors.size>=16&&!entry.actors.has(actor))entry.actors.delete(entry.actors.keys().next().value);
   entry.actors.set(actor,summary);
   if(!inbox&&!index&&(store||query)){
    index=catalogIndex(loaded,!!store);
    // Oversized archives retain only the filter. Reload their source in this
    // same snapshot when necessary; never truncate a searchable document.
    entry.index=index.length<=65536&&index.items.length<=1024?index:{bits:index.bits};
   }
  }
  if(inbox){
   const {title,stage,actions}=summary;
   if(actions.length)entries.push({id,title,stage,actions});
  }else{
   rooms.push(summary);
   const hit=query&&catalogHit(index,query,()=>loaded??load(id));
   if(hit)hits.push({room:id,...hit});
  }
 }
 return inbox?{version,actor,inbox:entries}:{version,rooms,...(query?{hits}:{})};
}
export {lookupRooms};
