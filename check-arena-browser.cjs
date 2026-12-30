const {test}=require('node:test');
const assert=require('node:assert/strict');
const {spawn}=require('node:child_process');
const {once}=require('node:events');
const {join}=require('node:path');
const {chromium}=require(process.env.PLAYWRIGHT_PATH||'playwright');

test('从会议室进入推理游戏，六席可旁观或真人入场，完整投票复盘，外接席转托管',async t=>{
 const child=spawn(process.execPath,['local.mjs'],{cwd:__dirname,windowsHide:true,stdio:['ignore','pipe','inherit'],
  env:{...process.env,AGENT_TABLE_DATA:':memory:',AGENT_TABLE_PORT:'0',AGENT_TABLE_GUEST_BIND:'',AGENT_TABLE_GUEST_PUBLIC_URL:'',AGENT_TABLE_MODELS:'[]'}});
 t.after(()=>child.kill());
 const [line]=await once(child.stdout,'data',{signal:AbortSignal.timeout(15000)});
 const url=String(line).match(/http:\/\/127\.0\.0\.1:\d+/)[0];
 const baseline=await (await fetch(url+'/api/board')).text();
 const browser=await chromium.launch({channel:process.env.AGENT_TABLE_BROWSER||'msedge',headless:true});
 t.after(()=>browser.close());
 const p=await browser.newPage({viewport:{width:1360,height:888}});
 const errors=[];p.on('pageerror',e=>errors.push(e.message));
 p.setDefaultTimeout(6000);
 const shot=async name=>{
   if(process.env.AGENT_TABLE_SHOTS)await p.screenshot({path:join(process.env.AGENT_TABLE_SHOTS,'mist-'+name+'.png'),fullPage:true});
   assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),name+' overflow');
 };
 const act=a=>p.locator('[data-action="'+a+'"]').first().click();
 const mobile={width:375,height:810};
 const desktop={width:1360,height:888};
 const submit=async fn=>{
   const change=p.waitForResponse(r=>r.url()===url+'/api/arena'&&r.request().method()==='POST');
   await fn();const res=await change;
   assert.ok(res.ok(),await res.text());
   const json=await res.json();
   await p.waitForFunction(()=>!document.querySelector('.dock[aria-busy]'));
   return json;
 };
 await p.goto(url+'/');await p.locator('#arena-link').click();
 await p.locator('#setup-players .seat-pick').first().waitFor();
 await shot('lobby');
 await p.setViewportSize(mobile);await shot('narrow');
 await act('rules');await p.locator('#popup[open]').waitFor();await act('close');
 await act('bots');await act('start');
 await p.locator('#game').waitFor();
 await act('auto');
 assert.match(await p.locator('.dock').innerText(),/暂停中/);
 const playUrl=p.url();const id=playUrl.split('/').at(-1);
 const watching=await browser.newPage();
 await watching.goto(url+'/arena#watch/'+id);
 await watching.locator('.watch').waitFor();
 assert.equal(await watching.locator('[data-action="step"],.identity').count(),0);
 for(let i=0;i<48;i++){
   const out=await submit(()=>act('step'));
   if(i===6)await shot('narrow-talk');
   if(out.winner)break;
 }
 await p.locator('.clues').first().waitFor();
 await watching.locator('.clues').first().waitFor({timeout:8000});await watching.close();
 assert.ok(await p.locator('.ballot').count());
 await p.setViewportSize(desktop);await shot('replay');
 await p.goto(url+'/arena');await act('start');await p.locator('.identity').waitFor();
 const humanUrl=p.url();
 await p.reload();await p.locator('.identity').waitFor();
 assert.match(await p.locator('.identity').innerText(),/4 号/);
 await act('hide');assert.match(await p.locator('.identity').innerText(),/已收起/);
 await p.reload();await p.locator('.identity').waitFor();
 assert.match(await p.locator('.identity').innerText(),/已收起/);
 await p.waitForTimeout(2050);
 assert.match(await p.locator('.dock').innerText(),/本夜信息已收起/);
 assert.doesNotMatch(await p.locator('.dock').innerText(),/查验|守护|袭击/);
 await act('hide');
 if(await p.locator('#choice').count()){
   await p.locator('#choice input').first().check();
   await submit(()=>p.locator('#choice button').click());
 }
 await submit(()=>act('step'));
 for(let i=0;i<6&&!(await p.locator('#say').count());i++)await submit(()=>act('step'));
 await p.locator('#say').fill('我是4号，1号刚才那句话是什么意思？<em>这不是标签</em>');
 await shot('human');
 await submit(()=>p.locator('#speech button').click());
 assert.equal(await p.locator('.speech p em').count(),0);
 for(let i=0;i<6&&!(await p.locator('#choice').count());i++)await submit(()=>act('step'));
 await p.locator('#choice input').first().check();
 await shot('vote');
 await submit(()=>p.locator('#choice button').click());
 await p.goto(url+'/arena');
 assert.equal(await p.locator('.game-row[href="'+new URL(humanUrl).hash+'"]').waitFor(),undefined);
 await act('setup');await p.locator('[data-seat="1"]').selectOption('agent');
 await act('save');await act('start');await p.locator('#game').waitFor();
 await act('manage');await p.locator('[data-action="replace"]').click();await submit(()=>act('replace-ok'));
 await p.getByText('代打2',{exact:true}).waitFor();
 assert.deepEqual(errors,[]);
 assert.equal(await (await fetch(url+'/api/board')).text(),baseline);
});
