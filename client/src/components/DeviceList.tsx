import type { ConnectionStatus } from '../services/webrtccontroller';
import type { ClientInfo } from '../services/signaling';
import DeviceCard from './DeviceCard';
import { Badge } from './ui/badge';
import {
  Card,
  CardDescription,
  CardHeader,
  CardTitle,
} from './ui/card';

type DeviceListProps = {
  connectionStatus: ConnectionStatus;
  peers: ClientInfo[];
  peerConnectionState: Record<string, string>;
  onSendFiles: (peerId: string, files: FileList) => void;
};

const emptyStates = {
  connecting: {
    title: 'Connecting to server…',
    description: 'Devices will appear here once the connection is ready.',
  },
  disconnected: {
    title: 'Device discovery unavailable',
    description: 'FileSender will reconnect automatically. Keep this tab open.',
  },
  connected: {
    title: 'No other devices found',
    description: 'Open FileSender on another device and keep both tabs open.',
  },
};

export default function DeviceList({ connectionStatus, peers, peerConnectionState, onSendFiles }: DeviceListProps) {
  const empty = emptyStates[connectionStatus];
  return (
    <div className="flex min-h-full flex-col gap-4 p-4 md:p-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-2xl font-semibold tracking-tight">All peers</h2>
          <p className="text-sm text-muted-foreground">Browser sessions connected to this server.</p>
        </div>
        {connectionStatus === 'connected' && <Badge variant="outline">{peers.length} total</Badge>}
      </div>

      {peers.length === 0 ? (
        <Card className="flex min-h-56 items-center justify-center">
          <CardHeader className="items-center text-center">
            <CardTitle>{empty.title}</CardTitle>
            <CardDescription>{empty.description}</CardDescription>
          </CardHeader>
        </Card>
      ) : (
        <Card>
          {peers.map((peer) => (
            <DeviceCard
              key={peer.id}
              peer={peer}
              connectionStatus={peerConnectionState[peer.id] ?? 'not connected'}
              onSendFiles={onSendFiles}
            />
          ))} 
        </Card>
      )}
    </div>
  );
}
