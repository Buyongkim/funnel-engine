const { chromium } = require('playwright');
(async () => {
  const b = await chromium.launch(); const p = await b.newPage({viewport:{width:420,height:900}});
  const errs=[]; p.on('pageerror',e=>errs.push(e.message));
  const reqs=[]; p.on('request',r=>{ if(!r.url().startsWith('file:')) reqs.push(r.url()); });
  await p.goto(process.argv[2]); await p.waitForTimeout(800);
  await p.click('[data-a="start"]'); let n=0;
  while(n<30){ await p.waitForTimeout(350);
    const all = await p.$$('[data-a="ans"]'); if(!all.length) break;
    await all[Math.min(1,all.length-1)].click(); n++; }
  await p.waitForTimeout(500);
  console.log('문항 답한 수', n);
  await p.check('input[data-c="all"]').catch(e=>console.log('동의칸?',e.message));
  await p.waitForTimeout(200);
  await p.fill('#vc-name','시험손님'); await p.fill('#vc-phone','01000000000');
  await p.click('[data-a="smsgo"]'); await p.waitForTimeout(1500);
  const sent = (await p.evaluate(()=>window.__feSent))||[];
  console.log('보낸 것', JSON.stringify(sent.filter(x=>x.fn==='fe_submit_check')).slice(0,900));
  const ev=sent.filter(x=>x.fn==='fe_log_event');
  console.log('이벤트', ev.length, ev.map(x=>x.body.p_data.k).join(','));
  console.log('바깥 요청', reqs.filter(u=>!u.includes('fonts.g')));
  console.log('오류', errs);
  await p.screenshot({path:'/tmp/claude-0/s/310921832900/scratchpad/result.png'});
  await b.close();
})();
