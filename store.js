// Projects and their images, kept in the browser's IndexedDB (on this device only).
// projects: { id, name, created, updated, thumb, state }
// images:   { id, project, type, buf }

let dbPromise = null;

function db() {
  dbPromise ??= new Promise((resolve, reject) => {
    const req = indexedDB.open('stencil-print', 1);
    req.onupgradeneeded = () => {
      req.result.createObjectStore('projects', { keyPath: 'id' });
      req.result.createObjectStore('images', { keyPath: 'id' }).createIndex('project', 'project');
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}

async function run(stores, mode, fn) {
  const d = await db();
  return new Promise((resolve, reject) => {
    const tx = d.transaction(stores, mode);
    let result;
    tx.oncomplete = () => resolve(result);
    tx.onerror = tx.onabort = () => reject(tx.error ?? new Error('Storage failed'));
    fn(tx, v => { result = v; });
  });
}
const get = (req, done) => { req.onsuccess = () => done(req.result); };

export const store = {
  listProjects: () => run('projects', 'readonly', (tx, done) => get(tx.objectStore('projects').getAll(), done)),
  getProject: id => run('projects', 'readonly', (tx, done) => get(tx.objectStore('projects').get(id), done)),
  putProject: p => run('projects', 'readwrite', tx => { tx.objectStore('projects').put(p); }),
  putImage: img => run('images', 'readwrite', tx => { tx.objectStore('images').put(img); }),
  getImages: project => run('images', 'readonly', (tx, done) => get(tx.objectStore('images').index('project').getAll(project), done)),
  deleteProject: id => run(['projects', 'images'], 'readwrite', tx => {
    tx.objectStore('projects').delete(id);
    const req = tx.objectStore('images').index('project').openKeyCursor(IDBKeyRange.only(id));
    req.onsuccess = () => {
      const c = req.result;
      if (c) { tx.objectStore('images').delete(c.primaryKey); c.continue(); }
    };
  }),
};

export const newId = () => crypto.randomUUID?.() ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
