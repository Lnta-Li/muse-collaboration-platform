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
 '刷新额度':'M20 10A8 8 0 1 0 19 16M20 4V10H14',
 '下载':'M12 3V15M7 10L12 15L17 10M4 16V20H20V16',
 '在新标签页打开链接':'M12 5v14M5 12h14',
 '在独立窗口打开链接':'M13 4H20V11M20 4L10 14M9 5H5Q3 5 3 7V19Q3 21 5 21H17Q19 21 19 19V15',
 '新建标签页':'M12 5v14M5 12h14',
 '分离为独立窗口':'M8 4H20V16M4 8H16V20H4Z',
 '分离当前标签为独立窗口':'M8 4H20V16M4 8H16V20H4Z',
 '复制链接':'M10 8L13 5A4.3 4.3 0 0 1 19 11L16 14M8 10L5 13A4.3 4.3 0 0 0 11 19L14 16M9 15L15 9',
 '复制链接地址':'M10 8L13 5A4.3 4.3 0 0 1 19 11L16 14M8 10L5 13A4.3 4.3 0 0 0 11 19L14 16M9 15L15 9',
 '复制图片地址':'M10 8L13 5A4.3 4.3 0 0 1 19 11L16 14M8 10L5 13A4.3 4.3 0 0 0 11 19L14 16M9 15L15 9',
 '重新加载':'M20 10A8 8 0 1 0 19 16M20 4V10H14',
 '开启声音（当前标签）':'M4 9v6h4l5 4V5L8 9H4ZM16 9a4 4 0 0 1 0 6M18.5 6.5a8 8 0 0 1 0 11',
 '网页静音（当前标签）':'M4 9v6h4l5 4V5L8 9H4ZM16 9l6 6M22 9l-6 6',
 '悬浮小窗':'M4 5h16v11H4ZM13 12h5v3h-5Z',
 '恢复窗口':'M8 4H20V16M4 8H16V20H4Z',
 '下载图片':'M12 3V15M7 10L12 15L17 10M4 16V20H20V16',
 '下载链接文件':'M12 3V15M7 10L12 15L17 10M4 16V20H20V16',
 '关闭标签页':'M6 6l12 12M18 6L6 18',
 '关闭其他标签页':'M6 6l12 12M18 6L6 18',
 '关闭右侧标签页':'M6 6l12 12M18 6L6 18',
 '放大':'M11 5a6 6 0 1 0 0 12 6 6 0 0 0 0-12M20 20l-3.8-3.8M11 8v6M8 11h6',
 '缩小':'M11 5a6 6 0 1 0 0 12 6 6 0 0 0 0-12M20 20l-3.8-3.8M8 11h6',
 '在页面中查找':'M11 5a6 6 0 1 0 0 12 6 6 0 0 0 0-12M20 20l-3.8-3.8',
 '收藏此页':'M12 4l2.3 4.8 5.2.7-3.8 3.6.9 5.2L12 15.9l-4.6 2.4.9-5.2L4.5 9.5l5.2-.7Z',
 '取消收藏此页':'M12 4l2.3 4.8 5.2.7-3.8 3.6.9 5.2L12 15.9l-4.6 2.4.9-5.2L4.5 9.5l5.2-.7Z',
 '历史记录':'M4 12a8 8 0 1 1 2.3 5.6M4 12H2.8M12 8v4l3 2',
 '在系统浏览器中打开':'M13 4H20V11M20 4L10 14M9 5H5Q3 5 3 7V19Q3 21 5 21H17Q19 21 19 19V15',
 '下载与保存位置':'M12 3V15M7 10L12 15L17 10M4 16V20H20V16',
 '清除浏览数据…':'M3 6H21M9 6V3H15V6M6 6L7 21H17L18 6M10 10V17M14 10V17',
 '链接':'M10 8L13 5A4.3 4.3 0 0 1 19 11L16 14M8 10L5 13A4.3 4.3 0 0 0 11 19L14 16M9 15L15 9'
}
ipcRenderer.on('show-items',(_,{token,items,theme})=>{
 if(theme==='light'||theme==='dark')document.documentElement.dataset.theme=theme;else delete document.documentElement.dataset.theme
 const root=document.querySelector('main')
 root.replaceChildren()
 const choose=i=>ipcRenderer.send('select-item',i)
 items.forEach(({type,label,enabled,accelerator},i)=>{
   if(type==='separator')return root.append(document.createElement('hr'))
   const b=document.createElement('button')
   b.disabled=enabled===false;b.setAttribute('role','menuitem')
   const svg=document.createElementNS('http://www.w3.org/2000/svg','svg'),p=document.createElementNS(svg.namespaceURI,'path')
   svg.setAttribute('viewBox','0 0 24 24')
   // 图标按标签精确映射;兜底只对语义明确的标签族生效,未知标签用中性圆点,
   // 不再一律画成链条(重新加载/开启声音曾因此被误绘为链接图标)。
   p.setAttribute('d',icons[label]||icons[label.startsWith('下载')?'下载'
     :label.startsWith('恢复缩放')?'在页面中查找'
     :label.includes('声音')||label.includes('静音')?'开启声音（当前标签）'
     :label.includes('链接')?'链接':'M12 12h.1'])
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
 void root.offsetHeight;requestAnimationFrame(()=>requestAnimationFrame(()=>{void root.offsetHeight;ipcRenderer.send('menu-painted',token)}))
})
