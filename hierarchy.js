// Small visual-only motion helpers; stored data and insertion coordinates stay unchanged.
const DragMotion = (() => {
    const reduced = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    function capture(root, selector, key) {
        return new Map([...root.querySelectorAll(selector)].map(node => [key ? node.dataset[key] : node, node.getBoundingClientRect()]));
    }
    function settle(root, selector, key, before, live=false) {
        const gentle = !live && reduced();
        const moves = [...root.querySelectorAll(selector)].map(node => {
            const old = before.get(key ? node.dataset[key] : node), rect = node.getBoundingClientRect();
            return {node, rect, dx: old ? old.left - rect.left : 0, dy: old ? old.top - rect.top : 0};
        });
        for (const {node, rect, dx, dy} of moves) {
            if ((!dx && !dy) || !rect.width || rect.bottom < 0 || rect.top > innerHeight) continue;
            const scale = Math.min(1, (gentle ? 12 : 240) / Math.hypot(dx,dy));
            node.animate([{transform:'translate3d('+(dx*scale)+'px,'+(dy*scale)+'px,0)'},{transform:'none'}], {duration:gentle?90:180,easing:'cubic-bezier(0.2, 0, 0, 1)'});
        }
    }
    function edgeSpeed(position, start, end, margin=56) {
        if (position < start || position > end) return 0;
        const edge = Math.min(margin, (end-start)/3);
        if (position < start+edge) return -14 * Math.pow(1-(position-start)/edge, 2);
        if (position > end-edge) return 14 * Math.pow(1-(end-position)/edge, 2);
        return 0;
    }
    return {capture,settle,edgeSpeed};
})();

