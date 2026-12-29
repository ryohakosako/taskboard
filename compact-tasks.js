/* Shared, view-only task cards. Source task/checklist objects remain canonical. */
window.CompactTasks=(()=>{
 const controllers=new Map(),drafts=new Map();let dragging=0,serial=0;
 const taskAt=(data,id)=>data.children.find(task=>String(task.id)===String(id));
 const state=(data,surface)=>surface==='workspace'?data.workspace:data.sidebar;
 const key=(surface,id)=>surface+':'+id;
 function normalize(view){view.checklistCollapsed=Object.fromEntries(Object.entries(view.checklistCollapsed&&typeof view.checklistCollapsed==='object'&&!Array.isArray(view.checklistCollapsed)?view.checklistCollapsed:{}).filter(([id,value])=>id.startsWith('task:')&&typeof value==='boolean'));}
 function openDetail(id){const task=taskAt(tasks,id);if(!task||MemoImages.isBusy())return;if(flushEdits())saveData();selectedTaskId=task.id;editingChecklistId=null;newChecklistParentId=undefined;showChecklistInput=false;renderTree();}
 function dispose(root){for(const [node,controller]of controllers)if(root.contains(node)){controller.destroy();controllers.delete(node);}}
 function findRow(surface,id){return [...document.querySelectorAll('.compactTask')].find(row=>row.dataset.surface===surface&&row.dataset.taskId===String(id));}
 function capture(){
  const active=document.activeElement,row=active?.closest('.compactTask'),sidebar=document.getElementById('boardSidebar');
  return {sidebarTop:sidebar?.scrollTop,focus:row?{surface:row.dataset.surface,id:row.dataset.taskId,checkId:active.dataset.checkId,add:active.classList.contains('compactAddInput'),edit:active.classList.contains('compactCheckEditor'),toggle:active.classList.contains('compactTaskToggle'),start:active.selectionStart,end:active.selectionEnd}:null};
 }
 function restore(saved){
  if(!saved)return;const sidebar=document.getElementById('boardSidebar');if(sidebar&&saved.sidebarTop!=null)sidebar.scrollTop=saved.sidebarTop;
  const focus=saved.focus;if(!focus)return;const row=findRow(focus.surface,focus.id);if(!row)return;
  let target=focus.add?row.querySelector('.compactAddInput'):focus.toggle?row.querySelector('.compactTaskToggle'):null;
  if(focus.checkId)target=[...row.querySelectorAll('[data-check-id]')].find(node=>node.dataset.checkId===focus.checkId&&(focus.edit?node.classList.contains('compactCheckEditor'):node.matches('input[type=checkbox]')));
  target?.focus({preventScroll:true});if(target?.setSelectionRange&&focus.start!=null)target.setSelectionRange(focus.start,focus.end);
 }
 function commit(change,after){if(MemoImages.isBusy())return;change();saveData();renderTree();after?.();}
 function flushEdits(){
  let changed=false;document.querySelectorAll('.compactCheckEditor').forEach(editor=>{
   const row=editor.closest('.compactTask'),item=taskAt(tasks,row.dataset.taskId)?.checklist.find(entry=>String(entry.id)===editor.dataset.checkId);
   if(item&&item.text!==editor.value){item.text=editor.value;changed=true;}
  });return changed;
 }
 function refresh(root,data,surface){
  if(data!==tasks&&SharedStore.hasPending())return;
  root.querySelectorAll('.compactTask').forEach(row=>{
   if(row.dataset.surface!==surface)return;const task=taskAt(data,row.dataset.taskId);if(!task)return;
   const name=row.querySelector('.compactTaskName');name.textContent=task.name;name.title=task.name;
   const value=getProgress(task),bar=row.querySelector('.compactTaskProgress');bar.value=value;bar.setAttribute('aria-label','進捗 '+value+'%');row.querySelector('.compactTaskPercent').textContent=value+'%';
   const expanded=state(data,surface)?.checklistCollapsed?.['task:'+task.id]===false;
   const list=row.querySelector('.compactChecklist'),interacting=list.contains(document.activeElement)||Boolean(list.querySelector('.compactMoving'));
   if(expanded||!interacting)list.hidden=!expanded;
   row.querySelector('.compactTaskToggle').setAttribute('aria-expanded',String(!list.hidden));
   const byId=new Map(task.checklist.map(item=>[String(item.id),item]));
   row.querySelectorAll('.compactCheck input[type=checkbox]').forEach(input=>{const item=byId.get(input.dataset.checkId);if(item){input.checked=!!item.done;input.closest('.compactCheck').classList.toggle('complete',!!item.done);}});
  });
 }
 function startEdit(row,id){
  const current=taskAt(tasks,row.dataset.taskId)?.checklist.find(item=>String(item.id)===String(id));
  const itemRow=[...row.querySelectorAll('.compactCheck')].find(node=>node.dataset.id===String(id));if(!current||!itemRow)return;
  if(itemRow.querySelector('textarea')){itemRow.querySelector('textarea').focus();return;}
  const text=itemRow.querySelector('.compactCheckText'),editor=document.createElement('textarea');editor.className='compactCheckEditor';editor.dataset.checkId=id;editor.value=current.text;editor.setAttribute('aria-label','チェック項目を編集');text.replaceWith(editor);
  let finished=false,cancelled=false;
  const finish=next=>{
   if(finished)return;finished=true;
   const taskId=row.dataset.taskId,surface=row.dataset.surface,currentTask=taskAt(tasks,taskId),item=currentTask?.checklist.find(entry=>String(entry.id)===String(id));
   if(!cancelled&&item&&item.text!==editor.value){const value=editor.value;commit(()=>{item.text=value;},()=>{if(next)focusNext(surface,taskId,id);});}
   else {editor.replaceWith(text);if(next)focusNext(surface,taskId,id);}
  };
  editor.onblur=()=>setTimeout(()=>finish(false),0);editor.addEventListener('compactcommit',()=>finish(false));
  editor.onkeydown=event=>{if(event.isComposing||event.keyCode===229)return;if(event.key==='Enter'&&!event.shiftKey){event.preventDefault();event.stopPropagation();finish(true);}else if(event.key==='Escape'){event.preventDefault();cancelled=true;finish(false);}};
  editor.focus({preventScroll:true});editor.setSelectionRange(editor.value.length,editor.value.length);
 }
 function focusNext(surface,taskId,id){const row=findRow(surface,taskId),task=taskAt(tasks,taskId);if(!row||!task)return;const index=task.checklist.findIndex(item=>String(item.id)===String(id)),next=task.checklist[index+1];if(next)startEdit(row,next.id);else row.querySelector('.compactAddInput').focus({preventScroll:true});}
 // Reorder siblings and their branches without changing existing checklist parent IDs.
 function reorderChecklist(task,id,domIds){
  const moved=task.checklist.find(item=>String(item.id)===String(id));if(!moved)return;
  const siblings=task.checklist.filter(item=>Hierarchy.same(item.parentId,moved.parentId)||(item.parentId==null&&moved.parentId==null));
  const rank=new Map(domIds.map((value,index)=>[String(value),index]));siblings.sort((a,b)=>(rank.get(String(a.id))??Infinity)-(rank.get(String(b.id))??Infinity));
  const siblingIds=new Set(siblings.map(item=>String(item.id)));let index=0;
  const reordered=task.checklist.map(item=>siblingIds.has(String(item.id))?siblings[index++]:item);
  task.checklist.splice(0,task.checklist.length,...Hierarchy.normalize(reordered));
 }
 function create(task,surface,context){
  const row=document.createElement('article');row.className='compactTask'+(surface==='workspace'?' workspaceTask':'');row.dataset.surface=surface;row.dataset.taskId=task.id;row.dataset.id=task.id;
  const summary=document.createElement('div');summary.className='compactTaskSummary';const toggle=document.createElement('button');toggle.type='button';toggle.className='compactTaskToggle workspaceTaskToggle';toggle.title='クリックでチェックリストを開閉';
  const name=document.createElement('span');name.className='compactTaskName workspaceTaskName';name.textContent=task.name;name.title=task.name;const bar=document.createElement('progress');bar.className='compactTaskProgress';bar.max=100;const percent=document.createElement('span');percent.className='compactTaskPercent workspacePercent';toggle.append(name,bar,percent);summary.append(toggle);
  const list=document.createElement('div');list.className='compactChecklist workspaceChecklist';list.id='compact-checklist-'+(++serial);toggle.setAttribute('aria-controls',list.id);
  toggle.onclick=()=>{toggle.focus({preventScroll:true});const view=state(tasks,surface),id='task:'+task.id;view.checklistCollapsed[id]=view.checklistCollapsed[id]!==false?false:true;saveData();};
  summary.oncontextmenu=event=>context(event);
  const entries=document.createElement('div');entries.className='compactCheckRows';
  for(const item of task.checklist){
   const itemRow=document.createElement('div');itemRow.className='compactCheck'+(item.done?' complete':'');itemRow.dataset.id=item.id;
   const check=document.createElement('input');check.type='checkbox';check.dataset.checkId=item.id;check.checked=!!item.done;check.setAttribute('aria-label',item.text||'チェック項目');
   check.onchange=()=>{const current=taskAt(tasks,task.id)?.checklist.find(entry=>String(entry.id)===String(item.id));if(current){const done=check.checked;commit(()=>{current.done=done;});}};
   const text=document.createElement('span');text.className='compactCheckText';text.innerHTML=linkifyText(item.text)||'（空の項目）';text.tabIndex=0;text.setAttribute('role','button');text.setAttribute('aria-label',item.text+'を編集');text.onclick=event=>{if(!event.target.closest('a')){event.stopPropagation();startEdit(row,item.id);}};text.onkeydown=event=>{if(event.key==='Enter'&&!event.isComposing){event.preventDefault();startEdit(row,item.id);}};
   const remove=document.createElement('button');remove.type='button';remove.className='compactCheckRemove';remove.textContent='×';remove.setAttribute('aria-label','チェック項目を削除');remove.onclick=()=>commit(()=>{const current=taskAt(tasks,task.id);if(current)Hierarchy.remove(current.checklist,item.id,true);});
   itemRow.append(check,text,remove);entries.append(itemRow);
  }
  const form=document.createElement('form');form.className='compactCheckAdd';const input=document.createElement('input');input.className='compactAddInput';input.placeholder='項目を追加';input.setAttribute('aria-label','チェック項目を追加');input.autocomplete='off';const draftKey=key(surface,task.id)+':add';input.value=drafts.get(draftKey)||'';input.oninput=()=>drafts.set(draftKey,input.value);
  input.onkeydown=event=>{if(event.key==='Enter'&&(event.isComposing||event.keyCode===229))event.preventDefault();};
  form.onsubmit=event=>{event.preventDefault();if(!input.value.trim())return;const value=input.value.trim();drafts.delete(draftKey);input.value='';commit(()=>{const current=taskAt(tasks,task.id);if(current)current.checklist.push({id:SharedStore.newId(),text:value,done:false,parentId:null});},()=>findRow(surface,task.id)?.querySelector('.compactAddInput').focus({preventScroll:true}));};form.append(input);list.append(entries,form);row.append(summary,list);
  const sortable=new Sortable(entries,{draggable:'.compactCheck',filter:'input,textarea,button,a,[contenteditable]',preventOnFilter:false,animation:180,forceFallback:true,fallbackOnBody:true,fallbackTolerance:6,ghostClass:'compactDropSlot',chosenClass:'compactMoving',onStart:()=>{dragging++;},onMove:event=>{const current=taskAt(tasks,task.id),moved=current?.checklist.find(item=>String(item.id)===event.dragged.dataset.id),target=current?.checklist.find(item=>String(item.id)===event.related?.dataset.id);return !moved||!target||moved.parentId===target.parentId;},onEnd:event=>{dragging=Math.max(0,dragging-1);const ids=[...entries.children].map(node=>node.dataset.id);commit(()=>{const current=taskAt(tasks,task.id);if(current)reorderChecklist(current,event.item.dataset.id,ids);});}});controllers.set(entries,sortable);
  refresh(row.parentNode||{querySelectorAll:()=>[row]},tasks,surface);return row;
 }
 addEventListener('pagehide',()=>document.querySelectorAll('.compactCheckEditor').forEach(editor=>editor.dispatchEvent(new Event('compactcommit'))));
 return {normalize,create,refresh,dispose,capture,restore,flushEdits,openDetail,dragStart:()=>{dragging++;},dragEnd:()=>{dragging=Math.max(0,dragging-1);},isBusy:()=>dragging>0||Boolean(document.querySelector('.sortable-chosen,.sidebarBoardChosen,.compactMoving'))};
})();
