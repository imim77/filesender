import { Laptop, Smartphone } from 'lucide-react';
import { deviceLabel } from '../utilis/uaNames';

export default function Sidebar({ alias, device }: { alias: string; device: string }) {
  const Icon = /iOS|Android|mobile/i.test(device) ? Smartphone : Laptop;
  return (
    <aside id="identity">
      <div className="identity">
        <h1><span>You're visible as</span> {alias}</h1>
        <p className="system"><Icon strokeWidth={1.6} aria-hidden />{deviceLabel(device)}</p>
        <p className="hint">
          Open Filesender on another device on the same network. Choose a peer and select <strong>Send</strong> to share files.
        </p>
      </div>
    </aside>
  );
}
