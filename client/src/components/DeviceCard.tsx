import { useRef } from 'react';
import { clsx } from 'clsx';
import type { ClientInfo } from '../services/signaling';
import type { OutgoingTransfer } from '../services/webrtc';
import { formatAmount, formatSize } from '../lib/fileSize';
import { deviceLabel } from '../utilis/uaNames';
import DeviceIcon from './DeviceIcon';

type DeviceCardProps = {
  peer: ClientInfo;
  ready: boolean;
  transfer?: OutgoingTransfer;
  onSendFiles: (peerId: string, files: FileList) => void;
  onCancel: (peerId: string) => void;
};

const endedMessages = {
  declined: 'Declined by recipient',
  expired: 'No response, request expired',
  canceled: 'Canceled',
  failed: 'Send failed',
};

export default function DeviceCard({ peer, ready, transfer, onSendFiles, onCancel }: DeviceCardProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  const model = deviceLabel(peer.deviceModel || peer.deviceType || 'Unknown device');
  const name = peer.alias || 'Unnamed device';
  const active = transfer && 'canCancel' in transfer ? transfer : undefined;
  const ended = transfer && !('canCancel' in transfer) ? transfer : undefined;

  return (
    <article
      className={clsx(
        'flex items-center gap-x-2 rounded-2xl px-[9px] py-3.5 inset-ring',
        'xs:gap-x-[clamp(13px,2.45cqw,24px)] xs:px-3.5 xs:py-[15px] desktop:px-4 desktop:py-4.5',
        'desktop:@roomy:p-[clamp(17px,3.1cqw,30px)] short:py-[clamp(12px,2.4dvh,18px)]',
        active
          ? 'flex-wrap gap-y-3.5 bg-[#f9fafb] inset-ring-[#dcdde0] @compact:gap-y-[19px]'
          : 'bg-secondary inset-ring-[#2329420b]',
      )}
    >
      <DeviceIcon model={model} />
      <div className="min-w-0 flex-1 space-y-[5px] text-caption tracking-caption wrap-anywhere">
        <h3 className="text-[clamp(17px,2.9cqw,23px)] leading-[1.2] tracking-[-.027em] text-foreground">{name}</h3>
        <p>{model}</p>
        {ended && (
          <p className="@max-compact:text-[12px]" role="status">
            {endedMessages[ended.status]} · {ended.name}
          </p>
        )}
      </div>
      <button
        type="button"
        className={clsx(
          'min-h-[39px] min-w-[70px] cursor-pointer rounded-full px-[11px] py-2.5 text-caption tracking-[-.026em]',
          'xs:px-[13px] desktop:px-3 desktop:py-[9px] desktop:text-body @compact:min-w-[84px] desktop:@compact:px-3.5',
          'desktop:@roomy:px-[19px] desktop:@roomy:py-2.5 desktop:@roomy:text-base/[normal]',
          'transition duration-180 motion-reduce:transition-none disabled:cursor-default disabled:bg-muted disabled:text-[#818591]',
          active
            ? 'bg-[#eaeaec] font-[450] text-foreground enabled:hover:bg-[#ff62621c] enabled:hover:text-[#ab2f3c]'
            : 'bg-primary font-medium text-primary-foreground enabled:hover:bg-[#404453] enabled:hover:shadow-[0_2px_5px_#24263920]',
        )}
        disabled={active ? !active.canCancel : !ready}
        aria-label={active ? `Cancel sending to ${name}` : `Send files to ${name}`}
        onClick={() => active ? onCancel(peer.id) : inputRef.current?.click()}
      >
        {active ? 'Cancel' : 'Send'}
      </button>
      <input
        ref={inputRef}
        type="file"
        multiple
        hidden
        onChange={({ currentTarget }) => {
          if (currentTarget.files?.length) onSendFiles(peer.id, currentTarget.files);
          currentTarget.value = '';
        }}
      />
      {active && (
        <div className="min-w-0 shrink-0 basis-full">
          <div className="flex flex-wrap justify-between gap-1.5 text-[12px] tracking-caption text-[#565961] @compact:text-caption">
            <span role="status">
              {active.status === 'waiting' ? 'Waiting for the recipient to accept' : 'Sending'}
              {' '}<strong className="font-medium wrap-anywhere text-[#292b30]">{active.name}</strong>
            </span>
            <span className="whitespace-nowrap tabular-nums">
              {active.status === 'waiting' ? formatSize(active.size) : formatAmount(active.size, active.progress)}
            </span>
          </div>
          {active.status === 'sending' && (
            <div
              className="mt-2 h-[5px] overflow-hidden rounded-full bg-[#e1e2e4] @compact:mt-2.5 @compact:h-1.5"
              role="progressbar"
              aria-label={`Sending ${active.name}`}
              aria-valuenow={Math.round(active.progress * 100)}
            >
              <div
                className="h-full rounded-full bg-primary transition-[width] duration-120 ease-linear motion-reduce:transition-none"
                style={{ width: `${active.progress * 100}%` }}
              />
            </div>
          )}
        </div>
      )}
    </article>
  );
}
