import { FileChunker, FileDigester, type FileMeta, type ReceivedFile } from './files';
import type { IceServerInfo, SignalingConnection } from './signaling';

type TransferMessage =
    | ({ type: 'file-offer'; id: number } & FileMeta)
    | { type: 'accept' | 'decline' | 'cancel' | 'file-received' | 'receive-failed'; id: number }
    | { type: 'partition'; id: number; offset: number }
    | { type: 'partition-received'; id: number; offset: number }
    | { type: 'progress'; id: number; progress: number };

export type OutgoingTransfer =
    | { status: 'waiting' | 'sending'; name: string; size: number; progress: number; canCancel: boolean }
    | { status: 'declined' | 'expired' | 'canceled' | 'failed'; name: string };

// null clears the entry once every queued file has been delivered.
type TransferListener = (transfer: OutgoingTransfer | null) => void;

type RequestConsent = (file: FileMeta, signal: AbortSignal) => Promise<boolean>;

const DETACHED_IDLE_TIMEOUT_MS = 10_000;
const DETACHED_ACTIVE_TIMEOUT_MS = 120_000;

// Bytes that may be sent before the receiver confirms them. Too few leave the connection
// idle between confirmations; too many overflow router buffers, and WebRTC recovers slowly.
const INITIAL_WINDOW = 256_000;
const MIN_WINDOW = 128_000;
const MAX_WINDOW = 4_000_000;
// Measured: 1.25 keeps the connection busy, while 1.5 can already overload a slow, unstable one.
const WINDOW_GAIN = 1.25;

export class Peer {
    pc: RTCPeerConnection | null = null;
    dc: RTCDataChannel | null = null;
    signaling: SignalingConnection;
    peerId: string;
    sessionId: string;
    isConnected = false;
    isCaller = false;
    iceServers: IceServerInfo[] = [];
    onConnectionStateChange?: (state: RTCPeerConnectionState) => void;
    onTransfer?: TransferListener;

    private onDetachedClose?: () => void;
    private idleTimer: ReturnType<typeof setTimeout> | null = null;
    private lastBufferedAmount: number | null = null;
    private waitingForOpen: File[] = [];
    private pendingCandidates: RTCIceCandidateInit[] = [];
    private lastConnectionState: RTCPeerConnectionState | null = null;
    private readonly fileTransfer: FileTransfer;

    constructor({
        signaling,
        peerId,
        sessionId,
        onConnectionStateChange,
        requestConsent,
        onFileReceived,
        onTransfer,
    }: {
        signaling: SignalingConnection;
        peerId: string;
        sessionId: string;
        requestConsent: RequestConsent;
        onFileReceived: (file: ReceivedFile) => void;
        onConnectionStateChange?: (state: RTCPeerConnectionState) => void;
        onTransfer?: TransferListener;
    }) {
        this.signaling = signaling;
        this.peerId = peerId;
        this.sessionId = sessionId;
        this.onConnectionStateChange = onConnectionStateChange;
        this.onTransfer = onTransfer;

        this.fileTransfer = new FileTransfer({
            peerId,
            sendRaw: (payload) => this.sendData(payload),
            requestConsent,
            onFileReceived,
            onProgress: (progress) => {
                console.log('[WebRTC] transfer progress', { peerId: this.peerId, sessionId: this.sessionId, progress });
            },
            onTransferCompleted: () => {
                console.log('[WebRTC] file received by peer', { peerId: this.peerId, sessionId: this.sessionId });
            },
            onTransfer: (transfer) => {
                this.onTransfer?.(transfer);
            },
            onStateChange: () => {
                this.refreshIdleTimer();
            },
        });
    }

    sendFiles(files: FileList | File[]): void {
        if (this.dc?.readyState === 'open') {
            this.fileTransfer.sendFiles(files);
        } else if (
            this.pc &&
            this.pc.connectionState !== 'failed' &&
            this.pc.connectionState !== 'closed' &&
            (!this.dc || this.dc.readyState === 'connecting')
        ) {
            this.waitingForOpen.push(...Array.from(files));
        }
    }

