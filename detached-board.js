/* A work window stores references, never copies of source boards. */
window.DetachedBoard=(()=>{
 const query=new URLSearchParams(location.search),legacyKind=query.get('detached'),legacyId=query.get('id');
 const active=legacyKind==='workspace'||(['task','board'].includes(legacyKind)&&!!legacyId),kind='workspace',id='workspace';
 let menu=null,quick=null,child=null,lastPanel=null,releaseLease=null,mainChild=null,mainPrimary=false,mainLeaseController=null,releaseMainLease=null;
 const channel=typeof BroadcastChannel!=='undefined'?new BroadcastChannel('taskboard-workspace'):null;
 const source=(data,ref)=>ref?.kind==='task'?data.children.find(t=>String(t.id)===String(ref.sourceId)):data.columns.find(c=>String(c.id)===String(ref?.sourceId));
 const refAt=node=>{const panel=node?.closest?.('.workspacePanel');return panel?tasks.workspace.refs.find(r=>r.id===panel.dataset.refId):null;};
 function normalize(data){
  const w=data.workspace&&typeof data.workspace==='object'?data.workspace:{};
  const seen=new Set();w.version=1;
  w.refs=(Array.isArray(w.refs)?w.refs:[]).filter(r=>r&&['task','board'].includes(r.kind)&&source(data,r)).map(r=>({...r,id:r.kind+':'+r.sourceId})).filter(r=>!seen.has(r.id)&&seen.add(r.id));
  CompactTasks.normalize(w);
  // Membership is a saved selection, not a live query of the source hierarchy.
  // Seed very old backups once; preserve every existing selected ID thereafter.
  const available=new Map(data.children.map(task=>[String(task.id),task.id]));
  const previous=Array.isArray(w.taskOrder)?w.taskOrder:w.refs.flatMap(ref=>workspaceRows(data,ref).map(task=>({id:task.id,hidden:false})));
  const ordered=new Set();w.taskOrder=previous.filter(entry=>entry&&available.has(String(entry.id))&&!ordered.has(String(entry.id))&&ordered.add(String(entry.id))).map(entry=>({id:available.get(String(entry.id)),hidden:entry.hidden===true}));
  const ids=new Set();w.quickTasks=(Array.isArray(w.quickTasks)?w.quickTasks:[]).filter(q=>q&&q.id!=null&&!ids.has(String(q.id))&&ids.add(String(q.id))).map(q=>({...q,text:String(q.text??''),done:!!q.done}));
  // Namespaced IDs keep task and quick-task identities separate, including old numeric IDs.
  const items=new Map([...w.taskOrder.map(entry=>({id:'task:'+entry.id,kind:'task',sourceId:entry.id})),...w.quickTasks.map(entry=>({id:'quick:'+entry.id,kind:'quick',sourceId:entry.id}))].map(entry=>[entry.id,entry]));
  const used=new Set();w.itemOrder=(Array.isArray(w.itemOrder)?w.itemOrder:[]).filter(entry=>entry&&items.has(entry.id)&&!used.has(entry.id)&&used.add(entry.id)).map(entry=>items.get(entry.id));
  for(const [id,entry]of items)if(!used.has(id))w.itemOrder.push(entry);
  data.workspace=w;
 }
 function rows(data,ref){
  if(!active||!ref||ref.kind==='board')return Hierarchy.rows(data.children);
  const selected=source(data,ref);if(!selected)return [];
  const ids=Hierarchy.descendants(data.children,selected.id);
  return Hierarchy.rows(data.children.filter(t=>ids.has(String(t.id))).map(t=>String(t.id)===String(selected.id)?{...t,parentId:null}:t));
 }
 function depth(data,item,ref){const selected=ref?.kind==='task'?source(data,ref):null;return Math.max(0,Hierarchy.depth(data.children,item)-(selected?Hierarchy.depth(data.children,selected):0));}
 function visualDepth(data,value,zone){const ref=refAt(zone),selected=ref?.kind==='task'?source(data,ref):null;return Math.max(0,value-(selected?Hierarchy.depth(data.children,selected):0));}
 function allowed(target,data,zone){const ref=refAt(zone);if(!active||ref?.kind!=='task')return true;const selected=source(data,ref),ids=selected&&Hierarchy.descendants(data.children,selected.id);return !!(ids&&target.columnId===selected.columnId&&target.parentId!=null&&ids.has(String(target.parentId))&&String(target.beforeId)!==String(selected.id));}
 function canDrag(){return !active;}
 function canIndent(){return !active;}
 // Compact rows deliberately ignore model indentation and ancestor collapse flags.
 function workspaceRows(data,ref){
  if(ref.kind==='board')return data.children.filter(task=>String(task.columnId)===String(ref.sourceId));
  const selected=source(data,ref);if(!selected)return [];
  const ids=Hierarchy.descendants(data.children,selected.id);
  return data.children.filter(task=>ids.has(String(task.id)));
 }
 function refreshProgressOnly(data){if(active)CompactTasks.refresh(document.getElementById('tree'),data,'workspace');}
 function refresh(data){refreshProgressOnly(data);}
 function saveRender(){saveData();renderTree();}
 function renderWorkspace(data){
  const tree=document.getElementById('tree');CompactTasks.dispose(tree);tree.replaceChildren();document.title='作業ウィンドウ — Task Board';
  ensureQuickInput();
  const byId=new Map(data.children.map(task=>[String(task.id),task])),quickById=new Map(data.workspace.quickTasks.map(item=>[String(item.id),item]));
  const hidden=new Set(data.workspace.taskOrder.filter(entry=>entry.hidden).map(entry=>'task:'+entry.id));
  for(const entry of data.workspace.itemOrder){
   if(hidden.has(entry.id))continue;let row;
   if(entry.kind==='quick'){const item=quickById.get(String(entry.sourceId));if(!item)continue;row=createQuickRow(item);}
   else {const task=byId.get(String(entry.sourceId));if(!task)continue;
    row=CompactTasks.create(task,'workspace',event=>showMenu(event,[['詳細を開く',()=>CompactTasks.openDetail(task.id)],['表示を解除',()=>{const current=tasks.workspace.taskOrder.find(item=>String(item.id)===String(task.id));if(current){current.hidden=true;saveRender();}}]]));row.classList.add('workspaceItem');
   }
   row.dataset.orderKey=entry.id;tree.append(row);
  }
  refreshProgressOnly(data);
 }
 function bindWorkspace(){
  const tree=document.getElementById('tree');
  boardSortables.push(new Sortable(tree,{draggable:'.workspaceItem',handle:'.compactTaskSummary,.quickTask',filter:'input,textarea,a,.compactChecklist,[contenteditable]',preventOnFilter:false,animation:180,forceFallback:true,fallbackOnBody:true,fallbackTolerance:6,ghostClass:'compactDropSlot',chosenClass:'compactMoving',onStart:CompactTasks.dragStart,onEnd:()=>{
   CompactTasks.dragEnd();const map=new Map(tasks.workspace.itemOrder.map(entry=>[entry.id,entry]));const shown=[...tree.querySelectorAll(':scope > .workspaceItem')].map(row=>map.get(row.dataset.orderKey)).filter(Boolean),visible=new Set(shown.map(entry=>entry.id));let index=0;
   tasks.workspace.itemOrder=tasks.workspace.itemOrder.map(entry=>visible.has(entry.id)?shown[index++]:entry);
   const taskMap=new Map(tasks.workspace.taskOrder.map(entry=>[String(entry.id),entry]));tasks.workspace.taskOrder=tasks.workspace.itemOrder.filter(entry=>entry.kind==='task').map(entry=>taskMap.get(String(entry.sourceId))).filter(Boolean);
   saveData();
  }}));
 }
 function quickItem(id){return tasks.workspace.quickTasks.find(q=>String(q.id)===String(id));}
 function ensureQuickInput(){
  if(quick)return;
  quick=document.createElement('form');quick.id='quickTaskForm';quick.className='workspaceAdd';quick.innerHTML='<input id="quickTaskAdd" placeholder="ちょっとしたタスクを追加" aria-label="ちょっとしたタスクを追加" autocomplete="off"><button aria-label="ちょっとしたタスクを追加する">＋</button>';
  document.getElementById('boardWorkspace').prepend(quick);
  quick.append(navigationButton('openMainPageButton','本ページを開く',openMain));
  const input=quick.querySelector('input');input.onkeydown=event=>{if(event.key==='Enter'&&(event.isComposing||event.keyCode===229))event.preventDefault();};
  quick.onsubmit=event=>{event.preventDefault();const text=input.value.trim();if(!text)return;const id=SharedStore.newId();tasks.workspace.quickTasks.push({id,text,done:false});tasks.workspace.itemOrder.unshift({id:'quick:'+id,kind:'quick',sourceId:id});input.value='';saveData();renderTree();input.focus({preventScroll:true});};
 }
 function createQuickRow(q){const row=document.createElement('div');row.className='quickTask workspaceItem'+(q.done?' complete':'');row.dataset.id=q.id;row.tabIndex=0;const check=document.createElement('input');check.type='checkbox';check.checked=q.done;check.setAttribute('aria-label','完了');check.onchange=()=>{const current=quickItem(q.id);if(current){current.done=check.checked;saveData();row.classList.toggle('complete',check.checked);}};const label=document.createElement('span');label.className='quickText';label.textContent=q.text;label.title=q.text;
   const edit=()=>{if(row.querySelector('textarea'))return;const input=document.createElement('textarea');input.value=quickItem(q.id)?.text||'';input.setAttribute('aria-label','タスクを編集');label.replaceWith(input);let cancel=false;input.onkeydown=e=>{if(e.isComposing||e.keyCode===229)return;if(e.key==='Enter'&&!e.shiftKey){e.preventDefault();input.blur();}if(e.key==='Escape'){cancel=true;input.blur();}};input.onblur=()=>{const current=quickItem(q.id);if(!cancel&&current){current.text=input.value;saveData();}renderTree();};input.focus();};
   label.ondblclick=edit;row.onkeydown=e=>{if(e.target!==row||e.isComposing)return;if(e.key==='Enter'||e.key==='F2'){e.preventDefault();edit();}if(e.key==='Delete'){tasks.workspace.quickTasks=tasks.workspace.quickTasks.filter(t=>t.id!==q.id);saveData();renderTree();}};
   row.oncontextmenu=e=>showMenu(e,[['編集',edit],['本タスクに移行',()=>promote(q.id,'task')],['チェックリストに移行',()=>promote(q.id,'checklist')],['削除',()=>{tasks.workspace.quickTasks=tasks.workspace.quickTasks.filter(t=>t.id!==q.id);saveData();renderTree();}]]);row.append(check,label);return row;
  }
 function promote(quickId,type){
  const original=quickItem(quickId);if(!original)return;const expected={text:original.text,done:original.done};
  const dialog=document.createElement('dialog');dialog.className='workspaceTransfer';const title=document.createElement('h3');title.textContent=type==='task'?'本タスクに移行':'チェックリストに移行';const select=document.createElement('select');select.setAttribute('aria-label','移行先');
  const choices=type==='task'?tasks.columns:tasks.children;for(const value of choices){const option=document.createElement('option');option.value=value.id;option.textContent=type==='task'?value.name:(tasks.columns.find(c=>c.id===value.columnId)?.name||'')+' / '+value.name;select.append(option);}
  const error=document.createElement('p');error.setAttribute('role','status');const cancel=document.createElement('button');cancel.textContent='キャンセル';cancel.onclick=()=>dialog.close();const go=document.createElement('button');go.textContent='移行';go.disabled=!choices.length;
  go.onclick=async()=>{go.disabled=true;cancel.disabled=true;const target=select.value;try{const committed=await SharedStore.transact(data=>{const item=data.workspace.quickTasks.find(q=>String(q.id)===String(quickId));if(!item||item.text!==expected.text||item.done!==expected.done)throw Error('元の項目が変更されています。キャンセルして確認してください。');if(type==='task'){if(!data.columns.some(c=>String(c.id)===target))throw Error('移行先が削除されています。');data.children.push({id:SharedStore.newId(),name:item.text,done:item.done,fromQuickTask:true,columnId:target,parentId:null,description:'',checklist:[],children:[]});}else{const task=data.children.find(t=>String(t.id)===target);if(!task)throw Error('移行先が削除されています。');task.checklist.push({id:SharedStore.newId(),text:item.text,done:item.done,parentId:null});}data.workspace.quickTasks=data.workspace.quickTasks.filter(q=>String(q.id)!==String(quickId));});tasks=committed.data;normalizeColumns(tasks);savedSnapshot=JSON.stringify(tasks);recalculateIds();dialog.close();renderTree();}catch(e){error.textContent='移行できませんでした: '+e.message;}finally{go.disabled=false;cancel.disabled=false;}};
  dialog.append(title,select,error,cancel,go);dialog.oncancel=e=>{if(cancel.disabled)e.preventDefault();};dialog.onclose=()=>dialog.remove();document.body.append(dialog);dialog.showModal();select.focus();
 }
 function closeMenu(){menu?.remove();menu=null;}
 function registerSelection(k,i){
  const ref={id:k+':'+i,kind:k,sourceId:i};if(!source(tasks,ref))return false;
  const before=JSON.stringify(tasks.workspace);normalize(tasks);
  if(!tasks.workspace.refs.some(entry=>entry.id===ref.id))tasks.workspace.refs.push(ref);
  const selected=k==='task'?[source(tasks,ref)]:workspaceRows(tasks,ref);
  for(const task of selected){const current=tasks.workspace.taskOrder.find(entry=>String(entry.id)===String(task.id));if(current)current.hidden=false;else tasks.workspace.taskOrder.push({id:task.id,hidden:false});}
  normalize(tasks);return before!==JSON.stringify(tasks.workspace);
 }
 function showMenu(event,items){event.preventDefault();closeMenu();menu=document.createElement('div');menu.className='boardContextMenu';menu.setAttribute('role','menu');for(const [text,action]of items){const button=document.createElement('button');button.textContent=text;button.setAttribute('role','menuitem');button.onclick=()=>{closeMenu();action();};menu.append(button);}document.body.append(menu);menu.style.left=Math.max(0,Math.min(event.clientX,innerWidth-menu.offsetWidth-6))+'px';menu.style.top=Math.max(0,Math.min(event.clientY,innerHeight-menu.offsetHeight-6))+'px';menu.firstChild.focus();}
 function navigationButton(id,label,action){
  const button=document.createElement('button');button.type='button';button.id=id;button.className='windowNavigationButton';button.title=label;button.setAttribute('aria-label',label);
  button.innerHTML='<svg viewBox="0 0 20 20" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.4" aria-hidden="true"><rect x="2.5" y="3.5" width="15" height="13" rx="1.5"/><path d="M3 7h14M6 5.3h.1M9 5.3h.1"/><path d="M8 13l4-4m-3 0h3v3"/></svg>';
  button.addEventListener('click',()=>action());return button;
 }
 function pageURL(workspace=false){const url=new URL(location.href);url.search=workspace?'?detached=workspace':'';url.hash='';return url;}
 function focusExisting(target,workspace=true){
  try{if(target&&!target.closed){const current=new URL(target.location.href),expected=pageURL();const compact=['workspace','task','board'].includes(current.searchParams.get('detached'));
   if(current.href!=='about:blank'&&(current.origin!==expected.origin||current.pathname!==expected.pathname||compact!==workspace))return false;
   target.focus();return true;
  }}catch{}return false;
 }
 async function openMain(){
  if(!active){window.focus();return;}
  if(focusExisting(mainChild,false))return;
  const create=()=>{
   // Explicitly request normal browser chrome, never the compact popup features.
   mainChild=window.open(pageURL().href,'_blank','popup=no,toolbar=yes,location=yes,menubar=yes,scrollbars=yes,resizable=yes');
   if(!mainChild){alert('本ページを開けませんでした。このサイトのポップアップを許可してください。');return;}
   try{mainChild.opener=null;mainChild.focus();}catch{}
  };
  if(navigator.locks&&location.protocol!=='file:')await navigator.locks.request('taskboard-main-page',{ifAvailable:true},lock=>{if(lock)create();else channel?.postMessage('focus-main');});else create();
 }
 function claimMainPage(){
  if(active||top!==self||!navigator.locks||mainLeaseController)return;
  const controller=new AbortController();mainLeaseController=controller;
  // Additional normal tabs remain usable and take over focus routing when the
  // current primary page closes; they are never automatically closed.
  navigator.locks.request('taskboard-main-page',{signal:controller.signal},()=>{
   mainPrimary=true;return new Promise(resolve=>{releaseMainLease=resolve;});
  }).catch(error=>{if(error.name!=='AbortError')console.warn('本ページの検出を開始できませんでした',error);}).finally(()=>{if(mainLeaseController===controller){mainLeaseController=null;mainPrimary=false;releaseMainLease=null;}});
 }
 async function open(k,i){
  if(!navigator.locks||location.protocol==='file:'){alert('Chromeでローカル版（http://127.0.0.1）を開いて利用してください。');return;}
  if(k!=null){if(!source(tasks,{kind:k,sourceId:i}))return;if(registerSelection(k,i))saveData();}
  if(active){renderTree();window.focus();return;}
  if(focusExisting(child)){channel?.postMessage('focus');return;}
  await navigator.locks.request('taskboard-workspace-window',{ifAvailable:true},lock=>{if(!lock){channel?.postMessage('focus');return;}let g={};try{g=JSON.parse(localStorage.getItem('taskboard.window.workspace'))||{};}catch{}const url=new URL(location.href);url.search='?detached=workspace';child=window.open(url.href,'taskboard-workspace','popup=yes,width='+Math.max(340,g.width||480)+',height='+Math.max(300,g.height||620)+',left='+(g.left??screenX+40)+',top='+(g.top??screenY+40));if(!child)alert('ポップアップがブロックされました。このサイトのポップアップを許可してください。');else try{child.opener=null;child.focus();}catch{}});
 }
 function initialize(){
  if(!active){
   document.querySelector('.boardToolbar')?.append(navigationButton('openWorkspaceButton','別ウィンドウを開く',()=>open()));claimMainPage();
   addEventListener('pagehide',()=>{const controller=mainLeaseController;mainLeaseController=null;mainPrimary=false;controller?.abort();releaseMainLease?.();releaseMainLease=null;});
   addEventListener('pageshow',event=>{if(event.persisted)claimMainPage();});return;
  }
  if(['task','board'].includes(legacyKind)&&legacyId){if(registerSelection(legacyKind,legacyId)){saveData();renderTree();}history.replaceState(null,'',location.pathname+'?detached=workspace');}
  if(top!==self)return;
  navigator.locks?.request('taskboard-workspace-window',{ifAvailable:true},lock=>{if(!lock){channel?.postMessage('focus');window.close();return;}return new Promise(resolve=>{releaseLease=resolve;});});
  let last='';const remember=()=>{const value=JSON.stringify({width:innerWidth,height:innerHeight,left:screenX,top:screenY});if(last!==value){try{localStorage.setItem('taskboard.window.workspace',value);last=value;}catch{}}};addEventListener('resize',remember);addEventListener('pagehide',()=>{remember();releaseLease?.();});setInterval(()=>{if(document.visibilityState==='visible')remember();},1500);
 }
 if(active){document.body.classList.add('detachedBoard','workspaceWindow');try{opener=null;}catch{}}
 if(channel)channel.onmessage=e=>{if((active&&e.data==='focus')||(!active&&mainPrimary&&e.data==='focus-main'))window.focus();};
 document.addEventListener('pointerdown',e=>{if(menu&&!menu.contains(e.target))closeMenu();const panel=e.target.closest('.workspacePanel');if(panel)lastPanel=panel.dataset.refId;});
 document.addEventListener('keydown',e=>{if(e.key==='Escape'&&menu){e.preventDefault();e.stopImmediatePropagation();closeMenu();}},true);addEventListener('blur',closeMenu);
 return {active,kind,id,normalize,rows,depth,visualDepth,canDrag,canIndent,allowed,refresh,refreshProgressOnly,renderWorkspace,bindWorkspace,initialize,open,menu:showMenu,context:(e,k,i)=>showMenu(e,[['別ウィンドウで表示',()=>open(k,i)]]),columns:data=>data.columns,parentId:()=>null,findRow:(kind,id)=>{const panels=[...document.querySelectorAll('.workspacePanel')];return panels.find(p=>p.dataset.refId===lastPanel)?.querySelector('.task[data-id="'+id+'"]');}};
})();

