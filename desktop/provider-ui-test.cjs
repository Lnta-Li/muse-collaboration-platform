'use strict'
// ChatGPT/Gemini 账号类型隔离验证:新建选类型/编号命名/网站图标/双额度环
const {_electron}=(()=>{try{return require('playwright')}catch{return require('playwright-core')}})()
const path=require('node:path'),fs=require('node:fs'),assert=require('node:assert/strict')
const home=fs.mkdtempSync(path.join(__dirname,'tmp-provider-ui-'))
fs.writeFileSync(path.join(home,'.isolated-test'),'')
const shotDir=path.join(__dirname,'验收','2026-12-31-ChatGPT-Gemini账号');fs.mkdirSync(shotDir,{recursive:true})
const sleep=ms=>new Promise(r=>setTimeout(r,ms))
async function main(){
  const electron=await _electron.launch({executablePath:path.join(__dirname,'node_modules/electron/dist/electron.exe'),
    args:[path.join(__dirname,'workbench.cjs'),'--ui-test'],env:{...process.env,LAB_HOME:home},timeout:30000})
  let p
  for(let i=0;i<80&&!p;i++){p=electron.windows().find(w=>w.url().endsWith('/workspace.html'));if(!p)await sleep(100)}
  assert(p,'workspace');p.setDefaultTimeout(10000)
  await sleep(800)
  await p.locator('#center').click();await sleep(500)
  for(const type of ['chatgpt','gemini','chatgpt']){
    await p.locator('#create').click();await sleep(400)
    if(type==='chatgpt'&&await p.locator('dialog').isVisible())
      await p.screenshot({path:path.join(shotDir,'01-选择账号类型.png')})
    await p.locator('.providerBtn[aria-label="'+(type==='chatgpt'?'ChatGPT':'Gemini')+'"]').click();await sleep(900)
    await p.locator('#center').click();await sleep(600)
  }
  const info=await p.evaluate(()=>[...document.querySelectorAll('article')].map(a=>({
    name:a.querySelector('h2')?.textContent,
    metrics:[...a.querySelectorAll('.metric .category span')].map(e=>e.textContent),
    values:[...a.querySelectorAll('.metric b span')].map(e=>e.textContent),
    avatarImg:!!a.querySelector('.identity .avatar img'),
    badgeImg:a.querySelector('.siteBadge img')?.getAttribute('src'),
    subtitle:a.querySelector('.idtext small')?.textContent
  })))
  console.log('CARDS',JSON.stringify(info))
  const gpt=info.filter(c=>c.name&&c.name.startsWith('ChatGPT'))
  const gem=info.filter(c=>c.name&&c.name.startsWith('Gemini'))
  assert.deepEqual(gpt.map(c=>c.name),['ChatGPT01','ChatGPT02'],'chatgpt numbering')
  assert.deepEqual(gem.map(c=>c.name),['Gemini01'],'gemini numbering')
  for(const c of [...gpt,...gem]){
    assert.deepEqual(c.metrics,['5小时','本周'],'two rings only: '+c.name)
    assert.equal(c.avatarImg,false,'placeholder card shows initial, not site icon: '+c.name)
    assert.equal(c.badgeImg,c.name.startsWith('ChatGPT')?'assets/chatgpt.png':'assets/gemini.png','site badge: '+c.name)
  }
  // 额度夹具:刷新后双环有读数(ChatGPT 76/50 剩余,Gemini 88/66 剩余)
  await p.locator('#reload').click();await sleep(4000)
  const after=await p.evaluate(()=>[...document.querySelectorAll('article')].map(a=>({
    name:a.querySelector('h2')?.textContent,
    values:[...a.querySelectorAll('.metric b span')].map(e=>e.textContent)})))
  console.log('AFTER REFRESH',JSON.stringify(after))
  await p.screenshot({path:path.join(shotDir,'02-协作中心双环卡片.png')})
  // 小卡片双环居中:双环块中心与卡片内容中心对齐(与三环卡片同一对齐方式)
  await p.locator('[data-size-option=small]').click();await sleep(700)
  const centers=await p.evaluate(()=>[...document.querySelectorAll('article')].map(a=>{
    const m=a.querySelector('.metrics');if(!m)return null
    const ar=a.getBoundingClientRect(),mr=m.getBoundingClientRect()
    const cs=getComputedStyle(a)
    const contentCenter=ar.left+parseFloat(cs.paddingLeft)+(ar.width-parseFloat(cs.paddingLeft)-parseFloat(cs.paddingRight))/2
    return {name:a.querySelector('h2')?.textContent,two:m.classList.contains('two'),
      offset:Math.round((mr.left+mr.width/2-contentCenter)*10)/10,
      metricsW:Math.round(mr.width),cardW:Math.round(ar.width)}
  }).filter(Boolean))
  console.log('SMALL CENTERS',JSON.stringify(centers))
  for(const c of centers)assert.ok(Math.abs(c.offset)<=1.5,'small card rings centered: '+JSON.stringify(c))
  await p.screenshot({path:path.join(shotDir,'03-小卡片双环居中.png')})
  await electron.close()
  console.log('PASS provider accounts UI')
}
main().catch(e=>{console.error(e);process.exit(1)})
