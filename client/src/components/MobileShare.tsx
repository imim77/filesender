import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { ArrowUpRight, File as FileIcon, Plus, X } from 'lucide-react';
import { clsx } from 'clsx';
import { formatSize } from '../lib/fileSize';
import { getItems, subscribe, type Item } from '../services/incomingFiles';
import type { ClientInfo } from '../services/signaling';
import type { WebRTCControllerSnapshot } from '../services/webrtccontroller';
import { deviceLabel } from '../utilis/uaNames';
import DeviceIcon from './DeviceIcon';
import { EmptyState } from './DeviceList';
import { IncomingFile } from './IncomingFiles';
import TransferProgress, { endedText, splitTransfer } from './TransferProgress';

// Files that were chosen but not sent yet. There is no peer while another device is being chosen for them.
export type Draft = { peer?: ClientInfo; files: File[] };

type MobileShareProps = {
  state: WebRTCControllerSnapshot;
  device: string;
  draft: Draft | null;
  onDraftChange: (draft: Draft | null) => void;
  onSendFiles: (peerId: string, files: File[]) => void;
  onCancel: (peerId: string) => void;
};

const nameOf = (peer: ClientInfo) => peer.alias || 'Unnamed device';
const modelOf = (peer: ClientInfo) => deviceLabel(peer.deviceModel || peer.deviceType || 'Unknown device');
const countOf = (files: File[]) => files.length === 1 ? '1 file' : `${files.length} files`;
const keyOf = (file: File) => `${file.name}/${file.size}/${file.lastModified}`;

const heading = 'px-1.5 text-[22px] leading-[1.25] tracking-[-.035em] text-foreground';
const scrollArea = 'min-h-0 overflow-y-auto overscroll-contain [scrollbar-width:none]';
const bigButton = `min-h-[54px] w-full cursor-pointer rounded-full px-5 py-2 text-[17px] leading-[1.2] tracking-[-.02em]
  wrap-anywhere transition-colors duration-180 motion-reduce:transition-none
  disabled:cursor-default disabled:bg-muted disabled:text-muted-foreground`;
const primary = 'bg-primary font-medium text-primary-foreground enabled:hover:bg-[#404453]';
const quiet = 'bg-[#eaeaec] font-[450] text-foreground enabled:hover:bg-[#dfe0e4]';
const roundButton = 'grid size-11 flex-none cursor-pointer place-items-center rounded-full';

function Identity({ alias, device }: { alias: string; device: string }) {
  return (
    <header
      className="relative grid min-h-0 flex-1 content-center justify-items-center px-5 text-center [container-type:size]
        before:absolute before:inset-0 before:bg-dots before:bg-size-[14px_14px]
        before:mask-[radial-gradient(closest-side,black_20%,transparent)]"
    >
      <DeviceIcon
        model={device}
        width="w-[clamp(0px,calc((100cqh-120px)*.75),96px)] transition-[width,opacity] duration-200 motion-reduce:transition-none
          [@container(height<190px)]:w-0 [@container(height<190px)]:opacity-0"
      />
      <h1 className="relative text-[clamp(27px,16cqh,42px)] leading-[1.08] tracking-[-.05em] wrap-anywhere">
        <span className="mt-[clamp(0px,7cqh,18px)] mb-0.5 block text-base/[1.35] tracking-[-.016em] text-sidebar-foreground">You're visible as</span>
        {' '}{alias}
      </h1>
      <a
        className="absolute top-2 right-5 flex min-h-11 items-center gap-1 text-[13px] tracking-caption text-sidebar-foreground"
        href="https://github.com/imim77/filesender#readme"
        target="_blank"
        rel="noopener noreferrer"
      >
        About <span className="sr-only">project</span> <ArrowUpRight size={14} aria-hidden />
      </a>
    </header>
  );
}

// The sheet follows the height of its content, so that it can rise and fall with a transition.
function Sheet({ view, children }: { view: string; children: ReactNode }) {
  const sheet = useRef<HTMLElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const shownView = useRef(view);
  const [height, setHeight] = useState<number>();

  useEffect(() => {
    const observer = new ResizeObserver(() => setHeight(content.current?.offsetHeight));
    observer.observe(content.current!);
    return () => observer.disconnect();
  }, []);

  // A new view can remove the focused button. Keep the focus in the sheet then.
  useEffect(() => {
    if (shownView.current === view) return;
    shownView.current = view;
    if (document.activeElement === document.body) sheet.current?.focus({ preventScroll: true });
  }, [view]);

  return (
    <section
      ref={sheet}
      tabIndex={-1}
      aria-label="Share files"
      className="flex-none overflow-hidden rounded-t-[30px] bg-card text-muted-foreground shadow-[0_-6px_24px_#2329420d] outline-none
        transition-[height] duration-420 ease-[cubic-bezier(.22,1,.36,1)] motion-reduce:transition-none"
      style={{ height }}
    >
      <div ref={content} className="@container mx-auto flex max-h-[calc(100dvh-130px)] max-w-[560px] flex-col px-4 py-5">
        {children}
      </div>
    </section>
  );
}

