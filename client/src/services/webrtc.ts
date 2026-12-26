import { FileChunker, FileDigester, type ReceivedFile } from './files';
import type { IceServerInfo, SignalingConnection } from './signaling';

export type OutgoingTransfer =
    | { status: 'sending'; name: string; size: number; progress: number; canCancel: boolean }
    | { status: 'canceled' | 'failed'; name: string };

type TransferListener = (transfer: OutgoingTransfer | null) => void;

// Echo the id on acknowledgments so a canceled send cannot advance its replacement.
// Older clients omit it, so it remains optional.
type TransferMessage = { transferId?: number } & (
    | { type: 'header'; name: string; mime?: string; size: number }
    | { type: 'partition'; offset: number }
    | { type: 'partition-received'; offset: number }
    | { type: 'progress'; progress: number }
    | { type: 'transfer-cancel' }
    | { type: 'transfer-complete' }
);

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
    isCaller = false;
    iceServers: IceServerInfo[] = [];
    onReadyChange?: (ready: boolean) => void;

    private pendingCandidates: RTCIceCandidateInit[] = [];
    private lastConnectionState: RTCPeerConnectionState | null = null;
    private readonly fileTransfer: FileTransfer;

    constructor({
        signaling,
        peerId,
        sessionId,
        onReadyChange,
        onTransfer,
    }: {
        signaling: SignalingConnection;
        peerId: string;
        sessionId: string;
        onTransfer: TransferListener;
        onReadyChange?: (ready: boolean) => void;
    }) {
        this.signaling = signaling;
        this.peerId = peerId;
        this.sessionId = sessionId;
        this.onReadyChange = onReadyChange;

        this.fileTransfer = new FileTransfer({
            peerId,
            sendRaw: (payload) => this.sendData(payload),
            onFileReceived: (file) => this.handleReceivedFile(file),
            onTransfer,
        });
    }

    get isConnected(): boolean {
        return this.pc?.connectionState === 'connected' && this.dc?.readyState === 'open';
    }

    cancelSend(): void {
        this.fileTransfer.cancelSend();
    }

    sendFiles(files: FileList | File[]): void {
        if (this.isConnected) this.fileTransfer.sendFiles(files);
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
            iceServers: this.iceServers,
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
            this.onReadyChange?.(this.isConnected);
            if (state === 'failed' || state === 'closed') this.fileTransfer.destroy();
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

        dc.onopen = () => this.onReadyChange?.(this.isConnected);
        if (dc.readyState === 'open') this.onReadyChange?.(this.isConnected);

        dc.onmessage = (event) => {
            void this.fileTransfer.handleIncomingMessage(event.data as string | ArrayBuffer | Blob);
        };

        dc.onclose = () => {
            this.fileTransfer.destroy();
            this.onReadyChange?.(false);
        };

        dc.onerror = (error) => {
            console.error('Data channel error:', error);
            dc.close();
        };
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
        if (!this.pc) return;

        try {
            console.log('[WebRTC] received offer', {
                sessionId: this.sessionId,
                peerId: this.peerId,
            });
            await this.pc.setRemoteDescription(offer);
            await this.flushPendingCandidates();
            const answer = await this.pc.createAnswer();
            await this.pc.setLocalDescription(answer);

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
            console.error('Failed to handle offer:', error);
        }
    }

    async HandleAnswer(answer: RTCSessionDescriptionInit): Promise<void> {
        if (!this.pc) return;

        try {
            console.log('[WebRTC] received answer', {
                sessionId: this.sessionId,
                peerId: this.peerId,
            });
            await this.pc.setRemoteDescription(answer);
            await this.flushPendingCandidates();
        } catch (error) {
            console.error('Failed to handle answer:', error);
        }
    }

    async HandleCandidate(candidate: RTCIceCandidateInit | RTCIceCandidate): Promise<void> {
        if (!this.pc) return;

        try {
            const normalized = candidate instanceof RTCIceCandidate ? candidate.toJSON() : candidate;
            if (!normalized?.candidate) return;

            if (!this.pc.remoteDescription) {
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
            await this.pc.addIceCandidate(new RTCIceCandidate(normalized));
        } catch (error) {
            console.error('Failed to add ICE candidate', error);
        }
    }

    destroy(): void {
        this.fileTransfer.destroy();

        if (this.dc) {
            this.dc.onopen = null;
            this.dc.onmessage = null;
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

        this.lastConnectionState = null;
        this.pendingCandidates = [];
        this.onReadyChange?.(false);
    }

    private async createOffer() {
        if (!this.pc) return;
        try {
            const offer = await this.pc.createOffer();
            await this.pc.setLocalDescription(offer);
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
            console.error('Failed to create offer:', error);
        }
    }

    private sendData(payload: string | ArrayBuffer): void {
        if (!this.dc || this.dc.readyState !== 'open') {
            throw new Error('data channel is not open');
        }
        if (typeof payload === 'string') {
            this.dc.send(payload);
            return;
        }
        this.dc.send(new Uint8Array(payload));
    }

    private async flushPendingCandidates(): Promise<void> {
        if (!this.pc || !this.pc.remoteDescription || this.pendingCandidates.length === 0) {
            return;
        }

        const candidates = this.pendingCandidates;
        this.pendingCandidates = [];

        for (const candidate of candidates) {
            try {
                console.log('[WebRTC] flush queued ICE candidate', {
                    sessionId: this.sessionId,
                    peerId: this.peerId,
                });
                await this.pc.addIceCandidate(new RTCIceCandidate(candidate));
            } catch (error) {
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

    private handleReceivedFile(file: ReceivedFile): void {
        console.log('[WebRTC] file received', {
            peerId: this.peerId,
            sessionId: this.sessionId,
            name: file.name,
            size: file.size,
            mime: file.mime,
        });

        const url = URL.createObjectURL(file.blob);
        const anchor = document.createElement('a');
        anchor.href = url;
        anchor.download = file.name;
        anchor.style.display = 'none';
        document.body.appendChild(anchor);
        anchor.click();
        anchor.remove();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
    }
}

class FileTransfer {
    private filesQueue: File[] = [];
    private chunker: FileChunker | null = null;
    private outgoingId = 0;
    private progress = 0;
    private window = INITIAL_WINDOW;
    private bytesConfirmed = 0;
    private shortestDelay = Infinity;
    private bytesPerMs = 0;
    private readonly unconfirmed = new Map<number, { sentAt: number; confirmedBefore: number }>();
    private digester: FileDigester | null = null;
    private incomingId?: number;
    private lastProgress = 0;

    constructor(private readonly options: {
        peerId: string;
        sendRaw: (payload: string | ArrayBuffer) => void;
        onFileReceived: (file: ReceivedFile) => void;
        onTransfer: TransferListener;
    }) {}

    sendFiles(files: FileList | File[]): void {
        this.filesQueue.push(...Array.from(files));
        if (!this.chunker) this.dequeueFile();
    }

    cancelSend(): void {
        if (!this.chunker || this.chunker.isFileEnd) return;
        this.stopSend('canceled');
    }

    private stopSend(status: 'canceled' | 'failed'): void {
        if (!this.chunker) return;
        const { name } = this.chunker.file;
        this.chunker.cancel();
        this.chunker = null;
        this.filesQueue = [];
        this.options.onTransfer({ status, name });
        try {
            this.sendJSON({ type: 'transfer-cancel', transferId: this.outgoingId });
        } catch {
            // A closed channel also releases the receiver's partial download.
        }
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
            console.warn('[WebRTC] invalid transfer control message', { peerId: this.options.peerId, error });
            return;
        }

        if (!parsed || typeof parsed !== 'object') return;
        const { transferId } = parsed;
        // Incoming files and outgoing acknowledgments share the same ordered channel.
        switch (parsed.type) {
            case 'header':
                this.onFileHeader(parsed);
                return;
            case 'partition':
                this.sendJSON({ type: 'partition-received', offset: parsed.offset, transferId });
                return;
            case 'transfer-cancel':
                if (transferId === this.incomingId) this.abortDownload();
                return;
        }

        if (!this.chunker || (transferId !== undefined && transferId !== this.outgoingId)) return;
        switch (parsed.type) {
            case 'partition-received':
                this.confirmPartition(parsed.offset);
                await this.sendPartitions();
                break;
            case 'progress':
                if (Number.isFinite(parsed.progress) && parsed.progress > this.progress && parsed.progress <= 1) {
                    this.progress = parsed.progress;
                    this.publishProgress();
                }
                break;
            case 'transfer-complete':
                if (this.chunker.isFileEnd) this.dequeueFile();
                break;
        }
    }

    destroy(): void {
        this.filesQueue = [];
        this.chunker?.cancel();
        this.chunker = null;
        this.abortDownload();
        this.options.onTransfer(null);
    }

    private dequeueFile(): void {
        const file = this.filesQueue.shift();
        if (!file) {
            this.chunker = null;
            this.options.onTransfer(null);
            return;
        }

        this.progress = 0;
        const transferId = ++this.outgoingId;
        this.chunker = new FileChunker(
            file,
            this.options.sendRaw,
            (offset) => {
                this.unconfirmed.set(offset, { sentAt: performance.now(), confirmedBefore: this.bytesConfirmed });
                this.sendJSON({ type: 'partition', offset, transferId });
            },
        );
        this.bytesConfirmed = 0;
        this.unconfirmed.clear();
        this.publishProgress();
        try {
            this.sendJSON({ type: 'header', name: file.name, mime: file.type, size: file.size, transferId });
            void this.sendPartitions();
        } catch {
            this.stopSend('failed');
        }
    }

    private async sendPartitions(): Promise<void> {
        const current = this.chunker;
        if (!current || current.isFileEnd || current.isReading) return;
        try {
            while (
                this.chunker === current && !current.isFileEnd
                && current.bytesProcessed - this.bytesConfirmed < this.window
            ) {
                await current.nextPartition();
            }
            // The last chunk can no longer be recalled while awaiting confirmation.
            if (this.chunker === current && current.isFileEnd) this.publishProgress();
        } catch {
            if (this.chunker === current) this.stopSend('failed');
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

    private publishProgress(): void {
        if (!this.chunker) return;
        const { name, size } = this.chunker.file;
        this.options.onTransfer({
            status: 'sending', name, size, progress: this.progress, canCancel: !this.chunker.isFileEnd,
        });
    }

    private abortDownload(): void {
        this.digester?.abort(new Error('Transfer interrupted'));
        this.digester = null;
    }

    private onFileHeader(header: Extract<TransferMessage, { type: 'header' }>): void {
        this.abortDownload();
        this.lastProgress = 0;
        this.incomingId = header.transferId;
        const digester = new FileDigester(header);
        this.digester = digester;
        digester.done.then((file) => {
            if (this.digester !== digester) return;
            this.options.onFileReceived(file);
            this.sendJSON({ type: 'transfer-complete', transferId: header.transferId });
            this.digester = null;
        }).catch((error) => {
            if (this.digester !== digester) return;
            this.digester = null;
            console.error('[WebRTC] file digester failed', error);
        });
    }

    private onChunkReceived(chunk: ArrayBuffer | Blob): void {
        if (!this.digester) return;
        this.digester.unchunk(chunk);
        const progress = this.digester.progress;
        if (progress - this.lastProgress < 0.01 && progress < 1) return;
        this.lastProgress = progress;
        this.sendJSON({ type: 'progress', progress, transferId: this.incomingId });
    }

    private sendJSON(message: TransferMessage): void {
        this.options.sendRaw(JSON.stringify(message));
    }
}
