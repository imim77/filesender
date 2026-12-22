import { useSidebarResize } from '../hooks/useSidebarResize';
import DeviceList, { type DeviceListProps } from './DeviceList';
import Sidebar from './Sidebar';

export default function QuickShareLayout({ device, ...props }: DeviceListProps & { device: string }) {
  const { width, separator } = useSidebarResize();
  return (
    <main style={{ gridTemplateColumns: width + 'px minmax(0, 1fr)' }} data-collapsed={width === 0}>
      <Sidebar alias={props.state.myName} device={device} />
      <div
        className="divider"
        role="separator"
        aria-label="Resize sidebar"
        aria-orientation="vertical"
        aria-controls="identity"
        title="Drag to resize or double-click to toggle sidebar"
        tabIndex={0}
        {...separator}
      />
      <DeviceList {...props} />
    </main>
  );
}
