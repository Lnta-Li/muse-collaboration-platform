'use strict'
// 更新器单测:错误措辞区分占用/权限、helper 位置守卫、暂存包完整性、
// 改名/拷贝替换与回退(隔离临时目录,launch 关闭,不碰真实安装)。
const assert=require('node:assert/strict')
const fs=require('node:fs'),os=require('node:os'),path=require('node:path')
const updater=require('./updater.cjs')
let n=0
const eq=(a,b,m)=>{assert.equal(a,b,m);n++}
const ok=(v,m)=>{assert.ok(v,m);n++}
async function main(){
 // 占用 vs 真权限:rename 的 EPERM/EBUSY 是占用,EACCES 才是没权限
 ok(updater.humanFsError({code:'EPERM',syscall:'rename'},'覆盖更新').startsWith('文件被占用'))
 ok(updater.humanFsError({code:'EBUSY',syscall:'rename'},'覆盖更新').startsWith('文件被占用'))
 ok(updater.humanFsError({code:'ELOCKED'},'覆盖更新').startsWith('文件被占用'))
 ok(updater.humanFsError({code:'EACCES',syscall:'open'},'覆盖更新').startsWith('没有写入权限'))
 ok(updater.humanFsError({code:'EPERM',syscall:'open'},'解压发行包').startsWith('没有写入权限'))
 ok(updater.humanFsError({code:'ENOSPC'},'覆盖更新').startsWith('磁盘空间不足'))
 eq(updater.humanFsError({code:'ENOENT'},'覆盖更新'),null)
 console.log('PASS humanFsError 区分文件被占用与没有写入权限')
 // 路径包含判定
 ok(updater.isPathInside('C:\\a\\b\\c.exe','C:\\a\\b')===(process.platform==='win32'))
 ok(updater.isPathInside(path.join('x','y','z.exe'),path.join('x','y')))
 ok(!updater.isPathInside(path.join('x','yz','z.exe'),path.join('x','y')))
 console.log('PASS isPathInside')
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'updater-test-'))
 try{
  const mkApp=(dir,version,marker)=>{
   fs.mkdirSync(path.join(dir,'resources','app'),{recursive:true})
   fs.writeFileSync(path.join(dir,'多AI协作平台.exe'),'exe-'+marker)
   fs.writeFileSync(path.join(dir,'icudtl.dat'),'icu')
   fs.writeFileSync(path.join(dir,'resources','app','package.json'),
    JSON.stringify({version}))
   fs.writeFileSync(path.join(dir,'resources','app','updater.cjs'),'// staged updater')
   fs.writeFileSync(path.join(dir,'marker.txt'),marker)
  }
  // prepareHelper:复制到安装/暂存之外;暂存缺文件时人话中止
  const installDir=path.join(root,'安装 目录','多AI协作平台')
  const newDir=path.join(root,'暂存 目录','多AI协作平台')
  const workDir=path.join(root,'数据 目录','update')
  mkApp(installDir,'1.7.31','old');mkApp(newDir,'1.7.32','new')
  const helper=await updater.prepareHelper(
   {installDir,newDir,exeName:'多AI协作平台.exe',workDir,stamp:1});n++
  ok(!updater.isPathInside(helper.helperExe,installDir))
  ok(!updater.isPathInside(helper.helperExe,newDir))
  eq(fs.readFileSync(helper.helperExe,'utf8'),'exe-new')
  eq(fs.readFileSync(helper.helperUpdater,'utf8'),'// staged updater')
  ok(fs.existsSync(path.join(helper.helperDir,'icudtl.dat')))
  await assert.rejects(updater.prepareHelper({installDir,
   newDir:path.join(root,'不存在'),exeName:'多AI协作平台.exe',workDir,stamp:2}),
   e=>e.human&&/暂存包不完整/.test(e.message));n++
  console.log('PASS prepareHelper 独立目录复制与暂存不完整中止')
  // rename 替换成功:同路径同名,版本标记换新,备份清理
  const cfg={pid:0,installDir,newDir,
   backupDir:path.join(root,'安装 目录','.muse-update-backup-1'),
   exeName:'多AI协作平台.exe',expectedVersion:'1.7.32',mode:'rename',
   logFile:path.join(workDir,'update.log'),
   readyFile:path.join(workDir,'update-ready.txt'),
   resultFile:path.join(workDir,'update-result.json'),
   cleanupPaths:[],launch:false,settleMs:0,closeGraceMs:0}
  fs.mkdirSync(workDir,{recursive:true})
  const r=await updater.applyUpdate(cfg);n++
  eq(r.ok,true)
  eq(fs.readFileSync(path.join(installDir,'marker.txt'),'utf8'),'new')
  eq(JSON.parse(fs.readFileSync(path.join(installDir,'resources','app','package.json'),'utf8')).version,'1.7.32')
  ok(!fs.existsSync(cfg.backupDir))
  eq(JSON.parse(fs.readFileSync(cfg.resultFile,'utf8')).ok,true)
  console.log('PASS applyUpdate rename 替换与备份清理')
  // 回退:新版版本不符时旧版原样恢复
  const newDir2=path.join(root,'暂存2','多AI协作平台')
  mkApp(newDir2,'9.9.9','bad')
  const r2=await updater.applyUpdate({...cfg,newDir:newDir2,
   backupDir:path.join(root,'安装 目录','.muse-update-backup-2')});n++
  eq(r2.ok,false)
  eq(fs.readFileSync(path.join(installDir,'marker.txt'),'utf8'),'new')
  eq(JSON.parse(fs.readFileSync(cfg.resultFile,'utf8')).ok,false)
  console.log('PASS applyUpdate 失败回退旧版')
  // copy 模式替换
  const newDir3=path.join(root,'暂存3','多AI协作平台')
  mkApp(newDir3,'1.7.33','copynew')
  const r3=await updater.applyUpdate({...cfg,newDir:newDir3,mode:'copy',
   expectedVersion:'1.7.33',
   backupDir:path.join(workDir,'backup-3')});n++
  eq(r3.ok,true)
  eq(fs.readFileSync(path.join(installDir,'marker.txt'),'utf8'),'copynew')
  console.log('PASS applyUpdate copy 模式替换')
 }finally{fs.rmSync(root,{recursive:true,force:true})}
 console.log('updater-test PASS assertions='+n)
}
main().catch(e=>{console.error(e);process.exit(1)})
