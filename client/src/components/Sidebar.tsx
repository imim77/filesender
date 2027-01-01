import { Laptop, Smartphone } from 'lucide-react';
import type { ConnectionStatus } from '../services/webrtccontroller';
import { deviceLabel } from '../utilis/uaNames';

type SidebarProps = {
  alias: string;
  device: string;
  connectionStatus: ConnectionStatus;
};

const serverStatus = {
  connecting: { label: 'Connecting to server…', color: 'bg-amber-500' },
  connected: { label: 'Connected to server', color: 'bg-[#088050]' },
  disconnected: { label: 'Disconnected from server', color: 'bg-destructive' },
};

export default function Sidebar({ alias, device, connectionStatus }: SidebarProps) {
  const status = serverStatus[connectionStatus];
  const Icon = /iOS|Android|mobile/i.test(device) ? Smartphone : Laptop;
  return (
    <aside
      id="identity"
      className="@container relative col-start-1 row-start-1 flex overflow-x-hidden overflow-y-auto
        rounded-panel bg-sidebar text-sidebar-foreground desktop:group-data-[collapsed=true]:invisible
        before:absolute before:inset-0 before:bg-dots before:bg-size-[14px_14px] before:mask-b-from-5% before:mask-b-to-66%"
    >
      <div className="relative my-auto w-full px-[15px] py-5 xs:p-6 desktop:px-[11cqw] desktop:py-[clamp(22px,13cqw,78px)] short:py-4.5">
        <h1 className="text-[clamp(23px,6.6cqw,34px)] leading-[1.074] tracking-[-.045em] wrap-anywhere text-foreground desktop:text-[clamp(25px,9cqw,54px)]">
          <span className="block text-sidebar-foreground">You're visible as</span> {alias}
        </h1>
        <p className="mt-2 flex items-center gap-2 text-[13px] tracking-caption desktop:mt-5 desktop:text-body short:mt-[15px]">
          <Icon className="h-auto w-4 desktop:w-5" strokeWidth={1.6} aria-hidden />
          {deviceLabel(device)}
        </p>
        <p role="status" className="mt-2 flex items-center gap-2 text-[13px] tracking-caption desktop:text-body">
          <span className="grid w-4 shrink-0 place-items-center desktop:w-5" aria-hidden>
            <span className={`size-2 rounded-full ${status.color}`} />
          </span>
          {status.label}
        </p>
        <p className="mt-[13px] max-w-[48ch] text-caption leading-[1.38] tracking-[-.02em] xs:mt-[17px]
          desktop:mt-9 desktop:max-w-[32ch] desktop:text-[clamp(15px,4.7cqw,20px)] short:mt-6 short:text-[min(4.9cqw,17px)]">
          Match the device name with the one on the receiving screen. Select
          {' '}<strong className="font-medium text-[#15171e]">Send</strong> and choose your files.
          The recipient can accept or decline each file.
        </p>
      </div>
    </aside>
  );
}
