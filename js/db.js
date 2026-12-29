// Kitaplar tarayıcının kendi deposunda (IndexedDB) durur:
// books = bilgiler, ayraçlar ve kaldığın yer, covers = kapak resimleri, files = PDF'lerin kendisi,
// notes = notlar, days = gün gün okuma süresi ve sayfa sayısı, items = eşitleme kayıtları (sync.js).
let opened;

function open() {
  return opened ??= new Promise((resolve, reject) => {
    const r = indexedDB.open('ceviz', 3);
    r.onupgradeneeded = () => {
      const make = (name, options) => r.result.objectStoreNames.contains(name) || r.result.createObjectStore(name, options);
      make('books', { keyPath: 'id' }); make('covers'); make('files');
      make('notes', { keyPath: 'id' }); make('days', { keyPath: 'day' });
      make('items', { keyPath: 'key' });
    };
    r.onblocked = () => reject(new DOMException('Eski sürüm başka sekmede açık', 'BlockedError'));
    r.onsuccess = () => {
      r.result.onversionchange = () => { r.result.close(); opened = null; };
      resolve(r.result);
    };
    r.onerror = () => reject(r.error);
  }).catch((e) => { opened = null; throw e; });
}

async function run(stores, mode, work) {
  const tx = (await open()).transaction(stores, mode);
  const request = work((name) => tx.objectStore(name));
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve(request?.result);
    tx.onabort = tx.onerror = () => reject(tx.error);
  });
}

export const db = {
  books: () => run(['books'], 'readonly', (s) => s('books').getAll()),
  cover: (id) => run(['covers'], 'readonly', (s) => s('covers').get(id)),
  file: (id) => run(['files'], 'readonly', (s) => s('files').get(id)),
  add: (book, cover, file) => run(['books', 'covers', 'files'], 'readwrite', (s) => {
    s('books').put(book); s('covers').put(cover, book.id); s('files').put(file, book.id);
  }),
  save: (book, cover) => run(['books', 'covers'], 'readwrite', (s) => {
    s('books').put(book); if (cover) s('covers').put(cover, book.id);
  }),
  fileIds: () => run(['files'], 'readonly', (s) => s('files').getAllKeys()),
  saveFile: (id, file) => run(['files'], 'readwrite', (s) => { s('files').put(file, id); }),
  items: () => run(['items'], 'readonly', (s) => s('items').getAll()),
  saveItems: (items) => run(['items'], 'readwrite', (s) => { for (const i of items) s('items').put(i); }),
  notes: () => run(['notes'], 'readonly', (s) => s('notes').getAll()),
  saveNote: (note) => run(['notes'], 'readwrite', (s) => { s('notes').put(note); }),
  dropNote: (id) => run(['notes'], 'readwrite', (s) => { s('notes').delete(id); }),
  days: () => run(['days'], 'readonly', (s) => s('days').getAll()),
  saveDay: (day) => run(['days'], 'readwrite', (s) => { s('days').put(day); }),
  dropDay: (day) => run(['days'], 'readwrite', (s) => { s('days').delete(day); }),
  remove: (id, notes) => run(['books', 'covers', 'files', 'notes'], 'readwrite', (s) => {
    for (const n of notes) s('notes').delete(n);
    for (const n of ['books', 'covers', 'files']) s(n).delete(id);
  }),
};