    cancelSend(): void {
        this.waitingForOpen = [];
        this.fileTransfer.cancelSend();
    }

    private updateReadiness(): void {
        const state = this.pc?.connectionState ?? 'closed';
        const dcState = this.dc?.readyState;
        this.isConnected = state === 'connected' && dcState === 'open';
        const reportedState: RTCPeerConnectionState =
            state === 'connected' && !this.isConnected
                ? (dcState === 'closing' || dcState === 'closed' ? 'closed' : 'connecting')
                : state;
        this.onConnectionStateChange?.(reportedState);
    }

    createPeerConnection(): void {
        if (this.pc) return;

        const config: RTCConfiguration = {
            iceServers: this.iceServers.map((server) => ({
                urls: server.urls,
                username: server.username,
                credential: server.credential,
            })),
        };

        this.pc = new RTCPeerConnection(config);
        console.log('[WebRTC] create peer connection', {
            sessionId: this.sessionId,
            peerId: this.peerId,
            isCaller: this.isCaller,
            // Without the username and credential, which would let others use the TURN server.
            iceServers: this.iceServers.map(({ urls }) => urls),
        });

        this.pc.onicecandidate = (event) => {
            if (!event.candidate) return;

            console.log('[WebRTC] local ICE candidate', {
                sessionId: this.sessionId,
                peerId: this.peerId,
            });

            this.signaling.send({
                type: 'CANDIDATE',
                sessionId: this.sessionId,
                target: this.peerId,
                candidate: event.candidate,
            });
        };

        this.pc.onconnectionstatechange = () => {
            const state = this.pc?.connectionState;
            console.log('[WebRTC] connection state:', state, {
                sessionId: this.sessionId,
                peerId: this.peerId,
            });
            if (!state || state === this.lastConnectionState) return;

            this.lastConnectionState = state;
            this.updateReadiness();
            if (state === 'connected') {
                console.log('[WebRTC] peer connected', {
                    sessionId: this.sessionId,
                    peerId: this.peerId,
                    role: this.isCaller ? 'caller' : 'callee',
                });
                void this.logSelectedCandidatePair();
                return;
            }

            if (state === 'disconnected' || state === 'failed' || state === 'closed') {
                if (state === 'failed' || state === 'closed') {
                    this.waitingForOpen = [];
                    this.fileTransfer.destroy();
                }
                console.warn('[WebRTC] peer not connected', {
                    state,
                    sessionId: this.sessionId,
                    peerId: this.peerId,
                    role: this.isCaller ? 'caller' : 'callee',
                });
            }
        };

        this.pc.oniceconnectionstatechange = () => {
            console.log('[WebRTC] ICE connection state:', this.pc?.iceConnectionState, {
                sessionId: this.sessionId,
                peerId: this.peerId,
            });
        };

        this.pc.ondatachannel = (event) => {
            this.setupDataChannel(event.channel);
        };

        if (this.isCaller) {
            this.createDataChannel();
            void this.createOffer();
        }
    }

    setupDataChannel(dc: RTCDataChannel): void {
        this.dc = dc;
        dc.binaryType = 'arraybuffer';

        const handleOpen = () => {
            this.updateReadiness();
            if (this.waitingForOpen.length) {
                this.fileTransfer.sendFiles(this.waitingForOpen.splice(0));
            }
        };

        dc.onopen = handleOpen;

        dc.onmessage = (event) => {
            this.refreshIdleTimer();
            void this.fileTransfer.handleIncomingMessage(event.data as string | ArrayBuffer | Blob);
        };

        // Sending a message fills the buffer, so an idle detached peer gets the
        // short timeout only once that message has left.
        dc.onbufferedamountlow = () => this.refreshIdleTimer();

        dc.onclose = () => {
            if (this.onDetachedClose) {
                this.destroy();
                return;
            }
            this.waitingForOpen = [];
            this.fileTransfer.destroy();
            this.updateReadiness();
        };

        dc.onerror = (error) => {
            console.error('Data channel error:', error);
            dc.close();
        };

        if (dc.readyState === 'open') {
            handleOpen();
        }
    }