/* Shared hierarchy model. Arrays remain compatible with existing task/memo backups. */
const Hierarchy = (() => {
    const same = (a,b) => a != null && b != null && String(a) === String(b);
    const find = (items,id) => items.find(item => same(item.id,id));
    function normalize(items, columns = false) {
        const ids = new Set(); let next = Math.max(0,...items.map(i=>Number(i.id)||0))+1;
        for (const item of items) {
            if (item.id == null || ids.has(String(item.id))) item.id = next++;
            ids.add(String(item.id));
        }
        const map = new Map(items.map(i=>[String(i.id),i]));
        for (const item of items) {
            let parent = map.get(String(item.parentId));
            if (!parent || same(parent.id,item.id) || (columns && parent.columnId !== item.columnId)) item.parentId = null;
            const seen = new Set([String(item.id)]); let current = item;
            while (current.parentId != null) {
                if (seen.has(String(current.parentId))) { item.parentId = null; break; }
                seen.add(String(current.parentId)); current = map.get(String(current.parentId));
                if (!current) { item.parentId = null; break; }
            }
            item.collapsed = item.collapsed === true;
        }
        const children = new Map();
        for (const item of items) {
            const key = item.parentId == null ? null : String(item.parentId);
            if (!children.has(key)) children.set(key,[]); children.get(key).push(item);
        }
        const ordered = [], stack = [...(children.get(null)||[])].reverse();
        while (stack.length) { const item=stack.pop(); ordered.push(item); stack.push(...(children.get(String(item.id))||[]).slice().reverse()); }
        return ordered;
    }
    function descendants(items,id) {
        const found = new Set([String(id)]);
        let changed = true;
        while (changed) { changed=false; for(const i of items) if(i.parentId!=null&&found.has(String(i.parentId))&&!found.has(String(i.id))){found.add(String(i.id));changed=true;} }
        return found;
    }
    function depth(items,item) {
        const map=new Map(items.map(i=>[String(i.id),i]));let n=0,current=item;const seen=new Set();
        while(current?.parentId!=null&&!seen.has(String(current.parentId))){seen.add(String(current.parentId));current=map.get(String(current.parentId));if(current)n++;}
        return n;
    }
    function rows(items) {
        const map=new Map(items.map(i=>[String(i.id),i]));
        return items.filter(item=>{let p=map.get(String(item.parentId));const seen=new Set();while(p&&!seen.has(p.id)){if(p.collapsed)return false;seen.add(p.id);p=map.get(String(p.parentId));}return true;});
    }
    function move(items,id,parentId=null,beforeId=null,columnId) {
        const item=find(items,id);if(!item)return false;
        const branch=descendants(items,id),parent=parentId==null?null:find(items,parentId);
        if(parentId!=null&&(!parent||branch.has(String(parentId))))return false;
        if(beforeId!=null&&branch.has(String(beforeId)))return false;
        const column=columnId??parent?.columnId??item.columnId;
        if(parent&&parent.columnId!==undefined&&parent.columnId!==column)return false;
        const moving=items.filter(i=>branch.has(String(i.id))),remaining=items.filter(i=>!branch.has(String(i.id)));
        let index=beforeId==null?-1:remaining.findIndex(i=>same(i.id,beforeId));
        if(beforeId!=null&&index<0)return false;
        if(index<0){
            if(parent){const family=descendants(remaining,parent.id);index=remaining.reduce((last,i,n)=>family.has(String(i.id))?n+1:last,0);}
            else if(column!==undefined){index=remaining.reduce((last,i,n)=>i.columnId===column?n+1:last,remaining.length);}
            else index=remaining.length;
        }
        const before=JSON.stringify(items);
        item.parentId=parent?.id??null;
        if(column!==undefined)for(const i of moving)i.columnId=column;
        if(parent)parent.collapsed=false;
        remaining.splice(index,0,...moving);items.splice(0,items.length,...normalize(remaining,column!==undefined));
        return JSON.stringify(items)!==before;
    }
    function indent(items,id,out=false) {
        const item=find(items,id);if(!item)return false;
        if(out){const parent=find(items,item.parentId);if(!parent)return false;const family=descendants(items,parent.id);const after=items.findIndex(i=>same(i.id,parent.id));let n=after+1;while(n<items.length&&family.has(String(items[n].id)))n++;return move(items,id,parent.parentId,items[n]?.id??null,item.columnId);}
        const siblings=items.filter(i=>(item.parentId==null?i.parentId==null:same(i.parentId,item.parentId))&&i.columnId===item.columnId);
        const index=siblings.indexOf(item);return index>0?move(items,id,siblings[index-1].id,null,item.columnId):false;
    }
    function remove(items,id,keep=false) {
        const item=find(items,id);if(!item)return;
        if(keep){for(const child of items)if(same(child.parentId,id))child.parentId=item.parentId??null;items.splice(items.indexOf(item),1);}
        else {const branch=descendants(items,id);items.splice(0,items.length,...items.filter(i=>!branch.has(String(i.id))));}
    }
    function parse(text) {
        const lines=text.split(/\r\n|\r|\n/).filter(line=>line.trim());
        const measured=lines.map(line=>{const prefix=line.match(/^[\t \u3000]*/)[0];let width=0;for(const c of prefix)width+=c==='\t'?4:c==='\u3000'?2:1;return {text:line.slice(prefix.length).trim(),width};});
        const widths=[...new Set(lines.map(line=>line.match(/^[\t \u3000]*/)[0].replaceAll('\t','').replaceAll('　','  ').length).filter(Boolean))].sort((a,b)=>a-b);
        const unit=widths.reduce((g,n)=>{while(n){const r=g%n;g=n;n=r;}return g;},4)||4;
        return measured.map((l,i)=>{const prefix=lines[i].match(/^[\t \u3000]*/)[0];const tabs=(prefix.match(/\t/g)||[]).length;return {text:l.text,depth:tabs+Math.floor((l.width-tabs*4)/unit)};});
    }
    return {same,find,normalize,descendants,depth,rows,move,indent,remove,parse};
})();

