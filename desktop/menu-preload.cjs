'use strict'
const {ipcRenderer}=require('electron')
const icons={
 '以成员身份新建网页':'M3 6Q3 4 5 4H19Q21 4 21 6V18Q21 20 19 20H5Q3 20 3 18ZM3 9H21M12 12V17M9.5 14.5H14.5',
 '打开账号页':'M16 8A4 4 0 1 1 8 8A4 4 0 1 1 16 8M4 20C4 12 20 12 20 20',
 '在内部浏览器中打开链接':'M13 4H20V11M20 4L10 14M9 5H5Q3 5 3 7V19Q3 21 5 21H17Q19 21 19 19V15',
 '复制图片':'M3 5H21V19H3ZM3 16L9 10L15 16L18 13L21 16M16 9h.1',
 '图片另存为…':'M4 4H17L20 7V20H4ZM8 4V10H16V4M8 20V14H16V20',
 '撤销':'M9 4L3 10L9 16M3 10H14Q21 10 21 19',
 '重做':'M15 4L21 10L15 16M21 10H10Q3 10 3 19',
 '剪切':'M10 7A3.5 3.5 0 1 1 3 7A3.5 3.5 0 1 1 10 7M10 17A3.5 3.5 0 1 1 3 17A3.5 3.5 0 1 1 10 17M9 9L21 20M9 15L21 4',
 '复制':'M9 8H20V21H9ZM15 5V3H4V16H6',
 '粘贴':'M8 5H5V21H19V5H16M8 3H16V7H8ZM9 12H15M9 16H13',
 '删除':'M3 6H21M9 6V3H15V6M6 6L7 21H17L18 6M10 10V17M14 10V17',
 '全选':'M4 8V4H8M16 4H20V8M20 16V20H16M8 20H4V16M8 8H16V16H8Z',
 '后退':'M20 12H4L11 5M4 12L11 19','前进':'M4 12H20L13 5M20 12L13 19',
 '刷新':'M20 10A8 8 0 1 0 19 16M20 4V10H14',
 '刷新额度':'M20 10A8 8 0 1 0 19 16M20 4V10H14M12 8V12L15 14',
 '下载':'M12 3V15M7 10L12 15L17 10M4 16V20H20V16',
 '链接':'M10 8L13 5A4.3 4.3 0 0 1 19 11L16 14M8 10L5 13A4.3 4.3 0 0 0 11 19L14 16M9 15L15 9'
}
ipcRenderer.once('show-items',(_,items)=>{
 const root=document.querySelector('main')
 const choose=i=>ipcRenderer.send('select-item',i)
 items.forEach(({type,label,enabled,accelerator},i)=>{
   if(type==='separator')return root.append(document.createElement('hr'))
   const b=document.createElement('button')
   b.disabled=enabled===false;b.setAttribute('role','menuitem')
   const svg=document.createElementNS('http://www.w3.org/2000/svg','svg'),p=document.createElementNS(svg.namespaceURI,'path')
   svg.setAttribute('viewBox','0 0 24 24')
   p.setAttribute('d',icons[label]||icons[label.startsWith('下载')?'下载':'链接'])
   svg.append(p);b.append(svg,label)
   if(accelerator){
     const key=document.createElement('small')
     key.textContent=accelerator.replace('CmdOrCtrl','Ctrl').replace('Left','←').replace('Right','→')
     b.append(key)
   }
   b.onpointermove=()=>{if(document.activeElement!==b)b.focus({preventScroll:true})}
   b.onclick=()=>choose(i);root.append(b)
 })
 const buttons=[...root.querySelectorAll('button:enabled')]
 document.onkeydown=e=>{
   const i=buttons.indexOf(document.activeElement),n=buttons.length
   const next={ArrowUp:i<=0?n-1:i-1,ArrowDown:(i+1)%n,Home:0,End:n-1,Tab:(i+(e.shiftKey?-1:1)+n)%n}[e.key]
   if(next!=null){e.preventDefault();buttons[next]?.focus()}
   if(e.key==='Escape')choose(-1)
   if(e.ctrlKey||e.metaKey||e.altKey){
     const key=(e.altKey?'Alt':'CmdOrCtrl')+'+'+e.key.replace('Arrow','')
     const match=items.findIndex(v=>v.enabled!==false&&v.accelerator?.toLowerCase()===key.toLowerCase())
     if(match>=0){e.preventDefault();choose(match)}
   }
 }
 document.oncontextmenu=e=>e.preventDefault()
 document.onmousedown=e=>{if(!e.target.closest('main'))choose(-1)}
})
