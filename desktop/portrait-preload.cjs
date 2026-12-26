'use strict'
// The still layer is frequently replaced before the settings menu is ready.
const {ipcRenderer}=require('electron')
if(process.isMainFrame&&['https://muse.ai','https://www.muse.ai'].includes(location.origin)){
 let found=false
 const scope='[data-hatch-avatar-interaction],[role=img][aria-label*="Muse"],[data-testid=muse-avatar]'
 const send=image=>{
   const canvas=document.createElement('canvas')
   canvas.width=canvas.height=128
   const ctx=canvas.getContext('2d')
   ctx.imageSmoothingQuality='high'
   ctx.drawImage(image,0,0,128,128)
   const png=canvas.toDataURL('image/png')
   if(!found){found=true;ipcRenderer.send('still-portrait',png)}
 }
 const check=e=>{
   const image=e.target
   if(found||image.tagName!=='IMG'||!image.closest(scope)||image.closest('article,[role=log],[data-message-id]'))return
   // The early HTTPS splash is shared across profiles. Only the hydrated Muse layer is personal.
   if(!image.currentSrc.startsWith('blob:'+location.origin+'/'))return
   if(image.naturalWidth<80||Math.abs(image.naturalWidth-image.naturalHeight)>3)return
   const r=image.getBoundingClientRect()
   if(r.width<24||r.width>240||Math.abs(r.width-r.height)>3)return
   try{send(image)}catch{}
 }
 document.addEventListener('load',check,true)
 document.addEventListener('DOMContentLoaded',()=>{
   for(const target of document.images)if(target.complete)check({target})
 },{once:true})
 setTimeout(()=>document.removeEventListener('load',check,true),18000)
}
