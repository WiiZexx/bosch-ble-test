import { createPhotoEditor, renderAnnotatedPhoto } from './photo-editor.mjs';
import { projectBounds, projectSvg } from './plan-view.mjs';
import { exportCollection, importCollection } from './collection-archive.mjs';

function openDatabase() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('borin-rilievo-collections', 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore('projects', { keyPath: 'id' });
      request.result.createObjectStore('items', { keyPath: 'id' }).createIndex('collection', 'collection');
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
    request.onblocked = () => reject(new Error('Chiudi le altre schede di Borin Rilievo per aprire le raccolte.'));
  });
}

function query(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

export function createCollections({ bindAction, getPlan, newPlan, openPlan, renameActivePlan, validatePlan, announce, laserState, connectLaser, openManualQuote }) {
  const get = id => document.getElementById(id);
  const status = get('collection-status');
  const dialog = get('collections');
  const options = get('collection-options');
  const rename = get('collection-rename');
  const optionStatus = get('collection-options-status');
  const remove = get('collection-remove');
  const renameSave = get('collection-rename-save');
  const player = get('collection-video-player');
  const video = get('collection-video-source');
  let playingUrl;
  const activeKey = 'borin-rilievo-active-plan';
  let database;
  let selected = null;
  let activePlan = null;
  let editing = null;
  let attaching = false;
  let renderId = 0;
  let revision = 0;
  let prepared = null;
  let exporting = false;
  let previewUrls = [];
  let previewObserver;
  const previewTasks = new WeakMap();
  const db = () => database ??= openDatabase().catch(error => {
    database = null;
    throw error;
  });

  async function write(project, items) {
    const store = await db();
    return new Promise((resolve, reject) => {
      const tx = store.transaction(['projects', 'items'], 'readwrite');
      tx.oncomplete = resolve;
      tx.onabort = () => reject(tx.error ?? new Error('Dati locali non disponibili.'));
      if (project) tx.objectStore('projects').put(project);
      for (const item of items) tx.objectStore('items').put(item);
    });
  }

  async function readItems(id) {
    const store = await db();
    const items = await query(store.transaction('items').objectStore('items').index('collection').getAll(id));
    return items.sort((a, b) => a.created - b.created);
  }

  function readCover(database, id) {
    return new Promise((resolve, reject) => {
      const request = database.transaction('items').objectStore('items').index('collection').openCursor(id);
      request.onerror = () => reject(request.error);
      request.onsuccess = () => {
        const cursor = request.result;
        if (!cursor) return resolve(null);
        const item = cursor.value;
        const plan = item.kind === 'plan' && item.document?.project;
        if ((item.kind === 'photo' && item.original?.size) || (plan && projectBounds(plan))) resolve(item);
        else cursor.continue();
      };
    });
  }

  async function editRecord(storeName, id, change) {
    const database = await db();
    return new Promise((resolve, reject) => {
      const tx = database.transaction(storeName, 'readwrite');
      const store = tx.objectStore(storeName);
      let updated;
      tx.oncomplete = () => resolve(updated);
      tx.onabort = () => reject(tx.error ?? new Error('Dati locali non disponibili.'));
      const request = store.get(id);
      request.onsuccess = () => {
        if (!request.result) return;
        updated = change(request.result);
        if (updated) store.put(updated);
        else store.delete(id);
      };
    });
  }

  function rememberPlan(item) {
    activePlan = item;
    try {
      if (item) sessionStorage.setItem(activeKey, item.id);
      else sessionStorage.removeItem(activeKey);
    } catch { /* The active drawing still works for this session. */ }
  }

  function invalidateExport() {
    revision++;
    prepared = null;
    get('collection-save').disabled = get('collection-share').disabled = true;
  }

  function download(blob, name) {
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = name;
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 30000);
  }

  async function share(blob, name, hint, output = status) {
    try {
      const files = typeof File === 'function' ? [new File([blob], name, { type: blob.type })] : [];
      if (files.length && navigator.share && navigator.canShare?.({ files })) {
        output.textContent = hint;
        await navigator.share({ files });
      } else {
        download(blob, name);
        output.textContent = 'File scaricato. Cercalo nella cartella Download.';
      }
    } catch (error) {
      if (error.name !== 'AbortError') output.textContent = 'Condivisione non riuscita. Puoi salvare il file su dispositivo.';
    }
  }

  function attempt(action, output = status) {
    return async () => {
      try { await action(); }
      catch (error) { output.textContent = error.message || 'Operazione non riuscita.'; }
    };
  }

  const photoEditor = createPhotoEditor({
    bindAction, share, laserState, connectLaser, openManualQuote, onClose: () => { if (dialog.open) attempt(refresh)(); },
    persist: record => {
      invalidateExport();
      return write(null, [{ ...record, strokes: record.strokes }]);
    }
  });

  function card(label, kind, action, item, token, small = false) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'button collection-card';
    const title = document.createElement('strong');
    title.textContent = label;
    const detail = document.createElement('small');
    detail.textContent = kind;
    if (item || small) {
      button.classList.add('collection-asset');
      const preview = document.createElement('span');
      preview.className = 'collection-preview';
      preview.setAttribute('aria-hidden', 'true');
      const showImage = blob => {
        if (token !== renderId) return;
        if (preview.firstChild) URL.revokeObjectURL(preview.firstChild.src);
        const url = URL.createObjectURL(blob);
        previewUrls.push(url);
        const image = document.createElement('img');
        image.alt = '';
        image.loading = 'lazy';
        image.src = url;
        preview.replaceChildren(image);
      };
      if (!item) {
        preview.textContent = '—';
      } else if (item.kind === 'plan') {
        try { showImage(new Blob([projectSvg(item.document.project)], { type: 'image/svg+xml' })); }
        catch { preview.textContent = 'Tavola vuota'; }
      } else if (item.kind === 'video') {
        preview.classList.add('collection-video-preview');
        preview.textContent = '▶';
      } else {
        showImage(item.original);
        if (!small && item.strokes?.length) {
          previewTasks.set(preview, () => renderAnnotatedPhoto(item, 640).then(showImage).catch(() => {}));
          if (previewObserver) previewObserver.observe(preview);
          else previewTasks.get(preview)();
        }
      }
      button.append(preview);
    }
    button.append(title, detail);
    bindAction(button, attempt(action));
    return button;
  }

  function iconButton(label, icon, action) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'button collection-icon';
    button.setAttribute('aria-label', label);
    button.title = label;
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('aria-hidden', 'true');
    const path = document.createElementNS(svg.namespaceURI, 'path');
    path.setAttribute('d', icon);
    svg.append(path);
    button.append(svg);
    bindAction(button, attempt(action));
    return button;
  }

  function itemName(item) {
    return item.kind === 'plan' ? item.document.name : item.name;
  }

  function openOptions(item, project, trigger) {
    if (options.open) return;
    editing = { item, project, trigger, confirming: false, saving: false };
    get('collection-options-title').textContent = project ? 'Opzioni progetto' : 'Opzioni elemento';
    rename.value = itemName(item);
    optionStatus.textContent = '';
    remove.hidden = project;
    remove.textContent = 'Elimina';
    renameSave.disabled = false;
    options.showModal();
  }

  function bindHold(button, action) {
    let press;
    let suppress = false;
    function cancel() {
      clearTimeout(press?.timer);
      press = null;
    }
    button.addEventListener('pointerdown', event => {
      if (event.button > 0) return;
      suppress = false;
      cancel();
      press = { x: event.clientX, y: event.clientY, timer: setTimeout(() => {
        suppress = true;
        cancel();
        action();
      }, 460) };
    });
    button.addEventListener('pointermove', event => {
      if (press && Math.hypot(event.clientX - press.x, event.clientY - press.y) > 9) cancel();
    });
    for (const event of ['pointerup', 'pointercancel', 'pointerleave']) button.addEventListener(event, cancel);
    for (const type of ['pointerup', 'click']) button.addEventListener(type, event => {
      if (!suppress || (type === 'click' && !event.detail && !event.pointerType)) return;
      event.preventDefault();
      event.stopImmediatePropagation();
    }, true);
    button.addEventListener('contextmenu', event => {
      event.preventDefault();
      cancel();
      suppress = true;
      action();
    });
  }

  const moreIcon = 'M5 12h.01M12 12h.01M19 12h.01';
  const downloadIcon = 'M12 3v12m-5-5 5 5 5-5M4 16v4h16v-4';
  const shareIcon = 'M12 15V3m-4 4 4-4 4 4M8 11H5v10h14V11h-3';

  function itemTile(item, token, action) {
    const tile = document.createElement('div');
    tile.className = 'collection-tile';
    const kinds = { plan: 'Planimetria', photo: 'Foto', video: 'Video' };
    const button = card(itemName(item), kinds[item.kind], action, item, token);
    const show = () => openOptions(item, false, button);
    bindHold(button, show);
    tile.append(button, iconButton('Opzioni · ' + itemName(item), moreIcon, show));
    return tile;
  }

  function projectRow(project, cover, token) {
    const row = document.createElement('div');
    row.className = 'collection-row';
    const button = card(project.name, 'Progetto', () => show(project), cover, token, true);
    button.classList.add('collection-cover');
    row.append(button,
      iconButton('Scarica · ' + project.name, downloadIcon, async () => {
        const file = await prepareExport(project);
        if (file) download(file.blob, file.name);
      }),
      iconButton('Condividi · ' + project.name, shareIcon, async () => {
        if (prepared?.projectId === project.id) return share(prepared.blob, prepared.name, 'Scegli una destinazione nel menu Apple.');
        if (await prepareExport(project)) status.textContent = 'ZIP pronto. Tocca di nuovo Condividi per aprire il menu Apple.';
      }),
      iconButton('Opzioni · ' + project.name, moreIcon, () => openOptions(project, true, button)));
    return row;
  }

  async function refresh() {
    const token = ++renderId;
    const project = selected;
    const store = await db();
    const records = project ? await readItems(project.id) :
      (await query(store.transaction('projects').objectStore('projects').getAll())).sort((a, b) => b.created - a.created);
    const covers = project ? [] : await Promise.all(records.map(record => readCover(store, record.id)));
    if (token !== renderId) return;
    get('collections-title').textContent = project?.name ?? 'Raccolte clienti';
    get('collections-list-view').hidden = Boolean(project);
    get('collection-detail').hidden = !project;
    dialog.classList.toggle('has-assets', Boolean(project));
    get('collection-export').disabled = exporting || !records.length;
    const attach = get('collection-current');
    attach.textContent = activePlan?.collection === project?.id && activePlan
      ? 'Apri tavola già nel progetto' : 'Aggiungi tavola aperta';
    attach.disabled = attaching || Boolean(activePlan && activePlan.collection !== project?.id);
    attach.title = attach.disabled && !attaching ? 'La tavola aperta appartiene a un altro progetto.' : '';
    const list = get(project ? 'collection-assets' : 'collection-list');
    previewObserver?.disconnect();
    previewObserver = typeof IntersectionObserver === 'function' ? new IntersectionObserver(entries => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        previewObserver?.unobserve(entry.target);
        previewTasks.get(entry.target)?.();
        previewTasks.delete(entry.target);
      }
    }, { root: list, rootMargin: '100px' }) : null;
    for (const url of previewUrls) URL.revokeObjectURL(url);
    previewUrls = [];
    const cards = records.map((item, index) => {
      if (!project) return projectRow(item, covers[index], token);
      if (item.kind === 'plan') return itemTile(item, token, () => editPlan(item));
      return itemTile(item, token, async () => {
        const database = await db();
        const latest = await query(database.transaction('items').objectStore('items').get(item.id));
        if (latest?.kind === 'video') {
          playingUrl = URL.createObjectURL(latest.original);
          video.src = playingUrl;
          get('collection-video-title').textContent = latest.name;
          player.showModal();
        } else if (latest) await photoEditor.open(latest);
      });
    });
    if (!cards.length) {
      const empty = document.createElement('p');
      empty.textContent = project ? 'Aggiungi una planimetria o una foto.' : 'Inserisci il nome del cliente per iniziare.';
      cards.push(empty);
    }
    list.replaceChildren(...cards);
  }

  async function show(project = selected) {
    if (selected?.id !== project?.id) {
      invalidateExport();
      get('collection-assets').scrollTop = 0;
      get('collection-list').scrollTop = 0;
    }
    selected = project;
    status.textContent = '';
    if (!dialog.open) dialog.showModal();
    await refresh();
  }

  function record(collection, data) {
    return { ...data, id: crypto.randomUUID(), collection: collection.id, created: Date.now() };
  }

  function editPlan(item) {
    openPlan(item.document);
    rememberPlan({ ...item });
    dialog.close();
  }

  const bind = (id, action) => bindAction(get(id), attempt(action));
  bind('collections-open', () => show());
  bind('collections-close', () => dialog.close());
  bind('collection-back', () => show(null));
  let backdropPress;
  const outside = event => {
    const { left, right, top, bottom } = dialog.getBoundingClientRect();
    return event.target === dialog && (event.clientX < left || event.clientX > right || event.clientY < top || event.clientY > bottom);
  };
  dialog.addEventListener('pointerdown', event => { backdropPress = event.button === 0 && outside(event) ? event.pointerId : null; });
  dialog.addEventListener('pointerup', event => {
    if (backdropPress === event.pointerId && outside(event)) dialog.close();
    backdropPress = null;
  });
  dialog.addEventListener('pointercancel', () => { backdropPress = null; });
  bind('collection-options-close', () => options.close());
  options.addEventListener('close', () => {
    editing?.trigger.focus({ preventScroll: true });
    editing = null;
  });
  rename.addEventListener('keydown', event => { if (event.key === 'Enter') renameSave.click(); });
  function optionAction(button, action) {
    bindAction(button, attempt(async () => {
      const current = editing;
      if (!current || current.saving) return;
      current.saving = true;
      try { await action(current); }
      finally { current.saving = false; }
    }, optionStatus));
  }
  optionAction(renameSave, async ({ item, project }) => {
    const name = rename.value.trim();
    if (!name) {
      optionStatus.textContent = 'Scrivi un nome.';
      return;
    }
    const updated = await editRecord(project ? 'projects' : 'items', item.id, latest =>
      latest.kind === 'plan' ? { ...latest, document: { ...latest.document, name } } : { ...latest, name });
    if (!updated) throw new Error('Elemento non disponibile.');
    if (project && selected?.id === item.id) selected = updated;
    if (!project && activePlan?.id === item.id) {
      rememberPlan(updated);
      renameActivePlan(name);
    }
    invalidateExport();
    options.close();
    await refresh();
    status.textContent = 'Nome aggiornato.';
  });
  optionAction(remove, async current => {
    if (current.project) return;
    if (!current.confirming) {
      current.confirming = true;
      optionStatus.textContent = 'Eliminare “' + itemName(current.item) + '” dalla raccolta?';
      remove.textContent = 'Conferma eliminazione';
      renameSave.disabled = true;
      return;
    }
    const id = current.item.id;
    const oldActive = activePlan?.id === id ? activePlan : null;
    if (oldActive) rememberPlan(null);
    try { await editRecord('items', id, () => null); }
    catch (error) {
      if (oldActive && !activePlan) rememberPlan(oldActive);
      throw error;
    }
    invalidateExport();
    options.close();
    await refresh();
    status.textContent = 'Elemento eliminato.';
  });
  bind('collection-create', async () => {
    const input = get('collection-name');
    const name = input.value.trim().slice(0, 60);
    if (!name) {
      status.textContent = 'Inserisci il nome del cliente.';
      input.focus({ preventScroll: true });
      return;
    }
    const project = { id: crypto.randomUUID(), name, created: Date.now() };
    await write(project, []);
    input.value = '';
    await show(project);
    status.textContent = 'Progetto creato su questo iPad.';
  });
  bind('collection-plan', async () => {
    const collection = selected;
    const items = await readItems(collection.id);
    if (collection !== selected) return;
    const item = record(collection, { kind: 'plan', document: newPlan('Planimetria ' + (items.filter(item => item.kind === 'plan').length + 1)) });
    await write(null, [item]);
    invalidateExport();
    if (collection === selected && dialog.open) editPlan(item);
  });
  bind('collection-current', async () => {
    const collection = selected;
    if (!collection || attaching) return;
    if (activePlan) {
      if (activePlan.collection === collection.id) dialog.close();
      return;
    }
    attaching = true;
    const button = get('collection-current');
    button.disabled = true;
    try {
      const item = record(collection, { kind: 'plan', document: getPlan() });
      await write(null, [item]);
      rememberPlan(item);
      invalidateExport();
      if (collection.id === selected?.id && dialog.open) dialog.close();
    } finally {
      attaching = false;
      if (dialog.open) await refresh();
    }
  });
  bind('collection-camera', () => get('collection-camera-file').click());
  let videoCollection;
  bind('collection-video', () => {
    videoCollection = selected;
    get('collection-video-file').click();
  });
  bind('collection-video-close', () => player.close());
  player.addEventListener('close', () => {
    video.pause();
    video.removeAttribute('src');
    video.load();
    if (playingUrl) URL.revokeObjectURL(playingUrl);
    playingUrl = null;
  });
  get('collection-video-file').addEventListener('change', attempt(async () => {
    const input = get('collection-video-file');
    const file = input.files[0];
    input.value = '';
    const collection = videoCollection;
    videoCollection = null;
    if (!collection || !file) return;
    const knownVideos = { mov: 'video/quicktime', mp4: 'video/mp4', m4v: 'video/x-m4v', webm: 'video/webm' };
    const extension = file.name.split('.').at(-1).toLowerCase();
    const type = file.type.startsWith('video/') ? file.type : knownVideos[extension];
    if (!type || !file.size) throw new Error('Seleziona un video valido.');
    status.textContent = 'Salvataggio del video…';
    const item = record(collection, { kind: 'video', name: file.name || 'Video', original: file.slice(0, file.size, type) });
    try { await write(null, [item]); }
    catch (error) {
      if (error.name === 'QuotaExceededError') throw new Error('Spazio insufficiente per salvare questo video.');
      // Some iPad camera files must be copied out of their temporary storage before IndexedDB can keep them.
      item.original = new Blob([await file.arrayBuffer()], { type });
      await write(null, [item]);
    }
    invalidateExport();
    if (collection.id === selected?.id && dialog.open) {
      await refresh();
      status.textContent = 'Video salvato nel progetto.';
    }
  }));
  bind('collection-gallery', () => get('collection-gallery-file').click());
  for (const id of ['collection-camera-file', 'collection-gallery-file']) {
    get(id).addEventListener('change', attempt(async () => {
      const input = get(id);
      const files = [...input.files];
      input.value = '';
      if (!selected || !files.length) return;
      const collection = selected;
      const items = [];
      for (const file of files) {
        if (file.type && !file.type.startsWith('image/')) throw new Error('Seleziona un file immagine.');
        const original = new Blob([await file.arrayBuffer()], { type: file.type });
        items.push(record(collection, { kind: 'photo', name: file.name || 'Foto.jpg', original, strokes: [] }));
      }
      await write(null, items);
      invalidateExport();
      if (collection !== selected || !dialog.open) return;
      await refresh();
      status.textContent = 'Foto salvate su questo iPad.';
      if (items.length === 1) await photoEditor.open(items[0]);
    }));
  }
  bind('collection-import', () => get('collection-file').click());
  get('collection-file').addEventListener('change', attempt(async () => {
    const input = get('collection-file');
    const file = input.files[0];
    input.value = '';
    if (!file) return;
    status.textContent = 'Apertura del pacchetto…';
    const restored = await importCollection(file, validatePlan);
    const project = { id: crypto.randomUUID(), name: restored.name, created: Date.now() };
    await write(project, restored.items.map(item => record(project, item)));
    await show(project);
    status.textContent = 'Progetto recuperato dal file ZIP.';
  }));
  async function prepareExport(project) {
    if (!project || exporting) return null;
    if (prepared?.projectId === project.id) return prepared;
    const startRevision = revision;
    exporting = true;
    get('collection-export').disabled = true;
    status.textContent = 'Preparazione del pacchetto…';
    try {
      const blob = await exportCollection(project, await readItems(project.id));
      if (startRevision !== revision) return null;
      const name = project.name.replace(/[<>:"/\\|?*\p{Cc}]/gu, '_') + '.zip';
      prepared = { blob, name, projectId: project.id };
      if (selected?.id === project.id) get('collection-save').disabled = get('collection-share').disabled = false;
      const mb = new Intl.NumberFormat('it-IT', { maximumFractionDigits: 2 }).format(blob.size / 1000000);
      status.textContent = 'ZIP pronto · ' + (blob.size < 10000 ? Math.ceil(blob.size / 1000) + ' KB' : mb + ' MB');
      return prepared;
    } finally {
      exporting = false;
      if (selected?.id === project.id) await refresh();
    }
  }
  bind('collection-export', () => prepareExport(selected));
  bind('collection-save', () => {
    if (!prepared) return;
    download(prepared.blob, prepared.name);
    status.textContent = 'Download avviato. Cerca il file in File → Download.';
  });
  bind('collection-share', () => {
    if (prepared) return share(prepared.blob, prepared.name, 'Scegli una destinazione nel menu Apple.');
  });
  get('collection-name').addEventListener('keydown', event => {
    if (event.key === 'Enter') get('collection-create').click();
  });
  get('collection-name').addEventListener('pointerup', event => {
    if (event.pointerType === 'pen' && event.button <= 0) get('collection-name').focus({ preventScroll: true });
  });

  return {
    open: attempt(show),
    async restore() {
      let id;
      try { id = sessionStorage.getItem(activeKey); } catch { return; }
      if (!id) return;
      const database = await db();
      const item = await query(database.transaction('items').objectStore('items').get(id));
      rememberPlan(item?.kind === 'plan' ? item : null);
      if (activePlan) openPlan(activePlan.document);
    },
    updateLaser: photoEditor.updateLaser,
    receiveMeasurement: photoEditor.receiveMeasurement,
    savePlan(document) {
      if (!activePlan) return false;
      invalidateExport();
      activePlan = { ...activePlan, document };
      write(null, [activePlan]).catch(error => announce('Salvataggio nella raccolta non riuscito. ' + error.message));
      return true;
    }
  };
}
