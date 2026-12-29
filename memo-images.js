/* Memo images: local IndexedDB blobs; structured, plain-text-compatible memo content. */
(() => {
    'use strict';
    const TYPES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);
    const MAX_FILE = 10 * 1024 * 1024;
    const MAX_TOTAL = 100 * 1024 * 1024;
    const MAX_PIXELS = 25000000;
    let database;
    let current = null;
    const urls = new Map();
    const imageRequests = new Map();
    let urlEpoch = 0;
    const request = req => new Promise((resolve, reject) => {
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
    });
    function db() {
        if (!database) database = new Promise((resolve, reject) => {
            const req = indexedDB.open('taskboard-memo-images', 1);
            req.onupgradeneeded = () => req.result.createObjectStore('images', {keyPath: 'id'});
            req.onsuccess = () => resolve(req.result);
            req.onerror = () => reject(req.error);
            req.onblocked = () => reject(new Error('画像保存用データベースを開けません。他のタブを閉じて再度お試しください。'));
        }).catch(error => { database = null; throw error; });
        return database;
    }
    async function records() {
        const connection = await db();
        return request(connection.transaction('images').objectStore('images').getAll());
    }
    async function get(id) {
        const connection = await db();
        const result = await request(connection.transaction('images').objectStore('images').get(id));
        if (!result) throw new Error('画像が見つかりません。画像を含むJSONバックアップから復元してください。');
        return result;
    }
    async function putMany(images) {
        const existing = await records();
        if (existing.reduce((sum, row) => sum + row.blob.size, 0) + images.reduce((sum, row) => sum + row.blob.size, 0) > MAX_TOTAL) {
            throw new Error('画像の保存上限（100MB）を超えます。不要な画像を削除し、他のTask Boardタブを閉じて再読み込みしてください。');
        }
        const connection = await db();
        await new Promise((resolve, reject) => {
            const tx = connection.transaction('images', 'readwrite');
            tx.oncomplete = resolve;
            tx.onerror = () => reject(tx.error);
            tx.onabort = () => reject(tx.error || new Error('画像の保存が中断されました。'));
            images.forEach(row => tx.objectStore('images').put(row));
        });
    }
    function blocks(task) {
        return Array.isArray(task.memoBlocks) ? task.memoBlocks : [{type: 'text', text: task.description || ''}];
    }
    function referenced(data) {
        return new Set(data.children.flatMap(task => blocks(task).filter(block => block.type === 'image').map(block => block.id)));
    }
    async function collectUnused(data) {
        // Only run at startup, when in-memory undo/redo histories are empty.
        const keep = referenced(data);
        // Pending or conflicting edits may reference images absent from the current canonical view.
        const protect=node=>{if(!node||typeof node!=='object')return;if(node.type==='image'&&typeof node.id==='string')keep.add(node.id);Object.values(node).forEach(protect);};
        for(const key of Object.keys(localStorage).filter(k=>k.startsWith('taskboard.pending.')||k.startsWith('taskboard.conflict.'))){try{protect(JSON.parse(localStorage.getItem(key)));}catch{}}

        try { JSON.parse(localStorage.getItem('taskboardMemoClipboard') || '[]').forEach(id => keep.add(id)); }
        catch { /* A malformed clipboard lease never affects task data. */ }
        const connection = await db();
        await new Promise((resolve, reject) => {
            const tx = connection.transaction('images', 'readwrite');
            const store = tx.objectStore('images');
            const cursor = store.openCursor();
            cursor.onsuccess = () => {
                const row = cursor.result;
                if (!row) return;
                if (!keep.has(row.key)) row.delete();
                row.continue();
            };
            tx.oncomplete = resolve;
            tx.onerror = () => reject(tx.error);
            tx.onabort = () => reject(tx.error);
        });
    }
    async function collect(data) {
        // Other open tabs may still need deleted images for Undo. Collect only
        // with exclusive access, then hold a shared session lock until tab close.
        if (!navigator.locks) return;
        try {
            await navigator.locks.request('taskboard-memo-image-session', {mode: 'exclusive', ifAvailable: true},
                lock => lock ? collectUnused(data) : undefined);
        } finally {
            navigator.locks.request('taskboard-memo-image-session', {mode: 'shared'},
                () => new Promise(() => {})).catch(error => console.warn('画像保護ロックを取得できませんでした', error));
        }
    }
    function release() {
        if (current) {
            endImageDrag(current);
            if (current.modal) current.modal.ondragover = current.modal.ondragleave = current.modal.ondrop = null;
        }
        for (const value of urls.values()) URL.revokeObjectURL(value);
        urls.clear(); imageRequests.clear(); urlEpoch++;
        current = null;
    }
    async function imageUrl(id) {
        if (urls.has(id)) return urls.get(id);
        if (imageRequests.has(id)) return imageRequests.get(id);
        const epoch = urlEpoch;
        const pending = get(id).then(row => {
            if (epoch !== urlEpoch) throw new Error('画像の表示先が切り替わりました。');
            const url = URL.createObjectURL(row.blob); urls.set(id, url); return url;
        }).finally(() => { if (imageRequests.get(id) === pending) imageRequests.delete(id); });
        imageRequests.set(id, pending);
        return pending;
    }
    function errorMessage(error) {
        if (error?.name === 'QuotaExceededError') return 'ブラウザの保存容量が不足しています。画像は追加されませんでした。';
        return error?.message || '画像を処理できませんでした。';
    }
    function message(state, text) { if (state?.status?.isConnected) state.status.textContent = text; }
    function addText(output, text) {
        if (!text) return;
        if (output.at(-1)?.type === 'text') output.at(-1).text += text;
        else output.push({type: 'text', text});
    }
    function serialize(editor) {
        const output = [];
        function walk(node, inCaret = false) {
            if (node.nodeType === Node.TEXT_NODE) { addText(output, inCaret ? node.data.replaceAll(CARET_MARK, '') : node.data); return; }
            if (node.nodeType !== Node.ELEMENT_NODE) return;
            if (node.matches('.memoCaret')) { node.childNodes.forEach(child => walk(child, true)); return; }
            if (node.matches('.memoImage')) {
                output.push({type: 'image', id: node.dataset.imageId, width: Number(node.dataset.width), alt: node.dataset.alt || '画像'});
                return;
            }
            if (node.tagName === 'BR') { addText(output, '\n'); return; }
            if (['DIV', 'P'].includes(node.tagName) && output.length && !output.at(-1)?.text?.endsWith('\n')) addText(output, '\n');
            node.childNodes.forEach(child => walk(child, inCaret));
        }
        editor.childNodes.forEach(child => walk(child));
        return output.length ? output : [{type: 'text', text: ''}];
    }
    function save(state) {
        if (!state.root.isConnected || !state.options.isCurrent()) return;
        const previous = {description: state.task.description, blocks: state.task.memoBlocks};
        state.task.memoBlocks = serialize(state.editor);
        state.task.description = state.task.memoBlocks.filter(block => block.type === 'text').map(block => block.text).join('');
        try { state.options.save(); }
        catch (error) {
            state.task.description = previous.description;
            if (previous.blocks) state.task.memoBlocks = previous.blocks;
            else delete state.task.memoBlocks;
            throw error;
        }
    }
    function remember(state) {
        const selection = window.getSelection();
        if (selection?.rangeCount && state.editor.contains(selection.anchorNode) && state.editor.contains(selection.focusNode)) {
            state.range = selection.getRangeAt(0).cloneRange();
            if (state.selectedImage) {
                const image = state.selectedImage, parent = image.parentNode;
                const offset = parent ? [...parent.childNodes].indexOf(image) : -1;
                if (state.range.startContainer !== parent || state.range.endContainer !== parent ||
                    state.range.startOffset !== offset || state.range.endOffset !== offset + 1) clearImageSelection(state);
            }
            const container = state.range.startContainer.nodeType === 1 ? state.range.startContainer : state.range.startContainer.parentElement;
            const active = container.closest?.('.memoCaret');
            state.editor.querySelectorAll('.memoCaret').forEach(slot => slot.classList.toggle('memoCaretActive', slot === active));
        }
    }
    function caret(state) {
        const range = state.range;
        if (range && state.editor.contains(range.startContainer) && state.editor.contains(range.endContainer)) return range.cloneRange();
        const end = document.createRange();
        end.selectNodeContents(state.editor);
        end.collapse(false);
        return end;
    }
    function selectRange(state, range) {
        state.editor.contentEditable = 'true';
        state.editor.focus({preventScroll: true});
        const selection = window.getSelection();
        selection.removeAllRanges();
        selection.addRange(range);
        state.range = range.cloneRange();
        remember(state);
    }
    function followCaret(state) {
        requestAnimationFrame(() => {
            if (!state.root.isConnected || state.selectedImage || document.activeElement !== state.editor) return;
            remember(state);
            const range = caret(state);
            range.collapse(false);
            let rect = range.getBoundingClientRect();
            // Container bounds may span the entire memo, not the caret.
            if (!rect.height) return;
            const modal = state.root.closest('.modalContent');
            if (!modal || !rect) return;
            const frame = modal.getBoundingClientRect();
            if (rect.bottom > frame.bottom - 24) modal.scrollTop += rect.bottom - frame.bottom + 24;
            else if (rect.top < frame.top + 24) modal.scrollTop -= frame.top + 24 - rect.top;
        });
    }
    function changed(state, trackCaret = false) {
        normalizeDom(state);
        try { save(state); message(state, ''); }
        catch (error) { message(state, errorMessage(error)); }
        remember(state);
        if (trackCaret) followCaret(state);
    }
    function button(label, action) {
        const node = document.createElement('button');
        node.type = 'button'; node.textContent = label;
        node.addEventListener('mousedown', event => event.preventDefault());
        node.addEventListener('click', event => { event.preventDefault(); event.stopPropagation(); action(); });
        return node;
    }
    function lightbox(src, alt) {
        const dialog = document.createElement('dialog');
        dialog.className = 'memoLightbox';
        dialog.setAttribute('aria-label', '画像の拡大表示');
        const img = document.createElement('img'); img.src = src; img.alt = alt;
        dialog.append(button('閉じる', () => dialog.close()), img);
        dialog.addEventListener('click', event => { if (event.target === dialog) dialog.close(); });
        dialog.addEventListener('close', () => dialog.remove(), {once: true});
        document.body.append(dialog); dialog.showModal();
    }
    const CLIP_TYPE = 'application/x-taskboard-memo+json';
    const CARET_MARK = '\u200b';
    function isImage(node) { return node?.nodeType === 1 && node.classList.contains('memoImage'); }
    function isSlot(node) { return node?.nodeType === 1 && node.classList.contains('memoCaret'); }
    function caretSlot() {
        const slot = document.createElement('span'); slot.className = 'memoCaret'; slot.textContent = CARET_MARK;
        return slot;
    }
    function normalizeDom(state) {
        state.editor.querySelectorAll('.memoCaret').forEach(slot => {
            const filled = Boolean(slot.querySelector('.memoImage')) || slot.textContent.replaceAll(CARET_MARK, '').length > 0;
            slot.classList.toggle('memoCaretFilled', filled);
            if (!filled && !isImage(slot.previousSibling) && !isImage(slot.nextSibling)) slot.remove();
        });
        state.editor.querySelectorAll('.memoImage').forEach(image => {
            if (!image.previousSibling || isImage(image.previousSibling)) image.before(caretSlot());
            if (!image.nextSibling || isImage(image.nextSibling)) image.after(caretSlot());
        });
    }
    function clearImageSelection(state) {
        state.selectedImage?.classList.remove('is-selected');
        state.selectedImage?.removeAttribute('aria-selected');
        state.selectedImage = null;
    }
    function selectImage(state, image) {
        clearImageSelection(state);
        const range = document.createRange(); range.selectNode(image);
        selectRange(state, range);
        image.classList.add('is-selected'); image.setAttribute('aria-selected', 'true');
        state.selectedImage = image;
    }
    function removeImage(state, image) {
        if (!image?.isConnected) return;
        // Remove the separator-only newline left by the first image-editor version.
        const next = image.nextSibling;
        if (next?.nodeType === Node.TEXT_NODE && next.data === '\n') next.remove();
        image.remove(); clearImageSelection(state); normalizeDom(state);
    }
    function insertBlocks(state, content, range = caret(state)) {
        clearImageSelection(state);
        range.deleteContents();
        const fragment = document.createDocumentFragment();
        for (const block of content) {
            if (block.type === 'image') fragment.append(imageNode(block, state));
            else if (block.text) fragment.append(document.createTextNode(block.text));
        }
        const last = fragment.lastChild;
        if (!last) { normalizeDom(state); selectRange(state, range); changed(state); return; }
        range.insertNode(fragment);
        normalizeDom(state);
        if (isImage(last) && isSlot(last.nextSibling)) range.setStart(last.nextSibling.firstChild, 1);
        else range.setStartAfter(last);
        range.collapse(true); selectRange(state, range); changed(state);
    }
    function selectionContent(state) {
        const selection = window.getSelection();
        if (!selection?.rangeCount || selection.isCollapsed) return null;
        const range = selection.getRangeAt(0);
        if (!state.editor.contains(range.startContainer) || !state.editor.contains(range.endContainer)) return null;
        const fragment = range.cloneContents();
        const holder = document.createElement('div'); holder.append(fragment);
        return {range: range.cloneRange(), blocks: serialize(holder)};
    }
    function clipboardText(content) {
        let text = '';
        content.forEach(block => {
            if (block.type === 'text') text += block.text;
            else if (text && !text.endsWith('\n')) text += '\n';
        });
        return text;
    }
    function writeClipboard(event, state, cut) {
        const content = selectionContent(state);
        if (!event.clipboardData || !content) return;
        const payload = {version: 1, origin: location.origin, blocks: content.blocks};
        const holder = document.createElement('div');
        holder.dataset.taskboardMemo = JSON.stringify(payload);
        for (const block of content.blocks) {
            if (block.type === 'text') holder.append(document.createTextNode(block.text));
            else {
                const img = document.createElement('img'); img.dataset.taskboardImageId = block.id;
                img.src = urls.get(block.id) || ''; img.alt = block.alt; img.style.maxWidth = '100%'; img.style.display = 'block';
                holder.append(img);
            }
        }
        const text = clipboardText(content.blocks), html = holder.outerHTML;
        event.clipboardData.setData(CLIP_TYPE, JSON.stringify(payload));
        event.clipboardData.setData('text/plain', text);
        event.clipboardData.setData('text/html', html);
        event.preventDefault();
        // Keep copied image blobs across reloads until replaced by another memo copy.
        try { localStorage.setItem('taskboardMemoClipboard', JSON.stringify(content.blocks.filter(block => block.type === 'image').map(block => block.id))); }
        catch (error) { console.warn('コピー画像の保護情報を保存できませんでした', error); }
        const images = content.blocks.filter(block => block.type === 'image');
        if (images.length === 1 && !text.trim() && navigator.clipboard?.write && window.ClipboardItem) {
            // Standard PNG flavor also permits pasting a single image into other apps.
            const png = get(images[0].id).then(async row => {
                if (row.blob.type === 'image/png') return row.blob;
                const bitmap = await createImageBitmap(row.blob);
                try {
                    const canvas = document.createElement('canvas'); canvas.width = bitmap.width; canvas.height = bitmap.height;
                    canvas.getContext('2d').drawImage(bitmap, 0, 0);
                    const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
                    canvas.width = canvas.height = 0;
                    if (!blob) throw new Error('画像をコピーできませんでした。');
                    return blob;
                } finally { bitmap.close(); }
            });
            navigator.clipboard.write([new ClipboardItem({
                'image/png': png, 'text/html': new Blob([html], {type: 'text/html'}),
                'text/plain': new Blob([text], {type: 'text/plain'})
            })]).catch(error => console.warn('標準画像形式でのコピーは使用できません（Task Board間のコピーは利用できます）', error));
        }
        if (cut) {
            content.range.deleteContents(); clearImageSelection(state); normalizeDom(state);
            const range = content.range; range.collapse(true); selectRange(state, range); changed(state);
        }
    }
    function clipboardContent(data) {
        let raw = data.getData(CLIP_TYPE);
        if (!raw) {
            const html = data.getData('text/html');
            if (!html) return null;
            const template = document.createElement('template'); template.innerHTML = html;
            raw = template.content.querySelector('[data-taskboard-memo]')?.dataset.taskboardMemo;
        }
        if (!raw) return null;
        const payload = JSON.parse(raw);
        if (payload.version !== 1 || payload.origin !== location.origin || !Array.isArray(payload.blocks)) return null;
        return payload.blocks.map(block => {
            if (block.type === 'text' && typeof block.text === 'string') return {type: 'text', text: block.text};
            if (block.type === 'image' && typeof block.id === 'string') return {
                type: 'image', id: block.id, width: Math.min(100, Math.max(0.01, Number(block.width) || 100)), alt: String(block.alt || '画像')
            };
            throw new Error('コピーしたメモの形式が正しくありません。');
        });
    }
    async function pasteContent(event, state) {
        remember(state);
        let content;
        try { content = clipboardContent(event.clipboardData); }
        catch (error) { event.preventDefault(); message(state, errorMessage(error)); return; }
        if (content) {
            event.preventDefault();
            const range = caret(state);
            try {
                for (const id of new Set(content.filter(block => block.type === 'image').map(block => block.id))) await get(id);
                if (state.root.isConnected && state.options.isCurrent()) insertBlocks(state, content, range);
            } catch (error) { message(state, errorMessage(error)); }
            return;
        }
        const files = [...(event.clipboardData?.items || [])].filter(item => item.kind === 'file').map(item => item.getAsFile()).filter(Boolean);
        if (files.length) { event.preventDefault(); insertFiles(state, files); return; }
        const text = event.clipboardData?.getData('text/plain');
        if (text !== undefined) { event.preventDefault(); clearImageSelection(state); selectRange(state, caret(state)); document.execCommand('insertText', false, text); }
    }
    function addResizeHandles(frame, image, wrap, state) {
        for (const corner of ['nw', 'ne', 'sw', 'se']) {
            const handle = document.createElement('span');
            handle.className = 'memoResizeHandle memoResize-' + corner;
            handle.setAttribute('role', 'button'); handle.setAttribute('aria-label', '画像の' + ({nw:'左上',ne:'右上',sw:'左下',se:'右下'}[corner]) + 'をドラッグしてサイズ変更');
            handle.tabIndex = 0;
            let resizing = null;
            const apply = value => {
                wrap.dataset.width = String(value); frame.style.width = value + '%';
            };
            handle.addEventListener('pointerdown', event => {
                event.preventDefault(); event.stopPropagation(); selectImage(state, wrap);
                const rect = frame.getBoundingClientRect();
                resizing = {x:event.clientX, y:event.clientY, width:rect.width, height:rect.height, percent:Number(wrap.dataset.width), value:Number(wrap.dataset.width)};
                handle.setPointerCapture(event.pointerId);
            });
            handle.addEventListener('pointermove', event => {
                if (!resizing) return;
                const dx = (event.clientX-resizing.x)*(corner.endsWith('e')?1:-1)/resizing.width;
                const dy = (event.clientY-resizing.y)*(corner.startsWith('s')?1:-1)/resizing.height;
                const ratio = 1 + (Math.abs(dx)>Math.abs(dy)?dx:dy);
                resizing.value = Math.max(0.01, Math.round(Math.min(100, Math.max(0.01, resizing.percent*ratio))*100)/100);
                if (!state.resizeRaf) state.resizeRaf = requestAnimationFrame(() => { state.resizeRaf = null; if (resizing) apply(resizing.value); });
            });
            handle.addEventListener('pointerup', event => {
                if (!resizing) return;
                if (state.resizeRaf) { cancelAnimationFrame(state.resizeRaf); state.resizeRaf = null; }
                apply(resizing.value); const different = resizing.value !== resizing.percent; resizing = null;
                handle.releasePointerCapture(event.pointerId);
                if (different) changed(state);
            });
            handle.addEventListener('pointercancel', () => {
                if (resizing) apply(resizing.percent); resizing = null;
                if (state.resizeRaf) { cancelAnimationFrame(state.resizeRaf); state.resizeRaf = null; }
            });
            handle.addEventListener('keydown', event => {
                if (!['ArrowLeft','ArrowRight','ArrowUp','ArrowDown'].includes(event.key)) return;
                event.preventDefault(); event.stopPropagation();
                apply(Math.max(0.01,Math.min(100,Number(wrap.dataset.width)+(['ArrowRight','ArrowUp'].includes(event.key)?5:-5)))); changed(state);
            });
            frame.append(handle);
        }
    }

    function imageNode(block, state) {
        const wrap = document.createElement('span');
        wrap.className = 'memoImage'; wrap.contentEditable = 'false';
        wrap.dataset.imageId = block.id;
        wrap.dataset.width = String(block.width || 100);
        wrap.dataset.alt = block.alt || '画像';
        const img = document.createElement('img');
        img.alt = wrap.dataset.alt; img.loading = 'lazy'; img.decoding = 'async';
        img.setAttribute('data-pin-nopin', 'true'); img.setAttribute('data-pin-no-hover', 'true');
        const frame = document.createElement('span'); frame.className = 'memoImageFrame';
        frame.style.width = (block.width || 100) + '%'; frame.append(img);
        img.draggable = true;
        img.addEventListener('click', event => { event.stopPropagation(); selectImage(state, wrap); });
        img.addEventListener('dblclick', event => { event.preventDefault(); event.stopPropagation(); if (img.dataset.loaded) lightbox(img.src, img.alt); });
        img.addEventListener('dragstart', event => {
            endImageDrag(state);
            state.dragged = wrap;
            wrap.classList.add('memoImageMoving');
            const ghost = document.createElement('img'); ghost.src = img.src;
            ghost.className = 'memoDragGhost'; ghost.style.width = Math.min(200, frame.getBoundingClientRect().width) + 'px';
            document.body.append(ghost); state.dragGhost = ghost;
            event.dataTransfer.setDragImage(ghost, 12, 12);
            event.dataTransfer.setData('application/x-taskboard-image', block.id);
            event.dataTransfer.effectAllowed = 'move';
        });
        img.addEventListener('dragend', () => endImageDrag(state));
        addResizeHandles(frame, img, wrap, state);
        wrap.append(frame);
        imageUrl(block.id).then(src => {
            if (!wrap.isConnected) return;
            img.src = src; img.dataset.loaded = 'true';
        }).catch(error => message(state, errorMessage(error)));
        return wrap;
    }
    function paint(state) {
        const fragment = document.createDocumentFragment();
        for (const block of blocks(state.task)) {
            if (block.type === 'image') fragment.append(imageNode(block, state));
            else {
                const text = document.createElement('span');
                text.innerHTML = state.options.linkify(block.text);
                fragment.append(...text.childNodes);
            }
        }
        state.editor.replaceChildren(fragment);
        state.selectedImage = null; normalizeDom(state);
        state.range = null;
    }
    async function prepareImage(file) {
        if (!TYPES.has(file.type)) throw new Error('PNG・JPEG・WebP・GIF形式の画像を選択してください。');
        if (file.size > MAX_FILE) throw new Error('1枚10MB以下の画像を選択してください。');
        const url = URL.createObjectURL(file);
        const img = new Image();
        try {
            await new Promise((resolve, reject) => { img.onload = resolve; img.onerror = () => reject(new Error('画像を読み込めませんでした。')); img.src = url; });
            if (img.naturalWidth * img.naturalHeight > MAX_PIXELS) throw new Error('画像が大きすぎます。2500万画素以下に縮小してください。');
            let blob = file;
            const scale = Math.min(1, 1920 / Math.max(img.naturalWidth, img.naturalHeight));
            if (scale < 1 && file.type !== 'image/gif') {
                const canvas = document.createElement('canvas');
                canvas.width = Math.round(img.naturalWidth * scale); canvas.height = Math.round(img.naturalHeight * scale);
                canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
                const smaller = await new Promise(resolve => canvas.toBlob(resolve, file.type, 0.85));
                if (smaller) blob = smaller;
                canvas.width = canvas.height = 0;
            }
            return {id: crypto.randomUUID(), blob, displayWidth: Math.min(300, img.naturalWidth * (blob === file ? 1 : scale)), alt: file.name || '貼り付け画像'};
        } finally { URL.revokeObjectURL(url); img.src = ''; }
    }
    async function insertFiles(state, files, dropRange = null) {
        if (state.busy || !files.length) return;
        // A drop has an explicit destination, independent of the current text
        // selection. Capture it before disabling the editor or awaiting I/O.
        if (!dropRange) remember(state);
        const range = dropRange ? dropRange.cloneRange() : caret(state);
        state.busy = true; state.add.disabled = true;
        const close = document.getElementById('closeModalButton');
        const remove = document.getElementById('deleteTaskButton');
        close.disabled = remove.disabled = true;
        state.editor.inert = true;
        const checklist = document.getElementById('checklistView');
        checklist.inert = true;
        message(state, '画像を保存しています…');
        try {
            if (files.length > 20) throw new Error('画像は一度に20枚まで追加できます。');
            const images = [];
            for (const file of files) images.push(await prepareImage(file));
            if (!state.root.isConnected || !state.options.isCurrent()) return;
            await putMany(images);
            if (!state.root.isConnected || !state.options.isCurrent()) return;
            const style = getComputedStyle(state.editor);
            const available = Math.max(1, state.editor.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight));
            insertBlocks(state, images.map(image => ({type: 'image', id: image.id, width: Math.max(0.01, Math.min(100, image.displayWidth / available * 100)), alt: image.alt})), range);
        } catch (error) { message(state, errorMessage(error)); }
        finally {
            state.busy = false; state.add.disabled = false;
            close.disabled = remove.disabled = false;
            state.editor.inert = false; checklist.inert = false;
            if (state.range && state.root.isConnected) selectRange(state, caret(state));
        }
    }
    function pointRange(event, editor) {
        const position = document.caretPositionFromPoint?.(event.clientX, event.clientY);
        let range;
        if (position) { range = document.createRange(); range.setStart(position.offsetNode, position.offset); range.collapse(true); }
        else range = document.caretRangeFromPoint?.(event.clientX, event.clientY);
        if (!range || !editor.contains(range.startContainer) || range.startContainer.parentElement?.closest('.memoImage')) return null;
        return range;
    }
    function clearDropPreview(state) {
        if (state.dragRaf) cancelAnimationFrame(state.dragRaf);
        state.dragRaf = null; state.dragPointer = null; state.dropRange = null; state.dragTime = null;
        state.dropGuide?.remove(); state.dropGuide = null;
        state.editor.classList.remove('memoDropActive');
    }
    function endImageDrag(state) {
        clearDropPreview(state);
        state.dragged?.classList.remove('memoImageMoving');
        state.dragGhost?.remove(); state.dragGhost = null; state.dragged = null;
    }
    function dropPosition(state, point) {
        const editor = state.editor, modal = editor.closest('.modalContent');
        const bounds = editor.getBoundingClientRect(), viewport = modal.getBoundingClientRect();
        if (point.x < bounds.left || point.x > bounds.right || point.y < viewport.top || point.y > viewport.bottom) return null;
        const y = Math.max(bounds.top + 2, Math.min(bounds.bottom - 2, point.y));
        const target = document.elementFromPoint(point.x, y);
        const image = target?.closest('.memoImage');
        let range = document.createRange(), lineY;
        if (image && editor.contains(image)) {
            const rect = image.getBoundingClientRect();
            if (y < rect.top + rect.height / 2) { range.setStartBefore(image); lineY = rect.top - 4; }
            else { range.setStartAfter(image); lineY = rect.bottom + 4; }
            range.collapse(true);
        } else {
            // Hit testing in line margins can return no caret (or the editor's
            // first offset). Use actual text line rectangles instead of choosing
            // the beginning/end of the whole memo from its midpoint.
            const walker = document.createTreeWalker(editor, NodeFilter.SHOW_TEXT);
            let node, nearest = null;
            while ((node = walker.nextNode())) {
                if (!node.data.replaceAll(CARET_MARK, '') || node.parentElement.closest('.memoImage')) continue;
                const textRange = document.createRange(); textRange.selectNodeContents(node);
                for (const rect of textRange.getClientRects()) {
                    if (!rect.height) continue;
                    const distance = Math.abs(y - (rect.top + rect.bottom) / 2);
                    if (!nearest || distance < nearest.distance) nearest = {node, rect, distance};
                }
            }
            if (nearest) {
                const {node, rect} = nearest;
                const center = (rect.top + rect.bottom) / 2;
                const before = y < center;
                // Find the start/end of this visual line without scanning every
                // character, including wrapped Japanese text and explicit LF.
                const boundary = threshold => {
                    let low = 0, high = node.length;
                    while (low < high) {
                        const mid = (low + high) >>> 1;
                        const probe = document.createRange();
                        probe.setStart(node, mid); probe.setEnd(node, mid + 1);
                        const glyph = probe.getBoundingClientRect();
                        if ((glyph.top + glyph.bottom) / 2 < threshold) low = mid + 1;
                        else high = mid;
                    }
                    return low;
                };
                range.setStart(node, boundary(center + (before ? -1 : 1)));
                range.collapse(true);
                lineY = before ? rect.top - 2 : rect.bottom + 2;
            } else {
                // An empty memo has one unambiguous insertion point.
                if (editor.querySelector('.memoImage')) return null;
                range.selectNodeContents(editor); range.collapse(true);
                lineY = bounds.top + 10;
            }
        }
        if (state.dragged?.contains(range.startContainer)) return null;
        if (lineY < viewport.top + 3 || lineY > viewport.bottom - 3) return null;
        return {range, y: lineY, left: bounds.left + 10, width: Math.max(0, bounds.width - 20)};
    }
    function updateDropPreview(state) {
        if (!state.dragPointer || !state.root.isConnected) return;
        const target = dropPosition(state, state.dragPointer);
        state.dropRange = target?.range || null;
        if (!target) { if (state.dropGuide) state.dropGuide.hidden = true; return; }
        if (!state.dropGuide) {
            const guide = document.createElement('div'); guide.className = 'memoDropIndicator';
            guide.setAttribute('aria-hidden', 'true'); document.body.append(guide); state.dropGuide = guide;
        }
        state.dropGuide.hidden = false;
        Object.assign(state.dropGuide.style, {left: target.left + 'px', top: target.y + 'px', width: target.width + 'px'});
    }
    function scheduleDragPreview(state) {
        if (state.dragRaf) return;
        const tick = now => {
            state.dragRaf = null;
            if (!state.dragPointer || !state.root.isConnected) return;
            const modal = state.editor.closest('.modalContent'), rect = modal.getBoundingClientRect();
            const {x, y} = state.dragPointer;
            const dt = state.dragTime ? Math.min(32, now - state.dragTime) / 16.67 : 1; state.dragTime = now;
            let speed = 0;
            if (x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom) {
                speed = DragMotion.edgeSpeed(y, rect.top, rect.bottom, 64);
            }
            const before = modal.scrollTop;
            if (speed) modal.scrollTop += speed * dt;
            updateDropPreview(state);
            // Continue only while scrolling is possible. Ordinary dragover
            // events restart this coalesced preview when the pointer moves.
            if (speed && modal.scrollTop !== before) state.dragRaf = requestAnimationFrame(tick);
        };
        state.dragRaf = requestAnimationFrame(tick);
    }

    function mount(task, options) {
        release();
        const root = document.getElementById('taskDescriptionView');
        root.replaceChildren();
        const toolbar = document.createElement('div'); toolbar.className = 'memoToolbar';
        const editor = document.createElement('div');
        editor.id = 'memoEditor'; editor.className = 'memoRichEditor'; editor.contentEditable = 'false'; editor.tabIndex = 0;
        editor.setAttribute('role', 'textbox'); editor.setAttribute('aria-label', 'メモ（クリックして編集）'); editor.setAttribute('aria-multiline', 'true');
        const status = document.createElement('div'); status.className = 'memoImageStatus'; status.setAttribute('role', 'status');
        const state = {task, options, root, editor, status, range: null, busy: false}; current = state;
        const file = document.createElement('input'); file.type = 'file'; file.accept = [...TYPES].join(','); file.multiple = true; file.hidden = true;
        const add = button('画像を追加', () => { remember(state); state.picking = true; file.click(); }); state.add = add;
        file.addEventListener('change', () => { state.picking = false; insertFiles(state, [...file.files]); file.value = ''; });
        file.addEventListener('cancel', () => { state.picking = false; });
        toolbar.append(add, file);
        const hint = document.createElement('span'); hint.textContent = '画像をドロップ・貼り付けできます'; hint.className = 'memoImageHint'; toolbar.append(hint);
        root.append(toolbar, editor, status); paint(state);
        editor.addEventListener('click', event => {
            if (event.target.closest('.memoImage')) return;
            clearImageSelection(state);
            const link = event.target.closest('a');
            if (link && editor.contentEditable === 'false') return;
            if (link) event.preventDefault();
            editor.contentEditable = 'true'; editor.focus({preventScroll: true}); remember(state);
        });
        editor.addEventListener('focus', () => { /* Enter starts editing; focus alone permits modal Enter-to-close. */ });
        editor.addEventListener('input', event => {
            if (event.target === editor || !event.target.closest('.memoImage')) changed(state, true);
        });
        ['keyup', 'mouseup'].forEach(type => editor.addEventListener(type, () => remember(state)));
        editor.addEventListener('blur', event => {
            // Image controls retain the current DOM and cursor until editing resumes.
            if (state.busy || state.picking) return;
            try { save(state); } catch (error) { message(state, errorMessage(error)); }
            editor.contentEditable = 'false';
            if (!state.root.contains(event.relatedTarget)) paint(state);
        });
        editor.addEventListener('keydown', event => {
            if (event.target !== editor || event.isComposing || event.keyCode === 229) return;
            if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'a') {
                event.preventDefault(); event.stopPropagation(); clearImageSelection(state);
                const range = document.createRange(); range.selectNodeContents(editor); selectRange(state, range); return;
            }
            if (state.selectedImage && ['ArrowLeft','ArrowRight','ArrowUp','ArrowDown'].includes(event.key) && !event.shiftKey) {
                event.preventDefault();
                const image = state.selectedImage;
                normalizeDom(state);
                const before = ['ArrowLeft','ArrowUp'].includes(event.key);
                const sibling = before ? image.previousSibling : image.nextSibling;
                const range = document.createRange();
                if (isSlot(sibling)) range.setStart(sibling.firstChild, before ? 0 : 1);
                else if (before) range.setStartBefore(image); else range.setStartAfter(image);
                range.collapse(true); clearImageSelection(state); selectRange(state, range); remember(state); return;
            }
            if (!state.selectedImage && ['Delete','Backspace'].includes(event.key)) {
                const content = selectionContent(state);
                if (content) {
                    event.preventDefault(); event.stopPropagation();
                    content.range.deleteContents(); normalizeDom(state);
                    content.range.collapse(true); selectRange(state, content.range); changed(state); return;
                }
            }
            if (state.selectedImage && ['Delete','Backspace'].includes(event.key)) {
                event.preventDefault(); event.stopPropagation();
                const image = state.selectedImage, range = document.createRange(); range.setStartBefore(image); range.collapse(true);
                removeImage(state, image); selectRange(state, range); changed(state); return;
            }
            if (event.ctrlKey && ['z', 'y'].includes(event.key.toLowerCase())) {
                event.preventDefault(); event.stopPropagation();
                options.history(event.key.toLowerCase()); return;
            }
            if (event.key === 'Enter') {
                event.preventDefault(); event.stopPropagation();
                if (editor.contentEditable !== 'true') { selectRange(state, caret(state)); return; }
                document.execCommand('insertText', false, '\n'); followCaret(state);
            }
        });
        editor.addEventListener('copy', event => writeClipboard(event, state, false));
        editor.addEventListener('cut', event => writeClipboard(event, state, true));
        editor.addEventListener('paste', event => pasteContent(event, state));
        const modal = editor.closest('.modalContent'); state.modal = modal;
        // Property handlers replace the previous editor's handlers on rerender.
        modal.ondragover = event => {
            if (event.dataTransfer.types.includes('Files') || state.dragged) {
                event.preventDefault();
                event.dataTransfer.dropEffect = state.dragged ? 'move' : 'copy';
                editor.classList.add('memoDropActive');
                state.dragPointer = {x: event.clientX, y: event.clientY};
                scheduleDragPreview(state);
            }
        };
        modal.ondragleave = event => { if (!modal.contains(event.relatedTarget)) clearDropPreview(state); };
        modal.ondrop = event => {
            const files = [...event.dataTransfer.files];
            if (!files.length && !state.dragged) {
                const text = event.dataTransfer.getData('text/plain');
                if (text && editor.contains(event.target)) {
                    event.preventDefault();
                    selectRange(state, pointRange(event, editor) || caret(state));
                    document.execCommand('insertText', false, text);
                }
                clearDropPreview(state); return;
            }
            event.preventDefault();
            state.dragPointer = {x: event.clientX, y: event.clientY};
            updateDropPreview(state);
            const range = state.dropRange?.cloneRange();
            const moved = state.dragged;
            endImageDrag(state);
            if (!range) return;
            if (moved) {
                if (moved.contains(range.startContainer)) return;
                const parent = moved.parentNode, index = [...parent.childNodes].indexOf(moved);
                if (range.startContainer === parent && [index, index + 1].includes(range.startOffset)) return;
                const separator = moved.nextSibling;
                if (separator?.nodeType === Node.TEXT_NODE && separator.data === "\n") separator.remove();
                const before = DragMotion.capture(editor, '.memoImage', null);
                range.insertNode(moved); normalizeDom(state); selectImage(state, moved); changed(state);
                DragMotion.settle(editor, '.memoImage', null, before);
            } else { insertFiles(state, files, range); }
        };
    }

    document.addEventListener('keydown', event => {
        if (event.key === 'Escape' && current?.dragged) {
            event.preventDefault(); event.stopImmediatePropagation(); endImageDrag(current);
        }
    }, true);
    document.addEventListener('pointerdown', event => {
        if (current && !current.editor.contains(event.target)) clearImageSelection(current);
    });
    const dataUrl = blob => new Promise((resolve, reject) => {
        const reader = new FileReader(); reader.onload = () => resolve(reader.result); reader.onerror = () => reject(reader.error); reader.readAsDataURL(blob);
    });
    async function exportData(data) {
        const result = JSON.parse(JSON.stringify(data));
        const images = [];
        for (const id of referenced(result)) { const row = await get(id); images.push({id, data: await dataUrl(row.blob)}); }
        if (images.length) result.memoAssets = {version: 1, images};
        return result;
    }
    async function importData(data) {
        if (!data || !Array.isArray(data.children)) throw new Error('正しいバックアップファイルではありません。');
        const images = data.memoAssets?.images || [];
        if (!Array.isArray(images)) throw new Error('画像バックアップの形式が正しくありません。');
        const rows = []; const mapping = new Map();
        for (const image of images) {
            if (typeof image.id !== 'string' || mapping.has(image.id) || typeof image.data !== 'string' || image.data.length > MAX_FILE * 1.4) throw new Error('画像バックアップが大きすぎるか、形式が不正です。');
            const match = /^data:(image\/(?:png|jpeg|webp|gif));base64,([A-Za-z0-9+/=\r\n]+)$/.exec(image.data);
            if (!match) throw new Error('画像バックアップの形式が正しくありません。');
            const decoded = atob(match[2]);
            const blob = new Blob([Uint8Array.from(decoded, char => char.charCodeAt(0))], {type: match[1]});
            const row = await prepareImage(new File([blob], '復元画像', {type: blob.type}));
            mapping.set(image.id, row.id); rows.push(row);
        }
        for (const task of data.children) {
            if (!task || !Array.isArray(task.checklist)) throw new Error('タスクの形式が正しくありません。');
            if (!task.memoBlocks) continue;
            if (!Array.isArray(task.memoBlocks)) throw new Error('メモの形式が正しくありません。');
            task.memoBlocks = task.memoBlocks.map(block => {
                if (block.type === 'text' && typeof block.text === 'string') return {type: 'text', text: block.text};
                if (block.type === 'image' && mapping.has(block.id)) return {type: 'image', id: mapping.get(block.id), width: Math.min(100, Math.max(0.01, Number(block.width) || 100)), alt: String(block.alt || '画像')};
                throw new Error('画像を含む完全なJSONバックアップが必要です。');
            });
            task.description = task.memoBlocks.filter(block => block.type === 'text').map(block => block.text).join('');
        }
        if (rows.length) await putMany(rows);
        delete data.memoAssets;
        return data;
    }
    window.MemoImages = {mount, release, collect, exportData, importData, blocks, serialize, referenced, isBusy: () => Boolean(current?.busy)};
})();
