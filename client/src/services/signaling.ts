
export class SignalingConnection {
    socket: WebSocket | null = null;
    info: ClientInfoWithoutId | null;
    url: string = this._endpoint;
    _iceServers: IceServerInfo[] = [];
    _reconnectTimer: ReturnType<typeof setTimeout> | null = null;
    _isDestroyed = false;
    _onOpen?: () => void;
    _onMessage?: (msg: WsServerMessage) => void;
    _onClose?: () => void;
    _onError?: (err: unknown) => void;

    constructor(opts: {
        info?: ClientInfoWithoutId;
        onOpen?: () => void;
        onMessage?: (msg: WsServerMessage) => void;
        onClose?: () => void;
        onError?: (err: unknown) => void;
    }) {
        this.info = opts.info ?? null; 

        this._onOpen = opts.onOpen;
        this._onMessage = opts.onMessage;
        this._onClose = opts.onClose;
        this._onError = opts.onError;

        window.addEventListener('pagehide', this._handlePageHide);
        window.addEventListener('pageshow', this._handlePageShow);
        this._connect();
    }

    send(msg: WsClientMessage){
        if (!this._isConnected()) return false;
        this.socket!.send(JSON.stringify(msg));
        return true;
    }

    getIceServers(): IceServerInfo[] {
        return this._iceServers;
    }

    destroy(): void {
        this._isDestroyed = true;
        window.removeEventListener('pagehide', this._handlePageHide);
        window.removeEventListener('pageshow', this._handlePageShow);
        this._leave();
    }

    private _handlePageHide = () => {
        this._leave();
        this._onClose?.();
    };

    // The browser can restore a page from its cache in the state that pagehide left it in.
    private _handlePageShow = (event: PageTransitionEvent) => {
        if (event.persisted) this._connect();
    };

    // The hosting proxy can report a closed connection to the server many seconds late,
    // so LEAVE asks the server to remove this device at once.
    private _leave(): void {
        this._clearReconnectTimer();
        if (!this.socket) return;

        this.socket.onopen = null;
        this.socket.onmessage = null;
        this.socket.onerror = null;
        this.socket.onclose = null;
        this.send({ type: 'LEAVE' });
        this.socket.close();
        this.socket = null;
    }

    private _connect(){
        if (this._isDestroyed) return;
        if (this._isConnected() || this._isConnecting()) return;

        this._clearReconnectTimer();

        const ws = new WebSocket(this.url);

        ws.onopen = () => {
            if (this.info) {
                this.send({
                    type: 'UPDATE',
                    info: this.info,
                });
            }
            this._onOpen?.();
        };

        ws.onmessage = (event) => {
            let msg: WsServerMessage;
            try {
                msg = JSON.parse(event.data) as WsServerMessage;
            } catch (error) {
                this._onError?.(error);
                return;
            }

            if (msg.type === 'HELLO' && msg.iceServers) {
                this._iceServers = msg.iceServers;
            }

            this._onMessage?.(msg);
        };

        ws.onerror = (error) => {
            this._onError?.(error);
        };

        ws.onclose = () => {
            this._handleClose();
        };

        this.socket = ws;
    }

    private _handleClose(){
        this.socket = null;
        this._onClose?.();

        if (this._isDestroyed) return;

        this._clearReconnectTimer();
        this._reconnectTimer = setTimeout(() => this._connect(), 5000);
    }

    //TODO: change this to something acceptable :)
    private get _endpoint(){
        //const protocol = location.protocol.startsWith('https') ? 'wss' : 'ws';
        //const port = '9000';
        //return `${protocol}://${location.hostname}:${port}/ws`;
        const signalingUrl = import.meta.env.VITE_SIGNALING_URL;
        console.log("signaling url is: ", signalingUrl)
        return signalingUrl;

    }

    private _isConnected(){
        return this.socket !== null && this.socket.readyState === WebSocket.OPEN;
    }

    private _isConnecting(){
        return this.socket !== null && this.socket.readyState === WebSocket.CONNECTING;
    }

    private _clearReconnectTimer(){
        if (!this._reconnectTimer) return;
        clearTimeout(this._reconnectTimer);
        this._reconnectTimer = null;
    }
}




export interface ClientInfoWithoutId {
    alias: string;
    deviceModel?: string;
    deviceType?: string;
    token?: string;
}

export interface ClientInfo extends ClientInfoWithoutId {
    id: string;
}

export type WsClientMessage =
    | { type: 'OFFER'; sessionId: string; target: string; sdp: string }
    | { type: 'ANSWER'; sessionId: string; target: string; sdp: string }
    | { type: 'CANDIDATE'; sessionId: string; target: string; candidate: RTCIceCandidateInit | null }
    | { type: 'UPDATE'; info: ClientInfoWithoutId }
    | { type: 'LEAVE' };

export type WsServerMessage =
    | { type: 'HELLO'; client: ClientInfo; peers: ClientInfo[]; iceServers?: IceServerInfo[] }
    | { type: 'JOIN'; peer: ClientInfo }
    | { type: 'UPDATE'; peer: ClientInfo }
    | { type: 'LEFT'; peerId: string }
    | OfferMessage
    | AnswerMessage
    | { type: 'CANDIDATE'; peer: ClientInfo; sessionId: string; candidate: RTCIceCandidateInit | null }
    | { type: 'ERROR'; code: number };

export interface OfferMessage {
    type: 'OFFER';
    peer: ClientInfo;
    sessionId: string;
    sdp: string;
}

export interface AnswerMessage {
    type: 'ANSWER';
    peer: ClientInfo;
    sessionId: string;
    sdp: string;
}

export interface IceServerInfo {
    urls: string[];
    username?: string;
    credential?: string;
}
