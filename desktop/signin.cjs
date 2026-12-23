'use strict'
// Only called for a login the user explicitly requested in the local shell.
// No password values are read from web content, and no secret is placed in JS source.
const sites=new Set(['https://muse.ai','https://www.muse.ai','https://auth.muse.ai','https://auth.meta.com'])
const wait=ms=>new Promise(r=>setTimeout(r,ms))
function field(step){
  const visible=e=>e&&!e.disabled&&!e.readOnly&&e.getBoundingClientRect().width>2&&e.getBoundingClientRect().height>2
  const find=q=>[...document.querySelectorAll(q)].filter(visible)
  if(find('[autocomplete=one-time-code],input[autocomplete=new-password],iframe[src*="captcha"],[data-testid*=captcha]').length)return 'verify'
  const login=find('input[type=email],input[autocomplete~=username],input[autocomplete=email],input[type=tel],input[name=email]')
  const password=find('input[type=password]:not([autocomplete=new-password])')
  if(login.length>1||password.length>1)return 'verify'
  const input=step==='login'?login[0]:password[0]
  if(!input)return document.querySelector('button[aria-label="设置"],button[aria-label="Settings"]')?'signed':'wait'
  const form=input.form
  if(!form||new URL(form.action).origin!==location.origin)return 'verify'
  if(form.method!=='post'){
    // The public SPA uses an actionless form. Never allow native GET serialization.
    if(form.hasAttribute('action')||form.hasAttribute('method')||location.origin!=='https://muse.ai')return 'verify'
    if(window.guarded!==form){
      window.guarded=form
      form.addEventListener('submit',event=>event.preventDefault(),true)
    }
  }
  const buttons=[...form.querySelectorAll('button,input[type=submit]')].filter(visible)
  const verb=/^(登录|登入|继续|下一步|Log in|Login|Sign in|Continue|Next)$/i
  if(!buttons.some(b=>verb.test((b.innerText||b.getAttribute('aria-label')||b.getAttribute('value')||'').trim()))&&
    ![...form.querySelectorAll('button:disabled')].some(b=>verb.test(b.innerText.trim())))return 'verify'
  input.focus()
  if(document.activeElement!==input)return 'verify'
  input.select()
  window.loginForm=form
  window.loginField=input
  return 'ready'
}
function submit(step){
  const form=window.loginForm
  if(!form?.isConnected||document.activeElement!==window.loginField)return 'verify'
  if(step==='login'&&[...form.querySelectorAll('input[type=password]')].some(e=>e.offsetWidth))return 'same'
  const verb=step==='login'?/^(继续|下一步|Continue|Next)$/i:/^(登录|登入|继续|Log in|Login|Sign in|Continue)$/i
  const b=[...form.querySelectorAll('button,input[type=submit]')].find(e=>!e.disabled&&e.offsetWidth&&verb.test((e.innerText||e.getAttribute('aria-label')||e.getAttribute('value')||'').trim()))
  if(!b||form.method!=='post'&&window.guarded!==form||new URL(form.action).origin!==location.origin||b.hasAttribute('formmethod')||b.formAction&&new URL(b.formAction).origin!==location.origin)return 'verify'
  b.click()
  return 'sent'
}
async function signIn(wc,c,active,fixture){
  const run=(fn,step)=>wc.executeJavaScriptInIsolatedWorld(1150,[{code:'('+fn.toString()+')('+JSON.stringify(step)+')'}])
  const allowed=()=>!wc.isDestroyed()&&active()&&(fixture?wc.getURL()===fixture:sites.has(new URL(wc.getURL()).origin))
  try{
    let firstOrigin
    for(const step of ['login','password']){
      let ready=false
      for(let n=0;n<40;n++){
        await wait(300)
        if(!active()||wc.isDestroyed())return 'cancel'
        if(wc.isLoadingMainFrame())continue
        if(!allowed())return 'manual'
        const state=await run(field,step)
        if(state==='signed')return 'signed'
        if(state==='verify')return 'manual'
        if(state==='ready'){ready=true;break}
      }
      if(!ready||!allowed())return 'manual'
      const origin=new URL(wc.getURL()).origin
      if(firstOrigin&&firstOrigin!==origin)return 'manual'
      firstOrigin=origin
      if(!await wc.executeJavaScriptInIsolatedWorld(1150,[{code:'document.activeElement===window.loginField && !!window.loginForm?.isConnected'}])||!allowed())return 'manual'
      await wc.insertText(c[step])
      await wait(180)
      if(!allowed())return 'manual'
      const state=await run(submit,step)
      if(state==='verify')return 'manual'
    }
    return 'submitted'
  }catch{return 'manual'}
  finally{c.login='';c.password=''}
}
module.exports={signIn}
