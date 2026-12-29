/* One canonical document, durable pending changes, and an exclusive cross-window writer. */
const SharedStore = (() => {
    const KEY='creativeTasks', PENDING='taskboard.pending.', CONFLICT='taskboard.conflict.';
    const writer=crypto.randomUUID(), copy=v=>v===undefined?undefined:JSON.parse(JSON.stringify(v));
    const equal=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
    const own=(v,k)=>v!=null&&Object.prototype.hasOwnProperty.call(v,k);
    const canLock=()=>Boolean(navigator.locks)&&location.protocol!=='file:';
    const keyed=a=>Array.isArray(a)&&a.every(v=>v&&typeof v==='object'&&own(v,'id'));
    let receiver=null, normalizer=null, draining=null, notice=null, channel=null, ready=false,lastTime=0,saveFailure=null,onResolve=null,onReject=null;
    function diff(before,after,path=[]){
        if(equal(before,after))return [];
        if(keyed(before)&&keyed(after)){
            const patches=[],a=new Map(before.map(v=>[String(v.id),v])),b=new Map(after.map(v=>[String(v.id),v]));
            for(const id of new Set([...a.keys(),...b.keys()])){
                const p=path.concat({id});
                if(!a.has(id)||!b.has(id))patches.push({path:p,before:copy(a.get(id)),after:copy(b.get(id)),had:a.has(id),has:b.has(id)});
                else patches.push(...diff(a.get(id),b.get(id),p));
            }
            if(!equal(before.map(v=>String(v.id)),after.map(v=>String(v.id))))patches.push({path:path.concat('$order'),before:before.map(v=>String(v.id)),after:after.map(v=>String(v.id)),had:true,has:true});
            return patches;
        }
        if(before&&after&&!Array.isArray(before)&&!Array.isArray(after)&&typeof before==='object'&&typeof after==='object'){
            return [...new Set([...Object.keys(before),...Object.keys(after)])].flatMap(k=>own(before,k)&&own(after,k)?diff(before[k],after[k],path.concat(k)):[{path:path.concat(k),before:copy(before[k]),after:copy(after[k]),had:own(before,k),has:own(after,k)}]);
        }
        return [{path,before:copy(before),after:copy(after),had:before!==undefined,has:after!==undefined}];
    }
    function locate(data,path){
        let parent=null,key=null,node=data;
        for(const part of path){
            parent=node;
            if(part==='$order')return {parent:node,key:part,value:node?.map(v=>String(v.id)),exists:Array.isArray(node)};
            key=typeof part==='object'?parent?.findIndex?.(v=>String(v.id)===part.id):part;
            if(parent==null)return {missing:true};
            node=own(parent,key)?parent[key]:undefined;
        }
        return {parent,key,value:node,exists:parent!=null&&own(parent,key)};
    }
    function apply(data,patches,force=false){
        const result=copy(data),conflicts=[];
        // Entity creation/deletion precedes order patches; preconditions are checked on the original document.
        for(const patch of patches){
            const found=locate(data,patch.path);
            if(patch.path.at(-1)==='$order'){
                if(found.missing||!found.exists){conflicts.push(patch);continue;}
                const shared=new Set(patch.before.filter(id=>patch.after.includes(id))),current=found.value.filter(id=>shared.has(id)),expected=patch.before.filter(id=>shared.has(id)&&found.value.includes(id)),desired=patch.after.filter(id=>shared.has(id)&&found.value.includes(id));
                if(!force&&!equal(expected,desired)&&!equal(current,expected)&&!equal(current,desired))conflicts.push(patch);
            }else if(found.missing||(!force&&!((found.exists===patch.had&&equal(found.value,patch.before))||(found.exists===patch.has&&equal(found.value,patch.after)))))conflicts.push(patch);
        }
        if(conflicts.length)return {data,conflicts};
        for(const patch of patches){
            const found=locate(result,patch.path);
            if(patch.path.at(-1)==='$order'){
                const byId=new Map(found.parent.map(v=>[String(v.id),v]));
                const shared=new Set(patch.before.filter(id=>patch.after.includes(id)));
                const wanted=patch.after.filter(id=>shared.has(id)&&byId.has(id));let cursor=0;
                const reordered=!equal(patch.before.filter(id=>shared.has(id)),patch.after.filter(id=>shared.has(id)));
                let ordered=reordered?found.parent.map(v=>shared.has(String(v.id))?byId.get(wanted[cursor++]):v).filter(Boolean):[...found.parent];
                const added=new Set(patch.after.filter(id=>!patch.before.includes(id)));
                ordered=ordered.filter(v=>!added.has(String(v.id)));
                for(let index=patch.after.length-1;index>=0;index--){
                    const id=patch.after[index];if(!added.has(id)||!byId.has(id))continue;
                    const next=patch.after.slice(index+1).find(key=>ordered.some(v=>String(v.id)===key));
                    const at=next==null?ordered.length:ordered.findIndex(v=>String(v.id)===next);
                    ordered.splice(at,0,byId.get(id));
                }
                found.parent.splice(0,found.parent.length,...ordered);
            }else if(!patch.path.length){return {data:copy(patch.after),conflicts:[]};}
            else if(Array.isArray(found.parent)&&typeof patch.path.at(-1)==='object'){
                if(found.key>=0){if(patch.has)found.parent[found.key]=copy(patch.after);else found.parent.splice(found.key,1);}
                else if(patch.has)found.parent.push(copy(patch.after));
            }else if(patch.has)Object.defineProperty(found.parent,found.key,{value:copy(patch.after),enumerable:true,writable:true,configurable:true});else delete found.parent[found.key];
        }
        return {data:result,conflicts:[]};
    }
    function keys(prefix){return Object.keys(localStorage).filter(key=>key.startsWith(prefix));}
    function status(message,action){
        if(!notice){notice=document.createElement('button');notice.id='syncNotice';notice.type='button';notice.setAttribute('aria-live','polite');document.body.append(notice);}
        notice.textContent=message;notice.hidden=false;notice.onclick=action||(()=>drain());
    }
    function showConflict(key){
        const raw=localStorage.getItem(key);if(!raw)return;
        if(!canLock()){status('競合の確認にはChromeのローカル版を開いてください');return;}
        const op=JSON.parse(raw),dialog=document.createElement('dialog');dialog.className='syncConflictDialog';
        const title=document.createElement('h3');title.textContent='同じ項目に別のウィンドウから変更がありました';
        const text=document.createElement('p');text.textContent='自分の変更は退避してあります。現在の内容を残すか、自分の変更を適用するか選んでください。';
        const details=document.createElement('pre');const current=JSON.parse(localStorage.getItem(KEY));
        details.textContent=op.patches.map(p=>p.path.map(v=>typeof v==='object'?v.id:v).join('/')+'\n現在の内容: '+JSON.stringify(locate(current,p.path).value)+'\n自分の変更: '+JSON.stringify(p.after)+'\n').join('\n').slice(0,12000);
        const mine=document.createElement('button');mine.textContent='自分の変更を適用';
        const keep=document.createElement('button');keep.textContent='現在の内容を残す';
        const later=document.createElement('button');later.textContent='後で確認';later.onclick=()=>dialog.close();
        keep.onclick=async()=>{await navigator.locks.request('taskboard-data-write',()=>localStorage.removeItem(key));dialog.close();refreshNotice();};
        mine.onclick=async()=>{
            mine.disabled=true;
            try{const resolution=await navigator.locks.request('taskboard-data-write',()=>{
                if(!localStorage.getItem(key))return;
                const latest=JSON.parse(localStorage.getItem(KEY));
                if(op.patches.some(p=>!equal(locate(latest,p.path).value,locate(current,p.path).value)))throw Error('確認中にさらに変更がありました。クリックして内容を再確認してください。');
                const merged=apply(latest,op.patches,true);
                if(merged.conflicts.length)throw Error('元の項目が削除されています。変更内容は退避したままです。');
                normalizer(merged.data);localStorage.setItem(KEY,JSON.stringify(merged.data));localStorage.removeItem(key);return {before:latest,after:merged.data};
            });dialog.close();if(resolution)onResolve?.(resolution.before,resolution.after);await receive();channel?.postMessage('changed');refreshNotice();}
            catch(error){dialog.close();status(error.message,()=>showConflict(key));}
        };
        dialog.append(title,text,details,keep,mine,later);dialog.onclose=()=>dialog.remove();document.body.append(dialog);dialog.showModal();
    }
    function refreshNotice(){
        const conflict=keys(CONFLICT)[0];
        if(conflict)status('変更の競合があります。クリックして確認',()=>showConflict(conflict));
        else if(notice)notice.hidden=true;
    }
    async function receive(){
        const raw=localStorage.getItem(KEY);if(raw&&receiver)receiver(JSON.parse(raw));
    }
    async function drain(){
        if(!ready||draining)return draining;
        if(!canLock()){if(keys(PENDING).length)status('保留データの回復にはChromeのローカル版が必要です');else await receive();return;}
        saveFailure=null;draining=navigator.locks.request('taskboard-data-write',()=>{
            const stored=localStorage.getItem(KEY);let data=JSON.parse(stored||'null');if(data){normalizer(data);if(JSON.stringify(data)!==stored)localStorage.setItem(KEY,JSON.stringify(data));}
            const pending=keys(PENDING).map(key=>({key,...JSON.parse(localStorage.getItem(key))})).sort((a,b)=>a.time-b.time||a.id.localeCompare(b.id));
            for(const op of pending){
                const merged=apply(data,op.patches);
                if(merged.conflicts.length){localStorage.setItem(CONFLICT+op.id,JSON.stringify(op));onReject?.(op.id);localStorage.removeItem(op.key);continue;}
                data=merged.data;normalizer(data);
                localStorage.setItem(KEY,JSON.stringify(data)); // Persist before removing the durable journal entry.
                localStorage.removeItem(op.key);
            }
        }).then(async()=>{await receive();channel?.postMessage('changed');refreshNotice();}).catch(error=>{saveFailure=error;status('保存待ちです。クリックして再試行: '+error.message);}).finally(()=>{draining=null;if(!saveFailure&&keys(PENDING).length)setTimeout(drain,0);});
        return draining;
    }
    function submit(patches){
        if(!patches.length)return;
        const op={id:crypto.randomUUID(),writer,time:(lastTime=Math.max(Date.now(),lastTime+1)),patches};
        // Keep legacy single-window use available; detached windows require Web Locks.
        if(!canLock()){
            try{
                const latest=JSON.parse(localStorage.getItem(KEY));normalizer(latest);
                const merged=apply(latest,patches);if(merged.conflicts.length)throw Error('他の画面で変更されています。再読み込みして変更内容を確認してください。');
                normalizer(merged.data);localStorage.setItem(KEY,JSON.stringify(merged.data));receive();channel?.postMessage('changed');return op.id;
            }catch(error){status('変更を保存できませんでした: '+error.message);throw error;}
        }
        try{localStorage.setItem(PENDING+op.id,JSON.stringify(op));}catch(error){status('変更を保存できませんでした: '+error.message);throw error;} // Synchronous, survives closing the originating window.
        drain();return op.id;
    }
    function start(initial,onReceive,normalize,resolved,rejected){
        receiver=onReceive;normalizer=normalize;onResolve=resolved;onReject=rejected;ready=true;
        if(!localStorage.getItem(KEY))localStorage.setItem(KEY,JSON.stringify(initial));
        if(typeof BroadcastChannel!=='undefined'){channel=new BroadcastChannel('taskboard-data');channel.onmessage=()=>receive();}
        addEventListener('storage',event=>{if(event.key===KEY)receive();else if(event.key?.startsWith(PENDING))drain();else if(event.key?.startsWith(CONFLICT)){if(event.newValue){try{onReject?.(JSON.parse(event.newValue).id);}catch{}}refreshNotice();}});
        addEventListener('focus',()=>{drain();receive();});
        drain();refreshNotice();
    }
    function newId(){const n=crypto.getRandomValues(new Uint32Array(2));return (n[0]&0xfffff)*4294967296+n[1];}
    async function flush(){for(let n=0;n<10;n++){await drain();if(saveFailure)throw saveFailure;if(!keys(PENDING).length)return;}throw Error('保存が完了していません。保存待ちの通知から再試行してください。');}
    async function transact(change){
        await flush();
        const commit=()=>{
            if(keys(PENDING).length)throw Error('他の変更を保存中です。少し待って再試行してください。');
            const before=JSON.parse(localStorage.getItem(KEY)),after=copy(before);
            normalizer(after);const result=change(after);normalizer(after);
            localStorage.setItem(KEY,JSON.stringify(after));
            return {before,data:after,result};
        };
        const committed=canLock()?await navigator.locks.request('taskboard-data-write',commit):commit();
        onResolve?.(committed.before,committed.data);await receive();channel?.postMessage('changed');
        return committed;
    }
    return {start,diff,apply,submit,flush,newId,transact,hasPending:()=>keys(PENDING).length>0};
})();

window.SharedStore=SharedStore;
