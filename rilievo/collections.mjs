import { createPhotoEditor, renderAnnotatedPhoto } from './photo-editor.mjs';
import { projectSvg } from './plan-view.mjs';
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

export function createCollections({ bindAction, getPlan, newPlan, openPlan, validatePlan, announce, laserState, connectLaser, openManualQuote }) {
  const get = id => document.getElementById(id);
  const status = get('collection-status');
  const dialog = get('collections');
  let database;
  let selected = null;
  let activePlan = null;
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

  function attempt(action) {
    return async () => {
      try { await action(); }
      catch (error) { status.textContent = error.message || 'Operazione non riuscita.'; }
    };
  }

  const photoEditor = createPhotoEditor({
    bindAction, share, laserState, connectLaser, openManualQuote, onClose: () => { if (dialog.open) attempt(refresh)(); },
    persist: record => {
      invalidateExport();
      return write(null, [{ ...record, strokes: record.strokes }]);
    }
  });

  function card(label, kind, action, item, token) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'button collection-card';
    const title = document.createElement('strong');
    title.textContent = label;
    const detail = document.createElement('small');
    detail.textContent = kind;
    if (item) {
      button.classList.add('collection-asset');
      const preview = document.createElement('span');
      preview.className = 'collection-preview';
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
      if (item.kind === 'plan') {
        try { showImage(new Blob([projectSvg(item.document.project)], { type: 'image/svg+xml' })); }
        catch { preview.textContent = 'Tavola vuota'; }
      } else {
        showImage(item.original);
        if (item.strokes.length) {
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

  async function refresh() {
    const token = ++renderId;
    const project = selected;
    const store = await db();
    const records = project ? await readItems(project.id) :
      (await query(store.transaction('projects').objectStore('projects').getAll())).sort((a, b) => b.created - a.created);
    if (token !== renderId) return;
    get('collections-title').textContent = project?.name ?? 'Raccolte clienti';
    get('collections-list-view').hidden = Boolean(project);
    get('collection-detail').hidden = !project;
    dialog.classList.toggle('has-assets', Boolean(project));
    get('collection-export').disabled = exporting || !records.length;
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
    const cards = records.map(item => {
      if (!project) return card(item.name, 'Progetto', () => show(item));
      if (item.kind === 'plan') return card(item.document.name, 'Planimetria', () => editPlan(item), item, token);
      return card(item.name, 'Foto', async () => {
        const database = await db();
        const latest = await query(database.transaction('items').objectStore('items').get(item.id));
        if (latest) await photoEditor.open(latest);
      }, item, token);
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
    activePlan = { ...item };
    dialog.close();
  }

  const bind = (id, action) => bindAction(get(id), attempt(action));
  bind('collections-open', () => show());
  bind('collections-close', () => dialog.close());
  bind('collection-back', () => show(null));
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
    const item = record(collection, { kind: 'plan', document: getPlan() });
    await write(null, [item]);
    invalidateExport();
    if (collection === selected && dialog.open) editPlan(item);
  });
  bind('collection-camera', () => get('collection-camera-file').click());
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
  bind('collection-export', async () => {
    const project = selected;
    const startRevision = revision;
    exporting = true;
    get('collection-export').disabled = true;
    status.textContent = 'Preparazione del pacchetto…';
    try {
      const blob = await exportCollection(project, await readItems(project.id));
      if (project !== selected || startRevision !== revision) return;
      const name = project.name.replace(/[<>:"/\\|?*\p{Cc}]/gu, '_') + '.zip';
      prepared = { blob, name };
      get('collection-save').disabled = get('collection-share').disabled = false;
      const mb = new Intl.NumberFormat('it-IT', { maximumFractionDigits: 2 }).format(blob.size / 1000000);
      status.textContent = 'ZIP pronto · ' + (blob.size < 10000 ? Math.ceil(blob.size / 1000) + ' KB' : mb + ' MB');
    } finally {
      exporting = false;
      await refresh();
    }
  });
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
