import type { OutgoingTransfer } from '../services/webrtc';
import { formatAmount, formatSize } from '../lib/fileSize';

export type ActiveTransfer = Extract<OutgoingTransfer, { canCancel: boolean }>;
type EndedTransfer = Exclude<OutgoingTransfer, ActiveTransfer>;

const endedMessages = {
  declined: 'Declined by recipient',
  expired: 'No response, request expired',
  canceled: 'Canceled',
  failed: 'Send failed',
};

export const endedText = ({ status, name }: EndedTransfer) => `${endedMessages[status]} · ${name}`;

export function splitTransfer(transfer?: OutgoingTransfer) {
  return {
    active: transfer && 'canCancel' in transfer ? transfer : undefined,
    ended: transfer && !('canCancel' in transfer) ? transfer : undefined,
  };
}

export default function TransferProgress({ transfer }: { transfer: ActiveTransfer }) {
  return (
    <>
      <div className="flex flex-wrap justify-between gap-1.5 text-[12px] tracking-caption text-[#565961] @compact:text-caption">
        <span role="status">
          {transfer.status === 'waiting' ? 'Waiting for the recipient to accept' : 'Sending'}
          {' '}<strong className="font-medium wrap-anywhere text-[#292b30]">{transfer.name}</strong>
        </span>
        <span className="whitespace-nowrap tabular-nums">
          {transfer.status === 'waiting' ? formatSize(transfer.size) : formatAmount(transfer.size, transfer.progress)}
        </span>
      </div>
      {transfer.status === 'sending' && (
        <div
          className="mt-2 h-[5px] overflow-hidden rounded-full bg-[#e1e2e4] @compact:mt-2.5 @compact:h-1.5"
          role="progressbar"
          aria-label={`Sending ${transfer.name}`}
          aria-valuenow={Math.round(transfer.progress * 100)}
        >
          <div
            className="h-full rounded-full bg-primary transition-[width] duration-120 ease-linear motion-reduce:transition-none"
            style={{ width: `${transfer.progress * 100}%` }}
          />
        </div>
      )}
    </>
  );
}
