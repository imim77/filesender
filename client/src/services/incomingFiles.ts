import type { FileMeta, ReceivedFile } from './files';

let nextId = 0;
export type Item = {
  id: number;
  sender: string;
  file: FileMeta;
  decide?: (accept: boolean) => void;
  received?: ReceivedFile;
};

let items: Item[] = [];
const listeners = new Set<() => void>();
export function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

function update(next: Item[]) {
  items = next;
  listeners.forEach(listener => listener());
}

export function remove(item: Item) {
  update(items.filter(entry => entry !== item));
}

export function requestConsent(sender: string, file: FileMeta, signal: AbortSignal) {
  if (signal.aborted) return Promise.resolve(false);
  return new Promise<boolean>(resolve => {
    const cancel = () => decide(false);
    function decide(accepted: boolean) {
      signal.removeEventListener('abort', cancel);
      remove(item);
      resolve(accepted);
    }
    const item = { id: ++nextId, sender, file, decide };
    signal.addEventListener('abort', cancel, { once: true });
    update([...items, item]);
  });
}

export function offerDownload(sender: string, file: ReceivedFile) {
  update([...items, { id: ++nextId, sender, file, received: file }]);
}

export const getItems = () => items;
