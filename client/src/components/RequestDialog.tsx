import { useEffect, useRef, useSyncExternalStore } from 'react';
import { clsx } from 'clsx';
import { formatSize } from '../lib/fileSize';
import { getItems, subscribe } from '../services/incomingFiles';

// A request can appear under a finger that is about to tap something else, including
// the buttons of the previous request.
const IGNORE_TAPS_MS = 400;

const button = 'min-h-[52px] cursor-pointer rounded-full px-4 py-2 text-[17px] leading-[1.2] tracking-[-.02em] transition-colors duration-180 motion-reduce:transition-none';

export default function RequestDialog() {
  const requests = useSyncExternalStore(subscribe, getItems, getItems).filter(item => !item.received);
  const request = requests[0];
  const id = request?.id;
  const dialog = useRef<HTMLDialogElement>(null);
  const shownAt = useRef(0);

  function show() {
    if (!dialog.current?.open) dialog.current?.showModal();
    // Not on a button, so that a key pressed at this moment does not answer the request.
    dialog.current?.focus();
  }

  useEffect(() => {
    if (id === undefined) return dialog.current?.close();
    shownAt.current = performance.now();
    show();
  }, [id]);

  function answer(accept: boolean) {
    if (performance.now() - shownAt.current < IGNORE_TAPS_MS) return;
    request?.decide?.(accept);
  }

  return (
    <dialog
      ref={dialog}
      role="alertdialog"
      aria-labelledby="request-title"
      aria-describedby="request-file"
      tabIndex={-1}
      className="m-auto w-[min(400px,100vw-44px)] max-w-none overflow-visible bg-transparent outline-none
        backdrop:bg-[#14151a66] backdrop:transition-opacity backdrop:duration-220 starting:backdrop:opacity-0 motion-reduce:backdrop:transition-none"
      onCancel={event => event.preventDefault()}
      // Browsers may close a dialog on a repeated Escape or back gesture even so.
      onClose={() => { if (request) show(); }}
    >
      {request && (
        <div
          key={id}
          className="flex max-h-[calc(100dvh-32px)] flex-col rounded-[28px] bg-card p-4.5 pt-6.5 text-center text-muted-foreground shadow-[0_20px_60px_#14151a40]
            transition-[opacity,scale] duration-260 ease-[cubic-bezier(.22,1,.36,1)] starting:scale-90 starting:opacity-0 motion-reduce:transition-none"
        >
          <h2 id="request-title" className="px-2 text-[25px] leading-[1.15] tracking-[-.035em] wrap-anywhere text-balance text-foreground">
            <bdi>{request.sender}</bdi> wants to send you a file
          </h2>
          <div id="request-file" className="mt-4 min-h-0 overflow-y-auto rounded-2xl bg-background px-4 py-3">
            <p className="text-base leading-[1.3] tracking-[-.02em] wrap-anywhere text-foreground"><bdi>{request.file.name}</bdi></p>
            <p className="mt-0.5 text-caption tabular-nums">{formatSize(request.file.size)}</p>
          </div>
          <div className="mt-4 grid flex-none grid-cols-2 gap-2">
            <button type="button" className={clsx(button, 'bg-[#eaeaec] font-[450] text-foreground hover:bg-[#dfe0e4]')} onClick={() => answer(false)}>Decline</button>
            <button type="button" className={clsx(button, 'bg-primary font-medium text-primary-foreground hover:bg-[#404453]')} onClick={() => answer(true)}>Accept</button>
          </div>
          {requests.length > 1 && <p className="mt-3 text-caption">{requests.length - 1} more waiting</p>}
        </div>
      )}
    </dialog>
  );
}