function Requests({ items }: { items: Item[] }) {
  return items.map(({ id, sender, file, decide }) => (
    <div key={id} className="not-first:mt-5 not-first:border-t not-first:pt-5">
      <h2 className={clsx(heading, 'wrap-anywhere')}><bdi>{sender}</bdi> wants to send you a file</h2>
      <p className="mt-2.5 px-1.5 text-[18px] leading-[1.25] tracking-[-.027em] wrap-anywhere text-foreground"><bdi>{file.name}</bdi></p>
      <p className="mt-0.5 px-1.5 text-caption tabular-nums">{formatSize(file.size)}</p>
      <div className="mt-4.5 grid grid-cols-2 gap-2">
        <button type="button" className={clsx(bigButton, quiet)} aria-label={`Decline ${file.name}`} onClick={() => decide?.(false)}>Decline</button>
        <button type="button" className={clsx(bigButton, primary)} aria-label={`Accept ${file.name}`} onClick={() => decide?.(true)}>Accept</button>
      </div>
    </div>
  ));
}

function Thumbnail({ file }: { file: File }) {
  const [url, setUrl] = useState('');
  useEffect(() => {
    if (!file.type.startsWith('image/')) return;
    const href = URL.createObjectURL(file);
    setUrl(href);
    return () => {
      setUrl('');
      URL.revokeObjectURL(href);
    };
  }, [file]);
  return (
    <span className="grid size-12 flex-none place-items-center overflow-hidden rounded-xl border border-[#2329421a] bg-[#f1f2f6] text-primary" aria-hidden>
      {url
        ? <img className="size-full object-cover" src={url} alt="" loading="lazy" decoding="async" onError={() => setUrl('')} />
        : <FileIcon size={22} strokeWidth={1.6} />}
    </span>
  );
}

