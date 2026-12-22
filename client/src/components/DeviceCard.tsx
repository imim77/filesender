import { useRef } from 'react';
import type { ClientInfo } from '../services/signaling';
import type { OutgoingTransfer } from '../services/webrtc';
import { deviceLabel } from '../utilis/uaNames';
import DeviceIcon from './DeviceIcon';

type DeviceCardProps = {
  peer: ClientInfo;
  ready: boolean;
  transfer?: OutgoingTransfer;
  onSendFiles: (peerId: string, files: FileList) => void;
  onCancel: (peerId: string) => void;
};

function formatAmount(size: number, progress: number) {
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const index = Math.min(units.length - 1, Math.floor(Math.log10(Math.max(1, size)) / 3));
  const total = size / 1000 ** index;
  const format = (n: number) => Number(n.toFixed(index ? 1 : 0));
  return `${format(total * progress)} / ${format(total)} ${units[index]}`;
}

export default function DeviceCard({ peer, ready, transfer, onSendFiles, onCancel }: DeviceCardProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  const model = deviceLabel(peer.deviceModel || peer.deviceType || 'Unknown device');
  const name = peer.alias || 'Unnamed device';
  const sending = transfer?.status === 'sending';

  return (
    <article className={sending ? 'sending' : undefined}>
      <DeviceIcon model={model} />
      <div className="device-info">
        <h3>{name}</h3>
        <p className="system">{model}</p>
        {transfer && !sending && (
          <p role="status">{transfer.status === 'failed' ? 'Send failed' : 'Canceled'} · {transfer.name}</p>
        )}
      </div>
      <button
        type="button"
        disabled={sending ? !transfer.canCancel : !ready}
        aria-label={sending ? `Cancel sending to ${name}` : `Send files to ${name}`}
        onClick={() => sending ? onCancel(peer.id) : inputRef.current?.click()}
      >
        {sending ? 'Cancel' : 'Send'}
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
      {sending && (
        <div className="transfer">
          <div className="transfer-detail">
            <span>Sending <strong>{transfer.name}</strong></span>
            <span>{formatAmount(transfer.size, transfer.progress)}</span>
          </div>
          <div
            className="transfer-track"
            role="progressbar"
            aria-label={`Sending ${transfer.name}`}
            aria-valuenow={Math.round(transfer.progress * 100)}
          >
            <div style={{ width: `${transfer.progress * 100}%` }} />
          </div>
        </div>
      )}
    </article>
  );
}
