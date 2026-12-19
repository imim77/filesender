import type { ConnectionStatus } from '../services/webrtccontroller';

type SidebarProps = {
  alias: string;
  browserPeer: string;
  connectionStatus: ConnectionStatus;
};

const serverStatus = {
  connecting: { label: 'Connecting to server…', color: 'bg-amber-500' },
  connected: { label: 'Connected to server', color: 'bg-emerald-600' },
  disconnected: { label: 'Disconnected from server', color: 'bg-destructive' },
};

export default function Sidebar({ alias, browserPeer, connectionStatus }: SidebarProps) {
  const status = serverStatus[connectionStatus];
  return (
    <aside className="flex h-full min-h-0 flex-col gap-5 overflow-y-auto bg-sidebar p-6">
      <div className="flex flex-col gap-1">
        <p className="text-sm uppercase tracking-wide text-muted-foreground">Your device name</p>
        <h2 className="break-words text-2xl font-semibold text-foreground">{alias || 'Anonymous'}</h2>
        <p className="text-sm text-muted-foreground">{browserPeer}</p>
      </div>
      <p role="status" className="flex items-center gap-2 text-sm font-medium">
        <span aria-hidden="true" className={`size-2 shrink-0 rounded-full ${status.color}`} />
        {status.label}
      </p>
      <p className="text-sm leading-relaxed text-muted-foreground">
        Match the device name with the one on the receiving screen. Select Send and choose your files.
        The recipient can accept or decline each file.
      </p>
    </aside>
  );
}