export default function MobileShare({ state, device, draft, onDraftChange, onSendFiles, onCancel }: MobileShareProps) {
  const { peers, connectionStatus, peerConnectionState, transfers, myName } = state;
  const items = useSyncExternalStore(subscribe, getItems, getItems);
  const requests = items.filter(item => !item.received);
  const received = items.filter(item => item.received);
  const inputRef = useRef<HTMLInputElement>(null);
  const pickingFor = useRef<ClientInfo>(undefined);
  const [selectedId, setSelectedId] = useState('');

  const isReady = (peer: ClientInfo) => peerConnectionState[peer.id] === 'connected';
  const selected = peers.find(peer => peer.id === selectedId) ?? peers[0];
  const view = requests.length ? 'requests' : draft?.peer ? 'review' : 'send';

  function pickFiles(peer: ClientInfo) {
    pickingFor.current = peer;
    inputRef.current?.click();
  }

  function addFiles(files: File[]) {
    const peer = pickingFor.current;
    if (!peer || !files.length) return;
    const previous = draft?.peer?.id === peer.id ? draft.files : [];
    const known = new Set(previous.map(keyOf));
    onDraftChange({ peer, files: [...previous, ...files.filter(file => !known.has(keyOf(file)))] });
    setSelectedId(peer.id);
  }

  function renderReview(chosen: ClientInfo, files: File[]) {
    const online = peers.find(peer => peer.id === chosen.id);
    const peer = online ?? chosen;
    const ready = online && isReady(online);
    const size = formatSize(files.reduce((sum, file) => sum + file.size, 0));
    return (
      <>
        <div className="flex items-center gap-3 pb-3 pl-1.5">
          <DeviceIcon model={modelOf(peer)} width="w-11" />
          <h2 className="min-w-0 flex-1 text-[18px] leading-[1.2] tracking-[-.027em] wrap-anywhere text-foreground">
            <span className="block text-caption tracking-caption text-muted-foreground">{online ? 'Send to' : 'Not connected'}</span> {nameOf(peer)}
          </h2>
          <button type="button" className={clsx(roundButton, 'bg-[#f1f2f6] text-foreground')} aria-label="Discard files and go back" onClick={() => onDraftChange(null)}>
            <X size={18} aria-hidden />
          </button>
        </div>
        <div className={scrollArea}>
          <ul aria-label="Chosen files">
            {files.map(file => (
              <li key={keyOf(file)} className="flex min-h-[62px] items-center gap-3 pl-1.5">
                <Thumbnail file={file} />
                <div className="min-w-0 flex-1 tracking-caption">
                  <p className="truncate text-body text-foreground">{file.name}</p>
                  <p className="text-caption tabular-nums">{formatSize(file.size)}</p>
                </div>
                <button
                  type="button"
                  className={roundButton}
                  aria-label={`Remove ${file.name}`}
                  onClick={() => {
                    const rest = files.filter(entry => entry !== file);
                    onDraftChange(rest.length ? { peer, files: rest } : null);
                  }}
                >
                  <X size={18} aria-hidden />
                </button>
              </li>
            ))}
          </ul>
          <button
            type="button"
            className="flex min-h-[62px] w-full cursor-pointer items-center gap-3 rounded-2xl pl-1.5 text-left text-body text-foreground -outline-offset-3"
            onClick={() => pickFiles(peer)}
          >
            <span className="grid size-12 flex-none place-items-center rounded-xl inset-ring-[1.5px] inset-ring-[#c9ccd5]"><Plus size={22} strokeWidth={1.6} aria-hidden /></span>
            Add more
          </button>
        </div>
        <div className="pt-3.5">
          <button
            type="button"
            className={clsx(bigButton, primary)}
            disabled={online && !ready}
            onClick={() => {
              if (online) onSendFiles(peer.id, files);
              onDraftChange(online ? null : { files });
            }}
          >
            {!online ? 'Choose another device' : ready ? `Send ${countOf(files)}, ${size}` : `Connecting to ${nameOf(peer)}…`}
          </button>
        </div>
      </>
    );
  }

  function renderSend(peer: ClientInfo) {
    const { active, ended } = splitTransfer(transfers[peer.id]);
    const action = draft ? `Continue with ${countOf(draft.files)}` : `Choose files for ${nameOf(peer)}`;
    return (
      <>
        <h2 id="send-to" className={clsx(heading, 'pb-2.5')}>Send to</h2>
        <div className={scrollArea} role="radiogroup" aria-labelledby="send-to">
          {peers.map(entry => {
            const transfer = splitTransfer(transfers[entry.id]).active;
            return (
              <label
                key={entry.id}
                className="group relative flex min-h-16 cursor-pointer items-center gap-3.5 rounded-[18px] px-3 py-2.5 has-checked:bg-[#f1f2f6]
                  has-focus-visible:outline-3 has-focus-visible:-outline-offset-3 has-focus-visible:outline-ring"
              >
                <input
                  type="radio"
                  name="recipient"
                  className="sr-only"
                  checked={entry.id === peer.id}
                  onChange={() => setSelectedId(entry.id)}
                />
                <DeviceIcon model={modelOf(entry)} width="w-11" />
                <span className="min-w-0 flex-1 wrap-anywhere">
                  <span className="block text-[18px] leading-[1.2] tracking-[-.027em] text-foreground">{nameOf(entry)}</span>
                  {' '}
                  <span className="text-caption tracking-caption">
                    {transfer ? (transfer.status === 'waiting' ? 'Waiting' : 'Sending') : modelOf(entry)}
                  </span>
                </span>
                <span
                  className="size-[22px] flex-none rounded-full inset-ring-[1.5px] inset-ring-[#a9adb8] group-has-checked:inset-ring-7 group-has-checked:inset-ring-primary"
                  aria-hidden
                />
              </label>
            );
          })}
        </div>
        <div className="space-y-3 pt-3.5">
          {active && <div className="min-h-8 px-1.5"><TransferProgress transfer={active} /></div>}
          {ended && <p className="px-1.5 text-caption tracking-caption wrap-anywhere" role="status">{endedText(ended)}</p>}
          <button
            type="button"
            className={clsx(bigButton, active ? quiet : primary)}
            disabled={active ? !active.canCancel : !isReady(peer)}
            aria-label={active ? `Cancel sending to ${nameOf(peer)}` : undefined}
            onClick={() => {
              if (active) onCancel(peer.id);
              else if (draft) onDraftChange({ ...draft, peer });
              else pickFiles(peer);
            }}
          >
            {active ? 'Cancel' : isReady(peer) ? action : `Connecting to ${nameOf(peer)}…`}
          </button>
        </div>
      </>
    );
  }

  return (
    <main className="flex h-dvh flex-col overflow-hidden">
      <Identity alias={myName} device={device} />
      <Sheet view={view}>
        <div aria-live="polite" className={clsx(scrollArea, !requests.length && 'max-h-[35dvh] not-empty:mb-4')}>
          <Requests items={requests} />
          {view !== 'review' && received.length > 0 && (
            <div className={clsx('space-y-gutter', requests.length > 0 && 'pt-5')}>
              {received.map(item => <IncomingFile key={item.id} item={item} />)}
            </div>
          )}
        </div>
        {view === 'review' && draft?.peer && renderReview(draft.peer, draft.files)}
        {view === 'send' && (selected ? renderSend(selected) : <EmptyState status={connectionStatus} />)}
      </Sheet>
      {/* Always mounted: the connection can drop while the system file picker covers the page. */}
      <input
        ref={inputRef}
        type="file"
        multiple
        hidden
        onChange={({ currentTarget }) => {
          const files = Array.from(currentTarget.files ?? []);
          currentTarget.value = '';
          addFiles(files);
        }}
      />
    </main>
  );
}
