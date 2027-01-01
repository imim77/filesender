import { useEffect, useMemo } from 'react';
import '@fontsource-variable/geist';
import IncomingFiles from './components/IncomingFiles';
import Navigation from './components/Navigation';
import QuickShareLayout from './components/QuickShareLayout';
import { useWebRTCController } from './hooks/useWebRTCController';
import { WebRTCController } from './services/webrtccontroller';
import { generateName, getAgentInfo } from './utilis/uaNames';

export default function App() {
  const localAlias = useMemo(() => generateName(), []);
  const localDevice = useMemo(() => getAgentInfo(navigator.userAgent), []);
  const controller = useMemo(() => new WebRTCController(localAlias, localDevice), [localAlias, localDevice]);
  const state = useWebRTCController(controller);

  useEffect(() => {
    return () => controller.destroy();
  }, [controller]);

  return (
    <div className="h-dvh flex-col overflow-auto px-gutter pb-gutter desktop:flex">
      <Navigation />
      <IncomingFiles />
      <QuickShareLayout
        state={state}
        device={localDevice}
        onSendFiles={(peerId, files) => controller.sendFiles(peerId, files)}
        onCancel={(peerId) => controller.cancelSend(peerId)}
      />
    </div>
  );
}