    createDataChannel(): void {
        if (!this.pc || this.dc) return;
        const dc = this.pc.createDataChannel('data', { ordered: true });
        this.setupDataChannel(dc);
    }

    async HandlerOffer(offer: RTCSessionDescriptionInit): Promise<void> {
        if (!this.pc) {
            this.createPeerConnection();
        }
        const pc = this.pc;
        if (!pc) return;

        try {
            console.log('[WebRTC] received offer', {
                sessionId: this.sessionId,
                peerId: this.peerId,
            });
            await pc.setRemoteDescription(offer);
            if (this.pc !== pc) return;
            await this.flushPendingCandidates();
            if (this.pc !== pc) return;
            const answer = await pc.createAnswer();
            if (this.pc !== pc) return;
            await pc.setLocalDescription(answer);
            if (this.pc !== pc) return;

            console.log('[WebRTC] sending answer', {
                sessionId: this.sessionId,
                peerId: this.peerId,
            });
            this.signaling.send({
                type: 'ANSWER',
                sessionId: this.sessionId,
                target: this.peerId,
                sdp: answer.sdp ?? '',
            });
        } catch (error) {
            if (this.pc !== pc) return;
            console.error('Failed to handle offer:', error);
        }
    }

    async HandleAnswer(answer: RTCSessionDescriptionInit): Promise<void> {
        const pc = this.pc;
        if (!pc) return;

        try {
            console.log('[WebRTC] received answer', {
                sessionId: this.sessionId,
                peerId: this.peerId,
            });
            await pc.setRemoteDescription(answer);
            if (this.pc !== pc) return;
            await this.flushPendingCandidates();
            if (this.pc !== pc) return;
        } catch (error) {
            if (this.pc !== pc) return;
            console.error('Failed to handle answer:', error);
        }
    }

    async HandleCandidate(candidate: RTCIceCandidateInit | RTCIceCandidate): Promise<void> {
        const pc = this.pc;
        if (!pc) return;

        try {
            const normalized = candidate instanceof RTCIceCandidate ? candidate.toJSON() : candidate;
            if (!normalized?.candidate) return;

            if (!pc.remoteDescription) {
                console.log('[WebRTC] queue remote ICE candidate until remote description', {
                    sessionId: this.sessionId,
                    peerId: this.peerId,
                });
                this.pendingCandidates.push(normalized);
                return;
            }

            console.log('[WebRTC] add remote ICE candidate', {
                sessionId: this.sessionId,
                peerId: this.peerId,
            });
            await pc.addIceCandidate(new RTCIceCandidate(normalized));
            if (this.pc !== pc) return;
        } catch (error) {
            if (this.pc !== pc) return;
            console.error('Failed to add ICE candidate', error);
        }
    }

    detachSignaling(onClose: () => void): void {
        this.onDetachedClose = onClose;
        this.onTransfer = undefined;
        this.onConnectionStateChange = state => {
            if (state === 'closed' || state === 'failed') this.destroy();
        };
        if (
            this.dc?.readyState !== 'open' ||
            this.pc?.connectionState === 'failed' ||
            this.pc?.connectionState === 'closed'
        ) {
            this.destroy();
            return;
        }
        if (this.pc) {
            this.pc.onicecandidate = null;
            this.pc.ondatachannel = null;
        }
        this.refreshIdleTimer();
    }

    private refreshIdleTimer(): void {
        if (!this.onDetachedClose || this.dc?.readyState !== 'open') return;
        const bufferedAmount = this.dc.bufferedAmount ?? 0;
        // Use a shorter grace window when idle, keeping 120s for active transfers
        // and the 60-second consent prompt.
        const timeoutMs =
            this.fileTransfer.isIdle() && bufferedAmount === 0
                ? DETACHED_IDLE_TIMEOUT_MS
                : DETACHED_ACTIVE_TIMEOUT_MS;
        this.armIdleTimer(timeoutMs, bufferedAmount);
    }

