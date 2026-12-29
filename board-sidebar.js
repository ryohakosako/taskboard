/* Sidebar entries refer to task IDs; older board references remain compatible. */
const BoardSidebar = (() => {
    const defaults=[['進行中','#68b9ff'],['着手予定','#ad9ee8'],['保留','#d6ad62'],['完成','#78c89b']];
    const color=value=>/^#[0-9a-f]{6}$/i.test(value)?value:'#8996a5';
    const group=(data,id)=>data.boardGroups.find(g=>g.id===id);
    const column=(data,id)=>data.columns.find(c=>c.id===id);
    const task=(data,id)=>data.children.find(t=>String(t.id)===String(id));
    const entryKey=(kind,id)=>kind+':'+String(id);
    function entries(data,g){
        const byKey=new Map([...g.boardIds.map(id=>({kind:'board',id,source:column(data,id)})),...g.taskIds.map(id=>({kind:'task',id,source:task(data,id)}))].filter(e=>e.source).map(e=>[entryKey(e.kind,e.id),e]));
        return g.entryOrder.map(key=>byKey.get(key)).filter(Boolean);
    }
    function normalize(data) {
        data.sidebar=data.sidebar&&typeof data.sidebar==='object'&&!Array.isArray(data.sidebar)?data.sidebar:{};
        CompactTasks.normalize(data.sidebar);
        const legacy=data.sidebar.registrationVersion!==2;
        if(!Array.isArray(data.boardGroups))data.boardGroups=defaults.map(([name,tint],i)=>({id:'board-group-'+i,name,color:tint,collapsed:false,boardIds:[]}));
        if(typeof data.sidebar.open!=='boolean')data.sidebar.open=true;
        const used=new Set();
        data.boardGroups=data.boardGroups.filter(g=>g&&typeof g==='object'&&!Array.isArray(g)).map(g=>{
            if(typeof g.id!=='string'||used.has(g.id))g.id='board-group-'+crypto.randomUUID();used.add(g.id);
            g.name=String(g.name??'グループ').trim()||'グループ';g.color=color(g.color);g.collapsed=g.collapsed===true;
            g.boardIds=Array.isArray(g.boardIds)?g.boardIds:[];g.taskIds=Array.isArray(g.taskIds)?g.taskIds:[];g.entryOrder=Array.isArray(g.entryOrder)?g.entryOrder:[];return g;
        });
        if(legacy){
            // Retire only the old, unchanged system fallback. User-created or
            // customized groups and their references remain intact.
            const oldFallback=data.sidebar.unclassifiedGroupId;
            data.boardGroups=data.boardGroups.filter(g=>!(g.id===oldFallback&&g.name==='未分類'&&g.color==='#8996a5'));
            const blocked=new Set(data.columns.filter(c=>c.sidebarRegistered===false).map(c=>c.id));
            const assigned=new Map(data.columns.filter(c=>c.sidebarRegistered!==false&&group(data,c.groupId)).map(c=>[c.id,c.groupId]));
            for(const g of data.boardGroups){
                g.boardIds=g.boardIds.filter(id=>!blocked.has(id)&&(!assigned.has(id)||assigned.get(id)===g.id));
                for(const [id,target] of assigned)if(target===g.id&&!g.boardIds.includes(id))g.boardIds.push(id);
            }
            data.sidebar.filter={kind:'all'};data.sidebar.filterEnabled=false;
        }
        // Membership belongs to sidebar references, never to the main columns.
        for(const c of data.columns){delete c.groupId;delete c.sidebarRegistered;}
        delete data.sidebar.unclassifiedGroupId;data.sidebar.registrationVersion=2;
        // Retain the legacy key for old JSON/history, but never apply filtering.
        data.sidebar.filterEnabled=false;
        const ids=new Set(data.columns.map(c=>c.id)),seen=new Set();
        for(const g of data.boardGroups)g.boardIds=g.boardIds.filter(id=>{if(!ids.has(id)||seen.has(id))return false;seen.add(id);return true;});
        const taskIds=new Map(data.children.map(t=>[String(t.id),t.id])),seenTasks=new Set();
        for(const g of data.boardGroups){
            g.taskIds=g.taskIds.map(id=>taskIds.get(String(id))).filter(id=>{if(id==null||seenTasks.has(String(id)))return false;seenTasks.add(String(id));return true;});
            const allowed=new Set([...g.boardIds.map(id=>entryKey('board',id)),...g.taskIds.map(id=>entryKey('task',id))]);const usedOrder=new Set();
            g.entryOrder=g.entryOrder.filter(key=>{if(!allowed.has(key)||usedOrder.has(key))return false;usedOrder.add(key);return true;});
            for(const key of allowed)if(!usedOrder.has(key))g.entryOrder.push(key);
        }
        data.sidebar.taskReferenceVersion=1;
        const filter=data.sidebar.filter;
        if(!filter||!['all','group','board'].includes(filter.kind)||(filter.kind==='group'&&!group(data,filter.id))||(filter.kind==='board'&&!column(data,filter.id))){data.sidebar.filter={kind:'all'};data.sidebar.filterEnabled=false;}
    }
    function membership(data,id,kind='board'){return data.boardGroups.find(g=>(kind==='task'?g.taskIds:g.boardIds).some(key=>String(key)===String(id)));}
    function registerEntry(data,kind,id,groupId,beforeKey=null){
        const source=kind==='task'?task(data,id):column(data,id),g=group(data,groupId);if(!source||!g)return false;id=source.id;
        const key=entryKey(kind,id),field=kind==='task'?'taskIds':'boardIds';
        for(const item of data.boardGroups){item[field]=item[field].filter(value=>String(value)!==String(id));item.entryOrder=item.entryOrder.filter(value=>value!==key);}
        g[field].push(id);const index=beforeKey==null?-1:g.entryOrder.indexOf(beforeKey);g.entryOrder.splice(index<0?g.entryOrder.length:index,0,key);
        const ordered=entries(data,g);g.boardIds=ordered.filter(e=>e.kind==='board').map(e=>e.id);g.taskIds=ordered.filter(e=>e.kind==='task').map(e=>e.id);return true;
    }
    function register(data,id,groupId,beforeId=null){return registerEntry(data,'board',id,groupId,beforeId==null?null:entryKey('board',beforeId));}
    function registerTask(data,id,groupId,beforeId=null){return registerEntry(data,'task',id,groupId,beforeId==null?null:entryKey('task',beforeId));}
    function unregister(data,id,kind='board'){
        const field=kind==='task'?'taskIds':'boardIds',key=entryKey(kind,id);
        for(const g of data.boardGroups){g[field]=g[field].filter(value=>String(value)!==String(id));g.entryOrder=g.entryOrder.filter(value=>value!==key);}
        if(kind==='board'&&data.sidebar.filter?.kind==='board'&&data.sidebar.filter.id===id){data.sidebar.filter={kind:'all'};data.sidebar.filterEnabled=false;}
    }
    function removeGroup(data,id){const removed=group(data,id);data.boardGroups=data.boardGroups.filter(g=>g.id!==id);if(data.sidebar.filter?.kind==='board'&&removed?.boardIds.includes(data.sidebar.filter.id)){data.sidebar.filter={kind:'all'};data.sidebar.filterEnabled=false;}normalize(data);}
    function visible(data){return data.columns;}
    function progress(data,id,calculate,kind='board'){
        if(kind==='task')return task(data,id)?calculate(task(data,id)):0;
        const children=data.children.filter(t=>t.columnId===id);
        return children.length?Math.round(children.reduce((sum,t)=>sum+calculate(t),0)/children.length):0;
    }
    function prepareNew(data){
        // New main boards are never picked up implicitly, even in a filtered view.
        if(data.sidebar.filterEnabled){data.sidebar.filter={kind:'all'};data.sidebar.filterEnabled=false;}
    }
    let sortables=[],initialized=false,editing=null,pendingFrame=null;
    const esc=value=>escapeHtml(value);
    function layout(data){
        const open=data.sidebar.open;document.body.classList.toggle('sidebarOpen',open);
        document.getElementById('boardSidebar').hidden=!open;
        document.getElementById('toggleBoardSidebar').setAttribute('aria-expanded',String(open));
        document.getElementById('sidebarBackdrop').hidden=!open;
    }
    function refreshBoards(){renderColumns();bindTaskEvents();bindTaskCheckEvents();bindTaskDragEvents();}
    function commit(action,boards=false){if(MemoImages.isBusy())return;action(tasks);saveData();if(boards)refreshBoards();else render(tasks);}
    function choose(kind,id){
        commit(data=>{data.sidebar.filter={kind,...(id?{id}:{})};data.sidebar.filterEnabled=false;});
        if(kind==='board'&&!tasks.sidebar.filterEnabled){
            const section=[...document.querySelectorAll('.boardColumn')].find(n=>n.dataset.columnId===id);
            section?.scrollIntoView({block:'nearest',inline:'center',behavior:'smooth'});
        }
    }
    function edit(kind,id=null){
        if(MemoImages.isBusy())return;
        editing={kind,id};const g=kind==='group'?group(tasks,id):kind==='task'?task(tasks,id):column(tasks,id);
        const dialog=document.getElementById('sidebarEditDialog');
        document.getElementById('sidebarEditTitle').textContent=kind==='group'?(id?'グループを編集':'グループを追加'):kind==='task'?'タスクを編集':'ボードを編集';
        document.getElementById('sidebarEditName').value=g?.name??'';
        document.getElementById('sidebarColorField').hidden=kind!=='group';
        document.getElementById('sidebarEditColor').value=color(g?.color??'#68b9ff');
        document.getElementById('sidebarAssignmentField').hidden=kind==='group';
        document.getElementById('sidebarEditGroup').innerHTML='<option value="">登録しない</option>'+tasks.boardGroups.map(g=>'<option value="'+esc(g.id)+'">'+esc(g.name)+'</option>').join('');
        document.getElementById('sidebarEditGroup').value=kind!=='group'?membership(tasks,id,kind)?.id??'':'';
        const remove=document.getElementById('sidebarEditRemove');remove.hidden=!id;remove.textContent=kind==='group'?'グループを削除':'サイドバーから登録解除';
        document.getElementById('sidebarEditHint').textContent=kind==='group'?'グループを削除しても本体は残ります。':'名前の変更は本ボードにも反映されます。登録解除してもタスクやボード本体は残ります。';
        dialog.showModal();document.getElementById('sidebarEditName').focus();
    }
    function init(){if(initialized)return;initialized=true;
        document.addEventListener('pointermove',event=>{
            if(!document.body.classList.contains('sidebarBoardDragging'))return;
            const hit=document.elementFromPoint(event.clientX,event.clientY)?.closest('#sidebarGroups .sidebarGroup');
            document.querySelectorAll('.sidebarGroup').forEach(g=>g.classList.toggle('sidebarDropGroup',g===hit));
        });
        const toggle=()=>commit(data=>{data.sidebar.open=!data.sidebar.open;},false);
        document.getElementById('toggleBoardSidebar').addEventListener('click',toggle);
        document.getElementById('closeBoardSidebar').addEventListener('click',toggle);
        document.getElementById('sidebarBackdrop').addEventListener('click',toggle);
        document.getElementById('sidebarAddGroup').addEventListener('click',()=>edit('group'));
        const dialog=document.getElementById('sidebarEditDialog');
        document.getElementById('sidebarEditCancel').addEventListener('click',()=>dialog.close());
        document.getElementById('sidebarEditForm').addEventListener('submit',event=>{
            event.preventDefault();const name=document.getElementById('sidebarEditName').value.trim();if(!name)return;
            const {kind,id}=editing,tint=document.getElementById('sidebarEditColor').value,groupId=document.getElementById('sidebarEditGroup').value;
            dialog.close();commit(data=>{if(kind==='group'){if(id){const g=group(data,id);if(g){g.name=name;g.color=color(tint);}}else data.boardGroups.push({id:'board-group-'+crypto.randomUUID(),name,color:color(tint),collapsed:false,boardIds:[]});}
                else{const c=kind==='task'?task(data,id):column(data,id);if(c){c.name=name;if(groupId){if(membership(data,id,kind)?.id!==groupId)registerEntry(data,kind,id,groupId);}else unregister(data,id,kind);}}},kind!=='group');
        });
        document.getElementById('sidebarEditRemove').addEventListener('click',()=>{
            const {kind,id}=editing;dialog.close();
            if(kind==='group')confirmDeletion(()=>commit(data=>removeGroup(data,id)));
            else commit(data=>unregister(data,id,kind));
        });
        window.addEventListener('keydown',event=>{if(event.key==='Escape'&&!event.defaultPrevented&&!document.querySelector('dialog[open]')&&window.matchMedia('(max-width: 720px)').matches&&tasks.sidebar.open&&document.getElementById('taskModal').classList.contains('hidden')){event.preventDefault();toggle();}});
    }
    function refreshProgress(data,calculate){
        const root=document.getElementById('sidebarGroups');if(!root||(data!==tasks&&SharedStore.hasPending()))return;
        root.querySelectorAll('.sidebarBoard[data-item-kind="board"]').forEach(row=>{
            const id=row.dataset.itemId||row.dataset.boardId,value=progress(data,id,calculate,'board');
            row.querySelector('.sidebarProgressValue').textContent=value+'%';
            const bar=row.querySelector('progress');bar.value=value;bar.setAttribute('aria-label',row.querySelector('.sidebarBoardName').textContent+'の進捗 '+value+'%');
        });
        CompactTasks.refresh(root,data,'sidebar');
    }
    function hitGroup(evt){
        const event=evt.originalEvent,point=event?.changedTouches?.[0]||event;
        return point&&Number.isFinite(point.clientX)?document.elementFromPoint(point.clientX,point.clientY)?.closest('#sidebarGroups .sidebarGroup'):null;
    }
    function scheduleRegistration(evt){
        const kind=evt.item.dataset.itemKind||'board',id=evt.item.dataset.itemId||evt.item.dataset.boardId,hit=hitGroup(evt);
        const target=hit?.dataset.groupId||evt.to.dataset.groupId;if(!target)return false;
        const next=evt.item.nextElementSibling?.closest('.sidebarBoard');const beforeKey=evt.to.dataset.groupId===target&&next?entryKey(next.dataset.itemKind||'board',next.dataset.itemId||next.dataset.boardId):null;
        clearTaskDrop();if(pendingFrame)cancelAnimationFrame(pendingFrame);
        pendingFrame=requestAnimationFrame(()=>{pendingFrame=null;commit(data=>registerEntry(data,kind,id,target,beforeKey));});return true;
    }
    function taskDropTarget(point){
        if(!tasks.sidebar.open)return null;
        const section=document.elementFromPoint(point.x,point.y)?.closest('#sidebarGroups .sidebarGroup');if(!section)return null;
        const g=group(tasks,section.dataset.groupId);if(!g)return null;
        const rows=[...section.querySelectorAll('.sidebarBoard:not([hidden])')];
        const next=rows.find(row=>{const r=row.getBoundingClientRect();return point.y<r.top+r.height/2;});
        const rect=section.querySelector('.sidebarBoardList').getBoundingClientRect();
        const y=next?next.getBoundingClientRect().top:rows.length?rows.at(-1).getBoundingClientRect().bottom:rect.top+5;
        return {sidebarGroupId:g.id,beforeKey:next?entryKey(next.dataset.itemKind,next.dataset.itemId):null,left:rect.left+4,width:rect.width-8,y};
    }
    function clearTaskDrop(){document.body.classList.remove('sidebarBoardDragging');document.querySelectorAll('.sidebarDropHover,.sidebarDropGroup').forEach(n=>n.classList.remove('sidebarDropHover','sidebarDropGroup'));}
    function registerDraggedTask(id,target){commit(data=>registerEntry(data,'task',id,target.sidebarGroupId,target.beforeKey));}
    function render(data){
        init();sortables.forEach(s=>s.destroy());sortables=[];layout(data);
        const filter=data.sidebar.filter;
        const root=document.getElementById('sidebarGroups');CompactTasks.dispose(root);
        root.innerHTML=data.boardGroups.map(g=>'<section class="sidebarGroup" data-group-id="'+esc(g.id)+'" style="--group-color:'+g.color+'">'+
            '<header class="sidebarGroupHeader"><button class="sidebarGroupCollapse" type="button" aria-label="'+esc(g.name)+(g.collapsed?'を展開':'を折りたたむ')+'" aria-expanded="'+!g.collapsed+'">'+(g.collapsed?'▸':'▾')+'</button>'+ 
            '<button class="sidebarGroupName" type="button" aria-pressed="'+(filter.kind==='group'&&filter.id===g.id)+'"><i aria-hidden="true"></i><span class="sidebarGroupLabel">'+esc(g.name)+'</span></button><span class="sidebarGroupCount" aria-label="登録項目数">'+(g.boardIds.length+g.taskIds.length)+'</span><button class="sidebarGroupEdit" type="button" aria-label="'+esc(g.name)+'の設定">⋯</button></header>'+
            '<div class="sidebarBoardList'+(g.collapsed?' isCollapsed':'')+'" data-group-id="'+esc(g.id)+'">'+entries(data,g).map(e=>{const c=e.source,id=e.id,kind=e.kind;return kind==='task'?'<div class="sidebarBoard sidebarTask" data-item-kind="task" data-item-id="'+esc(id)+'" data-task-id="'+esc(id)+'"'+(g.collapsed?' hidden':'')+'></div>':'<div class="sidebarBoard'+(kind==='task'?' sidebarTask':'')+'" data-item-kind="'+kind+'" data-item-id="'+esc(id)+'" '+(kind==='task'?'data-task-id':'data-board-id')+'="'+esc(id)+'"'+(g.collapsed?' hidden':'')+'><button class="sidebarBoardName" type="button" aria-label="'+esc(c.name)+(kind==='task'?'を開く':'を表示')+'">'+(kind==='board'?'<small class="sidebarEntryKind">ボード</small>':'')+esc(c.name)+'</button><button class="sidebarBoardEdit" type="button" aria-label="'+esc(c.name)+'の設定">⋯</button><div class="sidebarProgress"><progress max="100" value="0"></progress><span class="sidebarProgressValue">0%</span></div></div>';}).join('')+
            '<span class="sidebarDropHint">ここにタスクを登録</span></div></section>').join('');
        root.querySelectorAll('.sidebarGroup').forEach(section=>{
            const id=section.dataset.groupId;
            section.querySelector('.sidebarGroupName').addEventListener('click',()=>choose('group',id));
            section.querySelector('.sidebarGroupCollapse').addEventListener('click',()=>commit(data=>{const g=group(data,id);g.collapsed=!g.collapsed;},false));
            section.querySelector('.sidebarGroupEdit').addEventListener('click',()=>edit('group',id));
        });
        root.querySelectorAll('.sidebarBoard').forEach(row=>{
            if(row.dataset.itemKind==='task'){
                const item=task(data,row.dataset.itemId);
                row.append(CompactTasks.create(item,'sidebar',event=>DetachedBoard.menu(event,[
                    ['詳細を開く',()=>CompactTasks.openDetail(item.id)],
                    ['別ウィンドウで表示',()=>DetachedBoard.open('task',item.id)],
                    ['登録先を変更',()=>edit('task',item.id)],
                    ['サイドバーから登録解除',()=>commit(data=>unregister(data,item.id,'task'))]
                ])));
            }else{
                row.addEventListener('contextmenu',event=>DetachedBoard.context(event,'board',row.dataset.itemId));
                row.querySelector('.sidebarBoardName').addEventListener('click',()=>choose('board',row.dataset.boardId));
                row.querySelector('.sidebarBoardEdit').addEventListener('click',()=>edit('board',row.dataset.itemId));
            }
        });
        const dragging=()=>document.body.classList.add('sidebarBoardDragging');
        const stop=()=>{document.body.classList.remove('sidebarBoardDragging');document.querySelectorAll('.sidebarDropHover,.sidebarDropGroup').forEach(n=>n.classList.remove('sidebarDropHover','sidebarDropGroup'));};

        sortables.push(new Sortable(root,{group:{name:'sidebar-groups',pull:false,put:false},direction:'vertical',animation:180,easing:'cubic-bezier(0.2, 0, 0, 1)',forceFallback:true,fallbackOnBody:true,fallbackTolerance:5,draggable:'.sidebarGroup',handle:'.sidebarGroupHeader',filter:'.sidebarGroupCollapse, .sidebarGroupEdit',preventOnFilter:false,delay:120,delayOnTouchOnly:true,touchStartThreshold:5,ghostClass:'sidebarGroupGhost',onEnd(){const ids=[...root.querySelectorAll(':scope > .sidebarGroup')].map(n=>n.dataset.groupId);commit(data=>{const byId=new Map(data.boardGroups.map(g=>[g.id,g]));const ordered=ids.map(id=>byId.get(id)).filter(Boolean);const shown=new Set(ids);data.boardGroups=[...ordered,...data.boardGroups.filter(g=>!shown.has(g.id))];});}}));
        root.querySelectorAll('.sidebarBoardList').forEach(list=>sortables.push(new Sortable(list,{
            group:{name:'sidebar-board-references',pull:true,put:['sidebar-board-references']},direction:'vertical',animation:180,easing:'cubic-bezier(0.2, 0, 0, 1)',draggable:'.sidebarBoard',emptyInsertThreshold:24,
            filter(event){return !!event.target.closest('.compactChecklist, .sidebarBoardEdit, input, textarea, select, a, [contenteditable]');},
            preventOnFilter:false,delay:120,delayOnTouchOnly:true,touchStartThreshold:5,
            forceFallback:true,fallbackOnBody:true,ghostClass:'sidebarBoardGhost',chosenClass:'sidebarBoardChosen',fallbackTolerance:5,
            onStart:dragging,onMove(evt){document.querySelectorAll('.sidebarBoardList').forEach(n=>n.classList.toggle('sidebarDropHover',n===evt.to));},
            onAdd:scheduleRegistration,onEnd(evt){stop();if(evt.from===evt.to)scheduleRegistration(evt);}
        })));
        refreshProgress(data,getProgress);
    }
    return {normalize,register,registerTask,unregister,removeGroup,visible,progress,prepareNew,render,refreshProgress,membership,entries,taskDropTarget,clearTaskDrop,registerDraggedTask};
})();
