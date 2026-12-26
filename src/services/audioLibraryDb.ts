export interface SavedAudioClip {
  id: string;
  name: string;
  mimeType: string;
  sizeBytes: number;
  blob: Blob;
  echoAmount: number;
  emotionWarmth: number;
  speed: number;
  createdAt: number;
}

const DB_NAME = 'ufuq_audio_library_db';
const DB_VERSION = 1;
const STORE_NAME = 'clips';

function openLibraryDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        const store = db.createObjectStore(STORE_NAME, { keyPath: 'id' });
        store.createIndex('createdAt', 'createdAt', { unique: false });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('Failed to open audio library DB'));
  });
}

export async function saveAudioClip(
  clip: Omit<SavedAudioClip, 'id' | 'createdAt' | 'sizeBytes'>,
): Promise<SavedAudioClip> {
  const db = await openLibraryDb();
  const record: SavedAudioClip = {
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    name: clip.name.trim() || 'Audio Clip',
    mimeType: clip.mimeType || clip.blob.type || 'audio/wav',
    sizeBytes: clip.blob.size,
    blob: clip.blob,
    echoAmount: clip.echoAmount,
    emotionWarmth: clip.emotionWarmth,
    speed: clip.speed,
    createdAt: Date.now(),
  };

  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    tx.objectStore(STORE_NAME).put(record);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('Failed to save clip'));
  });
  db.close();
  return record;
}

export async function listAudioClips(): Promise<SavedAudioClip[]> {
  const db = await openLibraryDb();
  const rows = await new Promise<SavedAudioClip[]>((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readonly');
    const req = tx.objectStore(STORE_NAME).getAll();
    req.onsuccess = () => resolve((req.result as SavedAudioClip[]) ?? []);
    req.onerror = () => reject(req.error ?? new Error('Failed to load audio library'));
  });
  db.close();
  return rows.sort((a, b) => b.createdAt - a.createdAt);
}

export async function deleteAudioClip(id: string): Promise<void> {
  const db = await openLibraryDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    tx.objectStore(STORE_NAME).delete(id);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('Failed to delete clip'));
  });
  db.close();
}

export function formatClipSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}
