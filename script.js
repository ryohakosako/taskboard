let tasks = {
    children: [],
};
let activeColumnId = "column-1";
let boardSortables = [];
let nextId = 1;
let nextChecklistId = 1;
let selectedTaskId = null;
let showChecklistInput = false;
let editingChecklistId = null;
let editingOldText = "";
let cancelEditing = false;
let checklistSortable = null;
let editingCursorOffset = null;
let newChecklistParentId;

const undoHistory = [];
const redoHistory = [];
let savedSnapshot = null;

const modalStatePrefix=DetachedBoard.active?'detached:'+DetachedBoard.kind+':'+DetachedBoard.id+':':'';
if(!DetachedBoard.active&&!sessionStorage.getItem('taskboard.uiMigrated')){
    for(const key of ['modalOpen','selectedTaskId'])if(sessionStorage.getItem(key)===null&&localStorage.getItem(key)!==null)sessionStorage.setItem(key,localStorage.getItem(key));
    sessionStorage.setItem('taskboard.uiMigrated','1');
}
let pendingSharedData=null,sharedRepaintTimer=null;
function textEditing(target){return Boolean(target?.closest("input:not([type='checkbox']):not([type='radio']),textarea,select,[contenteditable='true']"))&&!((target.id==='quickTaskAdd'||target.classList.contains('compactAddInput'))&&!target.value);}
function sharedBusy(){
    return MemoImages.isBusy()||CompactTasks.isBusy()||Boolean(hierarchyDragCleanup)||Boolean(document.querySelector('dialog[open]'))||textEditing(document.activeElement);
}
function receiveSharedData(data){
    pendingSharedData=data;clearTimeout(sharedRepaintTimer);
    const paint=()=>{
        if(!pendingSharedData)return;
        if(sharedBusy()||SharedStore.hasPending()){
            if(!hierarchyDragCleanup){BoardSidebar.refreshProgress(pendingSharedData,getProgress);DetachedBoard.refreshProgressOnly(pendingSharedData);}
            sharedRepaintTimer=setTimeout(paint,200);return;
        }
        const latest=pendingSharedData;pendingSharedData=null;normalizeColumns(latest);
        if(JSON.stringify(latest)===savedSnapshot)return;
        tasks=latest;savedSnapshot=JSON.stringify(tasks);recalculateIds();renderTree();
    };
    sharedRepaintTimer=setTimeout(paint,0);
}
function saveData() {
    CompactTasks.flushEdits();
    normalizeColumns(tasks);
    const snapshot=JSON.stringify(tasks),before=JSON.parse(savedSnapshot||snapshot);
    const patches=SharedStore.diff(before,tasks);
    if(patches.length){
        const operationId=SharedStore.submit(patches);
        undoHistory.push({id:operationId,forward:patches,inverse:SharedStore.diff(tasks,before)});redoHistory.length=0;
    }
    savedSnapshot=snapshot;
    BoardSidebar.refreshProgress(tasks,getProgress);DetachedBoard.refresh(tasks);
}
function restoreHistory(from,to){
    if(MemoImages.isBusy()||!from.length)return;
    const entry=from.pop(),patches=from===undoHistory?entry.inverse:entry.forward;
    const restored=SharedStore.apply(tasks,patches);
    try{SharedStore.submit(patches);}catch(error){from.push(entry);throw error;}
    if(restored.conflicts.length){from.push(entry);return;}
    to.push(entry);tasks=restored.data;normalizeColumns(tasks);savedSnapshot=JSON.stringify(tasks);recalculateIds();
    editingChecklistId=null;showChecklistInput=false;renderTree();
}

document.addEventListener("keydown", (event) => {
    if (!event.ctrlKey || event.altKey || event.isComposing ||
        textEditing(event.target) ||
        document.querySelector("dialog[open]")) return;
    const key = event.key.toLowerCase();
    if (key !== "z" && key !== "y") return;
    event.preventDefault();
    if (key === "z") restoreHistory(undoHistory, redoHistory);
    else restoreHistory(redoHistory, undoHistory);
});

let pendingDeletion = null;
let pendingKeepDeletion = null;
let deletionTrigger = null;
function confirmDeletion(action, keepAction = null) {
    pendingDeletion = action; pendingKeepDeletion = keepAction;
    document.getElementById('keepChildrenButton').hidden = !keepAction;
    document.getElementById('deleteConfirmationMessage').textContent = keepAction ? '子項目もまとめて削除しますか？' : '削除しますか？';
    document.getElementById('confirmDeleteButton').textContent = keepAction ? '子項目も削除' : '削除';
    deletionTrigger = document.activeElement;
    document.getElementById("deleteConfirmation").showModal();
    document.getElementById("cancelDeleteButton").focus();
}

function cancelDeletion() {
    pendingDeletion = null; pendingKeepDeletion = null;
    document.getElementById("deleteConfirmation").close();
    if (deletionTrigger?.isConnected) deletionTrigger.focus();
}

document.getElementById("cancelDeleteButton").addEventListener("click", cancelDeletion);
document.getElementById("deleteConfirmation").addEventListener("cancel", (event) => {
    event.preventDefault();
    cancelDeletion();
});
document.getElementById("confirmDeleteButton").addEventListener("click", () => {
    const action = pendingDeletion;
    cancelDeletion();
    action?.();
});

document.getElementById('keepChildrenButton').addEventListener('click', () => {
    const action = pendingKeepDeletion; cancelDeletion(); action?.();
});
// データ処理

