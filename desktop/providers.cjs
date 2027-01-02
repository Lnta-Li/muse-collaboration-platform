'use strict'
// 账号类型单一数据源:主页、允许导航的域名、显示名、图标。
// ChatGPT/Gemini 与 Muse 一样有真实用户头像和用户名:登录后由 reader
// 读取并存入 snapshot(name/nameSource=provider、avatarKind=ChatGPT provider-v1/Gemini provider-v2),
// 显示名/头像全应用只消费 workbench 的 displayName/memberAvatar 两个
// 单一数据源;未登录/未读到时名称按类型编号占位、头像用网站图标
// (协作中心卡片显示名字首字+右下角网站 Logo 角标)。
// 额度均为 5 小时 + 周两个窗口,无视频额度。
const PROVIDERS={
  muse:{label:'Muse',home:'https://muse.ai/',icon:null,
    origins:['https://muse.ai','https://www.muse.ai','https://auth.muse.ai','https://www.facebook.com','https://www.instagram.com','https://auth.meta.com']},
  chatgpt:{label:'ChatGPT',home:'https://chatgpt.com/',icon:'chatgpt.png',
    origins:['https://chatgpt.com','https://auth.openai.com','https://accounts.google.com']},
  gemini:{label:'Gemini',home:'https://gemini.google.com/',icon:'gemini.png',
    origins:['https://gemini.google.com','https://accounts.google.com','https://www.google.com']}
}
function providerOf(type){return PROVIDERS[type]||PROVIDERS.muse}
function validType(type){return Object.hasOwn(PROVIDERS,type)?type:'muse'}
// ChatGPT/Gemini 编号占位名:类型名+两位序号,同类型按成员顺序从 01 起
// (第一个也带 01)。只在未登录/真实用户名未读到时显示。
function providerName(type,members,id){
  const list=members.filter(m=>!m.hidden&&(m.type||'muse')===type)
  const idx=list.findIndex(m=>m.id===id)
  return providerOf(type).label+String((idx>=0?idx:0)+1).padStart(2,'0')
}
// 真实用户名校验(ChatGPT/Gemini):与 Muse 名字不同,这里是用户本人的
// 账号名,可以是邮箱前缀式短名;只拒绝空、超长、邮箱本体与纯数字。
function cleanUserName(name){
  const s=typeof name==='string'?name.trim().split('\n')[0].trim():''
  if(!s||s.length>64||s.includes('@')||/^\d+$/.test(s))return ''
  if(/^(设置|設定|設置|Settings|登录|登入|Log in|Sign in|ChatGPT|Gemini|Google)$/i.test(s))return ''
  return s
}
// Google 账号按钮 aria-label:「Google 账号：张三 (a@b.com)」/
// "Google Account: Name (a@b.com)" 等本地化写法,解析出用户名与邮箱。
function parseAccountLabel(label){
  const s=String(label||'').trim()
  const em=s.match(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/)
  if(!em)return null
  const email=em[0].replace(/[）)]+$/,'')
  let namePart=s.slice(0,em.index)
    .replace(/Google\s*(账号|帳號|帐号|账户|帳戶|Account)/i,'')
    .replace(/^[\s:：\-—–·|/\\]+/,'').replace(/[\s:：\-—–·|/\\（(]+$/,'').trim()
  // 形如「张三 的 Google 账号」:去掉尾部账号词。
  namePart=namePart.replace(/\s*(的\s*)?(Google\s*)?(账号|帳號|帐号|账户|帳戶|Account)$/i,'').trim()
  const name=cleanUserName(namePart)
  return {name,email}
}
module.exports={PROVIDERS,providerOf,validType,providerName,cleanUserName,parseAccountLabel}