    private armIdleTimer(timeoutMs: number, observedBufferedAmount: number): void {
        if (this.idleTimer !== null) {
            clearTimeout(this.idleTimer);
        }
        this.lastBufferedAmount = observedBufferedAmount;
        this.idleTimer = setTimeout(() => {
            this.idleTimer = null;
            const bufferedAmount = this.dc?.bufferedAmount ?? 0;
            if (
                timeoutMs === DETACHED_ACTIVE_TIMEOUT_MS &&
                bufferedAmount > 0 &&
                this.lastBufferedAmount !== null &&
                bufferedAmount < this.lastBufferedAmount
            ) {
                this.armIdleTimer(DETACHED_ACTIVE_TIMEOUT_MS, bufferedAmount);
                return;
            }
            this.destroy();
        }, timeoutMs);
    }

    destroy(): void {
        if (this.idleTimer !== null) {
            clearTimeout(this.idleTimer);
            this.idleTimer = null;
        }
        this.lastBufferedAmount = null;
        const onDetachedClose = this.onDetachedClose;
        if (onDetachedClose) {
            this.onConnectionStateChange = undefined;
            this.onDetachedClose = undefined;
            onDetachedClose();
        }
        this.waitingForOpen = [];
        this.fileTransfer.destroy();

        if (this.dc) {
            this.dc.onopen = null;
            this.dc.onmessage = null;
            this.dc.onbufferedamountlow = null;
            this.dc.onclose = null;
            this.dc.onerror = null;
            this.dc.close();
            this.dc = null;
        }

        if (this.pc) {
            this.pc.onicecandidate = null;
            this.pc.onconnectionstatechange = null;
            this.pc.oniceconnectionstatechange = null;
            this.pc.ondatachannel = null;
            this.pc.close();
            this.pc = null;
        }

        this.isConnected = false;
        this.lastConnectionState = null;
        this.pendingCandidates = [];
        this.onConnectionStateChange?.('closed');
    }

    private async createOffer() {
        const pc = this.pc;
        if (!pc) return;
        try {
            const offer = await pc.createOffer();
            if (this.pc !== pc) return;
            await pc.setLocalDescription(offer);
            if (this.pc !== pc) return;
            console.log('[WebRTC] sending offer', {
                sessionId: this.sessionId,
                peerId: this.peerId,
            });
            this.signaling.send({
                type: 'OFFER',
                sessionId: this.sessionId,
                target: this.peerId,
                sdp: offer.sdp ?? '',
            });
        } catch (error) {
            if (this.pc !== pc) return;
            console.error('Failed to create offer:', error);
        }
    }

    private sendData(payload: string | ArrayBuffer): void {
        if (!this.dc || this.dc.readyState !== 'open') {
            throw new Error('data channel is not open');
        }
        if (typeof payload === 'string') {
            this.dc.send(payload);
        } else {
            this.dc.send(new Uint8Array(payload));
        }
        this.refreshIdleTimer();
    }

    private async flushPendingCandidates(): Promise<void> {
        const pc = this.pc;
        if (!pc || !pc.remoteDescription || this.pendingCandidates.length === 0) {
            return;
        }

        const candidates = this.pendingCandidates;
        this.pendingCandidates = [];

        for (const candidate of candidates) {
            if (this.pc !== pc) return;
            try {
                console.log('[WebRTC] flush queued ICE candidate', {
                    sessionId: this.sessionId,
                    peerId: this.peerId,
                });
                await pc.addIceCandidate(new RTCIceCandidate(candidate));
                if (this.pc !== pc) return;
            } catch (error) {
                if (this.pc !== pc) return;
                console.error('Failed to flush ICE candidate', error);
            }
        }
    }

