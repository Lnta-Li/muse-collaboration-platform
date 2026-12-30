'use strict'
// 中继按服务器令牌识别设备测试:每台设备使用专属服务器令牌;浏览器控制不
// 区分账户,旧管理员/成员令牌统一映射为同一控制范围(旧成员令牌保留缺省
// 成员身份);服务器令牌创建/撤销/备注只走内部管理接口,公开管理接口关闭;
// 一次性配对码:签发绑定设备、兑换单次签发 per-install 凭据、错误/过期/
// 重复兑换失败、兑换限流,旧令牌全程不受影响。
// 运行: node relay/relay-test.cjs
const assert=require('node:assert/strict')
const {spawn}=require('node:child_process')
const crypto=require('node:crypto'),fs=require('node:fs'),os=require('node:os'),path=require('node:path')
const sha=s=>crypto.createHash('sha256').update(s).digest('hex')
let n=0
const ok=(name,cond)=>{assert.ok(cond,name);n++;console.log('PASS',name)}
const sleep=ms=>new Promise(r=>setTimeout(r,ms))
let portSeq=19800+Math.floor(Math.random()*400)
async function startServer(tokensFile,extraEnv={}){
  const port=++portSeq
  const child=spawn(process.execPath,[path.join(__dirname,'server.cjs')],{
    env:{...process.env,RELAY_HOST:'127.0.0.1',RELAY_PORT:String(port),
      RELAY_DEVICE_TOKEN_SHA256:sha('owner-device-token'),
      RELAY_CONTROLLER_TOKEN_SHA256:sha('legacy-admin-token'),
      RELAY_INTERNAL_ADMIN_TOKEN_SHA256:sha('internal-admin-token'),
      RELAY_TOKENS_FILE:tokensFile,...extraEnv},
    stdio:['ignore','pipe','pipe']})
  let err='';child.stderr.on('data',d=>err+=d)
  const base='http://127.0.0.1:'+port
  for(let i=0;i<50;i++){
    try{const r=await fetch(base+'/health');if(r.ok)break}catch{}
    if(child.exitCode!=null)throw Error('relay exited: '+err)
    await sleep(100)
  }
  return {base,stop:async()=>{child.kill();await sleep(150)}}
}
async function call(base,method,p,{token,internal,body}={}){
  const r=await fetch(base+p,{method,
    headers:{'content-type':'application/json',...(token?{'x-relay-token':token}:{}),...(internal?{'x-internal-admin-token':internal}:{})},
    body:body==null?undefined:JSON.stringify(body)})
  return {status:r.status,data:await r.json().catch(()=>null)}
}
async function serveOnce(base,deviceToken,result){
  const poll=await call(base,'GET','/device/poll?wait=10',{token:deviceToken})
  assert.equal(poll.status,200,'poll')
  assert.ok(poll.data.command,'command queued')
  const res=await call(base,'POST','/device/result',
    {token:deviceToken,body:{id:poll.data.command.id,result}})
  assert.equal(res.status,200,'result')
  return poll.data.command
}
async function main(){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'relay-test-'))
  const tokensFile=path.join(dir,'relay-tokens.json')
  // 旧版状态文件:designer01 现有浏览器控制令牌
  fs.writeFileSync(tokensFile,JSON.stringify({
    adminHash:sha('owner-admin-token'),
    members:{MAIN:sha('owner-main-token')}}))
  let srv=await startServer(tokensFile)
  const B=srv.base
  // 1. 迁移无缝:现有服务器令牌认管理员,现有浏览器控制令牌归该设备
  let r=await call(B,'POST','/device/hello',{token:'owner-device-token',body:{}})
  ok('existing server token recognized as admin, no device id needed',
    r.status===200&&r.data.isOwner===true)
  r=await call(B,'GET','/device/token-scopes',{token:'owner-device-token'})
  ok('legacy control scopes migrated to admin device',
    r.status===200&&r.data.isOwner===true&&r.data.control===true&&r.data.members.includes('MAIN'))
  const cmdP=call(B,'POST','/command',{token:'owner-main-token',
    body:{action:'state',timeoutSec:10}})
  const item=await serveOnce(B,'owner-device-token',{ok:true,from:'owner'})
  r=await cmdP
  ok('legacy member token routed to admin device, default member kept',
    r.data.from==='owner'&&item.command.member==='MAIN'
    &&item.scope.type==='admin'&&item.scope.legacyMember==='MAIN')
  // 不区分账户:旧成员令牌指定其他 member 不再 403,统一映射为同一控制范围
  const crossP=call(B,'POST','/command',{token:'owner-main-token',
    body:{member:'B',action:'tabs',timeoutSec:10}})
  const crossItem=await serveOnce(B,'owner-device-token',{ok:true,from:'cross'})
  r=await crossP
  ok('legacy member token can operate other member (single scope)',
    r.status===200&&r.data.from==='cross'&&crossItem.command.member==='B'
    &&crossItem.scope.type==='admin')
  const admP=call(B,'POST','/command',{token:'owner-admin-token',
    body:{member:'B',action:'tabs',timeoutSec:10}})
  const admItem=await serveOnce(B,'owner-device-token',{ok:true,from:'adm'})
  r=await admP
  ok('legacy admin token same single scope, no legacy member default',
    r.data.from==='adm'&&admItem.command.member==='B'&&!admItem.scope.legacyMember)
  // 2. 管理员创建其他设备服务器令牌:只返回一次,列表只有掩码
  r=await call(B,'POST','/internal/admin/tokens',{internal:'internal-admin-token',body:{label:'friend-pc'}})
  ok('admin creates other-device server token once',
    r.status===200&&/^[0-9a-f]{64}$/.test(r.data.deviceToken)
    &&r.data.token.mask.includes('••••')&&r.data.token.createdAt&&r.data.token.label==='friend-pc')
  const friendToken=r.data.deviceToken,friendId=r.data.token.id
  r=await call(B,'GET','/internal/admin/tokens',{internal:'internal-admin-token'})
  ok('owner lists tokens (mask/created/online only, owner first)',
    r.status===200&&r.data.tokens.length===2&&r.data.tokens[0].owner===true
    &&r.data.tokens[0].online===true
    &&!JSON.stringify(r.data).includes(friendToken))
  r=await call(B,'POST','/internal/admin/tokens/'+friendId+'/label',
    {internal:'internal-admin-token',body:{label:'friend-pc-2'}})
  ok('internal admin edits label',r.status===200&&r.data.token.label==='friend-pc-2')
  const saved=JSON.parse(fs.readFileSync(tokensFile,'utf8'))
  ok('server stores only token hash, legacy mirror kept',
    saved.devices[friendId].deviceTokenHash===sha(friendToken)
    &&!JSON.stringify(saved).includes(friendToken)
    &&saved.members.MAIN===sha('owner-main-token'))
  // 3. 其他设备同地址+专属令牌上线,同名成员 MAIN 各自隔离
  r=await call(B,'POST','/device/hello',{token:friendToken,body:{}})
  ok('friend hello with own token, not owner',
    r.status===200&&r.data.isOwner===false)
  r=await call(B,'POST','/device/rotate-token',{token:friendToken,
    body:{scope:'member',member:'MAIN',tokenHash:sha('friend-main-token')}})
  ok('friend rotates own MAIN',r.status===200)
  r=await call(B,'POST','/device/rotate-token',{token:friendToken,
    body:{scope:'admin',tokenHash:sha('friend-admin-token')}})
  ok('friend rotates own admin',r.status===200)
  // 单一控制凭据同步别名 scope:'control' 落 admin 槽位,新凭据立即可用
  r=await call(B,'POST','/device/rotate-token',{token:friendToken,
    body:{scope:'control',tokenHash:sha('friend-control-token')}})
  ok('rotate-token accepts scope control alias',r.status===200)
  const ctlP=call(B,'POST','/command',{token:'friend-control-token',
    body:{member:'B',action:'tabs',timeoutSec:10}})
  const ctlItem=await serveOnce(B,friendToken,{ok:true,from:'ctl'})
  r=await ctlP
  ok('single control credential operates any member on own device',
    r.data.from==='ctl'&&ctlItem.command.member==='B'&&ctlItem.scope.type==='admin')
  r=await call(B,'POST','/device/rotate-token',{token:friendToken,
    body:{scope:'admin',tokenHash:sha('friend-admin-token')}})
  ok('friend admin slot restored for later checks',r.status===200)
  const fCmd=call(B,'POST','/command',{token:'friend-main-token',
    body:{action:'tabs',timeoutSec:10}})
  const fItem=await serveOnce(B,friendToken,{ok:true,from:'friend'})
  r=await fCmd
  ok('two server tokens isolated: other-device MAIN routed separately',
    r.data.from==='friend'&&fItem.scope.deviceId===friendId)
  const oCmd=call(B,'POST','/command',{token:'owner-main-token',
    body:{action:'state',timeoutSec:10}})
  await serveOnce(B,'owner-device-token',{ok:true,from:'owner2'})
  r=await oCmd
  ok('owner MAIN unaffected by friend rotation',r.data.from==='owner2')
  // 4. 公开管理接口关闭;内部接口无/错凭据一律 404
  r=await call(B,'POST','/device/admin/tokens',{token:friendToken,body:{}})
  ok('public admin create closed 404',r.status===404)
  r=await call(B,'GET','/device/admin/tokens',{token:'owner-device-token'})
  ok('public admin list closed even for owner 404',r.status===404)
  r=await call(B,'POST','/device/admin/tokens/'+friendId+'/revoke',
    {token:friendToken,body:{}})
  ok('public admin revoke closed 404',r.status===404)
  r=await call(B,'GET','/internal/admin/tokens')
  ok('internal admin without credential 404',r.status===404)
  r=await call(B,'GET','/internal/admin/tokens',{internal:'wrong-token'})
  ok('internal admin wrong credential 404',r.status===404)
  // 5. 跨设备 403(成员/管理员/状态/结果)
  r=await call(B,'POST','/command',{token:'friend-main-token',
    body:{deviceId:'designer01',action:'state'}})
  ok('friend member token cross-device 403',
    r.status===403&&r.data.code==='device_mismatch')
  r=await call(B,'POST','/command',{token:'friend-admin-token',
    body:{deviceId:'designer01',action:'state'}})
  ok('friend admin token cross-device 403',r.status===403)
  r=await call(B,'POST','/command',{token:'owner-admin-token',
    body:{deviceId:friendId,action:'state'}})
  ok('owner admin token cross-device 403',r.status===403)
  r=await call(B,'GET','/device/status?device=designer01',
    {token:'friend-main-token'})
  ok('cross-device status 403',r.status===403)
  r=await call(B,'GET','/device/status',{token:'friend-main-token'})
  ok('status falls to token device, online',
    r.status===200&&r.data.device===friendId&&r.data.online===true)
  const pendCmd=call(B,'POST','/command',{token:'owner-admin-token',
    body:{action:'state',timeoutSec:10}})
  await sleep(200)
  const poll=await call(B,'GET','/device/poll?wait=5',{token:'owner-device-token'})
  const cid=poll.data.command.id
  r=await call(B,'POST','/device/result',{token:friendToken,
    body:{id:cid,result:{ok:true,from:'spoof'}}})
  ok('cross-device result rejected 403',r.status===403)
  r=await call(B,'POST','/device/result',{token:'owner-device-token',
    body:{id:cid,result:{ok:true,from:'real'}}})
  const pendRes=await pendCmd
  ok('own device result accepted',r.status===200&&pendRes.data.from==='real')
  // 5b. 一次性配对码:签发需服务器令牌,绑定设备,兑换单次签发安装凭据
  r=await call(B,'POST','/device/pairing-code',{body:{}})
  ok('pairing code issue requires device token 401',r.status===401)
  r=await call(B,'POST','/device/pairing-code',{token:'wrong-device-token',body:{}})
  ok('pairing code issue rejects wrong device token 401',r.status===401)
  r=await call(B,'POST','/device/pairing-code',{token:'owner-device-token',body:{}})
  ok('pairing code issued bound to owner device, 10min ttl',
    r.status===200&&/^pair_[A-Za-z0-9_-]{40,}$/.test(r.data.code)
    &&r.data.expiresInSec===600&&r.data.expiresAt>Date.now())
  const staleCode=r.data.code
  r=await call(B,'POST','/device/pairing-code',{token:'owner-device-token',body:{}})
  const ownerCode=r.data.code
  ok('new pairing code differs, previous invalidated on issue',
    r.status===200&&ownerCode!==staleCode)
  r=await call(B,'POST','/pairing/redeem',{body:{code:staleCode}})
  ok('superseded pairing code fails 401 pairing_invalid',
    r.status===401&&r.data.code==='pairing_invalid')
  r=await call(B,'POST','/pairing/redeem',{body:{code:'pair_'+'x'.repeat(43)}})
  ok('wrong pairing code fails 401 pairing_invalid',
    r.status===401&&r.data.code==='pairing_invalid')
  r=await call(B,'POST','/pairing/redeem',{body:{code:'not-a-code'}})
  ok('malformed pairing code fails 401',r.status===401&&r.data.code==='pairing_invalid')
  r=await call(B,'POST','/pairing/redeem',{body:{code:ownerCode}})
  ok('redeem once succeeds, issues per-install credential',
    r.status===200&&/^[0-9a-f]{64}$/.test(r.data.credential)&&!!r.data.installId)
  const ownerInstallCred=r.data.credential,ownerInstallId=r.data.installId
  r=await call(B,'POST','/pairing/redeem',{body:{code:ownerCode}})
  ok('second redeem of same code fails 401',
    r.status===401&&r.data.code==='pairing_invalid')
  const instCmd=call(B,'POST','/command',{token:ownerInstallCred,
    body:{member:'B',action:'tabs',timeoutSec:10}})
  const instItem=await serveOnce(B,'owner-device-token',{ok:true,from:'install'})
  r=await instCmd
  ok('redeemed credential operates own device, single scope',
    r.data.from==='install'&&instItem.scope.type==='admin'&&!instItem.scope.legacyMember)
  r=await call(B,'POST','/command',{token:ownerInstallCred,
    body:{deviceId:friendId,action:'state'}})
  ok('redeemed credential cross-device 403',r.status===403)
  const saved2=JSON.parse(fs.readFileSync(tokensFile,'utf8'))
  ok('install credential stored hashed only, pairing code never persisted',
    saved2.devices.designer01.control.installs[ownerInstallId].hash===sha(ownerInstallCred)
    &&!JSON.stringify(saved2).includes(ownerInstallCred)
    &&!JSON.stringify(saved2).includes(ownerCode))
  // 其他设备配对码绑定其自身设备,兑换凭据只落该设备
  r=await call(B,'POST','/device/pairing-code',{token:friendToken,body:{}})
  const friendCode=r.data.code
  r=await call(B,'POST','/pairing/redeem',{body:{code:friendCode}})
  const friendInstallCred=r.data.credential
  ok('friend pairing redeem succeeds',r.status===200&&/^[0-9a-f]{64}$/.test(friendInstallCred))
  const fInst=call(B,'POST','/command',{token:friendInstallCred,
    body:{action:'tabs',timeoutSec:10}})
  const fInstItem=await serveOnce(B,friendToken,{ok:true,from:'friend-install'})
  r=await fInst
  ok('friend redeemed credential routed to friend device only',
    r.data.from==='friend-install'&&fInstItem.scope.deviceId===friendId)
  // 旧令牌在配对流程后照常可用
  const legacyAfter=call(B,'POST','/command',{token:'owner-main-token',
    body:{action:'state',timeoutSec:10}})
  await serveOnce(B,'owner-device-token',{ok:true,from:'legacy-after-pairing'})
  r=await legacyAfter
  ok('legacy token still works after pairing',r.data.from==='legacy-after-pairing')
  // 6. 重启后其他服务器令牌不丢;管理员令牌不可废
  await srv.stop()
  srv=await startServer(tokensFile)
  r=await call(srv.base,'POST','/device/hello',{token:friendToken,body:{}})
  ok('other-device server token survives restart',r.status===200)
  const instAfter=call(srv.base,'POST','/command',{token:ownerInstallCred,
    body:{member:'B',action:'tabs',timeoutSec:10}})
  await serveOnce(srv.base,'owner-device-token',{ok:true,from:'install-after-restart'})
  r=await instAfter
  ok('redeemed install credential survives relay restart',r.data.from==='install-after-restart')
  r=await call(srv.base,'POST','/internal/admin/tokens/designer01/revoke',
    {internal:'internal-admin-token',body:{}})
  ok('owner token cannot be revoked 400',r.status===400)
  // 7. 撤销其他服务器令牌:设备立即断开,浏览器控制令牌失效
  r=await call(srv.base,'POST','/internal/admin/tokens/'+friendId+'/revoke',
    {internal:'internal-admin-token',body:{}})
  ok('owner revokes friend token',r.status===200)
  r=await call(srv.base,'POST','/device/hello',{token:friendToken,body:{}})
  ok('revoked server token rejected 401',r.status===401)
  r=await call(srv.base,'GET','/device/poll?wait=1',{token:friendToken})
  ok('revoked device cannot poll 401',r.status===401)
  r=await call(srv.base,'POST','/command',{token:'friend-main-token',
    body:{action:'state'}})
  ok('revoked member token dead 401',r.status===401)
  r=await call(srv.base,'POST','/command',{token:'friend-admin-token',
    body:{action:'state'}})
  ok('revoked admin token dead 401',r.status===401)
  r=await call(srv.base,'POST','/command',{token:friendInstallCred,
    body:{action:'state'}})
  ok('revoked device install credential dead 401',r.status===401)
  r=await call(srv.base,'GET','/internal/admin/tokens',{internal:'internal-admin-token'})
  ok('revoked token gone from list',r.data.tokens.length===1)
  const o2=call(srv.base,'POST','/command',{token:'owner-main-token',
    body:{action:'state',timeoutSec:10}})
  await serveOnce(srv.base,'owner-device-token',{ok:true,from:'owner-final'})
  r=await o2
  ok('owner unaffected by friend revoke',r.data.from==='owner-final')
  await srv.stop()
  // 8. 配对码过期:短 TTL 测试钩子(RELAY_PAIRING_TTL_MS)模拟 10 分钟到期
  const expFile=path.join(dir,'relay-tokens-exp.json')
  srv=await startServer(expFile,{RELAY_PAIRING_TTL_MS:'300'})
  r=await call(srv.base,'POST','/device/pairing-code',{token:'owner-device-token',body:{}})
  const expCode=r.data.code
  ok('short ttl pairing code issued for expiry test',r.status===200&&!!expCode)
  await sleep(450)
  r=await call(srv.base,'POST','/pairing/redeem',{body:{code:expCode}})
  ok('expired pairing code fails 410 pairing_expired',
    r.status===410&&r.data.code==='pairing_expired')
  r=await call(srv.base,'POST','/pairing/redeem',{body:{code:expCode}})
  ok('expired code stays dead on retry 401',r.status===401)
  await srv.stop()
  // 9. 兑换限流:每 IP 每分钟上限后 429,合法码在限流期也被挡(稍后重拷)
  const rlFile=path.join(dir,'relay-tokens-rl.json')
  srv=await startServer(rlFile,{RELAY_PAIRING_REDEEM_LIMIT_PER_MIN:'3'})
  r=await call(srv.base,'POST','/device/pairing-code',{token:'owner-device-token',body:{}})
  const rlCode=r.data.code
  for(let i=0;i<3;i++)
    r=await call(srv.base,'POST','/pairing/redeem',{body:{code:'pair_'+'y'.repeat(43)}})
  ok('wrong codes within limit still 401',r.status===401)
  r=await call(srv.base,'POST','/pairing/redeem',{body:{code:rlCode}})
  ok('redeem rate limited 429 after limit',r.status===429&&r.data.code==='pairing_rate_limited')
  await srv.stop()
  fs.rmSync(dir,{recursive:true,force:true})
  console.log('ALL PASS ('+n+')')
}
main().catch(e=>{console.error(e);process.exit(1)})