function hierarchyToggle(items,item) {
    const hasChildren=items.some(i=>Hierarchy.same(i.parentId,item.id));
    return hasChildren?'<button type="button" class="hierarchyToggle" aria-label="'+(item.collapsed?'展開':'折りたたむ')+'" aria-expanded="'+!item.collapsed+'">'+(item.collapsed?'▸':'▾')+'</button>':'<span class="hierarchySpacer" aria-hidden="true"></span>';
}
function hierarchyFocus(kind,id,editing=false,offset=null) {
    const selector=kind==='task'?'.task[data-id="'+id+'"]':'.checkItem[data-id="'+id+'"]';
    const row=(kind==='task'&&window.DetachedBoard?DetachedBoard.findRow(kind,id):null)||document.querySelector(selector);const input=editing?row?.querySelector('textarea'):null;
    const target=input||row;target?.focus({preventScroll:true});
    if(input&&offset!=null)input.setSelectionRange(Math.min(offset,input.value.length),Math.min(offset,input.value.length));
}
let pendingHierarchyEdit=null;
function bindHierarchyRows(container,items,kind) {
    container.querySelectorAll(kind==='task'?'.task':'.checkItem[data-id]').forEach(row=>{
        const item=Hierarchy.find(items,row.dataset.id);if(!item)return;
        row.querySelector('.hierarchyToggle')?.addEventListener('click',event=>{event.stopPropagation();item.collapsed=!item.collapsed;saveData();renderTree();hierarchyFocus(kind,item.id);});
        row.addEventListener('input',()=>{pendingHierarchyEdit=null;});
        row.addEventListener('keydown',event=>{
            if(event.ctrlKey&&event.key.toLowerCase()==='z'&&!event.shiftKey&&!event.altKey&&!event.isComposing&&pendingHierarchyEdit?.id===item.id&&pendingHierarchyEdit.snapshot===savedSnapshot&&event.target.matches('textarea')){
                event.preventDefault();event.stopPropagation();pendingHierarchyEdit=null;restoreHistory(undoHistory,redoHistory);return;
            }
            if(event.key!=='Tab'||event.defaultPrevented||event.isComposing||event.keyCode===229||event.ctrlKey||event.metaKey||event.altKey||event.target.closest('button,a,input,[contenteditable]'))return;
            if(kind==='task'&&window.DetachedBoard&&!DetachedBoard.canIndent(items,item,event.shiftKey,row))return;
            event.preventDefault();event.stopPropagation();
            const input=row.querySelector('textarea'),offset=input?.selectionStart;
            if(input)item.text=input.value.trim();
            const changed=Hierarchy.indent(items,item.id,event.shiftKey);
            if(!changed){if(input)saveData();return;}
            if(input){editingChecklistId=item.id;editingCursorOffset=offset;}
            saveData();if(input)pendingHierarchyEdit={id:item.id,snapshot:savedSnapshot};renderTree();hierarchyFocus(kind,item.id,!!input,offset);
        });
    });
}