    private async logSelectedCandidatePair(): Promise<void> {
        if (!this.pc) return;

        try {
            const stats = await this.pc.getStats();
            const transports: RTCStats[] = [];
            stats.forEach((entry) => {
                if (entry.type === 'transport') {
                    transports.push(entry);
                }
            });

            for (const transport of transports as RTCTransportStats[]) {
                const pairId = transport.selectedCandidatePairId;
                if (!pairId) continue;
                const pair = stats.get(pairId) as RTCStats | undefined;
                if (!pair || pair.type !== 'candidate-pair') continue;
                const local = stats.get((pair as RTCIceCandidatePairStats).localCandidateId) as RTCStats | undefined;
                const remote = stats.get((pair as RTCIceCandidatePairStats).remoteCandidateId) as RTCStats | undefined;

                const localCandidate = local as RTCStats & { protocol?: string; address?: string; port?: number };
                const remoteCandidate = remote as RTCStats & { protocol?: string; address?: string; port?: number };

                console.log('[WebRTC] selected ICE candidate pair', {
                    sessionId: this.sessionId,
                    peerId: this.peerId,
                    local: local
                        ? `${localCandidate.protocol ?? 'unknown'}:${localCandidate.address ?? 'unknown'}:${localCandidate.port ?? 'unknown'}`
                        : 'unknown',
                    remote: remote
                        ? `${remoteCandidate.protocol ?? 'unknown'}:${remoteCandidate.address ?? 'unknown'}:${remoteCandidate.port ?? 'unknown'}`
                        : 'unknown',
                    currentRoundTripTime: (pair as RTCIceCandidatePairStats).currentRoundTripTime,
                });
                return;
            }

            console.log('[WebRTC] selected ICE candidate pair unavailable', {
                sessionId: this.sessionId,
                peerId: this.peerId,
            });
        } catch (error) {
            console.warn('[WebRTC] failed to read ICE candidate pair stats', {
                sessionId: this.sessionId,
                peerId: this.peerId,
                error,
            });
        }
    }

}

class FileTransfer {
    private peerId: string;
    sendRaw: (payload: string | ArrayBuffer) => void;
    onFileReceived?: (file: ReceivedFile) => void;
    onProgress?: (progress: number) => void;
    onTransferCompleted?: () => void;
    private onTransfer?: TransferListener;
    private onStateChange?: () => void;

    private requestConsent: RequestConsent;
    private incoming?: { id: number; controller: AbortController };
    private outgoingId = 0;
    private pending?: { file: File; timer: ReturnType<typeof setTimeout> };

    private filesQueue: File[] = [];
    private busy = false;
    private chunker: FileChunker | null = null;
    private outgoingProgress = 0;
    private window = INITIAL_WINDOW;
    private bytesConfirmed = 0;
    private shortestDelay = Infinity;
    private bytesPerMs = 0;
    private readonly unconfirmed = new Map<number, { sentAt: number; confirmedBefore: number }>();
    private digester: FileDigester | null = null;
    private lastProgress = 0;

    constructor(opts: {
        peerId: string;
        sendRaw: (payload: string | ArrayBuffer) => void;
        requestConsent: RequestConsent;
        onFileReceived?: (file: ReceivedFile) => void;
        onProgress?: (progress: number) => void;
        onTransferCompleted?: () => void;
        onTransfer?: TransferListener;
        onStateChange?: () => void;
    }) {
        this.requestConsent = opts.requestConsent;
        this.peerId = opts.peerId;
        this.sendRaw = opts.sendRaw;
        this.onFileReceived = opts.onFileReceived;
        this.onProgress = opts.onProgress;
        this.onTransferCompleted = opts.onTransferCompleted;
        this.onTransfer = opts.onTransfer;
        this.onStateChange = opts.onStateChange;
    }

