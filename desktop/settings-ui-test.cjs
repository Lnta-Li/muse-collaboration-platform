'use strict'
// 设置弹窗调整隔离验证:口令复制/右上角叉+点外关闭/二级入口
const {_electron}=(()=>{try{return require('playwright')}catch{return require('playwright-core')}})()
const path=require('node:path'),fs=require('node:fs'),assert=require('node:assert/strict')
const home=fs.mkdtempSync(path.join(__dirname,'tmp-settings-ui-'))
fs.writeFileSync(path.join(home,'.isolated-test'),'')
const shotDir=path.join(__dirname,'验收','2026-12-28-设置弹窗调整');fs.mkdirSync(shotDir,{recursive:true})
const sleep=ms=>new Promise(r=>setTimeout(r,ms))
async function main(){
  const electron=await _electron.launch({executablePath:path.join(__dirname,'node_modules/electron/dist/electron.exe'),
    args:[path.join(__dirname,'workbench.cjs'),'--ui-test'],env:{...process.env,LAB_HOME:home,LAB_DIALOG_RESPONSE:'0'},timeout:30000})
  let p
  for(let i=0;i<80&&!p;i++){p=electron.windows().find(w=>w.url().endsWith('/workspace.html'));if(!p)await sleep(100)}
  assert(p,'workspace');p.setDefaultTimeout(10000)
  await sleep(800)
  // 进协作中心打开设置
  await p.locator('#center').click();await sleep(400)
  await p.locator('#settings').click();await sleep(600)
  const rows=await p.evaluate(()=>[...document.querySelectorAll('#fields .preference')].map(b=>b.textContent.trim()))
  console.log('ROWS',JSON.stringify(rows))
  assert.deepEqual(rows,['下载与保存位置','浏览器操控（中继服务器）','安全密码箱','隐私与权限'])
  const expanded=await p.evaluate(()=>document.querySelector('#fields').textContent.includes('麦克风'))
  assert.equal(expanded,false,'permissions not expanded in settings list')
  await p.screenshot({path:path.join(shotDir,'01-设置二级入口.png')})
  // 密码箱二级
  await p.getByRole('button',{name:'安全密码箱'}).click();await sleep(600)
  assert(await p.evaluate(()=>document.querySelector('#caption').textContent==='安全密码箱'))
  await p.screenshot({path:path.join(shotDir,'02-安全密码箱二级.png')})
  await p.getByRole('button',{name:'‹ 返回设置'}).click();await sleep(400)
  // 隐私二级
  await p.getByRole('button',{name:'隐私与权限'}).click();await sleep(600)
  assert(await p.evaluate(()=>document.querySelector('#fields').textContent.includes('麦克风')))
  await p.screenshot({path:path.join(shotDir,'03-隐私权限二级.png')})
  await p.getByRole('button',{name:'‹ 返回设置'}).click();await sleep(400)
  // 浏览器操控 + 口令复制
  await p.getByRole('button',{name:'浏览器操控（中继服务器）'}).click();await sleep(800)
  const copyBtn=p.getByRole('button',{name:'复制配置口令'})
  await copyBtn.scrollIntoViewIfNeeded()
  await p.screenshot({path:path.join(shotDir,'04-浏览器操控口令.png')})
  await copyBtn.click();await sleep(500)
  const feedback=await p.evaluate(()=>({btn:document.querySelector('.copyPhrase').textContent,notice:document.querySelector('#notice').textContent}))
  console.log('COPY',JSON.stringify(feedback))
  assert(feedback.btn.includes('已复制')||feedback.notice.includes('已复制'),'copy feedback')
  // 右上角叉位置
  const geo=await p.evaluate(()=>{const d=document.querySelector('dialog').getBoundingClientRect(),x=document.querySelector('#dialogClose').getBoundingClientRect(),cs=getComputedStyle(document.querySelector('#dialogClose'));return{dRight:d.right,dTop:d.top,xRight:x.right,xTop:x.top,radius:cs.borderRadius,w:x.width,h:x.height,bottomCancel:!!document.querySelector('#cancel')}})
  console.log('CLOSE-GEO',JSON.stringify(geo))
  assert(Math.abs(geo.dRight-geo.xRight)<30&&geo.xTop-geo.dTop<30,'close at top-right')
  assert.equal(geo.bottomCancel,false,'no bottom cancel')
  await p.locator('#dialogClose').click();await sleep(400)
  assert.equal(await p.evaluate(()=>document.querySelector('dialog').open),false,'X closes')
  console.log('PASS X close')
  // 点外关闭
  await p.locator('#settings').click();await sleep(600)
  assert.equal(await p.evaluate(()=>document.querySelector('dialog').open),true)
  await p.mouse.click(8,8);await sleep(400)
  assert.equal(await p.evaluate(()=>document.querySelector('dialog').open),false,'outside click closes')
  console.log('PASS outside click close')
  await electron.close()
  console.log('ALL PASS')
}
main().catch(e=>{console.error(e);process.exit(1)})
