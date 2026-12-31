'use strict'
const {_electron}=(()=>{try{return require('playwright')}catch{return require('playwright-core')}})()
const path=require('node:path'),fs=require('node:fs'),os=require('node:os'),assert=require('node:assert/strict')
const sleep=ms=>new Promise(r=>setTimeout(r,ms))
async function main(){
  const root=path.resolve(__dirname,'..')
  const exe=path.join(root,'发行版','多AI协作平台','多AI协作平台.exe')
  const home=fs.mkdtempSync(path.join(os.tmpdir(),'platform-v1740-shot-'))
  fs.writeFileSync(path.join(home,'.isolated-test'),'')
  const shotDir=path.join(__dirname,'验收','2026-12-31-v1.7.40')
  fs.mkdirSync(shotDir,{recursive:true})
  const electron=await _electron.launch({executablePath:exe,args:['--ui-test'],
    env:{...process.env,LAB_HOME:home},timeout:30000})
  let p
  for(let i=0;i<80&&!p;i++){p=electron.windows().find(w=>w.url().endsWith('/workspace.html'));if(!p)await sleep(100)}
  assert(p,'workspace window');p.setDefaultTimeout(10000)
  await sleep(1000)
  const version=await p.evaluate(()=>document.querySelector('#appVersion')?.textContent||'')
  console.log('APP_VERSION_TEXT',version)
  await p.locator('#center').click();await sleep(600)
  await p.locator('#create').click();await sleep(600)
  assert(await p.locator('dialog').isVisible(),'provider dialog visible')
  const geom=await p.evaluate(()=>{
    const d=document.querySelector('dialog').getBoundingClientRect()
    const pick=document.querySelector('.providerPick').getBoundingClientRect()
    const btns=[...document.querySelectorAll('.providerBtn')].map(b=>{const r=b.getBoundingClientRect();return {x:r.x,w:r.width,label:b.getAttribute('aria-label')}})
    return {dialog:{x:d.x,w:d.width,cx:d.x+d.width/2},pick:{x:pick.x,w:pick.width,cx:pick.x+pick.width/2},btns}
  })
  console.log('GEOM',JSON.stringify(geom))
  assert(Math.abs(geom.pick.cx-geom.dialog.cx)<2,'providerPick centered in dialog')
  const shot=path.join(shotDir,'01-选择账号类型.png')
  await p.screenshot({path:shot})
  console.log('SHOT',shot,fs.statSync(shot).size)
  await electron.close()
  console.log('PASS packaged v1.7.40 provider dialog screenshot')
}
main().catch(e=>{console.error('FAIL',e);process.exit(1)})
