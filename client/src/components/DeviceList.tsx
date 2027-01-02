import { Radio } from 'lucide-react';
import { cn } from '../lib/utils';
import type { WebRTCControllerSnapshot } from '../services/webrtccontroller';
import DeviceCard from './DeviceCard';

export type DeviceListProps = {
  state: WebRTCControllerSnapshot;
  onSendFiles: (peerId: string, files: FileList) => void;
  onCancel: (peerId: string) => void;
};

const messages = {
  connected: ['No peers found', 'Open Filesender on another device and keep both tabs open.'],
  connecting: ['Looking for peers', 'Connecting to the sharing service…'],
  disconnected: ['Connection lost', 'Check your network connection. Filesender will try again automatically.'],
};

export function EmptyState({ status }: { status: WebRTCControllerSnapshot['connectionStatus'] }) {
  const [title, description] = messages[status];
  return (
    <div className="grid justify-items-center px-4 py-[65px] text-center desktop:px-0 desktop:py-[clamp(35px,12cqw,112px)]" role="status">
      <svg className="mb-5 w-16 text-[#858d9d]" aria-hidden="true" viewBox="0 0 80 66" stroke="currentColor" strokeLinejoin="round" strokeLinecap="round" strokeWidth="2.5">
        <path d="M40 3v7M22 8l5 6M58 8l-5 6" fill="none" />
        <path d="M6 42 17 24Q18.5 21 22 21H58Q61.5 21 63 24L74 42V54Q74 61 67 61H13Q6 61 6 54Z" fill="#eef0f4" />
        <path d="M17 42 24 30H56L63 42" stroke="#d4d8e0" fill="#fff" />
        <path d="M6 42H25Q28 42 29 45Q31 51 37 51H43Q49 51 51 45Q52 42 55 42H74V54Q74 61 67 61H13Q6 61 6 54Z" fill="#fafbfc" />
      </svg>
      <h2 className="text-[22px] leading-[1.2] tracking-[-.027em] text-foreground desktop:text-[26px]">{title}</h2>
      <p className="mt-gutter max-w-[340px] text-[clamp(14px,2.2cqw,17px)] leading-[1.4]">{description}</p>
    </div>
  );
}

export default function DeviceList({ state, onSendFiles, onCancel }: DeviceListProps) {
  const { peers, connectionStatus, peerConnectionState, transfers } = state;
  return (
    <section
      aria-label="Available peers"
      className="col-start-2 row-start-1 flex min-w-0 flex-1 flex-col overflow-hidden rounded-panel
        bg-card p-2.5 xs:p-[clamp(12px,4vw,26px)] desktop:px-6 desktop:py-[min(4dvh,4.5vw)] wide:px-[clamp(20px,4.5vw,85px)]"
    >
      <div
        className={cn(
          '@container mx-auto w-full max-w-[970px] overflow-auto text-muted-foreground [scrollbar-width:thin]',
          peers.length === 0 && 'my-auto',
        )}
      >
        {peers.length === 0 ? <EmptyState status={connectionStatus} /> : (
          <>
            <header className="flex items-center justify-between gap-[15px] px-[5px] pt-gutter pb-5.5
              desktop:px-0 desktop:pt-0.5 desktop:pb-[clamp(20px,5cqw,50px)] short:pb-5.5">
              <div>
                <h2 className="flex items-center gap-[9px] text-[26px] leading-[1.1] tracking-[-.04em] text-foreground
                  desktop:gap-3 desktop:text-[clamp(32px,5cqw,49px)]">
                  All peers
                  <span className="grid h-5.5 min-w-5.5 place-items-center rounded-full bg-[#f4f5f8] px-gutter
                    font-geist text-xs/[normal] font-medium tracking-normal text-[#686c79] desktop:h-6.5 desktop:min-w-6.5 desktop:text-caption">
                    {peers.length}
                  </span>
                </h2>
                <p className="mt-[5px] text-caption leading-[1.4] tracking-[-.03em] desktop:mt-gutter desktop:text-[clamp(16px,2.6cqw,23px)]">
                  Browser sessions connected to this server.
                </p>
              </div>
              {connectionStatus === 'connected' && (
                <div className="hidden items-center gap-2 text-caption text-[#656977] @roomy:flex">
                  <Radio className="text-[#088050]" size={18} aria-hidden /> Discoverable
                </div>
              )}
            </header>
            <div className="space-y-gutter">
              {peers.map((peer) => (
                <DeviceCard
                  key={peer.id}
                  peer={peer}
                  ready={peerConnectionState[peer.id] === 'connected'}
                  transfer={transfers[peer.id]}
                  onSendFiles={onSendFiles}
                  onCancel={onCancel}
                />
              ))}
            </div>
          </>
        )}
      </div>
    </section>
  );
}