    isIdle(): boolean {
        return (
            !this.busy &&
            !this.pending &&
            !this.incoming &&
            this.digester === null &&
            this.chunker === null &&
            this.filesQueue.length === 0
        );
    }

    sendFiles(files: FileList | File[]): void {
        const list = Array.isArray(files) ? files : Array.from(files);
        for (const file of list) {
            this.filesQueue.push(file);
        }

        if (this.busy) return;
        void this.dequeueFile();
    }

    cancelSend(): void {
        const file = this.pending?.file ?? this.chunker?.file;
        if (!file || this.chunker?.isFileEnd) return;
        this.clearPending();
        this.chunker?.cancel();
        this.chunker = null;
        this.filesQueue = [];
        this.busy = false;
        try {
            this.sendJSON({ type: 'cancel', id: this.outgoingId });
        } catch {
            // A closed channel also releases the receiver's partial download.
        }
        this.onTransfer?.({ status: 'canceled', name: file.name });
        this.onStateChange?.();
    }

    async handleIncomingMessage(message: string | ArrayBuffer | Blob): Promise<void> {
        if (typeof message !== 'string') {
            this.onChunkReceived(message);
            return;
        }

        let parsed: TransferMessage;
        try {
            parsed = JSON.parse(message) as TransferMessage;
        } catch (error) {
            console.warn('[WebRTC] invalid transfer control message', { peerId: this.peerId, error });
            return;
        }

        if (!parsed || typeof parsed !== 'object') return;
        console.log('[WebRTC] transfer message', { peerId: this.peerId, type: parsed.type });

        switch (parsed.type) {
            case 'file-offer':
                await this.receiveOffer(parsed);
                return;
            case 'cancel':
                if (this.incoming?.id === parsed.id) {
                    this.cancelIncoming();
                    this.onStateChange?.();
                }
                return;
            case 'accept':
                if (parsed.id !== this.outgoingId || !this.pending) return;
                await this.startSending(this.pending.file);
                return;
            case 'decline': {
                if (parsed.id !== this.outgoingId || !this.pending) return;
                const { name } = this.pending.file;
                this.clearPending();
                this.onTransfer?.({ status: 'declined', name });
                console.info('[WebRTC] file declined', this.peerId);
                await this.dequeueFile();
                return;
            }
            case 'partition':
                if (this.incoming?.id !== parsed.id) return;
                this.onReceivedPartitionEnd(parsed.id, parsed.offset);
                return;
            case 'partition-received':
                if (parsed.id !== this.outgoingId || !this.chunker) return;
                this.confirmPartition(parsed.offset);
                await this.sendPartitions();
                return;
            case 'progress':
                if (parsed.id !== this.outgoingId || !this.chunker) return;
                this.onOutgoingProgress(parsed.progress);
                return;
            case 'file-received':
                if (parsed.id !== this.outgoingId || !this.chunker?.isFileEnd) return;
                await this.onTransferCompletedByPeer();
                return;
            case 'receive-failed': {
                const file = this.pending?.file ?? this.chunker?.file;
                if (parsed.id !== this.outgoingId || !file) return;
                console.error('[WebRTC] peer failed to receive file', { peerId: this.peerId, id: parsed.id });
                this.clearPending();
                this.chunker?.cancel();
                this.chunker = null;
                this.onTransfer?.({ status: 'failed', name: file.name });
                await this.dequeueFile();
                return;
            }
            default:
                return;
        }
    }

    destroy(): void {
        const interrupted = this.pending?.file ?? this.chunker?.file;
        this.clearPending();
        this.cancelIncoming();
        this.filesQueue = [];
        this.busy = false;
        this.chunker?.cancel();
        this.chunker = null;
        this.lastProgress = 0;
        if (interrupted) this.onTransfer?.({ status: 'failed', name: interrupted.name });
    }

    private async dequeueFile() {
        const file = this.filesQueue.shift();
        if (!file) {
            this.busy = false;
            this.onStateChange?.();
            return;
        }

        this.busy = true;
        try {
            await this.sendFile(file);
        } catch (error) {
            this.failSend(file, error);
        }
    }