// One pointer gesture moves an entire branch. The model is untouched until release.
let hierarchyDragCleanup=null;
function bindHierarchyDrag(container,items,kind) {
    container.onpointerdown=event=>{
        if(event.button!==0||event.isPrimary===false||event.shiftKey||MemoImages.isBusy()||document.querySelector('dialog[open]')||event.target.closest('button,a,input,textarea,.checkMark,.taskCheckMark,[contenteditable]'))return;
        const row=event.target.closest(kind==='task'?'.task':'.checkItem[data-id]');if(!row)return;
        const item=Hierarchy.find(items,row.dataset.id);if(!item)return;
        if(kind==='task'&&window.DetachedBoard&&!DetachedBoard.canDrag(item,row))return;
        const branch=Hierarchy.descendants(items,item.id),startX=event.clientX,startY=event.clientY,originalDepth=Hierarchy.depth(items,item);
        const originLeft=(kind==='task'?row.closest('.columnTasks'):container).getBoundingClientRect().left;
        let active=false,guide=null,ghost=null,projection=null,point=null,raf=null,lastFrame=null,originalRows=[],liveTarget=null,grabX=0,grabY=0;
        const rowSelector=kind==='task'?'.task[data-id]':'.checkItem[data-id]';
        const origin=row.closest('.workspacePanel')||container;
        const sourceRows=()=>originalRows.length?originalRows.map(s=>s.node):[...origin.querySelectorAll(rowSelector)].filter(r=>branch.has(String(r.dataset.id)));
        // Only the DOM previews a new order. Cancel always restores the original nodes.
        function restorePreview(animate=false){
            if(!liveTarget)return;
            const before=animate?DragMotion.capture(container,rowSelector,'id'):null;
            for(const saved of [...originalRows].reverse()){
                saved.parent.insertBefore(saved.node,saved.next?.parentNode===saved.parent?saved.next:null);
                if(saved.depth)saved.node.style.setProperty('--depth',saved.depth);else saved.node.style.removeProperty('--depth');
            }
            liveTarget=null;
            if(before)DragMotion.settle(container,rowSelector,'id',before,true);
        }
        function preview(zone,next,depth){
            if(liveTarget?.zone===zone&&liveTarget.next===next&&liveTarget.depth===depth)return;
            const before=DragMotion.capture(container,rowSelector,'id');
            for(const saved of originalRows){
                zone.insertBefore(saved.node,next);
                const level=Math.max(0,Hierarchy.depth(items,Hierarchy.find(items,saved.node.dataset.id))-originalDepth+depth);
                saved.node.style.setProperty('--depth',kind==='task'&&window.DetachedBoard?DetachedBoard.visualDepth(tasks,level,zone):level);
            }
            liveTarget={zone,next,depth};
            DragMotion.settle(container,rowSelector,'id',before);
        }
        function layoutRect(node){
            const rect=node.getBoundingClientRect(),transform=getComputedStyle(node).transform;
            const shift=transform==='none'?0:new DOMMatrixReadOnly(transform).m42;
            return {top:rect.top-shift,bottom:rect.bottom-shift,height:rect.height};
        }
        const finish=()=>{document.removeEventListener('pointermove',move);document.removeEventListener('pointerup',up);document.removeEventListener('pointercancel',cancel);document.removeEventListener('keydown',escape,true);window.removeEventListener('blur',cancel);if(raf)cancelAnimationFrame(raf);restorePreview();sourceRows().forEach(r=>r.classList.remove('hierarchyLiveSlot'));guide?.remove();ghost?.remove();sourceRows().forEach(r=>r.classList.remove('hierarchyMoving'));document.body.classList.remove('hierarchyDragging');if(kind==='task')BoardSidebar.clearTaskDrop();hierarchyDragCleanup=null;};
        function calculate(){
            if(!point)return;
            if(kind==='task'){
                document.querySelectorAll('.sidebarGroup').forEach(g=>g.classList.remove('sidebarDropGroup'));
                const drop=BoardSidebar.taskDropTarget(point);
                if(drop){restorePreview(true);projection=drop;guide.hidden=false;guide.textContent='タスクを登録';Object.assign(guide.style,{left:drop.left+'px',top:drop.y+'px',width:drop.width+'px'});document.querySelectorAll('.sidebarGroup').forEach(g=>g.classList.toggle('sidebarDropGroup',g.dataset.groupId===drop.sidebarGroupId));return;}
            }
            const zones=kind==='task'?[...container.querySelectorAll('.columnTasks')]:[container];
            const zone=zones.find(z=>{const r=z.getBoundingClientRect();return point.x>=r.left&&point.x<=r.right&&point.y>=r.top&&point.y<=r.bottom;});
            projection=null;if(!zone){restorePreview(true);guide.hidden=true;return;}
            if(zone.closest('.workspacePanel')!==row.closest('.workspacePanel')&&[...zone.querySelectorAll(rowSelector)].some(r=>branch.has(String(r.dataset.id)))){restorePreview(true);guide.hidden=true;return;}
            const columnId=kind==='task'?zone.dataset.columnId:undefined;
            const remaining=items.filter(i=>!branch.has(String(i.id))&&(kind!=='task'||i.columnId===columnId));
            const candidates=[...zone.querySelectorAll(kind==='task'?'.task':'.checkItem[data-id]')].filter(r=>!branch.has(String(r.dataset.id)));
            let next=candidates.find(r=>point.y<layoutRect(r).top+layoutRect(r).height/2);
            const beforeId=next?Hierarchy.find(remaining,next.dataset.id)?.id:null;
            const index=beforeId==null?remaining.length:remaining.findIndex(i=>Hierarchy.same(i.id,beforeId));
            const prevRow=next?candidates[candidates.indexOf(next)-1]:candidates.at(-1);
            const prev=Hierarchy.find(remaining,prevRow?.dataset.id),following=remaining[index];
            const max=prev?Hierarchy.depth(remaining,prev)+1:0,min=following?Hierarchy.depth(remaining,following):0;
            const horizontal=point.x-zone.getBoundingClientRect().left-(startX-originLeft);
            const depth=Math.max(min,Math.min(max,originalDepth+Math.round(horizontal/24)));
            let parent=null;if(depth){for(let n=index-1;n>=0;n--)if(Hierarchy.depth(remaining,remaining[n])===depth-1){parent=remaining[n];break;}}
            if(depth&&!parent){restorePreview(true);guide.hidden=true;return;}
            if(kind==='task'&&window.DetachedBoard&&!DetachedBoard.allowed({parentId:parent?.id??null,beforeId,columnId,depth},tasks,zone)){restorePreview(true);guide.hidden=true;return;}
            preview(zone,next,depth);
            const rect=zone.getBoundingClientRect(),last=candidates.at(-1);
            const y=sourceRows().length?layoutRect(sourceRows()[0]).top-2:next?layoutRect(next).top-2:last?layoutRect(last).bottom+2:rect.top+12;
            projection={parentId:parent?.id??null,beforeId,columnId,depth};
            const visualDepth=kind==='task'&&window.DetachedBoard?DetachedBoard.visualDepth(tasks,depth,zone):depth;
            guide.hidden=false;guide.textContent='階層 '+(visualDepth+1);Object.assign(guide.style,{left:(rect.left+8+visualDepth*24)+'px',top:y+'px',width:Math.max(30,rect.width-16-visualDepth*24)+'px'});
        }
        function tick(now){
            raf=null;if(!active)return;
            const sidebar=kind==='task'&&projection?.sidebarGroupId;
            const scroller=sidebar?document.getElementById('boardSidebar'):kind==='checklist'?container.closest('.modalContent'):document.querySelector('.main');
            const bounds=scroller.getBoundingClientRect(),dt=lastFrame?Math.min(32,now-lastFrame)/16.67:1;lastFrame=now;
            const dy=DragMotion.edgeSpeed(point.y,bounds.top,Math.min(bounds.bottom,innerHeight));
            const dx=kind==='task'&&!sidebar?DragMotion.edgeSpeed(point.x,Math.max(bounds.left,0),Math.min(bounds.right,innerWidth)):0;
            const oldY=scroller.scrollTop,oldX=scroller.scrollLeft;
            if(dy)scroller.scrollTop+=dy*dt;if(dx)scroller.scrollLeft+=dx*dt;
            calculate();
            if(scroller.scrollTop!==oldY||scroller.scrollLeft!==oldX)raf=requestAnimationFrame(tick);else lastFrame=null;
        }
        function move(e){
            if(e.pointerId!==event.pointerId)return;
            if(!active&&Math.hypot(e.clientX-startX,e.clientY-startY)<6)return;
            if(!active){active=true;const startRect=row.getBoundingClientRect();grabX=Math.min(startX-startRect.left,Math.min(520,startRect.width)-12);grabY=startY-startRect.top;originalRows=sourceRows().map(node=>({node,parent:node.parentNode,next:node.nextSibling,depth:node.style.getPropertyValue('--depth')}));document.body.classList.add('hierarchyDragging');if(kind==='task')document.body.classList.add('sidebarBoardDragging');sourceRows().forEach(r=>r.classList.add('hierarchyMoving','hierarchyLiveSlot'));guide=document.createElement('div');guide.className='hierarchyDropGuide';guide.setAttribute('aria-hidden','true');ghost=row.cloneNode(true);ghost.removeAttribute('id');ghost.querySelectorAll('[id]').forEach(n=>n.removeAttribute('id'));ghost.classList.remove('hierarchyLiveSlot');ghost.classList.add('hierarchyDragGhost');ghost.setAttribute('aria-hidden','true');ghost.style.width=Math.min(520,row.getBoundingClientRect().width)+'px';document.body.append(guide,ghost);}
            e.preventDefault();point={x:e.clientX,y:e.clientY};ghost.style.transform='translate3d('+(e.clientX-grabX)+'px,'+(e.clientY-grabY)+'px,0)';calculate();if(!raf)raf=requestAnimationFrame(tick);
        }
        function up(e){if(e.pointerId!==event.pointerId)return;const target=projection;const wasActive=active;const previewBefore=active?DragMotion.capture(container,rowSelector,'id'):null;finish();if(!wasActive)return;const suppress=e=>{if(e.detail>0){e.preventDefault();e.stopImmediatePropagation();}};container.addEventListener('click',suppress,{capture:true,once:true});setTimeout(()=>container.removeEventListener('click',suppress,true),0);if(target?.sidebarGroupId){BoardSidebar.registerDraggedTask(item.id,target);return;}if(target&&Hierarchy.move(items,item.id,target.parentId,target.beforeId,target.columnId)){const selector=kind==='task'?'.task[data-id]':'.checkItem[data-id]';const before=previewBefore||DragMotion.capture(container,selector,'id');saveData();renderTree();DragMotion.settle(kind==='task'?document.getElementById('tree'):document.getElementById('sortableChecklist'),selector,'id',before);hierarchyFocus(kind,item.id);} }
        function cancel(){finish();}
        function escape(e){if(e.key==='Escape'){e.preventDefault();e.stopImmediatePropagation();cancel();}}
        hierarchyDragCleanup?.();hierarchyDragCleanup=cancel;
        document.addEventListener('pointermove',move,{passive:false});document.addEventListener('pointerup',up);document.addEventListener('pointercancel',cancel);document.addEventListener('keydown',escape,true);window.addEventListener('blur',cancel);
    };
    container.ondragstart=event=>{if(event.target.closest('.task,.checkItem'))event.preventDefault();};
}
