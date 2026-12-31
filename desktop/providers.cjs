'use strict'
// 账号类型单一数据源:主页、允许导航的域名、显示名、图标。
// Muse 保持原有行为;ChatGPT/Gemini 无名字/头像设置,名称按类型编号,
// 头像用网站图标。额度均为 5 小时 + 周两个窗口,无视频额度。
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
// ChatGPT/Gemini 名称:类型名+两位序号,同类型按成员顺序从 01 起(第一个也带 01)。
function providerName(type,members,id){
  const list=members.filter(m=>!m.hidden&&(m.type||'muse')===type)
  const idx=list.findIndex(m=>m.id===id)
  return providerOf(type).label+String((idx>=0?idx:0)+1).padStart(2,'0')
}
module.exports={PROVIDERS,providerOf,validType,providerName}
