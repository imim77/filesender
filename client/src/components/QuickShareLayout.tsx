import { useSidebarResize } from '../hooks/useSidebarResize';
import DeviceList, { type DeviceListProps } from './DeviceList';
import Sidebar from './Sidebar';

export default function QuickShareLayout({ device, ...props }: DeviceListProps & { device: string }) {
  const { width, separator } = useSidebarResize();
  return (
    <main
      className="group flex min-h-[calc(100%-58px)] flex-1 flex-col gap-gutter desktop:grid desktop:min-h-[495px] desktop:grid-rows-1"
      style={{ gridTemplateColumns: width + 'px minmax(0, 1fr)' }}
      data-collapsed={width === 0}
    >
      <Sidebar alias={props.state.myName} device={device} connectionStatus={props.state.connectionStatus} />
      <div
        className="z-1 col-start-1 row-start-1 hidden w-3.5 translate-x-[10.5px] cursor-col-resize
          touch-none place-items-center justify-self-end -outline-offset-4 desktop:grid
          before:h-[29px] before:w-[3px] before:rounded-full before:bg-[#c3c6d0] hover:before:bg-[#767b8d]"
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
