'use strict'
// ===== 成员视图管理器(单一机制,单一数据源)=====
// 主窗口里所有成员页的创建/挂载/层级/可见/尺寸/节流只由这里决定,
// 调用方只表达意图(选中某成员 / 回到协作中心 / 关闭标签 / 设置变更),
// 不再各自 addChildView/removeChildView/setVisible。状态只存一份:
//   desiredThrottle  用户设置(持久化在 ui.settings,经回调读取)
//   appliedThrottle  当前真正生效的节流策略(与 desired 不同即 pending)
//   activeId         当前顶层成员(null 表示协作中心/设置页在顶层)
//   closedByUser     保活时被用户主动关闭的标签(不自动重建)
// 放置规则(planPlacements 纯函数,唯一规则表):
//   节流开:只有当前成员挂载在顶层;后台成员页 detach(保留不销毁),
//           Chromium 可节流其定时器/动画(rAF 停,省资源)。
//   节流关(保活):全部已登录成员页预先创建、保持挂载且 visible,
//           叠在顶层表面之下运行(visibilityState=visible、rAF 满帧、
//           连接不断);从不 setVisible(false),隐藏只靠层级遮盖。
//   顶层表面二选一:当前成员页,或协作中心/设置页(shell)。shell 是
//   窗口自身内容,子视图恒在其上,故 shell 在顶层时后台页以同尺寸
//   偏置到窗口右侧之外表达"在 shell 之下":视口尺寸不变、不触发
//   页面重排,仍 attached+visible(实测 rAF/定时器照常)。
// 设置切换防抖:desired 变化只记 pending,退出设置页或最后一次切换
// 5 秒后(先到为准)才 applied;切回原值(desired==applied)即取消,
// 全程不触碰任何页面。保活建页错峰:后台页逐个间隔创建,避免启动/
// 开关瞬间全部成员页同时加载的峰值;当前成员页立即创建。
const DEBOUNCE_MS=5000
const STAGGER_MS=300

// 纯放置计划:input 为当前事实,输出每个成员应处的放置状态。
// members: [{id,hidden,loggedIn,exists}] bounds: 成员区尺寸
function planPlacements({members,activeId,throttleOn,closedByUser,bounds}){
 const underShell={...bounds,x:bounds.x+bounds.width}
 return members.map(m=>{
  const isActive=m.id===activeId
  const create=!m.exists&&(isActive||
    (!throttleOn&&m.loggedIn&&!m.hidden&&!closedByUser.has(m.id)))
  const attached=isActive||(!throttleOn&&!m.hidden&&(m.exists||create))
  return {
   id:m.id,create,attached,
   visible:true, // 成员页永不隐藏:后台靠层级/detach 表达,不靠 visible
   throttling:throttleOn,
   layer:isActive?'top':'background',
   bounds:attached&&!isActive&&!activeId?underShell:bounds
  }
 })
}

class MemberViewManager{
 constructor(deps){
  this.deps=deps
  this.views=new Map()       // id -> WebContentsView(唯一注册表)
  this.placed=new Map()      // id -> 上次已应用的放置签名(差异应用)
  this.attachedOrder=[]      // 当前挂载顺序(底->顶),层级单一事实
  this.activeId=null
  this.appliedThrottle=deps.desiredThrottle()
  this.closedByUser=new Set()
  this.createQueue=[]        // 待错峰创建的后台成员 id
  this.createTimer=null
  this.createBusy=false
  this.debounceTimer=null
  this.closing=false
  this.debounceMs=deps.debounceMs??DEBOUNCE_MS
  this.staggerMs=deps.staggerMs??STAGGER_MS
  this.setTimeout=deps.setTimeout||setTimeout
  this.clearTimeout=deps.clearTimeout||clearTimeout
 }
 get activeView(){return this.activeId?this.views.get(this.activeId)||null:null}
 get pending(){return this.deps.desiredThrottle()!==this.appliedThrottle}
 get(id){return this.views.get(id)||null}

 // ---- 意图入口(调用方只到这里为止)----
 select(member,{login=false}={}){
  if(this.closing)return null
  this.closedByUser.delete(member.id)
  this.leaveActive(member.id)
  this.activeId=member.id
  const view=this.ensureView(member,{login})
  this.reconcile()
  if(view&&!view.webContents.isDestroyed())view.webContents.focus()
  return view
 }
 showShell(){ // 回协作中心/设置:shell 成为顶层表面
  if(this.closing)return
  this.leaveActive(null)
  this.activeId=null
  this.reconcile()
 }
 close(id,{userClosed=true}={}){
  if(userClosed&&!this.closing)this.closedByUser.add(id)
  this.createQueue=this.createQueue.filter(x=>x!==id)
  const view=this.views.get(id)
  if(this.activeId===id)this.activeId=null
  this.views.delete(id);this.placed.delete(id)
  this.attachedOrder=this.attachedOrder.filter(x=>x!==id)
  if(view){
   const host=this.host()
   if(host)try{host.contentView.removeChildView(view)}catch{}
   try{if(!view.webContents.isDestroyed())view.webContents.close()}catch{}
  }
  this.reconcile()
 }
 memberStateChanged(){this.reconcile()} // 登录态等变化:管理器自行判定补建
 resize(){this.reconcile()}
 hostReady(){this.reconcile()}
 start(){this.reconcile()} // 启动:applied=desired,保活则错峰预建全部已登录页
 shutdown(){
  this.closing=true
  this.clearTimeout(this.debounceTimer);this.debounceTimer=null
  this.clearTimeout(this.createTimer);this.createTimer=null
  this.createQueue=[]
  for(const id of [...this.views.keys()])this.close(id,{userClosed:false})
 }
 // 设置值已保存(desired 变了):只登记 pending,不动页面。
 desiredChanged(){
  if(this.closing)return
  this.clearTimeout(this.debounceTimer);this.debounceTimer=null
  if(!this.pending)return // 切回原值:净零取消,页面零扰动
  this.debounceTimer=this.setTimeout(()=>{this.debounceTimer=null;this.applyPending()},this.debounceMs)
  this.debounceTimer?.unref?.()
 }
 // 退出设置页(任意路径)或防抖到期:把 pending 一次性应用。
 applyPending(){
  this.clearTimeout(this.debounceTimer);this.debounceTimer=null
  if(this.closing||!this.pending)return false
  this.appliedThrottle=this.deps.desiredThrottle()
  if(!this.appliedThrottle)this.closedByUser.clear() // 重新保活:此前关掉的也恢复
  this.deps.onAppliedThrottle?.(this.appliedThrottle)
  this.reconcile()
  return true
 }

