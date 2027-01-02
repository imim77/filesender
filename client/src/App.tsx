import { useEffect, useMemo, useState } from 'react';
import '@fontsource-variable/geist';
import IncomingFiles from './components/IncomingFiles';
import MobileShare, { type Draft } from './components/MobileShare';
import Navigation from './components/Navigation';
import QuickShareLayout from './components/QuickShareLayout';
import RequestDialog from './components/RequestDialog';
import { useIsDesktop } from './hooks/useIsDesktop';
import { useWebRTCController } from './hooks/useWebRTCController';
import { WebRTCController } from './services/webrtccontroller';
import { generateName, getAgentInfo } from './utilis/uaNames';

export default function App() {
  const localAlias = useMemo(() => generateName(), []);
  const localDevice = useMemo(() => getAgentInfo(navigator.userAgent), []);
  const controller = useMemo(() => new WebRTCController(localAlias, localDevice), [localAlias, localDevice]);
  const state = useWebRTCController(controller);
  const isDesktop = useIsDesktop();
  // Kept here so that rotating a phone into the desktop layout and back does not lose the chosen files.
  const [draft, setDraft] = useState<Draft | null>(null);

  useEffect(() => {
    return () => controller.destroy();
  }, [controller]);

  const share = {
    state,
    device: localDevice,
    onSendFiles: (peerId: string, files: FileList | File[]) => controller.sendFiles(peerId, files),
    onCancel: (peerId: string) => controller.cancelSend(peerId),
  };

  return (
    <>
      {isDesktop ? (
        <div className="h-dvh flex-col overflow-auto px-gutter pb-gutter desktop:flex">
          <Navigation />
          <IncomingFiles />
          <QuickShareLayout {...share} />
        </div>
      ) : <MobileShare {...share} draft={draft} onDraftChange={setDraft} />}
      <RequestDialog />
    </>
  );
}
