import { Radio } from 'lucide-react';
import type { WebRTCControllerSnapshot } from '../services/webrtccontroller';
import DeviceCard from './DeviceCard';

export type DeviceListProps = {
  state: WebRTCControllerSnapshot;
  onSendFiles: (peerId: string, files: FileList) => void;
  onCancel: (peerId: string) => void;
};

const messages = {
  connected: ['No peers found', 'Open Filesender in another browser on the same network to start sharing.'],
  connecting: ['Looking for peers', 'Connecting to the sharing service…'],
  disconnected: ['Connection lost', 'Check your network connection. Filesender will try again automatically.'],
};

function EmptyState({ status }: { status: WebRTCControllerSnapshot['connectionStatus'] }) {
  const [title, description] = messages[status];
  return (
    <div className="empty-state" role="status">
      <svg aria-hidden="true" viewBox="0 0 80 66" stroke="currentColor" strokeLinejoin="round" strokeLinecap="round" strokeWidth="2.5">
        <path d="M40 3v7M22 8l5 6M58 8l-5 6" fill="none" />
        <path d="M6 42 17 24Q18.5 21 22 21H58Q61.5 21 63 24L74 42V54Q74 61 67 61H13Q6 61 6 54Z" fill="#eef0f4" />
        <path d="M17 42 24 30H56L63 42" stroke="#d4d8e0" fill="#fff" />
        <path d="M6 42H25Q28 42 29 45Q31 51 37 51H43Q49 51 51 45Q52 42 55 42H74V54Q74 61 67 61H13Q6 61 6 54Z" fill="#fafbfc" />
      </svg>
      <h2>{title}</h2>
      <p>{description}</p>
    </div>
  );
}

export default function DeviceList({ state, onSendFiles, onCancel }: DeviceListProps) {
  const { peers, connectionStatus, peerConnectionState, transfers } = state;
  return (
    <section className="peer-panel" aria-label="Nearby peers">
      <div className="peers">
        {peers.length === 0 ? <EmptyState status={connectionStatus} /> : (
          <>
            <header>
              <div>
                <h2>All peers <span>{peers.length}</span></h2>
                <p>Nearby browser sessions available for transfer.</p>
              </div>
              {connectionStatus === 'connected' && (
                <div className="discovery"><Radio size={18} aria-hidden /> Discoverable</div>
              )}
            </header>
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
          </>
        )}
      </div>
    </section>
  );
}