 // ---- 内部机制 ----
 host(){const h=this.deps.host();return h&&!h.isDestroyed()?h:null}
 leaveActive(nextId){
  if(this.activeId&&this.activeId!==nextId){
   const prev=this.views.get(this.activeId)
   if(prev&&!prev.webContents.isDestroyed())prev.webContents.stopFindInPage('clearSelection')
  }
 }
 ensureView(member,{login=false}={}){
  let view=this.views.get(member.id)
  if(view&&!view.webContents.isDestroyed())return view
  if(view)this.views.delete(member.id)
  view=this.deps.createView(member,{login,throttling:this.appliedThrottle})
  this.views.set(member.id,view)
  this.placed.delete(member.id)
  return view
 }
 plan(){
  return planPlacements({
   members:this.deps.members().map(m=>({
    id:m.id,hidden:!!m.hidden,loggedIn:this.deps.isLoggedIn(m),
    exists:this.views.has(m.id)})),
   activeId:this.activeId,throttleOn:this.appliedThrottle,
   closedByUser:this.closedByUser,bounds:this.deps.bounds()})
 }
 reconcile(){
  if(this.closing)return
  const host=this.host();if(!host)return
  const plan=this.plan()
  // 需创建的后台页进错峰队列(当前成员已在 select 时即时创建)
  for(const p of plan)
   if(p.create&&p.layer!=='top'&&!this.createQueue.includes(p.id))
    this.createQueue.push(p.id)
  this.pumpCreateQueue()
  const planned=new Set(plan.map(p=>p.id))
  for(const p of plan){
   const view=this.views.get(p.id);if(!view)continue // 待错峰创建,本轮跳过
   this.applyPlacement(host,p,view)
  }
  // 成员已不存在的残留视图:统一 detach,不留散落状态
  for(const [id,view] of this.views)if(!planned.has(id)){
   if(this.attachedOrder.includes(id)){
    try{host.contentView.removeChildView(view)}catch{}
    this.attachedOrder=this.attachedOrder.filter(x=>x!==id)
   }
  }
  this.enforceOrder(host,plan)
 }
 pumpCreateQueue(){
  if(this.createTimer||this.createBusy||!this.createQueue.length)return
  const step=()=>{
   this.createTimer=null;this.createBusy=true
   if(this.closing){this.createBusy=false;return}
   // 每次只建一个,建前按当前事实复核(策略/登录态可能已变)
   while(this.createQueue.length){
    const id=this.createQueue.shift()
    const p=this.plan().find(x=>x.id===id)
    const member=this.deps.members().find(m=>m.id===id)
    if(p?.create&&member){this.ensureView(member);break}
   }
   this.reconcile()
   this.createBusy=false
   if(this.createQueue.length){
    this.createTimer=this.setTimeout(step,this.staggerMs)
    this.createTimer?.unref?.()
   }
  }
  // 第一个立即建,其后逐个间隔:启动不空等,也不齐发
  step()
 }
 applyPlacement(host,p,view){
  const prev=this.placed.get(p.id)||{}
  const wc=view.webContents
  if(!wc.isDestroyed()&&prev.throttling!==p.throttling)
   try{wc.setBackgroundThrottling(p.throttling)}catch{}
  if(prev.visible!==p.visible)try{view.setVisible(p.visible)}catch{}
  const b=p.bounds,pb=prev.bounds
  if(!pb||pb.x!==b.x||pb.y!==b.y||pb.width!==b.width||pb.height!==b.height)
   try{view.setBounds(b)}catch{}
  if(p.attached&&!this.attachedOrder.includes(p.id)){
   try{host.contentView.addChildView(view)}catch{}
   this.attachedOrder.push(p.id)
  }else if(!p.attached&&this.attachedOrder.includes(p.id)){
   try{host.contentView.removeChildView(view)}catch{}
   this.attachedOrder=this.attachedOrder.filter(x=>x!==p.id)
  }
  this.placed.set(p.id,{throttling:p.throttling,visible:p.visible,bounds:{...b}})
 }
 enforceOrder(host,plan){
  // 期望顺序:后台页(成员序)在下,顶层成员在最上;只移动错位者
  const want=plan.filter(p=>p.attached&&this.views.has(p.id))
   .sort((a,b)=>(a.layer==='top')-(b.layer==='top')).map(p=>p.id)
  for(let i=0;i<want.length;i++){
   if(this.attachedOrder[i]===want[i])continue
   const id=want[i],view=this.views.get(id)
   try{host.contentView.removeChildView(view)}catch{}
   try{host.contentView.addChildView(view,i)}
   catch{try{host.contentView.addChildView(view)}catch{}}
   this.attachedOrder=this.attachedOrder.filter(x=>x!==id)
   this.attachedOrder.splice(i,0,id)
  }
 }
}
module.exports={MemberViewManager,planPlacements,DEBOUNCE_MS,STAGGER_MS}