    private async sendFile(file: File) {
        this.outgoingProgress = 0;
        this.sendJSON({
            type: 'file-offer',
            id: ++this.outgoingId,
            name: file.name,
            mime: file.type,
            size: file.size,
        });

        // A legacy receiver may never respond. Let subsequent files proceed.
        const timer = setTimeout(() => {
            this.clearPending();
            try {
                this.sendJSON({ type: 'cancel', id: this.outgoingId });
            } catch (error) {
                console.error('[WebRTC] failed to cancel expired offer', { peerId: this.peerId, error });
            }
            this.onTransfer?.({ status: 'expired', name: file.name });
            void this.dequeueFile();
        }, 60_000);
        this.pending = { file, timer };
        this.publishTransfer();
    }

    private publishTransfer(): void {
        const file = this.pending?.file ?? this.chunker?.file;
        if (!file) return;
        this.onTransfer?.({
            status: this.pending ? 'waiting' : 'sending',
            name: file.name,
            size: file.size,
            progress: this.outgoingProgress,
            // The last chunk can no longer be recalled while awaiting confirmation.
            canCancel: !this.chunker?.isFileEnd,
        });
    }

    private clearPending() {
        clearTimeout(this.pending?.timer);
        this.pending = undefined;
    }

    private async startSending(file: File) {
        this.clearPending();
        this.bytesConfirmed = 0;
        this.unconfirmed.clear();
        this.chunker = new FileChunker(
            file,
            (chunk) => this.sendRaw(chunk),
            (offset) => this.onPartitionEnd(offset),
        );
        this.publishTransfer();

        await this.sendPartitions();
    }

    private onPartitionEnd(offset: number){
        this.unconfirmed.set(offset, { sentAt: performance.now(), confirmedBefore: this.bytesConfirmed });
        this.sendJSON({ type: 'partition', id: this.outgoingId, offset });
    }

    private onReceivedPartitionEnd(id: number, offset: number){
        try {
            this.sendJSON({ type: 'partition-received', id, offset });
        } catch (error) {
            console.error('[WebRTC] failed to send partition acknowledgement', { peerId: this.peerId, error });
        }
    }

    private async sendPartitions() {
        const current = this.chunker;
        if (!current || current.isFileEnd || current.isReading) {
            return;
        }
        try {
            // A confirmation can restart sending before this loop resumes, so check isReading again.
            while (
                this.chunker === current && !current.isFileEnd && !current.isReading
                && current.bytesProcessed - this.bytesConfirmed < this.window
            ) {
                await current.nextPartition();
            }
            if (this.chunker === current && current.isFileEnd) this.publishTransfer();
        } catch (error) {
            if (this.chunker === current) this.failSend(current.file, error);
        }
    }

    // Sizes the window from the measured speed and the shortest round trip seen on this connection.
    private confirmPartition(offset: number): void {
        const partition = this.unconfirmed.get(offset);
        if (!partition) return;
        this.unconfirmed.delete(offset);
        this.bytesConfirmed = offset;

        const delay = Math.max(1, performance.now() - partition.sentAt);
        this.shortestDelay = Math.min(this.shortestDelay, delay);
        this.bytesPerMs = Math.max(this.bytesPerMs * 0.98, (offset - partition.confirmedBefore) / delay);
        const window = WINDOW_GAIN * this.bytesPerMs * this.shortestDelay;
        this.window = Math.min(MAX_WINDOW, Math.max(MIN_WINDOW, window));
    }

    private failSend(file: File, error: unknown): void {
        console.error('[WebRTC] file send failed', { peerId: this.peerId, error });
        const hadActiveTransfer = this.chunker !== null;
        this.clearPending();
        this.chunker = null;
        if (hadActiveTransfer) {
            try {
                this.sendJSON({ type: 'cancel', id: this.outgoingId });
            } catch {
                // Channel may already be closed; ignore best-effort cancel failure.
            }
        }
        this.onTransfer?.({ status: 'failed', name: file.name });
        void this.dequeueFile();
    }