function getProgress(task) {
    if(task.fromQuickTask&&task.done)return 100;
    if (!task.checklist || task.checklist.length === 0) {
        return 0;
    }
    const doneCount = task.checklist.filter((item) => item.done).length;
    return Math.round((doneCount / task.checklist.length) * 100);
}

function findTask(task, id) {
    return task.children.find((child) => child.id == id) || null;
}

function saveChecklistEdit(input, selectedTask, shouldRender = true) {
    const id = Number(input.dataset.id);

    const item = selectedTask.checklist.find((c) => c.id === id);

    if (!item) {
        return;
    }

    item.text = input.value.trim();

    saveData();

    editingChecklistId = null;

    if (shouldRender) {
        renderTree();
    }
}

// HTML生成

function getNextChecklist(task, count = 2) {
    return task.checklist.filter((item) => !item.done).slice(0, count);
}

function createTaskList(columnId,ref=null) {
    let html = "";

    for (const task of DetachedBoard.rows(tasks,ref).filter(task => task.columnId === columnId)) {
        const progress = getProgress(task);

        const selectedClass = task.id === selectedTaskId ? "selected" : "";

        const nextItems = getNextChecklist(task);

        const item = nextItems[0];

        const nextHtml =
            item
                ? `
            <span
                class="taskCheckItem"
                data-task-id="${task.id}"
                data-check-id="${item.id}">

                <span class="taskCheckMark">□</span>

                <span class="taskCheckText">
                    ${linkifyText(item.text)}
                </span>

            </span>
        `
                : "";

        html += `
        <div
            class="task ${selectedClass}" tabindex="0"
            data-id="${task.id}" aria-level="${DetachedBoard.depth(tasks,task,ref)+1}"
            style="--progress: ${progress}%; --depth: ${DetachedBoard.depth(tasks,task,ref)}">
            ${hierarchyToggle(tasks.children,task)}

            <span class="taskTitle">
                ${escapeHtml(task.name)}
            </span>

            <span class="taskChecks">
                ${nextHtml}
            </span>

            <span class="taskProgress">
                ${progress}%
            </span>

        </div>
        `;
    }

    return html;
}

function renderTaskDetail(selectedTask) {
    let completed=document.getElementById('promotedCompletion');
    if(!completed){completed=document.createElement('label');completed.id='promotedCompletion';completed.innerHTML='<input type="checkbox"> 完了';document.getElementById('closeModalButton').before(completed);completed.querySelector('input').onchange=e=>{const task=findTask(tasks,selectedTaskId);if(task?.fromQuickTask){task.done=e.target.checked;saveData();renderTree();}};}
    completed.hidden=!selectedTask.fromQuickTask;completed.querySelector('input').checked=!!selectedTask.done;
    const progress = getProgress(selectedTask);

    const totalCount = selectedTask.checklist.length;

    const doneCount = selectedTask.checklist.filter((item) => item.done).length;

    document.getElementById("checklistProgress").textContent = `${progress}%  ${doneCount}/${totalCount}`;

    document.getElementById("taskNameView").innerHTML = `
        <input
            id="taskNameInput"
            value="${escapeHtml(selectedTask.name)}"
        >
        `;

    MemoImages.mount(selectedTask, {
        save: saveData,
        linkify: linkifyText,
        isCurrent: () => findTask(tasks, selectedTask.id) === selectedTask,
        history: key => restoreHistory(key === "z" ? undoHistory : redoHistory, key === "z" ? redoHistory : undoHistory)
    });

    const nameInput = document.getElementById("taskNameInput");

    let editingTaskName = selectedTask.name;

    nameInput.addEventListener("blur", function () {
        if (this.value.trim() === "") {
            this.value = editingTaskName;
            return;
        }

        selectedTask.name = this.value.trim();

        saveData();
    });

    nameInput.addEventListener("keydown", function (event) {
        if (event.key === "Enter") {
            this.blur();
            return;
        }

        if (event.key === "Escape") {
            this.value = editingTaskName;
            this.blur();
        }
    });


}


