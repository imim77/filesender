import { useEffect, useState, useSyncExternalStore } from 'react';
import { formatSize } from '../lib/fileSize';
import { cn } from '../lib/utils';
import { getItems, remove, subscribe, type Item } from '../services/incomingFiles';
import type { ReceivedFile } from '../services/files';
import { Button, buttonVariants } from './ui/button';

const pill = 'h-auto min-h-11 min-w-[84px] cursor-pointer rounded-full px-3.5 text-sm tracking-[-.026em] desktop:min-h-[39px] desktop:text-body';
const quiet = cn(pill, 'border-transparent bg-[#eaeaec] font-[450] text-foreground hover:bg-[#dfe0e4]');

function Download({ file }: { file: ReceivedFile }) {
  const [url, setUrl] = useState('');
  useEffect(() => {
    const safeBlob = new Blob([file.blob], { type: 'application/octet-stream' });
    const href = URL.createObjectURL(safeBlob);
    setUrl(href);
    return () => URL.revokeObjectURL(href);
  }, [file]);
  return url && (
    <a className={cn(buttonVariants(), pill)} href={url} download={file.name} aria-label={`Download ${file.name}`}>
      Download
    </a>
  );
}

export function IncomingFile({ item }: { item: Item }) {
  return (
    <div
      className="flex flex-col gap-3 rounded-2xl bg-secondary px-3.5 py-3 inset-ring inset-ring-[#2329420b]
        desktop:flex-row desktop:items-center desktop:gap-4 desktop:px-4"
    >
      <div className="min-w-0 flex-1 space-y-[3px] text-caption tracking-caption wrap-anywhere">
        <p>{item.received ? 'Received from' : 'Incoming file from'} <bdi>{item.sender}</bdi></p>
        <p className="text-base leading-[1.3] tracking-[-.02em] text-foreground"><bdi>{item.file.name}</bdi></p>
        <p className="tabular-nums">{formatSize(item.file.size)}</p>
      </div>
      <div className="grid shrink-0 grid-cols-2 gap-gutter desktop:flex">
        {item.received ? (
          <>
            <Button variant="outline" className={quiet} aria-label={`Dismiss ${item.file.name}`} onClick={() => remove(item)}>Dismiss</Button>
            <Download file={item.received} />
          </>
        ) : (
          <>
            <Button variant="outline" className={quiet} aria-label={`Decline ${item.file.name}`} onClick={() => item.decide?.(false)}>Decline</Button>
            <Button className={pill} aria-label={`Accept ${item.file.name}`} onClick={() => item.decide?.(true)}>Accept</Button>
          </>
        )}
      </div>
    </div>
  );
}

export default function IncomingFiles() {
  const items = useSyncExternalStore(subscribe, getItems, getItems);
  if (!items.length) return null;
  return (
    <section
      aria-label="Incoming files"
      aria-live="polite"
      className="mb-gutter max-h-[45dvh] shrink-0 space-y-gutter overflow-y-auto rounded-panel bg-card p-2.5
        text-muted-foreground [scrollbar-width:thin] xs:p-3.5 desktop:max-h-[35dvh]"
    >
      {items.map(item => (
        <IncomingFile key={item.id} item={item} />
      ))}
    </section>
  );
}