    private sendProgress(id: number, progress: number){
        try {
            this.sendJSON({ type: 'progress', id, progress });
        } catch (error) {
            console.error('[WebRTC] failed to send transfer progress', { peerId: this.peerId, error });
        }
    }

    private onDownloadProgress(progress: number){
        this.onProgress?.(progress);
    }

    private onOutgoingProgress(progress: number) {
        if (!Number.isFinite(progress) || progress <= this.outgoingProgress || progress > 1) return;
        this.outgoingProgress = progress;
        this.onDownloadProgress(progress);
        this.publishTransfer();
    }

    private cancelIncoming() {
        this.incoming?.controller.abort();
        this.incoming = undefined;
        this.digester?.abort();
        this.digester = null;
    }

    private async receiveOffer(offer: Extract<TransferMessage, { type: 'file-offer' }>) {
        const { id, name, size, mime } = offer;
        if (!Number.isSafeInteger(id) || !Number.isSafeInteger(size) || size < 0 ||
            typeof name !== 'string' || !name.trim() || (mime !== undefined && typeof mime !== 'string')) {
            return;
        }
        this.cancelIncoming();
        const controller = new AbortController();
        this.incoming = { id, controller };
        this.onStateChange?.();
        const meta = { name, size, mime };
        const accepted = await this.requestConsent(meta, controller.signal);
        if (controller.signal.aborted) return;
        if (!accepted) {
            this.incoming = undefined;
            try {
                this.sendJSON({ type: 'decline', id });
            } catch (error) {
                console.error('[WebRTC] failed to send decline', { peerId: this.peerId, error });
            }
            this.onStateChange?.();
            return;
        }

        this.lastProgress = 0;
        try {
            const digester = new FileDigester(meta);
            digester.done.catch(() => {});
            this.digester = digester;
            this.sendJSON({ type: 'accept', id });
            const file = await digester.done;
            if (controller.signal.aborted) return;
            this.onFileReceived?.(file);
            // This acknowledges browser receipt only. Saving is a separate user action.
            this.sendJSON({ type: 'file-received', id });
        } catch (error) {
            if (!controller.signal.aborted) {
                console.error('[WebRTC] receive failed', error);
                this.reportReceiveFailure(id);
            }
        } finally {
            if (this.incoming?.controller === controller) {
                this.digester?.abort();
                this.digester = null;
                this.incoming = undefined;
                this.onStateChange?.();
            }
        }
    }

    // Not 'cancel': both sides count ids from 1, so that could stop the opposite transfer.
    private reportReceiveFailure(id: number): void {
        try {
            this.sendJSON({ type: 'receive-failed', id });
        } catch (error) {
            console.error('[WebRTC] failed to report receive failure', { peerId: this.peerId, error });
        }
    }

    private onChunkReceived(chunk: ArrayBuffer | Blob): void {
        const { digester, incoming } = this;
        if (!digester || !incoming) {
            console.warn('[WebRTC] received chunk without file header', { peerId: this.peerId });
            return;
        }

        const chunkSize = chunk instanceof Blob ? chunk.size : chunk.byteLength;
        if (!chunkSize) return;

        digester.unchunk(chunk);
        const progress = digester.progress;
        this.onDownloadProgress(progress);

        if (progress - this.lastProgress < 0.01 && progress < 1) {
            return;
        }

        this.lastProgress = progress;
        this.sendProgress(incoming.id, progress);
    }

    private async onTransferCompletedByPeer(){
        this.onDownloadProgress(1);
        this.chunker = null;
        this.onTransferCompleted?.();
        if (this.filesQueue.length === 0) this.onTransfer?.(null);
        await this.dequeueFile();
    }

    private sendJSON(message: TransferMessage){
        this.sendRaw(JSON.stringify(message));
    }
}