// 保存値はプレーンテキストのまま、表示時だけ安全なHTTP(S)リンクへ変換する。
function linkifyText(value) {
    let html = "";
    let offset = 0;
    const text = String(value);
    for (const match of text.matchAll(/https?:\/\/[^\s<>"'\u3000、。！？；：（）「」『』]+/g)) {
        let url = match[0].replace(/[.,!?;:、。！？；：]+$/u, "");
        // 文章の閉じ括弧は除外し、URL内で対応している丸括弧などは残す。
        const pairs = [["(", ")"], ["[", "]"], ["{", "}"], ["（", "）"], ["「", "」"], ["『", "』"]];
        let previous;
        do {
            previous = url;
            url = url.replace(/[.,!?;:、。！？；：]+$/u, "");
            for (const [open, close] of pairs) {
                if (url.endsWith(close) && url.split(close).length > url.split(open).length) {
                    url = url.slice(0, -close.length);
                }
            }
        } while (url !== previous);
        html += escapeHtml(text.slice(offset, match.index));
        try {
            const parsed = new URL(url);
            if (!parsed.hostname || !["http:", "https:"].includes(parsed.protocol)) throw new Error("Invalid URL");
            html += '<a class="textLink" href="' + escapeHtml(url) + '" target="_blank" rel="noopener noreferrer">' + escapeHtml(url) + '</a>';
        } catch {
            html += escapeHtml(url);
        }
        offset = match.index + url.length;
    }
    return html + escapeHtml(text.slice(offset));
}

let pendingChecklistPaste = null;
function bindChecklistPaste(input, selectedTask, itemId = null) {
    input.addEventListener("input", () => { pendingChecklistPaste = null; });
    input.addEventListener("keydown", event => {
        // 分割直後の新しい入力欄にはブラウザのUndo履歴がないため、一括操作を戻す。
        if (event.ctrlKey && event.key.toLowerCase() === "z" && !event.shiftKey &&
            !event.altKey && !event.isComposing && pendingChecklistPaste?.id === itemId &&
            pendingChecklistPaste.snapshot === savedSnapshot) {
            event.preventDefault();
            event.stopImmediatePropagation();
            pendingChecklistPaste = null;
            restoreHistory(undoHistory, redoHistory);
        }
    });
    input.addEventListener("paste", event => {
        if (event.isComposing || !event.clipboardData) return;
        const pasted = event.clipboardData.getData("text/plain");
        if (!/[\r\n]/.test(pasted)) return; // 単一行はブラウザ標準の貼り付け。
        event.preventDefault();
        if (!pasted.trim()) return;
        const start = input.selectionStart ?? input.value.length;
        const end = input.selectionEnd ?? start;
        const combined = input.value.slice(0, start) + pasted + input.value.slice(end);
        const lines = Hierarchy.parse(combined);
        if (!lines.length) return;
        const index = itemId === null ? selectedTask.checklist.length : selectedTask.checklist.findIndex(item => item.id === itemId);
        if (index < 0) return;
        const original = itemId === null ? null : selectedTask.checklist[index];
        // 貼り付け前の未確定文字も、Undoの復元先として保持する。
        if (original && original.text !== input.value) {
            original.text = input.value;
            saveData();
        }
        const baseParent = original ? original.parentId??null : newChecklistParentId===undefined ? selectedTask.checklist.at(-1)?.parentId??null : newChecklistParentId;
        const minimum = Math.min(...lines.map(line=>line.depth));
        const stack=[], added=[];
        lines.forEach((line,i)=>{
            const depth=Math.min(line.depth-minimum,i?stack.length:0);
            const parentId=depth?stack[depth-1].id:baseParent;
            const item=original&&i===0?{...original,text:line.text,parentId}:{id:SharedStore.newId(),text:line.text,done:false,parentId};
            if(depth)stack[depth-1].collapsed=false;
            stack.length=depth;stack.push(item);added.push(item);
        });
        for(let parent=Hierarchy.find(selectedTask.checklist,baseParent);parent;parent=Hierarchy.find(selectedTask.checklist,parent.parentId))parent.collapsed=false;
        selectedTask.checklist.splice(index, original ? 1 : 0, ...added);
        editingChecklistId = added[added.length - 1].id;
        editingCursorOffset = added[added.length - 1].text.length;
        showChecklistInput = false;
        saveData(); // 一括貼り付け全体を1つの履歴として保存。
        pendingChecklistPaste = {id: editingChecklistId, snapshot: savedSnapshot};
        renderTree();
    });
}

function createChecklistView(task) {
    let checklistHtml = "";

    checklistHtml += `
    <div id="sortableChecklist">
    `;

    for (let item of Hierarchy.rows(task.checklist)) {
        const mark = item.done ? "☑" : "□";

        if (item.id === editingChecklistId) {
            checklistHtml += `
            <div
            class="checkItem" tabindex="0"
            data-id="${item.id}" aria-level="${Hierarchy.depth(task.checklist,item)+1}"
            style="--depth: ${Hierarchy.depth(task.checklist,item)}">
                ${hierarchyToggle(task.checklist,item)}

                <span
                class="checkMark"
                data-id="${item.id}">
                    ${mark}
                </span>

                <textarea
                    class="editChecklistInput"
                    data-id="${item.id}"
                    rows="1"
                >${escapeHtml(item.text)}</textarea>

                <button
                class="deleteChecklistButton"
                data-id="${item.id}">
                    ×
                </button>

            </div>
            `;
        } else {
            checklistHtml += `
            <div
            class="checkItem" tabindex="0"
            data-id="${item.id}" aria-level="${Hierarchy.depth(task.checklist,item)+1}"
            style="--depth: ${Hierarchy.depth(task.checklist,item)}">
                ${hierarchyToggle(task.checklist,item)}

                <span
                class="checkMark"
                data-id="${item.id}">
                    ${mark}
                </span>

                <span
                class="checkText"
                data-id="${item.id}">
                    ${linkifyText(item.text)}
                </span>

                <button
                class="deleteChecklistButton"
                data-id="${item.id}">
                    ×
                </button>

           </div>
            `;
        }
    }

    checklistHtml += `
    </div>
    `;

    if (showChecklistInput) {
        checklistHtml += `

    <div class="checkItem addChecklistItem" style="--depth: ${(() => {const parent=Hierarchy.find(task.checklist,newChecklistParentId===undefined?task.checklist.at(-1)?.parentId:newChecklistParentId);return parent?Hierarchy.depth(task.checklist,parent)+1:0;})()}">

        <input
            id="newChecklistText">

        <button
            id="cancelChecklistButton"
            type="button">
            ×
        </button>

    </div>

    `;
    }

    if (!showChecklistInput) {
        checklistHtml += `

        <button id="addChecklistButton">
            ＋
        </button>

    `;
    }

    return checklistHtml;
}

//イベント

function bindTaskEvents() {
    const taskElements = document.querySelectorAll(".task");

    taskElements.forEach((element) => {
        element.addEventListener("click", function (event) {
            if (event.target.closest("a,button,input")) return;
            if(selectedTaskId!==Number(this.dataset.id))newChecklistParentId=undefined;
            selectedTaskId = Number(this.dataset.id);

            renderTree();
        });
    });
}

function bindTaskCheckEvents() {

    const checkMarks =
        document.querySelectorAll(".taskCheckMark");

    checkMarks.forEach(mark => {

        mark.addEventListener("click", function (event) {

            event.stopPropagation();

            const checkItem =
                this.closest(".taskCheckItem");

            const taskId =
                Number(checkItem.dataset.taskId);

            const checkId =
                Number(checkItem.dataset.checkId);

            const task =
                findTask(tasks, taskId);

            if (!task) {
                return;
            }

            const item =
                task.checklist.find(
                    c => c.id === checkId
                );

            if (!item) {
                return;
            }

            item.done = true;

            saveData();
            renderTree();

        });

    });

}

function bindCheckMarkEvents(selectedTask) {
    // チェックON/OFF
    const checkMarks = document.querySelectorAll(".checkMark");
    checkMarks.forEach((element) => {
        element.addEventListener("click", function (event) {
            event.stopPropagation();
            const id = Number(this.dataset.id);
            const item = selectedTask.checklist.find((c) => c.id === id);
            if (item) {
                item.done = !item.done;
            }
            saveData();
            renderTree();
        });
    });
}

function bindChecklistDragEvents(selectedTask) {
    const list=document.getElementById('sortableChecklist');if(!list)return;
    if(checklistSortable){checklistSortable.destroy();checklistSortable=null;}
    bindHierarchyRows(list,selectedTask.checklist,'checklist');
    bindHierarchyDrag(list,selectedTask.checklist,'checklist');
}

function bindCheckTextEvents(selectedTask) {
    const checkTexts = document.querySelectorAll(".checkText");

    checkTexts.forEach((element) => {
        element.addEventListener("click", function (event) {
            event.stopPropagation();
            if (event.target.closest("a") || !window.getSelection().isCollapsed) return;

            const id = Number(this.dataset.id);

            // クリックした文字の位置を取得
            const range = document.caretRangeFromPoint(
                event.clientX,
                event.clientY
            );

            if (range && range.startContainer.nodeType === Node.TEXT_NODE) {
                const text = range.startContainer.textContent;

                const leadingSpaces = text.match(/^\s*/)[0].length;

                editingCursorOffset =
                    Math.max(0, range.startOffset - leadingSpaces);
            } else {
                editingCursorOffset = 0;
            }

            if (editingChecklistId !== null && editingChecklistId !== id) {
                const input = document.querySelector(".editChecklistInput");

                if (input) {
                    saveChecklistEdit(input, selectedTask, false);
                }
            }

            editingChecklistId = id;

            renderTree();
        });
    });
}

function bindChecklistAddEvents(selectedTask) {
    // ＋チェックを追加
    const addChecklistButton = document.getElementById("addChecklistButton");

    if (addChecklistButton) {
        addChecklistButton.addEventListener("click", function (event) {
            event.stopPropagation();

            showChecklistInput = true;
            newChecklistParentId=selectedTask.checklist.at(-1)?.parentId??null;

            renderTree();
        });
    }

    // 入力欄
    const input = document.getElementById("newChecklistText");

    if (!input) {
        return;
    }

    bindChecklistPaste(input, selectedTask);

    let saved = false;

    function saveNewChecklist(continueEditing = false) {
        if (saved) {
            return;
        }

        const text = input.value.trim();

        if (text === "") {
            showChecklistInput = false;

            renderTree();

            return;
        }

        saved = true;

        selectedTask.checklist.push({
            id: SharedStore.newId(),
            text: text,
            done: false,
            parentId: newChecklistParentId === undefined ? selectedTask.checklist.at(-1)?.parentId ?? null : newChecklistParentId
        });

        for(let parent=Hierarchy.find(selectedTask.checklist,selectedTask.checklist.at(-1)?.parentId);parent;parent=Hierarchy.find(selectedTask.checklist,parent.parentId))parent.collapsed=false;
        showChecklistInput = continueEditing;

        saveData();
        renderTree();
    }

    // Enterで保存
    input.addEventListener("keydown", function (event) {
        if (event.isComposing || event.keyCode === 229) return;
        if (event.key === 'Tab' && !event.ctrlKey && !event.altKey && !event.metaKey) {
            event.preventDefault();event.stopPropagation();
            let parentId=newChecklistParentId===undefined?selectedTask.checklist.at(-1)?.parentId??null:newChecklistParentId;
            if(event.shiftKey)parentId=Hierarchy.find(selectedTask.checklist,parentId)?.parentId??null;
            else {
                const siblings=selectedTask.checklist.filter(i=>parentId==null?i.parentId==null:Hierarchy.same(i.parentId,parentId));
                if(siblings.length)parentId=siblings.at(-1).id;
            }
            newChecklistParentId=parentId;
            const parent=Hierarchy.find(selectedTask.checklist,parentId);
            input.closest('.addChecklistItem').style.setProperty('--depth',parent?Hierarchy.depth(selectedTask.checklist,parent)+1:0);
            return;
        }
        if (event.key === "Enter") {
            event.preventDefault();

            saveNewChecklist(true);
        }
    });

    // 入力欄から外れたら保存
    input.addEventListener("focusout", function () {
        saveNewChecklist();
    });

    // ×でキャンセル
    const cancelButton = document.getElementById("cancelChecklistButton");

    if (cancelButton) {
        cancelButton.addEventListener("click", function (event) {
            event.stopPropagation();

            showChecklistInput = false;

            renderTree();
        });
    }
}

function bindChecklistDeleteEvents(selectedTask) {
    // チェック削除
    const deleteButtons = document.querySelectorAll(".deleteChecklistButton");
    deleteButtons.forEach((button) => {
        button.addEventListener("click", function (event) {
            event.stopPropagation();
            const id = Number(this.dataset.id);
            const remove = keep => {
                Hierarchy.remove(selectedTask.checklist,id,keep); editingChecklistId = null;
                saveData();renderTree();
            };
            if(Hierarchy.descendants(selectedTask.checklist,id).size>1)confirmDeletion(()=>remove(false),()=>remove(true));
            else remove(false);
        });
    });
}

function bindChecklistEditEvents(selectedTask) {
    const editInputs = document.querySelectorAll(".editChecklistInput");

    editInputs.forEach((input) => {
        bindChecklistPaste(input, selectedTask, Number(input.dataset.id));

        input.focus();

        if (editingCursorOffset !== null) {
            const offset = Math.min(
                editingCursorOffset,
                input.value.length
            );

            input.setSelectionRange(offset, offset);

            editingCursorOffset = null;
        }

        function resizeChecklistInput() {
            input.style.height = "auto";

            requestAnimationFrame(() => {
                input.style.height = input.scrollHeight + "px";
            });
        }

        resizeChecklistInput();

        input.addEventListener("input", function () {
            resizeChecklistInput();
        });

        input.addEventListener("blur", function () {
            if (editingChecklistId !== Number(this.dataset.id)) {
                return;
            }

            saveChecklistEdit(this, selectedTask, false);

            const checkItem = this.closest(".checkItem");

            if (checkItem) {
                const text = document.createElement("span");

                text.className = "checkText";
                text.dataset.id = this.dataset.id;
                text.innerHTML = linkifyText(this.value.trim());

                text.addEventListener("click", function (event) {
                    event.stopPropagation();
                    if (event.target.closest("a") || !window.getSelection().isCollapsed) return;

                    const id = Number(this.dataset.id);

                    const range = document.caretRangeFromPoint(
                        event.clientX,
                        event.clientY
                    );

                    if (range && range.startContainer.nodeType === Node.TEXT_NODE) {
                        const textContent = range.startContainer.textContent;

                        const leadingSpaces =
                            textContent.match(/^\s*/)[0].length;

                        editingCursorOffset =
                            Math.max(0, range.startOffset - leadingSpaces);
                    } else {
                        editingCursorOffset = 0;
                    }

                    if (editingChecklistId !== null && editingChecklistId !== id) {
                        const input = document.querySelector(".editChecklistInput");

                        if (input) {
                            saveChecklistEdit(input, selectedTask, false);
                        }
                    }

                    editingChecklistId = id;

                    renderTree();
                });

                this.replaceWith(text);
            }
        });

        input.addEventListener("keydown", function (event) {
            if (event.isComposing || event.keyCode === 229) return;

            // Alt / Shift + Enter → 改行
            if (event.key === "Enter" && (event.altKey || event.shiftKey)) {
                event.preventDefault();

                const start = this.selectionStart;
                const end = this.selectionEnd;

                this.setRangeText("\n", start, end, "end");

                resizeChecklistInput();

                return;
            }

            // Enter → 確定して次の項目へ。末尾では新規入力欄を開く。
            if (event.key === "Enter") {
                event.preventDefault();
                const index = selectedTask.checklist.findIndex(item => item.id === Number(this.dataset.id));
                saveChecklistEdit(this, selectedTask, false);
                const visible = Hierarchy.rows(selectedTask.checklist);
                const nextItem = visible[visible.findIndex(item=>item.id===Number(this.dataset.id))+1];
                if (nextItem) {
                    editingChecklistId = nextItem.id;
                    editingCursorOffset = nextItem.text.length;
                    showChecklistInput = false;
                } else {
                    newChecklistParentId=selectedTask.checklist[index]?.parentId??null;
                    showChecklistInput = true;
                }
                renderTree();
                return;
            }

            // Escape → キャンセル
            if (event.key === "Escape") {
                event.preventDefault();

                cancelEditing = true;
                editingChecklistId = null;

                renderTree();

                return;
            }
        });
    });
}

function bindChecklistEvents(selectedTask) {
    bindCheckMarkEvents(selectedTask);

    bindCheckTextEvents(selectedTask);

    bindChecklistAddEvents(selectedTask);

    bindChecklistDeleteEvents(selectedTask);

    bindChecklistEditEvents(selectedTask);

    bindChecklistDragEvents(selectedTask);
}

function initializeModal() {
    const closeButton = document.getElementById("closeModalButton");

    closeButton.addEventListener("click", function () {

        const selectedTask =
            findTask(tasks, selectedTaskId);

        if (selectedTask && editingChecklistId !== null) {

            const input =
                document.querySelector(".editChecklistInput");

            if (input) {
                saveChecklistEdit(
                    input,
                    selectedTask
                );
            }
        }

        saveData();

        closeTaskModal();

        renderTree();

    });

    const deleteButton = document.getElementById("deleteTaskButton");

    deleteButton.addEventListener("click", function (event) {
        event.stopPropagation();

        const branch=Hierarchy.descendants(tasks.children,selectedTaskId);
        confirmDeletion(() => deleteSelectedTask(false),branch.size>1?() => deleteSelectedTask(true):null);
    });

    const modal = document.getElementById("taskModal");

    let modalMouseDownTarget = null;

    modal.addEventListener("mousedown", function (event) {
        modalMouseDownTarget = event.target;
    });

    modal.addEventListener("click", function (event) {
        // モーダル内からドラッグして外で離した場合は閉じない
        if (
            modalMouseDownTarget &&
            modalMouseDownTarget.closest(".modalContent") &&
            !event.target.closest(".modalContent")
        ) {
            modalMouseDownTarget = null;
            return;
        }

        closeTaskModal();
        renderTree();

        modalMouseDownTarget = null;
    });

    const modalContent = document.querySelector(".modalContent");

    modalContent.addEventListener("click", function (event) {
        event.stopPropagation();
    });
    document.addEventListener("keydown", function (event) {
        if (event.key === "Enter" && !event.defaultPrevented && !event.isComposing &&
            event.keyCode !== 229 && !event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey &&
            !modal.classList.contains("hidden") && selectedTaskId !== null &&
            !document.querySelector('dialog[open], [role="dialog"][aria-modal="true"]:not(#taskModal):not([hidden])') &&
            !event.target.closest('input, textarea, select, button, a, [contenteditable]:not([contenteditable="false"])')) {
            event.preventDefault();
            closeButton.click();
            return;
        }
        if (event.key === "Escape" && !document.querySelector("dialog[open]") && !event.defaultPrevented) {
            closeTaskModal();

            renderTree();
        }
    });
}

function openTaskModal() {
    document.getElementById("taskModal").classList.remove("hidden");

    sessionStorage.setItem(modalStatePrefix+"modalOpen", "true");

    sessionStorage.setItem(modalStatePrefix+"selectedTaskId", selectedTaskId);
}

function closeTaskModal() {
    if (MemoImages.isBusy()) return;
    MemoImages.release();
    const modal = document.getElementById("taskModal");

    modal.classList.add("hidden");

    selectedTaskId = null;

    sessionStorage.removeItem(modalStatePrefix+"modalOpen");
    sessionStorage.removeItem(modalStatePrefix+"selectedTaskId");
}

function deleteSelectedTask(keepChildren = false) {
    if (selectedTaskId === null) {
        return;
    }

    Hierarchy.remove(tasks.children,selectedTaskId,keepChildren);

    selectedTaskId = null;

    saveData();
    renderTree();
}

//画面更新

function renderTree() {
    if (MemoImages.isBusy()) return;
    const compactState=CompactTasks.capture();
    hierarchyDragCleanup?.();

    const modalContent = document.querySelector('.modalContent');
    const modalWasOpen = !document.getElementById('taskModal').classList.contains('hidden');
    const keepModalPosition = modalWasOpen && modalContent.dataset.taskId === String(selectedTaskId);
    const modalScrollTop = modalContent.scrollTop;

    renderColumns();

    bindTaskEvents();

    bindTaskCheckEvents();

    bindTaskDragEvents();

    const selectedTask = findTask(tasks, selectedTaskId);

    if (selectedTask) {
        renderTaskDetail(selectedTask);

        document.getElementById("checklistView").innerHTML = createChecklistView(selectedTask);

        bindChecklistEvents(selectedTask);

        openTaskModal();
        modalContent.dataset.taskId = String(selectedTaskId);

        if (showChecklistInput) {
            const input = document.getElementById("newChecklistText");

            if (input) {
                input.focus({preventScroll: true});
            }
        }
        if (keepModalPosition) modalContent.scrollTop = modalScrollTop;
    } else {
        document.getElementById("taskNameView").textContent = "タスクを選択してください";

        document.getElementById("taskDescriptionView").innerHTML = "";

        document.getElementById("checklistView").innerHTML = "";

        closeTaskModal();
    }
    CompactTasks.restore(compactState);
}

function normalizeColumns(data) {
    if (!Array.isArray(data.columns) || !data.columns.length) {
        data.columns = [{ id: "column-1", name: "タスクボード" }];
    }
    const ids = new Set(data.columns.map(column => column.id));
    for (const task of data.children) {
        if (!ids.has(task.columnId)) task.columnId = data.columns[0].id;
    }
    const normalized=Hierarchy.normalize(data.children,true);
    data.children.splice(0,data.children.length,...normalized);
    for(const task of data.children){
        if(!Array.isArray(task.checklist))task.checklist=[];
        const items=Hierarchy.normalize(task.checklist);
        task.checklist.splice(0,task.checklist.length,...items);
    }
    if (!ids.has(activeColumnId)) activeColumnId = data.columns[0].id;
    BoardSidebar.normalize(data);
    DetachedBoard.normalize(data);
}

function escapeHtml(value) {
    return String(value).replace(/[&<>"']/g, char => ({
        "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
    }[char]));
}

function renderColumns() {
    boardSortables.forEach(sortable => sortable.destroy());
    boardSortables = [];
    const tree = document.getElementById("tree");
    if(DetachedBoard.active){DetachedBoard.renderWorkspace(tasks);return;}
    const visibleColumns=DetachedBoard.active?DetachedBoard.columns(tasks):BoardSidebar.visible(tasks);
    DetachedBoard.refresh(tasks);
    if(!visibleColumns.some(c=>c.id===activeColumnId)&&visibleColumns.length)activeColumnId=visibleColumns[0].id;
    tree.innerHTML = visibleColumns.map(column =>
        '<section class="boardColumn" data-column-id="' + escapeHtml(column.id) + '">' +
        '<header class="columnHeader"><span class="columnDragHandle" title="列を移動" aria-label="列を移動">⠿</span>' +
        '<input class="columnName" aria-label="列名" value="' + escapeHtml(column.name) + '">' +
        '<button class="deleteColumnButton" title="列と中のタスクを削除" aria-label="列と中のタスクを削除">×</button></header>' +
        '<div class="columnTasks" data-column-id="' + escapeHtml(column.id) + '">' + createTaskList(column.id) + '</div></section>'
    ).join("");
    const select = document.getElementById("targetColumn");
    select.innerHTML = visibleColumns.map(column => '<option value="' + escapeHtml(column.id) + '">' + escapeHtml(column.name) + '</option>').join("");
    select.value = activeColumnId;
    select.disabled=!visibleColumns.length;
    document.getElementById('addButton').disabled=!visibleColumns.length;
    document.getElementById('addButtonBottom').disabled=!visibleColumns.length;
    if(!visibleColumns.length)tree.innerHTML='<p class="boardFilterEmpty">この表示に該当するボードはありません。右側の＋から追加できます。</p>';
    BoardSidebar.render(tasks);
    tree.querySelectorAll(".boardColumn").forEach(section => {
        const column = tasks.columns.find(column => column.id === section.dataset.columnId);
        const input = section.querySelector(".columnName");
        input.addEventListener("change", () => {
            const name = input.value.trim();
            if (!name) { input.value = column.name; return; }
            column.name = name;
            saveData();
            renderTree();
        });
        input.addEventListener("keydown", event => {
            if (event.key === "Enter") input.blur();
            if (event.key === "Escape") { input.value = column.name; input.blur(); }
        });
        section.querySelector(".deleteColumnButton").addEventListener("click", () => {
            confirmDeletion(() => {
                tasks.children = tasks.children.filter(task => task.columnId !== column.id);
                tasks.columns = tasks.columns.filter(item => item.id !== column.id);
                normalizeColumns(tasks);
                saveData();
                renderTree();
            });
        });
    });
}

function bindTaskDragEvents() {
    if(DetachedBoard.active){DetachedBoard.bindWorkspace();return;}
    const tree = document.getElementById("tree");
    boardSortables.push(new Sortable(tree, {
        animation: 180, easing: "cubic-bezier(0.2, 0, 0, 1)", draggable: ".boardColumn", handle: ".columnDragHandle",
        forceFallback:true,fallbackOnBody:true,fallbackTolerance:5,
        onEnd(evt) {
            if(evt.to!==tree)return;
            const columns = new Map(tasks.columns.map(column => [column.id, column]));
            const orderIds=[...tree.querySelectorAll(':scope > .boardColumn')].filter(section=>section.style.display!=='none').map(section=>section.dataset.columnId);
            const ordered=[...new Set(orderIds)].map(id=>columns.get(id)).filter(Boolean);
            const shown=new Set(ordered.map(c=>c.id));let index=0;
            tasks.columns=tasks.columns.map(c=>shown.has(c.id)?ordered[index++]:c);
            saveData();
        }
    }));
    bindHierarchyRows(tree,tasks.children,'task');
    bindHierarchyDrag(tree,tasks.children,'task');
}

document.getElementById("targetColumn").addEventListener("change", event => {
    activeColumnId = event.target.value;
});
document.getElementById("addColumnButton").addEventListener("click", () => {
    const column = {id: "column-" + crypto.randomUUID(), name: "新しい列"};
    BoardSidebar.prepareNew(tasks,column);
    tasks.columns.push(column);
    activeColumnId = column.id;
    saveData();
    renderTree();
    const last = document.querySelector(".boardColumn:last-child");
    last.scrollIntoView({block: "nearest", inline: "end", behavior: "smooth"});
    last.querySelector(".columnName").focus({preventScroll: true});
    last.querySelector(".columnName").select();
});

document.getElementById("addButton").addEventListener("click", function () {
    const name = document.getElementById("taskName").value.trim();

    if (name === "") {
        return;
    }

    tasks.children.unshift({
        columnId: activeColumnId,
        parentId: DetachedBoard.parentId(),
        id: SharedStore.newId(),
        name: name,
        description: "",
        checklist: [],
        children: [],
    });

    saveData();
    renderTree();

    document.getElementById("taskName").value = "";
});

document.getElementById("addButtonBottom").addEventListener("click", function () {
    const name = document.getElementById("taskNameBottom").value.trim();

    if (name === "") {
        return;
    }

    tasks.children.push({
        columnId: activeColumnId,
        parentId: DetachedBoard.parentId(),
        id: SharedStore.newId(),
        name: name,
        description: "",
        checklist: [],
        children: [],
    });

    saveData();
    renderTree();

    document.getElementById("taskNameBottom").value = "";
});

document.getElementById("taskName").addEventListener("keydown", function (event) {
    if (event.key === "Enter") {
        document.getElementById("addButton").click();
    }
});

document.getElementById("taskNameBottom").addEventListener("keydown", function (event) {
    if (event.key === "Enter") {
        document.getElementById("addButtonBottom").click();
    }
});

const savedData = localStorage.getItem("creativeTasks");

if (savedData) {
    tasks = JSON.parse(savedData);
}

function recalculateIds() {
    nextId = Math.max(0, ...tasks.children.map(task => Number(task.id) || 0)) + 1;
    nextChecklistId = Math.max(0, ...tasks.children.flatMap(task =>
        task.checklist.map(item => Number(item.id) || 0))) + 1;
}
normalizeColumns(tasks);
recalculateIds();
savedSnapshot = JSON.stringify(tasks);
SharedStore.start(tasks,receiveSharedData,normalizeColumns,(before,after)=>{
    const forward=SharedStore.diff(before,after);if(forward.length){undoHistory.push({forward,inverse:SharedStore.diff(after,before)});redoHistory.length=0;}
},id=>{
    for(const history of [undoHistory,redoHistory])for(let i=history.length-1;i>=0;i--)if(history[i].id===id)history.splice(i,1);
});

const savedModalOpen = sessionStorage.getItem(modalStatePrefix+"modalOpen");

const savedSelectedTaskId = sessionStorage.getItem(modalStatePrefix+"selectedTaskId");

if (savedModalOpen === "true" && savedSelectedTaskId !== null) {
    selectedTaskId = Number(savedSelectedTaskId);
}

document.getElementById("backupButton").addEventListener("click", async function () {
    this.disabled = true;
    try {
        if (MemoImages.isBusy()) throw new Error("画像の保存が完了してからエクスポートしてください。");
        await SharedStore.flush();
        const data = await MemoImages.exportData(JSON.parse(localStorage.getItem("creativeTasks"))||tasks);
        const blob = new Blob([JSON.stringify(data)], {type: "application/json"});
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = "creativeTasks.json";
        a.click();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (error) {
        alert("バックアップを作成できませんでした。" + error.message);
    } finally { this.disabled = false; }
});

initializeModal();
// 未参照の画像だけを起動時に整理。履歴が存在する間は画像を削除しない。
Promise.resolve(SharedStore.flush()).then(()=>MemoImages.collect(JSON.parse(localStorage.getItem("creativeTasks"))||tasks)).catch(error => console.warn("画像の整理を実行できませんでした", error));
renderTree();
DetachedBoard.initialize();

// バックアップから復元
document.getElementById("restoreButton").addEventListener("click", function () {
    document.getElementById("restoreFile").click();
});

document.getElementById("restoreFile").addEventListener("change", function (event) {
    const file = event.target.files[0];

    if (!file) {
        return;
    }

    const reader = new FileReader();

    reader.onload = async function () {
        try {
            const restoredTasks = await MemoImages.importData(JSON.parse(reader.result));

            if (!restoredTasks.children || !Array.isArray(restoredTasks.children)) {
                alert("正しいバックアップファイルではありません。");
                return;
            }

            if (MemoImages.isBusy()) throw new Error("画像の保存が完了してから再度インポートしてください。");
            const beforeImport = tasks;
            if(!restoredTasks.workspace)restoredTasks.workspace=JSON.parse(JSON.stringify(tasks.workspace));
            tasks = restoredTasks;
            normalizeColumns(tasks);
            recalculateIds();

            try { saveData(); } catch (error) { tasks = beforeImport; recalculateIds(); throw error; }
            renderTree();

        } catch (error) {
            alert("バックアップファイルを読み込めませんでした。" + error.message);
        }
    };

    if (file.size > 150 * 1024 * 1024) {
        alert("バックアップは150MB以下のファイルを選択してください。");
        return;
    }
    reader.readAsText(file);
});
// 選択された項目のテキストのみを、表示順でプレーンテキストへコピーする。
document.addEventListener("copy", event => {
    if (event.defaultPrevented || !event.clipboardData ||
        document.activeElement?.closest("input, textarea, [contenteditable]:not([contenteditable='false'])")) return;
    const selection = window.getSelection();
    const list = document.getElementById("sortableChecklist");
    if (!list || !selection || selection.isCollapsed || selection.rangeCount !== 1) return;
    const range = selection.getRangeAt(0);
    if (!list.contains(range.startContainer) || !list.contains(range.endContainer)) return;
    const lines = [];
    list.querySelectorAll(".checkText").forEach(text => {
        if (!range.intersectsNode(text)) return;
        const part = document.createRange();
        part.selectNodeContents(text);
        if (range.compareBoundaryPoints(0, part) > 0) part.setStart(range.startContainer, range.startOffset);
        if (range.compareBoundaryPoints(2, part) < 0) part.setEnd(range.endContainer, range.endOffset);
        const value = part.toString().trim().replace(/\r?\n/g, " ");
        if (value) {
            const task=findTask(tasks,selectedTaskId),item=task?.checklist.find(i=>String(i.id)===text.closest('.checkItem').dataset.id);
            lines.push('\t'.repeat(item?Hierarchy.depth(task.checklist,item):0)+value);
        }
    });
    if (!lines.length) return;
    event.clipboardData.setData("text/plain", lines.length===1?lines[0].replace(/^\t+/, ""):lines.join("\n"));
    event.preventDefault();
});

// Text edits enqueue a durable change synchronously before this browsing context disappears.
addEventListener('pagehide',()=>{
    if(!MemoImages.isBusy()&&document.activeElement?.matches("input,textarea,[contenteditable='true']"))document.activeElement.blur();
});
