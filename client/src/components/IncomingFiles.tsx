import { useEffect, useState, useSyncExternalStore } from 'react';
import { getItems, remove, subscribe } from '../services/incomingFiles';
import type { ReceivedFile } from '../services/files';
import { Button } from './ui/button';

function Download({ file }: { file: ReceivedFile }) {
  const [url, setUrl] = useState('');
  useEffect(() => {
    const safeBlob = new Blob([file.blob], { type: 'application/octet-stream' });
    const href = URL.createObjectURL(safeBlob);
    setUrl(href);
    return () => URL.revokeObjectURL(href);
  }, [file]);
  return url && <a className="text-sm font-medium underline" href={url} download={file.name}>Download</a>;
}

export default function IncomingFiles() {
  const items = useSyncExternalStore(subscribe, getItems);
  if (!items.length) return null;
  return (
    <section aria-live="polite" className="mx-4 max-h-[35dvh] shrink-0 overflow-y-auto md:mx-6">
      {items.map(item => (
        <div key={item.id} className="mt-2 flex flex-wrap items-center gap-3 rounded-xl border bg-card p-4 shadow-sm">
          <div className="min-w-0 flex-1 basis-48 break-all">
            <p className="text-sm text-muted-foreground">
              {item.received ? 'Received from' : 'Incoming file from'} <bdi>{item.sender}</bdi>
            </p>
            <p className="font-medium"><bdi>{item.file.name}</bdi> ({item.file.size.toLocaleString()} bytes)</p>
          </div>
          {item.received ? (
            <>
              <Download file={item.received} />
              <Button variant="outline" onClick={() => remove(item)}>Dismiss</Button>
            </>
          ) : (
            <>
              <Button variant="outline" onClick={() => item.decide?.(false)}>Decline</Button>
              <Button onClick={() => item.decide?.(true)}>Accept</Button>
            </>
          )}
        </div>
      ))}
    </section>
  );
}
